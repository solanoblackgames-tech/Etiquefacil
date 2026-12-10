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
function constSource(name) {
  const start = source.search(new RegExp(`^const ${name} = `, "m"));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("];", start) + 2);
}

const escapeHtml = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

function load(names, extra = {}) {
  const calls = { code39: [], ean13: [], code128: [] };
  const context = vm.createContext({
    escapeHtml,
    code39Svg: (value) => { calls.code39.push(value); return `<svg>C39:${value}</svg>`; },
    ean13Svg: (value) => { calls.ean13.push(value); return `<svg>EAN:${value}</svg>`; },
    code128Svg: (value) => { calls.code128.push(value); return `<svg>C128:${value}</svg>`; },
    ...extra
  });
  vm.runInContext(names.map(functionSource).join("\n"), context);
  context.calls = calls;
  return context;
}

function loadCode128() {
  const context = vm.createContext({ escapeHtml });
  vm.runInContext(`${constSource("CODE128_PATTERNS")}\n${["code128Values", "code128Svg"].map(functionSource).join("\n")}\nthis.CODE128_PATTERNS = CODE128_PATTERNS;`, context);
  return context;
}

const item = {
  valorUnit: 1999, sku: "LEI0312260001", ean: "7891234567895", code: "LAB-20261209-000064",
  descricao: "TV 50 polegadas", gradeAvaliada: "B", leilao: true, publicQrDataUrl: "data:image/png;base64,QR"
};

test("etiqueta de leilao: so QR, Code 128 do SKU e o SKU escrito", () => {
  const ctx = load(["triageLabelAuctionMarkup"]);
  const html = ctx.triageLabelAuctionMarkup(item);
  assert.ok(html.includes('src="data:image/png;base64,QR"'));
  assert.deepEqual(ctx.calls.code128, ["LEI0312260001"]);
  assert.ok(html.indexOf("<svg>C128:LEI0312260001</svg>") < html.indexOf("<strong>LEI0312260001</strong>"));
  for (const text of ["7891234567895", "TV 50 polegadas", "Grade", "1999", "R$", "Destino"]) assert.ok(!html.includes(text), text);
  assert.equal(ctx.calls.code39.length + ctx.calls.ean13.length, 0);
});

test("etiqueta de leilao sem SKU nao quebra", () => {
  const ctx = load(["triageLabelAuctionMarkup"]);
  const html = ctx.triageLabelAuctionMarkup({ ...item, sku: "" });
  assert.ok(html.includes("triage-label-empty-barcode"));
  assert.equal(ctx.calls.code128.length, 0);
  assert.doesNotThrow(() => ctx.triageLabelAuctionMarkup({ ...item, sku: undefined }));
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

test("tabela do Code 128: 107 padroes unicos, 11 modulos, barras pares", () => {
  const { CODE128_PATTERNS } = loadCode128();
  assert.equal(CODE128_PATTERNS.length, 107);
  assert.equal(new Set(CODE128_PATTERNS).size, 107);
  CODE128_PATTERNS.forEach((pattern, index) => {
    const widths = [...pattern].map(Number);
    assert.equal(widths.reduce((a, b) => a + b, 0), index === 106 ? 13 : 11, `soma ${index}`);
    assert.equal(widths.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0) % 2, 0, `paridade ${index}`);
  });
});

test("Code 128 do SKU de leilao: letras em B, digitos em C, digito verificador", () => {
  const { code128Values } = loadCode128();
  const values = code128Values("LEI0312260001");
  // Start B, L E I, Code C, 03 12 26 00 01, verificador, Stop
  const data = [104, 44, 37, 41, 99, 3, 12, 26, 0, 1];
  const check = data.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103;
  assert.deepEqual([...values], [...data, check, 106]);
  assert.deepEqual([...code128Values("ABC")], [104, 33, 34, 35, (104 + 33 + 34 * 2 + 35 * 3) % 103, 106]);
  // digitos em quantidade impar: o primeiro vai em B
  assert.deepEqual([...code128Values("12345")].slice(0, 4), [104, 17, 99, 23]);
  assert.deepEqual([...code128Values("")], []);
});

test("Code 128 do SKU de leilao cabe na 60x40 com modulo de 0,375 mm", () => {
  const { code128Svg } = loadCode128();
  const svg = code128Svg("LEI0312260001");
  const modules = Number(/viewBox="0 0 (\d+) /.exec(svg)[1]);
  assert.equal(modules, 134 + 8);
  assert.match(svg, /style="width:53\.25mm"/);
  assert.match(svg, /data-barcode-value="LEI0312260001"/);
  assert.equal(code128Svg(""), "");
});
