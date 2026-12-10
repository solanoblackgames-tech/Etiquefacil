import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile(new URL("../public/celular-leitor.html", import.meta.url), "utf8");

test("pagina do leitor tem o campo do leitor, camera, vibracao e os endpoints", () => {
  for (const trecho of ['inputmode="none"', 'autocomplete="off"', "BarcodeDetector", "facingMode", "navigator.vibrate", "/codigo", "/estado", "Leitor do PC", "PC sem sinal", "QR vencido"]) {
    assert.ok(html.includes(trecho), trecho);
  }
});

test("camera so repete o mesmo codigo depois que ele saiu do quadro", () => {
  assert.ok(/SAIU_QUADRO_MS\s*=\s*2000/.test(html));
  assert.ok(/TRAVA_MS\s*=\s*1500/.test(html));
  assert.ok(/REPETIR_MS\s*=\s*3000/.test(html));
  assert.ok(html.includes("travaAte"));
  assert.ok(html.includes("ultimoVistoEm"));
});

test("pagina nao insere texto do servidor com innerHTML", () => {
  assert.ok(!/innerHTML/.test(html));
  assert.ok(html.includes("textContent"));
});

test("script inline tem sintaxe valida", () => {
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
});

test("para quando o servidor marca vencido e mostra a mensagem dele", () => {
  assert.ok(html.includes("if (d.vencido) { expirar(d.error)"));
  assert.ok(html.includes("function expirar(mensagem)"));
  assert.ok(html.includes("statusEl.textContent = mensagem ||"));
});

test("reenvia ate 3 vezes com o mesmo id so em falha de rede", () => {
  assert.ok(html.includes("MAX_TENTATIVAS = 3"));
  assert.ok(html.includes("!e.http"));
  assert.ok(html.includes("enviarComRetry(h, tentativa + 1)"));
});
