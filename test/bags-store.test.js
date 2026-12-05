import assert from "node:assert/strict";
import test from "node:test";
import { withBagStore, bagTestSettings, diagnosedLaudo, newBag, scan, lotById } from "./helpers/bag-store.js";


test("creating a bag takes deposits and WMS from the triage destination", async () => {
  await withBagStore(async ({ createTransferLot, getTransferLotDetail }) => {
    const bag = await createTransferLot({
      userId: "owner-1",
      createdByUserId: "operator-1",
      bagDestination: "LOJA",
      depositoOrigem: "Ignorado",
      depositoDestino: "Ignorado",
      type: "leilao"
    });
    assert.equal(bag.depositoOrigem, "Geral");
    assert.equal(bag.depositoDestino, "SOLDIM MATRIZ");
    assert.equal(bag.bagDestination, "LOJA");
    assert.equal(bag.bagLabel, "Loja");
    assert.equal(bag.bagExit, false);
    assert.equal(bag.status, "open");
    assert.equal(bag.type, "transferencia");
    assert.equal(bag.baggedIntoTransferLotId, "");
    assert.equal(bag.dispatchedAt, null);

    const detail = await getTransferLotDetail("owner-1", bag.id);
    assert.equal(detail.bagLabel, "Loja");
  });
});

test("a bag for an exit destination reports bagExit", async () => {
  await withBagStore(async ({ createTransferLot, listTransferLots }) => {
    await createTransferLot({ userId: "owner-1", bagDestination: "BIDU_LEILAO" });
    const [bag] = await listTransferLots("owner-1");
    assert.equal(bag.bagExit, true);
    assert.equal(bag.bagLabel, "Bidu Leilao");
  });
});

test("creating a bag for an unknown destination fails", async () => {
  await withBagStore(async ({ createTransferLot }) => {
    await assert.rejects(
      () => createTransferLot({ userId: "owner-1", bagDestination: "XYZ" }),
      { message: "Tipo de bag nao configurado." }
    );
  });
});

