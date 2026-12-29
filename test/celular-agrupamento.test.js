import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import {
  SESSAO_MAX_MS,
  VALIDADE_MS,
  criarPareamentoAgrupamento,
  registrarRotasCelularAgrupamento
} from "../src/celular-agrupamento.js";

const MIN = 60_000;

test("gera e renova ate o teto de 12 h", () => {
  let t = 1_000_000;
  const p = criarPareamentoAgrupamento({ agora: () => t });
  const { token, expiraEm } = p.gerar({ userId: "u1", workspaceUserId: "w1", transferLotId: "L1" });
  assert.equal(expiraEm, t + VALIDADE_MS);
  t += 9 * MIN;
  assert.equal(p.usar(token).expiraEm, t + VALIDADE_MS);
  t += 10 * MIN;
  assert.equal(p.usar(token), null, "parado 10 min vence");

  const t0 = t;
  const q = criarPareamentoAgrupamento({ agora: () => t });
  const g = q.gerar({ userId: "u1", workspaceUserId: "w1", transferLotId: "L1" });
  let ultimo = null;
  while (t - t0 < SESSAO_MAX_MS + 10 * MIN) {
    t += 5 * MIN;
    const r = q.usar(g.token);
    if (!r) break;
    ultimo = r;
    assert.ok(r.expiraEm <= t0 + SESSAO_MAX_MS);
  }
  assert.ok(ultimo.expiraEm <= t0 + SESSAO_MAX_MS);
  assert.ok(t - t0 <= SESSAO_MAX_MS + 5 * MIN, "venceu no teto");
  assert.equal(q.usar(g.token), null);
});

async function start(t, overrides = {}) {
  const calls = { scan: [], decrement: [], activity: [], photo: [] };
  const estado = { apagado: false };
  let now = 1_000_000;
  const pareamento = criarPareamentoAgrupamento({ agora: () => now });
  const lot = {
    id: "L1", name: "Lote X", status: "open", bagDestination: "", totalQty: 1, totalSkus: 1,
    items: [{ id: "i1", sku: "SKU1", descricao: "Coisa", quantidade: 1 }]
  };
  const deps = {
    pareamento,
    requireAuth: (_req, _res, next) => next(),
    requireTransferAccess: (_req, _res, next) => next(),
    workspaceUserId: () => "w1",
    publicBaseUrl: () => "https://exemplo.test",
    getTransferLotDetail: async (_u, id) => (id === "L1" && !estado.apagado ? overrides.lot || lot : null),
    scan: async (a) => {
      calls.scan.push(a);
      if (overrides.scanError) throw overrides.scanError;
      return { status: "added", product: { sku: "SKU1" }, lot: overrides.lot || lot };
    },
    decrement: async (a) => {
      calls.decrement.push(a);
      return { lot };
    },
    setPhoto: async (a) => {
      calls.photo.push(a);
      return { lot: { ...lot, items: lot.items.map((item) => ({ ...item, hasPhoto: true })) } };
    },
    loadUser: async () => overrides.user === undefined ? { id: "u1", workspaceUserId: "w1" } : overrides.user,
    hasTransferAccess: async () => overrides.access !== false,
    recordActivity: async (...a) => { calls.activity.push(a); },
    publicTokenFromScan: (c) => /\/p\/[A-Za-z0-9]+$/.test(c)
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: "u1" } }; next(); });
  registrarRotasCelularAgrupamento(app, deps);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  const gerar = async (id = "L1") => (await (await post(`/api/celular/pareamento/agrupamento/${id}`)).json()).token;
  return { base, post, gerar, calls, estado, advance: (ms) => { now += ms; } };
}

test("gerar devolve url e token de outro lote nao serve", async (t) => {
  const s = await start(t);
  const res = await s.post("/api/celular/pareamento/agrupamento/L1");
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.url, `https://exemplo.test/celular/agrupamento/${body.token}`);
  await s.post(`/api/celular/agrupamento/${body.token}/bipar`, { code: "x", transferLotId: "L2" });
  assert.equal(s.calls.scan[0].transferLotId, "L1");
  assert.equal(s.calls.scan[0].userId, "w1");
});

