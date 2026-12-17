import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// Mesmo produto escrito de jeitos diferentes nao deve abrir escolha na triagem;
// modelos diferentes da mesma marca e tamanho continuam pedindo escolha.

const storeUrl = pathToFileURL(path.join(process.cwd(), "src", "store.js"));
storeUrl.search = `?test=mesmo-modelo-${Date.now()}`;
const { isSameTriageModel, resolveTriageMatches } = await import(storeUrl.href);
const lookup = (sku, descricao) => ({ exact: false, lookup: { sku, descricao } });

const same = (a, b) => isSameTriageModel(a, b) && isSameTriageModel(b, a);

test("monitor LG 24 sem codigo de modelo e o mesmo que o com codigo 24gs60f", () => {
  const a = "Monitor Gamer LG UltraGear 24” IPS, Full HD, 180Hz, 1ms (GtG), HDMI, DisplayPort";
  const b = "Monitor Gamer LG UltraGear 24”IPS Full HD 180Hz 1ms";
  const c = "Monitor Gamer LG 24GS60F-B AWM FHD 23,8 UltraGear IPS 180Hz";
  assert.equal(same(a, b), true);
  assert.equal(same(a, c), true);
  assert.equal(same("monitor gamer lg ultragear 24ips full hd 180hz 1ms", c), true);
});

test("codigo de modelo dentro do codigo completo do fabricante e o mesmo modelo", () => {
  assert.equal(same("Smart Tv H5000f Hd 32 Polegadas Samsung", "Smart Tv Samsung 32 Ls32h5000fgxzd Hd Led Wifi"), true);
});

test("TCL 55 com codigos de modelo diferentes continuam modelos diferentes", () => {
  const p8k = "Smart Tv Tcl 55 Polegadas Qled 4k P8k Wifi Bluetooth Google Tv 144hz Hdr10+ Dolby Atmos Vision 55p8k";
  const t6c = "Smart Tv Tcl 55 Polegadas Qled 4k T6c Wifi Bluetooth Google Tv Hdr10+";
  const c6k = "Smart Tv Tcl 55 Polegadas Qd-mini Led 4k C6k Wifi Bluetooth Google Tv";
  assert.equal(same(p8k, t6c), false);
  assert.equal(same(p8k, c6k), false);
  assert.equal(same(t6c, c6k), false);
});

test("Samsung 32 de modelos diferentes continuam modelos diferentes", () => {
  assert.equal(same("Smart Tv Samsung 32 Ls32h5000fgxzd Hd Led Wifi", "Smart TV de 32\" Samsung BET-B BE32T-B com tela LED HD"), false);
});

test("marca, tipo ou tamanho diferentes nao juntam", () => {
  assert.equal(same("Smart Tv Aiwa 43 Android Full Hd", "Smart Tv Aiwa 50 Android 4k"), false);
  assert.equal(same("Smart Tv Tcl 55 Polegadas Qled", "Smart Tv LG 55 Polegadas Qned"), false);
  assert.equal(same("Monitor LG 24 IPS", "Smart Tv LG 24 Polegadas"), false);
  assert.equal(same("Fone Samsung Galaxy Buds", "Fone Samsung Galaxy Buds Core"), true);
  assert.equal(same("Smartphone Samsung Galaxy A17 256gb", "Smartphone Samsung Galaxy A56 256gb"), false);
});

test("Semp e TCL contam como a mesma marca, mas codigos diferentes separam", () => {
  assert.equal(same("Smart Tv Semp 43 Polegadas Led Hva 4k S62", "Smart Tv Tcl 43 Polegadas Led 4k"), true);
  assert.equal(same("Smart Tv Semp 43 Polegadas Led Hva 4k S62", "Smart Tv Tcl 43 Polegadas Qled S5k"), false);
});

test("descricoes do mesmo produto juntam e nao pedem escolha", () => {
  const result = resolveTriageMatches([
    lookup("A1", "Monitor Gamer LG UltraGear 24”IPS Full HD 180Hz 1ms"),
    lookup("A2", "Monitor Gamer LG 24GS60F-B AWM FHD 23,8 UltraGear IPS 180Hz")
  ]);
  assert.equal(result.ambiguous, undefined);
  assert.equal(result.sku, "A1");
});

test("descricao sem codigo nao junta dois modelos com codigos diferentes (sem ponte)", () => {
  const result = resolveTriageMatches([
    lookup("S1", "Smart Tv Samsung 32'' Hd Tizen Hdr Wi-fi Hdmi Monitor Bivolt Preta"),
    lookup("S2", "Smart Tv Samsung 32 Ls32h5000fgxzd Hd Led Wifi Hdmi 110/220v"),
    lookup("S3", "Smart TV de 32\" Samsung BET-B BE32T-B com tela LED HD - preto"),
    lookup("S4", "Smart Tv H5000f Hd 32 Polegadas 2025 Preto Samsung Bivolt")
  ]);
  assert.equal(result.ambiguous, true);
  assert.deepEqual(result.candidates.map((c) => c.sku), ["S1", "S3"]);
});

test("medida e embalagem nao contam como codigo de modelo", () => {
  assert.equal(same("Agua Mineral Natural Sem Gas Sao Lourenco 300ml", "Agua Mineral Natural Sem Gas Sao Lourenco Pack 12x300ml"), false);
  assert.equal(same("Smart Tv Semp 43 Polegadas Led Hva 4k S62 Wifi", "Smart Tv Tcl 43 Polegadas S62 Google Tv"), true);
});