test("ordinary transfer lots keep bagDestination empty", async () => {
  await withBagStore(async ({ createTransferLot }) => {
    const lot = await createTransferLot({ userId: "owner-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    assert.equal(lot.bagDestination, "");
    assert.equal(lot.bagLabel, "");
    assert.equal(lot.bagExit, false);
    assert.equal(lot.type, "transferencia");
  });
});


test("scanning a laudo into a bag moves its triage transfer to bagged", async () => {
  await withBagStore(async (store) => {
    const { item, transfer } = await diagnosedLaudo(store);
    const bag = await newBag(store);
    const result = await scan(store, bag, item.code);
    assert.equal(result.status, "added");
    assert.equal(result.baggedTriageTransferLotId, transfer.id);
    assert.equal(result.lot.bagLabel, "Loja");
    assert.equal(result.lot.items.length, 1);
    assert.equal(result.lot.items[0].quantidade, 1);
    const absorbed = await lotById(store, transfer.id);
    assert.equal(absorbed.status, "bagged");
    assert.equal(absorbed.baggedIntoTransferLotId, bag.id);
  });
});

test("laudo without a triage transfer is added with an empty baggedTriageTransferLotId", async () => {
  await withBagStore(async (store) => {
    const { item } = await diagnosedLaudo(store, { withTransfer: false });
    const bag = await newBag(store);
    const result = await scan(store, bag, item.code);
    assert.equal(result.baggedTriageTransferLotId, "");
    assert.equal(result.lot.items.length, 1);
  });
});

test("scanning the same laudo twice keeps quantity 1", async () => {
  await withBagStore(async (store) => {
    const { item } = await diagnosedLaudo(store);
    const bag = await newBag(store);
    await scan(store, bag, item.code);
    await assert.rejects(() => scan(store, bag, item.code), { message: "Este laudo ja esta nesta bag." });
    const after = await lotById(store, bag.id);
    assert.equal(after.items.length, 1);
    assert.equal(after.items[0].quantidade, 1);
  });
});

test("laudo of another destination is refused with its deposit", async () => {
  await withBagStore(async (store) => {
    const { item } = await diagnosedLaudo(store, { diagnosisCondition: "OK_VENDA_DIRETA" });
    const bag = await newBag(store, "LOJA");
    await assert.rejects(() => scan(store, bag, item.code), { message: "Este laudo e de VENDA B2B, nao de SOLDIM MATRIZ." });
  });
});

test("laudo in another open bag is refused", async () => {
  await withBagStore(async (store) => {
    const { item } = await diagnosedLaudo(store);
    const first = await newBag(store);
    const second = await newBag(store);
    await scan(store, first, item.code);
    await assert.rejects(() => scan(store, second, item.code), { message: `Este laudo ja esta na bag ${first.name}.` });
  });
});

for (const status of ["checking", "synced"]) {
  test(`laudo whose triage transfer is being received is refused and the transfer is untouched (${status})`, async () => {
    await withBagStore(async (store) => {
      const { item, transfer } = await diagnosedLaudo(store);
      const db = await store.readDb();
      db.transferLots.find((lot) => lot.id === transfer.id).status = status;
      await store.writeDb(db);
      const bag = await newBag(store);
      const message = status === "synced"
        ? "Esta peca ja foi recebida em SOLDIM MATRIZ."
        : "O recebimento desta peca ja comecou em SOLDIM MATRIZ.";
      await assert.rejects(() => scan(store, bag, item.code), { message });
      const untouched = await lotById(store, transfer.id);
      assert.equal(untouched.status, status);
      assert.equal(untouched.baggedIntoTransferLotId, "");
      assert.equal((await lotById(store, bag.id)).items.length, 0);
    });
  });
}

test("SKU scan into a bag is refused", async () => {
  await withBagStore(async (store) => {
    await diagnosedLaudo(store, { sku: "SKU-XYZ" });
    const bag = await newBag(store);
    await assert.rejects(() => scan(store, bag, "SKU-XYZ"), { message: "Bipe o laudo da peca." });
  });
});

test("auction grouping refuses a laudo that is in an open bag", async () => {
  await withBagStore(async (store) => {
    const { item } = await diagnosedLaudo(store);
    const bag = await newBag(store);
    await scan(store, bag, item.code);
    const auction = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Leilao X", type: "leilao" });
    await assert.rejects(() => scan(store, auction, item.code), { message: `Este laudo ja esta na bag ${bag.name}.` });
  });
});

test("bag refuses a laudo that is in an auction grouping", async () => {
  await withBagStore(async (store) => {
    const { item } = await diagnosedLaudo(store);
    const auction = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Leilao X", type: "leilao" });
    await scan(store, auction, item.code);
    const bag = await newBag(store);
    await assert.rejects(() => scan(store, bag, item.code), { message: `Este laudo ja esta no agrupamento de leilao ${auction.name}.` });
  });
});

test("receiving a bagged triage transfer is refused", async () => {
  await withBagStore(async (store) => {
    const { item, transfer } = await diagnosedLaudo(store);
    const bag = await newBag(store);
    await scan(store, bag, item.code);
    const message = `Esta peca esta na bag ${bag.name}; receba pela bag.`;
    await assert.rejects(() => store.receiveTransferLotScan({ userId: "owner-1", transferLotId: transfer.id, code: item.code }), { message });
    await assert.rejects(() => store.receivePublicTransferLotScan({ transferLotId: transfer.id, code: item.code }), { message });
    await assert.rejects(() => store.forceReceivePublicTransferLotScan({ transferLotId: transfer.id, code: item.code, reason: "motivo qualquer" }), { message });
  });
});

async function baggedTransfer(store) {
  const { item, transfer } = await diagnosedLaudo(store);
  const bag = await newBag(store);
  await scan(store, bag, item.code);
  return { item, transfer, bag, message: `Esta peca esta na bag ${bag.name}; receba pela bag.` };
}

test("reporting divergence on a bagged triage transfer is refused and keeps it bagged", async () => {
  await withBagStore(async (store) => {
    const { transfer, message } = await baggedTransfer(store);
    await assert.rejects(
      () => store.reportTransferLotDivergence({ userId: "owner-1", transferLotId: transfer.id, type: "falta", description: "faltou peca" }),
      { message }
    );
    assert.equal((await lotById(store, transfer.id)).status, "bagged");
  });
});

test("releasing a bagged triage transfer is refused and keeps it bagged", async () => {
  await withBagStore(async (store) => {
    const { transfer, bag, message } = await baggedTransfer(store);
    await assert.rejects(() => store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: transfer.id }), { message });
    const after = await lotById(store, transfer.id);
    assert.equal(after.status, "bagged");
    assert.equal(after.baggedIntoTransferLotId, bag.id);
  });
});

