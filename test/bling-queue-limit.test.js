import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// ETIQUEFACIL_TEST_DATABASE_URL (banco local descartavel) roda os mesmos cenarios no Postgres.
const TEST_DATABASE_URL = process.env.ETIQUEFACIL_TEST_DATABASE_URL || "";
if (TEST_DATABASE_URL && !["localhost", "127.0.0.1"].includes(new URL(TEST_DATABASE_URL).hostname)) {
  throw new Error("ETIQUEFACIL_TEST_DATABASE_URL precisa apontar para um banco local.");
}

const RATE_LIMIT = "Limite de requisicoes do Bling atingido (429). A sincronizacao sera tentada novamente pela fila.";
const INACTIVE = "A empresa vinculada ao token está inativa";
const PAST = "2026-07-03T00:00:00.000Z";
const FAR = "2099-01-01T00:00:00.000Z";

function baseDb(jobs = []) {
  const user = (id) => ({ id, name: id, email: `${id}@example.com`, passwordHash: "x", createdAt: PAST });
  const lot = (id, userId) => ({ id, userId, nomeArquivo: id, percentualArremate: 20, fornecedor: "Fornecedor", prefixoSku: "SKU", proximoSequencialSku: 1, createdAt: PAST });
  const product = (id, lotId) => ({
    id, lotId, codigoMl: `ML-${id}`, sku: `SKU-${id}`, descricao: "Produto", valorUnit: 10, precoCusto: 2, qtdTotal: 1, origem: "planilha", createdAt: PAST
  });
  return {
    users: [user("user-1"), user("user-2")],
    lots: [lot("lot-1", "user-1"), lot("lot-2", "user-2")],
    products: [product("p1", "lot-1"), product("p2", "lot-1"), product("p3", "lot-2")],
    rzItems: [], scans: [], labels: [], blingIntegrations: [],
    blingSyncJobs: jobs.map(job)
  };
}

function job(overrides) {
  return {
    id: "job-1", userId: "user-1", lotId: "lot-1", productId: "p1", sku: "SKU-p1", type: "stock_entry", status: "failed", attempts: 0,
    payload: { item: { sku: "SKU-p1", quantidade: 3, qtdConferida: 3 } }, errorMessage: "", nextRunAt: PAST, createdAt: PAST, updatedAt: PAST,
    ...overrides
  };
}

async function withStore(name, run) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `etiquefacil-${name}-`));
  process.chdir(tempDir);
  if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
  else delete process.env.DATABASE_URL;
  try {
    const url = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    url.search = `?test=${name}`;
    await run(await import(url.href));
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

const findJob = async (store, id = "job-1") => (await store.readDb()).blingSyncJobs.find((item) => item.id === id);
const minutesFromNow = (date) => (Date.parse(date) - Date.now()) / 60_000;

test("queue stops an item after 48 real failures and keeps its data and alert", async () => {
  await withStore("queue-limit-stop", async (store) => {
    await store.writeDb(baseDb([{ attempts: 46 }]));
    await store.markBlingSyncJobFailed("job-1", INACTIVE);
    assert.equal((await findJob(store)).status, "failed");

    await store.markBlingSyncJobFailed("job-1", INACTIVE);
    const db = await store.readDb();
    const [stopped] = db.blingSyncJobs;
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.attempts, 48);
    assert.equal(stopped.errorMessage, INACTIVE);
    assert.equal(stopped.payload.item.quantidade, 3);
    const alert = db.products.find((item) => item.id === "p1").blingAlertMessage;
    assert.match(alert, /Entrada de estoque pendente no Bling: A empresa vinculada/);
    assert.match(alert, /Envio parado apos 48 tentativas/);
  });
});

test("stopped items never return to the queue by themselves", async () => {
  await withStore("queue-limit-due", async (store) => {
    await store.writeDb(baseDb([{ status: "stopped", attempts: 48 }]));
    assert.deepEqual(await store.listDueBlingSyncJobs(), []);
  });
});

test("an old item with thousands of attempts stops on its next real failure", async () => {
  await withStore("queue-limit-old", async (store) => {
    await store.writeDb(baseDb([{ attempts: 5606 }]));
    await store.markBlingSyncJobFailed("job-1", "Invalid refresh token");
    assert.equal((await findJob(store)).status, "stopped");
  });
});

test("Bling rate limit does not count as a failure of the item", async () => {
  await withStore("queue-limit-429", async (store) => {
    await store.writeDb(baseDb([{ attempts: 47 }, { id: "job-2", productId: "p2", sku: "SKU-p2", attempts: 0 }]));
    await store.markBlingSyncJobFailed("job-1", RATE_LIMIT);
    await store.markBlingSyncJobFailed("job-2", RATE_LIMIT);
    const waiting = await findJob(store);
    assert.equal(waiting.status, "failed");
    assert.equal(waiting.attempts, 47);
    const fresh = await findJob(store, "job-2");
    assert.equal(fresh.attempts, 0);
    assert.ok(minutesFromNow(fresh.nextRunAt) > 4, "espera alguns minutos em vez de insistir a cada minuto");
  });
});

test("sending the product again restarts a stopped item and keeps its pending quantity", async () => {
  await withStore("queue-limit-enqueue", async (store) => {
    await store.writeDb(baseDb([{ status: "stopped", attempts: 48 }]));
    await store.enqueueBlingSyncJob({
      userId: "user-1", lotId: "lot-1", productId: "p1", sku: "SKU-p1", type: "stock_entry",
      payload: { item: { sku: "SKU-p1", quantidade: 2, qtdConferida: 2 } }
    });
    const restarted = await findJob(store);
    assert.equal(restarted.status, "pending");
    assert.equal(restarted.attempts, 0);
    assert.equal(restarted.payload.item.quantidade, 5);
    assert.equal((await store.listDueBlingSyncJobs()).length, 1);
  });
});

