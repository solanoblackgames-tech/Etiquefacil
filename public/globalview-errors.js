/**
 * Envia ao servidor do Etiquefacil os erros de JavaScript do navegador; o servidor repassa ao globalview.
 * Erros das chamadas à API não passam por aqui: o servidor já registra esses.
 */

/** Limita o envio: a mesma mensagem no máximo 1 vez por `dedupeMs`, e no máximo `maxPerPage` por carga de página. */
export function createThrottle({ maxPerPage = 20, dedupeMs = 60_000, now = Date.now } = {}) {
  const lastSent = new Map();
  let sent = 0;
  return key => {
    if (sent >= maxPerPage) return false;
    const t = now();
    const last = lastSent.get(key);
    if (last !== undefined && t - last <= dedupeMs) return false;
    lastSent.set(key, t);
    sent++;
    return true;
  };
}

let installed = false;

export function installErrorReporting() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const allow = createThrottle();

  const send = (message, stack) => {
    if (!message || !allow(message)) return;
    try {
      void fetch("/api/gv/client-error", {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: message.slice(0, 2000), stack: stack?.slice(0, 8000), url: window.location.href })
      }).catch(() => {});
    } catch {
      // nunca atrapalhar a tela
    }
  };

  window.addEventListener("error", event => {
    const err = event.error;
    send(err instanceof Error ? err.message : String(event.message ?? ""), err instanceof Error ? err.stack : undefined);
  });
  window.addEventListener("unhandledrejection", event => {
    const reason = event.reason;
    send(reason instanceof Error ? reason.message : String(reason ?? ""), reason instanceof Error ? reason.stack : undefined);
  });
}

if (typeof window !== "undefined") installErrorReporting();
