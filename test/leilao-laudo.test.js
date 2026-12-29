import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQ";
const CONDITION = "QUEBRADO_DANIFICADO";

async function withStore(run, { auctionLeilao = true } = {}) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-leilao-laudo-"));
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
      lots: [lot("A", "LEI01", auctionLeilao), lot("B", "AMZ06L", false)],
      products: [product("p1", "A", "LEI010001"), product("p2", "B", "AMZ06L0001")],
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
const laudo = (store, code, extra = {}) =>
  store.updateTriageDiagnosis({
    userId: "owner-1",
    code,
    operatorUserId: "owner-1",
    payload: { diagnosisCondition: CONDITION, diagnosis: "Tela trincada", serial: "SN-1", ...extra }
  });

test("laudo de leilao sem foto e recusado", async () => {
  await withStore(async (store) => {
    const item = await create(store, "LEI010001");
    await assert.rejects(() => laudo(store, item.code), /Item de leilao precisa da foto do teste\./);
    await assert.rejects(() => laudo(store, item.code, { diagnosisPhoto: "" }), /Item de leilao precisa da foto do teste\./);
    await assert.rejects(
      () => store.updateTriageDiagnosis({ userId: "owner-1", code: item.code, payload: { diagnosisCondition: CONDITION }, photoOnly: true }),
      /Item de leilao precisa da foto do teste\./
    );
  });
});

test("laudo de leilao com foto passa", async () => {
  await withStore(async (store) => {
    const item = await create(store, "LEI010001");
    const done = await laudo(store, item.code, { diagnosisPhoto: PHOTO });
    assert.equal(done.diagnosisPhoto, PHOTO);
  });
});

test("re-laudo sem foto mantem a foto", async () => {
  await withStore(async (store) => {
    const item = await create(store, "LEI010001");
    await laudo(store, item.code, { diagnosisPhoto: PHOTO });
    const again = await laudo(store, item.code, { diagnosis: "Tela trincada e risco" });
    assert.equal(again.diagnosisPhoto, PHOTO);
    assert.equal(again.diagnosis, "Tela trincada e risco");
  });
});

test("item comum sem foto e recusado", async () => {
  await withStore(async (store) => {
    const item = await create(store, "AMZ06L0001");
    await assert.rejects(() => laudo(store, item.code), /Tire a foto do teste antes de salvar o laudo\./);
    await laudo(store, item.code, { diagnosisPhoto: PHOTO });
    const again = await laudo(store, item.code, { diagnosis: "Tela trincada e risco" });
    assert.equal(again.diagnosisPhoto, PHOTO);
    assert.equal(again.diagnosis, "Tela trincada e risco");
  });
});

test("leilao nao transfere", async () => {
  await withStore(async (store) => {
    const item = await create(store, "LEI010001");
    const done = await laudo(store, item.code, { diagnosisPhoto: PHOTO });
    const before = JSON.stringify(await store.listTransferLots({ userId: "owner-1" }));
    const result = await store.createOrUpdateTriageTransfer({ userId: "owner-1", item: done, createdByUserId: "owner-1" });
    assert.deepEqual(result, { status: "skipped", reason: "leilao" });
    assert.equal(JSON.stringify(await store.listTransferLots({ userId: "owner-1" })), before);
    const db = await store.readDb();
    assert.equal((db.transferLots || []).length, 0);
  });
});

test("item comum continua transferindo (nao pula por leilao)", async () => {
  await withStore(async (store) => {
    const item = await create(store, "AMZ06L0001");
    const done = await laudo(store, item.code, { diagnosisPhoto: PHOTO });
    const result = await store.createOrUpdateTriageTransfer({ userId: "owner-1", item: done, createdByUserId: "owner-1" });
    assert.notEqual(result.reason, "leilao");
  });
});

test("item antigo promovido no laudo", async () => {
  await withStore(
    async (store) => {
      const item = await create(store, "LEI010001");
      assert.equal(item.leilao, false);
      const db = await store.readDb();
      db.lots.find((l) => l.id === "A").leilao = true;
      await store.writeDb(db);
      const promoted = await store.ensureTriageItemAuction("owner-1", item.code);
      assert.equal(promoted.leilao, true);
      await assert.rejects(() => laudo(store, item.code), /Item de leilao precisa da foto do teste\./);
      const done = await laudo(store, item.code, { diagnosisPhoto: PHOTO });
      const result = await store.createOrUpdateTriageTransfer({ userId: "owner-1", item: done, createdByUserId: "owner-1" });
      assert.deepEqual(result, { status: "skipped", reason: "leilao" });
    },
    { auctionLeilao: false }
  );
});