test("reconnecting Bling restarts only that user's stopped items with fresh attempts", async () => {
  await withStore("queue-limit-resume", async (store) => {
    await store.writeDb(baseDb([
      { status: "stopped", attempts: 48, nextRunAt: FAR },
      { id: "job-2", productId: "p2", sku: "SKU-p2", status: "failed", attempts: 7, nextRunAt: FAR },
      { id: "job-3", userId: "user-2", lotId: "lot-2", productId: "p3", sku: "SKU-p3", status: "stopped", attempts: 48, nextRunAt: FAR }
    ]));
    assert.deepEqual(await store.resumeUserBlingSyncJobs("user-1"), { resumed: 2 });
    const restarted = await findJob(store);
    assert.equal(restarted.status, "pending");
    assert.equal(restarted.attempts, 0);
    assert.equal(restarted.payload.item.quantidade, 3);
    assert.equal((await findJob(store, "job-2")).attempts, 7);
    assert.equal((await findJob(store, "job-3")).status, "stopped");
  });
});

test("a stopped authorization failure still asks the owner to reconnect", async () => {
  await withStore("queue-limit-auth", async (store) => {
    await store.writeDb({
      ...baseDb([{ status: "stopped", attempts: 48, errorMessage: "Invalid refresh token", updatedAt: "2026-10-16T06:00:00.000Z" }]),
      blingIntegrations: [{
        userId: "user-1", clientId: "app", clientSecret: "secret", accessToken: "a", refreshToken: "r",
        tokenExpiresAt: PAST, createdAt: PAST, updatedAt: "2026-10-15T06:00:00.000Z"
      }]
    });
    assert.equal((await store.getUserBlingIntegration("user-1")).reconnectRequired, true);
  });
});

test("product alert stays while another item of the product is stopped", async () => {
  await withStore("queue-limit-alert", async (store) => {
    await store.writeDb(baseDb([{ attempts: 47 }, { id: "job-2", type: "product", status: "pending", payload: {} }]));
    await store.markBlingSyncJobFailed("job-1", INACTIVE);
    await store.markBlingSyncJobSucceeded("job-2");
    assert.match((await store.readDb()).products.find((item) => item.id === "p1").blingAlertMessage, /Envio parado/);
  });
});

test("WMS entry stops after 48 failures and restarts when its own Bling account reconnects", async () => {
  await withStore("queue-limit-wms", async (store) => {
    const wms = { lotId: null, type: store.WMS_BLING_ENTRY_JOB, attempts: 47, payload: { account: "ecommerce", depositName: "Venda B2B" } };
    await store.writeDb(baseDb([{ ...wms, status: "wms_failed" }, { ...wms, id: "job-2", productId: "p2", sku: "SKU-p2", status: "wms_failed" }]));
    const [first, second] = await store.listDueBlingSyncJobs();
    await store.transitionWmsBlingEntry(first, "failed", INACTIVE);
    await store.transitionWmsBlingEntry(second, "failed", RATE_LIMIT);
    assert.equal((await findJob(store, first.id)).status, "wms_stopped");
    const limited = await findJob(store, second.id);
    assert.equal(limited.status, "wms_failed");
    assert.equal(limited.attempts, 47);

    assert.deepEqual(await store.resumeUserBlingSyncJobs("user-1"), { resumed: 0 });
    assert.deepEqual(await store.resumeUserBlingSyncJobs("user-1", { account: "ecommerce" }), { resumed: 1 });
    const restarted = await findJob(store, first.id);
    assert.equal(restarted.status, "wms_pending");
    assert.equal(restarted.attempts, 0);
  });
});

test("revalidating pending SKUs restarts only the stopped WMS entries whose SKU now exists in Bling", async () => {
  await withStore("queue-limit-revalidate", async (store) => {
    const wms = { lotId: null, type: store.WMS_BLING_ENTRY_JOB, status: "wms_stopped", attempts: 48, nextRunAt: FAR, payload: { depositName: "Venda B2B" } };
    await store.writeDb(baseDb([
      wms,
      { ...wms, id: "job-2", productId: "p2", sku: "SKU-p2" },
      { ...wms, id: "job-3", productId: "u3", payload: { depositName: "Ecommerce" } },
      { ...wms, id: "job-4", userId: "user-2", productId: "p3" },
      { id: "job-5", productId: "p1", type: "stock_transfer", status: "stopped", attempts: 48, nextRunAt: FAR }
    ]));
    const lookupProduct = async (sku) => (sku === "SKU-p1" ? { sku } : null);
    const result = await store.revalidateWmsPendingSkus({ userId: "user-1", depositName: "VENDA B2B", lookupProduct });
    assert.equal(result.entriesResumed, 1);
    assert.deepEqual(result.registered, ["SKU-p1"]);
    assert.deepEqual(result.stillPending, ["SKU-p2"]);
    const restarted = await findJob(store);
    assert.equal(restarted.status, "wms_pending");
    assert.equal(restarted.attempts, 0);
    for (const id of ["job-2", "job-3", "job-4"]) assert.equal((await findJob(store, id)).status, "wms_stopped");
    assert.equal((await findJob(store, "job-5")).status, "stopped");
    assert.deepEqual((await store.listDueBlingSyncJobs()).map((item) => item.id), ["job-1"]);
  });
});
