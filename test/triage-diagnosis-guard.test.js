import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  TRIAGE_STRICT_OK_ALLOWED_GRADES,
  triageDiagnosisBlockReason
} from "../src/triage-diagnosis-guard.js";

const FOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==";

const OK = "OK_VENDA_DIRETA";
const allowedGrade = TRIAGE_STRICT_OK_ALLOWED_GRADES[0];

test("OK venda direta exige a grade avaliada", () => {
  assert.match(triageDiagnosisBlockReason({ diagnosisCondition: OK, gradeAvaliada: "", diagnosis: "" }), /informe a grade/);
  assert.match(triageDiagnosisBlockReason({ diagnosisCondition: OK }), /informe a grade/);
});

test("OK venda direta recusa grade fora da lista aceita", () => {
  assert.match(triageDiagnosisBlockReason({ diagnosisCondition: OK, gradeAvaliada: "D", diagnosis: "" }), /Grade D nao pode/);
});

test("OK venda direta com grade aceita e sem detalhe passa", () => {
  assert.equal(triageDiagnosisBlockReason({ diagnosisCondition: OK, gradeAvaliada: allowedGrade, diagnosis: "" }), "");
  assert.equal(triageDiagnosisBlockReason({ diagnosisCondition: OK, gradeAvaliada: allowedGrade, diagnosis: "tela ok, caixa original" }), "");
});

test("OK venda direta recusa descricao que cita detalhe ou avaria (casos reais da operacao)", () => {
  for (const diagnosis of [
    "quebrado ,marca de uso",
    "tela ok, moldura atras com detalhe\nloja",
    "tela ok, alguns detalhes loja",
    "detalhe pequeno na tela mais nao e por fora, tela ok por fora",
    "Linha na tela",
    "RISCO na moldura",
    "arranhões leves"
  ]) {
    assert.match(
      triageDiagnosisBlockReason({ diagnosisCondition: OK, gradeAvaliada: allowedGrade, diagnosis }),
      /descricao cita/,
      diagnosis
    );
  }
});

test("negacao antes da palavra nao conta como avaria", () => {
  for (const diagnosis of ["sem detalhe", "Sem detalhes", "sem nenhum risco", "nenhuma marca", "nao tem arranhao", "tela sem linha"]) {
    assert.equal(
      triageDiagnosisBlockReason({ diagnosisCondition: OK, gradeAvaliada: allowedGrade, diagnosis }),
      "",
      diagnosis
    );
  }
});

test("outros laudos nao sao afetados pela trava", () => {
  for (const diagnosisCondition of ["OK_COM_DETALHES", "RMA", "QUEBRADO_DANIFICADO", "NAO_LIGA", "OK_FUNCIONANDO"]) {
    assert.equal(triageDiagnosisBlockReason({ diagnosisCondition, gradeAvaliada: "", diagnosis: "linha na tela" }), "", diagnosisCondition);
  }
});

async function withTriageStore(suffix, run) {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `etiquefacil-guard-${suffix}-`));

  process.chdir(tempDir);
  delete process.env.DATABASE_URL;

  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${suffix}`;
    const store = await import(storeUrl.href);
    await store.writeDb({
      users: [
        { id: "owner-1", name: "Usuario", email: "user@example.com" },
        { id: "operator-1", name: "Operador 1", email: "op1@example.com", parentUserId: "owner-1", role: "operator" }
      ],
      lots: [],
      products: [],
      rzItems: [],
      scans: [],
      labels: [],
      blingIntegrations: [],
      appSettings: {},
      transferLots: [],
      transferItems: [],
      transferForcedOccurrences: [],
      transferDivergenceReports: [],
      operatorActivities: [],
      operatorInvites: [],
      catalogProducts: [],
      catalogRequests: [],
      catalogRejectedRequests: [],
      noSheetSuggestions: [],
      triageItems: [],
      triageEvents: []
    });
    await run(store);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function newItem({ createTriageItem }, sku) {
  return createTriageItem({ userId: "owner-1", createdByUserId: "operator-1", operatorUserId: "operator-1", payload: { sku, serial: `SN-${sku}` } });
}

function save(store, item, payload, extra = {}) {
  return store.updateTriageDiagnosis({ userId: "owner-1", code: item.code, operatorUserId: "operator-1", payload: { diagnosisPhoto: FOTO, ...payload }, ...extra });
}

test("salvar OK venda direta sem grade e recusado e nada e gravado", async () => {
  await withTriageStore("sem-grade", async (store) => {
    const item = await newItem(store, "TV-1");
    await assert.rejects(() => save(store, item, { diagnosisCondition: OK }), /informe a grade/);
    const db = await store.readDb();
    assert.equal(db.triageItems[0].status, "aguardando_teste");
    assert.equal(db.triageEvents.length, 0);
  });
});

test("salvar OK venda direta com grade fora da lista e recusado", async () => {
  await withTriageStore("grade-d", async (store) => {
    const item = await newItem(store, "TV-2");
    await assert.rejects(() => save(store, item, { diagnosisCondition: OK, gradeAvaliada: "D" }), /Grade D nao pode/);
  });
});

test("salvar OK venda direta com descricao de detalhe e recusado", async () => {
  await withTriageStore("descricao", async (store) => {
    const item = await newItem(store, "TV-3");
    await assert.rejects(
      () => save(store, item, { diagnosisCondition: OK, gradeAvaliada: allowedGrade, diagnosis: "tela ok, alguns detalhes loja" }),
      /descricao cita/
    );
  });
});

test("salvar OK venda direta com grade aceita e descricao limpa grava normalmente", async () => {
  await withTriageStore("ok", async (store) => {
    const item = await newItem(store, "TV-4");
    const saved = await save(store, item, { diagnosisCondition: OK, gradeAvaliada: allowedGrade, diagnosis: "sem detalhe" });
    assert.equal(saved.status, "diagnosticado");
    assert.equal(saved.diagnosisCondition, OK);
    assert.equal(saved.gradeAvaliada, allowedGrade);
  });
});

test("adicionar foto (photoOnly) nao reabre a trava de laudo ja salvo", async () => {
  await withTriageStore("photo-only", async (store) => {
    const item = await newItem(store, "TV-5");
    const saved = await save(store, item, { diagnosisCondition: OK, diagnosisPhoto: "data:image/png;base64,YWJj" }, { photoOnly: true });
    assert.equal(saved.diagnosisCondition, OK);
    assert.ok(saved.diagnosisPhoto);
  });
});

test("OK com detalhes continua salvando sem grade", async () => {
  await withTriageStore("com-detalhes", async (store) => {
    const item = await newItem(store, "TV-6");
    const saved = await save(store, item, { diagnosisCondition: "OK_COM_DETALHES", diagnosis: "linha na tela" });
    assert.equal(saved.status, "diagnosticado");
    assert.equal(saved.destination, "LOJA");
  });
});
