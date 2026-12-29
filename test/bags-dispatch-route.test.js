import assert from "node:assert/strict";
import test from "node:test";
import { confirmTotalAndQueue, dispatchBagAndSync, receivePieceAndSync, receiveScanForOperator, runStockTransferJob, syncTransferLotToBling } from "../src/bag-dispatch.js";
import { bagForceReceiveRefusal, bagManualBlingRefusal, BAG_CLOSE_TOTAL_REFUSAL, BAG_TOTAL_AFTER_PIECES_REFUSAL, BAG_TOTAL_MISMATCH_REFUSAL, BAG_TOTAL_QUEUE_FAILED, BAG_TOTAL_QUEUE_UNDO_FAILED, transferItemsForBling } from "../src/bags.js";
import { diagnosedLaudo, enqueueThenThrow, lotById, newBag, scan, withBagStore } from "./helpers/bag-store.js";

const FOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==";

// A rota monta server.js inteiro (sessao, Postgres, Bling), o que nao cabe num teste isolado:
// testamos o helper que a rota usa, com Bling falso e a store real (JSON).
let serial = 0;
async function exitBag(store) {
  const created = await store.createTriageItem({
    userId: "owner-1", createdByUserId: "operator-1", operatorUserId: "operator-1",
    payload: { serial: `SN-DISP-${++serial}`, ean: "7891234567890", alturaCaixa: 10, larguraCaixa: 20, comprimentoCaixa: 30, pesoCaixa: 1.5, sku: "SKU-DISP", descricao: "Produto" }
  });
  const item = await store.updateTriageDiagnosis({
    userId: "owner-1", code: created.code, operatorUserId: "operator-1",
    payload: { diagnosisPhoto: FOTO, diagnosisCondition: "OK_LEILAO", diagnosis: "Aprovado", gradeAvaliada: "A" }
  });
  await store.createOrUpdateTriageTransfer({ userId: "owner-1", item, createdByUserId: "operator-1" });
  const bag = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", bagDestination: "BIDU_LEILAO" });
  await store.scanTransferLot({ userId: "owner-1", transferLotId: bag.id, code: item.code });
  return bag;
}

function makeDeps(store, { blingFails = false, activityFails = false } = {}) {
  const calls = { sync: [], queued: [], activities: [] };
  return {
    calls,
    deps: {
      registerBagDispatch: store.registerBagDispatch,
      getTransferLotDetail: store.getTransferLotDetail,
      markTransferLotSynced: store.markTransferLotSynced,
      recordWorkspaceActivity: store.recordWorkspaceActivity,
      getRequiredBlingCredentials: async () => ({ fake: true }),
      saveIntegration: async () => {},
      transferItemsForBling: (lot) => lot.items.map((item) => ({ ...item, quantidade: Number(item.quantidadeConferida || 0) })).filter((item) => item.quantidade > 0),
      syncBlingStockTransfers: async (args) => {
        calls.sync.push(args);
        if (blingFails) throw new Error("Bling fora do ar");
        return { ok: true };
      },
      enqueueStockTransferSync: async (args) => { calls.queued.push(args); },
      recordActivity: async (user, action, metadata) => {
        if (activityFails) throw new Error("auditoria falhou");
        calls.activities.push({ action, metadata });
      }
    }
  };
}

const request = { userId: "owner-1", auctionName: "Leilao X", carrierName: "Joao", dispatchedByUserId: "operator-1", user: { id: "operator-1" } };

test("dispatch route syncs Bling and marks the bag synced", async () => {
  await withBagStore(async (store) => {
    const bag = await exitBag(store);
    const { deps, calls } = makeDeps(store, { activityFails: true });
    const result = await dispatchBagAndSync({ ...request, transferLotId: bag.id }, deps);
    assert.equal(result.status, 200);
    assert.equal(calls.sync.length, 1);
    assert.equal(calls.sync[0].depositoDestinoName, "BIDU LEILAO");
    assert.equal(calls.queued.length, 0);
    const lot = await store.getTransferLotDetail("owner-1", bag.id);
    assert.equal(lot.status, "synced");
    assert.equal(lot.dispatchAuction, "Leilao X");
    const okDeps = makeDeps(store);
    const bag2 = await exitBag(store);
    await dispatchBagAndSync({ ...request, transferLotId: bag2.id }, okDeps.deps);
    assert.deepEqual(okDeps.calls.activities, [{ action: "bag_dispatch", metadata: { transferLotId: bag2.id, auctionName: "Leilao X", carrierName: "Joao" } }]);
  });
});

