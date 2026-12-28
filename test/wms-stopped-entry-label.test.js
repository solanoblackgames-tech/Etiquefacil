import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { isBlingAuthorizationNeeded } from "../src/bling-connection-status.js";

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const context = vm.createContext({});
vm.runInContext(app.slice(app.indexOf("function wmsBlingEntryLabel("), app.indexOf("function openWmsStockPanel(")), context);
const stopped = (error) => context.wmsBlingEntryLabel("stopped", { error, needsAuthorization: isBlingAuthorizationNeeded(error) });

test("a stopped WMS entry without a Bling product asks for the product, not for authorization", () => {
  assert.equal(
    stopped("SKU SKU-1 sem cadastro ativo no Bling."),
    "Envio ao Bling parado · SKU SKU-1 sem cadastro ativo no Bling. Cadastre o SKU no Bling e clique em Revalidar pendentes no Bling"
  );
});

test("a stopped WMS entry asks for authorization only when that is the reason", () => {
  for (const error of ["Invalid refresh token", "Autorize a conta Bling Ecommerce na aba Perfil antes de continuar."]) {
    assert.equal(stopped(error), "Envio ao Bling parado · autorize o Bling de novo em Perfil");
  }
  assert.equal(stopped("Confira o cadastro do depósito Venda B2B no Bling."),
    "Envio ao Bling parado · Confira o cadastro do depósito Venda B2B no Bling. Corrija o motivo e clique em Revalidar pendentes no Bling");
  assert.equal(stopped(""), "Envio ao Bling parado · Corrija o motivo e clique em Revalidar pendentes no Bling");
  assert.equal(context.wmsBlingEntryLabel("pending"), "Bling na fila");
});
