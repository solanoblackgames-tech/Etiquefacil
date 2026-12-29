import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import pg from "pg";

// Trava de foto: agrupamento aberto so fecha quando todo item tem foto (do agrupamento, do laudo ou do cadastro).
const PHOTO = "data:image/jpeg;base64,/9j/4AAQ";

async function importStore(cwd) {
  const storeUrl = pathToFileURL(path.join(cwd, "src", "store.js"));
  storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
  return import(storeUrl.href);
}

const item = (id, extra = {}) => ({
  id, transferLotId: "tl", sku: id.toUpperCase(), codigoMl: id.toUpperCase(), descricao: id, quantidade: 1, diagnosisPhoto: "",
  createdAt: "2026-12-28T10:00:00.000Z", ...extra
});

async function withStore(t, { status = "open", items, lots = [], products = [], triageItems = [], groupingType = "transferencia" }) {
  const cwd = process.cwd();
  const databaseUrl = process.env.DATABASE_URL;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-trava-foto-"));
  process.chdir(dir);
  delete process.env.DATABASE_URL;
  t.after(async () => {
    process.chdir(cwd);
    if (databaseUrl !== undefined) process.env.DATABASE_URL = databaseUrl;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const store = await importStore(cwd);
  await store.writeDb({
    users: [{ id: "owner", name: "Dono" }],
    lots,
    products,
    triageItems,
    transferLots: [{ id: "tl", userId: "owner", name: "KEV-1", type: groupingType, status, depositoOrigem: "Geral", depositoDestino: "Venda Direta", createdAt: "2026-12-28T10:00:00.000Z" }],
    transferItems: items
  });
  return store;
}
const release = (store) => store.releaseTransferLotForStore({ userId: "owner", transferLotId: "tl" });

test("nao fecha com item sem foto e diz quais faltam", async (t) => {
  const store = await withStore(t, { items: [item("a", { diagnosisPhoto: PHOTO }), item("b"), item("c")] });
  await assert.rejects(release(store), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /Faltam fotos em 2 itens: /);
    assert.match(error.message, /\bB\b/);
    assert.match(error.message, /\bC\b/);
    return true;
  });
  assert.equal((await store.getTransferLotDetail("owner", "tl")).status, "open");
});

test("vale a foto do agrupamento, do laudo ou do cadastro; texto solto no cadastro nao vale", async (t) => {
  const store = await withStore(t, {
    products: [{ id: "p1", userId: "owner", foto: "https://exemplo.test/tv.webp" }, { id: "p2", userId: "owner", foto: "sem foto ainda" }],
    triageItems: [{ id: "t1", userId: "owner", code: "LA1", diagnosisPhoto: PHOTO }],
    items: [item("a", { diagnosisPhoto: PHOTO }), item("b", { productId: "p1" }), item("c", { triageItemId: "t1" }), item("d", { productId: "p2" })]
  });
  const detail = await store.getTransferLotDetail("owner", "tl");
  const facts = Object.fromEntries(detail.items.map((entry) => [entry.id, entry.hasPhoto]));
  assert.deepEqual(facts, { a: true, b: true, c: true, d: false });
  assert.equal(detail.items.find((entry) => entry.id === "b").productPhoto, "https://exemplo.test/tv.webp");
  const light = await store.getTransferLotDetail("owner", "tl", { photos: false });
  assert.deepEqual(Object.fromEntries(light.items.map((entry) => [entry.id, entry.hasPhoto])), facts);
  assert.ok(light.items.every((entry) => entry.diagnosisPhoto === ""));
  await assert.rejects(release(store), /Falta foto em 1 item: D\./);
  const saved = await store.setTransferItemPhoto({ userId: "owner", transferLotId: "tl", itemId: "d", photo: PHOTO });
  assert.equal(saved.lot.items.find((entry) => entry.id === "d").hasPhoto, true);
  assert.equal((await release(store)).lot.status, "waiting_store");
});

test("leilao tambem trava", async (t) => {
  const store = await withStore(t, { groupingType: "leilao", items: [item("a")] });
  await assert.rejects(release(store), /sem foto/);
});

