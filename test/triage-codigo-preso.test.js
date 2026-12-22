import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

// O laudo de uma TV nao pode mexer no cadastro de outra. Caso real (22/12/2026): o formulario guardou
// o codigo da LG e o laudo da Samsung gravou o EAN da Samsung na LG; o lote parou de aceitar o codigo.

const OWNER = "owner-1";
const LG = { id: "p-lg", lotId: "lot-1", sku: "AAA0004", codigoMl: "7890000000270", ean: "7890000000270", descricao: "Smart Tv LG 50 Nano 50nu850" };
const SAMSUNG = { id: "p-sam", lotId: "lot-1", sku: "AAA0006", codigoMl: "7890000004032", ean: "7890000004032", descricao: "Smart Tv Samsung 50 lh50befh" };

async function withJsonStore(run) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-codigo-preso-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
    const store = await import(storeUrl.href);
    await store.writeDb({
      users: [{ id: OWNER, role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-12-01T00:00:00.000Z" }],
      lots: [{ id: "lot-1", userId: OWNER, nomeArquivo: "LOTE-1", prefixoSku: "AAA", createdAt: "2026-12-01T09:00:00.000Z" }],
      products: [LG, SAMSUNG].map((product) => ({ ...product, valorUnit: 1000, precoCusto: 300, qtdTotal: 1, origem: "planilha", createdAt: "2026-12-01T10:00:00.000Z" })),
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

async function codesBySku(store) {
  const db = await store.readDb();
  return Object.fromEntries(db.products.map((product) => [product.sku, [product.codigoMl, product.ean]]));
}

test("laudo com codigo de outro produto so atualiza o produto do SKU", async () => {
  await withJsonStore(async (store) => {
    await store.updateProductRegistrationFromTriage({
      userId: OWNER,
      item: { sku: SAMSUNG.sku, productCode: LG.codigoMl, ean: "7890000009999", asin: "7890000009999" }
    });
    assert.deepEqual(await codesBySku(store), {
      AAA0004: ["7890000000270", "7890000000270"],
      AAA0006: ["7890000009999", "7890000009999"]
    });
  });
});

test("SKU que nao existe no cadastro nao cai para o codigo do laudo", async () => {
  await withJsonStore(async (store) => {
    const updated = await store.updateProductRegistrationFromTriage({
      userId: OWNER,
      item: { sku: "ZZZ9999", productCode: LG.codigoMl, ean: "7890000009999", asin: "7890000009999" }
    });
    assert.equal(updated, null);
    assert.deepEqual((await codesBySku(store)).AAA0004, ["7890000000270", "7890000000270"]);
  });
});

test("laudo sem SKU continua atualizando pelo codigo do produto", async () => {
  await withJsonStore(async (store) => {
    await store.updateProductRegistrationFromTriage({
      userId: OWNER,
      item: { sku: "", productCode: LG.codigoMl, ean: "7890000009999", asin: "" }
    });
    assert.deepEqual(await codesBySku(store), {
      AAA0004: ["7890000000270", "7890000009999"],
      AAA0006: ["7890000004032", "7890000004032"]
    });
  });
});

const app = await fs.readFile(new URL("../public/app.js", import.meta.url), "utf8");
const slice = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));
const HIDDEN = ["productCode", "valorUnit", "precoCusto"];
const VISIBLE = ["lookupCode", "sku", "descricao", "ean", "asin", "serial", "securitySealCode", "alturaCaixa", "larguraCaixa", "comprimentoCaixa", "pesoCaixa"];

function setupForm({ products = {}, createItem }) {
  const inputs = Object.fromEntries([...HIDDEN, ...VISIBLE].map((name) => [name, { value: "" }]));
  const form = {
    dataset: {},
    elements: { ...inputs, namedItem: (name) => inputs[name] || null },
    // Igual ao navegador: reset() nao limpa <input type="hidden">.
    reset() { for (const name of VISIBLE) inputs[name].value = ""; }
  };
  const message = { style: {}, textContent: "" };
  const posted = [];
  const noop = () => {};
  const context = vm.createContext({
    state: { triageItems: [], triageCandidates: [] },
    $: (selector) => (selector === "#triageCreateForm" ? form : selector === "#triageMessage" ? message : null),
    FormData: class {
      constructor() { this.entries = Object.entries(inputs).map(([name, input]) => [name, input.value]); }
      [Symbol.iterator]() { return this.entries[Symbol.iterator](); }
    },
    api: async (url, options) => {
      if (options?.method === "POST") {
        const body = JSON.parse(options.body);
        posted.push(body);
        return createItem ? createItem(body) : { item: { code: `LAB-${posted.length}` } };
      }
      return { product: products[decodeURIComponent(url.split("code=")[1])] || null };
    },
    escapeHtml: String,
    renderTriageItems: noop, renderTriageDetail: noop, refreshTriageStatsIfVisible: noop, updateRoute: noop,
    schedulePrimaryInputFocus: noop, shouldOpenTriageEditForBling: noop, triageBlingCorrectionSelector: noop,
    triageBlingMessage: () => ""
  });
  vm.runInContext(slice("async function createTriageItem(event)", "function generateSecuritySealsPdf("), context);
  vm.runInContext(slice("const TRIAGE_PRODUCT_FIELDS", "function renderTriageItems()"), context);
  const submit = () => context.createTriageItem({ preventDefault: noop, currentTarget: form });
  return { context, inputs, posted, submit };
}

const lookup = (product, valorUnit) => ({ ...product, productCode: product.codigoMl, asin: product.codigoMl, valorUnit, precoCusto: valorUnit * 0.3 });
const PRODUCTS = { [LG.sku]: lookup(LG, 2369), [SAMSUNG.sku]: lookup(SAMSUNG, 2747.22) };

test("tela: depois de gerar a etiqueta nao sobra codigo nem preco do produto anterior", async () => {
  const { context, inputs, posted, submit } = setupForm({ products: PRODUCTS });
  inputs.sku.value = LG.sku;
  await context.lookupTriageSku();
  await submit();
  assert.equal(posted[0].productCode, LG.codigoMl);
  assert.deepEqual(HIDDEN.map((name) => inputs[name].value), ["", "", ""]);
});

test("tela: SKU novo depois de um erro nao leva os dados do produto anterior", async () => {
  let fail = true;
  const { context, inputs, posted, submit } = setupForm({
    products: PRODUCTS,
    createItem: () => {
      if (fail) throw new Error("Falha na rede");
      return { item: { code: "LAB-2" } };
    }
  });
  inputs.sku.value = LG.sku;
  await context.lookupTriageSku();
  await submit();
  fail = false;
  inputs.sku.value = SAMSUNG.sku;
  await submit();
  assert.equal(posted[1].sku, SAMSUNG.sku);
  assert.deepEqual(["productCode", "ean", "asin", "descricao", "valorUnit"].map((name) => posted[1][name]), ["", "", "", "", ""]);
});

test("tela: bipar outro SKU busca o produto novo em vez de manter o anterior", async () => {
  const { context, inputs } = setupForm({ products: PRODUCTS });
  inputs.sku.value = LG.sku;
  await context.lookupTriageSku();
  inputs.sku.value = SAMSUNG.sku;
  await context.lookupTriageSku();
  assert.equal(inputs.productCode.value, SAMSUNG.codigoMl);
  assert.equal(inputs.valorUnit.value, 2747.22);
});
