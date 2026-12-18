import { randomBytes } from "node:crypto";

// Pareamento do celular para fotos do laudo: o PC gera um token temporario (QR),
// o celular manda fotos so com o token e o PC busca a fila. Tudo em memoria.
export const VALIDADE_MS = 10 * 60_000;
export const FOTO_VALIDADE_MS = 15 * 60_000;
export const PC_ONLINE_MS = 10_000;
// Enquanto o PC usa o pareamento, a validade se renova; nunca passa disto desde o QR.
export const SESSAO_MAX_MS = 12 * 60 * 60_000;
export const MAX_FOTOS_PENDENTES = 10;
export const MAX_FOTO_CHARS = 3 * 1024 * 1024;
const FOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

function falha(mensagem, status) {
  const error = new Error(mensagem);
  error.status = status;
  return error;
}

export function criarPareamentoCelular({ agora = Date.now } = {}) {
  const tokens = new Map();

  function limpar() {
    const t = agora();
    for (const [token, dados] of tokens) {
      if (dados.expiraEm <= t) tokens.delete(token);
      else dados.fotos = dados.fotos.filter((f) => t - f.enviadaEm < FOTO_VALIDADE_MS);
    }
  }

  function achar(token) {
    const dados = tokens.get(String(token || ""));
    if (!dados) return null;
    if (dados.expiraEm <= agora()) {
      tokens.delete(String(token));
      return null;
    }
    return dados;
  }

  function exigir(token) {
    const dados = achar(token);
    if (!dados) throw falha("QR vencido. Gere outro no PC.", 404);
    return dados;
  }

  function exigirDono(token, userId) {
    const dados = exigir(token);
    if (String(dados.userId) !== String(userId)) throw falha("Pareamento de outro usuario.", 403);
    return dados;
  }

  const pcOnline = (dados) => dados.pcVistoEm != null && agora() - dados.pcVistoEm <= PC_ONLINE_MS;

  return {
    gerar({ userId, workspaceUserId }) {
      limpar();
      const token = randomBytes(18).toString("base64url");
      const expiraEm = agora() + VALIDADE_MS;
      tokens.set(token, { userId, workspaceUserId, criadoEm: agora(), expiraEm, fotos: [], laudoAberto: "", pcVistoEm: null, celularVistoEm: null, videosVersao: 0, fotosRecebidas: [], videosDoCelular: new Set() });
      return { token, expiraEm };
    },

    // Pode ser resgatado varias vezes dentro da validade.
    resgatar(token) {
      const dados = achar(token);
      return dados ? { userId: dados.userId, workspaceUserId: dados.workspaceUserId, expiraEm: dados.expiraEm } : null;
    },

    adicionarFoto(token, { laudo, foto, id } = {}) {
      limpar();
      const dados = exigir(token);
      const codigo = String(laudo || "").trim().toUpperCase();
      if (!codigo) throw falha("Informe o laudo.", 400);
      if (typeof foto !== "string" || !FOTO_RE.test(foto)) throw falha("Foto invalida. Envie JPG, PNG ou WebP.", 400);
      if (foto.length > MAX_FOTO_CHARS) throw falha("Foto grande demais. Tire outra.", 413);
      dados.celularVistoEm = agora();
      if (!pcOnline(dados) || dados.laudoAberto !== codigo) throw falha(`O laudo ${codigo} nao esta aberto no PC.`, 409);
      // Reenvio da mesma foto (sinal caiu antes da resposta): nao entra duas vezes.
      const envio = String(id || "");
      if (envio && dados.fotosRecebidas.includes(envio)) return { pendentes: dados.fotos.length, repetida: true };
      if (dados.fotos.length >= MAX_FOTOS_PENDENTES) throw falha("Fotos demais aguardando o PC. Espere o PC receber.", 429);
      dados.fotos.push({ laudo: codigo, foto, enviadaEm: agora() });
      if (envio) dados.fotosRecebidas = [...dados.fotosRecebidas.slice(-49), envio];
      return { pendentes: dados.fotos.length };
    },

    // Video grava direto no banco (nao passa pela fila): aqui so se valida o token e o laudo aberto.
    // Devolve o workspace do token; o celular nunca informa tenant.
    validarVideo(token, laudo) {
      limpar();
      const dados = exigir(token);
      const codigo = String(laudo || "").trim().toUpperCase();
      if (!codigo) throw falha("Informe o laudo.", 400);
      dados.celularVistoEm = agora();
      if (!pcOnline(dados) || dados.laudoAberto !== codigo) throw falha(`O laudo ${codigo} nao esta aberto no PC.`, 409);
      return { userId: dados.userId, workspaceUserId: dados.workspaceUserId, laudo: codigo };
    },

    // Sinal para o PC recarregar a lista de videos (sobe a cada video salvo).
    // Guarda o id para o celular poder regravar so o video que ele mesmo mandou.
    videoSalvo(token, id) {
      const dados = achar(token);
      if (!dados) return;
      dados.videosVersao += 1;
      if (id) dados.videosDoCelular.add(String(id));
    },

    videoDoCelular(token, id) {
      return Boolean(achar(token)?.videosDoCelular.has(String(id || "")));
    },

    videosVersao(token) {
      return achar(token)?.videosVersao || 0;
    },

    // Registra o poll do PC (e o laudo aberto) e devolve as fotos pendentes, removendo-as.
    informarLaudoAberto(token, userId, laudo) {
      const dados = exigirDono(token, userId);
      dados.laudoAberto = String(laudo || "").trim().toUpperCase();
      dados.pcVistoEm = agora();
      dados.expiraEm = Math.min(dados.criadoEm + SESSAO_MAX_MS, agora() + VALIDADE_MS);
      return { expiraEm: dados.expiraEm };
    },

    consumirFotos(token, userId) {
      limpar();
      const dados = exigirDono(token, userId);
      const fotos = dados.fotos;
      dados.fotos = [];
      return fotos;
    },

    celularConectado(token) {
      const dados = achar(token);
      return Boolean(dados?.celularVistoEm);
    },

    // Estado visto pelo celular (registra que o celular esta ali).
    estado(token) {
      const dados = achar(token);
      if (!dados) return null;
      dados.celularVistoEm = agora();
      // O celular aberto tambem mantem a conexao viva (ate o teto de 12 h desde o QR).
      dados.expiraEm = Math.min(dados.criadoEm + SESSAO_MAX_MS, agora() + VALIDADE_MS);
      const online = pcOnline(dados);
      return { laudoAberto: online ? dados.laudoAberto : "", pcConectado: online, pcVistoEm: dados.pcVistoEm };
    }
  };
}

export const pareamentoCelular = criarPareamentoCelular();