test("confirming total or marking synced on a bagged triage transfer is refused", async () => {
  await withBagStore(async (store) => {
    const { transfer, message } = await baggedTransfer(store);
    await assert.rejects(() => store.confirmPublicTransferLotTotal({ transferLotId: transfer.id, receivedTotal: 1 }), { message });
    await assert.rejects(() => store.markTransferLotSynced("owner-1", transfer.id), { message });
    assert.equal((await lotById(store, transfer.id)).status, "bagged");
  });
});

test("removing a laudo from an open bag restores its triage transfer", async () => {
  await withBagStore(async (store) => {
    const { item, transfer, bag } = await baggedTransfer(store);
    const detail = (await store.listTransferLots("owner-1")).find((lot) => lot.id === bag.id);
    const bagItem = (await store.getTransferLotDetail("owner-1", bag.id)).items[0];
    assert.ok(detail && bagItem);
    const result = await store.deleteTransferLotItem({ userId: "owner-1", transferLotId: bag.id, itemId: bagItem.id });
    assert.equal(result.removedLaudo.code, item.code);
    assert.equal(result.removedLaudo.triageTransferLotId, transfer.id);
    const restored = await lotById(store, transfer.id);
    assert.equal(restored.status, "waiting_store");
    assert.equal(restored.baggedIntoTransferLotId, "");
    assert.equal((await store.getTransferLotDetail("owner-1", bag.id)).items.length, 0);
  });
});

test("deleting an open bag restores every triage transfer and removes the bag", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const b = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    await scan(store, bag, b.item.code);
    const result = await store.deleteBag({ userId: "owner-1", transferLotId: bag.id });
    assert.deepEqual([...result.restoredTriageTransferLotIds].sort(), [a.transfer.id, b.transfer.id].sort());
    for (const transfer of [a.transfer, b.transfer]) {
      const lot = await lotById(store, transfer.id);
      assert.equal(lot.status, "waiting_store");
      assert.equal(lot.baggedIntoTransferLotId, "");
    }
    assert.equal(await lotById(store, bag.id), undefined);
    await assert.rejects(() => store.deleteBag({ userId: "owner-1", transferLotId: bag.id }), { message: "Lote de transferencia nao encontrado." });
  });
});

test("deleting a bag does not touch a triage transfer that no longer points to it", async () => {
  await withBagStore(async (store) => {
    const { transfer, bag } = await baggedTransfer(store);
    const db = await store.readDb();
    db.transferLots.find((lot) => lot.id === transfer.id).baggedIntoTransferLotId = "outra-bag";
    await store.writeDb(db);
    const result = await store.deleteBag({ userId: "owner-1", transferLotId: bag.id });
    assert.deepEqual(result.restoredTriageTransferLotIds, []);
    const after = await lotById(store, transfer.id);
    assert.equal(after.status, "bagged");
    assert.equal(after.baggedIntoTransferLotId, "outra-bag");
  });
});

