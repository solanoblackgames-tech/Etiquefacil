import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { assertLaudoFitsBag, bagDestinationOf, bagManualBlingRefusal, bagTriageItemIdsNotSentToBling, isExitBag, laudoDepositFor, transferItemsForBling, transferQrPath } from "../src/bags.js";

const settings = (overrides = {}) => ({
  defaultOriginDeposit: "Geral",
  destinations: [
    { code: "LOJA", label: "Loja", depositName: "SOLDIM MATRIZ" },
    { code: "VENDA_DIRETA", label: "Venda direta", depositName: "VENDA B2B" }
  ],
  diagnosisOptions: [
    { code: "OK_VENDA_DIRETA", destination: "VENDA_DIRETA", transferEnabled: true, depositDestination: "VENDA B2B" },
    { code: "OK_COM_DETALHES", destination: "LOJA", transferEnabled: true, depositDestination: "SOLDIM MATRIZ" },
    { code: "SEM_REGRA", destination: "LOJA", transferEnabled: false, depositDestination: "SOLDIM MATRIZ" }
  ],
  ...overrides
});
const laudo = (diagnosisCondition) => ({ status: "diagnosticado", diagnosisCondition });

test("bag destination takes deposits from the triage destination", () => {
  assert.deepEqual(bagDestinationOf(settings(), "LOJA"), {
    code: "LOJA", label: "Loja", depositoOrigem: "Geral", depositoDestino: "SOLDIM MATRIZ", exit: false
  });
});

test("bag destination refuses unknown code, missing deposit and origin equal to destination", () => {
  assert.throws(() => bagDestinationOf(settings(), "XYZ"), { message: "Tipo de bag nao configurado." });
  assert.throws(
    () => bagDestinationOf(settings({ destinations: [{ code: "LOJA", label: "Loja", depositName: "" }] }), "LOJA"),
    { message: "Configure o deposito do destino Loja." }
  );
  assert.throws(
    () => bagDestinationOf(settings({ defaultOriginDeposit: "soldim matriz" }), "LOJA"),
    { message: "Origem e destino precisam ser diferentes." }
  );
});

test("laudo deposit prefers the rule deposit over the destination deposit", () => {
  const s = settings({
    destinations: [{ code: "LOJA", label: "Loja", depositName: "Outro" }],
    diagnosisOptions: [{ code: "X", destination: "LOJA", transferEnabled: true, depositDestination: "VENDA B2B" }]
  });
  assert.equal(laudoDepositFor(s, laudo("X")), "VENDA B2B");
});

test("laudo fits bag only when deposits match", () => {
  const bag = bagDestinationOf(settings(), "LOJA");
  assert.throws(() => assertLaudoFitsBag(settings(), laudo("OK_VENDA_DIRETA"), bag), {
    message: "Este laudo e de VENDA B2B, nao de SOLDIM MATRIZ."
  });
  assert.doesNotThrow(() => assertLaudoFitsBag(settings(), laudo("OK_COM_DETALHES"), bag));
  assert.throws(() => assertLaudoFitsBag(settings(), { status: "pendente" }, bag), {
    message: "Item de triagem ainda nao possui laudo salvo."
  });
});

test("laudo without transfer rule does not fit", () => {
  const bag = bagDestinationOf(settings(), "LOJA");
  assert.equal(laudoDepositFor(settings(), laudo("SEM_REGRA")), null);
  assert.throws(() => assertLaudoFitsBag(settings(), laudo("SEM_REGRA"), bag), { message: "Laudo sem destino configurado." });
});

test("settings keep the exit flag on destinations", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-bags-rules-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const storeUrl = pathToFileURL(path.join(originalCwd, "src", "store.js"));
    storeUrl.search = `?test=${Date.now()}-bags-rules`;
    const { normalizeTriageTransferSettings } = await import(storeUrl.href);
    const out = normalizeTriageTransferSettings({
      destinations: [
        { code: "BIDU_LEILAO", label: "Bidu", depositName: "BIDU", exit: true },
        { code: "LOJA", label: "Loja", depositName: "SOLDIM MATRIZ" }
      ],
      diagnosisOptions: [{ code: "A", destination: "LOJA", transferEnabled: false }]
    });
    assert.equal(out.destinations[0].exit, true);
    assert.equal(out.destinations[1].exit, false);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }
});

