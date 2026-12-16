import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const popupCode = source.slice(
  source.indexOf("const SCANNED_PRODUCT_POPUP_MS"),
  source.indexOf("async function handleScanStockEntrySync(")
);
const scanCode = source.slice(source.indexOf("async function scanCurrent("), source.indexOf("function setScanFeedback("));

function fakeElement() {
  const classes = new Set();
  return {
    id: "",
    className: "",
    innerHTML: "",
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name)
    }
  };
}

function setup() {
  const appended = [];
  const timers = [];
  const context = vm.createContext({
    state: {},
    escapeHtml: (value) => String(value).replace(/</g, "&lt;"),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    document: {
      getElementById: (id) => appended.find((el) => el.id === id) || null,
      createElement: () => fakeElement(),
      body: { appendChild: (el) => appended.push(el) }
    }
  });
  vm.runInContext(popupCode, context);
  return { context, appended, timers };
}

const lot = {
  items: [
    { codigoRz: "1", qtdEsperada: 5, qtdConferida: 3, product: { id: "p1" } },
    { codigoRz: "2", qtdEsperada: 9, qtdConferida: 9, product: { id: "p1" } }
  ]
};

test("popup bipado: mostra o modelo, SKU e a contagem do pallet e some em 2 s", () => {
  const { context, appended, timers } = setup();
  const product = { id: "p1", descricao: "Smart TV LG 50\" 50UR8750", sku: "61E62L-0042" };
  const popup = context.showScannedProductPopup(product, { lot, codigoRz: "1" });
  assert.equal(appended.length, 1);
  assert.equal(popup.attributes.role, "status");
  assert.match(popup.innerHTML, /Smart TV LG 50" 50UR8750/);
  assert.match(popup.innerHTML, /SKU 61E62L-0042 · 3 de 5/);
  assert.match(popup.innerHTML, />Bipado</);
  assert.equal(popup.classList.contains("hidden"), false);
  assert.equal(timers.at(-1).ms, 2000);
  timers.at(-1).fn();
  assert.equal(popup.classList.contains("hidden"), true);
});

test("popup bipado: reaproveita o mesmo aviso e marca excedente", () => {
  const { context, appended } = setup();
  context.showScannedProductPopup({ id: "p1", descricao: "TV A" }, { lot, codigoRz: "1" });
  const popup = context.showScannedProductPopup({ id: "p1", descricao: "TV B" }, { lot, codigoRz: "2", isExcess: true });
  assert.equal(appended.length, 1);
  assert.match(popup.innerHTML, /TV B/);
  assert.match(popup.innerHTML, />Excedente</);
  assert.match(popup.innerHTML, /9 de 9/);
  assert.equal(popup.classList.contains("scan-product-popup-excess"), true);
});

test("popup bipado: escapa o nome e nao faz nada sem produto", () => {
  const { context, appended } = setup();
  assert.equal(context.showScannedProductPopup(null), null);
  assert.equal(appended.length, 0);
  const popup = context.showScannedProductPopup({ id: "x", descricao: "<b>TV</b>" });
  assert.match(popup.innerHTML, /&lt;b>TV/);
});

test("popup bipado: nova bipagem esconde o aviso anterior antes de chamar a API", () => {
  const { context, appended } = setup();
  const popup = context.showScannedProductPopup({ id: "p1", descricao: "TV A" });
  assert.equal(popup.classList.contains("hidden"), false);
  context.hideScannedProductPopup();
  assert.equal(appended[0].classList.contains("hidden"), true);
  const hideCall = scanCode.indexOf("hideScannedProductPopup();");
  const apiCall = scanCode.indexOf("await api(`/api/lots/${lotId}/rz/");
  assert.ok(hideCall > 0 && hideCall < apiCall, "esconde antes de enviar a bipagem");
  assert.ok(hideCall > scanCode.indexOf("state.scanQueue.push("), "bipagem enfileirada nao apaga o aviso da anterior");
});

test("popup bipado: so aparece quando a bipagem nao vai abrir a revisao (Imprimir ao bipar desligado)", () => {
  const autoPrintBranch = scanCode.indexOf("if (scannedProduct && state.labelOptions.autoPrint)");
  const elseBranch = scanCode.indexOf("} else if (scannedProduct) {", autoPrintBranch);
  const popupCall = scanCode.indexOf("showScannedProductPopup(scannedProduct", autoPrintBranch);
  assert.ok(autoPrintBranch > 0 && elseBranch > autoPrintBranch);
  assert.ok(popupCall > elseBranch, "o popup deve ficar no ramo sem impressao automatica");
  assert.equal(scanCode.split("showScannedProductPopup(").length, 2, "uma chamada so, no ramo sem impressao");
});