test("dispatch route queues Bling on failure and keeps the dispatch record", async () => {
  await withBagStore(async (store) => {
    const bag = await exitBag(store);
    const { deps, calls } = makeDeps(store, { blingFails: true });
    const result = await dispatchBagAndSync({ ...request, transferLotId: bag.id }, deps);
    assert.equal(result.status, 202);
    assert.equal(result.body.queued, true);
    assert.equal(calls.queued.length, 1);
    assert.equal(calls.queued[0].markLotSynced, true);
    const lot = await store.getTransferLotDetail("owner-1", bag.id);
    assert.equal(lot.status, "ready_sync");
    assert.equal(lot.dispatchCarrier, "Joao");
    assert.ok(lot.dispatchedAt);
  });
});

test("dispatch route refuses invalid dispatch without calling Bling", async () => {
  await withBagStore(async (store) => {
    const bag = await exitBag(store);
    const { deps, calls } = makeDeps(store);
    await assert.rejects(dispatchBagAndSync({ ...request, transferLotId: bag.id, carrierName: "" }, deps), /Informe quem levou/);
    assert.equal(calls.sync.length, 0);
    assert.equal(calls.queued.length, 0);
  });
});

test("dispatch does not queue a second transfer when marking synced fails after Bling", async () => {
  await withBagStore(async (store) => {
    const bag = await exitBag(store);
    const { deps, calls } = makeDeps(store);
    deps.markTransferLotSynced = async () => { throw new Error("banco caiu"); };
    const originalError = console.error;
    console.error = () => {};
    let result;
    try {
      result = await dispatchBagAndSync({ ...request, transferLotId: bag.id }, deps);
    } finally {
      console.error = originalError;
    }
    assert.equal(calls.sync.length, 1);
    assert.equal(calls.queued.length, 0);
    assert.equal(result.status, 500);
    assert.match(result.body.error, /Estoque movido no Bling, mas a bag nao foi marcada como enviada/);
  });
});

// ---- Ponta a ponta (JSON): bag liberada ate sincronizada, com Bling falso e a fila drenada pelo worker real ----

function flowDeps(store, { activityFails = false } = {}) {
  const moved = [];
  const queue = [];
  const deps = {
    confirmPublicTransferLotTotal: store.confirmPublicTransferLotTotal,
    receivePublicTransferLotScan: store.receivePublicTransferLotScan,
    undoPublicTransferLotScan: store.undoPublicTransferLotScan,
    markTransferLotSynced: store.markTransferLotSynced,
    undoBagTotalConfirmation: store.undoBagTotalConfirmation,
    recordWorkspaceActivity: activityFails ? async () => { throw new Error("auditoria falhou"); } : store.recordWorkspaceActivity,
    transferItemsForBling,
    getRequiredBlingCredentials: async () => ({ fake: true }),
    saveIntegration: async () => {},
    syncBlingStockTransfers: async ({ items }) => {
      for (const item of items) for (let unit = 0; unit < Number(item.quantidade || 0); unit += 1) moved.push(item.triageItemId || item.sku);
      return { ok: true };
    },
    syncSingleReceivedTransferItem: async (lot, item) => {
      moved.push(item.triageItemId || item.sku);
      return { ok: true };
    },
    enqueueStockTransferSync: async (args) => {
      const job = {
        id: `job-${queue.length + 1}`,
        userId: args.userId,
        payload: {
          transferLotId: args.lot.id, items: args.items, depositoOrigemName: args.lot.depositoOrigem,
          depositoDestinoName: args.lot.depositoDestino, observacao: args.observacao, markLotSynced: args.markLotSynced,
          ...(args.actorUserId ? { actorUserId: args.actorUserId } : {})
        }
      };
      queue.push(job);
      return job;
    }
  };
  const drain = async () => {
    while (queue.length) await runStockTransferJob({ job: queue.shift(), integration: { fake: true } }, deps);
  };
  return { deps, moved, queue, drain };
}

async function releasedBag(store, count = 2) {
  const laudos = [];
  for (let index = 0; index < count; index += 1) laudos.push(await diagnosedLaudo(store, { sku: `SKU-E2E-${index}` }));
  const bag = await newBag(store, "LOJA");
  for (const laudo of laudos) await scan(store, bag, laudo.item.code);
  for (const laudo of laudos) assert.equal((await lotById(store, laudo.transfer.id)).status, "bagged");
  await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
  return { bag, laudos };
}

