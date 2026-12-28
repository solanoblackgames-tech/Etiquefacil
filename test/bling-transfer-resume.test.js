import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { runStockTransferJob, syncTransferLotToBling } from "../src/bag-dispatch.js";
import { BlingTransferUnconfirmedError, syncBlingStockTransfers } from "../src/bling-api.js";

// ETIQUEFACIL_TEST_DATABASE_URL (banco local descartavel) roda os mesmos cenarios no Postgres.
const TEST_DATABASE_URL = process.env.ETIQUEFACIL_TEST_DATABASE_URL || "";
if (TEST_DATABASE_URL && !["localhost", "127.0.0.1"].includes(new URL(TEST_DATABASE_URL).hostname)) {
  throw new Error("ETIQUEFACIL_TEST_DATABASE_URL precisa apontar para um banco local.");
}

const PAST = "2026-07-03T00:00:00.000Z";
const ITEMS = ["A", "B", "C"].map((sku) => ({ id: `i-${sku}`, sku, quantidade: 2 }));

// Bling falso: guarda o saldo por deposito e falha no movimento pedido (contado a partir de 1).
function fakeBling(t) {
  const bling = { saldo: {}, posts: 0, failAt: 0, failure: null };
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/depositos")) return Response.json({ data: [{ id: 1, descricao: "Geral" }, { id: 2, descricao: "SOLDIM MATRIZ" }] });
    if (pathname.endsWith("/produtos")) return Response.json({ data: [{ id: searchParams.get("codigos[]").charCodeAt(0), codigo: searchParams.get("codigos[]") }] });
    const body = JSON.parse(options.body);
    bling.posts++;
    const registra = () => {
      const key = `${body.produto.id}@${body.deposito.id}`;
      bling.saldo[key] = (bling.saldo[key] || 0) + (body.operacao === "S" ? -1 : 1) * Number(body.quantidade);
    };
    if (bling.posts === bling.failAt) return bling.failure(registra);
    registra();
    return Response.json({ data: { id: bling.posts } }, { status: 201 });
  });
  return bling;
}

const MOVED_ONCE = { "65@1": -2, "65@2": 2, "66@1": -2, "66@2": 2, "67@1": -2, "67@2": 2 };
let account = 0;

