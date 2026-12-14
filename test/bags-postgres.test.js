import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { confirmTotalAndQueue, dispatchBagAndSync, receivePieceAndSync, receiveScanForOperator, runStockTransferJob } from "../src/bag-dispatch.js";
import { BAG_CLOSE_OPEN_REFUSAL, BAG_CLOSE_TOTAL_REFUSAL, BAG_TOTAL_AFTER_PIECES_REFUSAL, BAG_TOTAL_MISMATCH_REFUSAL, BAG_TOTAL_QUEUE_FAILED, transferItemsForBling } from "../src/bags.js";
import { bagTestSettings, diagnosedLaudo, enqueueThenThrow, lotById, newBag, scan } from "./helpers/bag-store.js";

// Fluxos de bag num Postgres de verdade (opt-in):
//   BAGS_PG_URL=postgresql://gv:gv@127.0.0.1:5436/etq_bags_test node --test test/bags-postgres.test.js
// O banco e descartavel: o schema public e recriado no inicio. So aceita host local e banco etq_bags_test.
const PG_URL = process.env.BAGS_PG_URL || "";
const STORE_PATH = path.resolve("src", "store.js");

function assertDisposableDatabase(url) {
  const parsed = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname), `BAGS_PG_URL precisa ser local, veio ${parsed.hostname}`);
  assert.equal(parsed.pathname, "/etq_bags_test", "BAGS_PG_URL precisa apontar para o banco descartavel etq_bags_test");
}

// ---- Detector das regras do Postgres: DDL dentro de transacao e transacao esquecida aberta ----
// O store usa o mesmo modulo pg; o pool cria pg.Client, entao o patch no prototype ve todas as conexoes.
const openTransactions = new Set();
const violations = [];
const DDL_PATTERN = /\b(alter\s+table|create\s+(unique\s+)?(table|index)|drop\s+(table|index))\b/i;
function installDetector() {
  const originalQuery = pg.Client.prototype.query;
  pg.Client.prototype.query = function patchedQuery(config, values, callback) {
    const text = typeof config === "string" ? config : String(config?.text || "");
    const head = text.trim().toLowerCase();
    if (/^(begin|start transaction)\b/.test(head)) {
      if (openTransactions.has(this)) violations.push(`begin com transacao ja aberta na conexao: ${text.slice(0, 80)}`);
      openTransactions.add(this);
    } else if (/^(commit|rollback|end)\b/.test(head)) {
      openTransactions.delete(this);
    } else if (openTransactions.has(this) && DDL_PATTERN.test(text)) {
      const where = (new Error().stack || "").split("\n").filter((line) => line.includes("store.js")).slice(0, 4).map((line) => line.trim()).join(" <- ");
      violations.push(`DDL dentro de transacao: ${text.trim().replace(/\s+/g, " ").slice(0, 100)} @ ${where}`);
    }
    return originalQuery.call(this, config, values, callback);
  };
  return () => { pg.Client.prototype.query = originalQuery; };
}

let admin;
let restoreQuery;
const originalEnv = {};
const ENV_KEYS = ["DATABASE_URL", "PG_STATEMENT_TIMEOUT_MS", "PG_QUERY_TIMEOUT_MS", "PG_IDLE_IN_TRANSACTION_TIMEOUT_MS", "PGSSL"];

const USERS = [
  ["owner-1", "owner-1", "Loja", null, "owner", null, "Loja", "loja@example.com"],
  ["operator-1", "owner-1", "Loja", "owner-1", "operator", 1001, "Ana", "ana@example.com"]
];

// Store novo por teste (import com ?test=): pool e memos do modulo comecam do zero, como num processo novo.
async function withPgBagStore(body, { settings = bagTestSettings() } = {}) {
  const storeUrl = pathToFileURL(STORE_PATH);
  storeUrl.search = `?test=${Date.now()}-${Math.random()}-bags-pg`;
  const store = await import(storeUrl.href);
  try {
    await store.ensureStore();
    const tables = await admin.query("select tablename from pg_tables where schemaname = 'public'");
    if (tables.rows.length) await admin.query(`truncate ${tables.rows.map((row) => `"${row.tablename}"`).join(", ")} cascade`);
    for (const row of USERS) {
      await admin.query(
        `insert into users (id, tenant_id, tenant_name, parent_user_id, role, operator_code, name, email, password_hash, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'x', '2026-08-27T00:00:00Z')`,
        row
      );
    }
    await store.saveUserTriageTransferSettings("owner-1", settings);
    violations.length = 0;
    await body(store);
    assert.deepEqual(violations, [], "regras do Postgres violadas");
    assert.equal(openTransactions.size, 0, "transacao ficou aberta");
    const pool = store.getPgPool();
    assert.equal(pool.totalCount, pool.idleCount, "conexao do pool nao foi devolvida (release)");
    const idle = await admin.query("select count(*)::int as total from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'");
    assert.equal(idle.rows[0].total, 0, "conexao parada dentro de transacao");
  } finally {
    await store.closePgPool();
  }
}

const sql = (text, params) => admin.query(text, params);
const setStatus = (id, status) => sql("update transfer_lots set status = $2 where id = $1", [id, status]);
const detail = (store, id) => store.getTransferLotDetail("owner-1", id);

async function rediagnose(store, code, diagnosisCondition) {
  const item = await store.updateTriageDiagnosis({
    userId: "owner-1", code, operatorUserId: "operator-1",
    payload: { diagnosisCondition, diagnosis: "Aprovado", gradeAvaliada: "A" }
  });
  return store.createOrUpdateTriageTransfer({ userId: "owner-1", item, createdByUserId: "operator-1" });
}

async function baggedTransfer(store, options = {}) {
  const { item, transfer } = await diagnosedLaudo(store, options);
  const bag = await newBag(store, options.bagDestination || "LOJA");
  await scan(store, bag, item.code);
  return { item, transfer, bag, message: `Esta peca esta na bag ${bag.name}; receba pela bag.` };
}

