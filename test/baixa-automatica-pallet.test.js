import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { describe } from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";

// Lote com baixa automatica ligada: a peca bipada no pallet errado conta no pallet da planilha que
// ainda a espera, sem trocar de tela. Peca que sobra so vira excedente com confirmacao.

const STORE_PATH = path.resolve("src", "store.js");
const USERS = [{ id: "owner-1", role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-12-01T00:00:00.000Z" }];
const LOT = { id: "lot-1", userId: "owner-1", nomeArquivo: "LOTE-TESTE", fornecedor: "", prefixoSku: "TST", percentualArremate: 0, custoMedioUnitario: 10, proximoSequencialSku: 10, createdAt: "2026-12-10T09:00:00.000Z" };
const product = (id, codigoMl) => ({ id, lotId: LOT.id, codigoMl, sku: `TST${id}`, descricao: `Produto ${id}`, valorUnit: 100, precoCusto: 10, qtdTotal: 3, origem: "planilha", createdAt: "2026-12-10T09:00:00.000Z" });
const item = (id, productId, codigoRz, qtdEsperada, qtdConferida, createdAt) => ({ id, lotId: LOT.id, productId, codigoRz, enderecoWms: "", qtdEsperada, qtdConferida, condicaoGrade: "", valorTotal: 100 * qtdEsperada, tipoItem: "esperado", createdAt });

const SCENARIO = {
  products: [product("p1", "ML-TV"), product("p2", "ML-OUTRO"), product("p3", "ML-FECHADO"), product("p4", "ML-DISPUTA")],
  rzItems: [
    item("i1", "p1", "RZ-COMPLETO", 1, 1, "2026-12-10T09:00:00.000Z"),
    item("i2", "p1", "RZ-FECHADO", 1, 0, "2026-12-10T09:00:01.000Z"),
    item("i3", "p1", "RZ-FALTA", 2, 0, "2026-12-10T09:00:02.000Z"),
    item("i4", "p1", "RZ-ATUAL", 1, 0, "2026-12-10T09:00:03.000Z"),
    item("i5", "p2", "RZ-ATUAL", 1, 0, "2026-12-10T09:00:04.000Z"),
    item("i6", "p3", "RZ-FECHADO", 1, 0, "2026-12-10T09:00:05.000Z"),
    item("i7", "p4", "RZ-A", 1, 0, "2026-12-10T09:00:06.000Z"),
    item("i8", "p4", "RZ-B", 1, 0, "2026-12-10T09:00:07.000Z")
  ]
};

async function assertScenario(store, readScans) {
  const scan = (codigoRz, codigoMl, extra = { palletAutomatico: true }) => store.scanLotRz({ userId: "owner-1", lotId: LOT.id, codigoRz, codigoMl, ...extra });
  const conferida = async (codigoRz, codigoMl) => {
    const lot = await store.getUserLotDetail("owner-1", LOT.id);
    return lot.items.find((entry) => entry.codigoRz === codigoRz && entry.product.codigoMl === codigoMl).qtdConferida;
  };
  await store.closePallet({ lotId: LOT.id, codigoRz: "RZ-FECHADO", userId: "owner-1", userName: "Loja" });

  // Desligada (padrao) e tela antiga: nada muda
  assert.equal((await scan("RZ-A", "ML-TV")).scan.status, "outro_rz");
  await assert.rejects(() => store.updateUserLotAutoPallet("outro-dono", LOT.id, true), /Lote nao encontrado/);
  assert.equal((await store.updateUserLotAutoPallet("owner-1", LOT.id, true)).baixaAutomaticaPallet, true);
  assert.equal((await scan("RZ-A", "ML-TV", {})).scan.status, "outro_rz");

  // Pallet aberto espera a peca: conta nele, mesmo com outro faltando antes na planilha
  const here = await scan("RZ-ATUAL", "ml-tv");
  assert.equal(here.scan.status, "ok");
  assert.equal(here.scan.codigoRz, "RZ-ATUAL");
  assert.equal(here.scan.palletAberto, undefined);

  // Pallet aberto ja completo: vai para o proximo com falta, pulando o completo e o fechado
  const there = await scan("RZ-ATUAL", "ML-TV");
  assert.equal(there.scan.status, "ok");
  assert.equal(there.scan.codigoRz, "RZ-FALTA");
  assert.equal(there.scan.palletAberto, "RZ-ATUAL");
  assert.equal(there.lot.items.find((entry) => entry.codigoRz === "RZ-FALTA").qtdConferida, 1);
  assert.equal(there.lot.baixaAutomaticaPallet, true);

  // Pallet aberto sem o produto na planilha
  assert.equal((await scan("RZ-A", "ML-TV")).scan.codigoRz, "RZ-FALTA");
  assert.equal(await conferida("RZ-FALTA", "ML-TV"), 2);

  // So falta no pallet fechado: avisa e nao conta
  const beforeClosed = (await readScans()).length;
  const closed = await scan("RZ-ATUAL", "ML-FECHADO");
  assert.equal(closed.scan.status, "confirmar_excedente");
  assert.equal(closed.scan.palletFechado, "RZ-FECHADO");
  assert.equal((await scan("RZ-ATUAL", "ML-TV")).scan.palletFechado, "RZ-FECHADO");
  assert.equal(await conferida("RZ-FECHADO", "ML-FECHADO"), 0);

  // Tudo conferido: pede confirmacao sem gravar; confirmada, vira excedente do pallet aberto
  assert.equal((await scan("RZ-ATUAL", "ML-OUTRO")).scan.status, "ok");
  const ask = await scan("RZ-ATUAL", "ML-OUTRO");
  assert.equal(ask.scan.status, "confirmar_excedente");
  assert.equal(ask.scan.palletFechado, "");
  assert.equal(await conferida("RZ-ATUAL", "ML-OUTRO"), 1);
  assert.equal((await readScans()).length, beforeClosed + 1);
  const excess = await scan("RZ-ATUAL", "ML-OUTRO", { palletAutomatico: true, confirmarExcedente: true });
  assert.equal(excess.scan.status, "excedente");
  assert.equal(excess.scan.codigoRz, "RZ-ATUAL");
  assert.equal(await conferida("RZ-ATUAL", "ML-OUTRO"), 2);

  assert.equal((await scan("RZ-ATUAL", "ML-NADA")).scan.status, "desconhecido");

  // O historico guarda o pallet que recebeu a baixa e o que estava na tela
  const automatic = (await readScans()).filter((entry) => entry.palletAberto);
  assert.deepEqual(automatic.map((entry) => [entry.codigoRz, entry.palletAberto]).sort(), [["RZ-FALTA", "RZ-A"], ["RZ-FALTA", "RZ-ATUAL"]]);
}

test("JSON: baixa automatica conta no pallet da planilha com peca faltando", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-baixa-automatica-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-baixa-automatica`;
    const store = await import(storeUrl.href);
    await store.writeDb({ users: USERS, lots: [LOT], products: structuredClone(SCENARIO.products), rzItems: structuredClone(SCENARIO.rzItems), scans: [], labels: [], operatorActivities: [] });
    await assertScenario(store, async () => (await store.readDb()).scans);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

// Postgres de verdade (opt-in), banco descartavel proprio (o teste recria o schema public):
//   PALETE_PG_URL=postgresql://gv@127.0.0.1:5436/etq_palete_test node --test test/baixa-automatica-sugestao.test.js
const PG_URL = process.env.PALETE_PG_URL || "";
const ENV_KEYS = ["DATABASE_URL", "PGSSL"];

describe("Postgres: baixa automatica no pallet", { skip: !PG_URL }, () => {
  test("conta no pallet com peca faltando, tambem com bipagens simultaneas", async () => {
    const parsed = new URL(PG_URL);
    assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname));
    assert.equal(parsed.pathname, "/etq_palete_test");
    const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    process.env.DATABASE_URL = PG_URL;
    process.env.PGSSL = "false";
    const admin = new pg.Client({ connectionString: PG_URL, ssl: false });
    await admin.connect();
    let store;
    try {
      await admin.query("drop schema if exists public cascade");
      await admin.query("create schema public");
      const storeUrl = pathToFileURL(STORE_PATH);
      storeUrl.search = `?test=${Date.now()}-baixa-automatica-pg`;
      store = await import(storeUrl.href);
      await store.ensureStore();
      for (const user of USERS) {
        await admin.query(
          `insert into users (id, tenant_id, tenant_name, role, name, email, password_hash, created_at) values ($1, 'owner-1', 'Loja', $2, $3, $4, 'x', $5)`,
          [user.id, user.role, user.name, user.email, user.createdAt]
        );
      }
      await admin.query(
        `insert into lots (id, user_id, nome_arquivo, fornecedor, prefixo_sku, percentual_arremate, custo_medio_unitario, proximo_sequencial_sku, created_at)
         values ($1, $2, $3, '', $4, 0, 10, 10, $5)`,
        [LOT.id, LOT.userId, LOT.nomeArquivo, LOT.prefixoSku, LOT.createdAt]
      );
      for (const p of SCENARIO.products) {
        await admin.query(
          `insert into products (id, lot_id, codigo_ml, sku, descricao, valor_unit, preco_custo, qtd_total, origem, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [p.id, p.lotId, p.codigoMl, p.sku, p.descricao, p.valorUnit, p.precoCusto, p.qtdTotal, p.origem, p.createdAt]
        );
      }
      for (const i of SCENARIO.rzItems) {
        await admin.query(
          `insert into rz_items (id, lot_id, product_id, codigo_rz, qtd_esperada, qtd_conferida, valor_total, tipo_item, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [i.id, i.lotId, i.productId, i.codigoRz, i.qtdEsperada, i.qtdConferida, i.valorTotal, i.tipoItem, i.createdAt]
        );
      }
      await assertScenario(store, async () =>
        (await admin.query('select codigo_rz as "codigoRz", pallet_aberto as "palletAberto" from scans')).rows
      );

      // Tres leitores ao mesmo tempo para duas vagas: cada vaga recebe uma, a terceira pede confirmacao
      const race = await Promise.all(["RZ-A", "RZ-B", "RZ-ATUAL"].map((codigoRz) =>
        store.scanLotRz({ userId: "owner-1", lotId: LOT.id, codigoRz, codigoMl: "ML-DISPUTA", palletAutomatico: true })
      ));
      assert.deepEqual(race.map((entry) => entry.scan.status).sort(), ["confirmar_excedente", "ok", "ok"]);
      const slots = await admin.query("select codigo_rz, qtd_conferida from rz_items where product_id = 'p4' order by codigo_rz");
      assert.deepEqual(slots.rows.map((row) => [row.codigo_rz, Number(row.qtd_conferida)]), [["RZ-A", 1], ["RZ-B", 1]]);
    } finally {
      await store?.closePgPool?.();
      await admin.end();
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