test("deleting a released bag fails", async () => {
  await withBagStore(async (store) => {
    const { bag } = await baggedTransfer(store);
    const db = await store.readDb();
    db.transferLots.find((lot) => lot.id === bag.id).status = "waiting_store";
    await store.writeDb(db);
    await assert.rejects(() => store.deleteBag({ userId: "owner-1", transferLotId: bag.id }), { message: "So e possivel excluir a bag enquanto ela esta aberta." });
    const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    await assert.rejects(() => store.deleteBag({ userId: "owner-1", transferLotId: plain.id }), { message: "Este agrupamento nao e uma bag." });
  });
});

async function rediagnose(store, code, diagnosisCondition) {
  const item = await store.updateTriageDiagnosis({
    userId: "owner-1", code, operatorUserId: "operator-1",
    payload: { diagnosisCondition, diagnosis: "Aprovado", gradeAvaliada: "A" }
  });
  return store.createOrUpdateTriageTransfer({ userId: "owner-1", item, createdByUserId: "operator-1" });
}

test("rediagnosis to the same deposit keeps the laudo in the bag", async () => {
  await withBagStore(async (store) => {
    const { item, transfer, bag } = await baggedTransfer(store);
    const result = await rediagnose(store, item.code, "OK_COM_DETALHES");
    assert.equal(result.status, "updated");
    const after = await lotById(store, transfer.id);
    assert.equal(after.status, "bagged");
    assert.equal(after.baggedIntoTransferLotId, bag.id);
    assert.equal((await store.getTransferLotDetail("owner-1", bag.id)).items.length, 1);
  });
});

test("rediagnosis to another deposit takes the laudo out of an open bag", async () => {
  await withBagStore(async (store) => {
    const { item, transfer, bag } = await baggedTransfer(store);
    await rediagnose(store, item.code, "OK_VENDA_DIRETA");
    const after = await lotById(store, transfer.id);
    assert.equal(after.status, "waiting_store");
    assert.equal(after.baggedIntoTransferLotId, "");
    assert.equal(after.depositoDestino, "VENDA B2B");
    assert.equal((await store.getTransferLotDetail("owner-1", bag.id)).items.length, 0);
  });
});

test("rediagnosis of a laudo in a released bag is refused", async () => {
  await withBagStore(async (store) => {
    const { item, transfer, bag } = await baggedTransfer(store);
    const db = await store.readDb();
    db.transferLots.find((lot) => lot.id === bag.id).status = "waiting_store";
    await store.writeDb(db);
    await assert.rejects(() => rediagnose(store, item.code, "OK_VENDA_DIRETA"), { message: `Este laudo esta na bag ${bag.name}, ja liberada.` });
    const after = await lotById(store, transfer.id);
    assert.equal(after.status, "bagged");
    assert.equal(after.baggedIntoTransferLotId, bag.id);
    // o diagnostico tambem nao foi salvo
    const saved = (await store.readDb()).triageItems.find((candidate) => candidate.id === item.id);
    assert.equal(saved.diagnosisCondition, "OK_COM_DETALHES");
  });
});

test("syncing a bag returns unreceived laudos to their triage transfer", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const b = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    await scan(store, bag, b.item.code);
    const db = await store.readDb();
    db.transferLots.find((lot) => lot.id === bag.id).status = "waiting_store";
    await store.writeDb(db);
    await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: a.item.code });
    const result = await store.markTransferLotSynced("owner-1", bag.id);
    assert.deepEqual(result.restoredTriageTransferLotIds, [b.transfer.id]);
    const missing = await lotById(store, b.transfer.id);
    assert.equal(missing.status, "waiting_store");
    assert.equal(missing.baggedIntoTransferLotId, "");
    assert.equal((await lotById(store, a.transfer.id)).status, "bagged");
    assert.equal((await lotById(store, bag.id)).status, "synced");
    const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    assert.deepEqual((await store.markTransferLotSynced("owner-1", plain.id)).restoredTriageTransferLotIds, []);
  });
});

