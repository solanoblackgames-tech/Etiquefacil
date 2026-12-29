import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Celular bipa itens do agrupamento: o PC gera um token temporario (QR), o celular usa so o token.
// Tudo em memoria. A validade renova a cada uso do celular e nunca passa do teto desde a criacao.
export const VALIDADE_MS = 10 * 60_000;
export const SESSAO_MAX_MS = 12 * 60 * 60_000;
export const DEBOUNCE_CAMERA_MS = 3000;
const MAX_ITENS_RESUMO = 20;
const MAX_FOTO_CHARS = 3 * 1024 * 1024;
const FOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function falha(mensagem, status) {
  const error = new Error(mensagem);
  error.status = status;
  return error;
}

export function criarPareamentoAgrupamento({ agora = Date.now } = {}) {
  const tokens = new Map();

  function limpar() {
    const t = agora();
    for (const [token, dados] of tokens) if (dados.expiraEm <= t) tokens.delete(token);
  }

  return {
    gerar({ userId, workspaceUserId, transferLotId }) {
      limpar();
      const token = randomBytes(18).toString("base64url");
      const criadoEm = agora();
      const expiraEm = criadoEm + VALIDADE_MS;
      tokens.set(token, { userId, workspaceUserId, transferLotId, criadoEm, expiraEm });
      return { token, expiraEm };
    },

    revogar(token) {
      tokens.delete(String(token || ""));
    },

    // Devolve null se vencido/inexistente; se valido, renova a validade (ate o teto).
    usar(token) {
      const chave = String(token || "");
      const dados = tokens.get(chave);
      if (!dados) return null;
      const t = agora();
      if (dados.expiraEm <= t) {
        tokens.delete(chave);
        return null;
      }
      dados.expiraEm = Math.min(dados.criadoEm + SESSAO_MAX_MS, t + VALIDADE_MS);
      return {
        userId: dados.userId,
        workspaceUserId: dados.workspaceUserId,
        transferLotId: dados.transferLotId,
        expiraEm: dados.expiraEm
      };
    }
  };
}

export const pareamentoAgrupamento = criarPareamentoAgrupamento();

// O token do QR publico diferencia maiusculas: so os demais codigos sobem para caixa alta.
export function codigoDoScan(raw, publicTokenFromScan = () => false) {
  const code = String(raw || "").trim();
  return publicTokenFromScan(code) ? code : code.toUpperCase();
}

function resumoDoLote(lot) {
  const items = Array.isArray(lot?.items) ? lot.items : [];
  return {
    id: lot?.id,
    name: lot?.name || "",
    status: lot?.status || "",
    bagDestination: lot?.bagDestination || "",
    totalQty: lot?.totalQty ?? 0,
    totalSkus: lot?.totalSkus ?? 0,
    items: items.slice(0, MAX_ITENS_RESUMO).map((item) => ({
      id: item.id,
      sku: item.sku || "",
      descricao: item.descricao || "",
      quantidade: item.quantidade ?? 1
    })),
    // Itens que travam o fechamento: o celular mostra "Tirar foto" em cada um.
    semFoto: items.filter((item) => item.hasPhoto === false).map((item) => ({
      id: item.id,
      sku: item.sku || "",
      descricao: item.descricao || ""
    }))
  };
}

