// Regras puras de bag (agrupamento de transferencia tipado por destino da triagem).
// Nao importa src/store.js: o store importa daqui.

export function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function normalizeCode(value) {
  return String(value || "").trim().toUpperCase();
}

export function destinationDepositName(settings, destinationCode) {
  const code = normalizeCode(destinationCode);
  return (settings?.destinations || []).find((destination) => destination.code === code)?.depositName || "";
}

export function findTriageDiagnosisOption(settings, diagnosisCondition) {
  const code = normalizeCode(diagnosisCondition);
  return (settings?.diagnosisOptions || []).find((option) => option.code === code) || null;
}

export function bagDestinationOf(settings, destinationCode) {
  const code = normalizeCode(destinationCode);
  const destination = (settings?.destinations || []).find((item) => item.code === code);
  if (!destination) throw new Error("Tipo de bag nao configurado.");
  const label = destination.label || destination.code;
  const depositoDestino = String(destination.depositName || "").trim();
  if (!depositoDestino) throw new Error(`Configure o deposito do destino ${label}.`);
  const depositoOrigem = String(settings?.defaultOriginDeposit || "").trim();
  if (normalizeText(depositoOrigem) === normalizeText(depositoDestino)) throw new Error("Origem e destino precisam ser diferentes.");
  return { code: destination.code, label, depositoOrigem, depositoDestino, exit: Boolean(destination.exit) };
}

export function laudoDepositFor(settings, triageItem) {
  const rule = findTriageDiagnosisOption(settings, triageItem?.diagnosisCondition);
  if (!rule?.transferEnabled) return null;
  const deposit = String(rule.depositDestination || destinationDepositName(settings, rule.destination || triageItem?.destination) || "").trim();
  return deposit || null;
}

export function assertLaudoFitsBag(settings, triageItem, bag) {
  if (triageItem?.status !== "diagnosticado") throw new Error("Item de triagem ainda nao possui laudo salvo.");
  const laudoDeposit = laudoDepositFor(settings, triageItem);
  if (!laudoDeposit) throw new Error("Laudo sem destino configurado.");
  if (normalizeText(laudoDeposit) !== normalizeText(bag.depositoDestino)) {
    throw new Error(`Este laudo e de ${laudoDeposit}, nao de ${bag.depositoDestino}.`);
  }
}

// Itens (e quantidades) que vao ao Bling numa transferencia em lote. Usado pela rota de sync, pela fila
// e por markTransferLotSynced (que devolve a waiting_store so os laudos que NAO foram ao Bling).
// Sem nenhuma peca conferida, vai a quantidade planejada inteira; com alguma conferida, so o conferido.
export function transferItemsForBling(lot, { requireReceived = false } = {}) {
  const hasReceived = (lot?.items || []).some((item) => Number(item.quantidadeConferida || 0) > 0);
  return (lot?.items || [])
    .map((item) => ({
      ...item,
      quantidade: Number(requireReceived || hasReceived ? item.quantidadeConferida || 0 : item.quantidade || 0)
    }))
    .filter((item) => Number(item.quantidade || 0) > 0);
}

// Laudos da bag que nao foram ao Bling pela regra de transferItemsForBling (com requireReceived e nada
// conferido o envio e recusado antes do Bling, entao a regra sem requireReceived cobre os dois casos).
// Fechar com faltantes nao envia nada ao Bling: requireReceived devolve tudo que nao foi conferido.
export function bagTriageItemIdsNotSentToBling(items, { requireReceived = false } = {}) {
  const sent = new Map(transferItemsForBling({ items }, { requireReceived }).map((item) => [item.id, Number(item.quantidade || 0)]));
  const ids = new Set();
  for (const item of items || []) {
    if (!item.triageItemId) continue;
    if ((sent.get(item.id) || 0) < Number(item.quantidade || 0)) ids.add(item.triageItemId);
  }
  return [...ids].sort();
}

export const EXIT_BAG_RECEIVE_REFUSAL = "Bag de saida nao e recebida no destino.";
export const BAG_TOTAL_MISMATCH_REFUSAL = "Total diferente do esperado: confira a bag peca a peca pelo laudo.";
export const BAG_TOTAL_AFTER_PIECES_REFUSAL = "A conferencia desta bag ja comecou peca a peca: continue pelo laudo.";
// Confirmar total de bag: se o envio nao entra na fila, a conferencia e desfeita (nada foi ao Bling).
export const BAG_TOTAL_QUEUE_FAILED = "Envio ao Bling nao entrou na fila: a conferencia pelo total foi desfeita. Tente de novo.";
export const BAG_TOTAL_QUEUE_UNDO_FAILED = "Envio ao Bling nao entrou na fila e a conferencia pelo total nao foi desfeita. Avise o suporte.";
// Fechar bag: a conferida pelo total fecha pela fila do Bling; a ainda aberta nao foi liberada.
export const BAG_CLOSE_TOTAL_REFUSAL = "Bag conferida pelo total: ela fecha quando o envio ao Bling da fila terminar.";
export const BAG_CLOSE_OPEN_REFUSAL = "Bag ainda aberta: exclua a bag ou libere antes de fechar.";

// Bag de saida: pelo destino marcado como saida ou, depois de despachada, pela saida registrada
// (vale mesmo se o dono desmarcar a saida depois).
export function isExitBag(lot, settings) {
  if (!lot?.bagDestination) return false;
  if (lot.dispatchedAt) return true;
  return (settings?.destinations || []).some((destination) => destination.code === lot.bagDestination && destination.exit);
}

// Caminho do QR: bag de saida abre o detalhe da bag; o resto abre o recebimento da loja.
export function transferQrPath(lot) {
  const id = encodeURIComponent(lot?.id || "");
  return lot?.bagDestination && (lot.bagExit || lot.dispatchedAt) ? `/transferencias/${id}` : `/transferencias/${id}/loja`;
}

export const BAG_KIT_REFUSAL = "Bag nao vira produto no Bling.";
export const BAG_SYNC_REFUSAL = "Bag nao usa envio manual ao Bling; receba peca a peca.";
export const BAG_FORCE_RECEIVE_REFUSAL = "Peca fora da bag: receba como transferencia comum.";

// Envio manual ao Bling pela tela do agrupamento: bag nunca vira kit e nunca usa envio manual
// (recebimento peca a peca ou total; saida pelo Registrar saida).
export function bagManualBlingRefusal(lot, action) {
  if (!lot?.bagDestination) return "";
  if (action === "kit") return BAG_KIT_REFUSAL;
  if (action === "sync") return BAG_SYNC_REFUSAL;
  return "";
}

// Peca forcada (fora do previsto) nao entra em bag: so em transferencia comum.
export function bagForceReceiveRefusal(lot) {
  return lot?.bagDestination ? BAG_FORCE_RECEIVE_REFUSAL : "";
}