test("decrementing a laudo item in a bag is refused", async () => {
  await withBagStore(async (store) => {
    const { bag } = await baggedTransfer(store);
    const bagItem = (await store.getTransferLotDetail("owner-1", bag.id)).items[0];
    await assert.rejects(
      () => store.decrementTransferLotItem({ userId: "owner-1", transferLotId: bag.id, itemId: bagItem.id }),
      { message: "Para tirar o laudo da bag, exclua o item." }
    );
    assert.equal((await store.getTransferLotDetail("owner-1", bag.id)).items.length, 1);
  });
});

test("rediagnosis to a condition without transfer takes the laudo out of an open bag", async () => {
  const settings = bagTestSettings();
  settings.diagnosisOptions.push({ code: "SEM_TRANSFER", label: "Sem transferencia", destination: "LOJA", transferEnabled: false });
  await withBagStore(async (store) => {
    const { item, transfer, bag } = await baggedTransfer(store);
    const result = await rediagnose(store, item.code, "SEM_TRANSFER");
    assert.equal(result.status, "skipped");
    const after = await lotById(store, transfer.id);
    assert.equal(after.status, "waiting_store");
    assert.equal(after.baggedIntoTransferLotId, "");
    assert.equal((await store.getTransferLotDetail("owner-1", bag.id)).items.length, 0);
  }, { settings });
});

async function exitBagWithLaudo(store) {
  const laudo = await diagnosedLaudo(store, { sku: "SKU-EXIT", diagnosisCondition: "OK_LEILAO" });
  const bag = await newBag(store, "BIDU_LEILAO");
  await scan(store, bag, laudo.item.code);
  return { bag, laudo };
}

test("releasing an exit bag is refused", async () => {
  await withBagStore(async (store) => {
    const { bag } = await exitBagWithLaudo(store);
    await assert.rejects(store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id }), /Use Registrar saida para esta bag\./);
    assert.equal((await lotById(store, bag.id)).status, "open");
    const loja = await newBag(store, "LOJA");
    assert.equal((await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: loja.id })).lot.status, "waiting_store");
  });
});

test("dispatching an exit bag records auction, carrier and time and makes it ready to sync", async () => {
  await withBagStore(async (store) => {
    const { bag } = await exitBagWithLaudo(store);
    const { lot } = await store.registerBagDispatch({ userId: "owner-1", transferLotId: bag.id, auctionName: " Leilao X ", carrierName: " Joao ", dispatchedByUserId: "operator-1" });
    assert.equal(lot.status, "ready_sync");
    assert.equal(lot.dispatchAuction, "Leilao X");
    assert.equal(lot.dispatchCarrier, "Joao");
    assert.equal(lot.dispatchedByUserId, "operator-1");
    assert.ok(lot.dispatchedAt);
    assert.ok(lot.items.length > 0);
    assert.ok(lot.items.every((item) => item.quantidadeConferida === item.quantidade));
    await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: bag.id, auctionName: "A", carrierName: "B" }), /ja foi liberada ou enviada/);
  });
});

test("dispatch requires auction and carrier", async () => {
  await withBagStore(async (store) => {
    const { bag } = await exitBagWithLaudo(store);
    await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: bag.id, auctionName: "  ", carrierName: "Joao" }), /Informe para qual leilao vai\./);
    await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: bag.id, auctionName: "X", carrierName: " " }), /Informe quem levou\./);
    assert.equal((await lotById(store, bag.id)).status, "open");
  });
});

test("dispatch of a non-exit bag is refused", async () => {
  await withBagStore(async (store) => {
    const laudo = await diagnosedLaudo(store);
    const bag = await newBag(store, "LOJA");
    await scan(store, bag, laudo.item.code);
    await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: bag.id, auctionName: "X", carrierName: "Y" }), /so vale para bag de saida/);
    const empty = await newBag(store, "BIDU_LEILAO");
    await assert.rejects(store.registerBagDispatch({ userId: "owner-1", transferLotId: empty.id, auctionName: "X", carrierName: "Y" }), /Bag sem itens/);
  });
});

// ---- Revisao final: invariantes da bag ----

