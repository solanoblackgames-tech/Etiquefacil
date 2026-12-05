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
  const context = vm.createContext({
    escapeHtml: (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    normalizeCode: (value) => String(value || "").trim().toUpperCase(),
    ...extra
  });
  vm.runInContext(names.map(functionSource).join("\n"), context);
  return context;
}

const bag = {
  id: "bag-1", name: "BAG-001", bagDestination: "ECOMMERCE", bagLabel: "Ecommerce",
  depositoOrigem: "CD", depositoDestino: "Ecommerce", totalQty: 12, totalSkus: 5
};

test("bag label shows the destination label as title, route and totals", () => {
  const { bagQrLabelMarkup } = load(["bagQrLabelMarkup"]);
  const html = bagQrLabelMarkup(bag);
  assert.match(html, /BAG ECOMMERCE/);
  assert.match(html, /CD → Ecommerce/);
  assert.match(html, /12 pecas · 5 SKUs/);
  assert.match(html, /BAG-001/);
  assert.match(html, /\/api\/transfer-lots\/bag-1\/qr\.svg/);
});

test("exit bag label shows LEILAO and the deposit", () => {
  const { bagQrLabelMarkup } = load(["bagQrLabelMarkup"]);
  const html = bagQrLabelMarkup({ ...bag, bagExit: true, depositoDestino: "Leilao Fisico" });
  assert.match(html, /LEILAO — Leilao Fisico/);
  assert.doesNotMatch(html, /BAG ECOMMERCE/);
});

test("transfer form sends bagDestination and hides deposits for a bag type", () => {
  const ctx = load(["transferLotPayload", "transferTypeUsesDeposits"]);
  const payload = ctx.transferLotPayload({ descricao: "x", type: "bag:ECOMMERCE", depositoOrigem: "CD", depositoDestino: "Loja" });
  assert.equal(payload.bagDestination, "ECOMMERCE");
  assert.equal(payload.type, "transferencia");
  assert.equal(payload.depositoOrigem, undefined);
  assert.equal(payload.depositoDestino, undefined);
  assert.equal(ctx.transferTypeUsesDeposits("bag:ECOMMERCE"), false);
  assert.equal(ctx.transferTypeUsesDeposits("leilao"), false);
  assert.equal(ctx.transferTypeUsesDeposits("transferencia"), true);
  const plain = ctx.transferLotPayload({ type: "transferencia", depositoOrigem: "CD", depositoDestino: "Loja" });
  assert.equal(plain.bagDestination, undefined);
  assert.equal(plain.depositoOrigem, "CD");
});

test("bagged triage transfer shows Na bag", () => {
  const { transferStatusLabel } = load(["transferStatusLabel", "transferLotType"]);
  assert.equal(transferStatusLabel("bagged", { source: "triage", wmsEnabled: true }), "Na bag");
  assert.equal(transferStatusLabel("bagged", { source: "triage" }), "Na bag");
});

test("bags never show the manual Bling sync or the kit; other groupings keep them", () => {
  const { transferBlingActions } = load(["transferBlingActions", "transferLotType"]);
  assert.deepEqual({ ...transferBlingActions({ bagDestination: "LOJA", type: "transferencia" }, true) }, { kit: false, sync: false });
  assert.deepEqual({ ...transferBlingActions({ bagDestination: "BIDU_LEILAO", bagExit: true, type: "transferencia" }, true) }, { kit: false, sync: false });
  assert.deepEqual({ ...transferBlingActions({ type: "transferencia" }, true) }, { kit: true, sync: true });
  assert.deepEqual({ ...transferBlingActions({ type: "leilao" }, true) }, { kit: true, sync: false });
  assert.deepEqual({ ...transferBlingActions({ type: "transferencia" }, false) }, { kit: false, sync: false });
});

test("the transfer detail route opens one grouping (QR of an exit bag)", () => {
  const { parseRoute } = load(["parseRoute"]);
  assert.deepEqual({ ...parseRoute("/transferencias/bag-1") }, { view: "transfers", transferLotId: "bag-1" });
  assert.deepEqual({ ...parseRoute("/transferencias") }, { view: "transfers" });
  assert.deepEqual({ ...parseRoute("/transferencias/bag-1/loja") }, { view: "transferReceive", transferLotId: "bag-1" });
});

