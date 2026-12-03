import assert from "node:assert/strict";
import test from "node:test";
import { actionName, eventForResponse } from "../src/globalview-events.js";

const OP = "6965ee24-6106-4d8e-a3a4-2273d51b2cd1";
const opts = { tenantIds: [OP] };
const admin = { id: "u1", tenantId: OP, role: "account_admin", name: "Matheus" };
const oper = { id: "u2", tenantId: OP, role: "operator", name: "Rebeca" };
const other = { id: "u9", tenantId: "outra", role: "owner", name: "Cliente" };
const back = { id: "backoffice-admin", tenantId: "backoffice", role: "admin", name: "Back Office" };
const now = new Date("2026-11-29T15:00:00.000Z");

function info(over = {}) {
  return {
    method: "POST",
    path: "/api/lots/77/items",
    routePath: "/api/lots/:lotId/items",
    status: 200,
    startUser: null,
    endUser: null,
    params: { lotId: "77" },
    body: { qty: 2 },
    contentLength: 20,
    error: null,
    bodyError: null,
    durationMs: 12,
    requestId: "req-1",
    now,
    ...over
  };
}

const absent = (ev, ...keys) => keys.forEach(k => assert.equal(k in ev, false, `${k} should be absent`));

test("admin mutation becomes an action with the record", () => {
  const ev = eventForResponse(info({ startUser: admin, endUser: admin }), opts);
  assert.deepEqual(ev, {
    kind: "action",
    occurredAt: "2026-11-29T15:00:00.000Z",
    success: true,
    actorType: "admin",
    actorId: "u1",
    actorName: "Matheus",
    action: "POST /api/lots/:lotId/items",
    entityType: "lote",
    entityId: "77",
    input: { qty: 2 },
    durationMs: 12,
    requestId: "req-1"
  });
});

test("back office admin counts as the operation", () => {
  const ev = eventForResponse(info({ startUser: back, endUser: back }), opts);
  assert.equal(ev.kind, "action");
  assert.equal(ev.actorId, "backoffice-admin");
  assert.equal(ev.actorType, "admin");
});

test("owner without a role is an admin, user with a parent and no role is an operator", () => {
  const owner = { id: "u3", tenantId: OP, name: "Lucas" };
  assert.equal(eventForResponse(info({ endUser: owner }), opts).actorType, "admin");
  const child = { id: "u4", tenantId: OP, parentUserId: "u3", name: "Op" };
  assert.equal(eventForResponse(info({ endUser: child }), opts), null);
});

test("operator success and GET success send nothing", () => {
  assert.equal(eventForResponse(info({ endUser: oper }), opts), null);
  assert.equal(eventForResponse(info({ method: "GET", endUser: admin }), opts), null);
});

test("operator failure is a warning", () => {
  const ev = eventForResponse(info({ endUser: oper, status: 409, bodyError: "Pallet já bipado" }), opts);
  assert.equal(ev.kind, "warning");
  assert.equal(ev.success, false);
  assert.equal(ev.actorType, "operator");
  assert.equal(ev.actorId, "u2");
  assert.equal(ev.message, "Pallet já bipado");
  assert.equal(ev.errorCode, "HTTP_409");
  assert.deepEqual(ev.input, { qty: 2 });
});

test("one event per failed request", () => {
  const ev = eventForResponse(info({ endUser: admin, status: 400, bodyError: "Informe o lote." }), opts);
  assert.equal(Array.isArray(ev), false);
  assert.equal(ev.kind, "warning");
});

test("failed GET has no input", () => {
  const ev = eventForResponse(info({ method: "GET", endUser: admin, status: 404, bodyError: "Produto não encontrado.", body: {} }), opts);
  assert.equal(ev.kind, "warning");
  absent(ev, "input");
});

test("server failure keeps the real error", () => {
  const error = Object.assign(new Error("relation x does not exist"), { code: "42P01" });
  const ev = eventForResponse(info({ endUser: admin, status: 500, error, bodyError: "Erro interno do servidor." }), opts);
  assert.equal(ev.kind, "error");
  assert.equal(ev.message, "relation x does not exist");
  assert.equal(ev.errorCode, "42P01");
  assert.match(ev.stack, /relation x/);
  assert.equal(ev.actorId, "u1");
  assert.equal(ev.entityId, "77");
});

