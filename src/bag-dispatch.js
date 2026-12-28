import { BAG_TOTAL_QUEUE_FAILED, BAG_TOTAL_QUEUE_UNDO_FAILED } from "./bags.js";

// Envio de uma estrutura de transferencia ao Bling, compartilhado pela rota de sync e pela saida de bag.
// Dependencias injetadas para a rota usar as reais e o teste usar um Bling falso.
// So falhas ANTES/DENTRO da chamada ao Bling enfileiram nova tentativa; depois dela o estoque ja mexeu.
export async function syncTransferLotToBling({ userId, lot, user }, deps) {
  const { getRequiredBlingCredentials, syncBlingStockTransfers, saveIntegration, markTransferLotSynced,
    enqueueStockTransferSync, transferItemsForBling } = deps;
  const observacao = `Transferencia Etiquefacil ${lot.name}`;
  // Envio pela metade na fila: mandar tudo de novo por aqui moveria em dobro o que ja foi.
  if (await deps.hasStartedStockTransfer?.(lot.id)) {
    return { status: 409, body: { ok: false, error: "Parte deste agrupamento ja foi enviada ao Bling e o restante esta na fila. Nao envie de novo." } };
  }
  let blingDone = false;
  let progresso = null;
  try {
    if (!lot.items.length) throw new Error("Nenhum item bipado nesta estrutura.");
    const items = transferItemsForBling(lot, { requireReceived: true });
    if (!items.length) throw new Error("Nenhum item aceito fisicamente nesta estrutura.");
    const integration = await getRequiredBlingCredentials(userId);
    const result = await syncBlingStockTransfers({
      integration,
      items,
      depositoOrigemName: lot.depositoOrigem,
      depositoDestinoName: lot.depositoDestino,
      observacao,
      saveIntegration: (payload) => saveIntegration(userId, payload),
      saveProgress: async (atual) => { progresso = atual; }
    });
    blingDone = true;
    const synced = await markTransferLotSynced(userId, lot.id);
    await recordBagMissingTriage(deps, {
      ownerUserId: userId,
      actorUserId: operatorActorId(user),
      transferLotId: lot.id,
      restoredIds: synced?.restoredTriageTransferLotIds
    });
    return { status: 200, body: result };
  } catch (error) {
    if (blingDone) {
      console.error(`Estoque movido no Bling, mas a bag ${lot.id} nao foi marcada como enviada:`, error);
      return { status: 500, body: { ok: false, error: "Estoque movido no Bling, mas a bag nao foi marcada como enviada. Avise o suporte." } };
    }
    try {
      const items = transferItemsForBling(lot, { requireReceived: true });
      if (items.length) {
        await enqueueStockTransferSync({ userId, lot, items, observacao, errorMessage: error.message, markLotSynced: true, actorUserId: operatorActorId(user), ...(progresso ? { progresso } : {}) });
        return {
          status: 202,
          body: {
            ok: false,
            queued: true,
            error: `Estrutura de transferencia no Bling ficou na fila para tentar novamente: ${error.message}`,
            lot
          }
        };
      }
    } catch (queueError) {
      console.error("Falha ao enfileirar transferencia Bling:", queueError);
    }
    throw error;
  }
}

export async function dispatchBagAndSync({ userId, transferLotId, auctionName, carrierName, dispatchedByUserId, user }, deps) {
  // Erros daqui (validacao, bag errada) voltam ao chamador sem tocar no Bling.
  await deps.registerBagDispatch({ userId, transferLotId, auctionName, carrierName, dispatchedByUserId });
  const lot = await deps.getTransferLotDetail(userId, transferLotId);
  const outcome = await syncTransferLotToBling({ userId, lot, user }, deps);
  if (outcome.status === 200 || outcome.status === 202) {
    try {
      await deps.recordActivity(user, "bag_dispatch", { transferLotId: lot.id, auctionName: lot.dispatchAuction, carrierName: lot.dispatchCarrier });
    } catch (activityError) {
      console.warn("Falha ao registrar bag_dispatch:", activityError?.message || activityError);
    }
  }
  return outcome;
}