const receiveBag = {
  id: "bag-1", name: "BAG-001", bagDestination: "LOJA", bagLabel: "Loja", status: "ready_sync",
  depositoOrigem: "CD", depositoDestino: "Loja", totalPlanned: 3, totalReceived: 1, totalPending: 2,
  items: [
    { sku: "SKU-A", triageCode: "LAB-20261204-000001", codigoMl: "ML1", descricao: "<b>Geladeira</b>", quantidade: 1, quantidadeConferida: 1 },
    { sku: "SKU-B", triageCode: "LAB-20261204-000002", codigoMl: "ML2", descricao: "Fogao", quantidade: 1, quantidadeConferida: 0 },
    { sku: "SKU-C", triageCode: "LAB-20261204-000003", codigoMl: "ML3", descricao: "Micro-ondas", quantidade: 1, quantidadeConferida: 0 }
  ]
};

test("bag receive page lists received and missing pieces", () => {
  const { bagReceiveListMarkup } = load(["bagReceiveListMarkup", "bagMissingCount"]);
  const html = bagReceiveListMarkup(receiveBag);
  assert.match(html, /Recebidas \(1\)/);
  assert.match(html, /Faltam \(2\)/);
  assert.match(html, /LAB-20261204-000001/);
  assert.match(html, /LAB-20261204-000003/);
  assert.match(html, /&lt;b>Geladeira/);
  assert.doesNotMatch(html, /<b>Geladeira/);
  assert.equal(bagReceiveListMarkup({ ...receiveBag, bagDestination: "" }), "");
});

test("close-missing button shows only for open-for-receipt non-exit bags", () => {
  const { bagCloseMissingMarkup, bagMissingCount } = load(["bagCloseMissingMarkup", "bagMissingCount"]);
  assert.equal(bagMissingCount(receiveBag), 2);
  const html = bagCloseMissingMarkup(receiveBag);
  assert.match(html, /Fechar bag com faltantes/);
  assert.match(html, /data-close-bag-missing="bag-1"/);
  assert.match(html, /data-missing-count="2"/);
  assert.equal(bagCloseMissingMarkup({ ...receiveBag, bagExit: true }), "");
  assert.equal(bagCloseMissingMarkup({ ...receiveBag, status: "synced" }), "");
  assert.equal(bagCloseMissingMarkup({ ...receiveBag, status: "open" }), "");
  assert.equal(bagCloseMissingMarkup({ ...receiveBag, bagDestination: "" }), "");
});

test("close button shows as Fechar bag when nothing is missing and the bag is not synced", async () => {
  const { bagCloseMissingMarkup } = load(["bagCloseMissingMarkup", "bagMissingCount"]);
  const complete = { ...receiveBag, totalPending: 0, items: receiveBag.items.map((item) => ({ ...item, quantidadeConferida: 1 })) };
  const html = bagCloseMissingMarkup(complete);
  assert.match(html, />Fechar bag</);
  assert.doesNotMatch(html, /faltantes/);
  assert.match(html, /data-missing-count="0"/);
  assert.equal(bagCloseMissingMarkup({ ...complete, status: "synced" }), "");
  assert.equal(bagCloseMissingMarkup({ ...complete, bagExit: true }), "");
  assert.equal(bagCloseMissingMarkup({ ...complete, status: "open" }), "");

  const asked = [];
  const ctx = load(["closeBagMissing"], { confirm: (text) => { asked.push(text); return false; } });
  await ctx.closeBagMissing("bag-1", { dataset: { missingCount: "0" } });
  await ctx.closeBagMissing("bag-1", { dataset: { missingCount: "2" } });
  assert.equal(asked[0], "Fechar a bag?");
  assert.equal(asked[1], "2 pecas nao chegaram e voltam para pendente. Fechar a bag?");
});

test("close button is on the authenticated WMS and complete receive pages too", () => {
  for (const name of ["renderTransferWmsEntryPage", "renderTransferReceiveCompletePage", "renderTransferReceivePage"]) {
    assert.ok(functionSource(name).includes('${lot.bagDestination && !state.transferReceivePublic ? `<div class="actions">${bagCloseMissingMarkup(lot)}</div>` : ""}'), name);
  }
});

test("bag Total recebido starts empty; ordinary transfer keeps the planned total", () => {
  assert.ok(functionSource("renderTransferReceivePage").includes('value="${lot.bagDestination ? "" : expected}"'));
});

test("ordinary transfer receive page is unchanged", () => {
  const { bagReceiveListMarkup, bagCloseMissingMarkup } = load(["bagReceiveListMarkup", "bagCloseMissingMarkup", "bagMissingCount"]);
  const plain = { ...receiveBag, bagDestination: undefined, bagLabel: undefined };
  assert.equal(bagReceiveListMarkup(plain), "");
  assert.equal(bagCloseMissingMarkup(plain), "");
  const body = functionSource("renderTransferReceivePage");
  assert.match(body, /lot\.bagDestination \? bagReceiveScanMarkup\(lot\) : ""/);
  assert.match(body, /Total recebido/);
});
