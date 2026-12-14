import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
function functionSource(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}[(]`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start);
  const end = rest.slice(1).search(/\n(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

test("botao Celular leitor fica no topo, ao lado do Sair, e abre o modal com QR", () => {
  assert.match(html, /id="celularLeitorButton"[^>]*>📱 Celular leitor<\/button>\s*<button id="logoutButton"/);
  assert.match(source, /\$\("#celularLeitorButton"\)\?\.addEventListener\("click", handleCelularLeitorButtonClick\)/);
  const click = functionSource("handleCelularLeitorButtonClick");
  assert.match(click, /Desconectar o celular leitor\?/);
  assert.match(click, /celular-modal/);
  assert.match(click, /Aponte a camera do celular\. Tudo que o celular ler entra no campo de bipagem aberto neste computador\./);
  assert.match(click, /Fechar/);
  assert.match(functionSource("renderCelularLeitorModal"), /\/api\/qr\.svg\?value=/);
  assert.match(functionSource("gerarCelularLeitor"), /\/api\/celular\/leitor\/pareamento", \{ method: "POST" \}/);
  assert.match(functionSource("celularLeitorLabel"), /📱 Celular conectado/);
  assert.match(click, /CELULAR_RENOVAR_MS/);
});

test("poll de 1000 ms em /pc com tela e resultados, pula tick em andamento e limpa em 404/403", () => {
  assert.match(source, /CELULAR_LEITOR_POLL_MS = 1000/);
  const poll = functionSource("pollCelularLeitor");
  assert.match(poll, /p\.busy\) return/);
  assert.match(poll, /\/api\/celular\/leitor\/pareamento\/\$\{encodeURIComponent\(p\.token\)\}\/pc/);
  assert.match(poll, /tela: celularLeitorTela\(\), resultados: enviados/);
  assert.match(poll, /error\.status === 404 \|\| error\.status === 403[\s\S]*clearCelularLeitor/);
  assert.match(poll, /celularConectado[\s\S]*closeCelularLeitorModal/);
  // Poll por Worker (aba em segundo plano nao atrasa) com fallback para setInterval.
  assert.match(functionSource("startCelularLeitor"), /celularLeitorTicker\(pollCelularLeitor, CELULAR_LEITOR_POLL_MS\)/);
  assert.match(functionSource("celularLeitorTicker"), /new Worker\(/);
  assert.match(functionSource("celularLeitorTicker"), /setInterval\(fn, ms\)/);
  assert.match(functionSource("logout"), /clearCelularLeitor\(\)/);
});

test("mapa de campos cobre os seis campos de bipagem e cada um usa o seu caminho de envio", () => {
  for (const selector of ["#scanInput", "#transferScanInput", "#transferReceiveInput", "#transferWmsLocationInput", "#bagReceiveScanInput", "#nextTriageLabelInput"]) {
    assert.ok(source.includes(`{ selector: "${selector}", kind:`), selector);
  }
  const submit = functionSource("submitCelularLeitorCodigo");
  assert.match(submit, /new KeyboardEvent\("keydown", \{ key: "Enter", bubbles: true, cancelable: true \}\)/);
  assert.match(submit, /state\.pendingScan/);
  assert.match(submit, /state\.transferScanBusy/);
  assert.match(submit, /state\.pendingTransferReceive/);
  assert.match(submit, /form\.requestSubmit\(\)/);
  assert.match(submit, /Nenhum campo de bipagem aberto no PC\./);
  assert.match(submit, /Codigo desconhecido: complete o cadastro no PC\./);
  assert.match(submit, /#transferScanMessage/);
  assert.match(submit, /#transferReceiveMessage/);
});

test("telas devolvem o feedback gravado em state.lastScanFeedback com os tons combinados", () => {
  assert.match(functionSource("setScanFeedback"), /state\.lastScanFeedback = \{ tone, text/);
  assert.match(functionSource("playScanFeedback"), /state\.lastScanFeedback = \{ tone/);
  const tom = functionSource("celularLeitorTomDoFeedback");
  assert.match(tom, /success" \? "ok"/);
  assert.match(tom, /warning" \? "aviso"/);
  assert.match(tom, /error" \? "erro"/);
  assert.match(functionSource("processarFilaCelularLeitor"), /\.slice\(0, 300\)/);
});

test("texto vindo do celular nunca entra em innerHTML", () => {
  const trecho = [
    "handleCelularLeitorButtonClick", "submitCelularLeitorCodigo", "processarFilaCelularLeitor", "pollCelularLeitor", "celularLeitorTela"
  ].map(functionSource).join("\n");
  const innerHtml = trecho.match(/innerHTML\s*=\s*`[^`]*`/g) || [];
  assert.equal(innerHtml.length, 1);
  assert.doesNotMatch(innerHtml[0], /\$\{/);
});

test("celular leitor: init adiado (top-level await) e conferencia da loja tambem liga o leitor", () => {
  assert.match(functionSource("showApp"), /setTimeout\(initCelularLeitor, 0\)/);
  assert.match(functionSource("showTransferReceiveOnly"), /setTimeout\(initCelularLeitor, 0\)/);
});

test("celular leitor: conferencia de lote sem planilha e campo focado", () => {
  assert.ok(source.includes(`{ selector: "#diverseScanForm input[name='codigoMl']", kind: "diverso" }`));
  assert.match(functionSource("submitCelularLeitorCodigo"), /campo\.kind === "generico"/);
});

test("celular leitor: fora do topo, so no agrupamento com botao na tela", () => {
  assert.match(source, /const CELULAR_LEITOR_ATIVO = false;/);
  assert.match(source, /const CELULAR_LEITOR_SO_AGRUPAMENTO = true;/);
  assert.match(html, /id="celularLeitorButton" class="ghost hidden"/);
  const init = functionSource("initCelularLeitor");
  const gate = init.indexOf("if (!celularLeitorLigado())");
  assert.ok(gate >= 0 && gate < init.indexOf("startCelularLeitor"), "desligado retorna antes de religar o pareamento");
  assert.match(init, /sessionStorage\.removeItem\(CELULAR_LEITOR_STORAGE\)/);
  assert.match(init, /toggle\("hidden", !CELULAR_LEITOR_ATIVO\)/);
  // So o campo do agrupamento recebe o que o celular le; sem campo generico.
  const campo = functionSource("celularLeitorCampo");
  assert.match(campo, /CELULAR_LEITOR_ATIVO \|\| campo\.kind === "agrupamento"/);
  assert.match(campo, /CELULAR_LEITOR_ATIVO && celularLeitorCampoTexto/);
  // Botao dentro do agrupamento abre o mesmo pareamento.
  assert.match(source, /celularLeitorAgrupamentoButtonMarkup\(\)/);
  assert.match(source, /closest\("\[data-celular-leitor-agrupamento\]"\)\) \{\n    handleCelularLeitorButtonClick\(\);/);
  assert.match(functionSource("refreshCelularLeitorButton"), /data-celular-leitor-agrupamento/);
});
