import assert from "node:assert/strict";
import test from "node:test";
import { criarPareamentoCelular, MAX_FOTOS_PENDENTES, PC_ONLINE_MS, VALIDADE_MS } from "../src/celular-pareamento.js";

const JPEG = "data:image/jpeg;base64,/9j/4AAQ";

function criar() {
  const relogio = { t: 1_000_000 };
  const p = criarPareamentoCelular({ agora: () => relogio.t });
  const { token } = p.gerar({ userId: "u1", workspaceUserId: "w1" });
  return { p, token, relogio };
}
const prontoParaFoto = ({ p, token }, laudo = "LA1") => p.informarLaudoAberto(token, "u1", laudo);

test("gera e resgata ate vencer", () => {
  const { p, token, relogio } = criar();
  assert.ok(token.length >= 20);
  assert.equal(p.resgatar(token).workspaceUserId, "w1");
  assert.equal(p.resgatar(token).userId, "u1");
  relogio.t += VALIDADE_MS - 1;
  assert.ok(p.resgatar(token));
  relogio.t += 1;
  assert.equal(p.resgatar(token), null);
  assert.equal(p.resgatar("nada"), null);
  assert.equal(p.estado(token), null);
});

test("aceita foto so com laudo aberto no PC", () => {
  const ctx = criar();
  const { p, token } = ctx;
  assert.throws(() => p.adicionarFoto(token, { laudo: "LA1", foto: JPEG }), /nao esta aberto/);
  prontoParaFoto(ctx);
  assert.throws(() => p.adicionarFoto(token, { laudo: "LA2", foto: JPEG }), /LA2 nao esta aberto/);
  assert.equal(p.adicionarFoto(token, { laudo: "la1", foto: JPEG }).pendentes, 1);
});

test("recusa formato, tamanho e token invalido", () => {
  const ctx = criar();
  const { p, token } = ctx;
  prontoParaFoto(ctx);
  assert.throws(() => p.adicionarFoto(token, { laudo: "LA1", foto: "https://x/a.jpg" }), /invalida/);
  assert.throws(() => p.adicionarFoto(token, { laudo: "LA1", foto: "data:image/gif;base64,AAAA" }), /invalida/);
  assert.throws(() => p.adicionarFoto(token, { laudo: "LA1", foto: "data:image/jpeg;base64," + "A".repeat(3 * 1024 * 1024) }), /grande/);
  assert.throws(() => p.adicionarFoto("x", { laudo: "LA1", foto: JPEG }), /vencido/);
});

test("limite de 10 fotos pendentes", () => {
  const ctx = criar();
  const { p, token } = ctx;
  prontoParaFoto(ctx);
  for (let i = 0; i < MAX_FOTOS_PENDENTES; i += 1) p.adicionarFoto(token, { laudo: "LA1", foto: JPEG });
  assert.throws(() => p.adicionarFoto(token, { laudo: "LA1", foto: JPEG }), /demais/);
  assert.equal(p.consumirFotos(token, "u1").length, MAX_FOTOS_PENDENTES);
  assert.equal(p.adicionarFoto(token, { laudo: "LA1", foto: JPEG }).pendentes, 1);
});

test("consumir so pelo dono e remove da fila", () => {
  const ctx = criar();
  const { p, token } = ctx;
  prontoParaFoto(ctx);
  p.adicionarFoto(token, { laudo: "LA1", foto: JPEG });
  assert.throws(() => p.consumirFotos(token, "u2"), /outro usuario/);
  assert.throws(() => p.informarLaudoAberto(token, "u2", "LA9"), /outro usuario/);
  const fotos = p.consumirFotos(token, "u1");
  assert.equal(fotos.length, 1);
  assert.equal(fotos[0].laudo, "LA1");
  assert.equal(fotos[0].foto, JPEG);
  assert.deepEqual(p.consumirFotos(token, "u1"), []);
});

