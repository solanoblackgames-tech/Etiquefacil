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
    + `<input name="codigo" required placeholder="Codigo da etiqueta (LAB-...)" aria-label="Codigo da etiqueta" autocomplete="off" style="flex:1;min-width:0;padding:10px;font-size:1rem">`
    + `<button type="submit">Ver laudo</button></form>`;
}

function paginaInicial(user) {
  return renderPublicPage("Laudos", topo(user)
    + `<section class="card"><h1>Laudos</h1><p>Leia o QR Code da etiqueta com a camera do celular ou digite o codigo acima.</p></section>`);
}

// refreshUser(req): usuario atual do banco (null se foi excluido). findItem(contaId, codigo): item da triagem ou null.
export function laudoViewerGate({ refreshUser, findItem, getLabel, onError }) {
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

      const rota = /^\/laudo\/([^/]+)(?:\/foto\/(\d+))?$/.exec(path);
      if (rota) {
        let code = "";
        try { code = decodeURIComponent(rota[1]); } catch { /* codigo malformado: nao encontrado */ }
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
      if (code) return res.redirect(302, laudoPath(code.split(/[?#]/)[0].split("/").filter(Boolean).pop() || code));
      if (path === "/" || path === "/laudo") return res.type("html").send(paginaInicial(user));
      return res.redirect(302, "/");
    } catch (error) {
      next(error);
    }
  };
}
