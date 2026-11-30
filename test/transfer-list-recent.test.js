import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import pg from "pg";

// 30/11: a conta da operação tinha 5.433 agrupamentos (~15 MB por abertura da lista) e a tela ficava lenta.
// A lista padrão passa a trazer só os recentes e os ainda em andamento; os antigos são achados pela busca.

const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

async function importStore(cwd) {
  const storeUrl = pathToFileURL(path.join(cwd, "src", "store.js"));
  storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
  return import(storeUrl.href);
}

const lots = [
  { id: "recent", name: "Agrupamento recente", status: "waiting_store", createdAt: ago(2) },
  { id: "old-synced", name: "Agrupamento antigo enviado", status: "synced", createdAt: ago(90) },
  { id: "old-open", name: "Agrupamento antigo aberto", status: "open", createdAt: ago(120) },
  { id: "old-waiting", name: "Chamado RMA velho", descricao: "RMA 30-08", status: "waiting_store", createdAt: ago(95) }
];
const items = [
  { id: "i1", transferLotId: "old-synced", sku: "SKU-ANTIGO-77", codigoMl: "ML77", ean: "789000077", descricao: "TV 50 polegadas", quantidade: 1 },
  { id: "i2", transferLotId: "recent", sku: "SKU-NOVO-1", codigoMl: "ML1", descricao: "Monitor", quantidade: 2 },
  { id: "i3", transferLotId: "old-waiting", sku: "SKU-TV-9", codigoMl: "MLTV9", descricao: "Televisão Samsung", quantidade: 1 }
];

function checkDefaultAndSearch(store, owner) {
  return (async () => {
    const recent = (await store.listTransferLots(owner, { recentDays: 30 })).map((lot) => lot.id).sort();
    assert.deepEqual(recent, ["old-open", "recent"]);

    const bySku = await store.listTransferLots(owner, { query: "antigo-77" });
    assert.deepEqual(bySku.map((lot) => lot.id), ["old-synced"]);
    assert.equal(bySku[0].items[0].sku, "SKU-ANTIGO-77");

    const byEan = await store.listTransferLots(owner, { query: "789000077" });
    assert.deepEqual(byEan.map((lot) => lot.id), ["old-synced"]);

    const byName = await store.listTransferLots(owner, { query: "rma 30-08" });
    assert.deepEqual(byName.map((lot) => lot.id), ["old-waiting"]);

    // A tela ignora acentos na busca; o servidor também precisa ignorar.
    const byAccent = await store.listTransferLots(owner, { query: "televisao" });
    assert.deepEqual(byAccent.map((lot) => lot.id), ["old-waiting"]);

    const capped = await store.listTransferLots(owner, { query: "agrupamento", limit: 2 });
    assert.equal(capped.length, 2);

    const all = await store.listTransferLots(owner);
    assert.equal(all.length, 4);
  })();
}

test("transfer list: recent or in-progress by default, old ones by search (local store)", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-transfer-recent-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const store = await importStore(originalCwd);
    await store.writeDb({
      users: [{ id: "owner", name: "Dono" }],
      transferLots: lots.map((lot) => ({ userId: "owner", depositoOrigem: "Geral", depositoDestino: "RMA", ...lot })),
      transferItems: items
    });
    await checkDefaultAndSearch(store, "owner");
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

// Roda contra um Postgres vazio de teste: TRANSFER_LIST_TEST_DATABASE_URL=postgres://... npm test
test("transfer list: recent or in-progress by default, old ones by search (PostgreSQL)", {
  skip: !process.env.TRANSFER_LIST_TEST_DATABASE_URL
}, async () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalPgSsl = process.env.PGSSL;
  process.env.DATABASE_URL = process.env.TRANSFER_LIST_TEST_DATABASE_URL;
  process.env.PGSSL = "false";
  const client = new pg.Client({ connectionString: process.env.TRANSFER_LIST_TEST_DATABASE_URL });
  try {
    const store = await importStore(process.cwd());
    await store.listTransferLots("ninguem"); // cria as tabelas
    await client.connect();
    await client.query("delete from transfer_lots where user_id = 'recent-owner'");
    await client.query(
      `insert into users (id, tenant_id, tenant_name, name, email, password_hash)
       values ('recent-owner', 'recent-tenant', 'Teste', 'Dono', 'recent-owner@teste.local', 'x') on conflict (id) do nothing`
    );
    for (const lot of lots) {
      await client.query(
        "insert into transfer_lots (id, user_id, name, descricao, deposito_origem, deposito_destino, status, created_at) values ($1, 'recent-owner', $2, $3, 'Geral', 'RMA', $4, $5)",
        [lot.id, lot.name, lot.descricao || "", lot.status, lot.createdAt]
      );
    }
    for (const item of items) {
      await client.query(
        "insert into transfer_items (id, transfer_lot_id, codigo_ml, sku, descricao, ean, quantidade) values ($1, $2, $3, $4, $5, $6, $7)",
        [item.id, item.transferLotId, item.codigoMl, item.sku, item.descricao, item.ean || "", item.quantidade]
      );
    }
    await checkDefaultAndSearch(store, "recent-owner");
  } finally {
    await client.query("delete from transfer_lots where user_id = 'recent-owner'").catch(() => {});
    await client.end().catch(() => {});
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalPgSsl === undefined) delete process.env.PGSSL;
    else process.env.PGSSL = originalPgSsl;
  }
});

test("transfer item columns are ensured once per process, not on every list", async () => {
  const store = await importStore(process.cwd());
  let calls = 0;
  const target = { query: async () => { calls++; return { rows: [] }; } };
  await store.ensureTransferItemWmsColumnsPg(target);
  await store.ensureTransferItemWmsColumnsPg(target);
  await store.ensureTransferItemWmsColumnsPg(target);
  assert.equal(calls, 1);
});
