import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import {
  MAX_PENDENTES,
  PC_ONLINE_MS,
  SESSAO_MAX_MS,
  VALIDADE_MS,
  criarLeitorCelular,
  registrarRotasCelularLeitor
} from "../src/celular-leitor.js";

const MIN = 60_000;

function novo() {
  let t = 1_000_000;
  const leitor = criarLeitorCelular({ agora: () => t });
  const { token } = leitor.gerar({ userId: "u1", workspaceUserId: "w1" });
  return { leitor, token, advance: (ms) => { t += ms; }, agora: () => t };
}
const erro = (fn) => { try { fn(); } catch (e) { return e; } return null; };

test("gera, vence e renova ate o teto de 12 h", () => {
  let t = 1_000_000;
  const l = criarLeitorCelular({ agora: () => t });
  const { token, expiraEm } = l.gerar({ userId: "u1", workspaceUserId: "w1" });
  assert.equal(expiraEm, t + VALIDADE_MS);
  t += 9 * MIN;
  assert.equal(l.pc(token, "u1", {}).expiraEm, t + VALIDADE_MS);
  t += 10 * MIN;
  assert.equal(l.estado(token), null);
  assert.equal(erro(() => l.pc(token, "u1", {})).status, 404);
  assert.equal(erro(() => l.pc(token, "u1", {})).message, "QR vencido. Gere outro no PC.");

  const t0 = t;
  const g = l.gerar({ userId: "u1", workspaceUserId: "w1" });
  let ultimo = null;
  while (t - t0 < SESSAO_MAX_MS + 10 * MIN) {
    t += 5 * MIN;
    try { ultimo = l.pc(g.token, "u1", {}); } catch { break; }
    assert.ok(ultimo.expiraEm <= t0 + SESSAO_MAX_MS);
  }
  assert.ok(t - t0 <= SESSAO_MAX_MS + 5 * MIN, "venceu no teto");
  assert.equal(l.estado(g.token), null);
});

test("PC offline recusa com 409; online aceita; sinal some apos 10 s", () => {
  const { leitor, token, advance } = novo();
  const e = erro(() => leitor.receberCodigo(token, { id: "a1", code: "X" }));
  assert.equal(e.status, 409);
  assert.equal(e.message, "PC sem sinal. Abra o sistema no PC.");
  leitor.pc(token, "u1", { tela: "Conferencia" });
  assert.deepEqual(leitor.receberCodigo(token, { id: "a1", code: "X" }), { id: "a1", pendentes: 1 });
  advance(PC_ONLINE_MS + 1);
  assert.equal(erro(() => leitor.receberCodigo(token, { id: "a2", code: "Y" })).status, 409);
  assert.equal(leitor.estado(token).pcConectado, false);
});

test("id repetido e ignorado; fila em ordem e consumida", () => {
  const { leitor, token } = novo();
  leitor.pc(token, "u1", {});
  leitor.receberCodigo(token, { id: "a1", code: " abc " });
  leitor.receberCodigo(token, { id: "a2", code: "Def" });
  assert.deepEqual(leitor.receberCodigo(token, { id: "a1", code: "abc" }), { id: "a1", pendentes: 2 });
  const r = leitor.pc(token, "u1", {});
  assert.deepEqual(r.codigos, [{ id: "a1", code: "abc" }, { id: "a2", code: "Def" }]);
  assert.equal(r.celularConectado, true);
  assert.deepEqual(leitor.pc(token, "u1", {}).codigos, []);
  // reenvio depois de consumido tambem nao duplica
  leitor.receberCodigo(token, { id: "a1", code: "abc" });
  assert.deepEqual(leitor.pc(token, "u1", {}).codigos, []);
});