test("bipar chama scan com codigo em maiusculas e devolve itemId", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  const res = await s.post(`/api/celular/agrupamento/${token}/bipar`, { code: " abc123 " });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(s.calls.scan[0].code, "ABC123");
  assert.equal(body.ok, true);
  assert.equal(body.itemId, "i1");
  assert.equal(body.status, "added");
  assert.equal(body.lot.items[0].sku, "SKU1");
  assert.equal(s.calls.activity[0][1], "scan_transfer");
  assert.equal(s.calls.activity[0][2].origem, "celular");
});

test("QR publico mantem a caixa", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  await s.post(`/api/celular/agrupamento/${token}/bipar`, { code: "https://x/p/AbC123" });
  assert.equal(s.calls.scan[0].code, "https://x/p/AbC123");
});

test("recusa usuario sem permissao ou inexistente", async (t) => {
  for (const o of [{ access: false }, { user: null }]) {
    const s = await start(t, o);
    // Cada recusa revoga o token: um token novo para cada rota.
    const a = await s.post(`/api/celular/agrupamento/${await s.gerar()}/bipar`, { code: "A" });
    const b = await s.post(`/api/celular/agrupamento/${await s.gerar()}/desfazer`, { itemId: "i1" });
    assert.equal(a.status, 403);
    assert.equal(b.status, 403);
    assert.equal(s.calls.scan.length, 0);
    assert.equal(s.calls.decrement.length, 0);
  }
});

test("token vencido da 404 nas tres rotas de token", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  s.advance(11 * MIN);
  const g = await fetch(`${s.base}/api/celular/agrupamento/${token}`);
  const b = await s.post(`/api/celular/agrupamento/${token}/bipar`, { code: "A" });
  const d = await s.post(`/api/celular/agrupamento/${token}/desfazer`, { itemId: "i1" });
  for (const r of [g, b, d]) {
    assert.equal(r.status, 404);
    // So o token vencido leva "vencido": e o que faz a pagina do celular parar.
    assert.deepEqual(await r.json(), { error: "QR vencido. Gere outro no PC.", vencido: true });
  }
  assert.equal(s.calls.scan.length, 0);
});

test("GET do estado devolve resumo com no-store", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  const res = await fetch(`${s.base}/api/celular/agrupamento/${token}`);
  const body = await res.json();
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(body.ok, true);
  assert.equal(body.lot.name, "Lote X");
  assert.deepEqual(body.lot.items[0], { id: "i1", sku: "SKU1", descricao: "Coisa", quantidade: 1 });
});

test("gerar recusa lote enviado ao Bling e lote inexistente", async (t) => {
  const s = await start(t, { lot: { id: "L1", status: "synced", items: [] } });
  assert.equal((await s.post("/api/celular/pareamento/agrupamento/L1")).status, 409);
  const s2 = await start(t);
  assert.equal((await s2.post("/api/celular/pareamento/agrupamento/NADA")).status, 404);
  const s3 = await start(t, { lot: { id: "L1", status: "released", bagDestination: "BAG", items: [] } });
  assert.equal((await s3.post("/api/celular/pareamento/agrupamento/L1")).status, 409);
  const s4 = await start(t, { lot: { id: "L1", status: "released", items: [] } });
  assert.equal((await s4.post("/api/celular/pareamento/agrupamento/L1")).status, 409);
});

test("lote liberado ou apagado depois do QR encerra GET, bipar e desfazer", async (t) => {
  // Liberado: o QR nasce com lote aberto e o lote muda depois.
  const mut = { id: "L1", status: "open", items: [] };
  const a = await start(t, { lot: mut });
  const tokenA = await a.gerar();
  mut.status = "released";
  const b = await start(t);
  const tokenB = await b.gerar();
  b.estado.apagado = true;
  for (const [s, token, esperado, msg] of [
    [a, tokenA, 409, "Agrupamento liberado. Bipagem pelo celular encerrada."],
    [b, tokenB, 404, "Estrutura de transferencia nao encontrada."]
  ]) {
    const g = await fetch(`${s.base}/api/celular/agrupamento/${token}`);
    const bp = await s.post(`/api/celular/agrupamento/${token}/bipar`, { code: "A" });
    const d = await s.post(`/api/celular/agrupamento/${token}/desfazer`, { itemId: "i1" });
    for (const r of [g, bp, d]) {
      assert.equal(r.status, esperado);
      assert.deepEqual(await r.json(), { error: msg, vencido: true });
    }
    assert.equal(s.calls.scan.length, 0);
    assert.equal(s.calls.decrement.length, 0);
  }
});

