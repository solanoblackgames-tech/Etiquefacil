import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { withBagStore } from "./helpers/bag-store.js";

const TODAY_BRT = (store) => store.transferLotBrtDate(new Date());

async function seedUsers(store) {
  const db = await store.readDb();
  db.users.push(
    { id: "op-jose", parentUserId: "owner-1", role: "operator", operatorCode: 1002, name: "José Netto", email: "jose@example.com", createdAt: "2026-08-27T00:02:00.000Z" },
    { id: "op-semletra", parentUserId: "owner-1", role: "operator", operatorCode: 1039, name: "12 -", email: "x@example.com", createdAt: "2026-08-27T00:03:00.000Z" },
    { id: "owner-2", role: "owner", name: "Kevin Dois", email: "k2@example.com", createdAt: "2026-08-27T00:04:00.000Z" }
  );
  await store.writeDb(db);
}

const base = { depositoOrigem: "Geral", depositoDestino: "Loja", type: "transferencia" };

test("criacao manual gera KEV-DDMMYY-NN com prefixo sem acento e fallback OPR", async () => {
  await withBagStore(async (store) => {
    await seedUsers(store);
    const a = await store.createTransferLot({ userId: "owner-1", createdByUserId: "op-jose", descricao: "TVs", ...base });
    assert.match(a.name, /^[A-Z]{3}-\d{6}-\d{2,}$/);
    assert.equal(a.name, `JOS-${TODAY_BRT(store)}-01`);
    const b = await store.createTransferLot({ userId: "owner-1", createdByUserId: "op-semletra", ...base });
    assert.equal(b.name, `OPR-${TODAY_BRT(store)}-02`);
  });
});

test("sequencia do dia e por conta, entre operadores, e outra conta comeca em 01", async () => {
  await withBagStore(async (store) => {
    await seedUsers(store);
    const first = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", ...base });
    const second = await store.createTransferLot({ userId: "owner-1", createdByUserId: "op-jose", ...base });
    const other = await store.createTransferLot({ userId: "owner-2", ...base });
    assert.match(first.name, /^ANA-\d{6}-01$/);
    assert.match(second.name, /^JOS-\d{6}-02$/);
    assert.match(other.name, /^KEV-\d{6}-01$/);
  });
});

test("usa o maior sufixo + 1 (apagar um nao repete numero) e passa de 99", async () => {
  await withBagStore(async (store) => {
    const day = TODAY_BRT(store);
    const db = await store.readDb();
    db.transferLots.push({ id: "old", userId: "owner-1", name: `ANA-${day}-98`, createdAt: new Date().toISOString() });
    await store.writeDb(db);
    const a = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", ...base });
    const b = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", ...base });
    assert.equal(a.name, `ANA-${day}-99`);
    assert.equal(b.name, `ANA-${day}-100`);
  });
});

test("nome antigo (Nome DDMMYY-NNN) nao entra na sequencia nova", async () => {
  await withBagStore(async (store) => {
    const db = await store.readDb();
    db.transferLots.push({ id: "old", userId: "owner-1", name: `Ana ${TODAY_BRT(store)}-007`, createdAt: new Date().toISOString() });
    await store.writeDb(db);
    const a = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", ...base });
    assert.match(a.name, /-01$/);
  });
});

test("data do nome usa o fuso de Sao Paulo, nao o do servidor", async () => {
  await withBagStore(async (store) => {
    // 23:30 BRT de 14/12/2026 = 02:30Z de 15/12
    assert.equal(store.transferLotBrtDate("2026-12-15T02:30:00.000Z"), "141226");
    assert.equal(store.transferLotBrtDate("2026-12-15T03:00:00.000Z"), "151226");
    assert.equal(store.formatManualTransferLotName({ creator: { name: "Kevin" }, sequence: 3, createdAt: "2026-12-15T02:30:00.000Z" }), "KEV-141226-03");
    assert.equal(store.transferLotInitials("odalys sanchez"), "ODA");
    assert.equal(store.transferLotInitials("José Netto"), "JOS");
    assert.equal(store.transferLotInitials("Al"), "OPR");
  });
});

test("agrupamento de triagem continua com o nome antigo e nao consome a sequencia nova", async () => {
  await withBagStore(async (store) => {
    const day = TODAY_BRT(store);
    const db = await store.readDb();
    // formato antigo = <Nome> DDMMYY-NNN
    db.transferLots.push({ id: "tri", userId: "owner-1", source: "triage", name: `Ana ${day}-001`, createdAt: new Date().toISOString() });
    await store.writeDb(db);
    const manual = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", ...base });
    assert.match(manual.name, /^ANA-\d{6}-01$/);
    const after = await store.readDb();
    assert.equal(after.transferLots.find((lot) => lot.id === "tri").name, `Ana ${day}-001`);
  });
});

test("bag tambem recebe o nome novo", async () => {
  await withBagStore(async (store) => {
    const bag = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", bagDestination: "LOJA" });
    assert.match(bag.name, /^ANA-\d{6}-01$/);
    assert.equal(bag.bagDestination, "LOJA");
  });
});

// ---- UI ----
const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
function functionSource(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}[(]`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start);
  const end = rest.slice(1).search(/\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function runShowQr(lot) {
  const preview = { innerHTML: "" };
  const modal = { classList: { remove() {} }, focus() {} };
  const state = { transferLots: [lot], labelLargeQr: false };
  const context = vm.createContext({
    state,
    window: { location: { origin: "https://x.test" } },
    escapeHtml: (value) => String(value ?? ""),
    transferReceivePath: (item) => `/r/${item.id}`,
    currentLabelReturnFocusSelectors: () => null,
    updateLabelFontControls() {},
    bagQrLabelMarkup: () => '<section class="transfer-qr-label bag-qr-label"></section>',
    $: (selector) => (selector === "#labelPreview" ? preview : selector === "#labelModal" ? modal : { textContent: "" })
  });
  vm.runInContext(functionSource("showTransferQrLabel"), context);
  context.showTransferQrLabel(lot.id);
  return { state, html: preview.innerHTML };
}

test("etiqueta do agrupamento sai em 100x150 com o nome grande; bag fica no formato pequeno", () => {
  const lot = { id: "l1", name: "KEV-141226-03", descricao: "TVs riscadas", depositoOrigem: "Geral", depositoDestino: "RMA", totalQty: 4, totalSkus: 2 };
  const { state, html } = runShowQr(lot);
  assert.equal(state.labelLargeQr, true);
  assert.match(html, /class="transfer-qr-label transfer-qr-label-large"/);
  assert.match(html, /transfer-label-name">KEV-141226-03</);
  assert.match(html, /TVs riscadas/);
  const bag = runShowQr({ ...lot, bagDestination: "LOJA" });
  assert.equal(bag.state.labelLargeQr, false);
  assert.doesNotMatch(bag.html, /transfer-qr-label-large/);
});

test("formulario mostra Observacao (opcional) e a mensagem de sucesso traz o nome gerado", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Observação \(opcional\)<input name="descricao" maxlength="80"/);
  assert.match(functionSource("createTransferLot"), /Agrupamento\$\{createdName\} criado/);
  const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.transfer-qr-label\.transfer-qr-label-large \{[^}]*height: 150mm;[^}]*width: 100mm;/);
});