test("numeric error codes fall back to the HTTP status", () => {
  const error = Object.assign(new Error("x"), { code: 7 });
  assert.equal(eventForResponse(info({ endUser: admin, status: 500, error }), opts).errorCode, "HTTP_500");
});

test("other account: only 5xx, without customer data", () => {
  assert.equal(eventForResponse(info({ endUser: other, status: 400, bodyError: "x" }), opts), null);
  assert.equal(eventForResponse(info({ endUser: other, status: 200 }), opts), null);
  const ev = eventForResponse(info({ endUser: other, status: 500, params: { lotId: "5" }, body: { a: 1 }, error: new Error("quebrou") }), opts);
  assert.equal(ev.kind, "error");
  assert.equal(ev.actorType, "anonymous");
  assert.equal(ev.message, "quebrou");
  assert.equal(ev.action, "POST /api/lots/:lotId/items");
  absent(ev, "actorId", "actorName", "input", "entityType", "entityId");
});

test("anonymous 4xx sends nothing, anonymous 5xx is an error", () => {
  assert.equal(eventForResponse(info({ method: "GET", status: 401, bodyError: "Faça login para continuar." }), opts), null);
  const ev = eventForResponse(info({ method: "GET", status: 503, bodyError: "Banco de dados ocupado no momento." }), opts);
  assert.equal(ev.kind, "error");
  assert.equal(ev.actorType, "anonymous");
  assert.equal(ev.message, "Banco de dados ocupado no momento.");
});

test("login success, failure and lockout", () => {
  const login = over => info({ path: "/api/login", routePath: "/api/login", params: {}, body: { email: "a@b.c", password: "x" }, ...over });
  assert.deepEqual(
    (({ kind, action, success, actorId, actorType }) => ({ kind, action, success, actorId, actorType }))(eventForResponse(login({ endUser: admin }), opts)),
    { kind: "auth", action: "auth.login", success: true, actorId: "u1", actorType: "admin" }
  );
  const failed = eventForResponse(login({ status: 401, bodyError: "Login ou senha inválidos." }), opts);
  assert.equal(failed.kind, "auth");
  assert.equal(failed.success, false);
  assert.equal(failed.actorType, "anonymous");
  assert.equal(failed.errorCode, "HTTP_401");
  assert.equal(failed.message, "Login ou senha inválidos.");
  absent(failed, "input", "actorId");
  assert.equal(eventForResponse(login({ status: 429, bodyError: "Muitas tentativas" }), opts).errorCode, "HTTP_429");
  assert.equal(eventForResponse(login({ endUser: other }), opts), null);
  assert.equal(eventForResponse(login({ status: 500, error: new Error("db") }), opts).kind, "error");
});

test("logout uses the user from the start of the request", () => {
  const ev = eventForResponse(info({ path: "/api/logout", routePath: "/api/logout", params: {}, body: {}, startUser: admin, endUser: null }), opts);
  assert.equal(ev.kind, "auth");
  assert.equal(ev.action, "auth.logout");
  assert.equal(ev.actorId, "u1");
  assert.equal(ev.success, true);
  assert.equal(eventForResponse(info({ path: "/api/logout", routePath: "/api/logout", startUser: other }), opts), null);
});

test("big bodies are not sent", () => {
  const ev = eventForResponse(info({ endUser: admin, contentLength: 70000 }), opts);
  assert.deepEqual(ev.input, { omitted: "corpo grande", bytes: 70000 });
});

test("action name without a matched route hides ids", () => {
  assert.equal(actionName("GET", null, "/api/lots/123/x7/itens"), "GET /api/lots/:id/:id/itens");
  assert.equal(actionName("POST", "/api/lots/:lotId", "/api/lots/9"), "POST /api/lots/:lotId");
});

