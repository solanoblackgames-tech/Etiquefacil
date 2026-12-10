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

const constant = (name) => source.match(new RegExp(`^const ${name} = .*;$`, "m"))?.[0];
const applyTvMarkup = new Function(`${constant("TV_MARKUP_PERCENT")}\n${functionSource("applyTvMarkup")}\nreturn applyTvMarkup;`)();

test("+10% da TV: soma 10% em centavos e so quando marcado", () => {
  assert.equal(applyTvMarkup(1299, true), 1428.9);
  assert.equal(applyTvMarkup(2131.53, true), 2344.68);
  assert.equal(applyTvMarkup(1299, false), 1299);
  assert.ok(Number.isNaN(applyTvMarkup(Number.NaN, true)));
  assert.equal(applyTvMarkup(0, true), 0);
});

test("cadastro manual tem o checkbox +10% logo abaixo do preco, com previa do valor final", () => {
  assert.match(html, /id="manualProductPrice"[^>]*\/>\s*<\/label>\s*<label class="check-option"><input id="manualProductTvMarkup" type="checkbox" \/> TV: somar 10% ao preco<\/label>\s*<p id="manualProductTvMarkupPreview"/);
  const modal = functionSource("openManualProductModal");
  assert.match(modal, /tvMarkup\.checked = localStorage\.getItem\(TV_MARKUP_STORAGE_KEY\) === "true"/);
  assert.match(modal, /localStorage\.setItem\(TV_MARKUP_STORAGE_KEY, String\(tvMarkup\.checked\)\)/);
  assert.match(modal, /Vai cadastrar \$\{money\(applyTvMarkup\(base, true\)\)\}/);
  // Valida o preco digitado e grava o preco com os 10%; preco sugerido nao ganha 10% de novo.
  assert.match(modal, /const basePrice = parseMoneyInput\(price\.value\);[\s\S]*const valorUnit = applyTvMarkup\(basePrice, tvMarkup\.checked && priceTyped\);/);
  assert.match(modal, /price\.oninput = \(\) => \{\s*priceTyped = true;/);
  assert.equal(modal.match(/price\.value = String\((?:matchedPrice|suggestedPrice)\)\.replace\("\.", ","\);\s*priceTyped = false;/g)?.length, 2);
  assert.match(modal, /Preco sugerido entra sem os 10%/);
  assert.match(modal, /price\.oninput = null;[\s\S]*tvMarkup\.onchange = null;/);
});