test("a foto so entra com agrupamento aberto, da mesma conta, valida, e nao troca a do laudo", async (t) => {
  const store = await withStore(t, { items: [item("a"), item("l", { triageItemId: "t1", diagnosisPhoto: PHOTO })] });
  const save = (extra) => store.setTransferItemPhoto({ userId: "owner", transferLotId: "tl", itemId: "a", photo: PHOTO, ...extra });
  await assert.rejects(save({ userId: "outro" }), /nao encontrado/);
  await assert.rejects(save({ itemId: "nada" }), /nao encontrado/);
  await assert.rejects(save({ photo: "" }), /Envie a foto/);
  await assert.rejects(save({ photo: "javascript:alert(1)" }), /invalida/);
  await assert.rejects(save({ itemId: "l" }), /foto do laudo/);
  await save({});
  await release(store);
  await assert.rejects(save({}), /ja fechado/);
  await assert.rejects(store.scanTransferLot({ userId: "owner", transferLotId: "tl", code: "A" }), /ja fechado/);
});

// Caso KEV-291226-08: a foto existia no laudo, mas bipar a etiqueta do laudo era recusado e o item entrava pelo SKU, sem foto.
const LAUDO_URL = "HTTPS://ETIQUEFACIL.COM.BR/LAUDO/LAB-20261216-000039";
const laudoStore = (t, { items = [], laudo = {}, ...extra } = {}) => withStore(t, {
  lots: [{ id: "l1", userId: "owner", nomeArquivo: "lote.xlsx" }],
  products: [{ id: "p1", lotId: "l1", sku: "TV-65", codigoMl: "ML65", descricao: "TV 65", foto: "", createdAt: "2026-12-01T10:00:00.000Z" }],
  triageItems: [{ id: "t1", userId: "owner", code: "LAB-20261216-000039", sku: "TV-65", diagnosisPhoto: PHOTO, status: "diagnosticado", createdAt: "2026-12-16T10:00:00.000Z", ...laudo }],
  items,
  ...extra
});
const scan = (store, code) => store.scanTransferLot({ userId: "owner", transferLotId: "tl", code });

test("bipar a etiqueta do laudo em agrupamento comum leva o produto com a foto do teste", async (t) => {
  const store = await laudoStore(t);
  await scan(store, LAUDO_URL);
  const [entry] = (await store.getTransferLotDetail("owner", "tl")).items;
  assert.deepEqual([entry.sku, entry.productId, entry.quantidade, entry.hasPhoto, entry.triageItemId], ["TV-65", "p1", 1, true, null]);
  await scan(store, "TV-65");
  const { items } = await store.getTransferLotDetail("owner", "tl");
  assert.equal(items.length, 1);
  assert.equal(items[0].quantidade, 2);
  assert.equal((await release(store)).lot.status, "waiting_store");
});

test("o laudo completa a foto que falta na linha, mas nao troca a que ja existe", async (t) => {
  const other = "data:image/png;base64,iVBORw0KGgo=";
  const store = await laudoStore(t, { items: [item("x", { sku: "TV-65", codigoMl: "ML65", productId: "p1" })] });
  await scan(store, "LAB-20261216-000039");
  let [entry] = (await store.getTransferLotDetail("owner", "tl")).items;
  assert.deepEqual([entry.quantidade, entry.diagnosisPhoto], [2, PHOTO]);
  await store.setTransferItemPhoto({ userId: "owner", transferLotId: "tl", itemId: "x", photo: other });
  await scan(store, LAUDO_URL);
  [entry] = (await store.getTransferLotDetail("owner", "tl")).items;
  assert.deepEqual([entry.quantidade, entry.diagnosisPhoto], [3, other]);
});

test("laudo sem foto continua travando; laudo de outra conta ou sem produto explica o motivo", async (t) => {
  const store = await laudoStore(t, { laudo: { diagnosisPhoto: "" } });
  await scan(store, LAUDO_URL);
  await assert.rejects(release(store), /Falta foto em 1 item: TV-65/);
  await assert.rejects(scan(store, "LAB-20261216-000999"), /Laudo LAB-20261216-000999 nao encontrado/);
  const db = await store.readDb();
  db.triageItems[0].sku = "SUMIU";
  await store.writeDb(db);
  await assert.rejects(scan(store, LAUDO_URL), /SKU SUMIU do laudo .* Bipe o SKU/);
  db.triageItems[0].userId = "outro";
  await store.writeDb(db);
  await assert.rejects(scan(store, LAUDO_URL), /nao encontrado/);
});

test("agrupamento fechado antes da trava segue o fluxo", async (t) => {
  const store = await withStore(t, { status: "waiting_store", items: [item("a")] });
  const lot = await store.getTransferLotDetail("owner", "tl");
  assert.equal(store.transferMissingPhotoRefusal(lot), "");
  assert.equal((await store.receiveTransferLotScan({ userId: "owner", transferLotId: "tl", code: "A" })).status, "received");
});

