/**
 * Liga o globalview ao Express do Etiquefacil:
 * - observeApi: observa cada resposta da /api e decide o evento (regras em globalview-events.js);
 * - noteApiError: chamado por sendError, guarda o erro real (a resposta 500 leva só uma mensagem genérica);
 * - clientErrorRoute: repassa erros do navegador (a chave do globalview nunca vai para o navegador);
 * - processHandlers: promessa rejeitada sem tratamento e exceção não tratada.
 * Nada aqui pode lançar para a rota nem mudar a resposta.
 */
import { randomUUID } from "node:crypto";
import express from "express";
import { flushGlobalview, track } from "./globalview.js";
import { actorOf, eventForResponse, inOperation } from "./globalview-events.js";
import { EXPECTED_USER_HEADER } from "./session-user-guard.js";

/**
 * O estado da requisição fica na própria resposta (e não num AsyncLocalStorage):
 * o multer e outros callbacks perdem o contexto assíncrono, e o sendError sempre tem o res.
 */
const SCOPE = Symbol("globalview.scope");

const errorText = err => (err instanceof Error ? err.message : String(err));
const errorStack = err => (err instanceof Error && err.stack ? err.stack.slice(0, 8000) : undefined);

/**
 * Montado em /api antes do express.json e da sessão, para ver também as falhas deles
 * (ex.: banco fora do ar ao carregar a sessão). O usuário vem de rememberSessionUser.
 */
export function observeApi({ tenantIds }) {
  return (req, res, next) => {
    try {
      const started = Date.now();
      const scope = { error: null, bodyError: null, bodyCode: null, startUser: req.session?.user ?? null };
      res[SCOPE] = scope;
      const requestId = randomUUID();

      const originalJson = res.json.bind(res);
      res.json = body => {
        try {
          if (body && typeof body.error === "string") scope.bodyError = body.error;
          // Código da resposta (ex.: SESSION_USER_CHANGED): diz o que houve melhor que o HTTP_409.
          if (body && typeof body.code === "string" && body.code) scope.bodyCode = body.code;
        } catch {
          // só observação
        }
        return originalJson(body);
      };

      res.on("finish", () => {
        try {
          const event = eventForResponse(
            {
              method: req.method,
              path: String(req.originalUrl || "").split("?")[0],
              routePath: req.route ? `${req.baseUrl || ""}${req.route.path}` : null,
              status: res.statusCode,
              startUser: scope.startUser,
              endUser: req.session?.user ?? null,
              params: req.params,
              body: req.body,
              contentLength: Number(req.headers["content-length"] || 0),
              error: scope.error,
              bodyError: scope.bodyError,
              bodyCode: scope.bodyCode,
              // Usuário que a tela mostra (session-user-guard); o ator do evento é o login do navegador.
              expectedUserId: String(req.headers[EXPECTED_USER_HEADER] || "").trim() || null,
              durationMs: Date.now() - started,
              requestId,
              now: new Date()
            },
            { tenantIds }
          );
          if (event) track(event);
        } catch (e) {
          console.warn(`[globalview] observação falhou em ${req.method} ${req.originalUrl}: ${errorText(e)}`);
        }
      });
    } catch (e) {
      console.warn(`[globalview] observação desligada nesta requisição: ${errorText(e)}`);
    }
    return next();
  };
}

/** Logo depois da sessão: guarda quem estava logado no início (o logout apaga a sessão antes do fim). */
export function rememberSessionUser() {
  return (req, res, next) => {
    try {
      const scope = res[SCOPE];
      if (scope && !scope.startUser) scope.startUser = req.session?.user ?? null;
    } catch {
      // só observação
    }
    next();
  };
}

/** Guarda o erro da requisição para o evento; sem uma resposta observada não faz nada. */
export function noteApiError(error, res) {
  try {
    const scope = res?.[SCOPE];
    if (scope && !scope.error) scope.error = error;
  } catch {
    // nunca atrapalha o sendError
  }
}

const CLIENT_ERROR_MAX_BYTES = 16 * 1024;
const CLIENT_ERROR_PER_MINUTE = 30;
const MAX_MESSAGE_CHARS = 2000;

/** POST /api/gv/client-error: repassa erros do navegador; sempre responde 204. */
export function clientErrorRoute(app, { tenantIds }) {
  let hits = new Map();
  setInterval(() => {
    hits = new Map();
  }, 60_000).unref();

  const allowed = ip => {
    const count = hits.get(ip) ?? 0;
    if (count >= CLIENT_ERROR_PER_MINUTE) return false;
    hits.set(ip, count + 1);
    return true;
  };

  app.post(
    "/api/gv/client-error",
    express.json({ limit: CLIENT_ERROR_MAX_BYTES }),
    (req, res) => {
      res.status(204).end();
      try {
        // O express.json global (8 MB) pode ter lido o corpo antes deste: o tamanho é conferido aqui.
        if (Number(req.headers["content-length"] || 0) > CLIENT_ERROR_MAX_BYTES) return;
        if (!allowed(req.ip ?? "?")) return;
        const body = req.body ?? {};
        if (typeof body.message !== "string" || !body.message) return;
        let path = "";
        try {
          path = typeof body.url === "string" ? new URL(body.url).pathname : "";
        } catch {
          path = "";
        }
        const user = req.session?.user ?? null;
        track({
          kind: "error",
          occurredAt: new Date().toISOString(),
          source: "browser",
          ...(inOperation(user, tenantIds) ? actorOf(user) : { actorType: "anonymous" }),
          action: `browser ${path || "?"}`,
          message: body.message.slice(0, MAX_MESSAGE_CHARS),
          ...(typeof body.stack === "string" ? { stack: body.stack.slice(0, 8000) } : {})
        });
      } catch (e) {
        console.warn(`[globalview] erro do navegador ignorado: ${errorText(e)}`);
      }
    },
    // Corpo grande demais ou JSON quebrado: responde 204 e não registra nada.
    (_err, _req, res, _next) => {
      if (!res.headersSent) res.status(204).end();
    }
  );
}

/**
 * Promessa rejeitada sem tratamento e exceção não tratada: envia o evento (até 2 s) e
 * encerra com código 1 — o mesmo que o Node faria sem estes handlers.
 * Devolve uma função que remove os handlers (usada nos testes).
 */
export function processHandlers(exit = process.exit) {
  let exiting = false;
  const fatal = (action, err) => {
    track({
      kind: "error",
      occurredAt: new Date().toISOString(),
      actorType: "system",
      action,
      message: errorText(err),
      stack: errorStack(err)
    });
    console.error(`[${action}]`, err);
    if (exiting) return;
    exiting = true;
    void flushGlobalview(2000).finally(() => exit(1));
  };
  const onRejection = reason => fatal("process.unhandledRejection", reason);
  const onException = err => fatal("process.uncaughtException", err);
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onException);
  return () => {
    process.off("unhandledRejection", onRejection);
    process.off("uncaughtException", onException);
  };
}

