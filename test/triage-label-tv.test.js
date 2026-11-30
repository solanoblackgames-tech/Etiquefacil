import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const styles = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
const labelFunctions = source.slice(source.indexOf("function triageLabelCodigoMl("), source.indexOf("function safeTriageLabelMarkup("));

function labelContext() {
  const context = vm.createContext({
    state: {},
    escapeHtml: (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    code39Svg: () => '<svg class="label-barcode"></svg>',
    ean13Svg: () => '<svg class="triage-ean-barcode"></svg>',
    destinationLabel: (value) => ({ INTERNET: "Internet" })[value] || value,
    triageDiagnosisConditionLabel: (value) => ({ OK_COM_DETALHES: "OK com detalhes" })[value] || value,
    triageResponsibleUser: (item) => item.operatorUser || null,
    triageOperatorLabel: () => "Usuario principal",
    formatLabelDateTime: () => "30/11 14:05"
  });
  vm.runInContext(labelFunctions, context);
  return context;
}

const item = {
  code: "LAB-000123",
  descricao: "Smart TV LED 50 polegadas",
  createdAt: "2026-11-30T14:05:00-03:00",
  operatorUser: { operatorCode: "07" },
  destination: "INTERNET",
  diagnosisCondition: "OK_COM_DETALHES",
  sku: "TV50UHD01",
  qrDataUrl: "data:image/png;base64,AAAA"
};

function metaBlock(markup) {
  const start = markup.indexOf('<div class="triage-label-complete-meta">');
  const end = markup.indexOf('<div class="triage-label-complete-codes">');
  assert.ok(start >= 0 && end > start, "bloco de data/horario/destino nao encontrado");
  return markup.slice(start, end);
}

test("complete triage label draws a TV outline beside time and destination for marking damage by hand", () => {
  const meta = metaBlock(labelContext().triageLabelCompleteMarkup(item));

  const tv = meta.match(/<svg class="triage-label-complete-tv"[\s\S]*?<\/svg>/);
  assert.ok(tv, "contorno da TV deveria estar no bloco de horario/destino");
  assert.match(tv[0], /class="triage-label-complete-tv-screen"/, "tela da TV para marcar a avaria");
  assert.match(tv[0], /class="triage-label-complete-tv-stand"/, "pe da TV");
  assert.match(tv[0], /fill="none"/, "contorno vazado, para escrever a caneta por cima");
  assert.doesNotMatch(tv[0], /stroke="#(?!000|111)/i, "traco preto, sem cinza que some na termica");
});

test("TV outline keeps every field that was already printed on the complete label", () => {
  const meta = metaBlock(labelContext().triageLabelCompleteMarkup(item));
  for (const text of ["Data", "Horario", "Cod. operador", "#07", "Destino", "Internet", "Diagnostico", "OK com detalhes"]) {
    assert.ok(meta.includes(`>${text}<`), `campo "${text}" sumiu da etiqueta completa`);
  }
});

test("simple triage label stays without the TV outline", () => {
  assert.doesNotMatch(labelContext().triageLabelSimpleMarkup(item), /triage-label-complete-tv/);
});

test("TV outline sits in its own column next to the fields, without growing the block", () => {
  const rule = styles.match(/\.triage-label-complete-tv\s*\{[^}]*\}/);
  assert.ok(rule, "falta o estilo do contorno da TV");
  assert.match(rule[0], /grid-column:\s*3/);
  assert.match(rule[0], /grid-row:\s*1\s*\/\s*span 3/);
  assert.match(styles, /\.triage-label-complete-meta\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\) \d+mm/);
});
