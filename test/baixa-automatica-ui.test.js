import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const scanCode = source.slice(source.indexOf("async function scanCurrent("), source.indexOf("const SCAN_FEEDBACK_COLORS"));

// respond(body, url) devolve o scan que o servidor mandaria.
function setup(respond, { auto = true } = {}) {
  const calls = [];
  const feedback = [];
  const popups = [];
  const rendered = [];
  const syncs = [];
  const clock = { now: 1_000_000 };
  const input = { value: "" };
  const message = { innerHTML: "", style: {} };
  const confirmButton = { addEventListener(type, fn) { this.click = () => fn({ currentTarget: this }); } };
  const context = vm.createContext({
    state: { pendingScan: false, scanQueue: [], selectedLotId: "lot-1", selectedRz: "RZ-1", autoPalletLotId: auto ? "lot-1" : "", countedScans: new Map(), labelOptions: {} },
    Date: { now: () => clock.now },
    $: (selector) => ({ "#scanInput": input, "#scanMessage": message, "#confirmExcessScanButton": confirmButton })[selector] || null,
    escapeHtml: (value) => String(value),
    normalizeCodigoMl: (value) => String(value || "").trim().toUpperCase(),
    api: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      return { scan: await respond(body, url), lot: { id: "lot-1", baixaAutomaticaPallet: auto, items: [] } };
    },
    hideScannedProductPopup: () => {},
    setScanFeedback: (text, tone) => { feedback.push({ text, tone }); return message; },
    findScannedProduct: () => ({ id: "p1" }),
    updateRenderedScanPage: (lot, codigoRz) => { rendered.push(codigoRz); return true; },
    showScannedProductPopup: (product, options) => popups.push(options),
    handleScanStockEntrySync: async (lotId, codigoRz, codigoMl, response, options) => syncs.push({ codigoRz, ...options }),
    showOtherPalletScanFeedback: () => {},
    schedulePrimaryInputFocus: () => {},
    alert: (text) => { throw new Error(text); }
  });
  vm.runInContext(scanCode, context);
  const scan = (code) => { input.value = code; return context.scanCurrent("lot-1", "RZ-1"); };
  return { context, calls, feedback, popups, rendered, syncs, clock, message, confirmButton, scan };
}

const ok = () => ({ status: "ok", codigoRz: "RZ-1" });

test("baixa em outro pallet: a tela fica no pallet do operador e o aviso diz onde contou", async () => {
  const { calls, feedback, popups, rendered, syncs, scan } = setup(() => ({ status: "ok", codigoRz: "RZ-7", palletAberto: "RZ-1" }));
  await scan("ml-tv");
  assert.equal(calls[0].url, "/api/lots/lot-1/rz/RZ-1/scan");
  assert.equal(calls[0].body.palletAutomatico, true);
  assert.equal(feedback.at(-1).text, "Bipagem registrada no pallet RZ-7.");
  assert.equal(popups[0].creditedRz, "RZ-7");
  assert.deepEqual(rendered, []);
  assert.equal(syncs[0].codigoRz, "RZ-7");
  assert.equal(syncs[0].render, false);
  assert.equal(syncs[0].doneText, "Bipagem registrada no pallet RZ-7");
});

test("mesmo codigo em menos de 10 s nao conta; outro codigo conta na hora", async () => {
  const { calls, feedback, clock, scan } = setup(ok);
  await scan("ML-TV");
  clock.now += 3000;
  await scan("ML-TV");
  assert.equal(calls.length, 1);
  assert.match(feedback.at(-1).text, /Bipagem repetida, não contei.*em 7 s/);
  await scan("ML-OUTRA");
  assert.equal(calls.length, 2);
  // A repeticao nao reinicia o relogio
  clock.now += 7000;
  await scan("ML-TV");
  assert.equal(calls.length, 3);
});

test("repeticao com a primeira ainda em andamento nao entra na fila", async () => {
  let release;
  const { context, calls, scan } = setup(() => new Promise((resolve) => { release = () => resolve(ok()); }));
  const first = scan("ML-TV");
  await scan("ML-TV");
  assert.equal(context.state.scanQueue.length, 0);
  release();
  await first;
  assert.equal(calls.length, 1);
});

test("bipagem que falhou nao prende o codigo", async () => {
  let fail = true;
  const { calls, scan } = setup(() => { if (fail) throw new Error("sem rede"); return ok(); });
  await scan("ML-TV");
  fail = false;
  await scan("ML-TV");
  assert.equal(calls.length, 2);
});

test("lote sem baixa automatica nao tem pausa", async () => {
  const { calls, scan } = setup(ok, { auto: false });
  await scan("ML-TV");
  await scan("ML-TV");
  assert.equal(calls.length, 2);
});

test("peca sobrando: so conta excedente depois do botao", async () => {
  const { calls, feedback, message, confirmButton, scan } = setup((body) =>
    body.confirmarExcedente ? { status: "excedente", codigoRz: "RZ-1" } : { status: "confirmar_excedente", codigoRz: "RZ-1", palletFechado: "" });
  await scan("ML-TV");
  assert.match(message.innerHTML, /contar excedente/);
  await confirmButton.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls[1].body.confirmarExcedente, true);
  assert.equal(feedback.at(-1).text, "Quantidade excedente registrada.");
});

test("peca de pallet fechado: avisa sem oferecer excedente", async () => {
  const { feedback, message, scan } = setup(() => ({ status: "confirmar_excedente", codigoRz: "RZ-1", palletFechado: "RZ-9" }));
  await scan("ML-TV");
  assert.match(feedback.at(-1).text, /pallet RZ-9, que está fechado/);
  assert.equal(message.innerHTML, "");
});
