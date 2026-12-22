import { createHash, randomBytes } from "node:crypto";
import multer from "multer";

// Chave de lancamento de lote: um agente externo cria lote sem a senha do dono.
// So a rota POST /api/agente/lotes le esta chave; ela nao abre sessao nem alcanca outra rota.
// O lote nasce sempre oculto dos operadores: quem libera e o dono, na tela.
const CHAVE_RE = /^etqlote_[a-f0-9]{64}$/;
const MAX_PLANILHA_BYTES = 30 * 1024 * 1024;

export function gerarChaveLote() {
  return `etqlote_${randomBytes(32).toString("hex")}`;
}

// A chave tem 256 bits aleatorios, entao um SHA-256 simples basta (nao e senha escolhida por pessoa).
export function hashChaveLote(chave) {
  return createHash("sha256").update(String(chave)).digest("hex");
}

export function lerChaveLote(authorization) {
  const [tipo, chave, ...resto] = String(authorization || "").trim().split(/\s+/);
  if (tipo?.toLowerCase() !== "bearer" || resto.length || !CHAVE_RE.test(chave || "")) return null;
  return chave;
}

function erro(status, message) {
  return Object.assign(new Error(message), { status });
}

export function lerDadosLote({ body = {}, file }) {
  if (!file?.buffer?.length) throw erro(400, "Envie a planilha .xlsx no campo file.");
  if (!/\.xlsx$/i.test(file.originalname || "")) throw erro(400, "A planilha precisa ser .xlsx.");
  const auctionPercent = Number(String(body.auctionPercent ?? "").trim() || NaN);
  const quantidadeEsperada = Number(String(body.quantidadeEsperada ?? "").trim() || NaN);
  const fornecedor = String(body.fornecedor || "").trim();
  const skuPrefix = String(body.skuPrefix || "").trim().toUpperCase();
  if (!Number.isFinite(auctionPercent) || auctionPercent <= 0 || auctionPercent > 100) throw erro(400, "Informe auctionPercent maior que 0 e ate 100.");
  if (!fornecedor) throw erro(400, "Informe o fornecedor do lote.");
  if (!skuPrefix) throw erro(400, "Informe o prefixo do SKU.");
  if (!Number.isInteger(quantidadeEsperada) || quantidadeEsperada <= 0) throw erro(400, "Informe quantidadeEsperada: o total de pecas conferido.");
  return { auctionPercent, fornecedor, skuPrefix, quantidadeEsperada };
}

export function registrarRotasChaveLote(app, deps) {
  const {
    store, requireAuth, requireOwner, workspaceUserId, importarPlanilha, aplicarNcm,
    sendError = (res, error) => res.status(error.status || 400).json({ error: error.message })
  } = deps;
  const receberPlanilha = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PLANILHA_BYTES, files: 1 }, defParamCharset: "utf8" }).single("file");
  const rota = (handler) => async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      await handler(req, res);
    } catch (error) {
      sendError(res, error);
    }
  };

  app.get("/api/profile/chave-lote", requireAuth, requireOwner, rota(async (req, res) => {
    res.json({ chave: await store.getLotKeyStatus(workspaceUserId(req)) });
  }));

  // Gera ou troca. O texto da chave so aparece nesta resposta; o banco guarda o hash.
  app.post("/api/profile/chave-lote", requireAuth, requireOwner, rota(async (req, res) => {
    const texto = gerarChaveLote();
    const chave = await store.saveLotKey(workspaceUserId(req), { hash: hashChaveLote(texto), final: texto.slice(-4) });
    res.json({ texto, chave });
  }));

  app.delete("/api/profile/chave-lote", requireAuth, requireOwner, rota(async (req, res) => {
    await store.revokeLotKey(workspaceUserId(req));
    res.json({ chave: null });
  }));

  // Valida a chave antes do multer: sem chave valida, a planilha nem e lida.
  async function exigirChave(req, res, next) {
    try {
      const texto = lerChaveLote(req.get("authorization"));
      const userId = texto ? await store.findOwnerIdByLotKeyHash(hashChaveLote(texto)) : null;
      if (!userId) return res.status(401).json({ error: "Chave de lancamento invalida ou revogada." });
      req.donoDaChaveLote = userId;
      next();
    } catch (error) {
      sendError(res, error);
    }
  }

  function lerPlanilha(req, res, next) {
    receberPlanilha(req, res, (error) => {
      if (error?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "Planilha grande demais (maximo 30 MB)." });
      if (error) return sendError(res, erro(400, "Envio invalido. Mande uma planilha no campo file."));
      next();
    });
  }

  app.post("/api/agente/lotes", exigirChave, lerPlanilha, rota(async (req, res) => {
    const userId = req.donoDaChaveLote;
    const dados = lerDadosLote({ body: req.body, file: req.file });
    const imported = await importarPlanilha(req.file.buffer, dados);
    const quantidade = imported.items.reduce((total, item) => total + Number(item.qtdEsperada || 0), 0);
    if (quantidade !== dados.quantidadeEsperada) {
      throw erro(422, `A planilha tem ${quantidade} pecas, mas foram conferidas ${dados.quantidadeEsperada}. Nada foi lancado.`);
    }
    await aplicarNcm(userId, imported);
    const lot = await store.createLotFromImport({
      userId,
      originalName: req.file.originalname,
      auctionPercent: dados.auctionPercent,
      fornecedor: dados.fornecedor,
      skuPrefix: dados.skuPrefix,
      imported,
      ocultoOperadores: true,
      recusarRepetido: true
    });
    // O lote ja existe: falha ao anotar o uso nao pode virar erro (o agente tentaria de novo).
    await store.recordLotKeyUse(userId, lot.nomeArquivo).catch((error) => console.error("Falha ao registrar uso da chave de lote:", error.message));
    res.status(201).json({
      lote: {
        id: lot.id,
        nomeArquivo: lot.nomeArquivo,
        prefixoSku: lot.prefixoSku,
        fornecedor: lot.fornecedor,
        percentualArremate: lot.percentualArremate,
        ocultoOperadores: lot.ocultoOperadores,
        produtos: lot.totalProducts,
        pecas: lot.totalItems
      }
    });
  }));
}