// Operador da sessao; dono (ou sem sessao) da null e a atividade cai no dono como ator.
export function operatorActorId(user) {
  const role = user?.role || (user?.parentUserId ? "operator" : "owner");
  return ["operator", "account_admin"].includes(role) ? user?.id || null : null;
}

// bag_missing_triage para cada laudo devolvido; auditoria nunca derruba quem ja mexeu no Bling.
export async function recordBagMissingTriage(deps, { ownerUserId, actorUserId = null, transferLotId, restoredIds = [] }) {
  for (const triageTransferLotId of restoredIds || []) {
    try {
      await deps.recordWorkspaceActivity({
        ownerUserId,
        operatorUserId: actorUserId || ownerUserId,
        action: "bag_missing_triage",
        metadata: { transferLotId, triageTransferLotId }
      });
    } catch (activityError) {
      console.warn("Falha ao registrar bag_missing_triage:", activityError?.message || activityError);
    }
  }
}

// Conferencia pelo total (rotas /confirm-total): confirma, enfileira o envio ao Bling e a fila marca a
// estrutura como sincronizada. Em bag, a store so aceita total igual e marca cada peca como conferida.
// Bag: se o envio nao entrar na fila, desfaz a confirmacao (nada foi ao Bling) e responde erro; assim
// "conferido" numa bag e sempre "movido no Bling ou na fila". Transferencia comum segue como sempre.
export async function confirmTotalAndQueue({ transferLotId, receivedTotal, reporterName, observacaoFor, actorUserId = null }, deps) {
  const { bagUndo, ...result } = await deps.confirmPublicTransferLotTotal({ transferLotId, receivedTotal, reporterName });
  let queuedJob;
  try {
    const items = deps.transferItemsForBling(result.lot);
    queuedJob = await deps.enqueueStockTransferSync({
      userId: result.lot.userId,
      lot: result.lot,
      items,
      observacao: observacaoFor(result.lot),
      errorMessage: "Transferencia aceita fisicamente aguardando envio ao Bling.",
      markLotSynced: true,
      actorUserId
    });
  } catch (queueError) {
    if (!result.lot?.bagDestination) throw queueError;
    console.warn(`Envio da bag ${transferLotId} nao entrou na fila; desfazendo a conferencia pelo total:`, queueError?.message || queueError);
    try {
      await deps.undoBagTotalConfirmation({ transferLotId, ...bagUndo });
    } catch (undoError) {
      console.error(`Bag ${transferLotId} conferida pelo total sem envio ao Bling e sem desfazer:`, undoError);
      throw new Error(BAG_TOTAL_QUEUE_UNDO_FAILED);
    }
    throw new Error(BAG_TOTAL_QUEUE_FAILED);
  }
  deps.scheduleBlingSyncQueue?.();
  return { result, transfer: { ok: false, queued: true, status: "queued", jobId: queuedJob?.id } };
}