// Cada peca foi ao Bling uma vez, o automatico continua "na bag" e nao pode ser recebido de novo.
async function assertEachPieceMovedOnce(store, moved, laudos) {
  assert.deepEqual([...moved].sort(), laudos.map((laudo) => laudo.item.id).sort());
  for (const laudo of laudos) {
    const auto = await lotById(store, laudo.transfer.id);
    assert.equal(auto.status, "bagged");
    await assert.rejects(store.receivePublicTransferLotScan({ transferLotId: laudo.transfer.id, code: laudo.item.code }), /receba pela bag/);
  }
}

const confirmArgs = (bag, receivedTotal) => ({ transferLotId: bag.id, receivedTotal, reporterName: "Loja", observacaoFor: (lot) => `Conferencia ${lot.name}` });

test("e2e: bag received piece by piece moves each piece once and ends synced", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const flow = flowDeps(store);
    for (const laudo of laudos) await receivePieceAndSync({ transferLotId: bag.id, code: laudo.item.code }, flow.deps);
    await flow.drain();
    assert.equal(flow.queue.length, 0);
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
  });
});

test("e2e: bag confirmed by the expected total marks every piece received and ends synced", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const flow = flowDeps(store);
    const { result } = await confirmTotalAndQueue(confirmArgs(bag, 2), flow.deps);
    assert.ok(result.lot.items.every((item) => item.quantidadeConferida === item.quantidade));
    assert.equal(flow.queue.length, 1);
    await flow.drain();
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
    assert.equal((await store.readDb()).operatorActivities.filter((activity) => activity.action === "bag_missing_triage").length, 0);
  });
});

test("e2e: bag confirmed by a different total is refused without touching Bling or the bag", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const flow = flowDeps(store);
    for (const total of [1, 3]) {
      await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, total), flow.deps), { message: BAG_TOTAL_MISMATCH_REFUSAL });
    }
    assert.equal(flow.queue.length, 0);
    assert.deepEqual(flow.moved, []);
    const after = await lotById(store, bag.id);
    assert.equal(after.status, "waiting_store");
    assert.equal(after.divergenceCount, 0);
    assert.equal(after.receivedTotal, null);
    for (const laudo of laudos) assert.equal((await lotById(store, laudo.transfer.id)).status, "bagged");
  });
});

test("e2e: confirm-total after a piece was received piece by piece is refused (no resend)", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const flow = flowDeps(store);
    await receivePieceAndSync({ transferLotId: bag.id, code: laudos[0].item.code }, flow.deps);
    await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, 2), flow.deps), { message: BAG_TOTAL_AFTER_PIECES_REFUSAL });
    assert.equal(flow.queue.length, 0);
    assert.deepEqual(flow.moved, [laudos[0].item.id]);
    await receivePieceAndSync({ transferLotId: bag.id, code: laudos[1].item.code }, flow.deps);
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
  });
});

test("confirm-total exact whose queue fails leaves the bag unconferred", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const divergent = await releasedBag(store, 1);
    await store.reportTransferLotDivergence({ transferLotId: divergent.bag.id, type: "falta", description: "caixa amassada" });
    const failing = flowDeps(store);
    failing.deps.enqueueStockTransferSync = async () => { throw new Error("fila caiu"); };
    await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, 2), failing.deps), { message: BAG_TOTAL_QUEUE_FAILED });
    await assert.rejects(confirmTotalAndQueue(confirmArgs(divergent.bag, 1), failing.deps), { message: BAG_TOTAL_QUEUE_FAILED });
    assert.deepEqual(failing.moved, []);
    for (const [lotId, status] of [[bag.id, "waiting_store"], [divergent.bag.id, "divergent"]]) {
      const after = await lotById(store, lotId);
      assert.equal(after.status, status);
      assert.equal(after.receivedTotal, null);
      assert.ok(after.items.every((item) => !Number(item.quantidadeConferida || 0)));
    }
    // nada foi ao Bling: a bag ainda e recebida peca a peca e cada peca move uma vez
    const flow = flowDeps(store);
    for (const laudo of laudos) await receivePieceAndSync({ transferLotId: bag.id, code: laudo.item.code }, flow.deps);
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
  });
});