export function registrarRotasCelularAgrupamento(app, deps) {
  const {
    pareamento, requireAuth, requireTransferAccess, workspaceUserId, publicBaseUrl,
    getTransferLotDetail, scan, decrement, setPhoto, loadUser, hasTransferAccess, recordActivity, publicTokenFromScan,
    sendError = (res, error) => res.status(error.status || 400).json({ error: error.message })
  } = deps;

  const tokenInvalido = (res) => res.status(404).json({ error: "QR vencido. Gere outro no PC.", vencido: true });

  // Cada chamada do celular reconfere que o usuario existe, tem acesso a transferencia e
  // ainda pertence ao workspace do token (mesma regra do workspaceUserId do servidor).
  async function exigirUsuario(token, sessao, res) {
    const user = await loadUser(sessao.userId);
    const mesmoWorkspace = user && (user.role === "admin" || (user.workspaceUserId || user.id) === sessao.workspaceUserId);
    if (!user || !mesmoWorkspace || !(await hasTransferAccess(user))) {
      pareamento.revogar(token);
      res.status(403).json({ error: "Usuario sem acesso a transferencia.", vencido: true });
      return null;
    }
    return user;
  }

  // Relê o agrupamento: apagado ou liberado encerra a bipagem pelo celular.
  async function exigirLoteAberto(sessao, res) {
    const lot = await getTransferLotDetail(sessao.workspaceUserId, sessao.transferLotId, { photos: false });
    if (!lot) {
      res.status(404).json({ error: "Estrutura de transferencia nao encontrada.", vencido: true });
      return null;
    }
    if (lot.status !== "open") {
      res.status(409).json({ error: "Agrupamento liberado. Bipagem pelo celular encerrada.", vencido: true });
      return null;
    }
    return lot;
  }

  app.post("/api/celular/pareamento/agrupamento/:transferLotId", requireAuth, requireTransferAccess, async (req, res) => {
    try {
      const wsId = workspaceUserId(req);
      const lot = await getTransferLotDetail(wsId, req.params.transferLotId);
      if (!lot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
      if (lot.status !== "open") {
        return res.status(409).json({ error: "Agrupamento nao esta aberto para bipagem." });
      }
      const { token, expiraEm } = pareamento.gerar({
        userId: req.session.user?.id,
        workspaceUserId: wsId,
        transferLotId: lot.id || req.params.transferLotId
      });
      res.json({ token, url: `${publicBaseUrl(req)}/celular/agrupamento/${token}`, expiraEm });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get("/api/celular/agrupamento/:token", async (req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      const sessao = pareamento.usar(req.params.token);
      if (!sessao) return tokenInvalido(res);
      if (!(await exigirUsuario(req.params.token, sessao, res))) return;
      const lot = await exigirLoteAberto(sessao, res);
      if (!lot) return;
      res.json({ ok: true, expiraEm: sessao.expiraEm, lot: resumoDoLote(lot) });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post("/api/celular/agrupamento/:token/bipar", async (req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      const sessao = pareamento.usar(req.params.token);
      if (!sessao) return tokenInvalido(res);
      const user = await exigirUsuario(req.params.token, sessao, res);
      if (!user) return;
      if (!(await exigirLoteAberto(sessao, res))) return;
      const code = codigoDoScan(req.body?.code || req.body?.codigoMl, publicTokenFromScan);
      await recordActivity(user, "scan_transfer", { transferLotId: sessao.transferLotId, code, origem: "celular" });
      const result = await scan({ userId: sessao.workspaceUserId, transferLotId: sessao.transferLotId, code });
      if (result?.lot?.bagDestination) {
        await recordActivity(user, "bag_add_triage", {
          transferLotId: sessao.transferLotId,
          code,
          triageTransferLotId: result.baggedTriageTransferLotId || "",
          origem: "celular"
        });
      }
      const sku = result?.product?.sku;
      const item = sku ? (result?.lot?.items || []).find((i) => i.sku === sku) : null;
      res.json({
        ok: true,
        status: result?.status,
        product: result?.product || null,
        itemId: item?.id || null,
        lot: resumoDoLote(result?.lot)
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post("/api/celular/agrupamento/:token/desfazer", async (req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      const sessao = pareamento.usar(req.params.token);
      if (!sessao) return tokenInvalido(res);
      const user = await exigirUsuario(req.params.token, sessao, res);
      if (!user) return;
      if (!(await exigirLoteAberto(sessao, res))) return;
      const itemId = String(req.body?.itemId || "");
      const result = await decrement({ userId: sessao.workspaceUserId, transferLotId: sessao.transferLotId, itemId });
      await recordActivity(user, "decrement_transfer_item", { transferLotId: sessao.transferLotId, itemId, origem: "celular" });
      res.json({ ok: true, lot: resumoDoLote(result?.lot) });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post("/api/celular/agrupamento/:token/foto", async (req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      const sessao = pareamento.usar(req.params.token);
      if (!sessao) return tokenInvalido(res);
      const user = await exigirUsuario(req.params.token, sessao, res);
      if (!user) return;
      if (!(await exigirLoteAberto(sessao, res))) return;
      const foto = req.body?.foto;
      if (typeof foto !== "string" || !FOTO_RE.test(foto)) throw falha("Foto invalida. Envie JPG, PNG ou WebP.", 400);
      if (foto.length > MAX_FOTO_CHARS) throw falha("Foto grande demais. Tire outra.", 413);
      const itemId = String(req.body?.itemId || "");
      const result = await setPhoto({ userId: sessao.workspaceUserId, transferLotId: sessao.transferLotId, itemId, photo: foto });
      await recordActivity(user, "transfer_item_photo", { transferLotId: sessao.transferLotId, itemId, origem: "celular" });
      res.json({ ok: true, lot: resumoDoLote(result?.lot) });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get("/celular/agrupamento/:token", (req, res) => {
    res.set("Cache-Control", "no-store, max-age=0");
    res.sendFile(path.join(__dirname, "..", "public", "celular-agrupamento.html"));
  });
}
