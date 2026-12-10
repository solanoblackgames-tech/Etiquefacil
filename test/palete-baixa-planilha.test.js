import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { describe } from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";

// Peca de lote com planilha bipada num pallet pela tela sem planilha: a unidade sai da RZ da
// planilha e entra no pallet. Antes virava uma unidade nova (qtd_total + 1) e a RZ da planilha
// ficava pendente; a bipagem tambem sumia de Perfil > Operadores.

const STORE_PATH = path.resolve("src", "store.js");

const USERS = [
  { id: "owner-1", role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-12-01T00:00:00.000Z" },
  { id: "operator-1", parentUserId: "owner-1", role: "operator", operatorCode: 1001, name: "Ana", email: "ana@example.com", createdAt: "2026-12-01T00:00:00.000Z" }
];
const LOT = { id: "lot-1", userId: "owner-1", nomeArquivo: "LOTE-TESTE", fornecedor: "", prefixoSku: "TST", percentualArremate: 0, custoMedioUnitario: 10, proximoSequencialSku: 10, createdAt: "2026-12-10T09:00:00.000Z" };
const sheetProduct = (id, codigoMl, qtdTotal) => ({ id, lotId: LOT.id, codigoMl, sku: `TST${id}`, descricao: `Produto ${id}`, valorUnit: 100, precoCusto: 10, qtdTotal, origem: "planilha", createdAt: "2026-12-10T09:00:00.000Z" });
const sheetItem = (id, productId, codigoRz, qtdEsperada, qtdConferida = 0) => ({ id, lotId: LOT.id, productId, codigoRz, enderecoWms: "", qtdEsperada, qtdConferida, condicaoGrade: "", valorTotal: 100 * qtdEsperada, tipoItem: "esperado", createdAt: "2026-12-10T09:00:00.000Z" });

const SCENARIO = {
  products: [
    sheetProduct("p1", "ML-UM", 1),
    sheetProduct("p2", "ML-DOIS", 2),
    sheetProduct("p3", "ML-CONFERIDO", 1),
    { id: "p4", lotId: LOT.id, createdByUserId: "operator-1", operatorUserId: "operator-1", codigoMl: "ML-PALETE", sku: "TST0004", descricao: "Sem planilha", valorUnit: 50, precoCusto: 5, qtdTotal: 1, origem: "lote_sem_planilha_manual", createdAt: "2026-12-10T10:00:00.000Z" }
  ],
  rzItems: [
    sheetItem("i1", "p1", "RZ-1", 1),
    sheetItem("i2", "p2", "RZ-2", 2),
    sheetItem("i3", "p3", "RZ-3", 1, 1),
    { id: "i4", lotId: LOT.id, productId: "p4", codigoRz: "PALLET-A", enderecoWms: "", qtdEsperada: 1, qtdConferida: 1, condicaoGrade: "", valorTotal: 50, tipoItem: "lote_sem_planilha", createdAt: "2026-12-10T10:00:00.000Z" }
  ]
};

async function assertScenario(store, readItems, readProduct) {
  const scan = (codigoMl, codigoRz) => store.addDiverseLotItem({ userId: "owner-1", createdByUserId: "operator-1", operatorUserId: "operator-1", lotId: LOT.id, codigoMl, codigoRz, allowDuplicate: true });

  // 1 unidade na planilha: sai da RZ-1 e entra no pallet, sem somar ao lote
  const moved = await scan("ML-UM", "PALLET-B");
  assert.equal(moved.status, "mesmo_sku_novo_rz");
  assert.equal(moved.movedFromRz, "RZ-1");
  assert.equal(moved.quantityApplied, 1);
  assert.equal((await readProduct("p1")).qtdTotal, 1);
  let items = await readItems("p1");
  assert.deepEqual(items.map((item) => [item.codigoRz, item.qtdEsperada, item.qtdConferida, item.tipoItem]), [
    ["RZ-1", 0, 0, "esperado"],
    ["PALLET-B", 1, 1, "lote_sem_planilha"]
  ]);
  assert.equal(items.reduce((sum, item) => sum + Number(item.valorTotal), 0), 100, "valor do lote nao muda");

  // 2 unidades: a segunda vai pela bipagem da RZ do pallet e tambem sai da planilha
  await scan("ML-DOIS", "PALLET-B");
  const second = await store.scanLotRz({ userId: "owner-1", lotId: LOT.id, codigoRz: "PALLET-B", codigoMl: "ML-DOIS" });
  assert.equal(second.scan.status, "ok");
  assert.equal(second.scan.movedFromRz, "RZ-2");
  assert.equal((await readProduct("p2")).qtdTotal, 2);
  items = await readItems("p2");
  assert.deepEqual(items.map((item) => [item.codigoRz, item.qtdEsperada, item.qtdConferida]), [["RZ-2", 0, 0], ["PALLET-B", 2, 2]]);

  // sem unidade pendente na planilha, a terceira e excedente como antes
  const third = await store.scanLotRz({ userId: "owner-1", lotId: LOT.id, codigoRz: "PALLET-B", codigoMl: "ML-DOIS" });
  assert.equal(third.scan.status, "excedente");
  assert.equal(third.scan.movedFromRz, undefined);

  // unidade da planilha ja conferida: o pallet soma unidade nova (comportamento antigo)
  const extra = await scan("ML-CONFERIDO", "PALLET-B");
  assert.equal(extra.movedFromRz, undefined);
  assert.equal((await readProduct("p3")).qtdTotal, 2);

  // produto sem planilha em outro pallet: segue somando unidade nova
  const noSheet = await scan("ML-PALETE", "PALLET-B");
  assert.equal(noSheet.movedFromRz, undefined);
  assert.equal((await readProduct("p4")).qtdTotal, 2);
}

test("JSON: item da planilha bipado no pallet sai da RZ da planilha", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-palete-planilha-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-palete-planilha`;
    const store = await import(storeUrl.href);
    await store.writeDb({ users: USERS, lots: [LOT], products: structuredClone(SCENARIO.products), rzItems: structuredClone(SCENARIO.rzItems), scans: [], labels: [], operatorActivities: [] });
    const readItems = async (productId) => (await store.readDb()).rzItems.filter((item) => item.productId === productId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const readProduct = async (productId) => (await store.readDb()).products.find((product) => product.id === productId);
    await assertScenario(store, readItems, readProduct);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("JSON: Perfil > Operadores conta a bipagem de item da planilha no pallet", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-palete-planilha-stats-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-palete-planilha-stats`;
    const store = await import(storeUrl.href);
    const activity = (id, productId, status) => ({ id, ownerUserId: "owner-1", operatorUserId: "operator-1", action: "scan_ml", metadata: { lotId: LOT.id, productId, source: "diverse_lot", status }, createdAt: "2026-12-10T13:00:00.000Z" });
    await store.writeDb({
      users: USERS,
      lots: [LOT],
      products: structuredClone(SCENARIO.products),
      rzItems: [],
      scans: [],
      labels: [],
      operatorActivities: [
        activity("a1", "p1", "mesmo_sku_novo_rz"),
        activity("a2", "p2", "mesmo_sku_novo_rz"),
        activity("a3", "p2", "conferido_rz"),
        // produto do proprio operador: ja contado pelo produto, nao conta de novo
        activity("a4", "p4", "mesmo_sku_novo_rz")
      ]
    });
    const [operator] = await store.listOperatorsForUser("owner-1", { startDate: "2026-12-10", endDate: "2026-12-10" });
    // 3 bipagens de produto da planilha + 1 do produto sem planilha (qtdTotal 1)
    assert.equal(operator.stats.registrationScans, 3);
    assert.equal(operator.stats.entryItems, 4);
    assert.equal(operator.stats.entryDailyTotals["2026-12-10"], 4);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

// Postgres de verdade (opt-in), banco descartavel proprio (o teste recria o schema public):
//   PALETE_PG_URL=postgresql://gv@127.0.0.1:5436/etq_palete_test node --test test/palete-baixa-planilha.test.js
const PG_URL = process.env.PALETE_PG_URL || "";
const ENV_KEYS = ["DATABASE_URL", "PGSSL"];

describe("Postgres: item da planilha bipado no pallet", { skip: !PG_URL }, () => {
  test("baixa a unidade da planilha e o painel conta quem bipou", async () => {
    const parsed = new URL(PG_URL);
    assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname));
    assert.equal(parsed.pathname, "/etq_palete_test");
    const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    process.env.DATABASE_URL = PG_URL;
    process.env.PGSSL = "false";
    const admin = new pg.Client({ connectionString: PG_URL, ssl: false });
    await admin.connect();
    try {
      await admin.query("drop schema if exists public cascade");
      await admin.query("create schema public");
      const storeUrl = pathToFileURL(STORE_PATH);
      storeUrl.search = `?test=${Date.now()}-palete-planilha-pg`;
      const store = await import(storeUrl.href);
      await store.ensureStore();
      for (const user of USERS) {
        await admin.query(
          `insert into users (id, tenant_id, tenant_name, parent_user_id, role, operator_code, name, email, password_hash, created_at)
           values ($1, 'owner-1', 'Loja', $2, $3, $4, $5, $6, 'x', $7)`,
          [user.id, user.parentUserId || null, user.role, user.operatorCode || null, user.name, user.email, user.createdAt]
        );
      }
      await admin.query(
        `insert into lots (id, user_id, nome_arquivo, fornecedor, prefixo_sku, percentual_arremate, custo_medio_unitario, proximo_sequencial_sku, created_at)
         values ($1, $2, $3, '', $4, 0, 10, 10, $5)`,
        [LOT.id, LOT.userId, LOT.nomeArquivo, LOT.prefixoSku, LOT.createdAt]
      );
      for (const product of SCENARIO.products) {
        await admin.query(
          `insert into products (id, lot_id, created_by_user_id, operator_user_id, codigo_ml, sku, descricao, valor_unit, preco_custo, qtd_total, origem, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [product.id, product.lotId, product.createdByUserId || null, product.operatorUserId || null, product.codigoMl, product.sku, product.descricao, product.valorUnit, product.precoCusto, product.qtdTotal, product.origem, product.createdAt]
        );
      }
      for (const item of SCENARIO.rzItems) {
        await admin.query(
          `insert into rz_items (id, lot_id, product_id, codigo_rz, qtd_esperada, qtd_conferida, valor_total, tipo_item, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [item.id, item.lotId, item.productId, item.codigoRz, item.qtdEsperada, item.qtdConferida, item.valorTotal, item.tipoItem, item.createdAt]
        );
      }
      const readItems = async (productId) => (await admin.query(
        "select codigo_rz as \"codigoRz\", qtd_esperada as \"qtdEsperada\", qtd_conferida as \"qtdConferida\", tipo_item as \"tipoItem\", valor_total as \"valorTotal\" from rz_items where product_id = $1 order by created_at, id",
        [productId]
      )).rows;
      const readProduct = async (productId) => (await admin.query("select qtd_total as \"qtdTotal\" from products where id = $1", [productId])).rows[0];
      await assertScenario(store, readItems, readProduct);

      const today = new Date().toISOString();
      const activity = (id, productId, status) => admin.query(
        `insert into operator_activities (id, owner_user_id, operator_user_id, action, metadata, created_at) values ($1, 'owner-1', 'operator-1', 'scan_ml', $2, $3)`,
        [id, JSON.stringify({ lotId: LOT.id, productId, source: "diverse_lot", status }), today]
      );
      await admin.query("delete from operator_activities");
      await activity("a1", "p1", "mesmo_sku_novo_rz");
      await activity("a2", "p2", "mesmo_sku_novo_rz");
      await activity("a3", "p2", "conferido_rz");
      await activity("a4", "p4", "mesmo_sku_novo_rz");
      const [operator] = await store.listOperatorsForUser("owner-1", {});
      // 3 bipagens de produto da planilha; p4 (sem planilha, qtdTotal 2 depois do cenario) conta pelo produto
      assert.equal(operator.stats.registrationScans, 3);
      assert.equal(operator.stats.entryItems, 5);
      assert.equal(Object.values(operator.stats.entryDailyTotals).reduce((sum, total) => sum + total, 0), 5);
    } finally {
      await admin.end();
      for (const key of ENV_KEYS) {
        if (originalEnv[key] === undefined) delete process.env[key];
        else process.env[key] = originalEnv[key];
      }
    }
  });
});
