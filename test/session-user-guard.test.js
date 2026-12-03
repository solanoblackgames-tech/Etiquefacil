import assert from "node:assert/strict";
import test from "node:test";
import { SESSION_USER_CHANGED, sessionUserGuard, sessionUserMismatch } from "../src/session-user-guard.js";

function fakeReq({ header, sessionUser }) {
  const headers = header === undefined ? {} : { "x-expected-user": header };
  return { headers, get: (name) => headers[String(name).toLowerCase()], session: sessionUser ? { user: sessionUser } : {} };
}

function runGuard(req) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  let nextCalled = false;
  sessionUserGuard()(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
}

test("recusa quando a tela mostra um usuario e o login da sessao e de outro", () => {
  const { res, nextCalled } = runGuard(fakeReq({ header: "operador-a", sessionUser: { id: "operador-b", name: "Operador B" } }));
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, SESSION_USER_CHANGED);
  assert.match(res.body.error, /Operador B/);
});

test("segue quando a tela e o login sao o mesmo usuario", () => {
  const { nextCalled } = runGuard(fakeReq({ header: "operador-a", sessionUser: { id: "operador-a" } }));
  assert.equal(nextCalled, true);
});

test("segue sem o cabecalho (telas antigas, etiquetas, TV)", () => {
  const { nextCalled } = runGuard(fakeReq({ sessionUser: { id: "operador-a" } }));
  assert.equal(nextCalled, true);
});

test("segue sem login: o requireAuth e quem responde 401", () => {
  assert.equal(sessionUserMismatch(fakeReq({ header: "operador-a" })), false);
});
