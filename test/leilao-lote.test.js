import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

async function withStore(lots, run, extra = {}) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-leilao-lote-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
    const store = await import(storeUrl.href);
    await store.writeDb({
      users: [{ id: "owner-1", name: "Dono", email: "d@example.com" }],
      lots: lots.map((lot) => ({ userId: "owner-1", createdAt: "2026-12-01T00:00:00.000Z", ...lot })),
      products: [],
      ...extra,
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

test("marca e desmarca lote de leilao", async () => {
  await withStore(
    [
      { id: "A", nomeArquivo: "Lote A", prefixoSku: "LEI01" },
      { id: "B", nomeArquivo: "Lote B", prefixoSku: "AMZ06L" }
    ],
    async ({ updateUserLotAuction, getUserLotSummaries }) => {
      const marked = await updateUserLotAuction("owner-1", "A", true);
      assert.equal(marked.leilao, true);
      const summaries = await getUserLotSummaries("owner-1");
      assert.equal(summaries.find((lot) => lot.id === "A").leilao, true);
      assert.notEqual(summaries.find((lot) => lot.id === "B").leilao, true);
      const unmarked = await updateUserLotAuction("owner-1", "A", false);
      assert.equal(unmarked.leilao, false);
    }
  );
});

test("recusa leilao com prefixo usado em outro lote", async () => {
  await withStore(
    [
      { id: "A", nomeArquivo: "Lote A", prefixoSku: "LEI01" },
      { id: "C", nomeArquivo: "Lote C", prefixoSku: " lei01 " }
    ],
    async ({ updateUserLotAuction }) => {
      await assert.rejects(
        () => updateUserLotAuction("owner-1", "A", true),
        { message: "Lote de leilao precisa de prefixo de SKU exclusivo. O prefixo LEI01 ja e usado no lote Lote C." }
      );
      // Desmarcar nao checa prefixo.
      const lot = await updateUserLotAuction("owner-1", "A", false);
      assert.equal(lot.leilao, false);
    }
  );
});

test("lote de outra conta nao e encontrado", async () => {
  await withStore([{ id: "A", nomeArquivo: "Lote A", prefixoSku: "LEI01" }], async ({ updateUserLotAuction }) => {
    await assert.rejects(() => updateUserLotAuction("owner-2", "A", true), /Lote nao encontrado\./);
  });
});

test("recusa marcar lote de leilao sem prefixo de SKU", async () => {
  await withStore([{ id: "A", nomeArquivo: "Lote A", prefixoSku: "  " }], async ({ updateUserLotAuction }) => {
    await assert.rejects(() => updateUserLotAuction("owner-1", "A", true), { message: "Lote de leilao precisa de prefixo de SKU." });
  });
});

test("recusa desmarcar lote que ja tem item de leilao promovido", async () => {
  const extra = {
    products: [{ id: "p1", userId: "owner-1", lotId: "A", sku: "LEI010001", createdAt: "2026-12-01T00:00:00.000Z" }],
    triageItems: [{ id: "t1", userId: "owner-1", code: "LAB-20261201-000001", sku: "lei010001", leilao: true, publicToken: "abcdefghijklmnopqrstuv", createdAt: "2026-12-01T00:00:00.000Z" }]
  };
  await withStore([{ id: "A", nomeArquivo: "Lote A", prefixoSku: "LEI01", leilao: true }], async ({ updateUserLotAuction }) => {
    await assert.rejects(
      () => updateUserLotAuction("owner-1", "A", false),
      (error) => error.status === 409 && error.message === "Este lote ja tem itens de leilao com laudo publico e nao pode ser desmarcado."
    );
  }, extra);
});

test("desmarca lote sem item promovido mesmo com item de triagem comum", async () => {
  const extra = {
    products: [{ id: "p1", userId: "owner-1", lotId: "A", sku: "LEI010001", createdAt: "2026-12-01T00:00:00.000Z" }],
    triageItems: [{ id: "t1", userId: "owner-1", code: "LAB-20261201-000001", sku: "LEI010001", leilao: false, publicToken: "", createdAt: "2026-12-01T00:00:00.000Z" }]
  };
  await withStore([{ id: "A", nomeArquivo: "Lote A", prefixoSku: "LEI01", leilao: true }], async ({ updateUserLotAuction }) => {
    const lot = await updateUserLotAuction("owner-1", "A", false);
    assert.equal(lot.leilao, false);
  }, extra);
});

test("criar lote ja marcado como leilao exige prefixo livre na conta", async () => {
  await withStore(
    [
      { id: "A", nomeArquivo: "Lote A", prefixoSku: "AMZ06L" },
      { id: "X", nomeArquivo: "Lote de outra conta", prefixoSku: "LEI99", userId: "owner-2" }
    ],
    async (store) => {
      await assert.rejects(
        store.assertAuctionSkuPrefixFree("owner-1", " amz06l "),
        (error) => error.status === 409 && error.message === "Lote de leilao precisa de prefixo de SKU exclusivo. O prefixo AMZ06L ja e usado no lote Lote A."
      );
      await assert.rejects(
        store.assertAuctionSkuPrefixFree("owner-1", "  "),
        (error) => error.status === 400 && error.message === "Lote de leilao precisa de prefixo de SKU."
      );
      await store.assertAuctionSkuPrefixFree("owner-1", "LEI031226");
      await store.assertAuctionSkuPrefixFree("owner-1", "LEI99");
    }
  );
});
