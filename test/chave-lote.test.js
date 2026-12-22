import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test, { after, before, describe } from "node:test";
import express from "express";
import pg from "pg";
import XLSX from "xlsx";
import { gerarChaveLote, hashChaveLote, lerChaveLote, lerDadosLote, registrarRotasChaveLote } from "../src/chave-lote.js";
import { importSpecialistWorkbook } from "../src/domain.js";
import { withBagStore } from "./helpers/bag-store.js";

function planilha(linhas = [["ML-1", "RZ-1", 2], ["ML-2", "RZ-1", 3]]) {
  const workbook = XLSX.utils.book_new();
  const dados = linhas.map(([ml, rz, qtd]) => [ml, rz, qtd, `Produto ${ml}`, 100, 100 * qtd]);
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Codigo ML", "Codigo RZ", "Qtd", "Descricao", "Valor Unit", "Valor Total"], ...dados]), "Itens");
  return XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
}

async function subir(t, store, { user = { id: "owner-1", role: "owner" }, importarPlanilha = importSpecialistWorkbook } = {}) {
  const app = express();
  app.use((req, _res, next) => { req.session = { user: req.get("x-sem-login") ? null : user }; next(); });
  registrarRotasChaveLote(app, {
    store,
    requireAuth: (req, res, next) => (req.session.user ? next() : res.status(401).json({ error: "login" })),
    requireOwner: (req, res, next) => (req.session.user.role === "owner" ? next() : res.status(403).json({ error: "dono" })),
    workspaceUserId: (req) => req.session.user.workspaceUserId || req.session.user.id,
    importarPlanilha,
    aplicarNcm: async () => {}
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const perfil = (method) => fetch(`${base}/api/profile/chave-lote`, { method });
  const lancar = (chave, { nome = "LOTE 10.xlsx", arquivo = planilha(), ...campos } = {}) => {
    const form = new FormData();
    if (arquivo) form.append("file", new Blob([arquivo]), nome);
    for (const [campo, valor] of Object.entries({ auctionPercent: "20", fornecedor: "WMS", skuPrefix: "10l", quantidadeEsperada: "5", ...campos })) form.append(campo, valor);
    return fetch(`${base}/api/agente/lotes`, { method: "POST", headers: { "x-sem-login": "1", ...(chave ? { authorization: `Bearer ${chave}` } : {}) }, body: form });
  };
  const gerar = async () => (await (await perfil("POST")).json()).texto;
  return { perfil, lancar, gerar };
}

test("lerChaveLote aceita so Bearer com uma chave no formato certo", () => {
  const chave = gerarChaveLote();
  assert.equal(lerChaveLote(`Bearer ${chave}`), chave);
  assert.equal(lerChaveLote(`bearer  ${chave}`), chave);
  for (const ruim of [undefined, "", chave, `Basic ${chave}`, `Bearer ${chave} x`, `Bearer ${chave.slice(0, -1)}`, "Bearer etqlote_"]) assert.equal(lerChaveLote(ruim), null);
});

test("lerDadosLote recusa dado faltando ou fora do limite", () => {
  const file = { originalname: "a.XLSX", buffer: Buffer.from("x") };
  const body = { auctionPercent: "19.9", fornecedor: " WMS ", skuPrefix: "272l", quantidadeEsperada: "7" };
  assert.deepEqual(lerDadosLote({ body, file }), { auctionPercent: 19.9, fornecedor: "WMS", skuPrefix: "272L", quantidadeEsperada: 7 });
  for (const ruim of [{ auctionPercent: "0" }, { auctionPercent: "101" }, { auctionPercent: "" }, { auctionPercent: "vinte" }, { fornecedor: " " }, { skuPrefix: "" }, { quantidadeEsperada: "" }, { quantidadeEsperada: "1.5" }]) {
    assert.throws(() => lerDadosLote({ body: { ...body, ...ruim }, file }), (e) => e.status === 400);
  }
  assert.throws(() => lerDadosLote({ body, file: undefined }), (e) => e.status === 400);
  assert.throws(() => lerDadosLote({ body, file: { ...file, originalname: "a.csv" } }), /xlsx/);
});

test("lote lancado pela chave nasce oculto, com o mesmo conteudo do lancamento manual", async (t) => {
  await withBagStore(async (store) => {
    const { lancar, gerar, perfil } = await subir(t, store);
    const res = await lancar(await gerar());
    const { lote } = await res.json();
    assert.equal(res.status, 201);
    assert.deepEqual({ ...lote, id: undefined }, { id: undefined, nomeArquivo: "LOTE 10.xlsx", prefixoSku: "10L", fornecedor: "WMS", percentualArremate: 20, ocultoOperadores: true, produtos: 2, pecas: 5 });
    assert.equal(await store.isUserLotHiddenFromOperators("owner-1", lote.id), true);
    const db = await store.readDb();
    assert.deepEqual(db.products.map((p) => p.precoCusto), [20, 20]);
    assert.equal((await (await perfil("GET")).json()).chave.ultimoUso.lote, "LOTE 10.xlsx");
  });
});

test("o banco guarda so o hash, e o status nunca devolve a chave nem o hash", async (t) => {
  await withBagStore(async (store) => {
    const { gerar, perfil } = await subir(t, store);
    const texto = await gerar();
    assert.ok(!(await fs.readFile("data/db.json", "utf8")).includes(texto));
    const status = await (await perfil("GET")).text();
    assert.ok(!status.includes(texto) && !status.includes(hashChaveLote(texto)));
    assert.equal(JSON.parse(status).chave.final, texto.slice(-4));
  });
});

test("chave ausente, errada, trocada ou revogada da 401 sem ler a planilha", async (t) => {
  await withBagStore(async (store) => {
    let leituras = 0;
    const { lancar, gerar, perfil } = await subir(t, store, { importarPlanilha: async (...args) => { leituras += 1; return importSpecialistWorkbook(...args); } });
    const antiga = await gerar();
    const atual = await gerar();
    for (const chave of [null, "x", gerarChaveLote(), antiga]) assert.equal((await lancar(chave)).status, 401);
    await perfil("DELETE");
    assert.equal((await lancar(atual)).status, 401);
    assert.equal((await (await perfil("GET")).json()).chave, null);
    assert.equal(leituras, 0);
    assert.equal((await store.readDb()).lots.length, 0);
  });
});

test("operador e visitante nao geram, veem nem revogam a chave", async (t) => {
  await withBagStore(async (store) => {
    const operador = await subir(t, store, { user: { id: "operator-1", workspaceUserId: "owner-1", role: "operator" } });
    const visitante = await subir(t, store, { user: null });
    for (const method of ["GET", "POST", "DELETE"]) {
      assert.equal((await operador.perfil(method)).status, 403);
      assert.equal((await visitante.perfil(method)).status, 401);
    }
  });
});

test("a chave para de valer se a conta some ou vira operador", async () => {
  await withBagStore(async (store) => {
    const hash = hashChaveLote(gerarChaveLote());
    await store.saveLotKey("owner-1", { hash, final: "0000" });
    assert.equal(await store.findOwnerIdByLotKeyHash(hash), "owner-1");
    const db = await store.readDb();
    db.users.find((user) => user.id === "owner-1").parentUserId = "outro";
    await store.writeDb(db);
    assert.equal(await store.findOwnerIdByLotKeyHash(hash), null);
    db.users = db.users.filter((user) => user.id !== "owner-1");
    await store.writeDb(db);
    assert.equal(await store.findOwnerIdByLotKeyHash(hash), null);
  });
});

test("recusa quantidade divergente e lote repetido sem gravar nada", async (t) => {
  await withBagStore(async (store) => {
    const { lancar, gerar } = await subir(t, store);
    const chave = await gerar();
    const divergente = await lancar(chave, { quantidadeEsperada: "6" });
    assert.equal(divergente.status, 422);
    assert.match((await divergente.json()).error, /tem 5 pecas.*conferidas 6/);
    assert.equal((await store.readDb()).lots.length, 0);

    assert.equal((await lancar(chave)).status, 201);
    assert.equal((await lancar(chave, { nome: "outro.xlsx" })).status, 409, "mesmo prefixo");
    assert.equal((await lancar(chave, { nome: "lote  10.XLSX", skuPrefix: "11L" })).status, 409, "mesmo nome");
    assert.equal((await lancar(chave, { nome: "LOTE 11.xlsx", skuPrefix: "11L" })).status, 201);
    assert.equal((await store.readDb()).lots.length, 2);
  });
});

test("nome de arquivo com acento chega inteiro", async (t) => {
  await withBagStore(async (store) => {
    const { lancar, gerar } = await subir(t, store);
    const res = await lancar(await gerar(), { nome: "LEILÃO Nº 10.xlsx" });
    assert.equal((await res.json()).lote.nomeArquivo, "LEILÃO Nº 10.xlsx");
  });
});

test("falha ao anotar o uso nao transforma lote criado em erro", async (t) => {
  await withBagStore(async (store) => {
    t.mock.method(console, "error", () => {});
    const { lancar, gerar } = await subir(t, { ...store, recordLotKeyUse: async () => { throw new Error("banco"); } });
    assert.equal((await lancar(await gerar())).status, 201);
  });
});

test("lancamento manual segue visivel e aceita prefixo repetido, como antes", async () => {
  await withBagStore(async (store) => {
    for (const nome of ["a.xlsx", "b.xlsx"]) {
      const imported = await importSpecialistWorkbook(planilha(), { auctionPercent: 20, fornecedor: "WMS", skuPrefix: "10L" });
      const lot = await store.createLotFromImport({ userId: "owner-1", originalName: nome, auctionPercent: 20, fornecedor: "WMS", skuPrefix: "10L", imported });
      assert.equal(lot.ocultoOperadores, false);
    }
  });
});

const PG_URL = process.env.CHAVE_LOTE_PG_URL || "";
describe("chave de lote no Postgres", { skip: !PG_URL && "defina CHAVE_LOTE_PG_URL para rodar contra um Postgres descartavel" }, () => {
  const original = { DATABASE_URL: process.env.DATABASE_URL, PGSSL: process.env.PGSSL };
  let admin;
  let store;
  before(async () => {
    const url = new URL(PG_URL);
    assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /test/i.test(url.pathname), "use um banco local de teste");
    admin = new pg.Client({ connectionString: PG_URL, ssl: false });
    await admin.connect();
    await admin.query("drop schema if exists public cascade");
    await admin.query("create schema public");
    process.env.DATABASE_URL = PG_URL;
    process.env.PGSSL = "false";
    store = await import(`../src/store.js?chave-lote-pg=${Date.now()}`);
    await store.ensureStore();
    await admin.query("insert into users (id, tenant_id, tenant_name, name, email, password_hash, role) values ('owner-1', 't-1', 'Loja', 'Loja', 'loja@example.com', 'x', 'owner')");
  });
  after(async () => {
    await store?.getPgPool().end();
    await admin?.end();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("gera, lanca oculto, recusa repetido e revoga", async (t) => {
    const { lancar, gerar, perfil } = await subir(t, store);
    const chave = await gerar();
    assert.equal((await lancar(chave)).status, 201);
    assert.equal((await admin.query("select oculto_operadores from lots")).rows[0].oculto_operadores, true);
    assert.equal((await lancar(chave)).status, 409);
    await perfil("DELETE");
    assert.equal((await lancar(chave, { skuPrefix: "12L", nome: "12.xlsx" })).status, 401);
    assert.equal((await admin.query("select count(*)::int as n from lots")).rows[0].n, 1);
  });

  test("cinco envios iguais ao mesmo tempo criam um lote so", async (t) => {
    const { lancar, gerar } = await subir(t, store);
    const chave = await gerar();
    const status = (await Promise.all(Array.from({ length: 5 }, () => lancar(chave, { nome: "LOTE 20.xlsx", skuPrefix: "20L" })))).map((res) => res.status).sort();
    assert.deepEqual(status, [201, 409, 409, 409, 409]);
    assert.equal((await admin.query("select count(*)::int as n from lots where prefixo_sku = '20L'")).rows[0].n, 1);
  });
});
