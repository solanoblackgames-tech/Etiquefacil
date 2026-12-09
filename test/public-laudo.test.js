import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeLaudoPhoto,
  hostOfUrl,
  isPublicHost,
  listLaudoPhotos,
  renderPublicLaudoHtml,
  renderPublicLaudoNotFoundHtml,
  resolvePublicBaseUrl
} from "../src/public-laudo.js";

const JPEG = "data:image/jpeg;base64,/9j/";

test("lista fotos", () => {
  assert.equal(listLaudoPhotos(JPEG).length, 1);
  assert.equal(listLaudoPhotos(JSON.stringify([JPEG, "https://exemplo.com/a.jpg"])).length, 2);
  assert.deepEqual(listLaudoPhotos(""), []);
  assert.deepEqual(listLaudoPhotos(null), []);
  assert.deepEqual(listLaudoPhotos("[nao e json"), []);
});

test("decodifica jpeg", () => {
  const out = decodeLaudoPhoto(JPEG);
  assert.equal(out.contentType, "image/jpeg");
  assert.equal(out.buffer[0], 0xff);
  assert.equal(out.buffer[1], 0xd8);
  assert.equal(decodeLaudoPhoto("lixo"), null);
});

test("link vira redirect", () => {
  assert.deepEqual(decodeLaudoPhoto("https://exemplo.com/a.jpg"), { redirect: "https://exemplo.com/a.jpg" });
});

test("html nao vaza dado interno", () => {
  const item = {
    sku: "LEI010001", ean: "7891234567895", descricao: "Smart TV 50", diagnosis: "Tela ok", gradeAvaliada: "B",
    diagnosedAt: "2026-12-05T15:00:00.000Z", operatorUserId: "op-1", valorUnit: 999, precoCusto: 555,
    destination: "RMA", codigoBling2: "B123", userId: "owner-1"
  };
  const html = renderPublicLaudoHtml(item, { photoUrls: ["/p/tok/foto/1", "/p/tok/foto/2"], diagnosisLabel: "Funcionando com detalhes" });
  for (const bad of ["999", "555", "RMA", "B123", "operador", "owner-1", "op-1"]) assert.ok(!html.includes(bad), bad);
  for (const good of ["LEI010001", "7891234567895", "Smart TV 50", "Funcionando com detalhes", "Tela ok", "/p/tok/foto/1", "/p/tok/foto/2", "09/12/2026".slice(0, 0), "05/12/2026"]) assert.ok(html.includes(good), good);
  assert.ok(html.includes(">B<"));
  assert.ok(html.includes("viewport"));
  assert.ok(!/<script/i.test(html));
});

test("escapa html", () => {
  const html = renderPublicLaudoHtml({ descricao: "<script>alert(1)</script>" }, { photoUrls: ['"><x'], diagnosisLabel: "" });
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes('"><x'));
});

test("nao encontrado", () => {
  assert.ok(renderPublicLaudoNotFoundHtml().includes("Laudo nao encontrado."));
});

test("hosts", () => {
  assert.equal(isPublicHost("etiquefacil.com.br"), true);
  assert.equal(isPublicHost("app.etiquefacil.com.br:443"), true);
  for (const h of ["localhost:3000", "foo.localhost", "192.168.0.10", "10.0.0.5:8080", "127.0.0.1", "172.20.1.1", "[::1]", "[::1]:3000", "8.8.8.8", "",
    "servidor", "pc-joao", "servidor:3000", "pc-joao:8080", "nas.local", "x.lan:3000", "app.internal", "casa.home", "host.localdomain", "app.test", "::1", "fe80::1",
    "172.31.0.1", "172.15.0.1"]) assert.equal(isPublicHost(h), false, h);
  for (const h of ["10.example.com"]) assert.equal(isPublicHost(h), true, h);
});

test("resolvePublicBaseUrl", () => {
  assert.equal(resolvePublicBaseUrl({ configured: "etiquefacil.com.br", host: "app.etiquefacil.com.br", protocol: "http" }), "https://app.etiquefacil.com.br");
  assert.equal(resolvePublicBaseUrl({ configured: "https://x.com.br/", host: "y.com.br", protocol: "https" }), "https://x.com.br");
  assert.equal(resolvePublicBaseUrl({ configured: "", host: "etiquefacil.com.br", protocol: "http" }), "https://etiquefacil.com.br");
  assert.equal(resolvePublicBaseUrl({ configured: "ftp://x.com.br", host: "localhost:3000", protocol: "http" }), "http://localhost:3000");
  assert.equal(hostOfUrl("://quebrada"), "");
});