test("confirm-total whose queue wrote the job and then threw removes the job with the undo", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const single = await releasedBag(store, 1);
    const otherJob = { userId: "owner-1", lotId: null, productId: "transfer:outra-bag:all", sku: "TRANSFER-outra-bag-all", type: "stock_transfer", payload: { transferLotId: "outra-bag", items: [] } };
    await store.enqueueBlingSyncJob(otherJob);
    const flow = flowDeps(store);
    flow.deps.enqueueStockTransferSync = enqueueThenThrow(store);
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, 2), flow.deps), { message: BAG_TOTAL_QUEUE_FAILED });
      await assert.rejects(confirmTotalAndQueue(confirmArgs(single.bag, 1), flow.deps), { message: BAG_TOTAL_QUEUE_FAILED });
    } finally {
      console.warn = originalWarn;
    }
    const jobs = (await store.readDb()).blingSyncJobs || [];
    assert.deepEqual(jobs.filter((job) => [bag.id, single.bag.id].includes(job.payload?.transferLotId)), []);
    assert.equal(jobs.filter((job) => job.payload?.transferLotId === "outra-bag").length, 1);
    for (const lotId of [bag.id, single.bag.id]) {
      const after = await lotById(store, lotId);
      assert.equal(after.receivedTotal, null);
      assert.ok(after.items.every((item) => !Number(item.quantidadeConferida || 0)));
    }
    // sem job vivo: bipar peca a peca move cada peca uma vez e nada volta para pendente
    for (const laudo of laudos) await receivePieceAndSync({ transferLotId: bag.id, code: laudo.item.code }, flow.deps);
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
  });
});

test("confirm-total of a bag whose undo also fails answers the support error and cannot be closed", async () => {
  await withBagStore(async (store) => {
    const { bag } = await releasedBag(store);
    const flow = flowDeps(store);
    flow.deps.enqueueStockTransferSync = async () => { throw new Error("fila caiu"); };
    flow.deps.undoBagTotalConfirmation = async () => { throw new Error("banco caiu"); };
    const originalError = console.error;
    console.error = () => {};
    try {
      await assert.rejects(confirmTotalAndQueue(confirmArgs(bag, 2), flow.deps), { message: BAG_TOTAL_QUEUE_UNDO_FAILED });
    } finally {
      console.error = originalError;
    }
    // defesa extra: conferida pelo total sem envio nao fecha (nao devolveria nada e a peca sumiria)
    await assert.rejects(store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id }), { message: BAG_CLOSE_TOTAL_REFUSAL });
    assert.notEqual((await lotById(store, bag.id)).status, "synced");
  });
});

test("bag with a divergence report closes when the last piece is received", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    await store.reportTransferLotDivergence({ transferLotId: bag.id, type: "falta", description: "achei que faltava" });
    assert.equal((await lotById(store, bag.id)).status, "divergent");
    const flow = flowDeps(store);
    // o Postgres devolve a bag com os relatos (divergenceCount > 0); o resumo JSON nao: usa o detalhe, como o Pg
    const withReports = (receive) => async (args) => {
      const result = await receive(args);
      return { ...result, lot: await store.getTransferLotDetail("owner-1", args.transferLotId) };
    };
    flow.deps.receivePublicTransferLotScan = withReports(store.receivePublicTransferLotScan);
    await receivePieceAndSync({ transferLotId: bag.id, code: laudos[0].item.code }, flow.deps);
    assert.ok((await store.getTransferLotDetail("owner-1", bag.id)).divergenceCount > 0);
    const deps = { ...privateDeps(store, flow), receiveTransferLotScan: withReports(store.receiveTransferLotScan) };
    const last = await receiveScanForOperator(privateScan(bag, laudos[1].item.code), deps);
    assert.equal(last.lot.status, "synced");
    await flow.drain();
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
    assert.equal((await store.readDb()).operatorActivities.filter((activity) => activity.action === "bag_missing_triage").length, 0);
  });
});