// Roda contra um Postgres vazio de teste: TRANSFER_LIST_TEST_DATABASE_URL=postgres://... npm test
test("trava de foto no PostgreSQL", { skip: !process.env.TRANSFER_LIST_TEST_DATABASE_URL }, async (t) => {
  const saved = { url: process.env.DATABASE_URL, ssl: process.env.PGSSL };
  process.env.DATABASE_URL = process.env.TRANSFER_LIST_TEST_DATABASE_URL;
  process.env.PGSSL = "false";
  t.after(() => {
    if (saved.url === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved.url;
    if (saved.ssl === undefined) delete process.env.PGSSL; else process.env.PGSSL = saved.ssl;
  });
  const store = await importStore(process.cwd());
  await store.listTransferLots("ninguem"); // cria as tabelas
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("delete from transfer_lots where id = 'pf-tl'");
    await client.query("delete from lots where id = 'pf-lote'");
    await client.query(`insert into users (id, tenant_id, tenant_name, name, email, password_hash)
      values ('pf-owner', 'pf-tenant', 'Teste', 'Dono', 'pf-owner@teste.local', 'x') on conflict (id) do nothing`);
    await client.query(`insert into lots (id, user_id, nome_arquivo, percentual_arremate, fornecedor, prefixo_sku, proximo_sequencial_sku)
      values ('pf-lote', 'pf-owner', 'lote.xlsx', 0, 'Teste', 'PF', 1)`);
    await client.query(`insert into products (id, lot_id, codigo_ml, sku, descricao, foto) values
      ('pf-p1', 'pf-lote', 'P1', 'P1', 'Com foto', 'https://exemplo.test/tv.webp'), ('pf-p2', 'pf-lote', 'P2', 'P2', 'Sem foto', '')`);
    await client.query(`insert into transfer_lots (id, user_id, name, deposito_origem, deposito_destino, status)
      values ('pf-tl', 'pf-owner', 'KEV-PG', 'Geral', 'RMA', 'open')`);
    await client.query("delete from triage_items where id = 'pf-t1'");
    await client.query(`insert into triage_items (id, user_id, code, sku, diagnosis_photo, status)
      values ('pf-t1', 'pf-owner', 'LAB-20261216-000039', 'P2', '${PHOTO}', 'diagnosticado')`);
    await client.query(`insert into transfer_items (id, transfer_lot_id, product_id, codigo_ml, sku, descricao, quantidade) values
      ('pf-1', 'pf-tl', 'pf-p1', 'P1', 'P1', 'Com foto', 1), ('pf-2', 'pf-tl', 'pf-p2', 'P2', 'P2', 'Sem foto', 2)`);
  } finally {
    await client.end();
  }
  const args = { userId: "pf-owner", transferLotId: "pf-tl" };
  await assert.rejects(store.releaseTransferLotForStore(args), /Falta foto em 1 item: P2\./);
  await assert.rejects(store.setTransferItemPhoto({ ...args, userId: "outro", itemId: "pf-2", photo: PHOTO }), /nao encontrado/);
  const { lot } = await store.setTransferItemPhoto({ ...args, itemId: "pf-2", photo: PHOTO });
  assert.ok(lot.items.every((entry) => entry.hasPhoto));
  assert.equal(lot.items.find((entry) => entry.id === "pf-2").diagnosisPhoto, PHOTO);
  const light = await store.getTransferLotDetail("pf-owner", "pf-tl", { photos: false });
  assert.ok(light.items.every((entry) => entry.hasPhoto && entry.diagnosisPhoto === ""));
  // Laudo bipado: soma na linha do produto; linha apagada volta ja com a foto do laudo.
  const scanned = await store.scanTransferLot({ ...args, code: LAUDO_URL });
  assert.equal(scanned.lot.items.find((entry) => entry.id === "pf-2").quantidade, 3);
  await store.deleteTransferLotItem({ ...args, itemId: "pf-2" });
  const again = (await store.scanTransferLot({ ...args, code: LAUDO_URL })).lot.items.find((entry) => entry.sku === "P2");
  assert.deepEqual([again.quantidade, again.diagnosisPhoto, again.productId, again.triageItemId], [1, PHOTO, "pf-p2", null]);
  await assert.rejects(store.scanTransferLot({ ...args, code: "LAB-20261216-000999" }), /Laudo .* nao encontrado/);
  assert.equal((await store.releaseTransferLotForStore(args)).lot.status, "waiting_store");
  await assert.rejects(store.setTransferItemPhoto({ ...args, itemId: "pf-2", photo: PHOTO }), /ja fechado/);
  await assert.rejects(store.scanTransferLot({ ...args, code: "P1" }), /ja fechado/);
});