import { createPublicLaudoHandlers } from "../src/public-laudo.js";

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: null, redirected: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.type = () => res;
  res.send = (body) => { res.body = body; return res; };
  res.redirect = (code, url) => { res.statusCode = code; res.redirected = url; return res; };
  return res;
}

const TOKEN = "abcdefghijklmnopqrstuv";
function handlers(photo, { labelThrows = false } = {}) {
  const item = { sku: "S1", descricao: "Produto", diagnosisCondition: "COD_X", diagnosisPhoto: photo, userId: "u1" };
  return createPublicLaudoHandlers({
    getItem: async (token) => (token === TOKEN ? item : null),
    getLabel: async () => { if (labelThrows) throw new Error("x"); return "Rotulo da conta"; }
  });
}

test("rota: varias fotos aparecem e fora do intervalo da 404", async () => {
  const h = handlers(JSON.stringify([JPEG, JPEG]));
  const page = fakeRes();
  await h.page({ params: { token: TOKEN } }, page);
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers["cache-control"], "no-store");
  assert.ok(page.body.includes(`/p/${TOKEN}/foto/1`) && page.body.includes(`/p/${TOKEN}/foto/2`));
  assert.ok(!page.body.includes("/foto/3"));
  assert.ok(page.body.includes("Rotulo da conta"));
  const ok = fakeRes();
  await h.photo({ params: { token: TOKEN, n: "2" } }, ok);
  assert.equal(ok.headers["content-type"], "image/jpeg");
  for (const n of ["0", "3", "-1", "abc", "1.5"]) {
    const r = fakeRes();
    await h.photo({ params: { token: TOKEN, n } }, r);
    assert.equal(r.statusCode, 404, n);
  }
});

test("rota: token malformado, vazio ou de outra caixa da 404 neutro", async () => {
  const h = handlers(JPEG);
  for (const token of ["", "x", TOKEN.toUpperCase(), `${TOKEN}A`, undefined]) {
    const r = fakeRes();
    await h.page({ params: { token } }, r);
    assert.equal(r.statusCode, 404);
    assert.ok(r.body.includes("Laudo nao encontrado."));
  }
});

test("rota: foto como link redireciona e rotulo cai no codigo se falhar", async () => {
  const h = handlers("https://exemplo.com/a.jpg", { labelThrows: true });
  const r = fakeRes();
  await h.photo({ params: { token: TOKEN, n: "1" } }, r);
  assert.equal(r.statusCode, 302);
  assert.equal(r.redirected, "https://exemplo.com/a.jpg");
  const page = fakeRes();
  await h.page({ params: { token: TOKEN } }, page);
  assert.ok(page.body.includes("COD_X"));
});

test("so aceita jpeg, png e webp", () => {
  assert.equal(decodeLaudoPhoto("data:image/svg+xml;base64,PHN2Zz4="), null);
  assert.equal(decodeLaudoPhoto("data:image/jpg;base64,/9j/").contentType, "image/jpeg");
  assert.equal(decodeLaudoPhoto("data:image/png;base64,iVBORw0K").contentType, "image/png");
  assert.equal(decodeLaudoPhoto("data:image/webp;base64,UklGRg==").contentType, "image/webp");
});

test("rota: falha na consulta da 503 neutro e loga, nao 404", async () => {
  const errors = [];
  const h = createPublicLaudoHandlers({ getItem: async () => { throw new Error("db fora"); }, getLabel: async () => "", onError: (e) => errors.push(e) });
  const page = fakeRes();
  await h.page({ params: { token: TOKEN } }, page);
  assert.equal(page.statusCode, 503);
  assert.equal(page.headers["cache-control"], "no-store");
  assert.ok(page.body.includes("Nao foi possivel abrir o laudo agora."));
  const photo = fakeRes();
  await h.photo({ params: { token: TOKEN, n: "1" } }, photo);
  assert.equal(photo.statusCode, 503);
  assert.equal(errors.length, 2);
});

test("rota: foto sai com nosniff", async () => {
  const h = handlers(JPEG);
  const r = fakeRes();
  await h.photo({ params: { token: TOKEN, n: "1" } }, r);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
});
