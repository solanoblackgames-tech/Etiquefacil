import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
export function bagTestSettings(overrides = {}) {
  return {
    enabled: true,
    defaultOriginDeposit: "Geral",
    destinations: [
      { code: "LOJA", label: "Loja", depositName: "SOLDIM MATRIZ" },
      { code: "VENDA_B2B", label: "Venda B2B", depositName: "VENDA B2B" },
      { code: "BIDU_LEILAO", label: "Bidu Leilao", depositName: "BIDU LEILAO", exit: true }
    ],
    diagnosisOptions: [
      { code: "OK_COM_DETALHES", label: "OK com detalhes", destination: "LOJA", transferEnabled: true },
      { code: "OK_VENDA_DIRETA", label: "OK venda direta", destination: "VENDA_B2B", transferEnabled: true },
      { code: "OK_LEILAO", label: "OK leilao", destination: "BIDU_LEILAO", transferEnabled: true }
    ],
    ...overrides
  };
}

// Roda `body` numa pasta temporaria com dono + operador e a triagem configurada (JSON store).
export async function withBagStore(body, { settings = bagTestSettings() } = {}) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-bags-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${Math.random()}-bags`;
    const store = await import(storeUrl.href);
    await store.writeDb({
      users: [
        { id: "owner-1", role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-08-27T00:00:00.000Z" },
        { id: "operator-1", parentUserId: "owner-1", role: "operator", operatorCode: 1001, name: "Ana", email: "ana@example.com", createdAt: "2026-08-27T00:01:00.000Z" }
      ],
      lots: [], products: [], rzItems: [], scans: [], labels: [], blingIntegrations: [],
      appSettings: {}, userSettings: [], transferLots: [], transferItems: [],
      transferForcedOccurrences: [], transferDivergenceReports: [], operatorActivities: [],
      operatorInvites: [], catalogProducts: [], catalogRequests: [], catalogRejectedRequests: [],
      noSheetSuggestions: [], triageItems: [], triageEvents: []
    });
    await store.saveUserTriageTransferSettings("owner-1", settings);
    return await body(store);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
  }
}

let bagSerialSequence = 0;
export async function diagnosedLaudo(store, { sku = "SKU-BAG", diagnosisCondition = "OK_COM_DETALHES", withTransfer = true } = {}) {
  const created = await store.createTriageItem({
    userId: "owner-1",
    createdByUserId: "operator-1",
    operatorUserId: "operator-1",
    payload: {
      serial: `SN-BAG-${++bagSerialSequence}`, ean: "7891234567890", alturaCaixa: 10, larguraCaixa: 20,
      comprimentoCaixa: 30, pesoCaixa: 1.5, sku, descricao: `Produto ${sku}`
    }
  });
  const item = await store.updateTriageDiagnosis({
    userId: "owner-1", code: created.code, operatorUserId: "operator-1",
    payload: { diagnosisCondition, diagnosis: "Aprovado", gradeAvaliada: "A", diagnosisPhoto: "data:image/jpeg;base64,/9j/4AAQ" } // sem foto a bag nao fecha
  });
  const transfer = withTransfer
    ? (await store.createOrUpdateTriageTransfer({ userId: "owner-1", item, createdByUserId: "operator-1" })).lot
    : null;
  return { item, transfer };
}

export const newBag = (store, bagDestination = "LOJA") => store.createTransferLot({ userId: "owner-1", createdByUserId: "operator-1", bagDestination });
export const scan = (store, bag, code) => store.scanTransferLot({ userId: "owner-1", transferLotId: bag.id, code });
export const lotById = async (store, id) => (await store.listTransferLots("owner-1")).find((lot) => lot.id === id);

// Fila que grava o job (como enqueueStockTransferSync do server.js) e depois lanca: resposta perdida apos o commit.
export function enqueueThenThrow(store) {
  return async ({ userId, lot, items, observacao, errorMessage, markLotSynced = false }) => {
    const key = items.length === 1 && items[0]?.id ? items[0].id : "all";
    await store.enqueueBlingSyncJob({
      userId, lotId: null, productId: `transfer:${lot.id}:${key}`, sku: `TRANSFER-${lot.id}-${key}`, type: "stock_transfer",
      payload: { transferLotId: lot.id, items, depositoOrigemName: lot.depositoOrigem, depositoDestinoName: lot.depositoDestino, observacao, markLotSynced },
      errorMessage
    });
    throw new Error("resposta perdida depois do commit");
  };
}
