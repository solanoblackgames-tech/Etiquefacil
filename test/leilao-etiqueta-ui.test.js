import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
function functionSource(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}[(]`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start);
  const end = rest.slice(1).search(/\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function load(names, extra = {}) {
  const calls = { code39: [], ean13: [] };
  const context = vm.createContext({
    escapeHtml: (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    code39Svg: (value) => { calls.code39.push(value); return `<svg>C39:${value}</svg>`; },
    ean13Svg: (value) => { calls.ean13.push(value); return `<svg>EAN:${value}</svg>`; },
    ...extra
  });
  vm.runInContext(names.map(functionSource).join("\n"), context);
  context.calls = calls;
  return context;
}

const item = {
  valorUnit: 1999, sku: "SKU-LEI-1", ean: "7891234567895", code: "ETQ-0001",
  descricao: "TV 50 polegadas", leilao: true, publicQrDataUrl: "data:image/png;base64,QR"
};

test("etiqueta de leilao sem preco", () => {
  const { triageLabelAuctionMarkup } = load(["triageLabelAuctionMarkup"]);
  const html = triageLabelAuctionMarkup(item);
  for (const text of ["QR", "SKU-LEI-1", "7891234567895", "ETQ-0001", "TV 50 polegadas"]) assert.ok(html.includes(text), text);
  for (const text of ["1999", "R$", "Destino"]) assert.ok(!html.includes(text), text);
});

test("sem ean nao quebra", () => {
  const ctx = load(["triageLabelAuctionMarkup"]);
  const html = ctx.triageLabelAuctionMarkup({ ...item, ean: "" });
  assert.ok(!html.includes("EAN:"));
  assert.equal(ctx.calls.ean13.length, 0);
  assert.doesNotThrow(() => ctx.triageLabelAuctionMarkup({ ...item, ean: undefined }));
});

test("ean invalido usa code39", () => {
  const ctx = load(["triageLabelAuctionMarkup"]);
  ctx.triageLabelAuctionMarkup({ ...item, ean: "123" });
  assert.ok(ctx.calls.code39.includes("123"));
  assert.equal(ctx.calls.ean13.length, 0);
});

test("triageLabelMarkup usa leilao", () => {
  const extra = {
    triageLabelSimpleMarkup: () => "SIMPLES-COMUM",
    triageLabelCompleteMarkup: () => "COMPLETA-COMUM"
  };
  const { triageLabelMarkup } = load(["triageLabelMarkup", "triageLabelAuctionMarkup"], extra);
  const auction = triageLabelMarkup(item);
  const [simple, complete] = auction.split('<div class="triage-label-complete');
  assert.ok(simple.includes("triage-label-simple") && simple.includes("triage-label-auction"));
  assert.ok(complete.includes("triage-label-auction"));
  assert.ok(!auction.includes("COMUM"));
  const plain = triageLabelMarkup({ ...item, leilao: false });
  assert.ok(plain.includes("SIMPLES-COMUM") && plain.includes("COMPLETA-COMUM"));
});

test("ean de 13 digitos usa ean13", () => {
  const ctx = load(["triageLabelAuctionMarkup"]);
  ctx.triageLabelAuctionMarkup(item);
  assert.deepEqual(ctx.calls.ean13, ["7891234567895"]);
  assert.deepEqual(ctx.calls.code39, ["SKU-LEI-1"]); // so o SKU; o EAN valido nao usa code39
});

test("etiqueta de leilao traz o code39 do SKU acima do texto do SKU", () => {
  const ctx = load(["triageLabelAuctionMarkup"]);
  const html = ctx.triageLabelAuctionMarkup(item);
  assert.ok(ctx.calls.code39.includes("SKU-LEI-1"));
  assert.ok(html.indexOf("<svg>C39:SKU-LEI-1</svg>") < html.indexOf("<strong>SKU-LEI-1</strong>"));
  const empty = load(["triageLabelAuctionMarkup"]);
  const noSku = empty.triageLabelAuctionMarkup({ ...item, sku: "" });
  assert.ok(noSku.includes("triage-label-empty-barcode"));
  assert.ok(!empty.calls.code39.includes(""));
});

test("etiqueta de leilao mostra a grade avaliada", () => {
  const { triageLabelAuctionMarkup } = load(["triageLabelAuctionMarkup"]);
  const html = triageLabelAuctionMarkup({ ...item, gradeAvaliada: "B" });
  assert.match(html, /triage-label-auction-grade[^>]*>Grade B</);
  assert.ok(!triageLabelAuctionMarkup({ ...item, gradeAvaliada: "" }).includes("triage-label-auction-grade"));
  assert.ok(triageLabelAuctionMarkup({ ...item, gradeAvaliada: "<A>" }).includes("Grade &lt;A>"));
});
