import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import multer from "multer";
import { initGlobalview } from "../src/globalview.js";
import { clientErrorRoute, noteApiError, observeApi, processHandlers } from "../src/globalview-express.js";

const OP = "6965ee24-6106-4d8e-a3a4-2273d51b2cd1";
const tenantIds = [OP];
const admin = { id: "u1", tenantId: OP, role: "account_admin", name: "Matheus" };
const other = { id: "u9", tenantId: "outra", role: "owner", name: "Cliente" };

function capture() {
  const events = [];
  initGlobalview({ enabled: true, track: e => events.push(e), flush: async () => {}, stop: async () => {}, size: () => events.length });
  return events;
}

/** App mínimo: sessão falsa com `user`, o observador em /api e as rotas do teste. */
async function start(t, user, routes) {
  const app = express();
  app.use(express.json({ limit: "8mb" }));
  app.use((req, _res, next) => {
    req.session = { user };
    next();
  });
  app.use("/api", observeApi({ tenantIds }));
  clientErrorRoute(app, { tenantIds });
  routes(app);
  const server = app.listen(0);
  await new Promise(r => server.once("listening", r));
  t.after(() => new Promise(r => server.close(r)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function waitFor(check, ms = 1000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise(r => setTimeout(r, 5));
  }
}

const settle = () => new Promise(r => setTimeout(r, 50));

test("turns a sendError 500 into one error event with the real message", async t => {
  const events = capture();
  const url = await start(t, admin, app => {
    app.post("/api/lots/:lotId/fechar", async (_req, res) => {
      await Promise.resolve();
      noteApiError(new Error("falhou no banco"));
      res.status(500).json({ error: "Erro interno do servidor." });
    });
  });
  await fetch(`${url}/api/lots/9/fechar`, { method: "POST" });
  await waitFor(() => events.length === 1);
  await settle();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "error");
  assert.equal(events[0].message, "falhou no banco");
  assert.equal(events[0].action, "POST /api/lots/:lotId/fechar");
  assert.equal(events[0].entityId, "9");
  assert.equal(events[0].actorId, "u1");
});

test("keeps the response body that the route sent", async t => {
  const events = capture();
  const url = await start(t, admin, app => {
    app.post("/api/scan", (_req, res) => res.status(409).json({ error: "Pallet já bipado", code: "X" }));
  });
  const res = await fetch(`${url}/api/scan`, { method: "POST" });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "Pallet já bipado", code: "X" });
  await waitFor(() => events.length === 1);
  assert.equal(events[0].message, "Pallet já bipado");
  assert.equal(events[0].kind, "warning");
});

test("logout keeps the actor after the session is destroyed", async t => {
  const events = capture();
  const url = await start(t, admin, app => {
    app.post("/api/logout", (req, res) => {
      req.session.user = null;
      res.json({ ok: true });
    });
  });
  await fetch(`${url}/api/logout`, { method: "POST" });
  await waitFor(() => events.length === 1);
  assert.equal(events[0].kind, "auth");
  assert.equal(events[0].action, "auth.logout");
  assert.equal(events[0].actorId, "u1");
});

test("noteApiError outside a request does nothing", () => {
  const events = capture();
  assert.doesNotThrow(() => noteApiError(new Error("x")));
  assert.equal(events.length, 0);
});

test("a throwing observer never breaks the route", async t => {
  initGlobalview({
    enabled: true,
    track() {
      throw new Error("quebrou");
    },
    flush: async () => {},
    stop: async () => {},
    size: () => 0
  });
  const url = await start(t, admin, app => {
    app.post("/api/ok", (_req, res) => res.json({ ok: true }));
  });
  const res = await fetch(`${url}/api/ok`, { method: "POST" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("multipart uploads send only text fields", async t => {
  const events = capture();
  const url = await start(t, admin, app => {
    app.post("/api/upload", multer().single("file"), (_req, res) => res.json({ ok: true }));
  });
  const form = new FormData();
  form.append("nota", "a");
  form.append("file", new Blob(["conteudo do arquivo"]), "planilha.xlsx");
  await fetch(`${url}/api/upload`, { method: "POST", body: form });
  await waitFor(() => events.length === 1);
  // o multer cria req.body sem protótipo; o que importa são os campos
  assert.deepEqual({ ...events[0].input }, { nota: "a" });
});

test("client errors are relayed and always answered with 204", async t => {
  const events = capture();
  const url = await start(t, admin, () => {});
  const res = await fetch(`${url}/api/gv/client-error`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "x is undefined", stack: "at y", url: "https://etq/triagem/12?tab=1" })
  });
  assert.equal(res.status, 204);
  await waitFor(() => events.length === 1);
  await settle();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "error");
  assert.equal(events[0].source, "browser");
  assert.equal(events[0].action, "browser /triagem/12");
  assert.equal(events[0].message, "x is undefined");
  assert.equal(events[0].actorId, "u1");
});

test("client errors: at most 30 per minute from the same IP", async t => {
  const events = capture();
  const url = await start(t, admin, () => {});
  for (let i = 0; i < 31; i++) {
    const res = await fetch(`${url}/api/gv/client-error`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: `e${i}` })
    });
    assert.equal(res.status, 204);
  }
  await waitFor(() => events.length >= 30);
  await settle();
  assert.equal(events.length, 30);
});

test("client errors over 16 KB are ignored even after the global JSON parser", async t => {
  const events = capture();
  const url = await start(t, admin, () => {});
  const res = await fetch(`${url}/api/gv/client-error`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "m".repeat(20_000) })
  });
  assert.equal(res.status, 204);
  await settle();
  assert.equal(events.length, 0);
});

test("client errors from another account are anonymous", async t => {
  const events = capture();
  const url = await start(t, other, () => {});
  await fetch(`${url}/api/gv/client-error`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "boom" })
  });
  await waitFor(() => events.length === 1);
  assert.equal(events[0].actorType, "anonymous");
  assert.equal("actorName" in events[0], false);
  assert.equal("actorId" in events[0], false);
});

test("an unhandled rejection is sent, then the process exits with code 1", async t => {
  const events = capture();
  const exits = [];
  const remove = processHandlers(code => exits.push(code));
  // O node:test também escuta unhandledRejection; chama-se só o handler registrado aqui.
  const handler = process.listeners("unhandledRejection").at(-1);
  remove();
  assert.equal(process.listeners("unhandledRejection").includes(handler), false);
  t.mock.method(console, "error", () => {});
  handler(new Error("promessa esquecida"), Promise.resolve());
  await waitFor(() => exits.length === 1);
  assert.deepEqual(exits, [1]);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "error");
  assert.equal(events[0].actorType, "system");
  assert.equal(events[0].action, "process.unhandledRejection");
  assert.equal(events[0].message, "promessa esquecida");
});