test("rule 6: an open triage transfer is absorbed into the bag", async () => {
  await withBagStore(async (store) => {
    const { item, transfer } = await diagnosedLaudo(store);
    const db = await store.readDb();
    db.transferLots.find((lot) => lot.id === transfer.id).status = "open";
    await store.writeDb(db);
    const bag = await newBag(store);
    const result = await scan(store, bag, item.code);
    assert.equal(result.baggedTriageTransferLotId, transfer.id);
    const absorbed = await lotById(store, transfer.id);
    assert.equal(absorbed.status, "bagged");
    assert.equal(absorbed.baggedIntoTransferLotId, bag.id);
  });
});

for (const status of ["divergent", "ready_sync"]) {
  test(`rule 6: a triage transfer already in receipt is refused (${status})`, async () => {
    await withBagStore(async (store) => {
      const { item, transfer } = await diagnosedLaudo(store);
      const db = await store.readDb();
      db.transferLots.find((lot) => lot.id === transfer.id).status = status;
      await store.writeDb(db);
      const bag = await newBag(store);
      await assert.rejects(() => scan(store, bag, item.code), { message: "O recebimento desta peca ja comecou em SOLDIM MATRIZ." });
      assert.equal((await lotById(store, transfer.id)).status, status);
      assert.equal((await lotById(store, bag.id)).items.length, 0);
    });
  });
}

test("a released bag does not take more laudos", async () => {
  await withBagStore(async (store) => {
    const first = await diagnosedLaudo(store);
    const second = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, first.item.code);
    await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
    await assert.rejects(() => scan(store, bag, second.item.code), { message: "Esta bag ja foi liberada." });
    assert.equal((await lotById(store, second.transfer.id)).status, "waiting_store");
    assert.equal((await lotById(store, bag.id)).items.length, 1);
  });
});

test("marking a bag synced with no piece received restores nothing (every piece went to Bling)", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const b = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    await scan(store, bag, b.item.code);
    await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
    const result = await store.markTransferLotSynced("owner-1", bag.id);
    assert.deepEqual(result.restoredTriageTransferLotIds, []);
    assert.equal((await lotById(store, a.transfer.id)).status, "bagged");
    assert.equal((await lotById(store, b.transfer.id)).status, "bagged");
  });
});

test("rediagnosis after the bag was synced is allowed and creates a new triage transfer", async () => {
  await withBagStore(async (store) => {
    const { item, transfer, bag } = await baggedTransfer(store);
    await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
    await store.receivePublicTransferLotScan({ transferLotId: bag.id, code: item.code });
    await store.markTransferLotSynced("owner-1", bag.id);
    const other = await rediagnose(store, item.code, "OK_VENDA_DIRETA");
    assert.equal(other.status, "created");
    assert.notEqual(other.lot.id, transfer.id);
    assert.equal(other.lot.status, "waiting_store");
    assert.equal(other.lot.depositoDestino, "VENDA B2B");
    const old = await lotById(store, transfer.id);
    assert.equal(old.status, "bagged");
    assert.equal(old.baggedIntoTransferLotId, bag.id);
    const same = await rediagnose(store, item.code, "OK_VENDA_DIRETA");
    assert.equal(same.status, "updated");
    assert.equal(same.lot.id, other.lot.id);
    const bagAfter = await lotById(store, bag.id);
    assert.equal(bagAfter.status, "synced");
    assert.equal(bagAfter.items.length, 1);
  });
});

test("rediagnosis to the same deposit after the bag was synced also creates a new triage transfer", async () => {
  await withBagStore(async (store) => {
    const { item, transfer, bag } = await baggedTransfer(store);
    await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
    await store.confirmPublicTransferLotTotal({ transferLotId: bag.id, receivedTotal: 1 });
    await store.markTransferLotSynced("owner-1", bag.id);
    const again = await rediagnose(store, item.code, "OK_COM_DETALHES");
    assert.equal(again.status, "created");
    assert.notEqual(again.lot.id, transfer.id);
    assert.equal((await lotById(store, transfer.id)).status, "bagged");
  });
});