test("ordinary transfer whose queue fails after confirm-total keeps the confirmation (unchanged)", async () => {
  await withBagStore(async (store) => {
    const flow = flowDeps(store);
    flow.deps.enqueueStockTransferSync = async () => { throw new Error("fila caiu"); };
    let undone = 0;
    flow.deps.undoBagTotalConfirmation = async () => { undone += 1; };
    const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    const db = await store.readDb();
    db.transferItems.push({ id: "plain-item", transferLotId: plain.id, sku: "SKU-PLAIN", quantidade: 2, quantidadeConferida: 0, createdAt: new Date().toISOString() });
    db.transferLots.find((lot) => lot.id === plain.id).status = "waiting_store";
    await store.writeDb(db);
    await assert.rejects(confirmTotalAndQueue(confirmArgs(plain, 2), flow.deps), { message: "fila caiu" });
    assert.equal(undone, 0);
    assert.equal((await lotById(store, plain.id)).receivedTotal, 2);
  });
});

test("ordinary transfer confirmed by total still queues the planned quantities", async () => {
  await withBagStore(async (store) => {
    const flow = flowDeps(store);
    const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    const db = await store.readDb();
    db.transferItems.push({ id: "plain-item", transferLotId: plain.id, sku: "SKU-PLAIN", quantidade: 3, quantidadeConferida: 0, createdAt: new Date().toISOString() });
    db.transferLots.find((lot) => lot.id === plain.id).status = "waiting_store";
    await store.writeDb(db);
    const { result } = await confirmTotalAndQueue(confirmArgs(plain, 2), flow.deps);
    assert.equal(result.lot.status, "divergent");
    assert.equal(flow.queue[0].payload.items[0].quantidade, 3);
    assert.equal(result.lot.items[0].quantidadeConferida, 0);
  });
});

test("queue worker records bag_missing_triage for laudos that did not go to Bling (owner as actor)", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: laudos[0].item.code });
    const lot = await store.getTransferLotDetail("owner-1", bag.id);
    const flow = flowDeps(store);
    const job = { id: "job-x", userId: "owner-1", payload: { transferLotId: bag.id, items: transferItemsForBling(lot, { requireReceived: true }), markLotSynced: true } };
    await runStockTransferJob({ job, integration: {} }, flow.deps);
    assert.deepEqual(flow.moved, [laudos[0].item.id]);
    assert.equal((await lotById(store, laudos[1].transfer.id)).status, "waiting_store");
    assert.equal((await lotById(store, laudos[0].transfer.id)).status, "bagged");
    const activities = (await store.readDb()).operatorActivities.filter((activity) => activity.action === "bag_missing_triage");
    assert.equal(activities.length, 1);
    assert.equal(activities[0].ownerUserId, "owner-1");
    assert.equal(activities[0].operatorUserId, "owner-1");
    assert.deepEqual(activities[0].metadata, { transferLotId: bag.id, triageTransferLotId: laudos[1].transfer.id });
  });
});

test("queue worker uses the operator from the job and survives an audit failure", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: laudos[0].item.code });
    const lot = await store.getTransferLotDetail("owner-1", bag.id);
    const items = transferItemsForBling(lot, { requireReceived: true });
    const flow = flowDeps(store);
    await runStockTransferJob({ job: { id: "j", userId: "owner-1", payload: { transferLotId: bag.id, items, markLotSynced: true, actorUserId: "operator-1" } }, integration: {} }, flow.deps);
    const [activity] = (await store.readDb()).operatorActivities.filter((candidate) => candidate.action === "bag_missing_triage");
    assert.equal(activity.operatorUserId, "operator-1");

    const second = await releasedBag(store, 2);
    await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: second.bag.id, code: second.laudos[0].item.code });
    const secondLot = await store.getTransferLotDetail("owner-1", second.bag.id);
    const failing = flowDeps(store, { activityFails: true });
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      await runStockTransferJob({ job: { id: "k", userId: "owner-1", payload: { transferLotId: second.bag.id, items: transferItemsForBling(secondLot, { requireReceived: true }), markLotSynced: true } }, integration: {} }, failing.deps);
    } finally {
      console.warn = originalWarn;
    }
    assert.equal((await lotById(store, second.bag.id)).status, "synced");
    assert.equal((await lotById(store, second.laudos[1].transfer.id)).status, "waiting_store");
  });
});

