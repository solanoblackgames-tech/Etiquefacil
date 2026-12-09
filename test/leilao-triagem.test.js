import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

async function withStore(run) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-leilao-triagem-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
    const store = await import(storeUrl.href);
    const lot = (id, prefixoSku, leilao) => ({ id, userId: "owner-1", nomeArquivo: `Lote ${id}`, prefixoSku, leilao, createdAt: "2026-12-01T00:00:00.000Z" });
    const product = (id, lotId, sku) => ({ id, userId: "owner-1", lotId, sku, descricao: `Produto ${sku}`, createdAt: "2026-12-01T00:00:00.000Z" });
    await store.writeDb({
      users: [{ id: "owner-1", name: "Dono", email: "d@example.com" }],
      lots: [lot("A", "LEI01", true), lot("B", "AMZ06L", false), lot("C", "LEI01", false)],
      products: [
        product("p1", "A", "LEI010001"),
        product("p2", "B", "AMZ06L0001"),
        product("p3", "A", "LEI010002"),
        product("p4", "C", "LEI010002")
      ],
      rzItems: [],
      scans: [],
      labels: []
    });
    await run(store);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

const create = (store, sku) => store.createTriageItem({ userId: "owner-1", createdByUserId: "owner-1", payload: { sku } });

test("item de lote de leilao nasce com leilao e token", async () => {
  await withStore(async (store) => {
    const item = await create(store, "LEI010001");
    assert.equal(item.leilao, true);
    assert.match(item.publicToken, TOKEN_RE);
  });
});

test("item de lote comum nao tem token", async () => {
  await withStore(async (store) => {
    const item = await create(store, "AMZ06L0001");
    assert.equal(item.leilao, false);
    assert.equal(item.publicToken, "");
  });
});

test("sku repetido em lote comum nao marca", async () => {
  await withStore(async (store) => {
    const item = await create(store, "LEI010002");
    assert.equal(item.leilao, false);
    assert.equal(item.publicToken, "");
    assert.equal(await store.isAuctionSku("owner-1", "LEI010002"), false);
    assert.equal(await store.isAuctionSku("owner-1", " lei010001 "), true);
    assert.equal(await store.isAuctionSku("owner-1", "NAOEXISTE"), false);
    assert.equal(await store.isAuctionSku("owner-2", "LEI010001"), false);
  });
});

test("promove item antigo", async () => {
  await withStore(async (store) => {
    const db = await store.readDb();
    db.lots.find((lot) => lot.id === "A").leilao = false;
    await store.writeDb(db);
    const item = await create(store, "LEI010001");
    assert.equal(item.leilao, false);
    const marked = await store.readDb();
    marked.lots.find((lot) => lot.id === "A").leilao = true;
    await store.writeDb(marked);
    const promoted = await store.ensureTriageItemAuction("owner-1", item.code);
    assert.equal(promoted.leilao, true);
    assert.match(promoted.publicToken, TOKEN_RE);
    const again = await store.ensureTriageItemAuction("owner-1", item.code);
    assert.equal(again.publicToken, promoted.publicToken);
  });
});

test("busca por token", async () => {
  await withStore(async (store) => {
    const item = await create(store, "LEI010001");
    const found = await store.getTriageItemByPublicToken(item.publicToken);
    assert.equal(found.code, item.code);
    assert.equal(found.userId, "owner-1");
    assert.ok("diagnosisPhoto" in found);
    assert.equal(await store.getTriageItemByPublicToken("x"), null);
    assert.equal(await store.getTriageItemByPublicToken(""), null);
    assert.equal(await store.getTriageItemByPublicToken(item.publicToken.toUpperCase()), null);
  });
});
