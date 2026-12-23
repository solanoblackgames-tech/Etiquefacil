// Pagina publica do laudo de leilao: modulo puro, sem banco. Mostra so o que o comprador pode ver.

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Aceita um data URL, um link http(s) ou uma lista JSON desses valores.
export function listLaudoPhotos(diagnosisPhoto) {
  const raw = String(diagnosisPhoto ?? "").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((entry) => String(entry ?? "").trim()).filter(Boolean);
      }
    } catch {
      return [];
    }
    return [];
  }
  return [raw];
}

// Lista fechada: nada de svg ou html servido na origem do app.
const ALLOWED_PHOTO_TYPES = { "image/jpeg": "image/jpeg", "image/jpg": "image/jpeg", "image/png": "image/png", "image/webp": "image/webp" };

export function decodeLaudoPhoto(photo) {
  const value = String(photo ?? "").trim();
  if (/^https?:\/\//i.test(value)) return { redirect: value };
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s_-]*)$/i.exec(value);
  if (!match) return null;
  const contentType = ALLOWED_PHOTO_TYPES[match[1].toLowerCase()];
  if (!contentType) return null;
  const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (!buffer.length) return null;
  return { contentType, buffer };
}

const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".internal", ".home", ".localdomain", ".test"];

export function isPublicHost(host) {
  let value = String(host ?? "").trim().toLowerCase();
  if (!value) return false;
  if (value.startsWith("[")) return false; // IPv6 puro, como [::1]
  if ((value.match(/:/g) || []).length > 1) return false; // IPv6 sem colchetes
  value = value.replace(/:\d+$/, "");
  if (!value || value === "localhost") return false;
  if (!value.includes(".")) return false; // nome de rede local: servidor, pc-joao
  if (LOCAL_SUFFIXES.some((suffix) => value.endsWith(suffix))) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return false; // IP puro (127.*, 10.*, 192.168.*, 172.16-31.*, outros)
  return true;
}

// PUBLIC_BASE_URL so vale como URL http(s) completa; sem esquema ou com outro protocolo, e ignorada.
export function isValidPublicBaseUrl(configured) {
  const value = String(configured ?? "").trim();
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

// Base dos links impressos. Em host publico sempre https: etiqueta impressa com http:// nao tem conserto.
export function resolvePublicBaseUrl({ configured = "", host = "", protocol = "https" } = {}) {
  if (isValidPublicBaseUrl(configured)) return String(configured).trim().replace(/\/+$/, "");
  const cleanHost = String(host ?? "").trim();
  const scheme = isPublicHost(cleanHost) ? "https" : String(protocol || "http").replace(/:$/, "");
  return `${scheme}://${cleanHost}`;
}

// Host de uma base de URL, sem nunca lancar erro.
export function hostOfUrl(url) {
  try {
    return new URL(String(url ?? "")).host;
  } catch {
    return "";
  }
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

const PAGE_STYLE = "body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f4f5f7;color:#1c1f26}"
  + "main{max-width:640px;margin:0 auto;padding:16px}"
  + "h1{font-size:1.25rem;margin:0 0 12px}"
  + ".card{background:#fff;border-radius:10px;padding:14px;margin:0 0 12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}"
  + "dl{margin:0}dt{font-size:.75rem;text-transform:uppercase;color:#6b7280;margin-top:10px}dd{margin:2px 0 0;font-size:1rem;word-break:break-word}"
  + "img{display:block;width:100%;height:auto;border-radius:8px;margin:0 0 10px}";

export function renderPublicPage(title, body) {
  return `<!doctype html>\n<html lang="pt-BR"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<meta name="robots" content="noindex">`
    + `<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function field(label, value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  return `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(text)}</dd>`;
}

export function renderPublicLaudoHtml(item = {}, { photoUrls = [], diagnosisLabel = "", before = "", note = "" } = {}) {
  const photos = (photoUrls || []).map((url, index) => `<img src="${escapeHtml(url)}" alt="Foto ${index + 1} do teste" loading="lazy">`).join("");
  const fields = [
    field("SKU", item.sku),
    field("EAN", item.ean),
    field("Laudo", diagnosisLabel || item.diagnosisCondition),
    field("Descricao do laudo", item.diagnosis),
    field("Grade", item.gradeAvaliada),
    field("Data do teste", formatDate(item.diagnosedAt))
  ].join("");
  const body = `${before}<h1>${escapeHtml(item.descricao || "Laudo do produto")}</h1>`
    + (note ? `<section class="card">${escapeHtml(note)}</section>` : "")
    + (photos ? `<section class="card">${photos}</section>` : "")
    + `<section class="card"><dl>${fields}</dl></section>`;
  return renderPublicPage(item.descricao ? `Laudo - ${item.descricao}` : "Laudo do produto", body);
}

export function renderPublicLaudoUnavailableHtml(before = "") {
  return renderPublicPage("Laudo indisponivel", `${before}<section class="card"><h1>Nao foi possivel abrir o laudo agora. Tente de novo em instantes.</h1></section>`);
}

export function renderPublicLaudoNotFoundHtml(before = "") {
  return renderPublicPage("Laudo nao encontrado", `${before}<section class="card"><h1>Laudo nao encontrado.</h1></section>`);
}

// Handlers das rotas publicas. `getItem(token)` e `getLabel(item)` vem do server (store), para testar sem Express.
// `basePath`, `before` (HTML pronto, ja escapado) e `note(item)` servem ao login "So laudos" (so-laudos.js).
export function createPublicLaudoHandlers({
  getItem,
  getLabel,
  onError = (error) => console.error("laudo publico:", error),
  basePath = (token) => `/p/${encodeURIComponent(token)}`,
  before = "",
  note = () => ""
}) {
  const UNAVAILABLE = Symbol("unavailable");
  async function load(token) {
    try {
      return await getItem(token);
    } catch (error) {
      try { onError(error); } catch {}
      return UNAVAILABLE;
    }
  }
  function notFound(res) {
    res.status(404).setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type("html").send(renderPublicLaudoNotFoundHtml(before));
  }
  function unavailable(res) {
    res.status(503).setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type("html").send(renderPublicLaudoUnavailableHtml(before));
  }
  return {
    async page(req, res) {
      const item = await load(req.params.token);
      if (item === UNAVAILABLE) return unavailable(res);
      if (!item) return notFound(res);
      const count = listLaudoPhotos(item.diagnosisPhoto).length;
      const photoUrls = Array.from({ length: count }, (_, index) => `${basePath(req.params.token)}/foto/${index + 1}`);
      let diagnosisLabel = "";
      try {
        diagnosisLabel = (await getLabel(item)) || "";
      } catch {
        diagnosisLabel = "";
      }
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.type("html").send(renderPublicLaudoHtml(item, { photoUrls, diagnosisLabel: diagnosisLabel || item.diagnosisCondition || "", before, note: note(item) }));
    },
    async photo(req, res) {
      const item = await load(req.params.token);
      if (item === UNAVAILABLE) return unavailable(res);
      const n = /^\d+$/.test(String(req.params.n)) ? Number(req.params.n) : 0;
      const photo = item && n >= 1 ? listLaudoPhotos(item.diagnosisPhoto)[n - 1] : null;
      const decoded = photo ? decodeLaudoPhoto(photo) : null;
      if (!decoded) return notFound(res);
      if (decoded.redirect) {
        res.setHeader("Cache-Control", "no-store");
        return res.redirect(302, decoded.redirect);
      }
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Type", decoded.contentType);
      res.send(decoded.buffer);
    }
  };
}
