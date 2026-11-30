import assert from "node:assert/strict";
import test from "node:test";
import { createSender, initGlobalview, redactInput, track } from "../src/globalview.js";

const ev = (n = 0) => ({ kind: "action", occurredAt: new Date(2026, 10, 29, 12, 0, n).toISOString(), action: `a${n}` });
const sleep = ms => new Promise(r => setTimeout(r, ms));

function recorder(handler = async () => new Response('{"accepted":1,"rejected":0}', { status: 202 })) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push([url, init]);
    return handler(url, init);
  };
  return { fetch, calls };
}

function silenceWarnings(t) {
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  return warnings;
}

test("redactInput removes sensitive keys at any depth, including arrays", () => {
  assert.deepEqual(
    redactInput({ nome: "a", password: "x", cliente: { customerCpf: "1" }, itens: [{ Authorization: "b" }] }),
    { nome: "a", password: "[removido]", cliente: { customerCpf: "[removido]" }, itens: [{ Authorization: "[removido]" }] }
  );
});

test("redactInput redacts document, documento and cnpj keys", () => {
  assert.deepEqual(redactInput({ document: "1", documento: "x", clienteCnpj: "y", name: "Ana" }), {
    document: "[removido]",
    documento: "[removido]",
    clienteCnpj: "[removido]",
    name: "Ana"
  });
});

test("redactInput redacts email keys", () => {
  assert.deepEqual(redactInput({ email: "a@b.c", ownerEmail: "d@e.f", nome: "x" }), {
    email: "[removido]",
    ownerEmail: "[removido]",
    nome: "x"
  });
});

test("redactInput handles circular references and dates", () => {
  const circular = { quando: new Date("2026-11-29T12:00:00.000Z") };
  circular.self = circular;
  assert.deepEqual(redactInput(circular), { quando: "2026-11-29T12:00:00.000Z", self: "[circular]" });
});

test("redactInput truncates inputs over 8192 bytes", () => {
  const out = redactInput({ a: "x".repeat(10_000) });
  assert.equal(out.truncated, true);
  assert.equal(out.preview.length, 8000);
});

test("sender is disabled and never calls fetch without url and key", async () => {
  const { fetch, calls } = recorder();
  const s = createSender({ fetch });
  assert.equal(s.enabled, false);
  s.track(ev());
  await s.flush();
  assert.equal(calls.length, 0);
});

test("sender sends queued events as one batch after the interval, with the bearer key", async () => {
  const { fetch, calls } = recorder();
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 40 });
  s.track(ev(1));
  s.track(ev(2));
  s.track(ev(3));
  assert.equal(calls.length, 0);
  await sleep(120);
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  assert.equal(url, "https://gv/api/ingest");
  assert.equal(init.headers.authorization, "Bearer k");
  assert.equal(JSON.parse(init.body).events.length, 3);
  await s.stop();
});

test("sender sends right away when the queue reaches maxBatch", async () => {
  const { fetch, calls } = recorder();
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 60_000, maxBatch: 50 });
  for (let i = 0; i < 50; i++) s.track(ev(i));
  await sleep(20);
  assert.equal(calls.length, 1);
  await s.stop();
});

test("sender drops the batch and warns when the request fails", async t => {
  const warnings = silenceWarnings(t);
  const { fetch } = recorder(async () => {
    throw new Error("ECONNREFUSED");
  });
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 60_000 });
  s.track(ev());
  assert.equal(await s.flush(), undefined);
  assert.ok(warnings.length > 0);
  assert.equal(s.size(), 0);
  await s.stop();
});

test("sender gives up on a request that never answers within timeoutMs", async t => {
  silenceWarnings(t);
  const fetch = (_u, init) => new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 60_000, timeoutMs: 50 });
  s.track(ev());
  const started = Date.now();
  await s.flush();
  assert.ok(Date.now() - started < 1000);
  await s.stop();
});

test("sender caps the queue at maxQueue, dropping the oldest", t => {
  silenceWarnings(t);
  const fetch = () => new Promise(() => {});
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 60_000, maxBatch: 100_000, maxQueue: 1000 });
  for (let i = 0; i < 1200; i++) s.track(ev(i));
  assert.equal(s.size(), 1000);
});

test("sender keeps one send in flight, so the cap holds while the panel hangs", async t => {
  silenceWarnings(t);
  let sends = 0;
  const fetch = (_u, init) => {
    sends++;
    return new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(new Error("abort"))));
  };
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 60_000, maxBatch: 50, maxQueue: 1000, timeoutMs: 20 });
  for (let i = 0; i < 5000; i++) s.track({ kind: "action", occurredAt: new Date().toISOString(), action: `a${i}` });
  assert.ok(s.size() <= 1000);
  await s.stop();
  assert.ok(sends <= 7, `sends = ${sends}`);
});

test("sender splits a burst of large errors into requests under 512 KB", async () => {
  const bodies = [];
  const { fetch, calls } = recorder(async (_u, init) => {
    bodies.push(Buffer.byteLength(init.body));
    return new Response("{}", { status: 202 });
  });
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 60_000, maxBatch: 100_000 });
  for (let i = 0; i < 120; i++) {
    s.track({ kind: "error", occurredAt: new Date().toISOString(), action: "x", stack: "s".repeat(8000), input: { a: "i".repeat(7000) } });
  }
  await s.flush();
  assert.ok(bodies.length > 1);
  assert.ok(Math.max(...bodies) < 512 * 1024);
  assert.equal(calls.length, bodies.length);
});

test("sender redacts input and fills environment and appVersion", async () => {
  const { fetch, calls } = recorder();
  const s = createSender({ url: "https://gv/", key: "k", fetch, intervalMs: 60_000, environment: "production", appVersion: "abc" });
  s.track({ ...ev(), input: { password: "x", lotId: 390 } });
  await s.flush();
  const sent = JSON.parse(calls[0][1].body).events[0];
  assert.equal(calls[0][0], "https://gv/api/ingest");
  assert.equal(sent.environment, "production");
  assert.equal(sent.appVersion, "abc");
  assert.deepEqual(sent.input, { password: "[removido]", lotId: 390 });
  await s.stop();
});

test("sender cuts message to 2000 and stack to 8000 characters", async () => {
  const { fetch, calls } = recorder();
  const s = createSender({ url: "https://gv", key: "k", fetch, intervalMs: 60_000 });
  s.track({ kind: "error", occurredAt: new Date().toISOString(), message: "m".repeat(5000), stack: "s".repeat(9000) });
  await s.flush();
  const sent = JSON.parse(calls[0][1].body).events[0];
  assert.equal(sent.message.length, 2000);
  assert.equal(sent.stack.length, 8000);
  await s.stop();
});

test("track never throws, even when the sender does", () => {
  initGlobalview({
    enabled: true,
    track() {
      throw new Error("quebrou");
    },
    flush: async () => {},
    stop: async () => {},
    size: () => 0
  });
  assert.doesNotThrow(() => track(ev()));
  initGlobalview(undefined);
});
