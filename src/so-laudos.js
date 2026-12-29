// Login "So laudos": gente de fora (leiloeiro, comprador) que le o QR da etiqueta e ve o laudo.
// A trava e pelo contrario: em vez de listar o que e proibido, so passa o que esta aqui. Rota nova nasce bloqueada.
// Este login nunca recebe o app (index.html/app.js): so a pagina do laudo, sem preco, custo nem operador.
import { createPublicLaudoHandlers, escapeHtml, renderPublicPage } from "./public-laudo.js";

export const LAUDO_VIEWER_ROLE = "laudo_viewer";

export function isLaudoViewer(user) {
  return user?.role === LAUDO_VIEWER_ROLE;
}

const LIVRES = new Set(["GET /api/me", "POST /api/login", "POST /api/logout"]);

const laudoPath = (code) => `/laudo/${encodeURIComponent(code)}`;

function topo(user) {
  return `<form class="card" method="post" action="/sair" style="display:flex;justify-content:space-between;align-items:center;gap:12px">`
    + `<span>${escapeHtml(user.name || "")}</span><button type="submit">Sair</button></form>`
    + `<form class="card" method="get" action="/laudo" style="display:flex;gap:8px">`
    + `<input name="codigo" required placeholder="Etiqueta (LAB-...) ou agrupamento" aria-label="Codigo da etiqueta" autocomplete="off" style="flex:1;min-width:0;padding:10px;font-size:1rem">`
    + `<button type="submit">Ver laudo</button></form>`;
}

function paginaInicial(user) {
  return renderPublicPage("Laudos", topo(user)
    + `<section class="card"><h1>Laudos</h1><p>Leia o QR Code da etiqueta com a camera do celular ou digite o codigo acima.</p></section>`);
}

const agrupamentoPath = (id) => `/agrupamento/${encodeURIComponent(id)}`;

async function buscarAgrupamento(findGrouping, user, raw) {
  let value = "";
  try { value = decodeURIComponent(String(raw || "")).trim(); } catch { return null; }
  if (!value || !findGrouping) return null;
  return (await Promise.resolve().then(() => findGrouping(user.workspaceUserId, value)).catch(() => null)) || null;
}

// Lista do agrupamento: so nome, SKU, produto, quantidade e link do laudo. Sem deposito, preco, custo nem operador.
function paginaAgrupamento(user, lot) {
  const items = lot.items || [];
  const total = items.reduce((soma, item) => soma + Number(item.quantidade || 0), 0);
  const linhas = items.map((item) => {
    const laudo = String(item.triageCode || "").trim();
    return `<section class="card"><h2 style="font-size:1rem;margin:0 0 6px">${escapeHtml(item.descricao || "Produto")}</h2><dl>`
      + `<dt>SKU</dt><dd>${escapeHtml(item.sku || item.codigoMl || "")}</dd>`
      + `<dt>Quantidade</dt><dd>${Number(item.quantidade || 0)}</dd>`
      + `<dt>Laudo</dt><dd>${laudo ? `<a href="${escapeHtml(laudoPath(laudo))}">${escapeHtml(laudo)}</a>` : "Nao vinculado a este agrupamento"}</dd>`
      + `</dl></section>`;
  }).join("");
  return renderPublicPage(`Agrupamento ${lot.name || ""}`, topo(user)
    + `<section class="card"><h1>${escapeHtml(lot.name || "Agrupamento")}</h1>`
    + `<p>${items.length} SKU${items.length === 1 ? "" : "s"} · ${total} un.</p></section>`
    + (linhas || `<section class="card">Nenhum item neste agrupamento.</section>`));
}

// refreshUser(req): usuario atual do banco (null se foi excluido). findItem(contaId, codigo): item da triagem ou null.
// findGrouping(contaId, idOuNome): agrupamento da conta com os itens, ou null.
export function laudoViewerGate({ refreshUser, findItem, getLabel, onError, findGrouping = null }) {
  return async (req, res, next) => {
    if (!isLaudoViewer(req.session?.user)) return next();
    try {
      const user = await refreshUser(req);
      if (!isLaudoViewer(user)) return next(); // excluido: segue sem login e cai na tela de entrada
      const path = req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;
      if (LIVRES.has(`${req.method} ${path}`)) return next();
      res.setHeader("Cache-Control", "no-store");
      if (req.method === "POST" && path === "/sair") return req.session.destroy(() => res.redirect(303, "/"));
      if (path === "/api" || path.startsWith("/api/") || req.method !== "GET") {
        return res.status(403).json({ error: "Este login so visualiza laudos." });
      }
      const publico = /^\/p\/[^/]+(\/foto\/\d+)?$/.test(path);
      if (publico) return next();

      // QR da etiqueta do agrupamento (/transferencias/<id> ou /transferencias/<id>/loja): lista os itens.
      const qrAgrupamento = /^\/transferencias\/([^/]+)(?:\/loja)?$/.exec(path);
      if (qrAgrupamento && !req.query.laudo) {
        const lot = await buscarAgrupamento(findGrouping, user, qrAgrupamento[1]);
        return res.redirect(302, lot ? agrupamentoPath(lot.id) : "/");
      }
      const rotaAgrupamento = /^\/agrupamento\/([^/]+)$/.exec(path);
      if (rotaAgrupamento) {
        const lot = await buscarAgrupamento(findGrouping, user, rotaAgrupamento[1]);
        if (!lot) return res.status(404).type("html").send(renderPublicPage("Agrupamento nao encontrado", `${topo(user)}<section class="card"><h1>Agrupamento nao encontrado.</h1></section>`));
        return res.type("html").send(paginaAgrupamento(user, lot));
      }

      const rota = /^\/laudo\/([^/]+)(?:\/foto\/(\d+))?$/.exec(path);
      if (rota) {
        let code = "";
        try { code = decodeURIComponent(rota[1]); } catch { /* codigo malformado: nao encontrado */ }
        // Nome do agrupamento digitado no campo (ex.: REB-211226-11): sem laudo com esse codigo, abre o agrupamento.
        if (code && !rota[2] && !(await Promise.resolve().then(() => findItem(user.workspaceUserId, code)).catch(() => null))) {
          const lot = await buscarAgrupamento(findGrouping, user, code);
          if (lot) return res.redirect(302, agrupamentoPath(lot.id));
        }
        const laudo = createPublicLaudoHandlers({
          getItem: (value) => (value ? findItem(user.workspaceUserId, value) : null),
          getLabel,
          onError,
          basePath: laudoPath,
          before: topo(user),
          note: (item) => (item.diagnosedAt ? "" : "Este produto ainda nao tem laudo.")
        });
        req.params = { token: code, n: rota[2] };
        return await (rota[2] ? laudo.photo(req, res) : laudo.page(req, res));
      }

      // Codigo digitado, ou QR interno que carrega o laudo (?laudo=LAB-...).
      const code = String((path === "/laudo" ? req.query.codigo : "") || req.query.laudo || "").trim();
      const linkAgrupamento = /\/transferencias\/([^/?#]+)/.exec(code);
      if (linkAgrupamento && !req.query.laudo) return res.redirect(302, `/transferencias/${linkAgrupamento[1]}`);
      if (code) return res.redirect(302, laudoPath(code.split(/[?#]/)[0].split("/").filter(Boolean).pop() || code));
      if (path === "/" || path === "/laudo") return res.type("html").send(paginaInicial(user));
      return res.redirect(302, "/");
    } catch (error) {
      next(error);
    }
  };
}