test("GET tambem reconfere o usuario e o token e revogado", async (t) => {
  const casos = [{ access: false }, { user: null }, { user: { id: "u1", workspaceUserId: "outro" } }];
  for (const o of casos) {
    const s = await start(t, o);
    const token = await s.gerar();
    const g = await fetch(`${s.base}/api/celular/agrupamento/${token}`);
    assert.equal(g.status, 403);
    assert.deepEqual(await g.json(), { error: "Usuario sem acesso a transferencia.", vencido: true });
    const depois = await fetch(`${s.base}/api/celular/agrupamento/${token}`);
    assert.equal(depois.status, 404, "token revogado");
  }
  // Admin de outro workspace e dono do proprio workspace passam.
  for (const user of [{ id: "u1", role: "admin" }, { id: "w1" }]) {
    const s = await start(t, { user });
    const token = await s.gerar();
    assert.equal((await fetch(`${s.base}/api/celular/agrupamento/${token}`)).status, 200);
  }
});

test("erro do scan sai com status e mensagem", async (t) => {
  const err = Object.assign(new Error("Produto nao encontrado nos lotes deste usuario."), { status: 404 });
  const s = await start(t, { scanError: err });
  const token = await s.gerar();
  const res = await s.post(`/api/celular/agrupamento/${token}/bipar`, { code: "A" });
  assert.equal(res.status, 404);
  // Produto nao encontrado tambem e 404, mas nao pode parar o celular.
  assert.deepEqual(await res.json(), { error: "Produto nao encontrado nos lotes deste usuario." });
});

test("desfazer chama decrement com itemId e lote do token", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  const res = await s.post(`/api/celular/agrupamento/${token}/desfazer`, { itemId: "i1", transferLotId: "L2" });
  assert.equal(res.status, 200);
  assert.deepEqual(s.calls.decrement[0], { userId: "w1", transferLotId: "L1", itemId: "i1" });
  assert.equal(s.calls.activity[0][1], "decrement_transfer_item");
  assert.equal((await res.json()).ok, true);
});

test("celular recebe os itens sem foto e grava a foto no item do agrupamento do token", async (t) => {
  const lot = { id: "L1", name: "Lote X", status: "open", items: [
    { id: "i1", sku: "SKU1", descricao: "Coisa", hasPhoto: false },
    { id: "i2", sku: "SKU2", descricao: "Outra", hasPhoto: true }
  ] };
  const s = await start(t, { lot });
  const token = await s.gerar();
  const estado = await (await fetch(`${s.base}/api/celular/agrupamento/${token}`)).json();
  assert.deepEqual(estado.lot.semFoto, [{ id: "i1", sku: "SKU1", descricao: "Coisa" }]);
  const foto = "data:image/jpeg;base64,/9j/4AAQ";
  const res = await s.post(`/api/celular/agrupamento/${token}/foto`, { itemId: "i1", foto, transferLotId: "L2" });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).lot.semFoto, []);
  assert.deepEqual(s.calls.photo, [{ userId: "w1", transferLotId: "L1", itemId: "i1", photo: foto }]);
  assert.equal(s.calls.activity.at(-1)[1], "transfer_item_photo");
});

test("foto do celular: recusa formato invalido, QR vencido, sem acesso e agrupamento fechado", async (t) => {
  const foto = "data:image/jpeg;base64,/9j/4AAQ";
  const s = await start(t);
  const token = await s.gerar();
  for (const ruim of ["", "https://x/a.jpg", "data:image/svg+xml;base64,AAAA", null]) {
    assert.equal((await s.post(`/api/celular/agrupamento/${token}/foto`, { itemId: "i1", foto: ruim })).status, 400);
  }
  s.advance(11 * MIN);
  assert.equal((await s.post(`/api/celular/agrupamento/${token}/foto`, { itemId: "i1", foto })).status, 404);
  assert.equal(s.calls.photo.length, 0);
  const semAcesso = await start(t, { access: false });
  assert.equal((await semAcesso.post(`/api/celular/agrupamento/${await semAcesso.gerar()}/foto`, { itemId: "i1", foto })).status, 403);
  const mut = { id: "L1", status: "open", items: [] };
  const fechado = await start(t, { lot: mut });
  const tokenFechado = await fechado.gerar();
  mut.status = "waiting_store";
  assert.equal((await fechado.post(`/api/celular/agrupamento/${tokenFechado}/foto`, { itemId: "i1", foto })).status, 409);
  assert.equal(fechado.calls.photo.length, 0);
});
