import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import bcrypt from "bcryptjs";

// Servidor real numa pasta temporaria (banco JSON, sem DATABASE_URL): a trava so vale se cobrir as rotas de verdade.
const root = process.cwd();
const FOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const senha = "teste-1234";
let dir, servidor, base, dono, visitante;

const livre = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const chamar = (cookie, method, url, body) => fetch(base + url, {
  method, redirect: "manual",
  headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
  body: body ? JSON.stringify(body) : undefined
});
const entrar = async (email) => {
  const res = await chamar("", "POST", "/api/login", { email, password: senha });
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie").split(";")[0];
};
const lerDb = async () => JSON.parse(await fs.readFile(path.join(dir, "data", "db.json"), "utf8"));

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "etq-so-laudos-"));
  await fs.mkdir(path.join(dir, "data"));
  const passwordHash = await bcrypt.hash(senha, 4);
  const createdAt = "2026-12-01T00:00:00.000Z";
  const laudo = (extra) => ({ id: extra.code, userId: "dono", status: "diagnosticado", descricao: "TV 50 <b>", sku: "SKU1", ean: "789", valorUnit: 4321, precoCusto: 1234, publicToken: "", createdAt, updatedAt: createdAt, ...extra });
  await fs.writeFile(path.join(dir, "data", "db.json"), JSON.stringify({
    users: [
      { id: "dono", role: "owner", name: "Dono", email: "dono@x.com", passwordHash, triageAccess: true, transferAccess: true, stockTransferAcceptanceAccess: true, createdAt },
      { id: "outra", role: "owner", name: "Outra", email: "outra@x.com", passwordHash, createdAt }
    ],
    lots: [{ id: "lote1", userId: "dono", fileName: "L1.xlsx", createdAt }],
    products: [{ id: "prod1", lotId: "lote1", codigoMl: "ABCD12345", descricao: "TV", sku: "SKU1", createdAt }],
    triageItems: [
      laudo({ code: "LAB-20261201-000001", diagnosis: "Tela ok", diagnosisCondition: "OK_VENDA_DIRETA", diagnosedAt: createdAt, diagnosisPhoto: FOTO }),
      laudo({ code: "LAB-20261201-000002", status: "aguardando_teste" }),
      laudo({ code: "LAB-20261201-000003", userId: "outra", diagnosis: "Segredo", diagnosedAt: createdAt })
    ],
    transferLots: [
      { id: "ag1", userId: "dono", name: "REB-211226-11", descricao: "Nota interna XYZ", depositoOrigem: "Geral", depositoDestino: "LANCE360", type: "transferencia", status: "waiting_store", source: "manual", createdAt },
      { id: "ag2", userId: "outra", name: "OUT-011226-01", depositoOrigem: "Geral", depositoDestino: "RMA", type: "transferencia", status: "open", source: "manual", createdAt }
    ],
    transferItems: [
      { id: "ti1", transferLotId: "ag1", sku: "SKU1", descricao: "TV 50 <b>", quantidade: 1, quantidadeConferida: 0, triageItemId: "LAB-20261201-000001", triageCode: "LAB-20261201-000001", valorUnit: 4321, createdAt },
      { id: "ti2", transferLotId: "ag1", sku: "ES01L0044", descricao: "Controle PS4", quantidade: 170, quantidadeConferida: 0, createdAt },
      { id: "ti3", transferLotId: "ag2", sku: "SKU9", descricao: "Segredo da outra", quantidade: 1, quantidadeConferida: 0, createdAt }
    ]
  }));
  const port = await livre();
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), NODE_ENV: "test", SESSION_SECRET: "teste-local", COOKIE_SECURE: "false" };
  for (const nome of Object.keys(env)) if (/^(DATABASE_URL|PG|BLING|GLOBALVIEW|ADMIN_|PUBLIC_BASE)/.test(nome)) delete env[nome];
  servidor = spawn(process.execPath, [path.join(root, "src", "server.js")], { cwd: dir, env, stdio: "ignore" });
  for (let i = 0; ; i += 1) {
    try { if ((await fetch(`${base}/api/config`)).ok) break; } catch { /* subindo */ }
    if (i > 100) throw new Error("servidor nao subiu");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  dono = await entrar("dono@x.com");
  const criado = await chamar(dono, "POST", "/api/operators", { name: "Leiloeiro", email: "leilao@x.com", password: senha, soLaudos: "on" });
  assert.equal((await criado.json()).operator.role, "laudo_viewer");
  visitante = await entrar("leilao@x.com");
});

after(async () => {
  if (servidor) { servidor.kill(); await new Promise((resolve) => servidor.once("exit", resolve)); }
  await fs.rm(dir, { recursive: true, force: true });
});

test("QR interno abre o laudo com foto e sem preco", async () => {
  const res = await chamar(visitante, "GET", "/laudo/LAB-20261201-000001");
  const html = await res.text();
  assert.equal(res.status, 200);
  for (const bom of ["TV 50 &lt;b&gt;", "Tela ok", "OK venda direta", "/laudo/LAB-20261201-000001/foto/1"]) assert.ok(html.includes(bom), bom);
  for (const ruim of ["4321", "1234", "app.js"]) assert.ok(!html.includes(ruim), ruim);
  const foto = await chamar(visitante, "GET", "/laudo/LAB-20261201-000001/foto/1");
  assert.equal(foto.headers.get("content-type"), "image/png");
});

