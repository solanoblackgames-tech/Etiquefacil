import express from "express";
import { MAX_VIDEO_BYTES, VIDEO_MIMES, mimeBaseVideo } from "./triage-videos.js";

// Rotas do video do laudo. Celular: so token (sem login). PC: sessao + acesso a triagem.
// As rotas do celular precisam ser registradas antes de /api/celular/:token/... genericas.
// Id gerado pelo celular para o envio (uuid ou similar).
const ID_ENVIO_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function registrarRotasVideoLaudo(app, deps) {
  const {
    pareamento, store, requireAuth, requireTriageAccess, workspaceUserId,
    sendError = (res, error) => res.status(error.status || 400).json({ error: error.message })
  } = deps;

  const corpoVideo = express.raw({ type: () => true, limit: MAX_VIDEO_BYTES });
  // Tipo e tamanho sao checados aqui para devolver mensagem clara (o parser sozinho daria erro generico).
  function lerVideo(req, res, next) {
    const mime = mimeBaseVideo(req.headers["content-type"]);
    if (!mime) return res.status(400).json({ error: `Tipo de video invalido. Use ${VIDEO_MIMES.join(" ou ")}.` });
    req.videoMime = mime;
    corpoVideo(req, res, (error) => {
      if (error?.type === "entity.too.large" || error?.status === 413) return res.status(413).json({ error: "Video grande demais. Grave mais curto." });
      if (error) return sendError(res, error);
      next();
    });
  }

  app.post("/api/celular/:token/videos", lerVideo, async (req, res) => {
    try {
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!buffer.length) return res.status(400).json({ error: "Video vazio." });
      if (buffer.length > MAX_VIDEO_BYTES) return res.status(413).json({ error: "Video grande demais. Grave mais curto." });
      const { userId, workspaceUserId: workspace, laudo } = pareamento.validarVideo(req.params.token, req.query.laudo);
      const id = String(req.query.id || "");
      const substituirId = String(req.query.substituir || "");
      if (id && !ID_ENVIO_RE.test(id)) return res.status(400).json({ error: "Identificador do video invalido." });
      const doLaudo = id || substituirId ? await store.listTriageVideos(workspace, laudo) : [];
      // Reenvio (o sinal caiu antes da resposta): o video ja foi gravado, devolve o mesmo.
      const repetido = id ? doLaudo.find((video) => video.id === id) : null;
      if (repetido) {
        pareamento.videoSalvo(req.params.token, repetido.id);
        res.set("Cache-Control", "no-store");
        return res.json({ ok: true, video: repetido, repetido: true });
      }
      if (substituirId) {
        if (!pareamento.videoDoCelular(req.params.token, substituirId)) return res.status(403).json({ error: "So da para regravar video enviado por este celular. Remova pelo PC." });
        if (!doLaudo.some((video) => video.id === substituirId)) return res.status(409).json({ error: "Esse video nao e do laudo aberto no PC (ou ja foi removido)." });
      }
      const video = await store.addTriageVideo(workspace, { triageCode: laudo, mime: req.videoMime, buffer, createdBy: userId, id, substituirId });
      pareamento.videoSalvo(req.params.token, video.id);
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, video });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get("/api/triagem/videos", requireAuth, requireTriageAccess, async (req, res) => {
    try {
      res.set("Cache-Control", "private, no-store");
      res.json({ videos: await store.listTriageVideos(workspaceUserId(req), req.query.laudo) });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get("/api/triagem/videos/:id", requireAuth, requireTriageAccess, async (req, res) => {
    try {
      const video = await store.getTriageVideo(workspaceUserId(req), req.params.id);
      res.set({ "Content-Type": video.mime, "Cache-Control": "private, no-store", "Content-Length": String(video.buffer.length) });
      res.end(video.buffer);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.delete("/api/triagem/videos/:id", requireAuth, requireTriageAccess, async (req, res) => {
    try {
      await store.deleteTriageVideo(workspaceUserId(req), req.params.id);
      res.json({ ok: true });
    } catch (error) {
      sendError(res, error);
    }
  });
}
