/**
 * Decide se uma resposta da API vira evento do globalview, e qual.
 * Função pura: recebe o que aconteceu na requisição e devolve o evento ou null.
 *
 * - Conta da operação (e o back office): ações dos admins, falhas de todos, login/logout.
 * - Outras contas e requisições sem login: só falhas 5xx, sem dados do cliente.
 */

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

function failureOf(info) {
  const { error, bodyError, status } = info;
  const message = error?.message || bodyError || `HTTP ${status}`;
  const errorCode = typeof error?.code === "string" && error.code ? error.code : `HTTP_${status}`;
  return {
    message,
    errorCode,
    ...(status >= 500 && error?.stack ? { stack: String(error.stack) } : {})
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

  if (method === "POST" && path === "/api/login" && status < 500) {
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

  if (status < 500) {
    if (!operation) return null;
    return { ...base(info, "warning", false), ...actorOf(user), ...entityOf(info.params), ...inputOf(info), ...failureOf(info) };
  }

  if (!operation) {
    return { ...base(info, "error", false), actorType: "anonymous", ...failureOf(info) };
  }
  return { ...base(info, "error", false), ...actorOf(user), ...entityOf(info.params), ...inputOf(info), ...failureOf(info) };
}
