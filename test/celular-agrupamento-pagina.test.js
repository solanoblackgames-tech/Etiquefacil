import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile(new URL("../public/celular-agrupamento.html", import.meta.url), "utf8");

test("pagina do celular tem o campo do leitor e os recursos de camera", () => {
  for (const trecho of ['inputmode="none"', 'autocomplete="off"', "BarcodeDetector", "3000", "/bipar", "/desfazer", "facingMode", "navigator.vibrate", "QR vencido"]) {
    assert.ok(html.includes(trecho), trecho);
  }
});

test("camera so repete o mesmo codigo depois que ele saiu do quadro", () => {
  assert.ok(/SAIU_QUADRO_MS\s*=\s*2000/.test(html));
  assert.ok(/TRAVA_MS\s*=\s*1500/.test(html));
  assert.ok(html.includes("travaAte"));
  assert.ok(/REPETIR_MS\s*=\s*3000/.test(html));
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

test("so para a pagina quando o servidor marca vencido, em qualquer status, e mostra a mensagem dele", () => {
  assert.ok(html.includes("if (d.vencido) { expirar(d.error)"));
  assert.ok(!html.includes("r.status === 404 && d.vencido"));
  assert.ok(html.includes("function expirar(mensagem)"));
  assert.ok(html.includes("statusEl.textContent = mensagem ||"));
});

test("em bag nao mostra Desfazer", () => {
  assert.ok(html.includes("emBag = bag"));
  assert.ok(html.includes("!emBag"));
  assert.ok(html.includes("lot.bagDestination"));
});

test("desfazer em andamento some o botao (toque duplo)", () => {
  assert.ok(html.includes("h.desfazendo = true"));
  assert.ok(html.includes("!h.desfazendo"));
  assert.ok(html.includes("if (h.desfazendo) return"));
});