async function withQueue(t, run) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-transfer-resume-"));
  process.chdir(tempDir);
  if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
  else delete process.env.DATABASE_URL;
  try {
    const url = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    url.search = `?test=resume-${++account}`;
    const store = await import(url.href);
    await store.writeDb({ users: [{ id: "user-1", name: "u", email: "u@example.com", passwordHash: "x", createdAt: PAST }], lots: [], products: [], rzItems: [], scans: [], labels: [], blingIntegrations: [], blingSyncJobs: [] });
    const enqueue = (items = ITEMS) => store.enqueueBlingSyncJob({
      userId: "user-1", lotId: null, productId: "transfer:lot-1:all", sku: "TRANSFER-lot-1-all", type: "stock_transfer",
      payload: { transferLotId: "lot-1", items, depositoOrigemName: "Geral", depositoDestinoName: "SOLDIM MATRIZ", observacao: "teste", markLotSynced: false }
    });
    const readJob = async () => (await store.readDb()).blingSyncJobs[0];
    const integration = { accessToken: "t", userId: `resume-${account}` };
    const runJob = async () => {
      const job = await readJob();
      try {
        await runStockTransferJob({ job, integration }, { syncBlingStockTransfers, saveIntegration: async () => {}, saveStockTransferProgress: store.saveStockTransferProgress });
        await store.markBlingSyncJobSucceeded(job.id);
      } catch (error) {
        await store.markBlingSyncJobFailed(job.id, error.message, { stop: error instanceof BlingTransferUnconfirmedError });
      }
    };
    await run({ store, bling: fakeBling(t), enqueue, readJob, runJob });
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

test("retry after a refusal continues from the movement that failed", async (t) => {
  await withQueue(t, async ({ store, bling, enqueue, readJob, runJob }) => {
    await enqueue();
    // para entre a saida e a entrada do segundo item
    Object.assign(bling, { failAt: 4, failure: () => Response.json({ error: { description: "limite" } }, { status: 400 }) });
    await runJob();
    const failed = await readJob();
    assert.equal(failed.status, "failed");
    assert.deepEqual(failed.payload.progresso, { feitos: 3, enviando: false });
    assert.equal(await store.hasStartedStockTransfer("lot-1"), true);

    // aceitar de novo pela tela nao pode zerar o andamento
    await enqueue();
    assert.deepEqual((await readJob()).payload.progresso, { feitos: 3, enviando: false });

    await runJob();
    assert.deepEqual(bling.saldo, MOVED_ONCE);
    assert.equal(await readJob(), undefined);
  });
});

test("a movement without a clear answer stops the job and is never repeated alone", async (t) => {
  await withQueue(t, async ({ store, bling, enqueue, readJob, runJob }) => {
    await enqueue();
    // o Bling registra e a resposta se perde
    Object.assign(bling, { failAt: 3, failure: (registra) => { registra(); throw new Error("rede caiu"); } });
    await runJob();
    const stopped = await readJob();
    assert.equal(stopped.status, "stopped");
    assert.match(stopped.errorMessage, /nao confirmou a saida da origem do SKU B/);

    // reconectar o Bling devolve o item para a fila: continua parando sem mover nada
    await store.resumeUserBlingSyncJobs("user-1");
    const posts = bling.posts;
    await runJob();
    assert.equal(bling.posts, posts);
    assert.equal((await readJob()).status, "stopped");
  });
});

test("restart in the middle of a movement also asks for a check", async (t) => {
  await withQueue(t, async ({ store, bling, enqueue, readJob, runJob }) => {
    const job = await enqueue();
    await store.saveStockTransferProgress(job.id, { feitos: 1, enviando: true });
    await runJob();
    assert.equal(bling.posts, 0);
    assert.equal((await readJob()).status, "stopped");
  });
});

test("a refusal before any movement does not count as started", async (t) => {
  await withQueue(t, async ({ store, bling, enqueue, runJob, readJob }) => {
    await enqueue();
    Object.assign(bling, { failAt: 1, failure: () => Response.json({ error: { description: "recusado" } }, { status: 400 }) });
    await runJob();
    assert.equal(await store.hasStartedStockTransfer("lot-1"), false);
    await enqueue(ITEMS.slice(0, 1));
    assert.equal((await readJob()).payload.items.length, 1);
  });
});

test("direct send keeps its progress when it falls back to the queue, and is refused while the rest is queued", async (t) => {
  const bling = fakeBling(t);
  const queued = [];
  const lot = { id: "lot-9", name: "L9", depositoOrigem: "Geral", depositoDestino: "SOLDIM MATRIZ", items: ITEMS };
  const deps = {
    getRequiredBlingCredentials: async () => ({ accessToken: "t", userId: "resume-direct" }),
    syncBlingStockTransfers, saveIntegration: async () => {}, markTransferLotSynced: async () => ({}),
    enqueueStockTransferSync: async (args) => { queued.push(args); },
    transferItemsForBling: (value) => value.items,
    hasStartedStockTransfer: async () => queued.length > 0
  };
  Object.assign(bling, { failAt: 4, failure: () => Response.json({ error: { description: "recusado" } }, { status: 400 }) });
  assert.equal((await syncTransferLotToBling({ userId: "user-1", lot, user: null }, deps)).status, 202);
  assert.deepEqual(queued[0].progresso, { feitos: 3, enviando: false });
  assert.equal((await syncTransferLotToBling({ userId: "user-1", lot, user: null }, deps)).status, 409);
  assert.equal(bling.posts, 4);
});