async function dispatchedExitBag(store) {
  const laudo = await diagnosedLaudo(store, { diagnosisCondition: "OK_LEILAO" });
  const bag = await newBag(store, "BIDU_LEILAO");
  await scan(store, bag, laudo.item.code);
  await store.registerBagDispatch({ userId: "owner-1", transferLotId: bag.id, auctionName: "Leilao", carrierName: "Joao" });
  return { bag, laudo };
}

test("a dispatched exit bag is not received, confirmed, forced or reported at the destination", async () => {
  await withBagStore(async (store) => {
    const { bag, laudo } = await dispatchedExitBag(store);
    const message = "Bag de saida nao e recebida no destino.";
    const code = laudo.item.code;
    await assert.rejects(store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code }), { message });
    await assert.rejects(store.receivePublicTransferLotScan({ transferLotId: bag.id, code }), { message });
    await assert.rejects(store.forceReceivePublicTransferLotScan({ transferLotId: bag.id, code: "SKU-OUTRO", reason: "motivo qualquer" }), { message });
    await assert.rejects(store.confirmPublicTransferLotTotal({ transferLotId: bag.id, receivedTotal: 1 }), { message });
    await assert.rejects(store.reportTransferLotDivergence({ transferLotId: bag.id, type: "falta", description: "faltou peca" }), { message });
    const after = await lotById(store, bag.id);
    assert.equal(after.status, "ready_sync");
    assert.equal(after.divergenceCount, 0);
    assert.equal(after.receivedTotal, null);
  });
});

test("a dispatched exit bag stays not receivable after the owner unchecks the exit flag", async () => {
  await withBagStore(async (store) => {
    const { bag } = await dispatchedExitBag(store);
    const settings = bagTestSettings();
    settings.destinations = settings.destinations.map((destination) => ({ ...destination, exit: false }));
    await store.saveUserTriageTransferSettings("owner-1", settings);
    await assert.rejects(store.confirmPublicTransferLotTotal({ transferLotId: bag.id, receivedTotal: 1 }), { message: "Bag de saida nao e recebida no destino." });
  });
});

test("bag responses carry bagLabel and bagExit (delete item, release, decrement, confirm, public detail)", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const b = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    const scanned = await scan(store, bag, b.item.code);
    const deleted = await store.deleteTransferLotItem({ userId: "owner-1", transferLotId: bag.id, itemId: scanned.lot.items.find((item) => item.triageItemId === b.item.id).id });
    assert.equal(deleted.lot.bagLabel, "Loja");
    assert.equal(deleted.lot.bagExit, false);
    const db = await store.readDb();
    db.transferItems.push({ id: "sku-item", transferLotId: bag.id, sku: "SKU-SOLTO", quantidade: 2, quantidadeConferida: 0, createdAt: new Date().toISOString() });
    await store.writeDb(db);
    const decremented = await store.decrementTransferLotItem({ userId: "owner-1", transferLotId: bag.id, itemId: "sku-item" });
    assert.equal(decremented.lot.bagLabel, "Loja");
    await store.deleteTransferLotItem({ userId: "owner-1", transferLotId: bag.id, itemId: "sku-item" });
    const released = await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
    assert.equal(released.lot.bagLabel, "Loja");
    assert.equal((await store.getPublicTransferLotDetail(bag.id)).bagLabel, "Loja");
    const confirmed = await store.confirmPublicTransferLotTotal({ transferLotId: bag.id, receivedTotal: 1 });
    assert.equal(confirmed.lot.bagLabel, "Loja");
    assert.equal(confirmed.lot.bagExit, false);
    const exit = await newBag(store, "BIDU_LEILAO");
    assert.equal((await store.getPublicTransferLotDetail(exit.id)).bagExit, true);
  });
});