test("ordinary transfer: a failure after Bling in POST bling/sync answers 500 and queues nothing", async () => {
  await withBagStore(async (store) => {
    const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    const db = await store.readDb();
    db.transferItems.push({ id: "plain-item", transferLotId: plain.id, sku: "SKU-PLAIN", quantidade: 2, quantidadeConferida: 2, createdAt: new Date().toISOString() });
    db.transferLots.find((lot) => lot.id === plain.id).status = "ready_sync";
    await store.writeDb(db);
    const lot = await store.getTransferLotDetail("owner-1", plain.id);
    const flow = flowDeps(store);
    flow.deps.markTransferLotSynced = async () => { throw new Error("banco caiu"); };
    const originalError = console.error;
    console.error = () => {};
    let outcome;
    try {
      outcome = await syncTransferLotToBling({ userId: "owner-1", lot, user: { id: "operator-1", role: "operator" } }, flow.deps);
    } finally {
      console.error = originalError;
    }
    assert.equal(outcome.status, 500);
    assert.deepEqual(flow.moved, ["SKU-PLAIN", "SKU-PLAIN"]);
    assert.equal(flow.queue.length, 0);
  });
});

test("public receive: a failure marking the structure after Bling moved the piece queues nothing", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store, 1);
    const flow = flowDeps(store);
    flow.deps.markTransferLotSynced = async () => { throw new Error("banco caiu"); };
    const originalError = console.error;
    console.error = () => {};
    try {
      await receivePieceAndSync({ transferLotId: bag.id, code: laudos[0].item.code }, flow.deps);
    } finally {
      console.error = originalError;
    }
    assert.deepEqual(flow.moved, [laudos[0].item.id]);
    assert.equal(flow.queue.length, 0);
    assert.equal((await lotById(store, bag.id)).items[0].quantidadeConferida, 1);
  });
});

// ---- Rodada 2: todo recebimento de bag move o Bling peca a peca ----

function privateDeps(store, flow) {
  return { ...flow.deps, getTransferLotDetail: store.getTransferLotDetail, receiveTransferLotScan: store.receiveTransferLotScan };
}
const privateScan = (bag, code) => ({ userId: "owner-1", transferLotId: bag.id, code });

test("private receive of a bag piece moves it in Bling once", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const flow = flowDeps(store);
    const deps = privateDeps(store, flow);
    const first = await receiveScanForOperator(privateScan(bag, laudos[0].item.code), deps);
    assert.equal(first.transfer.ok, true);
    assert.deepEqual(flow.moved, [laudos[0].item.id]);
    assert.notEqual((await lotById(store, bag.id)).status, "synced");
    await receiveScanForOperator(privateScan(bag, laudos[1].item.code), deps);
    await flow.drain();
    assert.equal(flow.queue.length, 0);
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
  });
});

test("private receive of a bag piece undoes the scan when it fails before Bling", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const flow = flowDeps(store);
    flow.deps.enqueueStockTransferSync = async () => { throw new Error("fila caiu"); };
    flow.deps.syncSingleReceivedTransferItem = async () => { throw new Error("Bling fora do ar"); };
    await assert.rejects(receiveScanForOperator(privateScan(bag, laudos[0].item.code), privateDeps(store, flow)), { message: "fila caiu" });
    assert.equal((await lotById(store, bag.id)).items.every((item) => !item.quantidadeConferida), true);
  });
});

test("private receive of an ordinary transfer does not call Bling", async () => {
  await withBagStore(async (store) => {
    const flow = flowDeps(store);
    const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    const db = await store.readDb();
    db.transferItems.push({ id: "plain-item", transferLotId: plain.id, sku: "SKU-PLAIN", quantidade: 2, quantidadeConferida: 0, createdAt: new Date().toISOString() });
    db.transferLots.find((lot) => lot.id === plain.id).status = "waiting_store";
    await store.writeDb(db);
    const result = await receiveScanForOperator(privateScan(plain, "SKU-PLAIN"), privateDeps(store, flow));
    assert.equal(result.status, "received");
    assert.equal(result.transfer, undefined);
    assert.deepEqual(flow.moved, []);
    assert.equal(flow.queue.length, 0);
    assert.equal((await lotById(store, plain.id)).items[0].quantidadeConferida, 1);
  });
});

test("manual Bling sync is refused for every bag", () => {
  const message = "Bag nao usa envio manual ao Bling; receba peca a peca.";
  assert.equal(bagManualBlingRefusal({ bagDestination: "LOJA" }, "sync"), message);
  assert.equal(bagManualBlingRefusal({ bagDestination: "BIDU_LEILAO", bagExit: true }, "sync"), message);
  assert.equal(bagManualBlingRefusal({ bagDestination: "LOJA", status: "waiting_store" }, "sync"), message);
  assert.equal(bagManualBlingRefusal({ depositoDestino: "Loja X" }, "sync"), "");
});

