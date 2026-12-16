import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// Triagem: o mesmo codigo ML/EAN pode aparecer em modelos diferentes. SKU exato decide sozinho;
// codigo ML/EAN com mais de um modelo e ambiguo e o operador escolhe.

const OWNER = "owner-1";
const USERS = [{ id: OWNER, role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-12-01T00:00:00.000Z" }];
const LOTS = [
  { id: "lot-a", userId: OWNER, nomeArquivo: "LOTE-A", prefixoSku: "AAA", createdAt: "2026-12-01T09:00:00.000Z" },
  { id: "lot-b", userId: OWNER, nomeArquivo: "LOTE-B", prefixoSku: "BBB", createdAt: "2026-12-02T09:00:00.000Z" },
  { id: "lot-c", userId: OWNER, nomeArquivo: "LOTE-C", prefixoSku: "CCC", createdAt: "2026-12-03T09:00:00.000Z" }
];

const TCL = "Smart Tv Tcl 55 Polegadas Qled 4k P8k Google Tv 55p8k";
const LG = "Smart Tv 4k 55 LG Qned Mini Led Ai Qned70 2026 55qned70bsa";
const LG_B1 = "Smart Tv LG Qned70 55 Polegadas 4k Ai Gemini integrados webos 26 55qned70bsa";
const LG_B2 = "Smart Tv LG Qned70 55 Polegadas 4k Ai Gemini webos 26 55qned70bsa";

const prod = (id, lotId, sku, codigoMl, ean, descricao, createdAt) => ({
  id, lotId, sku, codigoMl, ean, descricao, valorUnit: 1000, precoCusto: 500, qtdTotal: 1, origem: "planilha", createdAt
});

async function withJsonStore(products, run) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-triagem-ambigua-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
    const store = await import(storeUrl.href);
    await store.writeDb({
      users: USERS, lots: LOTS, products,
      rzItems: [], scans: [], labels: [], operatorActivities: [], triageItems: [], triageEvents: []
    });
    await run(store);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

const sharedMl = () => [
  prod("p1", "lot-a", "AAA001", "MLTV00001", "7890000000001", TCL, "2026-12-01T10:00:00.000Z"),
  prod("p2", "lot-b", "BBB001", "MLTV00001", "7890000000002", LG, "2026-12-02T10:00:00.000Z")
];

test("SKU exato devolve o produto daquele SKU mesmo com codigo ML compartilhado e outro modelo mais novo", async () => {
  await withJsonStore(sharedMl(), async (store) => {
    const found = await store.lookupTriageProduct(OWNER, "AAA001");
    assert.equal(found.ambiguous, undefined);
    assert.equal(found.sku, "AAA001");
    assert.equal(found.descricao, TCL);
  });
});

test("codigo ML com 2 modelos e ambiguo e traz 1 candidato por modelo, do mais novo", async () => {
  await withJsonStore(sharedMl(), async (store) => {
    const found = await store.lookupTriageProduct(OWNER, "mltv00001");
    assert.equal(found.ambiguous, true);
    assert.deepEqual(found.candidates.map((c) => c.sku), ["BBB001", "AAA001"]);
    assert.equal(found.candidates[0].sourceLotName, "LOTE-B");
  });
});

test("codigo ML com 1 modelo em 2 lotes (descricao variando) nao e ambiguo e devolve o mais novo", async () => {
  const products = [
    prod("p1", "lot-a", "AAA001", "ML-LG", "", LG_B1, "2026-12-01T10:00:00.000Z"),
    prod("p2", "lot-b", "BBB001", "ML-LG", "", LG_B2, "2026-12-02T10:00:00.000Z")
  ];
  await withJsonStore(products, async (store) => {
    const found = await store.lookupTriageProduct(OWNER, "ML-LG");
    assert.equal(found.ambiguous, undefined);
    assert.equal(found.sku, "BBB001");
  });
});

test("EAN compartilhado por 2 modelos e ambiguo", async () => {
  const products = [
    prod("p1", "lot-a", "AAA001", "ML-1", "7891111111111", TCL, "2026-12-01T10:00:00.000Z"),
    prod("p2", "lot-b", "BBB001", "ML-2", "7891111111111", LG, "2026-12-02T10:00:00.000Z")
  ];
  await withJsonStore(products, async (store) => {
    const found = await store.lookupTriageProduct(OWNER, "7891111111111");
    assert.equal(found.ambiguous, true);
    assert.equal(found.candidates.length, 2);
  });
});

test("produto sem descricao nao forca ambiguidade", async () => {
  const products = [
    prod("p1", "lot-a", "AAA001", "ML-X", "", TCL, "2026-12-01T10:00:00.000Z"),
    prod("p2", "lot-b", "BBB001", "ML-X", "", "", "2026-12-02T10:00:00.000Z")
  ];
  await withJsonStore(products, async (store) => {
    const found = await store.lookupTriageProduct(OWNER, "ML-X");
    assert.equal(found.ambiguous, undefined);
    assert.equal(found.sku, "AAA001");
  });
});

test("createTriageItem com codigo ambiguo rejeita (409) e nao cria etiqueta", async () => {
  await withJsonStore(sharedMl(), async (store) => {
    await assert.rejects(
      store.createTriageItem({ userId: OWNER, payload: { sku: "MLTV00001" } }),
      (error) => error.code === "TRIAGE_CODE_AMBIGUOUS" && error.status === 409 && /2 modelos/.test(error.message)
    );
    const db = await store.readDb();
    assert.equal(db.triageItems.length, 0);
  });
});

test("createTriageItem com o SKU exato de um candidato cria com a descricao certa", async () => {
  await withJsonStore(sharedMl(), async (store) => {
    const created = await store.createTriageItem({ userId: OWNER, payload: { sku: "AAA001" } });
    assert.equal(created.sku, "AAA001");
    assert.equal(created.descricao, TCL);
    const db = await store.readDb();
    assert.equal(db.triageItems.length, 1);
  });
});

test("Philco com descricoes diferentes e mesmo EAN e o mesmo modelo (token p32crb)", async () => {
  const products = [
    prod("p1", "lot-a", "AAA001", "ML-P", "7892222222222", "smart tv philco 32 hd led roku tv alexa p32crb bivolt", "2026-12-01T10:00:00.000Z"),
    prod("p2", "lot-b", "BBB001", "ML-Q", "7892222222222", "Smart Tv 32 Philco Roku Tv Dolby Áudio Hdr10 P32crb", "2026-12-02T10:00:00.000Z")
  ];
  await withJsonStore(products, async (store) => {
    assert.equal(store.isSameTriageModel(products[0].descricao, products[1].descricao), true);
    const found = await store.lookupTriageProduct(OWNER, "7892222222222");
    assert.equal(found.ambiguous, undefined);
    assert.equal(found.sku, "BBB001");
  });
});

test("tela e servidor tratam candidatos e TRIAGE_CODE_AMBIGUOUS", async () => {
  const app = await fs.readFile(path.join(process.cwd(), "public", "app.js"), "utf8");
  assert.match(app, /response\.candidates/);
  assert.match(app, /TRIAGE_CODE_AMBIGUOUS/);
  assert.match(app, /state\.triageCandidates/);
  // Depois da recusa o SKU fica vazio, para a proxima bipagem nao grudar no codigo ambiguo.
  assert.match(app, /await showTriageCandidatesForCode\(String\(form\.elements\?\.sku\?\.value \|\| ""\)\.trim\(\)\);\s+\/\/[^\n]*\n\s+if \(form\.elements\?\.sku\) form\.elements\.sku\.value = "";/);
  const server = await fs.readFile(path.join(process.cwd(), "src", "server.js"), "utf8");
  assert.match(server, /candidates: localProduct\.candidates/);
});
