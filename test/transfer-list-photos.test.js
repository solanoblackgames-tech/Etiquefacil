import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import pg from "pg";

// 30/11: a lista de agrupamentos da conta da operação trazia 3.043 fotos em base64 (~518 MB).
// Montar o JSON passou do limite de texto do Node e cada abertura da tela derrubava o servidor.
// A lista passa a dizer só se há foto; o detalhe do agrupamento continua com a foto.

const PHOTO = `data:image/png;base64,${"A".repeat(5000)}`;

async function importStore(cwd) {
  const storeUrl = pathToFileURL(path.join(cwd, "src", "store.js"));
  storeUrl.search = `?test=${Date.now()}-${Math.random()}`;
  return import(storeUrl.href);
}

test("transfer list omits photo content but says which items have a photo (local store)", async () => {
  const originalCwd = process.cwd();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "etiquefacil-transfer-photos-"));
  process.chdir(tempDir);
  delete process.env.DATABASE_URL;
  try {
    const { getTransferLotDetail, listTransferLots, writeDb } = await importStore(originalCwd);
    await writeDb({
      users: [{ id: "owner", name: "Dono" }],
      transferLots: [{ id: "tl-1", userId: "owner", name: "Agrupamento 1", status: "open", createdAt: "2026-11-30T10:00:00.000Z" }],
      transferItems: [
        { id: "ti-1", transferLotId: "tl-1", sku: "A", codigoMl: "A", descricao: "Com foto", quantidade: 1, diagnosisPhoto: PHOTO },
        { id: "ti-2", transferLotId: "tl-1", sku: "B", codigoMl: "B", descricao: "Sem foto", quantidade: 2, diagnosisPhoto: "" }
      ]
    });

    const [lot] = await listTransferLots("owner");
    const withPhoto = lot.items.find((item) => item.id === "ti-1");
    const withoutPhoto = lot.items.find((item) => item.id === "ti-2");
    assert.equal(withPhoto.diagnosisPhoto, "");
    assert.equal(withPhoto.hasDiagnosisPhoto, true);
    assert.equal(withoutPhoto.hasDiagnosisPhoto, false);
    assert.equal(lot.totalQty, 3);
    assert.ok(JSON.stringify(lot).length < 2000);

    const detail = await getTransferLotDetail("owner", "tl-1");
    assert.equal(detail.items.find((item) => item.id === "ti-1").diagnosisPhoto, PHOTO);
  } finally {
    process.chdir(originalCwd);
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

// Roda contra um Postgres vazio de teste: TRANSFER_LIST_TEST_DATABASE_URL=postgres://... npm test
test("transfer list does not read photo content from PostgreSQL", {
  skip: !process.env.TRANSFER_LIST_TEST_DATABASE_URL
}, async () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalPgSsl = process.env.PGSSL;
  process.env.DATABASE_URL = process.env.TRANSFER_LIST_TEST_DATABASE_URL;
  process.env.PGSSL = "false";
  const client = new pg.Client({ connectionString: process.env.TRANSFER_LIST_TEST_DATABASE_URL });
  try {
    const { getTransferLotDetail, listTransferLots } = await importStore(process.cwd());
    await listTransferLots("ninguem"); // cria as tabelas
    await client.connect();
    await client.query("delete from transfer_items where transfer_lot_id = 'pg-tl-1'");
    await client.query("delete from transfer_lots where id = 'pg-tl-1'");
    await client.query(
      `insert into users (id, tenant_id, tenant_name, name, email, password_hash)
       values ('pg-owner', 'pg-tenant', 'Teste', 'Dono', 'pg-owner@teste.local', 'x') on conflict (id) do nothing`
    );
    await client.query(
      "insert into transfer_lots (id, user_id, name, deposito_origem, deposito_destino, status) values ('pg-tl-1', 'pg-owner', 'Agrupamento PG', 'Geral', 'RMA', 'open')"
    );
    await client.query(
      `insert into transfer_items (id, transfer_lot_id, codigo_ml, sku, descricao, quantidade, diagnosis_photo) values
        ('pg-ti-1', 'pg-tl-1', 'A', 'A', 'Com foto', 1, $1),
        ('pg-ti-2', 'pg-tl-1', 'B', 'B', 'Sem foto', 2, '')`,
      [PHOTO]
    );

    const [lot] = await listTransferLots("pg-owner");
    const withPhoto = lot.items.find((item) => item.id === "pg-ti-1");
    assert.equal(withPhoto.diagnosisPhoto, "");
    assert.equal(withPhoto.hasDiagnosisPhoto, true);
    assert.equal(lot.items.find((item) => item.id === "pg-ti-2").hasDiagnosisPhoto, false);
    assert.equal(lot.totalQty, 3);

    const detail = await getTransferLotDetail("pg-owner", "pg-tl-1");
    assert.equal(detail.items.find((item) => item.id === "pg-ti-1").diagnosisPhoto, PHOTO);
  } finally {
    await client.end().catch(() => {});
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalPgSsl === undefined) delete process.env.PGSSL;
    else process.env.PGSSL = originalPgSsl;
  }
});