test("resultados do PC aparecem no estado do celular", () => {
  const { leitor, token } = novo();
  leitor.pc(token, "u1", { tela: "Pallet LOTE1" });
  leitor.receberCodigo(token, { id: "a1", code: "X1" });
  let est = leitor.estado(token);
  assert.equal(est.pcConectado, true);
  assert.equal(est.tela, "Pallet LOTE1");
  assert.deepEqual(est.leituras, [{ id: "a1", code: "X1", tom: "pendente", texto: "" }]);
  leitor.pc(token, "u1", {
    tela: "Pallet LOTE1",
    resultados: [{ id: "a1", tom: "ok", texto: "Etiqueta impressa" }, { id: "zz", tom: "ok", texto: "?" }, { id: "a1", tom: "xx", texto: "invalido" }]
  });
  est = leitor.estado(token);
  assert.deepEqual(est.leituras, [{ id: "a1", code: "X1", tom: "ok", texto: "Etiqueta impressa" }]);
});

test("limita tela, texto e historico", () => {
  const { leitor, token } = novo();
  leitor.pc(token, "u1", { tela: "t".repeat(500) });
  for (let i = 0; i < 25; i++) leitor.receberCodigo(token, { id: `id${i}`, code: `C${i}` });
  leitor.pc(token, "u1", { tela: "t".repeat(500), resultados: [{ id: "id24", tom: "erro", texto: "e".repeat(900) }] });
  const est = leitor.estado(token);
  assert.equal(est.tela.length, 120);
  assert.equal(est.leituras.length, 20);
  assert.equal(est.leituras[0].id, "id5");
  assert.equal(est.leituras[19].texto.length, 300);
});

test("usuario errado no PC da 403", () => {
  const { leitor, token } = novo();
  const e = erro(() => leitor.pc(token, "u2", {}));
  assert.equal(e.status, 403);
  assert.equal(e.message, "Pareamento de outro usuario.");
});

test("limite de 50 pendentes da 429", () => {
  const { leitor, token } = novo();
  leitor.pc(token, "u1", {});
  for (let i = 0; i < MAX_PENDENTES; i++) leitor.receberCodigo(token, { id: `p${i}`, code: `C${i}` });
  const e = erro(() => leitor.receberCodigo(token, { id: "extra", code: "Z" }));
  assert.equal(e.status, 429);
  assert.equal(e.message, "Leituras demais esperando o PC.");
});

test("codigo e id invalidos dao 400", () => {
  const { leitor, token } = novo();
  leitor.pc(token, "u1", {});
  for (const code of ["", "   ", undefined, null, "x".repeat(501)]) {
    const e = erro(() => leitor.receberCodigo(token, { id: "ok1", code }));
    assert.equal(e.status, 400);
    assert.equal(e.message, "Codigo invalido.");
  }
  for (const id of ["", undefined, 12, "a b", "x".repeat(65), "a/b"]) {
    assert.equal(erro(() => leitor.receberCodigo(token, { id, code: "A" })).status, 400);
  }
  assert.deepEqual(leitor.pc(token, "u1", {}).codigos, []);
  assert.deepEqual(leitor.receberCodigo(token, { id: "x".repeat(64), code: "x".repeat(500) }).pendentes, 1);
});

test("mantem a caixa do codigo", () => {
  const { leitor, token } = novo();
  leitor.pc(token, "u1", {});
  leitor.receberCodigo(token, { id: "a", code: "https://x/p/AbC" });
  assert.equal(leitor.pc(token, "u1", {}).codigos[0].code, "https://x/p/AbC");
});

// ---- rotas ----

async function start(t) {
  let now = 1_000_000;
  const leitor = criarLeitorCelular({ agora: () => now });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: req.headers["x-user"] || "u1" } }; next(); });
  registrarRotasCelularLeitor(app, {
    leitor,
    requireAuth: (_req, _res, next) => next(),
    workspaceUserId: () => "w1",
    publicBaseUrl: () => "https://exemplo.test"
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, headers = {}) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body || {}) });
  const gerar = async () => (await (await post("/api/celular/leitor/pareamento")).json()).token;
  return { base, post, gerar, advance: (ms) => { now += ms; } };
}

