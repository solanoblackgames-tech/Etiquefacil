import assert from "node:assert/strict";
import test from "node:test";
import { forgetBlingDeposits, listBlingDeposits, prepareBlingWmsInventoryEntry, syncBlingStockTransfers } from "../src/bling-api.js";

const GERAL = { id: 1, descricao: "Geral" };
const SOLDIM = { id: 2, descricao: "SOLDIM MATRIZ" };

// Bling falso: devolve os depositos pedidos (com filtro por nome) e registra cada chamada.
function fakeBling(t, deposits) {
  const bling = { deposits, listed: 0, named: [], moved: [], down: false };
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/depositos")) {
      const name = searchParams.get("descricao");
      if (name) bling.named.push(name);
      else bling.listed++;
      if (bling.down) return Response.json({ error: { message: "fora do ar" } }, { status: 503 });
      return Response.json({ data: bling.deposits.filter((deposit) => !name || deposit.descricao.toLowerCase().includes(name.toLowerCase())) });
    }
    if (pathname.endsWith("/produtos")) return Response.json({ data: [{ id: 10, codigo: searchParams.get("codigos[]"), situacao: "A" }] });
    if (options.method === "POST" && pathname.endsWith("/estoques")) {
      bling.moved.push(JSON.parse(options.body).deposito.id);
      return Response.json({ data: { id: 99 } }, { status: 201 });
    }
    throw new Error(`chamada inesperada ${options.method} ${pathname}`);
  });
  return bling;
}

const transfer = (integration, depositoDestinoName = "Soldim Matriz") => syncBlingStockTransfers({
  integration, items: [{ sku: "SKU-1", quantidade: 1 }], depositoOrigemName: "Geral", depositoDestinoName, observacao: "teste"
});

test("stock transfers and screens share one deposit list per Bling account", async (t) => {
  const bling = fakeBling(t, [GERAL, SOLDIM]);
  const integration = { accessToken: "t", userId: "shared-1" };
  await listBlingDeposits({ integration });
  await transfer(integration);
  await transfer({ ...integration, accessToken: "token-renovado" });
  assert.equal(bling.listed, 1);
  assert.deepEqual(bling.named, []);
  assert.deepEqual(bling.moved, [1, 2, 1, 2]);

  await listBlingDeposits({ integration: { ...integration, account: "ecommerce" } });
  assert.equal(bling.listed, 2, "outra conta Bling tem a propria lista");
});

test("a deposit created after the list was saved is found by name", async (t) => {
  const bling = fakeBling(t, [GERAL]);
  const integration = { accessToken: "t", userId: "shared-2" };
  await listBlingDeposits({ integration });
  bling.deposits = [GERAL, SOLDIM];
  await transfer(integration);
  assert.deepEqual(bling.named, ["Soldim Matriz"]);
  assert.deepEqual(bling.moved, [1, 2]);
});

test("an unknown deposit never falls back to another one from the saved list", async (t) => {
  const bling = fakeBling(t, [GERAL, SOLDIM]);
  await assert.rejects(transfer({ accessToken: "t", userId: "shared-3" }, "Inexistente"), /destino nao encontrado: Inexistente/);
  assert.deepEqual(bling.moved, []);
});

test("connecting another company or refreshing the screen replaces the list used by stock sends", async (t) => {
  const bling = fakeBling(t, [GERAL, SOLDIM]);
  const integration = { accessToken: "t", userId: "shared-4" };
  await transfer(integration);
  bling.deposits = [{ id: 11, descricao: "Geral" }, { id: 12, descricao: "SOLDIM MATRIZ" }];
  forgetBlingDeposits("shared-4", "principal");
  await transfer(integration);
  assert.deepEqual(bling.moved, [1, 2, 11, 12]);

  bling.deposits = [{ id: 21, descricao: "Geral" }, { id: 22, descricao: "SOLDIM MATRIZ" }];
  await listBlingDeposits({ integration, refresh: true });
  await transfer(integration);
  assert.deepEqual(bling.moved.slice(4), [21, 22]);
});

test("without a saved list, a Bling outage stops the send before any stock moves", async (t) => {
  const bling = fakeBling(t, [GERAL, SOLDIM]);
  bling.down = true;
  await assert.rejects(transfer({ accessToken: "t", userId: "shared-5" }), { status: 503 });
  assert.deepEqual(bling.moved, []);
});

test("WMS entry reuses the list and still refuses two deposits with the same name", async (t) => {
  const bling = fakeBling(t, [GERAL, SOLDIM]);
  const integration = { accessToken: "t", userId: "shared-6" };
  const entry = { integration, sku: "SKU-1", depositName: "Soldim Matriz", observation: "teste" };
  await (await prepareBlingWmsInventoryEntry(entry))();
  await (await prepareBlingWmsInventoryEntry(entry))();
  assert.equal(bling.listed, 1);
  assert.deepEqual(bling.moved, [2, 2]);

  bling.deposits = [SOLDIM, { id: 3, descricao: "Soldim Matriz" }];
  await listBlingDeposits({ integration, refresh: true });
  await assert.rejects(prepareBlingWmsInventoryEntry(entry), /Confira o cadastro do depósito/);
});
