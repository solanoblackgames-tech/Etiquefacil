import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// Mesmo modelo em lotes que chegaram juntos (ex.: 1559 LOTE e 1543 LOTE com o mesmo codigo ML):
// a triagem fica com o lote que ainda tem peca conferida sem laudo, nao com o mais novo.

const storeUrl = pathToFileURL(path.join(process.cwd(), "src", "store.js"));
storeUrl.search = `?test=lote-pendente-${Date.now()}`;
const { resolveTriageMatches } = await import(storeUrl.href);

const IPHONE = "iPhone 17 256 gb 8 Gb Preto - Distribuidor Autorizado";
// Ordem do banco: mais novo primeiro.
const entry = (sku, createdAt, checked, triaged, descricao = IPHONE) => ({ exact: false, createdAt, checked, triaged, lookup: { sku, descricao } });

test("lote mais novo sem conferido perde para o lote do mesmo mes com peca esperando laudo", () => {
  const result = resolveTriageMatches([
    entry("1543L0006", "2026-12-17", 0, 0),
    entry("1559L0001", "2026-12-17", 3, 0),
    entry("1088L0020", "2026-09-30", 1, 1)
  ]);
  assert.equal(result.sku, "1559L0001");
});

test("os dois lotes com peca pendente: fica o mais novo, como antes", () => {
  const result = resolveTriageMatches([
    entry("1543L0006", "2026-12-17", 2, 0),
    entry("1559L0001", "2026-12-17", 5, 0)
  ]);
  assert.equal(result.sku, "1543L0006");
});

test("pendente antigo (mais de 30 dias antes do lote mais novo) nao puxa o laudo", () => {
  const result = resolveTriageMatches([
    entry("1543L0003", "2026-12-17", 0, 0),
    entry("1559L0004", "2026-12-17", 0, 0),
    entry("454647L0006", "2026-07-01", 2, 0)
  ]);
  assert.equal(result.sku, "1543L0003");
});

test("sem informacao de pendente o comportamento continua o mesmo", () => {
  const result = resolveTriageMatches([
    { exact: false, lookup: { sku: "A1", descricao: IPHONE } },
    { exact: false, lookup: { sku: "A2", descricao: IPHONE } }
  ]);
  assert.equal(result.sku, "A1");
});

test("SKU exato continua vencendo", () => {
  const result = resolveTriageMatches([
    entry("1543L0006", "2026-12-17", 0, 0),
    { exact: true, createdAt: "2026-12-17", checked: 0, triaged: 0, lookup: { sku: "1559L0001", descricao: IPHONE } }
  ]);
  assert.equal(result.sku, "1559L0001");
});

test("modelos diferentes continuam pedindo escolha, mostrando o lote pendente de cada modelo", () => {
  const result = resolveTriageMatches([
    entry("1543L0006", "2026-12-17", 0, 0),
    entry("1559L0001", "2026-12-17", 1, 0),
    entry("1543L0009", "2026-12-17", 0, 0, "Apple Watch Series 11 Gps 46 Mm Preta")
  ]);
  assert.equal(result.ambiguous, true);
  assert.deepEqual(result.candidates.map((row) => row.sku).sort(), ["1543L0009", "1559L0001"]);
});

test("TV: lote mais novo ja em uso (mais triado que conferido) continua com o laudo", () => {
  const TV = "Smart Tv Tcl 55 Polegadas Qd-mini Led 4k C6k Wifi Bluetooth Google Tv";
  const result = resolveTriageMatches([
    entry("61E62L0048", "2026-12-12", 0, 3, TV),
    entry("50E51TVL0023", "2026-12-01", 4, 1, TV)
  ]);
  assert.equal(result.sku, "61E62L0048");
});

test("a consulta da triagem devolve as colunas que o codigo le (conferido e triado)", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(path.join(process.cwd(), "src", "store.js"), "utf8");
  const start = source.indexOf("export async function lookupTriageProduct");
  const body = source.slice(start, source.indexOf("export function resolveTriageMatches"));
  const used = [...body.matchAll(/row\.(triagem_[a-z_]+)/g)].map((match) => match[1]);
  assert.ok(used.length >= 2);
  for (const column of used) assert.match(body, new RegExp(`as ${column}\\b`), `coluna ${column} nao existe na consulta`);
});
