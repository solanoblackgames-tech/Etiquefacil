import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
function functionSource(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}[(]`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start);
  const end = rest.slice(1).search(/\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

test("detalhe do agrupamento tem o botao Bipar pelo celular so quando a bipagem esta liberada", () => {
  const render = functionSource("renderTransferDetail");
  assert.match(render, /data-agrupamento-celular="\$\{escapeHtml\(lot\.id\)\}"/);
  assert.match(render, /synced \|\| cdLocked \? "" : `<button[^`]*data-agrupamento-celular/);
  assert.match(render, /Bipar pelo celular/);
  assert.match(render, /syncAgrupamentoCelularRefresh\(\)/);
});

test("clique chama a rota de pareamento e mostra o modal com QR e o texto combinado", () => {
  assert.match(functionSource("handleTransferDetailClick"), /\[data-agrupamento-celular\][\s\S]*openAgrupamentoCelular/);
  const open = functionSource("openAgrupamentoCelular");
  assert.match(open, /\/api\/celular\/pareamento\/agrupamento\/\$\{encodeURIComponent\(transferLotId\)\}/);
  assert.match(open, /method: "POST"/);
  assert.match(open, /\/api\/qr\.svg\?value=/);
  assert.match(open, /O QR vale 10 minutos para conectar; depois o celular continua bipando mesmo com este computador fechado\./);
  assert.match(open, /celular-modal/);
  assert.match(open, /transferScanMessage/);
  assert.match(open, /state\.agrupamentoCelular = /);
});

test("recarga nao roda com outro campo editavel focado nem com texto no campo de bipagem", () => {
  const refresh = functionSource("refreshAgrupamentoCelular");
  assert.match(refresh, /active\.id !== "transferScanInput"[\s\S]*isContentEditable\)\) return/);
  assert.match(refresh, /\["INPUT", "TEXTAREA", "SELECT"\]\.includes\(active\.tagName\)/);
  assert.match(refresh, /\$\("#transferScanInput"\)\?\.value\) return/);
});

test("recarga a cada 5 s preserva o campo de bipagem e para ao sair ou trocar de agrupamento", () => {
  assert.match(source, /AGRUPAMENTO_CELULAR_REFRESH_MS = 5000/);
  const refresh = functionSource("refreshAgrupamentoCelular");
  assert.match(refresh, /\/api\/transfer-lots\/\$\{encodeURIComponent\(transferLotId\)\}/);
  assert.match(refresh, /pareamento\.busy \|\| state\.transferScanBusy/);
  assert.match(refresh, /setSelectionRange/);
  assert.match(refresh, /novo\.value = typed\.value/);
  const ativo = functionSource("agrupamentoCelularAtivo");
  assert.match(ativo, /pareamento\.transferLotId !== state\.selectedTransferLotId/);
  assert.match(ativo, /transfersTab/);
  assert.match(functionSource("syncAgrupamentoCelularRefresh"), /clearInterval\(pareamento\.refreshTimer\)/);
  assert.match(functionSource("handleTransferDetailSubmit"), /state\.transferScanBusy = true[\s\S]*state\.transferScanBusy = false/);
});
