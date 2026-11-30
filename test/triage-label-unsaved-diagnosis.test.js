import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `funcao ${name} nao encontrada`);
  const end = source.slice(start).search(/\r?\n\}\r?\n/);
  assert.ok(end > 0, `fim da funcao ${name} nao encontrado`);
  return source.slice(start, start + end) + "\n}\n";
}

const context = vm.createContext({});
vm.runInContext([
  extractFunction("isTriageFieldChanged"),
  extractFunction("triageUnsavedDiagnosisPrintMessage")
].join("\n"), context);

// Select como o navegador monta a partir de triageDiagnosisFormMarkup: o laudo salvo vem com o atributo "selected".
function diagnosisForm({ saved = "", current = saved } = {}) {
  const options = [
    { value: "", textContent: "Selecione" },
    { value: "OK_COM_DETALHES", textContent: "OK com detalhes" },
    { value: "RMA", textContent: "RMA" }
  ].map((option) => ({ ...option, defaultSelected: option.value === saved }));
  const select = {
    tagName: "SELECT",
    options,
    value: current,
    get selectedIndex() {
      return options.findIndex((option) => option.value === this.value);
    }
  };
  return { elements: { diagnosisCondition: select } };
}

test("blocks printing when RMA was selected but the saved diagnosis is still OK com detalhes", () => {
  const message = context.triageUnsavedDiagnosisPrintMessage(diagnosisForm({ saved: "OK_COM_DETALHES", current: "RMA" }));
  assert.match(message, /"RMA" e ainda nao foi salvo/);
  assert.match(message, /Salvar diagnostico/);
  assert.match(message, /sairia com "OK com detalhes"/);
});

test("allows printing when the selected diagnosis is the saved one", () => {
  assert.equal(context.triageUnsavedDiagnosisPrintMessage(diagnosisForm({ saved: "RMA" })), "");
});

test("blocks printing when the diagnosis was cleared without saving", () => {
  const message = context.triageUnsavedDiagnosisPrintMessage(diagnosisForm({ saved: "RMA", current: "" }));
  assert.match(message, /alterado e ainda nao foi salvo/);
});

test("ignores the photo-only form, whose diagnosis is a hidden input", () => {
  const form = { elements: { diagnosisCondition: { tagName: "INPUT", value: "RMA", defaultValue: "OK_COM_DETALHES" } } };
  assert.equal(context.triageUnsavedDiagnosisPrintMessage(form), "");
  assert.equal(context.triageUnsavedDiagnosisPrintMessage(null), "");
});

function labelContext(stateValue) {
  const labelContext = vm.createContext({ state: stateValue });
  vm.runInContext(extractFunction("triageDiagnosisConditionLabel"), labelContext);
  return labelContext;
}

// Configuracao real: codigos nasceram com um nome e foram renomeados depois.
const accountLabels = [
  { code: "OK_COM_DETALHES", label: "Não Esquenta" },
  { code: "QUEBRADO_DANIFICADO", label: "TELA Quebrado/danificado" },
  { code: "NOVO_LAUDO_1792521369048", label: "OK LEILAO" },
  { code: "RMA", label: "RMA" }
];

test("user without triage access sees the account's laudo names, not the old fixed list", () => {
  // Loja/recebimento: sem triagem, triageTransferSettings fica com o padrao da tela (OK_COM_DETALHES = "OK com detalhes").
  const context = labelContext({
    triageDiagnosisLabels: accountLabels,
    triageTransferSettings: { diagnosisOptions: [{ code: "OK_COM_DETALHES", label: "OK com detalhes" }] }
  });
  assert.equal(context.triageDiagnosisConditionLabel("OK_COM_DETALHES"), "Não Esquenta");
  assert.equal(context.triageDiagnosisConditionLabel("quebrado_danificado"), "TELA Quebrado/danificado");
  assert.equal(context.triageDiagnosisConditionLabel("NOVO_LAUDO_1792521369048"), "OK LEILAO");
  assert.equal(context.triageDiagnosisConditionLabel("RMA"), "RMA");
});

test("falls back to the fixed list, case-insensitive, when the account names are unavailable", () => {
  const context = labelContext({ triageDiagnosisLabels: [], triageTransferSettings: { diagnosisOptions: [] } });
  assert.equal(context.triageDiagnosisConditionLabel("nao_liga"), "Nao liga");
  assert.equal(context.triageDiagnosisConditionLabel(""), "-");
});
