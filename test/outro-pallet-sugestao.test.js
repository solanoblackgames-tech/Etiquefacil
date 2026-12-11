import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { describe } from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";

// Bipagem de um ML do lote no pallet errado: a recusa "outro_rz" diz em qual pallet a peca
// esta na planilha (primeiro o que ainda tem peca faltando), para o operador bipar la sem
// precisar da planilha.

const STORE_PATH = path.resolve("src", "store.js");
const USERS = [{ id: "owner-1", role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-12-01T00:00:00.000Z" }];
const LOT = { id: "lot-1", userId: "owner-1", nomeArquivo: "LOTE-TESTE", fornecedor: "", prefixoSku: "TST", percentualArremate: 0, custoMedioUnitario: 10, proximoSequencialSku: 10, createdAt: "2026-12-10T09:00:00.000Z" };
const product = (id, codigoMl) => ({ id, lotId: LOT.id, codigoMl, sku: `TST${id}`, descricao: `Produto ${id}`, valorUnit: 100, precoCusto: 10, qtdTotal: 3, origem: "planilha", createdAt: "2026-12-10T09:00:00.000Z" });
const item = (id, productId, codigoRz, qtdEsperada, qtdConferida, createdAt) => ({ id, lotId: LOT.id, productId, codigoRz, enderecoWms: "", qtdEsperada, qtdConferida, condicaoGrade: "", valorTotal: 100 * qtdEsperada, tipoItem: "esperado", createdAt });

const SCENARIO = {
  products: [product("p1", "ML-TV"), product("p2", "ML-OUTRO")],
  rzItems: [
    // RZ-COMPLETO vem primeiro na planilha, mas ja esta conferido: a sugestao e o RZ-FALTA
    item("i1", "p1", "RZ-COMPLETO", 1, 1, "2026-12-10T09:00:00.000Z"),
    item("i2", "p1", "RZ-FALTA", 2, 0, "2026-12-10T09:00:01.000Z"),
    item("i3", "p2", "RZ-ATUAL", 1, 0, "2026-12-10T09:00:02.000Z")
  ]
};

async function assertScenario(store) {
  const scan = (codigoRz, codigoMl) => store.scanLotRz({ userId: "owner-1", lotId: LOT.id, codigoRz, codigoMl });

  const refused = await scan("RZ-ATUAL", "ml-tv");
  assert.equal(refused.scan.status, "outro_rz");
  assert.deepEqual(refused.scan.suggestedRzs, [
    { codigoRz: "RZ-FALTA", pendente: 2 },
    { codigoRz: "RZ-COMPLETO", pendente: 0 }
  ]);

  // "Bipar la": a mesma bipagem no pallet sugerido conta normalmente
  const there = await scan("RZ-FALTA", "ML-TV");
  assert.equal(there.scan.status, "ok");
  assert.equal(there.scan.suggestedRzs, undefined);

  const again = await scan("RZ-ATUAL", "ML-TV");
  assert.deepEqual(again.scan.suggestedRzs[0], { codigoRz: "RZ-FALTA", pendente: 1 });

  // ML que nao e do lote continua desconhecido, sem sugestao
  const unknown = await scan("RZ-ATUAL", "ML-NADA");
  assert.equal(unknown.scan.status, "desconhecido");
  assert.equal(unknown.scan.suggestedRzs, undefined);
}

test("JSON: recusa de outro pallet sugere o pallet da planilha com peca faltando", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-outro-pallet-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-outro-pallet`;
    const store = await import(storeUrl.href);
    await store.writeDb({ users: USERS, lots: [LOT], products: structuredClone(SCENARIO.products), rzItems: structuredClone(SCENARIO.rzItems), scans: [], labels: [], operatorActivities: [] });
    await assertScenario(store);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

// Postgres de verdade (opt-in), banco descartavel proprio (o teste recria o schema public):
//   PALETE_PG_URL=postgresql://gv@127.0.0.1:5436/etq_palete_test node --test test/outro-pallet-sugestao.test.js
const PG_URL = process.env.PALETE_PG_URL || "";
const ENV_KEYS = ["DATABASE_URL", "PGSSL"];

describe("Postgres: recusa de outro pallet", { skip: !PG_URL }, () => {
  test("sugere o pallet da planilha com peca faltando", async () => {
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
      storeUrl.search = `?test=${Date.now()}-outro-pallet-pg`;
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
      await assertScenario(store);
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