// Bling falso + fila em memoria drenada pelo worker real (como em bags-dispatch-route.test.js).
function flowDeps(store, { blingFails = false, enqueueFails = false } = {}) {
  const moved = [];
  const queue = [];
  const activities = [];
  const deps = {
    confirmPublicTransferLotTotal: store.confirmPublicTransferLotTotal,
    undoBagTotalConfirmation: store.undoBagTotalConfirmation,
    receivePublicTransferLotScan: store.receivePublicTransferLotScan,
    undoPublicTransferLotScan: store.undoPublicTransferLotScan,
    markTransferLotSynced: store.markTransferLotSynced,
    recordWorkspaceActivity: store.recordWorkspaceActivity,
    registerBagDispatch: store.registerBagDispatch,
    getTransferLotDetail: store.getTransferLotDetail,
    receiveTransferLotScan: store.receiveTransferLotScan,
    transferItemsForBling,
    getRequiredBlingCredentials: async () => ({ fake: true }),
    saveIntegration: async () => {},
    syncBlingStockTransfers: async ({ items }) => {
      if (blingFails) throw new Error("Bling fora do ar");
      for (const item of items) for (let unit = 0; unit < Number(item.quantidade || 0); unit += 1) moved.push(item.triageItemId || item.sku);
      return { ok: true };
    },
    syncSingleReceivedTransferItem: async (lot, item) => {
      if (blingFails) throw new Error("Bling fora do ar");
      moved.push(item.triageItemId || item.sku);
      return { ok: true };
    },
    enqueueStockTransferSync: async (args) => {
      if (enqueueFails) throw new Error("fila caiu");
      const job = {
        id: `job-${queue.length + 1}`,
        userId: args.userId,
        payload: {
          transferLotId: args.lot.id, items: args.items, depositoOrigemName: args.lot.depositoOrigem,
          depositoDestinoName: args.lot.depositoDestino, observacao: args.observacao, markLotSynced: args.markLotSynced,
          ...(args.actorUserId ? { actorUserId: args.actorUserId } : {})
        }
      };
      queue.push(job);
      return job;
    },
    recordActivity: async (user, action, metadata) => { activities.push({ action, metadata }); }
  };
  const drain = async () => {
    while (queue.length) await runStockTransferJob({ job: queue.shift(), integration: { fake: true } }, deps);
  };
  return { deps, moved, queue, activities, drain };
}

async function releasedBag(store, count = 2) {
  const laudos = [];
  for (let index = 0; index < count; index += 1) laudos.push(await diagnosedLaudo(store, { sku: `SKU-PG-${index}` }));
  const bag = await newBag(store, "LOJA");
  for (const laudo of laudos) await scan(store, bag, laudo.item.code);
  for (const laudo of laudos) assert.equal((await lotById(store, laudo.transfer.id)).status, "bagged");
  await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
  return { bag, laudos };
}

async function assertEachPieceMovedOnce(store, moved, laudos) {
  assert.deepEqual([...moved].sort(), laudos.map((laudo) => laudo.item.id).sort());
  for (const laudo of laudos) {
    const auto = await lotById(store, laudo.transfer.id);
    assert.equal(auto.status, "bagged");
    await assert.rejects(store.receivePublicTransferLotScan({ transferLotId: laudo.transfer.id, code: laudo.item.code }), /receba pela bag/);
  }
}

const bagMissingActivities = async () => (await sql("select * from operator_activities where action = 'bag_missing_triage' order by created_at")).rows;
const confirmArgs = (bag, receivedTotal) => ({ transferLotId: bag.id, receivedTotal, reporterName: "Loja", observacaoFor: (lot) => `Conferencia ${lot.name}` });
const privateScan = (bag, code) => ({ userId: "owner-1", transferLotId: bag.id, code });

