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
    destinationLabel: (value) => ({ VENDA_DIRETA: "Venda direta", LOJA: "Loja" })[value] || value,
    triageDiagnosisConditionLabel: (value) => ({ NAO_LIGA: "Nao liga", OK_COM_DETALHES: "OK com detalhes" })[value] || value,
    triageResponsibleUser: (item) => item.operatorUser || null,
    triageOperatorLabel: () => "Usuario principal",
    formatLabelDateTime: () => "30/11 14:05"
  });
  vm.runInContext(labelFunctions, context);
  return context;
}

const ROUTE = "Nao liga → Assistência | Não → Venda direta";
const base = {
  code: "LAB-000123",
  descricao: "Smart TV LED 50 polegadas",
  createdAt: "2026-11-30T14:05:00-03:00",
  operatorUser: { operatorCode: "07" },
  sku: "TV50UHD01",
  qrDataUrl: "data:image/png;base64,AAAA"
};
// Configuracao real da conta: Nao liga segue para o deposito Venda Direta (nada vai para um deposito de assistencia).
const naoLiga = { ...base, diagnosisCondition: "NAO_LIGA", destination: "VENDA_DIRETA" };

test("simple label of a Nao liga item prints the route Assistencia / Venda direta", () => {
  const markup = labelContext().triageLabelSimpleMarkup(naoLiga);
  assert.ok(markup.includes(`<span class="triage-label-simple-destination is-route">${ROUTE}</span>`), markup);
  assert.doesNotMatch(markup, /Destino: Venda direta/);
});

test("complete label of a Nao liga item puts the route in the diagnosis row, without an extra row", () => {
  const markup = labelContext().triageLabelCompleteMarkup(naoLiga);
  assert.match(markup, /class="triage-label-complete-meta-wide is-route"/);
  assert.ok(markup.includes(`<strong>${ROUTE}</strong>`));
  assert.doesNotMatch(markup, /<span>Destino<\/span>/, "Destino separado criaria uma linha a mais e empurraria os codigos de barras");
});

test("the code decides, not the case or the renamed label", () => {
  const markup = labelContext().triageLabelSimpleMarkup({ ...naoLiga, diagnosisCondition: "nao_liga" });
  assert.ok(markup.includes(ROUTE));
});

test("other diagnoses keep the configured destination as before", () => {
  const context = labelContext();
  const item = { ...base, diagnosisCondition: "OK_COM_DETALHES", destination: "LOJA" };
  assert.match(context.triageLabelSimpleMarkup(item), /<span class="triage-label-simple-destination">Destino: Loja<\/span>/);
  const complete = context.triageLabelCompleteMarkup(item);
  assert.ok(complete.includes("<strong>Loja</strong>"));
  assert.ok(complete.includes("<strong>OK com detalhes</strong>"));
  assert.doesNotMatch(complete, /is-route/);
});

test("route text uses smaller fonts so it fits on one line of each label", () => {
  assert.match(styles, /\.triage-label-simple-destination\.is-route\s*\{[^}]*font-size:\s*7px/);
  assert.match(styles, /\.triage-label-complete-meta-wide\.is-route strong\s*\{[^}]*font-size:\s*9px[^}]*white-space:\s*nowrap/);
});
