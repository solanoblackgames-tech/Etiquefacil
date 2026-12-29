import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import zlib from "node:zlib";
import XLSX from "xlsx";
import { buildAuctionReportPdf, buildAuctionReportRows, buildAuctionReportXlsx } from "../src/auction-report.js";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQ";
const CONDITION = "QUEBRADO_DANIFICADO";
const HEADERS = ["ETIQUETA", "SKU", "EAN", "PRODUTO", "LAUDO", "DESCRICAO DO LAUDO", "GRADE", "DATA DO TESTE", "LINK DO LAUDO", "FOTOS"];

// PNG 1x1 valido para o teste do PDF com miniatura.
const PNG_1X1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const helpers = {
  publicUrlFor: (token) => `https://exemplo.test/p/${token}`,
  diagnosisLabelFor: (item) => (item.diagnosisCondition ? `Rotulo ${item.diagnosisCondition}` : "")
};

const diagnosed = (extra = {}) => ({
  code: "ETQ-000001",
  sku: "LEI010001",
  ean: "7891234567895",
  descricao: "Produto A",
  status: "diagnosticado",
  diagnosisCondition: CONDITION,
  diagnosis: "Tela trincada",
  gradeAvaliada: "C",
  diagnosedAt: "2026-12-05T15:00:00.000Z",
  diagnosisPhoto: PHOTO,
  leilao: true,
  publicToken: "a".repeat(22),
  ...extra
});
const waiting = () => ({
  code: "ETQ-000002",
  sku: "LEI010002",
  ean: "",
  descricao: "Produto B",
  status: "aguardando_teste",
  diagnosisPhoto: "",
  leilao: true,
  publicToken: "b".repeat(22)
});

test("linhas do relatorio", () => {
  const rows = buildAuctionReportRows([diagnosed(), waiting()], helpers);
  assert.deepEqual(Object.keys(rows[0]), HEADERS);
  assert.equal(rows[0]["LINK DO LAUDO"], helpers.publicUrlFor("a".repeat(22)));
  assert.equal(rows[0].LAUDO, "Rotulo QUEBRADO_DANIFICADO");
  assert.equal(rows[0]["DESCRICAO DO LAUDO"], "Tela trincada");
  assert.equal(rows[0].FOTOS, 1);
  assert.equal(rows[1].LAUDO, "Aguardando teste");
  assert.equal(rows[1].FOTOS, 0);
});

test("sem foto em destaque", () => {
  const rows = buildAuctionReportRows([diagnosed({ diagnosisPhoto: "" })], helpers);
  assert.equal(rows[0].FOTOS, "SEM FOTO");
});

test("xlsx abre", () => {
  const rows = buildAuctionReportRows([diagnosed(), waiting()], helpers);
  const book = XLSX.read(buildAuctionReportXlsx("Lote 1", rows));
  assert.deepEqual(book.SheetNames, ["Leilao"]);
  assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Leilao).length, 2);
});

test("pdf gerado", async () => {
  const items = [diagnosed(), diagnosed({ code: "ETQ-000003", publicToken: "c".repeat(22), diagnosisPhoto: PNG_1X1 }), diagnosed({ code: "ETQ-000004", publicToken: "d".repeat(22), diagnosisPhoto: "" }), waiting()];
  const rows = buildAuctionReportRows(items, helpers);
  const buffer = await buildAuctionReportPdf("Lote 1", rows, items);
  assert.equal(buffer.subarray(0, 4).toString(), "%PDF");
});

// Texto do PDF: infla os streams do pdfkit e junta os trechos de texto (fonte padrao, strings hex ou literais).
function pdfText(buffer) {
  const raw = buffer.toString("latin1");
  let out = "";
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content;
    try {
      content = zlib.inflateSync(Buffer.from(match[1], "latin1")).toString("latin1");
    } catch {
      continue;
    }
    for (const hex of content.matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(hex[1], "hex").toString("latin1");
    for (const lit of content.matchAll(/\(((?:\.|[^\)])*)\)/g)) out += lit[1];
    out += "\n";
  }
  return out;
}

test("pdf escreve o link do laudo no cartao do item", async () => {
  const items = [diagnosed()];
  const rows = buildAuctionReportRows(items, helpers);
  const link = rows[0]["LINK DO LAUDO"];
  assert.ok(link);
  const text = pdfText(await buildAuctionReportPdf("Lote 1", rows, items));
  assert.ok(text.includes("Relatorio do leilao") && text.includes(link), `link ausente no PDF: ${link}`);
});

test("itens do lote", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-leilao-relatorio-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
    const store = await import(storeUrl.href);
    const lot = (id, prefixoSku, leilao) => ({ id, userId: "owner-1", nomeArquivo: `Lote ${id}`, prefixoSku, leilao, createdAt: "2026-12-01T00:00:00.000Z" });
    const product = (id, lotId, sku) => ({ id, userId: "owner-1", lotId, sku, descricao: `Produto ${sku}`, createdAt: "2026-12-01T00:00:00.000Z" });
    await store.writeDb({
      users: [{ id: "owner-1", name: "Dono", email: "d@example.com" }],
      lots: [lot("A", "LEI01", true), lot("B", "AMZ06L", false)],
      products: [product("p1", "A", "LEI010001"), product("p2", "A", "LEI010002"), product("p3", "B", "AMZ06L0001")],
      rzItems: [],
      scans: [],
      labels: []
    });
    const create = (sku) => store.createTriageItem({ userId: "owner-1", createdByUserId: "owner-1", payload: { sku } });
    // Um operador so tem uma etiqueta aberta por vez: laudar cada uma antes de criar a proxima.
    const diagnose = (code, extra = {}) => store.updateTriageDiagnosis({ userId: "owner-1", code, operatorUserId: "owner-1", payload: { diagnosisCondition: CONDITION, diagnosis: "x", serial: `S-${code}`, ...extra } });
    const common = await create("AMZ06L0001");
    await diagnose(common.code, { diagnosisPhoto: PHOTO });
    const first = await create("LEI010001");
    await diagnose(first.code, { diagnosisPhoto: PHOTO });
    const second = await create("LEI010002");
    const items = await store.listLotAuctionTriageItems("owner-1", "A");
    assert.deepEqual(items.map((item) => item.code), [first.code, second.code].sort());
    assert.ok(items.every((item) => item.leilao === true && item.publicToken));
    assert.deepEqual(await store.listLotAuctionTriageItems("owner-1", "B"), []);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
    else delete process.env.DATABASE_URL;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
