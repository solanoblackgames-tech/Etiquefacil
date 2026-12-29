import assert from "node:assert/strict";
import test from "node:test";
import { respostaDaBipagemSemFotos } from "../src/transfer-scan-resposta.js";

const FOTO = "data:image/jpeg;base64,/9j/4AAQ";

test("a resposta da bipagem vai sem o conteudo das fotos, mas diz quem tem foto", () => {
  const result = {
    status: "updated",
    product: { sku: "TV-65", diagnosisPhoto: FOTO, foto: FOTO },
    lot: { id: "tl", name: "KEV-1", items: [
      { id: "a", sku: "TV-65", diagnosisPhoto: FOTO, productPhoto: "", hasPhoto: true },
      { id: "b", sku: "TV-32", diagnosisPhoto: "", productPhoto: FOTO, hasPhoto: true },
      { id: "c", sku: "TV-50", diagnosisPhoto: "", productPhoto: "", hasPhoto: false }
    ] }
  };
  const leve = respostaDaBipagemSemFotos(result);
  assert.equal(JSON.stringify(leve).includes("base64"), false);
  assert.deepEqual(leve.lot.items.map((item) => item.hasPhoto), [true, true, false]);
  assert.equal(leve.product.sku, "TV-65");
  assert.equal(leve.lot.name, "KEV-1");
  assert.equal(result.lot.items[0].diagnosisPhoto, FOTO, "nao altera o resultado original");
});

test("resposta sem lote ou produto passa intacta", () => {
  assert.equal(respostaDaBipagemSemFotos(null), null);
  assert.deepEqual(respostaDaBipagemSemFotos({ status: "added" }), { status: "added" });
});