test("record comes from the first known route param", () => {
  const ev = eventForResponse(info({ endUser: admin, params: { userId: "u5", transferLotId: "T1" } }), opts);
  assert.equal(ev.entityType, "lote_transferencia");
  assert.equal(ev.entityId, "T1");
  absent(eventForResponse(info({ endUser: admin, params: {} }), opts), "entityType", "entityId");
});

test("client error route is ignored", () => {
  assert.equal(eventForResponse(info({ path: "/api/gv/client-error", endUser: admin, status: 500 }), opts), null);
});

// Revisão final #1: o Etiquefacil responde 400 para qualquer erro sem status; bugs reais não podem virar "aviso".
test("review #1: an unexpected error is an error with stack whatever the status", () => {
  const ev = eventForResponse(info({ endUser: admin, status: 400, error: new TypeError("Cannot read properties of undefined") }), opts);
  assert.equal(ev.kind, "error");
  assert.match(ev.stack, /Cannot read properties/);
  assert.equal(ev.actorId, "u1");
  const pg = Object.assign(new Error('relation "lots_x" does not exist'), { code: "42P01" });
  assert.equal(eventForResponse(info({ endUser: oper, status: 400, error: pg }), opts).kind, "error");
  const down = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED", syscall: "connect" });
  assert.equal(eventForResponse(info({ status: 400, error: down }), opts).kind, "error");
});

test("review #1: business errors and client errors with an explicit 4xx stay warnings", () => {
  assert.equal(eventForResponse(info({ endUser: admin, status: 400, error: new Error("Informe o lote.") }), opts).kind, "warning");
  const coded = Object.assign(new Error("Confirme a duplicidade."), { code: "duplicate_requires_confirmation" });
  assert.equal(eventForResponse(info({ endUser: admin, status: 400, error: coded }), opts).kind, "warning");
  const parse = Object.assign(new SyntaxError("Unexpected token } in JSON"), { status: 400, type: "entity.parse.failed" });
  assert.equal(eventForResponse(info({ endUser: admin, status: 400, error: parse }), opts).kind, "warning");
});

test("review #1: other accounts' unexpected errors are sent anonymously with quoted values masked", () => {
  const pg = Object.assign(new Error('invalid input syntax for type uuid: "lote-do-cliente-42"'), { code: "22P02" });
  const ev = eventForResponse(info({ endUser: other, status: 400, error: pg, params: { lotId: "5" } }), opts);
  assert.equal(ev.kind, "error");
  assert.equal(ev.actorType, "anonymous");
  assert.equal(ev.message, 'invalid input syntax for type uuid: "…"');
  assert.equal(ev.errorCode, "22P02");
  absent(ev, "actorId", "actorName", "input", "entityType", "entityId");
  assert.equal(eventForResponse(info({ endUser: other, status: 400, error: new Error("Informe o lote.") }), opts), null);
});

test("the code in the response body becomes the errorCode", () => {
  const ev = eventForResponse(
    info({ startUser: oper, endUser: oper, status: 409, bodyError: "Confira os dados", bodyCode: "review_required_before_print" }),
    opts
  );
  assert.equal(ev.errorCode, "review_required_before_print");
});

test("login changed in another tab: the user the screen showed goes in the input", () => {
  const ev = eventForResponse(
    info({
      startUser: oper,
      endUser: oper,
      status: 409,
      params: {},
      routePath: null,
      path: "/api/transfer-lots/t1/scan",
      body: { code: "ABC123" },
      bodyError: "Esta tela estava aberta com outro usuario.",
      bodyCode: "SESSION_USER_CHANGED",
      expectedUserId: "u7"
    }),
    opts
  );
  assert.equal(ev.kind, "warning");
  assert.equal(ev.actorId, "u2");
  assert.equal(ev.errorCode, "SESSION_USER_CHANGED");
  assert.deepEqual(ev.input, { expectedUserId: "u7", body: { code: "ABC123" } });
});

test("the expected user header alone does not change the input", () => {
  const ev = eventForResponse(info({ startUser: oper, endUser: oper, status: 409, bodyError: "x", expectedUserId: "u2" }), opts);
  assert.deepEqual(ev.input, { qty: 2 });
});