test("forcing a piece into a bag is refused", () => {
  assert.equal(bagForceReceiveRefusal({ bagDestination: "LOJA" }), "Peca fora da bag: receba como transferencia comum.");
  assert.equal(bagForceReceiveRefusal({ bagDestination: "BIDU_LEILAO", bagExit: true }), "Peca fora da bag: receba como transferencia comum.");
  assert.equal(bagForceReceiveRefusal({ depositoDestino: "Loja X" }), "");
  assert.equal(bagForceReceiveRefusal(null), "");
});

test("mixed private and public receive moves each bag piece once and restores nothing", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store, 3);
    const flow = flowDeps(store);
    const deps = privateDeps(store, flow);
    await receiveScanForOperator(privateScan(bag, laudos[0].item.code), deps);
    await receivePieceAndSync({ transferLotId: bag.id, code: laudos[1].item.code }, flow.deps);
    await receiveScanForOperator(privateScan(bag, laudos[2].item.code), deps);
    await flow.drain();
    assert.equal(flow.queue.length, 0);
    assert.equal((await lotById(store, bag.id)).status, "synced");
    await assertEachPieceMovedOnce(store, flow.moved, laudos);
    assert.equal((await store.readDb()).operatorActivities.filter((activity) => activity.action === "bag_missing_triage").length, 0);
  });
});

// ---- Falha do Bling no meio do lote: cadastro conferido antes do primeiro movimento; fila nao reenvia depois do Bling ----

test("a missing SKU fails before any stock moves", async () => {
  const { syncBlingStockTransfers } = await import("../src/bling-api.js");
  const originalFetch = globalThis.fetch;
  const calls = [];
  const json = (data, status = 200) => ({ ok: true, status, headers: new Headers(), json: async () => ({ data }) });
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || "GET";
    calls.push({ path: parsed.pathname, method });
    if (parsed.pathname.endsWith("/depositos")) {
      const descricao = parsed.searchParams.get("descricao");
      return json([{ id: descricao === "Geral" ? 1 : 2, descricao }]);
    }
    if (parsed.pathname.endsWith("/produtos")) {
      const sku = parsed.searchParams.get("codigos[]");
      return json(sku === "SKU-FALTA" ? [] : [{ id: 10, codigo: sku }]);
    }
    if (method === "POST" && parsed.pathname.endsWith("/estoques")) return json({ id: 99 }, 201);
    throw new Error(`chamada inesperada ${method} ${parsed.pathname}`);
  };
  try {
    await assert.rejects(syncBlingStockTransfers({
      integration: { accessToken: "token" },
      items: [{ sku: "SKU-OK", quantidade: 1 }, { sku: "SKU-FALTA", quantidade: 1 }],
      depositoOrigemName: "Geral",
      depositoDestinoName: "SOLDIM MATRIZ",
      observacao: "teste"
    }), { message: "Produto SKU-FALTA nao encontrado no Bling." });
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);

    calls.length = 0;
    const ok = await syncBlingStockTransfers({
      integration: { accessToken: "token" },
      items: [{ sku: "SKU-OK", quantidade: 1 }, { sku: "SKU-OK", quantidade: 1 }, { sku: "SKU-B", quantidade: 1 }],
      depositoOrigemName: "Geral",
      depositoDestinoName: "SOLDIM MATRIZ",
      observacao: "teste"
    });
    assert.equal(ok.transferred, 3);
    assert.equal(calls.filter((call) => call.path.endsWith("/produtos")).length, 2);
    assert.equal(calls.filter((call) => call.method === "POST").length, 6);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("queue job does not retry when marking synced fails after Bling", async () => {
  await withBagStore(async (store) => {
    const { bag, laudos } = await releasedBag(store);
    const flow = flowDeps(store);
    await confirmTotalAndQueue(confirmArgs(bag, 2), flow.deps);
    flow.deps.markTransferLotSynced = async () => { throw new Error("banco caiu"); };
    const originalError = console.error;
    console.error = () => {};
    try {
      await flow.drain();
    } finally {
      console.error = originalError;
    }
    assert.equal(flow.queue.length, 0);
    assert.deepEqual([...flow.moved].sort(), laudos.map((laudo) => laudo.item.id).sort());
    // a bag fica sem marcar (suporte), mas nada volta para a fila e nada e movido de novo
    assert.equal((await lotById(store, bag.id)).status, "ready_sync");
  });
});
