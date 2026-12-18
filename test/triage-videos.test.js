import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import express from "express";
import { criarPareamentoCelular } from "../src/celular-pareamento.js";
import { registrarRotasVideoLaudo } from "../src/triage-videos-rotas.js";
import { MAX_VIDEO_BYTES, TRIAGE_VIDEOS_PURGE_SQL, TRIAGE_VIDEOS_SCHEMA_SQL, mimeBaseVideo } from "../src/triage-videos.js";
import { withBagStore } from "./helpers/bag-store.js";

const DIA = 86_400_000;
let serial = 0;
async function novoLaudo(store, userId = "owner-1", sku = "SKU-VID", criador = userId) {
  return store.createTriageItem({
    userId, createdByUserId: criador, operatorUserId: null,
    payload: { serial: `SN-VID-${++serial}`, ean: `78912345${String(serial).padStart(5, "0")}`, alturaCaixa: 10, larguraCaixa: 20, comprimentoCaixa: 30, pesoCaixa: 1.5, sku, descricao: "Produto" }
  });
}
const bytes = (n, fill = 7) => Buffer.alloc(n, fill);

test("mimeBaseVideo aceita webm/mp4 com codec e recusa o resto", () => {
  assert.equal(mimeBaseVideo("video/webm;codecs=vp9"), "video/webm");
  assert.equal(mimeBaseVideo("Video/MP4; codecs=avc1"), "video/mp4");
  assert.equal(mimeBaseVideo("video/quicktime"), "");
  assert.equal(mimeBaseVideo("image/png"), "");
  assert.equal(mimeBaseVideo(undefined), "");
});

test("store JSON: add/list/get/delete, lista sem bytes, bytes em arquivo e nao no db.json", async () => {
  await withBagStore(async (store) => {
    const laudo = await novoLaudo(store);
    const meta = await store.addTriageVideo("owner-1", { triageCode: laudo.code.toLowerCase(), mime: "video/webm", buffer: bytes(1000), createdBy: "operator-1" });
    assert.equal(meta.size, 1000);
    assert.equal(meta.mime, "video/webm");
    assert.equal(meta.triageCode, laudo.code);
    const lista = await store.listTriageVideos("owner-1", laudo.code);
    assert.equal(lista.length, 1);
    assert.deepEqual(Object.keys(lista[0]).sort(), ["createdAt", "id", "mime", "size", "triageCode"]);
    const full = await store.getTriageVideo("owner-1", meta.id);
    assert.equal(full.buffer.length, 1000);
    assert.equal(full.buffer[0], 7);
    const arquivos = await fs.readdir("data/triage-videos");
    assert.deepEqual(arquivos, [`${meta.id}.webm`]);
    const dbRaw = await fs.readFile("data/db.json", "utf8");
    assert.ok(!dbRaw.includes(bytes(50).toString("base64").slice(0, 20)), "sem blob no db.json");
    assert.ok(dbRaw.length < 200_000);
    await store.deleteTriageVideo("owner-1", meta.id);
    assert.deepEqual(await store.listTriageVideos("owner-1", laudo.code), []);
    assert.deepEqual(await fs.readdir("data/triage-videos"), []);
    await assert.rejects(store.getTriageVideo("owner-1", meta.id), /nao encontrado/);
    await assert.rejects(store.deleteTriageVideo("owner-1", meta.id), /nao encontrado/);
  });
});