test("QR of an exit bag opens the bag detail; other groupings open the store receipt", () => {
  assert.equal(transferQrPath({ id: "bag 1", bagDestination: "BIDU_LEILAO", bagExit: true }), "/transferencias/bag%201");
  assert.equal(transferQrPath({ id: "b2", bagDestination: "BIDU_LEILAO", dispatchedAt: "2026-12-04T10:00:00.000Z" }), "/transferencias/b2");
  assert.equal(transferQrPath({ id: "b3", bagDestination: "LOJA", bagExit: false }), "/transferencias/b3/loja");
  assert.equal(transferQrPath({ id: "t1" }), "/transferencias/t1/loja");
});

test("manual Bling actions: no kit for any bag, no manual sync for an exit bag", () => {
  assert.equal(bagManualBlingRefusal({ bagDestination: "LOJA" }, "kit"), "Bag nao vira produto no Bling.");
  assert.equal(bagManualBlingRefusal({ bagDestination: "BIDU_LEILAO", bagExit: true }, "sync"), "Bag nao usa envio manual ao Bling; receba peca a peca.");
  assert.equal(bagManualBlingRefusal({ bagDestination: "BIDU_LEILAO", dispatchedAt: "2026-12-04T10:00:00.000Z" }, "sync"), "Bag nao usa envio manual ao Bling; receba peca a peca.");
  assert.equal(bagManualBlingRefusal({ bagDestination: "LOJA" }, "sync"), "Bag nao usa envio manual ao Bling; receba peca a peca.");
  assert.equal(bagManualBlingRefusal({ type: "leilao" }, "kit"), "");
  assert.equal(bagManualBlingRefusal({}, "sync"), "");
});

test("exit bag: by the destination flag or, once dispatched, by the dispatch record", () => {
  const exitSettings = { destinations: [{ code: "BIDU_LEILAO", exit: true }, { code: "LOJA" }] };
  assert.equal(isExitBag({ bagDestination: "BIDU_LEILAO" }, exitSettings), true);
  assert.equal(isExitBag({ bagDestination: "LOJA" }, exitSettings), false);
  assert.equal(isExitBag({ bagDestination: "BIDU_LEILAO", dispatchedAt: "x" }, { destinations: [] }), true);
  assert.equal(isExitBag({ dispatchedAt: "x" }, exitSettings), false);
});

test("laudos not sent to Bling follow transferItemsForBling", () => {
  const items = [
    { id: "i1", triageItemId: "t1", quantidade: 1, quantidadeConferida: 0 },
    { id: "i2", triageItemId: "t2", quantidade: 1, quantidadeConferida: 0 }
  ];
  // nada conferido: vai tudo, nada volta
  assert.deepEqual(transferItemsForBling({ items }).map((item) => item.id), ["i1", "i2"]);
  assert.deepEqual(bagTriageItemIdsNotSentToBling(items), []);
  // alguma conferida: vai so o conferido, o resto volta
  const partial = [{ ...items[0], quantidadeConferida: 1 }, items[1]];
  assert.deepEqual(transferItemsForBling({ items: partial }).map((item) => item.id), ["i1"]);
  assert.deepEqual(bagTriageItemIdsNotSentToBling(partial), ["t2"]);
  assert.deepEqual(transferItemsForBling({ items }, { requireReceived: true }), []);
  // forcado (quantidade 0) conta como conferido
  assert.deepEqual(bagTriageItemIdsNotSentToBling([...items, { id: "f", quantidade: 0, quantidadeConferida: 1 }]), ["t1", "t2"]);
});
