import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Celular como leitor do PC: o PC logado gera um token (QR); o celular manda codigos so com o token,
// o PC busca a fila, injeta no campo de bipagem e devolve o resultado para o celular exibir.
// Tudo em memoria.
export const VALIDADE_MS = 10 * 60_000;
export const PC_ONLINE_MS = 10_000;
export const SESSAO_MAX_MS = 12 * 60 * 60_000;
export const MAX_PENDENTES = 50;
export const MAX_HISTORICO = 20;
export const MAX_CODIGO_CHARS = 500;
export const MAX_TELA_CHARS = 120;
export const MAX_TEXTO_CHARS = 300;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TONS = new Set(["ok", "aviso", "erro", "info"]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function falha(mensagem, status) {
  const error = new Error(mensagem);
  error.status = status;
  return error;
}

export function criarLeitorCelular({ agora = Date.now } = {}) {
  const tokens = new Map();

  function limpar() {
    const t = agora();
    for (const [token, dados] of tokens) if (dados.expiraEm <= t) tokens.delete(token);
  }

  function achar(token) {
    const chave = String(token || "");
    const dados = tokens.get(chave);
    if (!dados) return null;
    if (dados.expiraEm <= agora()) {
      tokens.delete(chave);
      return null;
    }
    return dados;
  }

  function exigir(token) {
    const dados = achar(token);
    if (!dados) throw falha("QR vencido. Gere outro no PC.", 404);
    return dados;
  }

  const pcOnline = (dados) => dados.pcVistoEm != null && agora() - dados.pcVistoEm <= PC_ONLINE_MS;

  return {
    gerar({ userId, workspaceUserId }) {
      limpar();
      const token = randomBytes(18).toString("base64url");
      const criadoEm = agora();
      const expiraEm = criadoEm + VALIDADE_MS;
      tokens.set(token, {
        userId, workspaceUserId, criadoEm, expiraEm,
        pendentes: [], historico: [], tela: "", pcVistoEm: null, celularVistoEm: null
      });
      return { token, expiraEm };
    },

    receberCodigo(token, { id, code } = {}) {
      limpar();
      const dados = exigir(token);
      const texto = String(code ?? "").trim();
      if (!texto || texto.length > MAX_CODIGO_CHARS) throw falha("Codigo invalido.", 400);
      const idTexto = typeof id === "string" ? id : "";
      if (!ID_RE.test(idTexto)) throw falha("Identificador invalido.", 400);
      dados.celularVistoEm = agora();
      // Reenvio por rede ruim: mesmo id nao entra na fila de novo.
      if (dados.historico.some((h) => h.id === idTexto)) return { id: idTexto, pendentes: dados.pendentes.length };
      if (!pcOnline(dados)) throw falha("PC sem sinal. Abra o sistema no PC.", 409);
      if (dados.pendentes.length >= MAX_PENDENTES) throw falha("Leituras demais esperando o PC.", 429);
      dados.pendentes.push({ id: idTexto, code: texto });
      dados.historico.push({ id: idTexto, code: texto, tom: "pendente", texto: "" });
      if (dados.historico.length > MAX_HISTORICO) dados.historico.splice(0, dados.historico.length - MAX_HISTORICO);
      return { id: idTexto, pendentes: dados.pendentes.length };
    },

    // Poll do PC: registra tela/presenca, renova a validade, aplica resultados e consome a fila.
    pc(token, userId, { tela, resultados } = {}) {
      limpar();
      const dados = exigir(token);
      if (String(dados.userId) !== String(userId)) throw falha("Pareamento de outro usuario.", 403);
      dados.tela = String(tela ?? "").slice(0, MAX_TELA_CHARS);
      dados.pcVistoEm = agora();
      dados.expiraEm = Math.min(dados.criadoEm + SESSAO_MAX_MS, agora() + VALIDADE_MS);
      if (Array.isArray(resultados)) {
        for (const r of resultados) {
          if (!r || typeof r !== "object" || !TONS.has(r.tom)) continue;
          const h = dados.historico.find((x) => x.id === r.id);
          if (!h) continue;
          h.tom = r.tom;
          h.texto = String(r.texto ?? "").slice(0, MAX_TEXTO_CHARS);
        }
      }
      const codigos = dados.pendentes;
      dados.pendentes = [];
      return { codigos, expiraEm: dados.expiraEm, celularConectado: Boolean(dados.celularVistoEm) };
    },

    // Estado visto pelo celular (registra que o celular esta ali).
    estado(token) {
      const dados = achar(token);
      if (!dados) return null;
      dados.celularVistoEm = agora();
      const online = pcOnline(dados);
      return {
        pcConectado: online,
        tela: online ? dados.tela : "",
        expiraEm: dados.expiraEm,
        leituras: dados.historico.map((h) => ({ ...h }))
      };
    }
  };
}

export const leitorCelular = criarLeitorCelular();

export function registrarRotasCelularLeitor(app, deps) {
  const {
    leitor, requireAuth, workspaceUserId, publicBaseUrl,
    sendError = (res, error) => res.status(error.status || 400).json({ error: error.message })
  } = deps;

  // Token invalido vira 404 com vencido:true (e o que faz a pagina do celular parar).
  const responder = (res, error) => {
    if (error?.status === 404) return res.status(404).json({ error: "QR vencido. Gere outro no PC.", vencido: true });
    return sendError(res, error);
  };

  app.post("/api/celular/leitor/pareamento", requireAuth, (req, res) => {
    try {
      const { token, expiraEm } = leitor.gerar({ userId: req.session.user?.id, workspaceUserId: workspaceUserId(req) });
      res.json({ token, url: `${publicBaseUrl(req)}/celular/leitor/${token}`, expiraEm });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post("/api/celular/leitor/pareamento/:token/pc", requireAuth, (req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      res.json(leitor.pc(req.params.token, req.session.user?.id, { tela: req.body?.tela, resultados: req.body?.resultados }));
    } catch (error) {
      responder(res, error);
    }
  });

  app.get("/api/celular/leitor/:token/estado", (req, res) => {
    res.set("Cache-Control", "no-store");
    const estado = leitor.estado(req.params.token);
    if (!estado) return res.status(404).json({ error: "QR vencido. Gere outro no PC.", vencido: true });
    res.json({ ok: true, ...estado });
  });

  app.post("/api/celular/leitor/:token/codigo", (req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      const { id, pendentes } = leitor.receberCodigo(req.params.token, { id: req.body?.id, code: req.body?.code });
      res.json({ ok: true, id, pendentes });
    } catch (error) {
      responder(res, error);
    }
  });

  app.get("/celular/leitor/:token", (req, res) => {
    res.set("Cache-Control", "no-store, max-age=0");
    res.sendFile(path.join(__dirname, "..", "public", "celular-leitor.html"));
  });
}