test("store JSON: laudo inexistente -> 409; limite de 3 por laudo -> 429", async () => {
  await withBagStore(async (store) => {
    await assert.rejects(store.addTriageVideo("owner-1", { triageCode: "NAOEXISTE", mime: "video/mp4", buffer: bytes(10) }), (e) => e.status === 409 && /O laudo NAOEXISTE nao foi encontrado/.test(e.message));
    const laudo = await novoLaudo(store);
    const outro = await novoLaudo(store, "owner-1", "SKU-VID-2", "operator-1");
    for (let i = 0; i < 3; i += 1) await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/mp4", buffer: bytes(10) });
    await assert.rejects(store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/mp4", buffer: bytes(10) }), (e) => e.status === 429);
    await store.addTriageVideo("owner-1", { triageCode: outro.code, mime: "video/mp4", buffer: bytes(10) });
    assert.equal((await store.listTriageVideos("owner-1", laudo.code)).length, 3);
  });
});

test("store JSON: outro workspace nao ve, baixa, apaga nem grava no laudo alheio", async () => {
  await withBagStore(async (store) => {
    const laudo = await novoLaudo(store);
    const meta = await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/webm", buffer: bytes(10) });
    assert.deepEqual(await store.listTriageVideos("owner-2", laudo.code), []);
    await assert.rejects(store.getTriageVideo("owner-2", meta.id), /nao encontrado/);
    await assert.rejects(store.deleteTriageVideo("owner-2", meta.id), /nao encontrado/);
    await assert.rejects(store.addTriageVideo("owner-2", { triageCode: laudo.code, mime: "video/webm", buffer: bytes(10) }), (e) => e.status === 409);
    assert.equal((await store.listTriageVideos("owner-1", laudo.code)).length, 1);
  });
});

test("purge apaga so videos com mais de 60 dias (registro e arquivo)", async () => {
  await withBagStore(async (store) => {
    const laudo = await novoLaudo(store);
    const velho = await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/webm", buffer: bytes(10) });
    const limite = await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/mp4", buffer: bytes(10) });
    const novo = await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/webm", buffer: bytes(10) });
    const db = await store.readDb();
    const agora = Date.now();
    db.triageVideos.find((v) => v.id === velho.id).createdAt = new Date(agora - 61 * DIA).toISOString();
    db.triageVideos.find((v) => v.id === limite.id).createdAt = new Date(agora - 59 * DIA).toISOString();
    await store.writeDb(db);
    assert.equal(await store.purgeOldTriageVideos({ days: 60, now: agora }), 1);
    const ids = (await store.listTriageVideos("owner-1", laudo.code)).map((v) => v.id).sort();
    assert.deepEqual(ids, [limite.id, novo.id].sort());
    const arquivos = (await fs.readdir("data/triage-videos")).sort();
    assert.deepEqual(arquivos, [`${limite.id}.mp4`, `${novo.id}.webm`].sort());
    assert.equal(await store.purgeOldTriageVideos({ days: 60, now: agora }), 0);
    assert.equal(await store.purgeOldTriageVideos({ now: agora + 100 * DIA }), 2);
    assert.deepEqual(await store.listTriageVideos("owner-1", laudo.code), []);
  });
});

test("excluir o laudo apaga os videos dele (JSON, como o cascade do Postgres)", async () => {
  await withBagStore(async (store) => {
    const laudo = await novoLaudo(store);
    await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/webm", buffer: bytes(10) });
    await store.deleteTriageItem({ userId: "owner-1", code: laudo.code });
    assert.deepEqual(await store.listTriageVideos("owner-1", laudo.code), []);
    assert.deepEqual(await fs.readdir("data/triage-videos"), []);
  });
});

test("video nunca vaza em laudo publico, lista de triagem nem leilao", async () => {
  await withBagStore(async (store) => {
    const laudo = await novoLaudo(store);
    const meta = await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/webm", buffer: bytes(300) });
    const promovido = await store.ensureTriageItemAuction("owner-1", laudo.code);
    const publico = await store.getTriageItemByPublicToken(promovido.publicToken);
    const lista = await store.listTriageItems("owner-1");
    const detalhe = await store.getTriageItem("owner-1", laudo.code);
    for (const resultado of [publico, lista, detalhe]) {
      const json = JSON.stringify(resultado);
      assert.ok(!/video/i.test(json.replace(/SKU-VID/g, "")), "sem campo de video");
      assert.ok(!json.includes(meta.id));
    }
  });
});

test("SQL do Postgres: tabela bytea com FK cascade, indices e purge por dias", () => {
  assert.match(TRIAGE_VIDEOS_SCHEMA_SQL, /create table if not exists triage_videos/);
  assert.match(TRIAGE_VIDEOS_SCHEMA_SQL, /data bytea not null/);
  assert.match(TRIAGE_VIDEOS_SCHEMA_SQL, /triage_item_id text not null references triage_items\(id\) on delete cascade/);
  assert.match(TRIAGE_VIDEOS_SCHEMA_SQL, /on triage_videos\(user_id, triage_item_id\)/);
  assert.match(TRIAGE_VIDEOS_SCHEMA_SQL, /on triage_videos\(created_at\)/);
  assert.match(TRIAGE_VIDEOS_PURGE_SQL, /delete from triage_videos where created_at < now\(\) - make_interval\(days => \$1::int\)/);
});

test("store.js roda o SQL da tabela nos dois caminhos de boot e nao le videos em consultas gerais", async () => {
  const src = await fs.readFile(new URL("../src/store.js", import.meta.url), "utf8");
  assert.equal(src.split("query(TRIAGE_VIDEOS_SCHEMA_SQL)").length, 3);
  assert.ok(!/select[^;`"]*triage_videos[^;`"]*\bdata\b[^;`"]*join/i.test(src));
  // so getTriageVideo seleciona a coluna data
  assert.equal(src.split("created_at, data from triage_videos").length, 2);
});

// ---- Rotas (celular por token; PC por sessao) ----
async function comRotas(body, { autenticado = true, workspace = "owner-1", acesso = true } = {}) {
  await withBagStore(async (store) => {
    let t = 1_000_000;
    const pareamento = criarPareamentoCelular({ agora: () => t });
    const app = express();
    const requireAuth = (req, res, next) => {
      if (!autenticado) return res.status(401).json({ error: "Login necessario." });
      req.session = { user: { id: "operator-1", workspaceUserId: workspace } };
      next();
    };
    const requireTriageAccess = (req, res, next) => (acesso ? next() : res.status(403).json({ error: "Modulo de triagem nao liberado." }));
    registrarRotasVideoLaudo(app, { pareamento, store, requireAuth, requireTriageAccess, workspaceUserId: (req) => req.session.user.workspaceUserId });
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    try {
      await body({ store, pareamento, url, avancar: (ms) => { t += ms; } });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
}
function parear(pareamento, laudo, { userId = "operator-1", workspaceUserId = "owner-1" } = {}) {
  const { token } = pareamento.gerar({ userId, workspaceUserId });
  pareamento.informarLaudoAberto(token, userId, laudo);
  return token;
}
const enviar = (url, token, laudo, corpo, tipo = "video/webm;codecs=vp9") =>
  fetch(`${url}/api/celular/${token}/videos?laudo=${encodeURIComponent(laudo)}`, { method: "POST", headers: { "Content-Type": tipo }, body: corpo });

test("rota de upload: grava no workspace do token, sobe a versao e o PC lista/baixa/remove", async () => {
  await comRotas(async ({ store, pareamento, url }) => {
    const laudo = await novoLaudo(store);
    const token = parear(pareamento, laudo.code);
    const r = await enviar(url, token, laudo.code, bytes(2048));
    assert.equal(r.status, 200);
    const { video } = await r.json();
    assert.equal(video.mime, "video/webm");
    assert.equal(pareamento.videosVersao(token), 1);

    const lista = await (await fetch(`${url}/api/triagem/videos?laudo=${laudo.code}`)).json();
    assert.equal(lista.videos.length, 1);
    assert.ok(!("buffer" in lista.videos[0]) && !("data" in lista.videos[0]));
    const baixado = await fetch(`${url}/api/triagem/videos/${video.id}`);
    assert.equal(baixado.headers.get("content-type"), "video/webm");
    assert.equal(baixado.headers.get("cache-control"), "private, no-store");
    assert.equal((await baixado.arrayBuffer()).byteLength, 2048);
    assert.equal((await fetch(`${url}/api/triagem/videos/${video.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${url}/api/triagem/videos/${video.id}`)).status, 404);
  });
});

test("rota de upload: tipo invalido 400, acima de 8 MB 413, vazio 400", async () => {
  await comRotas(async ({ store, pareamento, url }) => {
    const laudo = await novoLaudo(store);
    const token = parear(pareamento, laudo.code);
    assert.equal((await enviar(url, token, laudo.code, bytes(100), "video/quicktime")).status, 400);
    assert.equal((await enviar(url, token, laudo.code, bytes(100), "application/json")).status, 400);
    const grande = await enviar(url, token, laudo.code, bytes(MAX_VIDEO_BYTES + 1));
    assert.equal(grande.status, 413);
    assert.match((await grande.json()).error, /Video grande demais\. Grave mais curto\./);
    assert.equal((await enviar(url, token, laudo.code, Buffer.alloc(0))).status, 400);
    assert.equal((await enviar(url, token, laudo.code, bytes(MAX_VIDEO_BYTES))).status, 200);
    assert.equal(pareamento.videosVersao(token), 1);
  });
});

test("rota de upload: laudo diferente do aberto, PC offline, token falso e laudo inexistente", async () => {
  await comRotas(async ({ store, pareamento, url, avancar }) => {
    const laudo = await novoLaudo(store);
    const token = parear(pareamento, laudo.code);
    assert.equal((await enviar(url, token, "OUTRO", bytes(100))).status, 409);
    assert.equal((await enviar(url, "tokenfalso", laudo.code, bytes(100))).status, 404);
    const fantasma = parear(pareamento, "NAOEXISTE");
    const semLaudo = await enviar(url, fantasma, "NAOEXISTE", bytes(100));
    assert.equal(semLaudo.status, 409);
    assert.match((await semLaudo.json()).error, /nao foi encontrado/);
    avancar(60_000);
    assert.equal((await enviar(url, token, laudo.code, bytes(100))).status, 409);
    assert.deepEqual(await store.listTriageVideos("owner-1", laudo.code), []);
  });
});

test("rota de upload: tenant vem do token, nao do celular; 4o video recusa com 429", async () => {
  await comRotas(async ({ store, pareamento, url }) => {
    const laudo = await novoLaudo(store);
    const tokenOutro = parear(pareamento, laudo.code, { workspaceUserId: "owner-2" });
    assert.equal((await enviar(url, tokenOutro, laudo.code, bytes(100))).status, 409);
    const token = parear(pareamento, laudo.code);
    for (let i = 0; i < 3; i += 1) assert.equal((await enviar(url, token, laudo.code, bytes(100))).status, 200);
    assert.equal((await enviar(url, token, laudo.code, bytes(100))).status, 429);
  });
});

test("rotas do PC exigem login e acesso a triagem; workspace de outro nao baixa", async () => {
  await comRotas(async ({ url }) => {
    assert.equal((await fetch(`${url}/api/triagem/videos?laudo=X`)).status, 401);
    assert.equal((await fetch(`${url}/api/triagem/videos/abc`)).status, 401);
    assert.equal((await fetch(`${url}/api/triagem/videos/abc`, { method: "DELETE" })).status, 401);
  }, { autenticado: false });
  await comRotas(async ({ url }) => {
    assert.equal((await fetch(`${url}/api/triagem/videos?laudo=X`)).status, 403);
  }, { acesso: false });
  await comRotas(async ({ store, pareamento, url }) => {
    const laudo = await novoLaudo(store);
    const token = parear(pareamento, laudo.code, { workspaceUserId: "owner-1" });
    const { video } = await (await enviar(url, token, laudo.code, bytes(100))).json();
    assert.ok(video.id);
  });
  await comRotas(async ({ store, url }) => {
    const laudo = await novoLaudo(store);
    const meta = await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/webm", buffer: bytes(10) });
    assert.equal((await fetch(`${url}/api/triagem/videos/${meta.id}`)).status, 404);
    assert.equal((await fetch(`${url}/api/triagem/videos/${meta.id}`, { method: "DELETE" })).status, 404);
    assert.deepEqual((await (await fetch(`${url}/api/triagem/videos?laudo=${laudo.code}`)).json()).videos, []);
  }, { workspace: "owner-2" });
});

test("laudo renomeado continua com os videos (lista pelo id do laudo, devolve o codigo novo)", async () => {
  await withBagStore(async (store) => {
    const laudo = await novoLaudo(store);
    await store.addTriageVideo("owner-1", { triageCode: laudo.code, mime: "video/mp4", buffer: bytes(10) });
    const db = await store.readDb();
    db.triageItems.find((item) => item.id === laudo.id).code = "LAUDO-RENOMEADO";
    await store.writeDb(db);
    const lista = await store.listTriageVideos("owner-1", "laudo-renomeado");
    assert.equal(lista.length, 1);
    assert.equal(lista[0].triageCode, "LAUDO-RENOMEADO");
    assert.deepEqual(await store.listTriageVideos("owner-1", laudo.code), []);
  });
});

const enviarCom = (url, token, laudo, corpo, extra) =>
  fetch(`${url}/api/celular/${token}/videos?laudo=${encodeURIComponent(laudo)}&${extra}`, { method: "POST", headers: { "Content-Type": "video/mp4" }, body: corpo });

test("reenvio com o mesmo id (sinal caiu) nao duplica o video", async () => {
  await comRotas(async ({ store, pareamento, url }) => {
    const laudo = await novoLaudo(store);
    const token = parear(pareamento, laudo.code);
    const a = await (await enviarCom(url, token, laudo.code, bytes(100), "id=envio-abc-123")).json();
    const b = await (await enviarCom(url, token, laudo.code, bytes(100), "id=envio-abc-123")).json();
    assert.equal(a.video.id, "envio-abc-123");
    assert.equal(b.repetido, true);
    assert.equal((await store.listTriageVideos("owner-1", laudo.code)).length, 1);
    assert.equal((await enviarCom(url, token, laudo.code, bytes(100), "id=x%20y")).status, 400);
  });
});

test("regravar troca o video deste celular, mesmo no limite de 3; recusa video alheio ou de outro laudo", async () => {
  await comRotas(async ({ store, pareamento, url }) => {
    const laudo = await novoLaudo(store);
    const outro = await novoLaudo(store, "owner-1", "SKU-VID-OUTRO", "operator-1");
    assert.notEqual(outro.code, laudo.code);
    const token = parear(pareamento, laudo.code);
    for (let i = 1; i <= 3; i += 1) assert.equal((await enviarCom(url, token, laudo.code, bytes(100), `id=video-${i}-aaaa`)).status, 200);
    // video gravado por outro celular (outro token) nao pode ser trocado por este
    const alheio = await store.addTriageVideo("owner-1", { triageCode: outro.code, mime: "video/mp4", buffer: bytes(10) });
    const r403 = await enviarCom(url, token, laudo.code, bytes(100), `id=novo-1-aaaa&substituir=${alheio.id}`);
    assert.equal(r403.status, 403);
    // troca no limite: o novo entra e o antigo sai
    const troca = await enviarCom(url, token, laudo.code, bytes(300), "id=novo-2-aaaa&substituir=video-2-aaaa");
    assert.equal(troca.status, 200);
    const ids = (await store.listTriageVideos("owner-1", laudo.code)).map((v) => v.id).sort();
    assert.deepEqual(ids, ["novo-2-aaaa", "video-1-aaaa", "video-3-aaaa"]);
    // video deste celular, mas o PC agora esta em outro laudo
    pareamento.informarLaudoAberto(token, "operator-1", outro.code);
    const r409 = await enviarCom(url, token, outro.code, bytes(100), "id=novo-3-aaaa&substituir=video-1-aaaa");
    assert.equal(r409.status, 409);
    assert.equal((await store.listTriageVideos("owner-1", laudo.code)).length, 3);
  });
});

test("foto reenviada com o mesmo id entra uma vez so", () => {
  const p = criarPareamentoCelular({ agora: () => 1_000_000 });
  const { token } = p.gerar({ userId: "u1", workspaceUserId: "w1" });
  p.informarLaudoAberto(token, "u1", "LA1");
  const foto = "data:image/jpeg;base64,/9j/4AAQ";
  p.adicionarFoto(token, { laudo: "LA1", foto, id: "foto-1" });
  assert.equal(p.adicionarFoto(token, { laudo: "LA1", foto, id: "foto-1" }).repetida, true);
  assert.equal(p.consumirFotos(token, "u1").length, 1);
  p.adicionarFoto(token, { laudo: "LA1", foto, id: "foto-1" });
  assert.equal(p.consumirFotos(token, "u1").length, 0, "mesmo depois de o PC ja ter recebido");
});