test("closing a bag with missing pieces restores only the unreceived laudos and does not call Bling", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const b = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    await scan(store, bag, b.item.code);
    const db = await store.readDb();
    db.transferLots.find((lot) => lot.id === bag.id).status = "checking";
    await store.writeDb(db);
    await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: a.item.code });
    const result = await store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id });
    assert.deepEqual(result.restoredTriageTransferLotIds, [b.transfer.id]);
    assert.equal(result.lot.status, "synced");
    assert.ok(result.lot.syncedAt);
    assert.equal((await lotById(store, bag.id)).status, "synced");
    const missing = await lotById(store, b.transfer.id);
    assert.equal(missing.status, "waiting_store");
    assert.equal(missing.baggedIntoTransferLotId, "");
    assert.equal((await lotById(store, a.transfer.id)).status, "bagged");
  });
});

test("closing an untouched bag restores every laudo", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const b = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    await scan(store, bag, b.item.code);
    const db = await store.readDb();
    db.transferLots.find((lot) => lot.id === bag.id).status = "waiting_store";
    await store.writeDb(db);
    const result = await store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id });
    assert.deepEqual([...result.restoredTriageTransferLotIds].sort(), [a.transfer.id, b.transfer.id].sort());
    assert.equal((await lotById(store, a.transfer.id)).status, "waiting_store");
    assert.equal((await lotById(store, b.transfer.id)).status, "waiting_store");
  });
});

test("closing an exit bag or a synced bag is refused", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    const db = await store.readDb();
    const stored = db.transferLots.find((lot) => lot.id === bag.id);
    stored.status = "waiting_store";
    stored.dispatchedAt = "2026-12-04T10:00:00.000Z";
    await store.writeDb(db);
    await assert.rejects(() => store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id }), { message: "So bag recebida no destino pode ser fechada com faltantes." });
    const plain = await store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", depositoOrigem: "Geral", depositoDestino: "Loja X" });
    await assert.rejects(() => store.closeBagWithMissing({ userId: "owner-1", transferLotId: plain.id }), { message: "So bag recebida no destino pode ser fechada com faltantes." });
    const db2 = await store.readDb();
    const again = db2.transferLots.find((lot) => lot.id === bag.id);
    delete again.dispatchedAt;
    await store.writeDb(db2);
    await store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id });
    await assert.rejects(() => store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id }), { message: "Esta bag ja foi enviada." });
  });
});

test("closing a bag with nothing missing just marks it synced", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const b = await diagnosedLaudo(store, { sku: "SKU-BAG-2" });
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    await scan(store, bag, b.item.code);
    await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
    await store.reportTransferLotDivergence({ transferLotId: bag.id, type: "falta", description: "faltou uma caixa" });
    await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: a.item.code });
    await store.receiveTransferLotScan({ userId: "owner-1", transferLotId: bag.id, code: b.item.code });
    const result = await store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id });
    assert.deepEqual(result.restoredTriageTransferLotIds, []);
    assert.equal(result.lot.status, "synced");
    assert.equal((await lotById(store, bag.id)).status, "synced");
    assert.equal((await lotById(store, a.transfer.id)).status, "bagged");
    assert.equal((await lotById(store, b.transfer.id)).status, "bagged");
  });
});

test("closing a bag that was never released or was confirmed by total is refused", async () => {
  await withBagStore(async (store) => {
    const a = await diagnosedLaudo(store);
    const bag = await newBag(store);
    await scan(store, bag, a.item.code);
    await assert.rejects(() => store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id }), { message: "Bag ainda aberta: exclua a bag ou libere antes de fechar." });
    assert.equal((await lotById(store, bag.id)).status, "open");
    assert.equal((await lotById(store, a.transfer.id)).status, "bagged");
    await store.releaseTransferLotForStore({ userId: "owner-1", transferLotId: bag.id });
    await store.confirmPublicTransferLotTotal({ transferLotId: bag.id, receivedTotal: 1, reporterName: "Loja" });
    await assert.rejects(() => store.closeBagWithMissing({ userId: "owner-1", transferLotId: bag.id }), { message: "Bag conferida pelo total: ela fecha quando o envio ao Bling da fila terminar." });
    assert.equal((await lotById(store, bag.id)).status, "ready_sync");
  });
});
