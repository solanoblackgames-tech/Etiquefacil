import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

function product(overrides) {
  return {
    sku: "SKU",
    descricao: "Produto",
    valorUnit: 10,
    precoCusto: 0,
    qtdTotal: 1,
    categoria: "",
    subcategoria: "",
    ncm: "",
    origem: "planilha",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides
  };
}

test("findKnownProductCategory reaproveita a categoria ja cadastrada na mesma conta", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-known-category-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;

  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-known-category`;
    const { writeDb, findKnownProductCategory } = await import(storeUrl.href);

    await writeDb({
      users: [{ id: "user-1" }, { id: "user-2" }],
      lots: [
        { id: "lot-old", userId: "user-1", nomeArquivo: "Antigo.xlsx" },
        { id: "lot-new", userId: "user-1", nomeArquivo: "Novo.xlsx" },
        { id: "lot-other", userId: "user-2", nomeArquivo: "Outra conta.xlsx" }
      ],
      products: [
        product({ id: "p-old-cat", lotId: "lot-old", codigoMl: "MLTESTE001", categoria: "Eletrodomesticos", subcategoria: "Pequenos", ncm: "85094050", createdAt: "2026-11-01T00:00:00.000Z" }),
        product({ id: "p-old-empty", lotId: "lot-old", codigoMl: "MLTESTE001", createdAt: "2026-11-20T00:00:00.000Z" }),
        product({ id: "p-new", lotId: "lot-new", codigoMl: " MLTESTE001 " }),
        product({ id: "p-desc-cat", lotId: "lot-old", codigoMl: "OUTRO1", descricao: "Brinquedo de teste azul", categoria: "Brinquedos" }),
        product({ id: "p-desc-new", lotId: "lot-new", codigoMl: "SEMHIST", descricao: "  Brinquedo de teste azul " }),
        product({ id: "p-other-account", lotId: "lot-other", codigoMl: "SOOUTRA", categoria: "Nao vazar" }),
        product({ id: "p-new-2", lotId: "lot-new", codigoMl: "SOOUTRA", descricao: "Sem nada" })
      ],
      rzItems: [],
      scans: [],
      labels: [],
      catalogProducts: [{ id: "c1", codigoMl: "CATALOGO1", descricao: "Do catalogo", categoria: "Casa", subcategoria: "", ncm: "" }],
      catalogRequests: [],
      catalogRejectedRequests: []
    });

    const byCode = await findKnownProductCategory("user-1", { productId: "p-new", codigoMl: " MLTESTE001 ", descricao: "Produto" });
    assert.deepEqual(byCode, { categoria: "Eletrodomesticos", subcategoria: "Pequenos", ncm: "85094050", source: "mesmo_codigo" });

    const byCatalog = await findKnownProductCategory("user-1", { productId: "x", codigoMl: "catalogo1", descricao: "" });
    assert.equal(byCatalog?.categoria, "Casa");
    assert.equal(byCatalog?.source, "catalogo");

    const byDescription = await findKnownProductCategory("user-1", { productId: "p-desc-new", codigoMl: "SEMHIST", descricao: "  Brinquedo de teste azul " });
    assert.equal(byDescription?.categoria, "Brinquedos");
    assert.equal(byDescription?.source, "mesma_descricao");

    const otherAccount = await findKnownProductCategory("user-1", { productId: "p-new-2", codigoMl: "SOOUTRA", descricao: "Sem nada" });
    assert.equal(otherAccount, null);

    const itself = await findKnownProductCategory("user-1", { productId: "p-old-cat", codigoMl: "MLTESTE001", descricao: "" });
    assert.equal(itself, null, "o proprio produto nao conta como cadastro anterior");
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
