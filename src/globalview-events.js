/**
 * Decide se uma resposta da API vira evento do globalview, e qual.
 * Função pura: recebe o que aconteceu na requisição e devolve o evento ou null.
 *
 * - Conta da operação (e o back office): ações dos admins, falhas de todos, login/logout.
 * - Outras contas e requisições sem login: só falhas 5xx, sem dados do cliente.
 */

import { SESSION_USER_CHANGED } from "./session-user-guard.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ADMIN_ROLES = new Set(["owner", "account_admin", "admin"]);
const MAX_INPUT_BODY_BYTES = 64 * 1024;
const CLIENT_ERROR_PATH = "/api/gv/client-error";

/** Parâmetro da rota → tipo de registro, na ordem de preferência. */
const ENTITY_PARAMS = [
  ["lotId", "lote"],
  ["transferLotId", "lote_transferencia"],
  ["codigoRz", "rz"],
  ["productId", "produto"],
  ["orderId", "pedido"],
  ["itemId", "item"],
  ["operatorUserId", "operador"],
  ["userId", "usuario"]
];

function roleOf(user) {
  return user.role || (user.parentUserId ? "operator" : "owner");
}

export function actorOf(user) {
  const role = roleOf(user);
  return {
    actorType: ADMIN_ROLES.has(role) ? "admin" : "operator",
    actorId: String(user.id),
    ...(user.name ? { actorName: String(user.name) } : {})
  };
}

/** O back office (role admin) e as contas configuradas são a operação. */
export function inOperation(user, tenantIds) {
  if (!user) return false;
  return user.role === "admin" || tenantIds.includes(user.tenantId);
}

/** "POST /api/lots/:lotId"; sem rota conhecida, troca por :id todo trecho do caminho que tem dígito. */
export function actionName(method, routePath, path) {
  const route = routePath || path.split("/").map(part => (/\d/.test(part) ? ":id" : part)).join("/");
  return `${method} ${route}`;
}

export function entityOf(params) {
  for (const [param, entityType] of ENTITY_PARAMS) {
    const value = params?.[param];
    if (value !== undefined && value !== null && value !== "") return { entityType, entityId: String(value) };
  }
  return {};
}

function inputOf(info) {
  if (!MUTATING.has(info.method)) return {};
  if (info.contentLength > MAX_INPUT_BODY_BYTES) return { input: { omitted: "corpo grande", bytes: info.contentLength } };
  if (info.body === undefined || info.body === null) return {};
  return { input: info.body };
}

/**
 * Login trocado em outra aba (session-user-guard): o ator do evento é o login do navegador,
 * então o usuário que a tela mostrava vai no input, junto com o que a tela tentou enviar.
 */
function sessionChangedInput(info) {
  const { input } = inputOf(info);
  return { input: { expectedUserId: info.expectedUserId, ...(input !== undefined ? { body: input } : {}) } };
}

const inputFor = info =>
  info.bodyCode === SESSION_USER_CHANGED && info.expectedUserId ? sessionChangedInput(info) : inputOf(info);

const PROGRAMMING_ERRORS = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "EvalError", "URIError"]);

/**
 * Erro que não é de negócio: bug de JavaScript, erro do Postgres (SQLSTATE: 5 caracteres com dígito)
 * ou falha de rede/sistema (tem syscall). O sendError responde 400 para todo erro sem status,
 * então o status sozinho não separa bug de mensagem de negócio. Erro com status 4xx explícito
 * (ex.: JSON quebrado no express.json) é do cliente.
 */
export function isUnexpected(error) {
  if (!error || typeof error !== "object") return false;
  const explicit = Number(error.status ?? error.statusCode);
  if (Number.isFinite(explicit) && explicit >= 400 && explicit < 500) return false;
  if (PROGRAMMING_ERRORS.has(error.name)) return true;
  if (typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) && /\d/.test(error.code)) return true;
  return Boolean(error.syscall);
}

/** Outras contas: valores entre aspas na mensagem (ex.: o que o cliente digitou) viram "…". */
const maskQuoted = text => String(text).replace(/"[^"]*"/g, '"…"');

const textOr = (value, fallback) => (typeof value === "string" && value ? value : fallback);

function failureOf(info) {
  const { error, bodyError, status } = info;
  const message = error?.message || bodyError || `HTTP ${status}`;
  // Código do erro real; senão o que a rota respondeu no corpo (ex.: SESSION_USER_CHANGED); senão o HTTP.
  const errorCode = textOr(error?.code, textOr(info.bodyCode, `HTTP_${status}`));
  return {
    message,
    errorCode,
    ...((status >= 500 || isUnexpected(error)) && error?.stack ? { stack: String(error.stack) } : {})
  };
}

function base(info, kind, success) {
  return {
    kind,
    occurredAt: info.now.toISOString(),
    success,
    action: actionName(info.method, info.routePath, info.path),
    durationMs: info.durationMs,
    requestId: info.requestId
  };
}

function authEvent(info, action, user, success) {
  return {
    ...base(info, "auth", success),
    action,
    ...(user ? actorOf(user) : { actorType: "anonymous" }),
    ...(success ? {} : { message: info.bodyError || `HTTP ${info.status}`, errorCode: `HTTP_${info.status}` })
  };
}

export function eventForResponse(info, { tenantIds }) {
  const { method, path, status } = info;
  if (path === CLIENT_ERROR_PATH) return null;
  const user = info.endUser ?? info.startUser ?? null;

  const unexpected = status >= 500 || isUnexpected(info.error);

  if (method === "POST" && path === "/api/login" && !unexpected) {
    if (status < 400) return inOperation(info.endUser, tenantIds) ? authEvent(info, "auth.login", info.endUser, true) : null;
    if (status === 401 || status === 429) return authEvent(info, "auth.login", null, false);
    return null;
  }

  if (method === "POST" && path === "/api/logout" && status < 400) {
    return inOperation(info.startUser, tenantIds) ? authEvent(info, "auth.logout", info.startUser, true) : null;
  }

  const operation = inOperation(user, tenantIds);

  if (status < 400) {
    if (!operation || !MUTATING.has(method) || actorOf(user).actorType !== "admin") return null;
    return { ...base(info, "action", true), ...actorOf(user), ...entityOf(info.params), ...inputOf(info) };
  }

  if (!unexpected) {
    if (!operation) return null;
    return { ...base(info, "warning", false), ...actorOf(user), ...entityOf(info.params), ...inputFor(info), ...failureOf(info) };
  }

  if (!operation) {
    const failure = failureOf(info);
    return { ...base(info, "error", false), actorType: "anonymous", ...failure, message: maskQuoted(failure.message) };
  }
  return { ...base(info, "error", false), ...actorOf(user), ...entityOf(info.params), ...inputOf(info), ...failureOf(info) };
}