// Bipagem de recebimento pela tela publica: cada peca vai ao Bling na hora; a ultima fecha a estrutura.
// Depois que o Bling moveu a peca, falha ao marcar a estrutura nao enfileira outro envio nem desfaz a bipagem.
export async function receivePieceAndSync({ transferLotId, code, wmsLocation = "", receive = null, observacaoFor = null, actorUserId = null }, deps) {
  let result = null;
  const observacaoOf = (lot) => (observacaoFor ? observacaoFor(lot) : `Transferencia Etiquefacil ${lot.name} - conferencia QR`);
  try {
    result = await (receive || deps.receivePublicTransferLotScan)({ transferLotId, code, wmsLocation });
    // bag: relato de divergencia nao muda o que vai ao Bling (so o conferido), entao a ultima peca fecha a bag;
    // transferencia comum com relato continua sem fechar aqui.
    const closes = Number(result.lot?.totalPending || 0) === 0 && (Boolean(result.lot?.bagDestination) || !Number(result.lot?.divergenceCount || 0));
    let transfer;
    let blingDone = false;
    try {
      transfer = await deps.syncSingleReceivedTransferItem(result.lot, result.item, observacaoFor ? { observacao: observacaoOf(result.lot) } : undefined);
      blingDone = true;
      if (closes) {
        const synced = await deps.markTransferLotSynced(result.lot.userId, result.lot.id);
        result.lot.status = "synced";
        await recordBagMissingTriage(deps, { ownerUserId: result.lot.userId, transferLotId: result.lot.id, restoredIds: synced?.restoredTriageTransferLotIds });
      }
    } catch (blingError) {
      if (blingDone) {
        console.error(`Peca movida no Bling, mas a estrutura ${result.lot.id} nao foi marcada como enviada:`, blingError);
        return { ...result, transfer };
      }
      await deps.enqueueStockTransferSync({
        userId: result.lot.userId,
        lot: result.lot,
        items: [{ ...result.item, quantidade: 1 }],
        observacao: observacaoOf(result.lot),
        errorMessage: blingError.message,
        markLotSynced: closes,
        ...(actorUserId ? { actorUserId } : {})
      });
      transfer = { ok: false, queued: true, error: blingError.message };
    }
    return { ...result, transfer };
  } catch (error) {
    if (result?.item?.id) await deps.undoPublicTransferLotScan({ transferLotId, itemId: result.item.id }).catch(() => null);
    throw error;
  }
}

// Bipagem autenticada (tela de WMS/aceite): bag confere e move a peca no Bling como a rota publica;
// transferencia comum so confere, como sempre. Desfazer em falha antes do Bling usa undoPublicTransferLotScan
// (so depende de lote e item, vale para a bipagem autenticada tambem).
export async function receiveScanForOperator({ userId, transferLotId, code, wmsLocation = "", observacaoFor = null, actorUserId = null }, deps) {
  const lot = await deps.getTransferLotDetail(userId, transferLotId);
  const receive = (args) => deps.receiveTransferLotScan({ userId, ...args });
  if (!lot?.bagDestination) return receive({ transferLotId, code, wmsLocation });
  return receivePieceAndSync({ transferLotId, code, wmsLocation, receive, observacaoFor, actorUserId }, deps);
}

// Job stock_transfer da fila: Bling, depois marca a estrutura (se pedido) e registra os laudos devolvidos.
export async function runStockTransferJob({ job, integration }, deps) {
  const payload = job.payload || {};
  await deps.syncBlingStockTransfers({
    integration,
    items: payload.items || [],
    depositoOrigemName: payload.depositoOrigemName,
    depositoDestinoName: payload.depositoDestinoName,
    observacao: payload.observacao || "Transferencia pendente da fila Etiquefacil",
    saveIntegration: (data) => deps.saveIntegration(job.userId, data),
    progresso: payload.progresso || null,
    ...(deps.saveStockTransferProgress ? { saveProgress: (progresso) => deps.saveStockTransferProgress(job.id, progresso) } : {})
  });
  if (!payload.transferLotId || !payload.markLotSynced) return;
  // Daqui em diante o Bling ja moveu: falha ao marcar ou registrar so loga; o job conta como concluido
  // (relancar faria a fila mover o lote inteiro de novo).
  try {
    const synced = await deps.markTransferLotSynced(job.userId, payload.transferLotId);
    await recordBagMissingTriage(deps, {
      ownerUserId: job.userId,
      actorUserId: payload.actorUserId || null,
      transferLotId: payload.transferLotId,
      restoredIds: synced?.restoredTriageTransferLotIds
    });
  } catch (error) {
    console.error(`Estoque movido no Bling pela fila, mas a estrutura ${payload.transferLotId} nao foi marcada como enviada:`, error);
  }
}