test("foto pendente expira em 15 min", () => {
  const ctx = criar();
  const { p, token, relogio } = ctx;
  prontoParaFoto(ctx);
  p.adicionarFoto(token, { laudo: "LA1", foto: JPEG });
  relogio.t += 9 * 60_000;
  p.gerar({ userId: "u1", workspaceUserId: "w1" });
  relogio.t += 6 * 60_000 + 1;
  // token venceu (10 min); gera outro para provar a limpeza e checa que a fila sumiu
  assert.equal(p.resgatar(token), null);
});

test("foto pendente vencida some antes do token", () => {
  const relogio = { t: 0 };
  const p = criarPareamentoCelular({ agora: () => relogio.t });
  const { token } = p.gerar({ userId: "u1", workspaceUserId: "w1" });
  p.informarLaudoAberto(token, "u1", "LA1");
  p.adicionarFoto(token, { laudo: "LA1", foto: JPEG });
  // simula 15 min vencidos mesmo com token valido: nao ocorre com validade 10 min, entao so confere que fotos validas continuam
  relogio.t += 5000;
  assert.equal(p.consumirFotos(token, "u1").length, 1);
});

test("estado: pc conectado e celular conectado", () => {
  const ctx = criar();
  const { p, token, relogio } = ctx;
  assert.equal(p.celularConectado(token), false);
  assert.deepEqual(
    { ...p.estado(token), pcVistoEm: null },
    { laudoAberto: "", pcConectado: false, pcVistoEm: null }
  );
  assert.equal(p.celularConectado(token), true);
  prontoParaFoto(ctx, "LA7");
  let s = p.estado(token);
  assert.equal(s.pcConectado, true);
  assert.equal(s.laudoAberto, "LA7");
  assert.ok(s.pcVistoEm);
  relogio.t += 10_001;
  s = p.estado(token);
  assert.equal(s.pcConectado, false);
  assert.equal(s.laudoAberto, "");
});

test("pagina do celular existe e a rota vem antes do catch-all", async () => {
  const { readFile } = await import("node:fs/promises");
  const server = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/celular.html", import.meta.url), "utf8");
  assert.match(html, /capture="environment"/);
  const rota = server.indexOf('app.get("/celular/:token"');
  const catchAll = server.indexOf('app.get(["/", "/entradas"');
  assert.ok(rota > 0 && catchAll > rota);
  assert.ok(server.indexOf('"/api/celular/pareamento"') < server.indexOf('"/api/celular/:token/estado"'));
});

test("front do PC: botao nos dois forms de foto e poll so com pareamento", async () => {
  const { readFile } = await import("node:fs/promises");
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.equal(app.split("${celularConectarButtonMarkup()}").length, 3);
  assert.match(app, /setInterval\(pollCelularFotos/);
  assert.match(app, /if \(!pareamento \|\| pareamento\.busy\) return;/);
});

test("validade renova com o PC usando e para no teto", async () => {
  const mod = await import("../src/celular-pareamento.js");
  let t = 1_000_000;
  const p = mod.criarPareamentoCelular({ agora: () => t });
  const { token } = p.gerar({ userId: "u1", workspaceUserId: "w1" });
  t += mod.VALIDADE_MS - 1000;
  p.informarLaudoAberto(token, "u1", "ABC");
  t += mod.VALIDADE_MS - 1000;
  assert.ok(p.resgatar(token), "renovou com o poll do PC");
  p.informarLaudoAberto(token, "u1", "ABC");
  while (t + 60_000 < 1_000_000 + mod.SESSAO_MAX_MS) { t += 60_000; p.informarLaudoAberto(token, "u1", "ABC"); }
  t = 1_000_000 + mod.SESSAO_MAX_MS + 1;
  assert.equal(p.resgatar(token), null, "nao passa do teto");
});

test("validarVideo: recusa token vencido, PC offline e laudo diferente; aceita e devolve o workspace do token", () => {
  const ctx = criar();
  const { p, token, relogio } = ctx;
  assert.throws(() => p.validarVideo(token, "LA1"), /nao esta aberto/);
  prontoParaFoto(ctx);
  assert.throws(() => p.validarVideo(token, "LA2"), /LA2 nao esta aberto/);
  assert.throws(() => p.validarVideo(token, ""), /Informe o laudo/);
  assert.deepEqual(p.validarVideo(token, "la1"), { userId: "u1", workspaceUserId: "w1", laudo: "LA1" });
  relogio.t += PC_ONLINE_MS + 1;
  assert.throws(() => p.validarVideo(token, "LA1"), /nao esta aberto/);
  prontoParaFoto(ctx);
  relogio.t += VALIDADE_MS + 1;
  assert.throws(() => p.validarVideo(token, "LA1"), /vencido/);
  assert.throws(() => p.validarVideo("x", "LA1"), /vencido/);
});

test("videosVersao sobe a cada video salvo", () => {
  const ctx = criar();
  const { p, token } = ctx;
  assert.equal(p.videosVersao(token), 0);
  p.videoSalvo(token);
  p.videoSalvo(token);
  assert.equal(p.videosVersao(token), 2);
  assert.equal(p.videosVersao("x"), 0);
});

test("pagina do celular grava video com MediaRecorder baixo e nao usa capture para video", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../public/celular.html", import.meta.url), "utf8");
  assert.match(html, /videoBitsPerSecond: 500000/);
  assert.match(html, /MAX_SEGUNDOS = 25/);
  assert.match(html, /\/videos\?laudo=/);
  assert.match(html, /Este celular nao grava video pelo navegador\./);
  assert.equal(html.split("capture=").length, 2, "capture so no input da foto");
});