describe("bags no Postgres", { skip: !PG_URL && "defina BAGS_PG_URL para rodar contra um Postgres descartavel" }, () => {
  before(async () => {
    assertDisposableDatabase(PG_URL);
    for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
    process.env.DATABASE_URL = PG_URL;
    process.env.PGSSL = "false";
    // espera de lock vira erro rapido em vez de travar 30s
    process.env.PG_STATEMENT_TIMEOUT_MS = "5000";
    process.env.PG_QUERY_TIMEOUT_MS = "6000";
    process.env.PG_IDLE_IN_TRANSACTION_TIMEOUT_MS = "5000";
    admin = new pg.Client({ connectionString: PG_URL, ssl: false });
    await admin.connect();
    await admin.query("drop schema if exists public cascade");
    await admin.query("create schema public");
    restoreQuery = installDetector();
  });

  after(async () => {
    restoreQuery?.();
    await admin?.end();
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });

  test("create bag takes deposits from the destination; exit bag reports bagExit; unknown destination fails", async () => {
    await withPgBagStore(async (store) => {
      const bag = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", bagDestination: "LOJA", depositoOrigem: "Ignorado", depositoDestino: "Ignorado", type: "leilao" });
      assert.equal(bag.depositoOrigem, "Geral");
      assert.equal(bag.depositoDestino, "SOLDIM MATRIZ");
      assert.equal(bag.bagDestination, "LOJA");
      assert.equal(bag.bagLabel, "Loja");
      assert.equal(bag.bagExit, false);
      assert.equal(bag.status, "open");
      assert.equal(bag.type, "transferencia");
      const stored = await detail(store, bag.id);
      assert.equal(stored.bagLabel, "Loja");
      assert.equal(stored.bagDestination, "LOJA");
      assert.equal(stored.baggedIntoTransferLotId, "");
      assert.equal(stored.dispatchedAt, null);
      const exit = await newBag(store, "BIDU_LEILAO");
      assert.equal((await lotById(store, exit.id)).bagExit, true);
      assert.equal((await store.getPublicTransferLotDetail(exit.id)).bagExit, true);
      await assert.rejects(store.createTransferLot({ userId: "owner-1", bagDestination: "XYZ" }), { message: "Tipo de bag nao configurado." });
      const plain = await store.createTransferLot({ userId: "owner-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
      assert.equal(plain.bagDestination, "");
    });
  });

  test("manual grouping name: KEV-DDMMYY-NN per account and day, unique under concurrent creates, triage name untouched", async () => {
    await withPgBagStore(async (store) => {
      const today = store.transferLotBrtDate(new Date());
      const create = (createdByUserId = "operator-1") => store.createTransferLot({ userId: "owner-1", createdByUserId, depositoOrigem: "Geral", depositoDestino: "Loja X" });
      const first = await create();
      const second = await create("owner-1");
      assert.equal(first.name, `ANA-${today}-01`);
      assert.equal(second.name, `LOJ-${today}-02`);
      // nome antigo e de outro dia nao entram na sequencia
      await sql("update transfer_lots set name = 'Ana 010126-999' where id = $1", [first.id]);
      await sql("insert into transfer_lots (id, user_id, name, deposito_origem, deposito_destino, status, created_at) values ('old-day', 'owner-1', 'ANA-010126-50', 'Geral', 'Loja X', 'open', now())");
      const third = await create();
      assert.equal(third.name, `ANA-${today}-03`);
      // 8 criacoes ao mesmo tempo: o lock por conta impede numero repetido
      const parallel = await Promise.all(Array.from({ length: 8 }, () => create()));
      const names = parallel.map((lot) => lot.name);
      assert.equal(new Set(names).size, 8, `nomes repetidos: ${names.join(", ")}`);
      assert.deepEqual(names.map((name) => Number(name.split("-")[2])).sort((a, b) => a - b), [4, 5, 6, 7, 8, 9, 10, 11]);
      // triagem segue no formato antigo
      const { transfer } = await diagnosedLaudo(store);
      assert.match((await lotById(store, transfer.id)).name, /^Ana \d{6}-\d{3}$/);
    });
  });

  test("scan laudo: the triage transfer becomes bagged; a second scan is refused; no-transfer laudo is added", async () => {
    await withPgBagStore(async (store) => {
      const { item, transfer } = await diagnosedLaudo(store);
      const bag = await newBag(store);
      const result = await scan(store, bag, item.code);
      assert.equal(result.status, "added");
      assert.equal(result.baggedTriageTransferLotId, transfer.id);
      assert.equal(result.lot.bagLabel, "Loja");
      assert.equal(result.lot.items.length, 1);
      assert.equal(result.lot.items[0].quantidade, 1);
      const absorbed = await lotById(store, transfer.id);
      assert.equal(absorbed.status, "bagged");
      assert.equal(absorbed.baggedIntoTransferLotId, bag.id);
      await assert.rejects(scan(store, bag, item.code), { message: "Este laudo ja esta nesta bag." });
      assert.equal((await detail(store, bag.id)).items.length, 1);

      const bare = await diagnosedLaudo(store, { sku: "SKU-SEM-AUTO", withTransfer: false });
      const added = await scan(store, bag, bare.item.code);
      assert.equal(added.baggedTriageTransferLotId, "");
      assert.equal(added.lot.items.length, 2);

      const open = await diagnosedLaudo(store, { sku: "SKU-AUTO-ABERTO" });
      await setStatus(open.transfer.id, "open");
      assert.equal((await scan(store, bag, open.item.code)).baggedTriageTransferLotId, open.transfer.id);
      assert.equal((await lotById(store, open.transfer.id)).status, "bagged");
    });
  });

  test("refusals: other bag, other destination, auction grouping, SKU, released bag, transfer already in receipt", async () => {
    await withPgBagStore(async (store) => {
      const { item } = await diagnosedLaudo(store);
      const first = await newBag(store);
      const second = await newBag(store);
      await scan(store, first, item.code);
      await assert.rejects(scan(store, second, item.code), { message: `Este laudo ja esta na bag ${first.name}.` });
      const auction = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Leilao X", type: "leilao" });
      await assert.rejects(scan(store, auction, item.code), { message: `Este laudo ja esta na bag ${first.name}.` });

      const grouped = await diagnosedLaudo(store, { sku: "SKU-AGRUPADO" });
      await scan(store, auction, grouped.item.code);
      await assert.rejects(scan(store, second, grouped.item.code), { message: `Este laudo ja esta no agrupamento de leilao ${auction.name}.` });

      const b2b = await diagnosedLaudo(store, { diagnosisCondition: "OK_VENDA_DIRETA" });
      await assert.rejects(scan(store, second, b2b.item.code), { message: "Este laudo e de VENDA B2B, nao de SOLDIM MATRIZ." });
      await assert.rejects(scan(store, second, "SKU-BAG"), { message: "Bipe o laudo da peca." });

      for (const [status, message] of [
        ["checking", "O recebimento desta peca ja comecou em SOLDIM MATRIZ."],
        ["divergent", "O recebimento desta peca ja comecou em SOLDIM MATRIZ."],
        ["ready_sync", "O recebimento desta peca ja comecou em SOLDIM MATRIZ."],
        ["synced", "Esta peca ja foi recebida em SOLDIM MATRIZ."]
      ]) {
        const laudo = await diagnosedLaudo(store, { sku: `SKU-${status}` });
        await setStatus(laudo.transfer.id, status);
        await assert.rejects(scan(store, second, laudo.item.code), { message });
        const untouched = await lotById(store, laudo.transfer.id);
        assert.equal(untouched.status, status);
        assert.equal(untouched.baggedIntoTransferLotId, "");
      }
      assert.equal((await detail(store, second.id)).items.length, 0);

      const late = await diagnosedLaudo(store, { sku: "SKU-TARDE" });
      await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: first.id });
      await assert.rejects(scan(store, first, late.item.code), { message: "Esta bag ja foi liberada." });
      assert.equal((await lotById(store, late.transfer.id)).status, "waiting_store");
      assert.equal((await detail(store, first.id)).items.length, 1);
    });
  });

  test("the bagged triage transfer refuses receive, force, divergence, release, total and synced", async () => {
    await withPgBagStore(async (store) => {
      const { item, transfer, bag, message } = await baggedTransfer(store);
      await assert.rejects(store.receiveTransferLotScan({ userId: "owner-1", transferLotId: transfer.id, code: item.code }), { message });
      await assert.rejects(store.receivePublicTransferLotScan({ transferLotId: transfer.id, code: item.code }), { message });
      await assert.rejects(store.forceReceivePublicTransferLotScan({ transferLotId: transfer.id, code: item.code, reason: "motivo qualquer" }), { message });
      await assert.rejects(store.reportTransferLotDivergence({ userId: "owner-1", transferLotId: transfer.id, type: "falta", description: "faltou peca" }), { message });
      await assert.rejects(store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: transfer.id }), { message });
      await assert.rejects(store.confirmPublicTransferLotTotal({ transferLotId: transfer.id, receivedTotal: 1 }), { message });
      await assert.rejects(store.markTransferLotSynced("owner-1", transfer.id), { message });
      const after = await lotById(store, transfer.id);
      assert.equal(after.status, "bagged");
      assert.equal(after.baggedIntoTransferLotId, bag.id);
    });
  });

  test("remove item restores the triage transfer; decrement refused; delete bag restores and removes", async () => {
    await withPgBagStore(async (store) => {
      const { item, transfer, bag } = await baggedTransfer(store);
      const bagItem = (await detail(store, bag.id)).items[0];
      await assert.rejects(store.decrementTransferLotItem({ userId: "owner-1", transferLotId: bag.id, itemId: bagItem.id }), { message: "Para tirar o laudo da bag, exclua o item." });
      const removed = await store.deleteTransferLotItem({ userId: "owner-1", transferLotId: bag.id, itemId: bagItem.id });
      assert.equal(removed.removedLaudo.code, item.code);
      assert.equal(removed.removedLaudo.triageTransferLotId, transfer.id);
      assert.equal(removed.lot.bagLabel, "Loja");
      const restored = await lotById(store, transfer.id);
      assert.equal(restored.status, "waiting_store");
      assert.equal(restored.baggedIntoTransferLotId, "");
      assert.equal((await detail(store, bag.id)).items.length, 0);

      const a = await diagnosedLaudo(store, { sku: "SKU-DEL-A" });
      const b = await diagnosedLaudo(store, { sku: "SKU-DEL-B" });
      const other = await newBag(store);
      await scan(store, other, a.item.code);
      await scan(store, other, b.item.code);
      const result = await store.deleteBag({ userId: "owner-1", transferLotId: other.id });
      assert.deepEqual([...result.restoredTriageTransferLotIds].sort(), [a.transfer.id, b.transfer.id].sort());
      for (const lot of [a.transfer, b.transfer]) {
        const after = await lotById(store, lot.id);
        assert.equal(after.status, "waiting_store");
        assert.equal(after.baggedIntoTransferLotId, "");
      }
      assert.equal(await lotById(store, other.id), undefined);
      assert.equal((await sql("select count(*)::int as total from transfer_items where transfer_lot_id = $1", [other.id])).rows[0].total, 0);
      await assert.rejects(store.deleteBag({ userId: "owner-1", transferLotId: other.id }), { message: "Lote de transferencia nao encontrado." });
    });
  });

  test("delete bag leaves a transfer pointing elsewhere; released bag and plain lot cannot be deleted", async () => {
    await withPgBagStore(async (store) => {
      const { transfer, bag } = await baggedTransfer(store);
      await sql("update transfer_lots set bagged_into_transfer_lot_id = 'outra-bag' where id = $1", [transfer.id]);
      assert.deepEqual((await store.deleteBag({ userId: "owner-1", transferLotId: bag.id })).restoredTriageTransferLotIds, []);
      const after = await lotById(store, transfer.id);
      assert.equal(after.status, "bagged");
      assert.equal(after.baggedIntoTransferLotId, "outra-bag");

      const second = await baggedTransfer(store, { sku: "SKU-LIB" });
      await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: second.bag.id });
      await assert.rejects(store.deleteBag({ userId: "owner-1", transferLotId: second.bag.id }), { message: "So e possivel excluir a bag enquanto ela esta aberta." });
      const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
      await assert.rejects(store.deleteBag({ userId: "owner-1", transferLotId: plain.id }), { message: "Este agrupamento nao e uma bag." });
    });
  });

  test("rediagnosis: same deposit keeps, other deposit leaves an open bag, released bag refuses, no-transfer leaves", async () => {
    const settings = bagTestSettings();
    settings.diagnosisOptions.push({ code: "SEM_TRANSFER", label: "Sem transferencia", destination: "LOJA", transferEnabled: false });
    await withPgBagStore(async (store) => {
      const same = await baggedTransfer(store);
      assert.equal((await rediagnose(store, same.item.code, "OK_COM_DETALHES")).status, "updated");
      let after = await lotById(store, same.transfer.id);
      assert.equal(after.status, "bagged");
      assert.equal(after.baggedIntoTransferLotId, same.bag.id);
      assert.equal((await detail(store, same.bag.id)).items.length, 1);

      await rediagnose(store, same.item.code, "OK_VENDA_DIRETA");
      after = await lotById(store, same.transfer.id);
      assert.equal(after.status, "waiting_store");
      assert.equal(after.baggedIntoTransferLotId, "");
      assert.equal(after.depositoDestino, "VENDA B2B");
      assert.equal((await detail(store, same.bag.id)).items.length, 0);

      const released = await baggedTransfer(store, { sku: "SKU-LIBERADA" });
      await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: released.bag.id });
      await assert.rejects(rediagnose(store, released.item.code, "OK_VENDA_DIRETA"), { message: `Este laudo esta na bag ${released.bag.name}, ja liberada.` });
      after = await lotById(store, released.transfer.id);
      assert.equal(after.status, "bagged");
      assert.equal(after.baggedIntoTransferLotId, released.bag.id);
      const saved = await sql("select diagnosis_condition from triage_items where id = $1", [released.item.id]);
      assert.equal(saved.rows[0].diagnosis_condition, "OK_COM_DETALHES", "o diagnostico nao pode ter sido salvo");

      const skip = await baggedTransfer(store, { sku: "SKU-SEM" });
      assert.equal((await rediagnose(store, skip.item.code, "SEM_TRANSFER")).status, "skipped");
      after = await lotById(store, skip.transfer.id);
      assert.equal(after.status, "waiting_store");
      assert.equal(after.baggedIntoTransferLotId, "");
      assert.equal((await detail(store, skip.bag.id)).items.length, 0);
    }, { settings });
  });

  test("rediagnosis after the bag was synced creates a new triage transfer", async () => {
    await withPgBagStore(async (store) => {
      const { item, transfer, bag } = await baggedTransfer(store);
      await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
      await store.receivePublicTransferLotScan({ transferLotId: bag.id, code: item.code });
      await store.markTransferLotSynced("owner-1", bag.id);
      const other = await rediagnose(store, item.code, "OK_VENDA_DIRETA");
      assert.equal(other.status, "created");
      assert.notEqual(other.lot.id, transfer.id);
      assert.equal(other.lot.status, "waiting_store");
      assert.equal(other.lot.depositoDestino, "VENDA B2B");
      const old = await lotById(store, transfer.id);
      assert.equal(old.status, "bagged");
      assert.equal(old.baggedIntoTransferLotId, bag.id);
      const again = await rediagnose(store, item.code, "OK_VENDA_DIRETA");
      assert.equal(again.status, "updated");
      assert.equal(again.lot.id, other.lot.id);
      const bagAfter = await lotById(store, bag.id);
      assert.equal(bagAfter.status, "synced");
      assert.equal(bagAfter.items.length, 1);
    });
  });

  test("public receive piece by piece moves each piece once and ends synced", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      const flow = flowDeps(store);
      for (const laudo of laudos) await receivePieceAndSync({ transferLotId: bag.id, code: laudo.item.code }, flow.deps);
      await flow.drain();
      assert.equal(flow.queue.length, 0);
      assert.equal((await lotById(store, bag.id)).status, "synced");
      await assertEachPieceMovedOnce(store, flow.moved, laudos);
      assert.equal((await bagMissingActivities()).length, 0);
    });
  });

  test("authenticated receive piece by piece moves each piece once; mixed with public restores nothing", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store, 3);
      const flow = flowDeps(store);
      const first = await receiveScanForOperator(privateScan(bag, laudos[0].item.code), flow.deps);
      assert.equal(first.transfer.ok, true);
      assert.notEqual((await lotById(store, bag.id)).status, "synced");
      await receivePieceAndSync({ transferLotId: bag.id, code: laudos[1].item.code }, flow.deps);
      await receiveScanForOperator(privateScan(bag, laudos[2].item.code), flow.deps);
      await flow.drain();
      assert.equal(flow.queue.length, 0);
      assert.equal((await lotById(store, bag.id)).status, "synced");
      await assertEachPieceMovedOnce(store, flow.moved, laudos);
      assert.equal((await bagMissingActivities()).length, 0);
    });
  });

  test("authenticated receive undoes the scan when it fails before Bling", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      const flow = flowDeps(store, { blingFails: true });
      flow.deps.enqueueStockTransferSync = async () => { throw new Error("fila caiu"); };
      await assert.rejects(receiveScanForOperator(privateScan(bag, laudos[0].item.code), flow.deps), { message: "fila caiu" });
      const after = await lotById(store, bag.id);
      assert.ok(after.items.every((item) => !item.quantidadeConferida));
      assert.deepEqual(flow.moved, []);
      await store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id });
      await assert.rejects(store.undoPublicTransferLotScan({ transferLotId: bag.id, itemId: after.items[0].id }), { message: "Esta transferencia ja foi enviada ao Bling." });
      assert.equal((await lotById(store, bag.id)).status, "synced");
    });
  });

  // Bag de destino com WMS (como VENDA B2B em producao): cada peca recebida vira unidade na posicao, e as
  // tabelas WMS sao garantidas pelo pool antes do begin (o detector reprova DDL dentro da transacao).
  test("bag to a WMS destination: piece received with a position by the public and authenticated paths, undo removes the unit", async () => {
    const settings = bagTestSettings({
      wmsDeposits: [{ depositName: "VENDA B2B", prefix: "B2B", rowsConfig: [{ label: "A", columns: 26, positions: 4 }, { label: "B", columns: 20, positions: 4 }] }]
    });
    await withPgBagStore(async (store) => {
      const laudos = [];
      for (let index = 0; index < 3; index += 1) laudos.push(await diagnosedLaudo(store, { sku: `SKU-WMS-${index}`, diagnosisCondition: "OK_VENDA_DIRETA" }));
      const bag = await newBag(store, "VENDA_B2B");
      assert.equal((await detail(store, bag.id)).wmsEnabled, true);
      for (const laudo of laudos) await scan(store, bag, laudo.item.code);
      await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });

      // falha antes do Bling desfaz a bipagem: a unidade WMS sai e fica o estorno
      const down = flowDeps(store, { blingFails: true });
      down.deps.enqueueStockTransferSync = async () => { throw new Error("fila caiu"); };
      await assert.rejects(receiveScanForOperator({ ...privateScan(bag, laudos[2].item.code), wmsLocation: "B2B-A-3-1" }, down.deps), { message: "fila caiu" });
      assert.equal((await sql("select count(*)::int as total from wms_units where deposit_name = 'VENDA B2B'")).rows[0].total, 0);
      assert.deepEqual((await sql("select type from wms_movements order by created_at")).rows.map((row) => row.type), ["entrada", "estorno_entrada"]);

      const flow = flowDeps(store);
      await receiveScanForOperator({ ...privateScan(bag, laudos[0].item.code), wmsLocation: "B2B-A-1-1" }, flow.deps);
      await receivePieceAndSync({ transferLotId: bag.id, code: laudos[1].item.code, wmsLocation: "B2B-B-2-1" }, flow.deps);
      await receivePieceAndSync({ transferLotId: bag.id, code: laudos[2].item.code, wmsLocation: "B2B-A-3-1" }, flow.deps);
      await flow.drain();
      assert.equal((await lotById(store, bag.id)).status, "synced");
      await assertEachPieceMovedOnce(store, flow.moved, laudos);
      const items = (await detail(store, bag.id)).items;
      assert.deepEqual(items.map((item) => item.wmsLocation).sort(), ["B2B-A-1-1", "B2B-A-3-1", "B2B-B-2-1"]);
      const units = await sql("select location, status, triage_item_id from wms_units where deposit_name = 'VENDA B2B' order by location");
      assert.deepEqual(units.rows.map((row) => [row.location, row.status]), [["B2B-A-1-1", "stored"], ["B2B-A-3-1", "stored"], ["B2B-B-2-1", "stored"]]);
      assert.deepEqual(units.rows.map((row) => row.triage_item_id).sort(), laudos.map((laudo) => laudo.item.id).sort());
    }, { settings });
  });

  test("confirm exact total marks every piece and ends synced; wrong total and total after pieces are refused", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      const flow = flowDeps(store);
      for (const total of [1, 3]) {
        await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, total), flow.deps), { message: BAG_TOTAL_MISMATCH_REFUSAL });
      }
      let after = await lotById(store, bag.id);
      assert.equal(after.status, "waiting_store");
      assert.equal(after.divergenceCount, 0);
      assert.equal(after.receivedTotal, null);
      assert.equal(flow.queue.length, 0);
      const { result } = await confirmTotalAndQueue(confirmArgs(bag, 2), flow.deps);
      assert.ok(result.lot.items.every((item) => item.quantidadeConferida === item.quantidade));
      assert.equal(result.lot.bagLabel, "Loja");
      assert.equal(flow.queue.length, 1);
      await flow.drain();
      assert.equal((await lotById(store, bag.id)).status, "synced");
      await assertEachPieceMovedOnce(store, flow.moved, laudos);
      assert.equal((await bagMissingActivities()).length, 0);

      const second = await releasedBag(store);
      const flow2 = flowDeps(store);
      await receivePieceAndSync({ transferLotId: second.bag.id, code: second.laudos[0].item.code }, flow2.deps);
      await assert.rejects(confirmTotalAndQueue(confirmArgs(second.bag, 2), flow2.deps), { message: BAG_TOTAL_AFTER_PIECES_REFUSAL });
      assert.equal(flow2.queue.length, 0);
      assert.deepEqual(flow2.moved, [second.laudos[0].item.id]);
      after = await lotById(store, second.bag.id);
      assert.equal(after.receivedTotal, null);
    });
  });

  test("synced with a missing piece restores it; queue worker records bag_missing_triage", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: laudos[0].item.code });
      const lot = await detail(store, bag.id);
      const flow = flowDeps(store);
      const job = { id: "job-x", userId: "owner-1", payload: { transferLotId: bag.id, items: transferItemsForBling(lot, { requireReceived: true }), markLotSynced: true, actorUserId: "operator-1" } };
      await runStockTransferJob({ job, integration: {} }, flow.deps);
      assert.deepEqual(flow.moved, [laudos[0].item.id]);
      assert.equal((await lotById(store, laudos[1].transfer.id)).status, "waiting_store");
      assert.equal((await lotById(store, laudos[1].transfer.id)).baggedIntoTransferLotId, "");
      assert.equal((await lotById(store, laudos[0].transfer.id)).status, "bagged");
      assert.equal((await lotById(store, bag.id)).status, "synced");
      const activities = await bagMissingActivities();
      assert.equal(activities.length, 1);
      assert.equal(activities[0].owner_user_id, "owner-1");
      assert.equal(activities[0].operator_user_id, "operator-1");
      assert.deepEqual(activities[0].metadata, { transferLotId: bag.id, triageTransferLotId: laudos[1].transfer.id });

      const untouched = await releasedBag(store);
      assert.deepEqual((await store.markTransferLotSynced("owner-1", untouched.bag.id)).restoredTriageTransferLotIds, []);
      for (const laudo of untouched.laudos) assert.equal((await lotById(store, laudo.transfer.id)).status, "bagged");
    });
  });

  test("close with missing restores only unreceived laudos; untouched restores all; exit, plain and synced are refused", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      await setStatus(bag.id, "checking");
      await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: laudos[0].item.code });
      const result = await store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id });
      assert.deepEqual(result.restoredTriageTransferLotIds, [laudos[1].transfer.id]);
      assert.equal(result.lot.status, "synced");
      assert.ok(result.lot.syncedAt);
      assert.equal((await lotById(store, bag.id)).status, "synced");
      assert.equal((await lotById(store, laudos[1].transfer.id)).status, "waiting_store");
      assert.equal((await lotById(store, laudos[0].transfer.id)).status, "bagged");
      await assert.rejects(store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id }), { message: "Esta bag ja foi enviada." });

      const untouched = await releasedBag(store);
      const all = await store.closeBagWithMissing({ userId: "owner-1", transferLotId: untouched.bag.id });
      assert.deepEqual([...all.restoredTriageTransferLotIds].sort(), untouched.laudos.map((laudo) => laudo.transfer.id).sort());
      for (const laudo of untouched.laudos) assert.equal((await lotById(store, laudo.transfer.id)).status, "waiting_store");

      const dispatched = await releasedBag(store, 1);
      await sql("update transfer_lots set dispatched_at = now() where id = $1", [dispatched.bag.id]);
      const refusal = "So bag recebida no destino pode ser fechada com faltantes.";
      await assert.rejects(store.closeBagWithMissing({ userId: "owner-1", transferLotId: dispatched.bag.id }), { message: refusal });
      assert.equal((await lotById(store, dispatched.bag.id)).status, "waiting_store");
      const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
      await assert.rejects(store.closeBagWithMissing({ userId: "owner-1", transferLotId: plain.id }), { message: refusal });
    });
  });

  test("confirm-total exact whose queue fails undoes the confirmation; total-confirmed bag cannot be closed", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      const divergent = await releasedBag(store, 1);
      await store.reportTransferLotDivergence({ transferLotId: divergent.bag.id, type: "falta", description: "faltou uma caixa" });
      const failing = flowDeps(store, { enqueueFails: true });
      const originalWarn = console.warn;
      console.warn = () => {};
      try {
        await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, 2), failing.deps), { message: BAG_TOTAL_QUEUE_FAILED });
        await assert.rejects(confirmTotalAndQueue(confirmArgs(divergent.bag, 1), failing.deps), { message: BAG_TOTAL_QUEUE_FAILED });
      } finally {
        console.warn = originalWarn;
      }
      assert.deepEqual(failing.moved, []);
      for (const [lotId, status] of [[bag.id, "waiting_store"], [divergent.bag.id, "divergent"]]) {
        const row = (await sql("select status, received_total, received_at, received_by_name from transfer_lots where id = $1", [lotId])).rows[0];
        assert.deepEqual({ ...row }, { status, received_total: null, received_at: null, received_by_name: "" });
        const items = (await sql("select quantidade_conferida from transfer_items where transfer_lot_id = $1", [lotId])).rows;
        assert.ok(items.length && items.every((item) => Number(item.quantidade_conferida) === 0));
      }
      // nada foi ao Bling: recebe peca a peca e cada peca move uma vez
      const flow = flowDeps(store);
      for (const laudo of laudos) await receivePieceAndSync({ transferLotId: bag.id, code: laudo.item.code }, flow.deps);
      await flow.drain();
      assert.equal((await lotById(store, bag.id)).status, "synced");
      await assertEachPieceMovedOnce(store, flow.moved, laudos);

      // desfazer so a propria confirmacao: outra confirmacao (received_at diferente) nao e desfeita
      const other = await releasedBag(store, 1);
      const confirmed = await store.confirmPublicTransferLotTotal({ transferLotId: other.bag.id, receivedTotal: 1, reporterName: "Loja" });
      await assert.rejects(store.undoBagTotalConfirmation({ transferLotId: other.bag.id, previous: confirmed.bagUndo.previous, confirmedAt: "2020-01-01T00:00:00.000Z" }), /nao pode ser desfeita/);
      assert.equal((await lotById(store, other.bag.id)).status, "ready_sync");
      // defesa extra: conferida pelo total (job pendente ou sem job) nao fecha por aqui
      await assert.rejects(store.closeBagWithMissing({ userId: "owner-1", transferLotId: other.bag.id }), { message: BAG_CLOSE_TOTAL_REFUSAL });
      assert.equal((await lotById(store, other.bag.id)).status, "ready_sync");
      assert.equal((await lotById(store, other.laudos[0].transfer.id)).status, "bagged");
    });
  });

  test("confirm-total whose queue wrote the job and then threw removes the job in the undo transaction", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      const single = await releasedBag(store, 1);
      await store.enqueueBlingSyncJob({ userId: "owner-1", lotId: null, productId: "transfer:outra-bag:all", sku: "TRANSFER-outra-bag-all", type: "stock_transfer", payload: { transferLotId: "outra-bag", items: [] } });
      const flow = flowDeps(store);
      flow.deps.enqueueStockTransferSync = enqueueThenThrow(store);
      const originalWarn = console.warn;
      console.warn = () => {};
      try {
        await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, 2), flow.deps), { message: BAG_TOTAL_QUEUE_FAILED });
        await assert.rejects(confirmTotalAndQueue(confirmArgs(single.bag, 1), flow.deps), { message: BAG_TOTAL_QUEUE_FAILED });
      } finally {
        console.warn = originalWarn;
      }
      const jobs = (await sql("select payload->>'transferLotId' as lot from bling_sync_jobs where type = 'stock_transfer'")).rows.map((row) => row.lot);
      assert.deepEqual(jobs, ["outra-bag"]);
      for (const lotId of [bag.id, single.bag.id]) {
        const row = (await sql("select status, received_total from transfer_lots where id = $1", [lotId])).rows[0];
        assert.deepEqual({ ...row }, { status: "waiting_store", received_total: null });
        const items = (await sql("select quantidade_conferida from transfer_items where transfer_lot_id = $1", [lotId])).rows;
        assert.ok(items.length && items.every((item) => Number(item.quantidade_conferida) === 0));
      }
      // sem job vivo: bipar peca a peca move cada peca uma vez e nada volta para pendente
      for (const laudo of laudos) await receivePieceAndSync({ transferLotId: bag.id, code: laudo.item.code }, flow.deps);
      assert.equal((await lotById(store, bag.id)).status, "synced");
      await assertEachPieceMovedOnce(store, flow.moved, laudos);
      assert.equal((await bagMissingActivities()).length, 0);
    });
  });

  test("bag with a divergence report syncs on full receipt; closing with nothing missing just marks synced; open bag refused", async () => {
    await withPgBagStore(async (store) => {
      const { bag, laudos } = await releasedBag(store);
      await store.reportTransferLotDivergence({ transferLotId: bag.id, type: "falta", description: "achei que faltava" });
      assert.equal((await lotById(store, bag.id)).status, "divergent");
      const flow = flowDeps(store);
      await receivePieceAndSync({ transferLotId: bag.id, code: laudos[0].item.code }, flow.deps);
      const last = await receiveScanForOperator(privateScan(bag, laudos[1].item.code), flow.deps);
      assert.ok(last.lot.divergenceCount > 0);
      assert.equal(last.lot.status, "synced");
      await flow.drain();
      assert.equal((await lotById(store, bag.id)).status, "synced");
      await assertEachPieceMovedOnce(store, flow.moved, laudos);
      assert.equal((await bagMissingActivities()).length, 0);

      // marcar falhou depois que o Bling moveu a ultima peca: "Fechar bag" (0 faltantes) so marca, nada volta
      const stuck = await releasedBag(store);
      const stuckFlow = flowDeps(store);
      await receivePieceAndSync({ transferLotId: stuck.bag.id, code: stuck.laudos[0].item.code }, stuckFlow.deps);
      stuckFlow.deps.markTransferLotSynced = async () => { throw new Error("banco caiu"); };
      const originalError = console.error;
      console.error = () => {};
      try {
        await receivePieceAndSync({ transferLotId: stuck.bag.id, code: stuck.laudos[1].item.code }, stuckFlow.deps);
      } finally {
        console.error = originalError;
      }
      assert.equal((await lotById(store, stuck.bag.id)).status, "ready_sync");
      const closed = await store.closeBagWithMissing({ userId: "owner-1", transferLotId: stuck.bag.id });
      assert.deepEqual(closed.restoredTriageTransferLotIds, []);
      assert.equal(closed.lot.status, "synced");
      await assertEachPieceMovedOnce(store, stuckFlow.moved, stuck.laudos);

      const open = await baggedTransfer(store, { sku: "SKU-OPEN" });
      await assert.rejects(store.closeBagWithMissing({ userId: "owner-1", transferLotId: open.bag.id }), { message: BAG_CLOSE_OPEN_REFUSAL });
      assert.equal((await lotById(store, open.bag.id)).status, "open");
      assert.equal((await lotById(store, open.transfer.id)).status, "bagged");
    });
  });

  test("auction exit: release refused, dispatch syncs Bling and is not receivable at destination", async () => {
    await withPgBagStore(async (store) => {
      const exit = await baggedTransfer(store, { sku: "SKU-EXIT", diagnosisCondition: "OK_LEILAO", bagDestination: "BIDU_LEILAO" });
      await assert.rejects(store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: exit.bag.id }), /Use Registrar saida para esta bag\./);
      assert.equal((await lotById(store, exit.bag.id)).status, "open");
      await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: exit.bag.id, auctionName: "  ", carrierName: "Joao" }), /Informe para qual leilao vai\./);
      await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: exit.bag.id, auctionName: "X", carrierName: " " }), /Informe quem levou\./);
      const empty = await newBag(store, "BIDU_LEILAO");
      await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: empty.id, auctionName: "X", carrierName: "Y" }), /Bag sem itens/);
      const loja = await baggedTransfer(store, { sku: "SKU-LOJA" });
      await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: loja.bag.id, auctionName: "X", carrierName: "Y" }), /so vale para bag de saida/);

      const flow = flowDeps(store);
      const request = { userId: "owner-1", auctionName: " Leilao X ", carrierName: " Joao ", dispatchedByUserId: "operator-1", user: { id: "operator-1", role: "operator" } };
      const outcome = await dispatchBagAndSync({ ...request, transferLotId: exit.bag.id }, flow.deps);
      assert.equal(outcome.status, 200);
      assert.deepEqual(flow.moved, [exit.item.id]);
      assert.equal(flow.queue.length, 0);
      assert.deepEqual(flow.activities, [{ action: "bag_dispatch", metadata: { transferLotId: exit.bag.id, auctionName: "Leilao X", carrierName: "Joao" } }]);
      const sent = await detail(store, exit.bag.id);
      assert.equal(sent.status, "synced");
      assert.equal(sent.dispatchAuction, "Leilao X");
      assert.equal(sent.dispatchCarrier, "Joao");
      assert.equal(sent.dispatchedByUserId, "operator-1");
      assert.ok(sent.dispatchedAt);
      await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: exit.bag.id, auctionName: "A", carrierName: "B" }), /ja foi liberada ou enviada/);

      const failing = await baggedTransfer(store, { sku: "SKU-EXIT-2", diagnosisCondition: "OK_LEILAO", bagDestination: "BIDU_LEILAO" });
      const down = flowDeps(store, { blingFails: true });
      const queued = await dispatchBagAndSync({ ...request, transferLotId: failing.bag.id }, down.deps);
      assert.equal(queued.status, 202);
      assert.equal(down.queue.length, 1);
      assert.equal(down.queue[0].payload.markLotSynced, true);
      const ready = await detail(store, failing.bag.id);
      assert.equal(ready.status, "ready_sync");
      assert.ok(ready.items.every((item) => item.quantidadeConferida === item.quantidade));
      const message = "Bag de saida nao e recebida no destino.";
      const code = failing.item.code;
      await assert.rejects(store.receiveTransferLotScan({ userId: "owner-1", transferLotId: failing.bag.id, code }), { message });
      await assert.rejects(store.receivePublicTransferLotScan({ transferLotId: failing.bag.id, code }), { message });
      await assert.rejects(store.forceReceivePublicTransferLotScan({ transferLotId: failing.bag.id, code: "SKU-OUTRO", reason: "motivo qualquer" }), { message });
      await assert.rejects(store.confirmPublicTransferLotTotal({ transferLotId: failing.bag.id, receivedTotal: 1 }), { message });
      await assert.rejects(store.reportTransferLotDivergence({ transferLotId: failing.bag.id, type: "falta", description: "faltou peca" }), { message });
      const still = await lotById(store, failing.bag.id);
      assert.equal(still.status, "ready_sync");
      assert.equal(still.divergenceCount, 0);
      assert.equal(still.receivedTotal, null);
      // a fila drena depois e fecha a bag
      const retry = flowDeps(store);
      for (const job of down.queue) await runStockTransferJob({ job, integration: {} }, retry.deps);
      assert.equal((await lotById(store, failing.bag.id)).status, "synced");
      assert.deepEqual(retry.moved, [failing.item.id]);
    });
  });

  test("two concurrent scans of the same laudo into two bags: exactly one wins, no deadlock", async () => {
    await withPgBagStore(async (store) => {
      for (let round = 0; round < 15; round += 1) {
        const { item, transfer } = await diagnosedLaudo(store, { sku: `SKU-CONC-${round}` });
        const bags = [await newBag(store), await newBag(store)];
        const outcomes = await Promise.allSettled(bags.map((bag) => scan(store, bag, item.code)));
        const won = outcomes.map((outcome, index) => ({ outcome, bag: bags[index] })).filter(({ outcome }) => outcome.status === "fulfilled");
        const lost = outcomes.filter((outcome) => outcome.status === "rejected");
        assert.equal(won.length, 1, `rodada ${round}: ${lost.map((outcome) => outcome.reason?.message).join(" | ")}`);
        assert.equal(lost.length, 1);
        const winner = won[0].bag;
        assert.equal(lost[0].reason.code, undefined, `rodada ${round}: erro do banco ${lost[0].reason.code} ${lost[0].reason.message}`);
        assert.equal(lost[0].reason.message, `Este laudo ja esta na bag ${winner.name}.`);
        const rows = await sql("select transfer_lot_id from transfer_items where triage_item_id = $1 and transfer_lot_id = any($2::text[])", [item.id, bags.map((bag) => bag.id)]);
        assert.deepEqual(rows.rows.map((row) => row.transfer_lot_id), [winner.id]);
        const auto = await sql("select status, bagged_into_transfer_lot_id from transfer_lots where id = $1", [transfer.id]);
        assert.equal(auto.rows[0].status, "bagged");
        assert.equal(auto.rows[0].bagged_into_transfer_lot_id, winner.id);
      }

      // Sobreposicao garantida: um terceiro segura o laudo ate as duas bipagens estarem na fila do lock.
      const holder = new pg.Client({ connectionString: PG_URL, ssl: false });
      await holder.connect();
      try {
        const { item, transfer } = await diagnosedLaudo(store, { sku: "SKU-CONC-FORCADO" });
        const bags = [await newBag(store), await newBag(store)];
        await holder.query("begin");
        await holder.query("select id from triage_items where id = $1 for update", [item.id]);
        const scans = bags.map((bag) => scan(store, bag, item.code));
        for (let tries = 0; ; tries += 1) {
          const waiting = await sql("select count(*)::int as total from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
          if (waiting.rows[0].total >= 2) break;
          assert.ok(tries < 200, "as duas bipagens nao chegaram ao lock do laudo");
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await holder.query("commit");
        const outcomes = await Promise.allSettled(scans);
        const winnerIndex = outcomes.findIndex((outcome) => outcome.status === "fulfilled");
        assert.ok(winnerIndex >= 0);
        const loser = outcomes[1 - winnerIndex];
        assert.equal(loser.status, "rejected");
        assert.equal(loser.reason.message, `Este laudo ja esta na bag ${bags[winnerIndex].name}.`);
        assert.equal((await lotById(store, transfer.id)).baggedIntoTransferLotId, bags[winnerIndex].id);
      } finally {
        await holder.query("rollback").catch(() => {});
        await holder.end();
      }
    });
  });

  test("concurrent scan and rediagnosis to another deposit end consistent, without deadlock", async () => {
    await withPgBagStore(async (store) => {
      for (let round = 0; round < 10; round += 1) {
        const { item, transfer } = await diagnosedLaudo(store, { sku: `SKU-REDIAG-${round}` });
        const bag = await newBag(store);
        const outcomes = await Promise.allSettled([scan(store, bag, item.code), rediagnose(store, item.code, "OK_VENDA_DIRETA")]);
        assert.equal(outcomes[1].status, "fulfilled", `rodada ${round}: rediagnostico falhou: ${outcomes[1].reason?.message}`);
        if (outcomes[0].status === "rejected") {
          assert.equal(outcomes[0].reason.code, undefined, `rodada ${round}: erro do banco ${outcomes[0].reason.message}`);
          assert.equal(outcomes[0].reason.message, "Este laudo e de VENDA B2B, nao de SOLDIM MATRIZ.");
        }
        assert.equal((await detail(store, bag.id)).items.length, 0, `rodada ${round}: laudo ficou na bag`);
        const auto = await lotById(store, transfer.id);
        assert.equal(auto.status, "waiting_store");
        assert.equal(auto.baggedIntoTransferLotId, "");
        assert.equal(auto.depositoDestino, "VENDA B2B");
      }
    });
  });

  // O automatico e atualizado com o peek da bag lido sem lock; se o scan ensacar no meio, a transacao
  // e refeita (sem "mudou de bag" para o operador). Ordem forcada: um terceiro segura o laudo, o scan
  // entra na fila do lock, o update do automatico faz o peek (ainda sem bag) e entra atras do scan.
  test("triage transfer update racing a scan (stale bag peek) is retried and keeps the laudo bagged", async () => {
    await withPgBagStore(async (store) => {
      const holder = new pg.Client({ connectionString: PG_URL, ssl: false });
      await holder.connect();
      const waitingOnLock = async (count) => {
        for (let tries = 0; tries < 200; tries += 1) {
          const waiting = await sql("select count(*)::int as total from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
          if (waiting.rows[0].total >= count) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.fail(`esperava ${count} conexoes aguardando lock`);
      };
      try {
        for (const [round, diagnosisCondition, keepsBag] of [[0, "OK_COM_DETALHES", true], [1, "OK_VENDA_DIRETA", false]]) {
          const { item, transfer } = await diagnosedLaudo(store, { sku: `SKU-PEEK-${round}` });
          const bag = await newBag(store);
          const rediagnosed = { ...item, diagnosisCondition };
          await holder.query("begin");
          await holder.query("select id from triage_items where id = $1 for update", [item.id]);
          const scanning = scan(store, bag, item.code);
          await waitingOnLock(1);
          const updating = store.createOrUpdateTriageTransfer({ userId: "owner-1", item: rediagnosed, createdByUserId: "operator-1" });
          await waitingOnLock(2);
          await holder.query("commit");
          const outcomes = await Promise.allSettled([scanning, updating]);
          for (const outcome of outcomes) assert.equal(outcome.status, "fulfilled", `rodada ${round}: ${outcome.reason?.message}`);
          const auto = await lotById(store, transfer.id);
          assert.equal(auto.status, keepsBag ? "bagged" : "waiting_store");
          assert.equal(auto.baggedIntoTransferLotId, keepsBag ? bag.id : "");
          assert.equal((await detail(store, bag.id)).items.length, keepsBag ? 1 : 0);
        }
      } finally {
        await holder.query("rollback").catch(() => {});
        await holder.end();
      }
    });
  });

  // O scan acha o laudo pelo codigo antes de travar; o rediagnostico que commita nesse meio tempo tem de valer.
  test("scan decides with the laudo read under lock, not the one read before a concurrent rediagnosis", async () => {
    await withPgBagStore(async (store) => {
      const holder = new pg.Client({ connectionString: PG_URL, ssl: false });
      await holder.connect();
      try {
        const { item, transfer } = await diagnosedLaudo(store, { sku: "SKU-RELIDO" });
        const bag = await newBag(store);
        await holder.query("begin");
        await holder.query("select id from triage_items where id = $1 for update", [item.id]);
        const scanning = scan(store, bag, item.code);
        for (let tries = 0; ; tries += 1) {
          const waiting = await sql("select count(*)::int as total from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
          if (waiting.rows[0].total >= 1) break;
          assert.ok(tries < 200, "scan nao chegou ao lock do laudo");
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await holder.query("update triage_items set diagnosis_condition = 'OK_VENDA_DIRETA', destination = 'VENDA_B2B' where id = $1", [item.id]);
        await holder.query("update transfer_lots set deposito_destino = 'VENDA B2B' where id = $1", [transfer.id]);
        await holder.query("commit");
        await assert.rejects(scanning, { message: "Este laudo e de VENDA B2B, nao de SOLDIM MATRIZ." });
        assert.equal((await detail(store, bag.id)).items.length, 0);
        assert.equal((await lotById(store, transfer.id)).status, "waiting_store");
      } finally {
        await holder.query("rollback").catch(() => {});
        await holder.end();
      }
    });
  });
});
