import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// Lista sem o codigo da etiqueta (ex.: lote eShop do Mercado Livre): o operador bipa o codigo ML
// da caixa, o sistema nao acha, e o operador escolhe a linha da lista. O codigo passa a ser o
// Codigo ML daquela linha e as proximas caixas caem direto nela, sem virar excedente duplicado.

const USERS = [{ id: "owner-1", role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-12-01T00:00:00.000Z" }];
const LOT = { id: "lot-1", userId: "owner-1", nomeArquivo: "ESHOP-TESTE", fornecedor: "", prefixoSku: "TST", percentualArremate: 0, custoMedioUnitario: 10, proximoSequencialSku: 10, createdAt: "2026-12-10T09:00:00.000Z" };
const product = (id, codigoMl, origem = "planilha") => ({ id, lotId: LOT.id, codigoMl, sku: `TST${id}`, descricao: `Produto ${id}`, valorUnit: 157.61, precoCusto: 47.28, qtdTotal: 2, origem, createdAt: "2026-12-10T09:00:00.000Z" });
const item = (id, productId, codigoRz, qtdEsperada, qtdConferida, tipoItem = "esperado") => ({ id, lotId: LOT.id, productId, codigoRz, enderecoWms: "", qtdEsperada, qtdConferida, condicaoGrade: "", valorTotal: 100 * qtdEsperada, tipoItem, createdAt: "2026-12-10T09:00:00.000Z" });

async function withJsonStore(run) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-vincular-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
    const store = await import(storeUrl.href);
    await store.writeDb({
      users: USERS,
      lots: [LOT],
      products: [product("p1", "ESHOP-1687"), product("p2", "ML-JA-USADO"), product("p3", "ML-EXCEDENTE", "excedente_externo")],
      rzItems: [item("i1", "p1", "RZ-001", 2, 0), item("i2", "p2", "RZ-001", 1, 0), item("i3", "p3", "RZ-001", 0, 1, "excedente_externo"), item("i4", "p1", "RZ-002", 1, 0)],
      scans: [],
      labels: [],
      operatorActivities: []
    });
    await run(store);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

test("codigo desconhecido ligado a linha da lista passa a cair nela", async () => {
  await withJsonStore(async (store) => {
    const scan = (codigoMl) => store.scanLotRz({ userId: "owner-1", lotId: LOT.id, codigoRz: "RZ-001", codigoMl });
    assert.equal((await scan("dtdu54021")).scan.status, "desconhecido");

    const linked = await store.linkLotRzItemCode({ userId: "owner-1", lotId: LOT.id, codigoRz: "RZ-001", itemId: "i1", codigoMl: " dtdu54021 " });
    assert.equal(linked.product.codigoMl, "DTDU54021");
    assert.equal(linked.previousCodigoMl, "ESHOP-1687");

    const first = await scan("DTDU54021");
    assert.equal(first.scan.status, "ok");
    const second = await scan("DTDU54021");
    assert.equal(second.scan.status, "ok");

    const db = await store.readDb();
    assert.equal(db.rzItems.find((row) => row.id === "i1").qtdConferida, 2);
    assert.equal(db.products.length, 3, "nenhum excedente novo foi criado");
  });
});

test("codigo que ja pertence a outro produto do lote nao pode ser ligado", async () => {
  await withJsonStore(async (store) => {
    await assert.rejects(
      store.linkLotRzItemCode({ userId: "owner-1", lotId: LOT.id, codigoRz: "RZ-001", itemId: "i1", codigoMl: "ml-ja-usado" }),
      /TSTp2/
    );
    await assert.rejects(
      store.linkLotRzItemCode({ userId: "owner-1", lotId: LOT.id, codigoRz: "RZ-001", itemId: "i1", codigoMl: "TSTp3" }),
      /TSTp3/
    );
  });
});

test("so linhas da lista do pallet podem receber o codigo", async () => {
  await withJsonStore(async (store) => {
    await assert.rejects(
      store.linkLotRzItemCode({ userId: "owner-1", lotId: LOT.id, codigoRz: "RZ-001", itemId: "i3", codigoMl: "NOVO1" }),
      /lista/
    );
    await assert.rejects(
      store.linkLotRzItemCode({ userId: "owner-1", lotId: LOT.id, codigoRz: "RZ-001", itemId: "i4", codigoMl: "NOVO1" }),
      /Item nao encontrado/
    );
    await assert.rejects(
      store.linkLotRzItemCode({ userId: "owner-1", lotId: LOT.id, codigoRz: "RZ-001", itemId: "i1", codigoMl: "  " }),
      /Informe/
    );
  });
});