test("sem laudo avisa; codigo inexistente ou de outra conta nao abre", async () => {
  assert.match(await (await chamar(visitante, "GET", "/laudo/LAB-20261201-000002")).text(), /ainda nao tem laudo/);
  for (const code of ["LAB-20261201-000003", "LAB-20261201-999999", "%E0%A4%A"]) {
    const res = await chamar(visitante, "GET", `/laudo/${code}`);
    assert.ok([400, 404].includes(res.status), `${code} ${res.status}`);
    assert.ok(!(await res.text()).includes("Segredo"));
  }
});

test("codigo digitado e QR de transferencia levam ao laudo; o resto volta ao inicio", async () => {
  const destino = async (url) => (await chamar(visitante, "GET", url)).headers.get("location");
  const laudo = "/laudo/LAB-20261201-000001";
  assert.equal(await destino("/laudo?codigo=LAB-20261201-000001"), laudo);
  assert.equal(await destino(`/laudo?codigo=${encodeURIComponent(`https://x.com${laudo}`)}`), laudo);
  assert.equal(await destino("/transferencias/t1/aceite?laudo=LAB-20261201-000001"), laudo);
  for (const url of ["/lotes", "/triagem", "/index.html", "/app.js", "/perfil"]) assert.equal(await destino(url), "/", url);
  const inicio = await (await chamar(visitante, "GET", "/")).text();
  assert.ok(inicio.includes("Leia o QR") && !inicio.includes("app.js"));
});

test("agrupamento abre pelo nome digitado e pelo QR, com itens e link do laudo, sem preco", async () => {
  const destino = async (url) => (await chamar(visitante, "GET", url)).headers.get("location");
  assert.equal(await destino("/laudo?codigo=REB-211226-11"), "/laudo/REB-211226-11");
  assert.equal(await destino("/laudo/reb-211226-11"), "/agrupamento/ag1");
  assert.equal(await destino("/transferencias/ag1/loja"), "/agrupamento/ag1");
  assert.equal(await destino("/transferencias/ag1"), "/agrupamento/ag1");
  assert.equal(await destino(`/laudo?codigo=${encodeURIComponent("https://x.com/transferencias/ag1/loja")}`), "/transferencias/ag1");
  const res = await chamar(visitante, "GET", "/agrupamento/ag1");
  const html = await res.text();
  assert.equal(res.status, 200);
  for (const bom of ["REB-211226-11", "2 SKUs", "171 un.", "TV 50 &lt;b&gt;", "ES01L0044", "Controle PS4", "170", "/laudo/LAB-20261201-000001", "Nao vinculado a este agrupamento"]) assert.ok(html.includes(bom), bom);
  for (const ruim of ["4321", "1234", "app.js", "Geral", "LANCE360", "Nota interna XYZ"]) assert.ok(!html.includes(ruim), ruim);
});

test("agrupamento de outra conta ou inexistente nao abre", async () => {
  for (const url of ["/agrupamento/ag2", "/agrupamento/nada", "/agrupamento/%E0%A4%A"]) {
    const res = await chamar(visitante, "GET", url);
    assert.ok([400, 404].includes(res.status), `${url} ${res.status}`);
    assert.ok(!(await res.text()).includes("Segredo"));
  }
  assert.equal((await chamar(visitante, "GET", "/laudo/OUT-011226-01")).status, 404);
  assert.equal((await chamar(visitante, "GET", "/transferencias/ag2/loja")).headers.get("location"), "/");
});

test("toda rota da API e toda escrita do server.js respondem 403, sem mudar o banco", async () => {
  const fontes = await Promise.all((await fs.readdir(path.join(root, "src"))).filter((n) => n.endsWith(".js")).map((n) => fs.readFile(path.join(root, "src", n), "utf8")));
  const rotas = new Map();
  for (const [, metodo, rota] of fontes.join("\n").matchAll(/\b(?:app|router)\.(get|post|put|patch|delete)\(\s*["'`](\/[^"'`]*)["'`]/g)) rotas.set(`${metodo.toUpperCase()} ${rota}`, [metodo.toUpperCase(), rota]);
  assert.ok(rotas.size > 150, `so ${rotas.size} rotas encontradas`);
  const antes = await lerDb();
  const liberadas = [];
  for (const [nome, [metodo, rota]] of rotas) {
    if (metodo === "GET" && !rota.startsWith("/api")) continue;
    if (["GET /api/me", "POST /api/login", "POST /api/logout"].includes(nome)) continue;
    const url = rota.replace(":lotId", "lote1").replace(":productId", "prod1").replace(/:code\b/, "LAB-20261201-000001").replace(/:\w+/g, "x").replace("*", "x");
    const res = await chamar(visitante, metodo, url, metodo === "GET" ? undefined : {});
    if (res.status !== 403) liberadas.push(`${nome} -> ${res.status}`);
  }
  assert.deepEqual(liberadas, []);
  assert.deepEqual(await lerDb(), antes);
});

test("operador comum continua igual, e excluir o login corta o acesso na hora", async () => {
  const comum = await chamar(dono, "POST", "/api/operators", { name: "Ana", email: "ana@x.com", password: senha });
  assert.equal((await comum.json()).operator.role, "operator");
  assert.equal((await chamar(await entrar("ana@x.com"), "GET", "/api/lots")).status, 200);
  const { operators } = await (await chamar(dono, "GET", "/api/operators")).json();
  const alvo = operators.find((op) => op.role === "laudo_viewer");
  assert.equal((await chamar(dono, "PATCH", `/api/operators/${alvo.id}/account-admin-access`, { accountAdminAccess: true })).status, 404);
  assert.equal((await chamar(dono, "DELETE", `/api/operators/${alvo.id}`)).status, 200);
  assert.ok(!(await (await chamar(visitante, "GET", "/laudo/LAB-20261201-000001")).text()).includes("Tela ok"));
  assert.equal((await chamar(visitante, "GET", "/api/lots")).status, 401);
});
