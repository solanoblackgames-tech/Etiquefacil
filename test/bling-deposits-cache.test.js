import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createBlingDepositsCache } from "../src/bling-deposits-cache.js";

const GERAL = [{ id: 1, descricao: "Geral" }];
const OUTLET = [{ id: 2, descricao: "Outlet" }];
const failure = (message, status) => Object.assign(new Error(message), { status });

function setup() {
  let now = Date.parse("2026-12-26T12:00:00Z");
  const cache = createBlingDepositsCache({ now: () => now });
  const calls = [];
  const load = (result) => async () => {
    calls.push(result);
    if (result instanceof Error) throw result;
    return result;
  };
  return { cache, calls, load, advance: (minutes) => { now += minutes * 60_000; } };
}

test("deposits: Bling is asked once every 10 minutes per user and account", async () => {
  const { cache, calls, load, advance } = setup();
  assert.deepEqual(await cache.get("u1", "principal", load(GERAL)), GERAL);
  advance(9);
  assert.deepEqual(await cache.get("u1", "principal", load(OUTLET)), GERAL);
  assert.equal(calls.length, 1);
  assert.deepEqual(await cache.get("u1", "ecommerce", load(OUTLET)), OUTLET);
  assert.deepEqual(await cache.get("u2", "principal", load(OUTLET)), OUTLET);
  advance(2);
  assert.deepEqual(await cache.get("u1", "principal", load(OUTLET)), OUTLET);
});

test("deposits: simultaneous screens share one request", async () => {
  const { cache, calls, load } = setup();
  await Promise.all([cache.get("u1", "principal", load(GERAL)), cache.get("u1", "principal", load(GERAL))]);
  assert.equal(calls.length, 1);
});

test("deposits: the refresh button asks Bling again", async () => {
  const { cache, load } = setup();
  await cache.get("u1", "principal", load(GERAL));
  assert.deepEqual(await cache.get("u1", "principal", load(OUTLET), { refresh: true }), OUTLET);
});

test("deposits: rate limit or Bling outage shows the last good list", async () => {
  const { cache, load, advance } = setup();
  await cache.get("u1", "principal", load(GERAL));
  advance(60);
  assert.deepEqual(await cache.get("u1", "principal", load(failure("limite", 429))), GERAL);
  assert.deepEqual(await cache.get("u1", "principal", load(failure("fora do ar", 503)), { refresh: true }), GERAL);
});

test("deposits: without a saved list, or with a refused authorization, the error is shown", async () => {
  const { cache, load, advance } = setup();
  await assert.rejects(cache.get("u1", "principal", load(failure("limite", 429))), { status: 429 });
  await cache.get("u1", "principal", load(GERAL));
  advance(60);
  await assert.rejects(cache.get("u1", "principal", load(failure("Invalid refresh token", 400))), /Invalid refresh token/);
});

test("deposits: changing the connected Bling account discards the old list, even one still loading", async () => {
  const { cache, load } = setup();
  await cache.get("u1", "principal", load(GERAL));
  cache.forget("u1", "principal");
  assert.deepEqual(await cache.get("u1", "principal", load(OUTLET)), OUTLET);

  let finish;
  const slow = cache.get("u2", "principal", () => new Promise((resolve) => { finish = resolve; }));
  cache.forget("u2", "principal");
  finish(GERAL);
  await slow;
  assert.deepEqual(await cache.get("u2", "principal", load(OUTLET)), OUTLET);
});

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const between = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const code = [
  between("function isBlingAuthorizationRequired(", "async function loadBlingDeposits("),
  between("async function loadBlingDeposits(", "function renderDepositSelects("),
  between("function renderTriageDepositChoices(", "function renderTriageDiagnosisRuleList("),
  between("function renderTriageOriginDepositSelect(", "function renderTriageDepositChoices(")
].join("\n");

async function screen(apiResult) {
  const elements = { "#transferLotForm": {}, "#transferMessage": { style: {}, textContent: "" }, "#triageDepositChoices": { innerHTML: "" } };
  const urls = [];
  const context = vm.createContext({
    state: { blingDeposits: [], blingDepositsLoaded: false, blingDepositsError: "" },
    $: (selector) => elements[selector],
    escapeHtml: String,
    renderDepositSelects() {},
    triageAvailableDepositNames: () => context.state.blingDeposits.map((deposit) => deposit.descricao),
    api: async (url) => {
      urls.push(url);
      if (apiResult instanceof Error) throw apiResult;
      return apiResult;
    }
  });
  vm.runInContext(code, context);
  await context.loadBlingDeposits();
  context.renderTriageDepositChoices({});
  const origin = { innerHTML: "" };
  context.renderTriageOriginDepositSelect({ elements: { defaultOriginDeposit: origin } }, {});
  await context.loadBlingDeposits({ force: true });
  return { transfer: elements["#transferMessage"].textContent, triage: elements["#triageDepositChoices"].innerHTML, origin: origin.innerHTML, urls };
}

test("screen: a rate limit never asks the user to authorize Bling", async () => {
  const limited = await screen(failure("Limite de requisicoes do Bling atingido (429). A sincronizacao sera tentada novamente pela fila.", 429));
  for (const text of [limited.transfer, limited.triage]) {
    assert.match(text, /limite de consultas/i);
    assert.match(text, /nao precisa autorizar/i);
    assert.doesNotMatch(text, /Autorize o Bling/);
  }
  assert.doesNotMatch(limited.origin, /Autorize/);
});

test("screen: other temporary failures show only their own message", async () => {
  const down = await screen(failure("Banco de dados ocupado no momento.", 503));
  assert.equal(down.transfer, "Banco de dados ocupado no momento.");
  assert.doesNotMatch(down.triage + down.origin, /Autorize/);
});

test("screen: a missing authorization still tells the user where to authorize", async () => {
  const error = Object.assign(failure("Autorize a integracao Bling na aba Perfil antes de enviar dados.", 400), { code: "BLING_AUTHORIZATION_REQUIRED" });
  const missing = await screen(error);
  assert.match(missing.transfer, /Autorize o Bling em Perfil > Integre ao Bling/);
  assert.match(missing.triage, /Autorize o Bling em Perfil > Integre ao Bling/);
  assert.match(missing.origin, /Autorize o Bling/);
});

test("screen: refresh button bypasses the saved list", async () => {
  const { urls } = await screen({ deposits: GERAL });
  assert.deepEqual(urls, ["/api/bling/deposits", "/api/bling/deposits?refresh=1"]);
});