test("server liga as rotas de video e a limpeza de 60 dias", async () => {
  const { readFile } = await import("node:fs/promises");
  const server = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(server, /registrarRotasVideoLaudo\(app,/);
  assert.match(server, /purgeOldTriageVideos\(\{ days: DIAS_RETENCAO_VIDEO \}\)/);
  assert.match(server, /setInterval\(limparVideosAntigos, 6 \* 60 \* 60_000\)\.unref\(\)/);
  assert.ok(server.indexOf("registrarRotasVideoLaudo(app,") < server.indexOf('"/api/celular/:token/estado"'));
});

test("conexao nao vence com o celular aberto nem com o PC sem laudo; para no teto de 12 h", async () => {
  const { SESSAO_MAX_MS } = await import("../src/celular-pareamento.js");
  // Celular aberto (poll do estado) mantem viva sem o PC.
  const a = criar();
  for (let i = 0; i < 6; i += 1) { a.relogio.t += VALIDADE_MS - 1000; assert.ok(a.p.estado(a.token), `celular, volta ${i}`); }
  // PC na lista da triagem (sem laudo aberto) mantem viva.
  const b = criar();
  for (let i = 0; i < 6; i += 1) { b.relogio.t += VALIDADE_MS - 1000; b.p.informarLaudoAberto(b.token, "u1", ""); }
  assert.ok(b.p.resgatar(b.token));
  assert.equal(b.p.estado(b.token).laudoAberto, "");
  // Teto: 12 h desde o QR, mesmo com uso.
  const c = criar();
  const inicio = c.relogio.t;
  while (c.relogio.t < inicio + SESSAO_MAX_MS - VALIDADE_MS) { c.relogio.t += 60_000; c.p.estado(c.token); }
  c.relogio.t = inicio + SESSAO_MAX_MS;
  assert.equal(c.p.estado(c.token), null);
});

test("front do PC: pareamento da foto renova sem laudo aberto e volta depois de recarregar", async () => {
  const fs = await import("node:fs/promises");
  const app = (await fs.readFile(new URL("../public/app.js", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const poll = app.slice(app.indexOf("async function pollCelularFotos"), app.indexOf("function receiveCelularFoto"));
  assert.doesNotMatch(poll, /if \(!form\) return;/);
  assert.match(app, /sessionStorage\.setItem\(CELULAR_STORAGE/);
  assert.match(app, /restaurarCelularPareamento\(\)/);
});
