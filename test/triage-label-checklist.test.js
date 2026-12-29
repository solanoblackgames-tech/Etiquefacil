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
    escapeHtml: (value) => String(value ?? ""),
    code39Svg: () => '<svg class="label-barcode"></svg>',
    code128Svg: () => '<svg class="label-barcode"></svg>',
    ean13Svg: () => '<svg class="triage-ean-barcode"></svg>',
    destinationLabel: (value) => value,
    triageDiagnosisConditionLabel: (value) => value,
    triageResponsibleUser: () => null,
    triageOperatorLabel: () => "Usuario principal",
    formatLabelDateTime: () => "29/12 09:05"
  });
  vm.runInContext(labelFunctions, context);
  return context;
}

const item = {
  code: "LAB-000123",
  descricao: "Smart TV 32",
  createdAt: "2026-12-29T09:05:00-03:00",
  diagnosisCondition: "OK_FUNCIONANDO",
  sku: "TV32",
  ean: "7891234567895",
  asin: "MLB1",
  serial: "SN1"
};

test("complete label prints one empty box for each accessory, in the order of the check", () => {
  const markup = labelContext().triageLabelCompleteMarkup(item);
  const items = [...markup.matchAll(/<i><\/i><strong>([^<]+)<\/strong>/g)].map((match) => match[1]);
  assert.deepEqual(items, ["Cabo/Fonte", "Controle", "Manuais", "Base/Pé"]);
});

test("checklist sits between the report fields and the barcodes, and every barcode stays", () => {
  const markup = labelContext().triageLabelCompleteMarkup(item);
  const checklist = markup.indexOf("triage-label-complete-checklist");
  assert.ok(checklist > markup.indexOf("triage-label-complete-meta"));
  assert.ok(checklist < markup.indexOf("triage-label-complete-codes"));
  assert.equal(markup.match(/class="triage-label-complete-barcode"/g).length, 4);
});

test("simple and auction labels stay without the checklist", () => {
  const context = labelContext();
  assert.doesNotMatch(context.triageLabelSimpleMarkup(item), /checklist/);
  assert.doesNotMatch(context.triageLabelMarkup({ ...item, leilao: true }), /checklist/);
});

test("barcode blocks shrink so the fourth code is not pushed off the label", () => {
  assert.match(styles, /\.triage-label-complete-codes\s*\{[^}]*flex-direction:\s*column/);
  assert.match(styles, /\.triage-label-complete-barcode\s*\{[^}]*flex:\s*0 1 auto[^}]*min-height:\s*0/);
});
