import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const feedback = source.slice(source.indexOf("function showOtherPalletScanFeedback("), source.indexOf("async function scanCurrent("));

function setup() {
  const calls = [];
  const message = { innerHTML: "", textContent: "" };
  const button = {
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; }
  };
  const context = vm.createContext({
    escapeHtml: (value) => String(value),
    setScanFeedback: (text, tone) => { message.textContent = text; message.tone = tone; return message; },
    $: (selector) => (selector === "#scanOtherRzButton" ? button : null),
    scanCurrent: (...args) => calls.push(args)
  });
  vm.runInContext(feedback, context);
  return { context, message, button, calls };
}

test("outro pallet: mostra o pallet da planilha e o botao bipa la sem sair do pallet atual", () => {
  const { context, message, button, calls } = setup();
  context.showOtherPalletScanFeedback("lot-1", "RZ-ATUAL", "ML-TV", [{ codigoRz: "RZ-FALTA", pendente: 2 }]);
  assert.equal(message.tone, "warning");
  assert.match(message.innerHTML, /pallet RZ-FALTA \(faltam 2\)/);
  assert.match(message.innerHTML, /Bipar no RZ-FALTA/);
  button.listeners.click({ currentTarget: button });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "lot-1");
  assert.equal(calls[0][1], "RZ-FALTA");
  assert.equal(calls[0][2], "ML-TV");
  assert.equal(calls[0][3].stayOnRz, "RZ-ATUAL");
});

test("outro pallet: pallet ja completo nao oferece o botao (evita excedente em dobro)", () => {
  const { context, message, calls } = setup();
  context.showOtherPalletScanFeedback("lot-1", "RZ-ATUAL", "ML-TV", [{ codigoRz: "RZ-CHEIO", pendente: 0 }]);
  assert.equal(message.tone, "error");
  assert.equal(message.textContent, "Este ML é do pallet RZ-CHEIO, que já está completo. Chame o encarregado.");
  assert.equal(message.innerHTML, "");
  assert.equal(calls.length, 0);
});

test("outro pallet: sem sugestao mantem a mensagem antiga", () => {
  const { context, message } = setup();
  context.showOtherPalletScanFeedback("lot-1", "RZ-ATUAL", "ML-TV", []);
  assert.equal(message.tone, "error");
  assert.equal(message.textContent, "Este ML existe no lote, mas pertence a outro Pallet.");
  assert.equal(message.innerHTML, "");
});
