import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// TV e "Equipe": uma peca conta uma vez, para quem fez. Painel operacional: o bipado de produto sem
// operador (planilha importada) vai para quem bipou, nao para a conta principal.

async function withStore(name, data, body) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `etiquefacil-${name}-`));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${name}`;
    const store = await import(storeUrl.href);
    await store.writeDb({ scans: [], labels: [], transferLots: [], transferItems: [], transferDivergenceReports: [], triageItems: [], ...data });
    await body(store);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

const USERS = [
  { id: "owner-1", tenantId: "owner-1", tenantName: "Loja", role: "owner", name: "Loja", email: "loja@example.com", createdAt: "2026-07-01T00:00:00.000Z" },
  { id: "op-1", tenantId: "owner-1", tenantName: "Loja", parentUserId: "owner-1", role: "operator", operatorCode: 1001, name: "Ana", email: "ana@example.com", createdAt: "2026-07-01T00:00:00.000Z" },
  { id: "op-2", tenantId: "owner-1", tenantName: "Loja", parentUserId: "owner-1", role: "operator", operatorCode: 1002, name: "Bia", email: "bia@example.com", createdAt: "2026-07-01T00:00:00.000Z" }
];

test("TV: cadastro sem planilha e bipagem que falhou nao contam em dobro", async () => {
  let n = 0;
  const activity = (action, metadata) => ({ id: `a${++n}`, ownerUserId: "owner-1", operatorUserId: "op-1", action, metadata, createdAt: "2026-10-02T12:00:00.000Z" });
  await withStore("tv-contagem", {
    users: USERS,
    lots: [],
    products: [],
    rzItems: [],
    operatorActivities: [
      // cadastro manual no lote sem planilha: 1 peca (scan_ml cadastro_manual + create do mesmo item)
      activity("scan_ml", { source: "diverse_lot", status: "cadastro_manual", codigoMl: "ML1" }),
      activity("create_manual_product", { source: "diverse_lot", codigoMl: "ML1" }),
      // conferencia nova: bipagem falhou e virou excedente pelo historico: 1 peca
      activity("scan_ml", { codigoMl: "ML2", status: "historico" }),
      activity("create_external_excess", { codigoMl: "ML2", status: "criado" }),
      // conferencia nova: bipagem falhou e virou cadastro manual: 1 peca
      activity("scan_ml", { codigoMl: "ML3", status: "desconhecido" }),
      activity("create_manual_product", { codigoMl: "ML3", status: "criado" }),
      // conferencia nova com sucesso: 1 peca
      activity("scan_ml", { codigoMl: "ML4", status: "ok" }),
      // evento antigo, sem status: segue a regra antiga (bipagem conta, excedente nao)
      activity("scan_ml", { codigoMl: "ML5" }),
      activity("create_external_excess", { codigoMl: "ML5" })
    ]
  }, async (store) => {
    const ranking = await store.getTvOperatorRanking("owner-1", new Date("2026-10-02T15:00:00.000Z"));
    const conference = ranking.stages.find((stage) => stage.key === "conference");
    assert.deepEqual(conference.month, [{ name: "Ana", items: 5 }]);
    assert.deepEqual(conference.today, [{ name: "Ana", items: 5 }]);
  });
});

test("painel operacional: bipado de produto da planilha vai para quem bipou", async () => {
  const today = new Date().toISOString();
  const scan = (id, operatorUserId, metadata) => ({ id, ownerUserId: "owner-1", operatorUserId, action: "scan_ml", metadata: { lotId: "lot-1", ...metadata }, createdAt: today });
  await withStore("operacional-credito", {
    users: USERS,
    lots: [{ id: "lot-1", userId: "owner-1", nomeArquivo: "Lote 1", fornecedor: "", prefixoSku: "SKU", percentualArremate: 0, proximoSequencialSku: 9, createdAt: today }],
    products: [
      // planilha, sem operador: 3 conferidas (2 pela Ana pelo codigo, 1 pela Bia pelo productId)
      { id: "p-sheet", lotId: "lot-1", createdByUserId: null, operatorUserId: null, codigoMl: "ML-SHEET", sku: "SKU1", descricao: "Planilha", valorUnit: 10, precoCusto: 4, qtdTotal: 4, origem: "planilha", createdAt: today },
      // cadastrado pela Bia: continua com ela
      { id: "p-bia", lotId: "lot-1", createdByUserId: "op-2", operatorUserId: "op-2", codigoMl: "ML-BIA", sku: "SKU2", descricao: "Da Bia", valorUnit: 20, precoCusto: 5, qtdTotal: 1, origem: "lote_sem_planilha_manual", createdAt: today }
    ],
    rzItems: [
      { id: "rz-1", lotId: "lot-1", productId: "p-sheet", codigoRz: "RZ-1", qtdEsperada: 4, qtdConferida: 3, tipoItem: "esperado", valorTotal: 40, createdAt: today },
      { id: "rz-2", lotId: "lot-1", productId: "p-bia", codigoRz: "PALLET", qtdEsperada: 1, qtdConferida: 1, tipoItem: "lote_sem_planilha", valorTotal: 20, createdAt: today }
    ],
    operatorActivities: [
      scan("s1", "op-1", { codigoMl: "ml-sheet", status: "ok" }),
      scan("s2", "op-1", { codigoMl: "SKU1" }),
      scan("s3", "op-2", { productId: "p-sheet", source: "plus_button", status: "ok" }),
      // bipagem que falhou nao credita
      scan("s4", "op-2", { codigoMl: "ML-SHEET", status: "outro_rz" })
    ]
  }, async (store) => {
    const stats = await store.getOperationalDashboardStats("owner-1", {});
    const byId = new Map(stats.operators.map((row) => [row.operatorId, row]));
    assert.equal(byId.get("op-1").lotCheckedQty, 2);
    assert.equal(byId.get("op-1").lotCheckedValue, 20);
    assert.equal(byId.get("op-1").lotCheckedCost, 8);
    assert.equal(byId.get("op-2").lotCheckedQty, 2, "1 da planilha + 1 do produto dela");
    assert.equal(byId.get("owner-1")?.lotCheckedQty || 0, 0);
    // o total do lote nao muda: so muda quem recebe o credito
    const total = stats.operators.reduce((sum, row) => sum + row.lotCheckedQty, 0);
    assert.equal(total, 4);
  });
});