test("rota de pareamento devolve token, url e expiraEm", async (t) => {
  const s = await start(t);
  const res = await s.post("/api/celular/leitor/pareamento");
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.url, `https://exemplo.test/celular/leitor/${body.token}`);
  assert.equal(body.expiraEm, 1_000_000 + VALIDADE_MS);
});

test("fluxo completo: codigo, pc, estado", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  const semPc = await s.post(`/api/celular/leitor/${token}/codigo`, { id: "a1", code: "X" });
  assert.equal(semPc.status, 409);
  assert.deepEqual(await semPc.json(), { error: "PC sem sinal. Abra o sistema no PC." });

  const pc0 = await s.post(`/api/celular/leitor/pareamento/${token}/pc`, { tela: "Recebimento" });
  assert.deepEqual(Object.keys(await pc0.json()).sort(), ["celularConectado", "codigos", "expiraEm"]);

  const cod = await s.post(`/api/celular/leitor/${token}/codigo`, { id: "a1", code: " X " });
  assert.equal(cod.headers.get("cache-control"), "no-store");
  assert.deepEqual(await cod.json(), { ok: true, id: "a1", pendentes: 1 });

  const est1 = await fetch(`${s.base}/api/celular/leitor/${token}/estado`);
  assert.equal(est1.headers.get("cache-control"), "no-store");
  const e1 = await est1.json();
  assert.equal(e1.ok, true);
  assert.equal(e1.pcConectado, true);
  assert.equal(e1.tela, "Recebimento");
  assert.deepEqual(e1.leituras, [{ id: "a1", code: "X", tom: "pendente", texto: "" }]);

  const pc1 = await (await s.post(`/api/celular/leitor/pareamento/${token}/pc`, { tela: "Recebimento", resultados: [] })).json();
  assert.deepEqual(pc1.codigos, [{ id: "a1", code: "X" }]);
  assert.equal(pc1.celularConectado, true);

  await s.post(`/api/celular/leitor/pareamento/${token}/pc`, { tela: "Recebimento", resultados: [{ id: "a1", tom: "aviso", texto: "Excedente" }] });
  const e2 = await (await fetch(`${s.base}/api/celular/leitor/${token}/estado`)).json();
  assert.deepEqual(e2.leituras[0], { id: "a1", code: "X", tom: "aviso", texto: "Excedente" });
});

test("rota do PC recusa outro usuario com 403", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  const res = await s.post(`/api/celular/leitor/pareamento/${token}/pc`, {}, { "x-user": "u2" });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Pareamento de outro usuario." });
});

test("codigo invalido da 400 pela rota", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  await s.post(`/api/celular/leitor/pareamento/${token}/pc`, {});
  const res = await s.post(`/api/celular/leitor/${token}/codigo`, { id: "a1", code: "" });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Codigo invalido." });
});

test("token vencido ou inexistente da 404 com vencido nas quatro rotas", async (t) => {
  const s = await start(t);
  const token = await s.gerar();
  s.advance(11 * MIN);
  const esperado = { error: "QR vencido. Gere outro no PC.", vencido: true };
  const respostas = [
    await fetch(`${s.base}/api/celular/leitor/${token}/estado`),
    await s.post(`/api/celular/leitor/${token}/codigo`, { id: "a1", code: "X" }),
    await s.post(`/api/celular/leitor/pareamento/${token}/pc`, {}),
    await fetch(`${s.base}/api/celular/leitor/inexistente/estado`)
  ];
  for (const r of respostas) {
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), esperado);
  }
});

test("GET da pagina serve o html sem cache", async (t) => {
  const s = await start(t);
  const res = await fetch(`${s.base}/celular/leitor/qualquer`);
  assert.equal(res.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes("Leitor do PC"));
});
