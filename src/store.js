import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";
import { buildTriageStatsRowsSql } from "./triage-stats-query.js";
import { formatSku, parseNumber, roundMoney } from "./domain.js";
import { findApprovedProductHistory, findProductHistory, getBlingProducts, summarizeLot } from "./lots.js";
import { insertRows } from "./pg-bulk.js";
import { DEFAULT_NCM_BY_CATEGORY } from "./ncm-categories.js";
import { LAUDO_VIEWER_ROLE } from "./so-laudos.js";
import { normalizeWmsDeposits } from "./wms-labels.js";
import { DIAS_RETENCAO_VIDEO, MAX_VIDEOS_POR_LAUDO, TRIAGE_VIDEOS_PURGE_SQL, TRIAGE_VIDEOS_SCHEMA_SQL, extensaoVideo, laudoNaoEncontrado, limiteVideos } from "./triage-videos.js";
import { triageDiagnosisBlockReason } from "./triage-diagnosis-guard.js";
import { assertLaudoFitsBag, BAG_CLOSE_OPEN_REFUSAL, BAG_CLOSE_TOTAL_REFUSAL, BAG_TOTAL_AFTER_PIECES_REFUSAL, BAG_TOTAL_MISMATCH_REFUSAL, bagDestinationOf, bagTriageItemIdsNotSentToBling, destinationDepositName, EXIT_BAG_RECEIVE_REFUSAL, findTriageDiagnosisOption, isExitBag, laudoDepositFor, normalizeText } from "./bags.js";
import {
  WMS_UNIT_STATUS,
  assertValidWmsPosition,
  isValidWmsPosition,
  translateJzWmsLocation,
  buildWmsMovement,
  buildWmsUnit,
  compareWmsLocation,
  compareWmsUnitsFifo,
  extractTriageCode,
  normalizeWmsLocation,
  reserveWmsUnitsFifo,
  resolveWmsPick,
  suggestWmsLocations,
  summarizeWmsUnits,
  wmsUnitMatchesCode
} from "./wms-units.js";
import { computeCatalogReviewSignals } from "./catalog-review.js";
import { isBlingRateLimitFailure } from "./bling-rate-limit.js";
import { BLING_AUTHORIZATION_ERROR_PATTERN, isBlingAuthorizationFailure, isBlingAuthorizationNeeded, withBlingAuthorizationFailure } from "./bling-connection-status.js";

const { Pool } = pg;

const DATA_DIR = path.resolve("data");
const DB_PATH = path.join(DATA_DIR, "db.json");
const DEFAULT_PG_QUERY_TIMEOUT_MS = 30_000;
const DEFAULT_PG_STATEMENT_TIMEOUT_MS = 30_000;
const DEFAULT_PG_IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000;
const DEFAULT_PG_POOL_MAX = 10;

let pool;
let storeReady;
let blingSyncJobsNullableLotIdReady = false;
let wmsUnitTablesReady = null;
let wmsExpeditionTablesReady = null;
let localWmsWrites = Promise.resolve();
export const WMS_BLING_ENTRY_JOB = "wms_inventory_entry";
// Com a espera crescente ate 32 min, 48 falhas levam cerca de um dia. Depois disso o item fica
// parado (stopped/wms_stopped), com os dados guardados, ate novo envio ou reconexao do Bling.
const MAX_BLING_JOB_ATTEMPTS = 48;
const RATE_LIMIT_RETRY_MS = 5 * 60_000;

const NO_SHEET_ORIGINS = ["lote_sem_planilha", "entrada_diversos"];
const EXCESS_EXPORT_ORIGINS = ["excedente_externo", "lote_sem_planilha_manual"];
const CATALOG_LOT_SUGGESTIONS_BACKFILL_KEY = "catalog_lot_suggestions_backfilled";
const CONFERENCE_SETTINGS_KEY = "conference_registration";
const PRICE_DISPLAY_SETTINGS_KEY = "price_display";
const TRIAGE_TRANSFER_SETTINGS_KEY = "triage_transfer";
// A partir desta data, o operador so gera etiqueta nova depois de dar laudo (ou excluir) a que deixou aberta.
const TRIAGE_OPEN_LABEL_RULE_SINCE = "2026-10-07T03:00:00.000Z";
const STANDARD_ML_CODE_PATTERN = /^[A-Z]{4}[0-9]{5}$/;
const OPERATOR_DASHBOARD_ACTIONS = [
  "login",
  "search_ml",
  "scan_ml",
  "scan_transfer",
  "confirm_transfer_total",
  "create_manual_product",
  "create_external_excess",
  "view_lot",
  "view_pallet",
  "report_transfer_divergence"
];

const emptyDb = () => ({
  users: [],
  lots: [],
  products: [],
  rzItems: [],
  scans: [],
  labels: [],
  skuReservations: [],
  blingIntegrations: [],
  blingAccountIntegrations: [],
  blingSyncJobs: [],
  appSettings: {},
  userSettings: [],
  transferLots: [],
  transferItems: [],
  transferForcedOccurrences: [],
  transferDivergenceReports: [],
  wmsExpeditionOrders: [],
  wmsExpeditionItems: [],
  wmsExpeditionReservations: [],
  wmsExpeditionPicks: [],
  wmsUnits: [],
  wmsMovements: [],
  operatorActivities: [],
  operatorInvites: [],
  catalogProducts: [],
  catalogRequests: [],
  catalogRejectedRequests: [],
  noSheetSuggestions: [],
  triageItems: [],
  triageVideos: [],
  triageEvents: [],
  palletClosures: []
});

const CONFERENCE_FIELD_DEFAULTS = Object.freeze({
  ean: { enabled: true, required: false },
  link: { enabled: true, required: false },
  photo: { enabled: true, required: false },
  expirationDate: { enabled: false, required: false },
  boxDimensions: { enabled: false, required: false },
  weight: { enabled: false, required: false },
  stockLocation: { enabled: false, required: false, printOnLabel: false },
  category: { enabled: false, required: false, askBeforePrint: false },
  subcategory: { enabled: false, required: false },
  ncm: { enabled: false, required: false }
});

const PRICE_DISPLAY_DEFAULTS = Object.freeze({
  enabled: false,
  discountPercent: 30,
  discountLabel: "CLIENTE CLUBE PAGA",
  regularLabel: "DEMAIS CLIENTES",
  labelNameMaxFontSize: 72
});

const DEFAULT_TRIAGE_TRANSFER_SETTINGS = Object.freeze({
  enabled: true,
  defaultOriginDeposit: "Geral",
  diagnosisOptions: [
    { code: "OK_VENDA_INTERNET", label: "OK venda internet", destination: "ECOMMERCE", transferEnabled: true, depositOrigin: "Geral", depositDestination: "Ecommerce", requireAcceptance: true },
    { code: "OK_VENDA_DIRETA", label: "OK venda direta", destination: "VENDA_DIRETA", transferEnabled: true, depositOrigin: "Geral", depositDestination: "Venda Direta", requireAcceptance: true },
    { code: "OK_COM_DETALHES", label: "OK com detalhes", destination: "LOJA", transferEnabled: true, depositOrigin: "Geral", depositDestination: "Loja", requireAcceptance: true },
    { code: "RMA", label: "RMA", destination: "RMA", transferEnabled: true, depositOrigin: "Geral", depositDestination: "RMA", requireAcceptance: true },
    { code: "OK_FUNCIONANDO", label: "OK funcionando", destination: "LOJA", transferEnabled: true, depositOrigin: "Geral", depositDestination: "Loja", requireAcceptance: true },
    { code: "FUNCIONANDO_COM_DETALHES", label: "Funcionando com detalhes", destination: "LOJA", transferEnabled: true, depositOrigin: "Geral", depositDestination: "Loja", requireAcceptance: true },
    { code: "NAO_LIGA", label: "Nao liga", destination: "RMA", transferEnabled: true, depositOrigin: "Geral", depositDestination: "RMA", requireAcceptance: true },
    { code: "QUEBRADO_DANIFICADO", label: "Quebrado/danificado", destination: "RMA", transferEnabled: true, depositOrigin: "Geral", depositDestination: "RMA", requireAcceptance: true }
  ],
  destinations: [
    { code: "ECOMMERCE", label: "Ecommerce", depositName: "Ecommerce" },
    { code: "LOJA", label: "Loja", depositName: "Loja" },
    { code: "VENDA_DIRETA", label: "Venda direta", depositName: "Venda Direta" },
    { code: "RMA", label: "RMA", depositName: "RMA" }
  ],
  wmsDeposits: []
});

export function hasPostgres() {
  return Boolean(process.env.DATABASE_URL);
}

function envInt(name, fallback) {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function isStandardMlCode(codigoMl) {
  return STANDARD_ML_CODE_PATTERN.test(normalizeCode(codigoMl));
}

export function getPgPool() {
  if (!hasPostgres()) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 7000,
      query_timeout: envInt("PG_QUERY_TIMEOUT_MS", DEFAULT_PG_QUERY_TIMEOUT_MS),
      statement_timeout: envInt("PG_STATEMENT_TIMEOUT_MS", DEFAULT_PG_STATEMENT_TIMEOUT_MS),
      idle_in_transaction_session_timeout: envInt("PG_IDLE_IN_TRANSACTION_TIMEOUT_MS", DEFAULT_PG_IDLE_IN_TRANSACTION_TIMEOUT_MS),
      idleTimeoutMillis: 10000,
      max: envInt("PG_POOL_MAX", DEFAULT_PG_POOL_MAX),
      ssl: process.env.PGSSL === "false" ? false : process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
    });
  }
  return pool;
}

export async function closePgPool() {
  if (!pool) return;
  await pool.end();
  pool = undefined;
}

export async function ensureStore() {
  if (storeReady) return storeReady;
  storeReady = ensureStoreOnce().catch((error) => {
    storeReady = undefined;
    throw error;
  });
  return storeReady;
}

async function ensureStoreOnce() {
  if (hasPostgres()) {
    await ensurePgStore();
    return;
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(DB_PATH);
  } catch {
    await fs.writeFile(DB_PATH, JSON.stringify(emptyDb(), null, 2));
  }
  await migrateJsonStore();
}

async function migrateJsonStore() {
  const raw = await fs.readFile(DB_PATH, "utf8");
  const db = { ...emptyDb(), ...JSON.parse(raw || "{}") };
  let changed = normalizeDbTenants(db);
  const rejectedInQueue = (db.catalogRequests || []).filter((request) => request.status === "rejected");
  if (rejectedInQueue.length) {
    const archivedOriginalIds = new Set((db.catalogRejectedRequests || []).map((request) => request.originalRequestId));
    const archived = rejectedInQueue
      .filter((request) => !archivedOriginalIds.has(request.id))
      .map((request) => buildRejectedCatalogRequest(request, request.reviewedAt || new Date().toISOString()));
    db.catalogRejectedRequests = [...(db.catalogRejectedRequests || []), ...archived];
    db.catalogRequests = (db.catalogRequests || []).filter((request) => request.status !== "rejected");
    changed = true;
  }

  if (backfillJsonCatalogLotSuggestions(db)) changed = true;
  if (changed) await fs.writeFile(DB_PATH, JSON.stringify(db, null, 2));
}

function backfillJsonCatalogLotSuggestions(db) {
  db.appSettings = db.appSettings || {};
  if (db.appSettings[CATALOG_LOT_SUGGESTIONS_BACKFILL_KEY]) return false;

  const lotsById = new Map((db.lots || []).map((lot) => [lot.id, lot]));
  for (const product of db.products || []) {
    if ((product.origem || "planilha") !== "planilha") continue;
    if (!isStandardMlCode(product.codigoMl)) continue;
    const lot = lotsById.get(product.lotId);
    if (!lot?.userId) continue;
    mergePendingCatalogRequest(db.catalogRequests, buildLotCatalogRequest(db, { userId: lot.userId, lot, product }));
  }

  db.appSettings[CATALOG_LOT_SUGGESTIONS_BACKFILL_KEY] = new Date().toISOString();
  return true;
}

export async function readDb() {
  await ensureStore();
  if (hasPostgres()) return readPgDb();

  const raw = await fs.readFile(DB_PATH, "utf8");
  const db = { ...emptyDb(), ...JSON.parse(raw || "{}") };
  normalizeDbTenants(db);
  return db;
}

export async function writeDb(db) {
  await ensureStore();
  if (hasPostgres()) {
    await writePgDb(db);
    return;
  }

  normalizeDbTenants(db);
  await fs.writeFile(DB_PATH, JSON.stringify(db, null, 2));
}

export async function createUser({ name, email, password, parentUserId = null, soLaudos = false }) {
  await ensureStore();
  const normalizedEmail = email.trim().toLowerCase();
  const owner = parentUserId ? await getUserById(parentUserId) : null;
  const operatorCode = owner ? await nextOperatorCode(owner.id) : null;
  const user = {
    id: randomUUID(),
    tenantId: owner?.tenantId || randomUUID(),
    tenantName: owner?.tenantName || name.trim(),
    parentUserId: owner?.id || null,
    role: owner ? (soLaudos ? LAUDO_VIEWER_ROLE : "operator") : "owner",
    operatorCode,
    acceptedDeposits: [],
    triageAccess: false,
    transferAccess: false,
    stockTransferAcceptanceAccess: false,
    operatorStatsAccess: false,
    largeQrLabelAccess: false,
    viewSalePriceAccess: !owner,
    viewCostPriceAccess: !owner,
    name: name.trim(),
    email: normalizedEmail,
    passwordHash: await bcrypt.hash(password, 10),
    createdAt: new Date().toISOString()
  };

  if (hasPostgres()) {
    try {
      await ensureUserStockTransferAcceptanceColumnPg();
      await ensureUserAcceptedDepositsColumnPg();
      await ensureUserPriceViewColumnsPg();
      await query(
        `insert into users (id, tenant_id, tenant_name, parent_user_id, role, operator_code, accepted_deposits, triage_access, transfer_access, stock_transfer_acceptance_access, operator_stats_access, large_qr_label_access, view_sale_price_access, view_cost_price_access, name, email, password_hash, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [user.id, user.tenantId, user.tenantName, user.parentUserId, user.role, user.operatorCode, JSON.stringify(user.acceptedDeposits), user.triageAccess, user.transferAccess, user.stockTransferAcceptanceAccess, user.operatorStatsAccess, user.largeQrLabelAccess, user.viewSalePriceAccess, user.viewCostPriceAccess, user.name, user.email, user.passwordHash, user.createdAt]
      );
    } catch (error) {
      if (error.code === "23505") throw new Error("E-mail jÃ¡ cadastrado.");
      throw error;
    }
    return sanitizeUser(user);
  }

  const db = await readDb();
  if (db.users.some((item) => item.email === normalizedEmail)) {
    throw new Error("E-mail jÃ¡ cadastrado.");
  }
  db.users.push(user);
  await writeDb(db);
  return sanitizeUser(user);
}

export async function createOperator({ ownerUserId, name, email, password, soLaudos = false }) {
  return createUser({ name, email, password, parentUserId: ownerUserId, soLaudos });
}

export async function createOperatorInvite({ ownerUserId, tokenHash, expiresAt }) {
  await ensureStore();
  const owner = await getUserById(ownerUserId);
  if (!owner || owner.parentUserId) throw new Error("Usuario principal nao encontrado.");
  const invite = {
    id: randomUUID(),
    ownerUserId,
    tokenHash,
    expiresAt,
    createdAt: new Date().toISOString()
  };

  if (hasPostgres()) {
    await query("delete from operator_invites where owner_user_id = $1 or expires_at <= now()", [ownerUserId]);
    await query(
      `insert into operator_invites (id, owner_user_id, token_hash, expires_at, created_at)
       values ($1, $2, $3, $4, $5)`,
      [invite.id, invite.ownerUserId, invite.tokenHash, invite.expiresAt, invite.createdAt]
    );
    return publicOperatorInvite(invite, owner);
  }

  const db = await readDb();
  const now = new Date();
  db.operatorInvites = (db.operatorInvites || []).filter((item) => item.ownerUserId !== ownerUserId && new Date(item.expiresAt) > now);
  db.operatorInvites.push(invite);
  await writeDb(db);
  return publicOperatorInvite(invite, owner);
}

export async function getOperatorInvite(tokenHash) {
  await ensureStore();
  const invite = await getOperatorInviteByTokenHash(tokenHash);
  if (!invite) throw notFound("Link de cadastro invalido ou expirado.");
  const owner = await getUserById(invite.ownerUserId);
  if (!owner) throw notFound("Usuario principal nao encontrado.");
  return publicOperatorInvite(invite, owner);
}

export async function acceptOperatorInvite({ tokenHash, name, email, password }) {
  await ensureStore();
  const invite = await getOperatorInviteByTokenHash(tokenHash);
  if (!invite) throw notFound("Link de cadastro invalido ou expirado.");
  const operator = await createOperator({ ownerUserId: invite.ownerUserId, name, email, password });

  if (hasPostgres()) {
    await query("delete from operator_invites where id = $1", [invite.id]);
  } else {
    const db = await readDb();
    db.operatorInvites = (db.operatorInvites || []).filter((item) => item.id !== invite.id);
    await writeDb(db);
  }

  return operator;
}

export async function verifyUser(email, password) {
  await ensureStore();
  const normalizedEmail = email.trim().toLowerCase();
  let user;

  if (hasPostgres()) {
    const result = await query("select * from users where email = $1 limit 1", [normalizedEmail]);
    user = result.rows[0] && userFromRow(result.rows[0]);
  } else {
    const db = await readDb();
    user = db.users.find((item) => item.email === normalizedEmail);
  }

  if (!user || !(await bcrypt.compare(password, user.passwordHash))) return null;
  return sanitizeUser(user);
}

async function getUserById(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("select * from users where id = $1 limit 1", [userId]);
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }

  const db = await readDb();
  return db.users.find((user) => user.id === userId) || null;
}

export async function getPublicUserById(userId) {
  return sanitizeUser(await getUserById(userId));
}

export async function getUserConferenceSettings(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      "select value from user_settings where user_id = $1 and key = $2 limit 1",
      [userId, CONFERENCE_SETTINGS_KEY]
    );
    return normalizeConferenceSettings(result.rows[0]?.value || {});
  }

  const db = await readDb();
  const setting = (db.userSettings || []).find((item) => item.userId === userId && item.key === CONFERENCE_SETTINGS_KEY);
  return normalizeConferenceSettings(setting?.value || {});
}

export async function saveUserConferenceSettings(userId, payload = {}) {
  await ensureStore();
  const settings = normalizeConferenceSettings(payload);
  const now = new Date().toISOString();

  if (hasPostgres()) {
    const result = await query(
      `insert into user_settings (user_id, key, value, updated_at)
       values ($1, $2, $3, $4)
       on conflict (user_id, key)
       do update set value = excluded.value, updated_at = excluded.updated_at
       returning value`,
      [userId, CONFERENCE_SETTINGS_KEY, settings, now]
    );
    return normalizeConferenceSettings(result.rows[0]?.value || settings);
  }

  const db = await readDb();
  db.userSettings = db.userSettings || [];
  const existing = db.userSettings.find((item) => item.userId === userId && item.key === CONFERENCE_SETTINGS_KEY);
  if (existing) {
    existing.value = settings;
    existing.updatedAt = now;
  } else {
    db.userSettings.push({ userId, key: CONFERENCE_SETTINGS_KEY, value: settings, createdAt: now, updatedAt: now });
  }
  await writeDb(db);
  return settings;
}

export async function getUserPriceDisplaySettings(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      "select value from user_settings where user_id = $1 and key = $2 limit 1",
      [userId, PRICE_DISPLAY_SETTINGS_KEY]
    );
    return normalizePriceDisplaySettings(result.rows[0]?.value || {});
  }

  const db = await readDb();
  const setting = (db.userSettings || []).find((item) => item.userId === userId && item.key === PRICE_DISPLAY_SETTINGS_KEY);
  return normalizePriceDisplaySettings(setting?.value || {});
}

export async function saveUserPriceDisplaySettings(userId, payload = {}) {
  await ensureStore();
  const settings = normalizePriceDisplaySettings(payload);
  const now = new Date().toISOString();

  if (hasPostgres()) {
    await query(
      `insert into user_settings (user_id, key, value, updated_at)
       values ($1, $2, $3, $4)
       on conflict (user_id, key)
       do update set value = excluded.value, updated_at = excluded.updated_at`,
      [userId, PRICE_DISPLAY_SETTINGS_KEY, settings, now]
    );
    return settings;
  }

  const db = await readDb();
  db.userSettings = db.userSettings || [];
  const existing = db.userSettings.find((item) => item.userId === userId && item.key === PRICE_DISPLAY_SETTINGS_KEY);
  if (existing) {
    existing.value = settings;
    existing.updatedAt = now;
  } else {
    db.userSettings.push({ userId, key: PRICE_DISPLAY_SETTINGS_KEY, value: settings, createdAt: now, updatedAt: now });
  }
  await writeDb(db);
  return settings;
}

export async function getUserTriageTransferSettings(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      "select value from user_settings where user_id = $1 and key = $2 limit 1",
      [userId, TRIAGE_TRANSFER_SETTINGS_KEY]
    );
    return normalizeTriageTransferSettings(result.rows[0]?.value || {});
  }

  const db = await readDb();
  const setting = (db.userSettings || []).find((item) => item.userId === userId && item.key === TRIAGE_TRANSFER_SETTINGS_KEY);
  return normalizeTriageTransferSettings(setting?.value || {});
}

export async function saveUserTriageTransferSettings(userId, payload = {}) {
  await ensureStore();
  const settings = normalizeTriageTransferSettings(payload);
  const now = new Date().toISOString();

  if (hasPostgres()) {
    const result = await query(
      `insert into user_settings (user_id, key, value, updated_at)
       values ($1, $2, $3, $4)
       on conflict (user_id, key)
       do update set value = excluded.value, updated_at = excluded.updated_at
       returning value`,
      [userId, TRIAGE_TRANSFER_SETTINGS_KEY, settings, now]
    );
    return normalizeTriageTransferSettings(result.rows[0]?.value || settings);
  }

  const db = await readDb();
  db.userSettings = db.userSettings || [];
  const existing = db.userSettings.find((item) => item.userId === userId && item.key === TRIAGE_TRANSFER_SETTINGS_KEY);
  if (existing) {
    existing.value = settings;
    existing.updatedAt = now;
  } else {
    db.userSettings.push({ userId, key: TRIAGE_TRANSFER_SETTINGS_KEY, value: settings, createdAt: now, updatedAt: now });
  }
  await writeDb(db);
  return settings;
}

export function sanitizeUser(user) {
  if (!user) return null;
  const role = user.role || (user.parentUserId ? "operator" : "owner");
  const acceptedDeposits = normalizeAcceptedDeposits(user.acceptedDeposits || user.accepted_deposits || []);
  const viewSalePriceAccess = userCanViewSalePrice(user, role);
  const viewCostPriceAccess = userCanViewCostPrice(user, role);
  const sanitized = {
    id: user.id,
    tenantId: user.tenantId || user.id,
    tenantName: user.tenantName || user.name,
    parentUserId: user.parentUserId || null,
    workspaceUserId: user.parentUserId || user.id,
    role,
    operatorCode: user.operatorCode || null,
    name: user.name,
    email: user.email,
    viewSalePriceAccess,
    viewCostPriceAccess
  };
  if (acceptedDeposits.length) sanitized.acceptedDeposits = acceptedDeposits;
  if (user.triageAccess) sanitized.triageAccess = true;
  if (user.transferAccess) sanitized.transferAccess = true;
  if (user.stockTransferAcceptanceAccess) sanitized.stockTransferAcceptanceAccess = true;
  if (user.operatorStatsAccess) sanitized.operatorStatsAccess = true;
  if (user.largeQrLabelAccess) sanitized.largeQrLabelAccess = true;
  return sanitized;
}

function userCanViewSalePrice(user = {}, role = user.role || (user.parentUserId ? "operator" : "owner")) {
  if (typeof user.viewSalePriceAccess === "boolean") return user.viewSalePriceAccess;
  if (typeof user.view_sale_price_access === "boolean") return user.view_sale_price_access;
  return !["operator", "account_admin", LAUDO_VIEWER_ROLE].includes(role);
}

function userCanViewCostPrice(user = {}, role = user.role || (user.parentUserId ? "operator" : "owner")) {
  if (typeof user.viewCostPriceAccess === "boolean") return user.viewCostPriceAccess;
  if (typeof user.view_cost_price_access === "boolean") return user.view_cost_price_access;
  return !["operator", "account_admin", LAUDO_VIEWER_ROLE].includes(role);
}

export async function updateOperatorAccountAdmin({ ownerUserId, operatorUserId, accountAdminAccess }) {
  await ensureStore();
  const role = accountAdminAccess ? "account_admin" : "operator";
  if (hasPostgres()) {
    const result = await query("update users set role = $3 where id = $2 and parent_user_id = $1 and role in ('operator', 'account_admin') returning *", [ownerUserId, operatorUserId, role]);
    if (!result.rows.length) throw notFound("Operador nao encontrado nesta conta.");
    return { operator: sanitizeUser(userFromRow(result.rows[0])) };
  }
  const db = await readDb();
  const user = db.users.find(item => item.id === operatorUserId && item.parentUserId === ownerUserId && ["operator", "account_admin"].includes(item.role));
  if (!user) throw notFound("Operador nao encontrado nesta conta.");
  user.role = role;
  await writeDb(db);
  return { operator: sanitizeUser(user) };
}

export async function promoteUserToAdmin(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("update users set role = 'admin' where id = $1 returning *", [userId]);
    if (!result.rows.length) throw notFound("Usuario nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }
  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("Usuario nao encontrado.");
  user.role = "admin";
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateUserTriageAccessForAdmin(userId, triageAccess) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("update users set triage_access = $2 where id = $1 returning *", [userId, Boolean(triageAccess)]);
    if (!result.rows.length) throw notFound("Usuario nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("Usuario nao encontrado.");
  user.triageAccess = Boolean(triageAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateUserTransferAccessForAdmin(userId, transferAccess) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("update users set transfer_access = $2 where id = $1 returning *", [userId, Boolean(transferAccess)]);
    if (!result.rows.length) throw notFound("Usuario nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("Usuario nao encontrado.");
  user.transferAccess = Boolean(transferAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateUserStockTransferAcceptanceAccessForAdmin(userId, stockTransferAcceptanceAccess) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserStockTransferAcceptanceColumnPg();
    await ensureUserAcceptedDepositsColumnPg();
    const result = await query("update users set stock_transfer_acceptance_access = $2 where id = $1 returning *", [userId, Boolean(stockTransferAcceptanceAccess)]);
    if (!result.rows.length) throw notFound("Usuario nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("Usuario nao encontrado.");
  user.stockTransferAcceptanceAccess = Boolean(stockTransferAcceptanceAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateUserOperatorStatsAccessForAdmin(userId, operatorStatsAccess) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("update users set operator_stats_access = $2 where id = $1 returning *", [userId, Boolean(operatorStatsAccess)]);
    if (!result.rows.length) throw notFound("Usuario nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("Usuario nao encontrado.");
  user.operatorStatsAccess = Boolean(operatorStatsAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorTriageAccess({ ownerUserId, operatorUserId, triageAccess }) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      "update users set triage_access = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, Boolean(triageAccess)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.triageAccess = Boolean(triageAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorTransferAccess({ ownerUserId, operatorUserId, transferAccess }) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      "update users set transfer_access = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, Boolean(transferAccess)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.transferAccess = Boolean(transferAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateUserViewSalePriceAccessForAdmin(userId, viewSalePriceAccess) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserPriceViewColumnsPg();
    const result = await query("update users set view_sale_price_access = $2 where id = $1 returning *", [userId, Boolean(viewSalePriceAccess)]);
    if (!result.rows.length) throw notFound("Usuario nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("Usuario nao encontrado.");
  user.viewSalePriceAccess = Boolean(viewSalePriceAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateUserViewCostPriceAccessForAdmin(userId, viewCostPriceAccess) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserPriceViewColumnsPg();
    const result = await query("update users set view_cost_price_access = $2 where id = $1 returning *", [userId, Boolean(viewCostPriceAccess)]);
    if (!result.rows.length) throw notFound("Usuario nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("Usuario nao encontrado.");
  user.viewCostPriceAccess = Boolean(viewCostPriceAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorStockTransferAcceptanceAccess({ ownerUserId, operatorUserId, stockTransferAcceptanceAccess }) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserStockTransferAcceptanceColumnPg();
    const result = await query(
      "update users set stock_transfer_acceptance_access = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, Boolean(stockTransferAcceptanceAccess)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.stockTransferAcceptanceAccess = Boolean(stockTransferAcceptanceAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorAcceptedDeposits({ ownerUserId, operatorUserId, acceptedDeposits }) {
  await ensureStore();
  const deposits = normalizeAcceptedDeposits(acceptedDeposits);
  if (hasPostgres()) {
    await ensureUserAcceptedDepositsColumnPg();
    const result = await query(
      "update users set accepted_deposits = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, JSON.stringify(deposits)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.acceptedDeposits = deposits;
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorStatsAccess({ ownerUserId, operatorUserId, operatorStatsAccess }) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      "update users set operator_stats_access = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, Boolean(operatorStatsAccess)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.operatorStatsAccess = Boolean(operatorStatsAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorLargeQrLabelAccess({ ownerUserId, operatorUserId, largeQrLabelAccess }) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      "update users set large_qr_label_access = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, Boolean(largeQrLabelAccess)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.largeQrLabelAccess = Boolean(largeQrLabelAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorViewSalePriceAccess({ ownerUserId, operatorUserId, viewSalePriceAccess }) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserPriceViewColumnsPg();
    const result = await query(
      "update users set view_sale_price_access = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, Boolean(viewSalePriceAccess)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.viewSalePriceAccess = Boolean(viewSalePriceAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

export async function updateOperatorViewCostPriceAccess({ ownerUserId, operatorUserId, viewCostPriceAccess }) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserPriceViewColumnsPg();
    const result = await query(
      "update users set view_cost_price_access = $3 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, Boolean(viewCostPriceAccess)]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!user) throw notFound("Operador nao encontrado.");
  user.viewCostPriceAccess = Boolean(viewCostPriceAccess);
  await writeDb(db);
  return { user: sanitizeUser(user) };
}

async function nextOperatorCode(ownerUserId) {
  const firstCode = 1001;
  if (hasPostgres()) {
    const result = await query("select max(operator_code)::int as max_code from users where parent_user_id = $1", [ownerUserId]);
    return Math.max(firstCode - 1, Number(result.rows[0]?.max_code || 0)) + 1;
  }

  const db = await readDb();
  const maxCode = (db.users || [])
    .filter((user) => user.parentUserId === ownerUserId)
    .reduce((max, user) => Math.max(max, Number(user.operatorCode || 0)), 0);
  return Math.max(firstCode - 1, maxCode) + 1;
}

export async function listOperatorsForUser(ownerUserId, period = {}) {
  await ensureStore();
  const range = normalizeOperatorActivityRange(period);
  if (hasPostgres()) {
    const result = await query(
      `
        select
          u.*,
          coalesce(od.day_totals, '{}'::jsonb) as day_totals,
          count(oa.id) filter (where oa.action = any($4::text[]))::int as activity_total,
          max(oa.created_at) as last_activity_at,
          count(oa.id) filter (where oa.action = 'login')::int as login_total,
          count(oa.id) filter (where oa.action = 'search_ml')::int as search_total,
          count(oa.id) filter (where oa.action in ('scan_ml', 'scan_transfer'))::int as scan_total,
          (
            count(oa.id) filter (
              where oa.action = 'scan_ml'
                and coalesce(oa.metadata->>'source', '') <> 'diverse_lot'
                and coalesce(oa.metadata->>'status', '') not in ('desconhecido', 'historico', 'outro_rz')
            )
            + coalesce(op.entry_found_total, 0)
            + coalesce(om.sheet_pallet_total, 0)
          )::int as registration_scan_total,
          count(oa.id) filter (where oa.action = 'scan_transfer')::int as transfer_scan_total,
          coalesce(
            nullif(op.entry_created_total, 0),
            count(oa.id) filter (
              where oa.action in ('create_manual_product', 'create_external_excess')
                and coalesce(oa.metadata->>'source', '') <> 'diverse_lot'
            ),
            0
          )::int as create_total,
          (
            count(oa.id) filter (
              where oa.action = 'scan_ml'
                and coalesce(oa.metadata->>'source', '') <> 'diverse_lot'
                and coalesce(oa.metadata->>'status', '') not in ('desconhecido', 'historico', 'outro_rz')
            )
            + coalesce(
              nullif(op.entry_product_total, 0),
              count(oa.id) filter (
                where oa.action in ('create_manual_product', 'create_external_excess')
                  and coalesce(oa.metadata->>'source', '') <> 'diverse_lot'
              ),
              0
            )
            + coalesce(om.sheet_pallet_total, 0)
          )::int as entry_item_total,
          coalesce(op.entry_day_totals, '{}'::jsonb) as entry_day_totals,
          coalesce(om.sheet_pallet_day_totals, '{}'::jsonb) as sheet_pallet_day_totals,
          coalesce(op.create_day_totals, '{}'::jsonb) as create_day_totals,
          count(oa.id) filter (where oa.action = 'view_lot')::int as lot_view_total,
          count(oa.id) filter (where oa.action = 'view_pallet')::int as pallet_view_total,
          count(oa.id) filter (where oa.action = 'report_transfer_divergence')::int as production_error_total
        from users u
        left join operator_activities oa on oa.operator_user_id = u.id
          and ($2::timestamptz is null or oa.created_at >= $2::timestamptz)
          and ($3::timestamptz is null or oa.created_at <= $3::timestamptz)
          and not (
            (lower(coalesce(u.name, '')) like '%eduarda%' or lower(coalesce(u.email, '')) like '%eduarda%')
            and (
              oa.created_at::date in (date '2026-06-24', date '2026-06-26')
              or (oa.created_at at time zone 'America/Sao_Paulo')::date in (date '2026-06-24', date '2026-06-26')
            )
          )
        left join (
          select operator_user_id, jsonb_object_agg(activity_day, day_total) as day_totals
          from (
            select
              oa.operator_user_id,
              to_char(oa.created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as activity_day,
              count(*)::int as day_total
            from operator_activities oa
            join users ou on ou.id = oa.operator_user_id
            where oa.owner_user_id = $1
              and oa.action = any($4::text[])
              and ($2::timestamptz is null or oa.created_at >= $2::timestamptz)
              and ($3::timestamptz is null or oa.created_at <= $3::timestamptz)
              and not (
                (lower(coalesce(ou.name, '')) like '%eduarda%' or lower(coalesce(ou.email, '')) like '%eduarda%')
                and (
                  oa.created_at::date in (date '2026-06-24', date '2026-06-26')
                  or (oa.created_at at time zone 'America/Sao_Paulo')::date in (date '2026-06-24', date '2026-06-26')
                )
              )
            group by oa.operator_user_id, to_char(oa.created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')
          ) daily_operator_activity
          group by operator_user_id
        ) od on od.operator_user_id = u.id
        left join (
          select
            operator_user_id,
            coalesce(sum(entry_found_total), 0)::int as entry_found_total,
            coalesce(sum(entry_created_total), 0)::int as entry_created_total,
            coalesce(sum(entry_product_total), 0)::int as entry_product_total,
            coalesce(jsonb_object_agg(product_day, entry_product_total) filter (where entry_product_total > 0), '{}'::jsonb) as entry_day_totals,
            coalesce(jsonb_object_agg(product_day, entry_created_total) filter (where entry_created_total > 0), '{}'::jsonb) as create_day_totals
          from (
            select
              coalesce(p.operator_user_id, p.created_by_user_id) as operator_user_id,
              to_char(p.created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as product_day,
              coalesce(sum(greatest(coalesce(p.qtd_total, 0), 1)) filter (where p.origem in ('lote_sem_planilha', 'entrada_diversos')), 0)::int as entry_found_total,
              coalesce(sum(greatest(coalesce(p.qtd_total, 0), 1)) filter (where p.origem in ('lote_sem_planilha_manual', 'excedente_externo')), 0)::int as entry_created_total,
              coalesce(sum(greatest(coalesce(p.qtd_total, 0), 1)) filter (where p.origem in ('lote_sem_planilha', 'entrada_diversos', 'lote_sem_planilha_manual', 'excedente_externo')), 0)::int as entry_product_total
            from products p
            join lots l on l.id = p.lot_id
            where l.user_id = $1
              and coalesce(p.operator_user_id, p.created_by_user_id) is not null
              and ($2::timestamptz is null or p.created_at >= $2::timestamptz)
              and ($3::timestamptz is null or p.created_at <= $3::timestamptz)
            group by coalesce(p.operator_user_id, p.created_by_user_id), to_char(p.created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')
          ) product_daily
          group by operator_user_id
        ) op on op.operator_user_id = u.id
        -- Peca de lote com planilha bipada num pallet pela tela sem planilha: nao cria produto do
        -- operador, entao a contagem por produto acima nao ve. Conta pela bipagem de quem bipou.
        left join (
          select
            operator_user_id,
            coalesce(sum(day_total), 0)::int as sheet_pallet_total,
            coalesce(jsonb_object_agg(scan_day, day_total), '{}'::jsonb) as sheet_pallet_day_totals
          from (
            select
              oa.operator_user_id,
              to_char(oa.created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as scan_day,
              count(*)::int as day_total
            from operator_activities oa
            join users ou on ou.id = oa.operator_user_id
            join products p on p.id = oa.metadata->>'productId'
            where oa.owner_user_id = $1
              and oa.action = 'scan_ml'
              and oa.metadata->>'source' = 'diverse_lot'
              and oa.metadata->>'status' in ('mesmo_sku_novo_rz', 'conferido_rz')
              and p.origem not in ('lote_sem_planilha', 'entrada_diversos', 'lote_sem_planilha_manual', 'excedente_externo')
              and ($2::timestamptz is null or oa.created_at >= $2::timestamptz)
              and ($3::timestamptz is null or oa.created_at <= $3::timestamptz)
              and not (
                (lower(coalesce(ou.name, '')) like '%eduarda%' or lower(coalesce(ou.email, '')) like '%eduarda%')
                and (
                  oa.created_at::date in (date '2026-06-24', date '2026-06-26')
                  or (oa.created_at at time zone 'America/Sao_Paulo')::date in (date '2026-06-24', date '2026-06-26')
                )
              )
            group by oa.operator_user_id, to_char(oa.created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')
          ) sheet_pallet_daily
          group by operator_user_id
        ) om on om.operator_user_id = u.id
        where u.parent_user_id = $1
        group by u.id, od.day_totals, op.entry_found_total, op.entry_created_total, op.entry_product_total, op.entry_day_totals, op.create_day_totals, om.sheet_pallet_total, om.sheet_pallet_day_totals
        order by u.created_at desc
      `,
      [ownerUserId, range.startAt, range.endAt, OPERATOR_DASHBOARD_ACTIONS]
    );
    return result.rows.map((row) => ({ ...sanitizeUser(userFromRow(row)), stats: operatorStatsFromRow(row) }));
  }

  const db = await readDb();
  return db.users
    .filter((user) => user.parentUserId === ownerUserId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((user) => ({ ...sanitizeUser(user), stats: summarizeOperatorActivities(db.operatorActivities || [], user.id, range, user, db) }));
}

export async function recordOperatorActivity(user, action, metadata = {}) {
  if (!action) return null;
  const role = user?.role || (user?.parentUserId ? "operator" : "owner");
  const operatorUserId = ["operator", "account_admin"].includes(role) ? user.id : null;
  const ownerUserId = user?.workspaceUserId || user?.parentUserId || null;
  if (!operatorUserId || !ownerUserId) return null;
  await ensureStore();
  const activity = {
    id: randomUUID(),
    ownerUserId,
    operatorUserId,
    action,
    metadata,
    createdAt: new Date().toISOString()
  };

  if (hasPostgres()) {
    await query(
      `insert into operator_activities (id, owner_user_id, operator_user_id, action, metadata, created_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [activity.id, activity.ownerUserId, activity.operatorUserId, activity.action, JSON.stringify(activity.metadata || {}), activity.createdAt]
    );
    return activity;
  }

  return serializeLocalWmsWrite(async () => {
    const db = await readDb();
    db.operatorActivities.push(activity);
    await writeDb(db);
    return activity;
  });
}

// Atividade gravada sem sessao (ex.: fila do Bling): sem operador conhecido, o dono e o ator.
export async function recordWorkspaceActivity({ ownerUserId, operatorUserId = null, action, metadata = {} }) {
  if (!ownerUserId || !action) return null;
  await ensureStore();
  const activity = {
    id: randomUUID(),
    ownerUserId,
    operatorUserId: operatorUserId || ownerUserId,
    action,
    metadata,
    createdAt: new Date().toISOString()
  };
  if (hasPostgres()) {
    await query(
      `insert into operator_activities (id, owner_user_id, operator_user_id, action, metadata, created_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [activity.id, activity.ownerUserId, activity.operatorUserId, activity.action, JSON.stringify(activity.metadata || {}), activity.createdAt]
    );
    return activity;
  }
  return serializeLocalWmsWrite(async () => {
    const db = await readDb();
    db.operatorActivities = db.operatorActivities || [];
    db.operatorActivities.push(activity);
    await writeDb(db);
    return activity;
  });
}

export async function listUsersForAdmin() {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserStockTransferAcceptanceColumnPg();
    await ensureUserAcceptedDepositsColumnPg();
    await ensureUserPriceViewColumnsPg();
    const result = await query(
      `
        select
          u.id,
          u.tenant_id,
          u.tenant_name,
          u.parent_user_id,
          u.role,
          u.operator_code,
          u.accepted_deposits,
          u.triage_access,
          u.transfer_access,
          u.stock_transfer_acceptance_access,
          u.operator_stats_access,
          u.large_qr_label_access,
          u.view_sale_price_access,
          u.view_cost_price_access,
          u.name,
          u.email,
          u.created_at,
          count(distinct l.id)::int as total_lots,
          count(distinct p.id)::int as total_products
        from users u
        left join lots l on l.user_id = u.id
        left join products p on p.lot_id = l.id
        group by u.id
        order by u.created_at desc
      `
    );
    const users = result.rows.map((row) => {
      const user = userFromRow(row);
      return {
        ...sanitizeUser(user),
        createdAt: iso(row.created_at),
        totalLots: Number(row.total_lots || 0),
        totalProducts: Number(row.total_products || 0)
      };
    });
    return groupAdminUsersWithOperators(users);
  }

  const db = await readDb();
  const users = db.users
    .map((user) => {
      const lots = db.lots.filter((lot) => lot.userId === user.id);
      const lotIds = new Set(lots.map((lot) => lot.id));
      return {
        ...sanitizeUser(user),
        createdAt: user.createdAt,
        totalLots: lots.length,
        totalProducts: db.products.filter((product) => lotIds.has(product.lotId)).length
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return groupAdminUsersWithOperators(users);
}

export async function listBlingIntegrationsForAdmin() {
  await ensureStore();
  if (hasPostgres()) {
    await ensureUserStockTransferAcceptanceColumnPg();
    await ensureUserAcceptedDepositsColumnPg();
    const result = await query(
      `
        select
          bi.user_id,
          bi.client_id,
          bi.access_token,
          bi.refresh_token,
          bi.token_expires_at,
          bi.updated_at,
          u.id,
          u.tenant_id,
          u.tenant_name,
          u.parent_user_id,
          u.role,
          u.operator_code,
          u.accepted_deposits,
          u.triage_access,
          u.transfer_access,
          u.stock_transfer_acceptance_access,
          u.operator_stats_access,
          u.large_qr_label_access,
          u.name,
          u.email,
          u.created_at
        from bling_integrations bi
        join users u on u.id = bi.user_id
        order by bi.updated_at desc
      `
    );
    return result.rows.map((row) => ({
      user: sanitizeUser(userFromRow(row)),
      integration: publicBlingIntegration(blingIntegrationFromRow(row))
    }));
  }

  const db = await readDb();
  const usersById = new Map((db.users || []).map((user) => [user.id, sanitizeUser(user)]));
  return (db.blingIntegrations || [])
    .filter((integration) => usersById.has(integration.userId))
    .map((integration) => ({
      user: usersById.get(integration.userId),
      integration: publicBlingIntegration(integration)
    }))
    .sort((a, b) => String(b.integration?.updatedAt || "").localeCompare(String(a.integration?.updatedAt || "")));
}

export async function listLotsForAdmin() {
  await ensureStore();
  if (hasPostgres()) {
    return listLotsForAdminPg();
  }

  const db = await readDb();
  const usersById = new Map(db.users.map((user) => [user.id, sanitizeUser(user)]));
  return db.lots
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((lot) => ({
      ...summarizeLot(db, lot),
      user: usersById.get(lot.userId) || null
    }));
}

async function listLotsForAdminPg() {
  await ensureUserStockTransferAcceptanceColumnPg();
  const result = await query(
    `
      with product_counts as (
        select
          lot_id,
          count(*)::int as total_products,
          count(*) filter (where origem = any($1::text[]))::int as total_excess_external
        from products
        group by lot_id
      ),
      rz_totals as (
        select
          ri.lot_id,
          count(distinct ri.codigo_rz)::int as total_rzs,
          coalesce(sum(ri.qtd_esperada), 0)::numeric as expected_qty,
          coalesce(sum(ri.qtd_conferida), 0)::numeric as checked_qty,
          coalesce(sum(ri.qtd_esperada * coalesce(p.valor_unit, 0)), 0)::numeric as expected_value,
          coalesce(sum(case when ri.tipo_item = 'excedente_externo' then 0 else least(ri.qtd_conferida, ri.qtd_esperada) * coalesce(p.valor_unit, 0) end), 0)::numeric as checked_value,
          coalesce(sum((case when ri.tipo_item = 'excedente_externo' then ri.qtd_conferida else greatest(0, ri.qtd_conferida - ri.qtd_esperada) end) * coalesce(p.valor_unit, 0)), 0)::numeric as excess_value
        from rz_items ri
        left join products p on p.id = ri.product_id
        group by ri.lot_id
      )
      select
        l.*,
        coalesce(pc.total_products, 0)::int as total_products,
        coalesce(pc.total_excess_external, 0)::int as total_excess_external,
        coalesce(rt.total_rzs, 0)::int as total_rzs,
        coalesce(rt.expected_qty, 0)::numeric as expected_qty,
        coalesce(rt.checked_qty, 0)::numeric as checked_qty,
        coalesce(rt.expected_value, 0)::numeric as expected_value,
        coalesce(rt.checked_value, 0)::numeric as checked_value,
        coalesce(rt.excess_value, 0)::numeric as excess_value,
        u.id as user_id_owner,
        u.tenant_id as user_tenant_id,
        u.tenant_name as user_tenant_name,
        u.parent_user_id as user_parent_user_id,
        u.role as user_role,
        u.operator_code as user_operator_code,
        u.triage_access as user_triage_access,
        u.transfer_access as user_transfer_access,
        u.stock_transfer_acceptance_access as user_stock_transfer_acceptance_access,
        u.operator_stats_access as user_operator_stats_access,
        u.large_qr_label_access as user_large_qr_label_access,
        u.view_sale_price_access as user_view_sale_price_access,
        u.view_cost_price_access as user_view_cost_price_access,
        u.name as user_name,
        u.email as user_email,
        u.password_hash as user_password_hash,
        u.created_at as user_created_at
      from lots l
      left join product_counts pc on pc.lot_id = l.id
      left join rz_totals rt on rt.lot_id = l.id
      left join users u on u.id = l.user_id
      order by l.created_at desc
    `,
    [EXCESS_EXPORT_ORIGINS]
  );

  return result.rows.map((row) => {
    const lot = lotFromRow(row);
    const expectedQty = num(row.expected_qty);
    const checkedQty = num(row.checked_qty);
    const expectedValue = num(row.expected_value);
    const checkedValue = num(row.checked_value);
    const excessValue = num(row.excess_value);
    const user = row.user_id_owner ? sanitizeUser(userFromPrefixedRow(row, "user_")) : null;
    return {
      ...lot,
      totalProducts: Number(row.total_products || 0),
      totalItems: expectedQty,
      totalExcessExternal: Number(row.total_excess_external || 0),
      progress: {
        expectedQty,
        checkedQty,
        qtyPercent: percent(checkedQty, expectedQty),
        expectedValue: roundMoney(expectedValue),
        checkedValue: roundMoney(checkedValue),
        excessValue: roundMoney(excessValue),
        checkedPlusExcessValue: roundMoney(checkedValue + excessValue),
        valuePercent: percent(checkedValue, expectedValue)
      },
      rzs: Array.from({ length: Number(row.total_rzs || 0) }, () => ({})),
      user
    };
  });
}

function groupAdminUsersWithOperators(users) {
  const operatorsByOwner = new Map();
  const owners = [];

  for (const user of users) {
    if (user.parentUserId) {
      const operators = operatorsByOwner.get(user.parentUserId) || [];
      operators.push(user);
      operatorsByOwner.set(user.parentUserId, operators);
      continue;
    }
    owners.push(user);
  }

  return owners.map((user) => ({
    ...user,
    operators: (operatorsByOwner.get(user.id) || []).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }));
}

export async function updateUserPassword(userId, password) {
  await ensureStore();
  const normalizedPassword = String(password || "");
  if (normalizedPassword.length < 4) throw new Error("Informe uma senha com pelo menos 4 caracteres.");
  const passwordHash = await bcrypt.hash(normalizedPassword, 10);

  if (hasPostgres()) {
    const result = await query("update users set password_hash = $1 where id = $2 returning id", [passwordHash, userId]);
    if (!result.rows.length) throw notFound("UsuÃ¡rio nÃ£o encontrado.");
    return { ok: true };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("UsuÃ¡rio nÃ£o encontrado.");
  user.passwordHash = passwordHash;
  await writeDb(db);
  return { ok: true };
}

export async function listTriageItems(userId, filters = {}) {
  await ensureStore();
  const lotId = String(filters.lotId || "").trim();
  if (hasPostgres()) {
    const result = await query(
      `
        select
          t.id, t.user_id, t.created_by_user_id, t.operator_user_id, t.code, t.product_code, t.sku, t.ean, t.asin,
          t.codigo_bling2, t.descricao, t.valor_unit, t.preco_custo, t.serial, t.grade_avaliada, t.security_seal_code,
          t.altura_caixa, t.largura_caixa, t.comprimento_caixa, t.peso_caixa, t.status, t.destination,
          t.diagnosis_condition, t.diagnosis, t.created_at, t.updated_at, t.diagnosed_at,
          (t.diagnosis_photo <> '') as has_diagnosis_photo,
          p.lot_id as matched_lot_id,
          l.nome_arquivo as matched_lot_name,
          l.prefixo_sku as matched_lot_sku_prefix
        from triage_items t
        left join lateral (
          select pr.*
          from products pr
          join lots lot on lot.id = pr.lot_id
          where lot.user_id = t.user_id
            and ($2::text = '' or lot.id = $2::text)
            and (
              (t.sku <> '' and upper(trim(pr.sku)) = upper(trim(t.sku)))
              or (t.product_code <> '' and upper(trim(pr.codigo_ml)) = upper(trim(t.product_code)))
              or (t.codigo_bling2 <> '' and upper(trim(pr.codigo_ml)) = upper(trim(t.codigo_bling2)))
              or (t.asin <> '' and upper(trim(pr.codigo_ml)) = upper(trim(t.asin)))
            )
          order by pr.created_at desc
          limit 1
        ) p on true
        left join lots l on l.id = p.lot_id
        where t.user_id = $1
          and ($2::text = '' or p.id is not null)
        order by coalesce(t.diagnosed_at, t.created_at) desc, t.created_at desc
      `,
      [userId, lotId]
    );
    const items = result.rows.map((row) => ({
      ...triageItemFromRow(row),
      hasDiagnosisPhoto: Boolean(row.has_diagnosis_photo),
      lotId: row.matched_lot_id || "",
      lotName: row.matched_lot_name || "",
      lotSkuPrefix: row.matched_lot_sku_prefix || ""
    }));
    const gradeDataFor = await findExpectedGradeDataForItems(userId, items, lotId);
    return items.map((item) => applyTriageGradeComparison(item, gradeDataFor(item)));
  }

  const db = await readDb();
  const userLots = (db.lots || []).filter((lot) => lot.userId === userId);
  const lotIds = new Set(userLots.map((lot) => lot.id));
  const lotsById = new Map(userLots.map((lot) => [lot.id, lot]));
  return (db.triageItems || [])
    .filter((item) => item.userId === userId)
    .map((item) => {
      const product = findTriageStatsProduct(db.products || [], lotId ? new Set([lotId]) : lotIds, item);
      const lot = product?.lotId ? lotsById.get(product.lotId) : null;
      return {
        ...item,
        lotId: product?.lotId || "",
        lotName: lot?.nomeArquivo || "",
        lotSkuPrefix: lot?.prefixoSku || ""
      };
    })
    .filter((item) => !lotId || item.lotId === lotId)
    .sort(compareTriageChronologyDesc)
    .map((item) => enrichTriageGradeComparisonFromDb(db, userId, item, lotId ? new Set([lotId]) : lotIds));
}

function triageChronologyDate(item = {}) {
  return item.diagnosedAt || item.createdAt || "";
}

function compareTriageChronologyDesc(a = {}, b = {}) {
  const byDate = String(triageChronologyDate(b)).localeCompare(String(triageChronologyDate(a)));
  if (byDate) return byDate;
  return String(b.code || "").localeCompare(String(a.code || ""));
}

export async function getTriageStats(userId, period = {}) {
  const rows = await listTriageStatsRows(userId, period);
  const stats = buildTriageStatsFromRows(rows, { range: normalizeOperatorActivityRange(period) });
  // Mesmo numero de dias imediatamente antes, para comparar com o periodo filtrado.
  const previousPeriod = previousTriageStatsPeriod(period);
  if (previousPeriod) {
    const previousRows = await listTriageStatsRows(userId, { ...period, ...previousPeriod });
    stats.previous = { ...previousPeriod, ...triageStatsTotals(previousRows) };
  }
  return stats;
}

// Itens por tras de um card das estatisticas, com o mesmo periodo e lotes do filtro.
export async function listTriageStatsItems(userId, period = {}, filter = {}, limit = 300) {
  const rows = await listTriageStatsRows(userId, { ...period, itemFilter: filter });
  rows.sort((a, b) => String(b.item?.diagnosedAt || b.item?.createdAt || "").localeCompare(String(a.item?.diagnosedAt || a.item?.createdAt || "")));
  return {
    total: rows.length,
    totalValue: roundMoney(rows.reduce((sum, row) => sum + Number(row.salePrice || 0), 0)),
    totalCost: roundMoney(rows.reduce((sum, row) => sum + Number(row.costPrice || 0), 0)),
    items: rows.slice(0, limit).map((row) => ({
      code: row.item?.code || "",
      sku: row.product?.sku || row.item?.sku || "",
      descricao: row.item?.descricao || row.product?.descricao || "",
      lotName: row.lot?.nomeArquivo || "",
      grade: row.item?.gradeAvaliada || "",
      status: isTriageItemCompleted(row.item || {}) ? "diagnosticado" : "aguardando_teste",
      diagnosisCondition: row.item?.diagnosisCondition || "",
      destination: row.item?.destination || "",
      operatorName: row.user?.name || row.user?.email || "",
      salePrice: roundMoney(row.salePrice || 0),
      costPrice: roundMoney(row.costPrice || 0),
      createdAt: row.item?.createdAt || null,
      diagnosedAt: row.item?.diagnosedAt || null
    }))
  };
}

function matchesTriageStatsDrill(row, filter = {}) {
  const item = row.item || {};
  const upper = (value) => String(value || "").trim().toUpperCase();
  if (filter.status === "diagnosticado" && !isTriageItemCompleted(item)) return false;
  if (filter.status === "aguardando_teste" && isTriageItemCompleted(item)) return false;
  if (filter.diagnosisCondition && upper(item.diagnosisCondition) !== upper(filter.diagnosisCondition)) return false;
  if (filter.destination && upper(item.destination) !== upper(filter.destination)) return false;
  const operatorId = row.user?.id || item.operatorUserId || item.createdByUserId || "sem-operador";
  if (filter.operatorId && operatorId !== filter.operatorId) return false;
  if (filter.transferDestination && upper(item.triageTransferDepositDestination) !== upper(filter.transferDestination)) return false;
  // Grade vazia e um valor valido ("Sem grade"), por isso testa se o campo veio.
  if (filter.grade !== undefined && filter.grade !== null && upper(item.gradeAvaliada) !== upper(filter.grade)) return false;
  return true;
}

export async function listTriageStatsRows(userId, period = {}) {
  await ensureStore();
  const range = normalizeOperatorActivityRange(period);
  const lotIds = normalizeTriageStatsLotIds(period);
  if (hasPostgres()) {
    await ensureUserStockTransferAcceptanceColumnPg();
    const result = await query(
      buildTriageStatsRowsSql(period),
      [userId, range.startAt, range.endAt, lotIds, ...(period.itemFilter ? [
        period.itemFilter.status === "diagnosticado" ? true : period.itemFilter.status === "aguardando_teste" ? false : null,
        period.itemFilter.diagnosisCondition ? String(period.itemFilter.diagnosisCondition).trim().toUpperCase() : null,
        period.itemFilter.destination ? String(period.itemFilter.destination).trim().toUpperCase() : null,
        period.itemFilter.grade == null ? null : String(period.itemFilter.grade).trim().toUpperCase(),
        period.itemFilter.operatorId || null,
        period.itemFilter.transferDestination ? String(period.itemFilter.transferDestination).trim().toUpperCase() : null
      ] : [])]
    );
    return result.rows.map((row) => ({
      item: {
        id: row.id,
        code: row.code || "",
        createdByUserId: row.created_by_user_id || userId,
        operatorUserId: row.operator_user_id || null,
        sku: row.sku || "",
        ean: row.ean || "",
        serial: row.serial || "",
        gradeAvaliada: row.grade_avaliada || "",
        descricao: row.descricao || "",
        status: row.status || "aguardando_teste",
        destination: row.destination || "",
        diagnosisCondition: row.diagnosis_condition || "",
        diagnosis: row.diagnosis || "",
        diagnosisPhoto: row.diagnosis_photo || "",
        triageTransferred: Boolean(row.triage_transferred),
        triageTransferDepositDestination: row.triage_transfer_deposito_destino || "",
        triageTransferStatus: row.triage_transfer_status || "",
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at || row.created_at),
        diagnosedAt: row.diagnosed_at ? iso(row.diagnosed_at) : null
      },
      salePrice: num(row.valor_unit),
      costPrice: num(row.preco_custo),
      product: row.product__id ? productFromPrefixedStatsRow(row, "product__") : null,
      lot: row.lot__id ? lotFromPrefixedRow(row, "lot__") : null,
      user: row.user__id ? sanitizeUser(userFromPrefixedRow(row, "user__")) : null
    }));
  }

  const db = await readDb();
  const userLots = (db.lots || []).filter((lot) => lot.userId === userId);
  const scopedLotIds = new Set(userLots.map((lot) => lot.id).filter((id) => !lotIds.length || lotIds.includes(id)));
  const lotsById = new Map(userLots.map((lot) => [lot.id, lot]));
  const userMap = new Map((db.users || []).map((user) => [user.id, sanitizeUser(user)]));
  const userTransferLots = (db.transferLots || []).filter((lot) => lot.userId === userId);
  const transferredTriageItemIds = transferredTriageIdsFromLots(userTransferLots);
  const triageTransferByItemId = latestTriageTransferByItemId(userTransferLots);
  const rows = (db.triageItems || [])
    .filter((item) => item.userId === userId)
    .filter((item) => isWithinDateRange(item.createdAt, range))
    .map((item) => {
      const product = findTriageStatsProduct(db.products || [], scopedLotIds, item);
      const responsibleUserId = item.operatorUserId || item.createdByUserId || item.userId;
      return {
        item: {
          ...item,
          triageTransferred: transferredTriageItemIds.has(item.id),
          triageTransferDepositDestination: triageTransferByItemId.get(item.id)?.depositoDestino || "",
          triageTransferStatus: triageTransferByItemId.get(item.id)?.status || ""
        },
        salePrice: triageStatMoney(product?.valorUnit, item.valorUnit, findPreviousTriageItemPrice(db.triageItems || [], item)),
        costPrice: triageStatMoney(product?.precoCusto, item.precoCusto),
        product,
        lot: product?.lotId ? lotsById.get(product.lotId) || null : null,
        user: userMap.get(responsibleUserId) || null
      };
    })
    .filter((row) => !lotIds.length || scopedLotIds.has(row.product?.lotId));
  if (!lotIds.length) return rows.filter((row) => matchesTriageStatsDrill(row, period.itemFilter));
  const checkedByProduct = new Map();
  for (const item of db.rzItems || []) {
    if (!scopedLotIds.has(item.lotId) || !item.productId) continue;
    checkedByProduct.set(item.productId, Number(checkedByProduct.get(item.productId) || 0) + Number(item.qtdConferida || 0));
  }
  const usedByProduct = new Map();
  return rows
    .sort((a, b) => String(a.item?.createdAt || "").localeCompare(String(b.item?.createdAt || "")) || String(a.item?.id || "").localeCompare(String(b.item?.id || "")))
    .filter((row) => {
      const productId = row.product?.id;
      if (!productId) return false;
      const used = Number(usedByProduct.get(productId) || 0);
      const checked = Number(checkedByProduct.get(productId) || 0);
      if (used >= checked) return false;
      usedByProduct.set(productId, used + 1);
      return true;
    })
    .filter((row) => matchesTriageStatsDrill(row, period.itemFilter))
    .sort((a, b) => String(b.item?.updatedAt || b.item?.createdAt || "").localeCompare(String(a.item?.updatedAt || a.item?.createdAt || "")));
}

export async function getOperationalDashboardStats(userId, period = {}) {
  await ensureStore();
  if (hasPostgres()) {
    const lotsDb = await readPgUserLotsDb(userId);
    const [transferLotsResult, usersResult] = await Promise.all([
      query("select * from transfer_lots where user_id = $1 order by created_at desc", [userId]),
      query(
        "select id, name, email, tenant_name, parent_user_id, role, operator_code, created_at from users where id = $1 or parent_user_id = $1",
        [userId]
      )
    ]);
    const transferLotIds = transferLotsResult.rows.map((row) => row.id);
    const [transferItemsResult, reportsResult] = transferLotIds.length
      ? await Promise.all([
        query("select * from transfer_items where transfer_lot_id = any($1::text[]) order by created_at asc", [transferLotIds]),
        query("select * from transfer_divergence_reports where transfer_lot_id = any($1::text[]) order by created_at desc", [transferLotIds])
      ])
      : [{ rows: [] }, { rows: [] }];
    const triageResult = await query("select * from triage_items where user_id = $1 order by created_at asc", [userId]);
    const activityRange = normalizeOperatorActivityRange(period);
    const activityResult = await query(
      `select operator_user_id, action,
              to_char(created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as day,
              count(*)::int as total
         from operator_activities
        where owner_user_id = $1
          and action = any($2::text[])
          and ($3::timestamptz is null or created_at >= $3::timestamptz)
          and ($4::timestamptz is null or created_at <= $4::timestamptz)
          ${DASHBOARD_TEAM_ACTIVITY_SQL}
        group by 1, 2, 3`,
      [userId, DASHBOARD_TEAM_ACTIONS, activityRange.startAt, activityRange.endAt]
    );
    // Quem bipou cada produto (para creditar o bipado de produto sem operador a quem bipou).
    const scanCountsResult = await query(
      `select operator_user_id,
              coalesce(metadata->>'lotId', '') as lot_id,
              coalesce(metadata->>'productId', '') as product_id,
              coalesce(metadata->>'codigoMl', '') as codigo,
              count(*)::int as total
         from operator_activities
        where owner_user_id = $1
          and action = 'scan_ml'
          and coalesce(metadata->>'status', '') not in ('desconhecido', 'historico', 'outro_rz')
          and ($2::timestamptz is null or created_at >= $2::timestamptz)
          and ($3::timestamptz is null or created_at <= $3::timestamptz)
        group by 1, 2, 3, 4`,
      [userId, activityRange.startAt, activityRange.endAt]
    );
    const db = {
      operatorScanCounts: scanCountsResult.rows.map((row) => ({
        operatorUserId: row.operator_user_id,
        lotId: row.lot_id,
        productId: row.product_id,
        codigo: row.codigo,
        total: Number(row.total || 0)
      })),
      ...lotsDb,
      users: usersResult.rows.map(userFromRow),
      transferLots: transferLotsResult.rows.map(transferLotFromRow),
      transferItems: transferItemsResult.rows.map(transferItemFromRow),
      transferDivergenceReports: reportsResult.rows.map(transferDivergenceReportFromRow),
      triageItems: triageResult.rows.map(triageItemFromRow),
      operatorActivityDaily: activityResult.rows.map((row) => ({
        operatorUserId: row.operator_user_id,
        action: row.action,
        day: row.day,
        total: Number(row.total || 0)
      }))
    };
    return buildOperationalDashboardStats(db, userId, period);
  }

  const db = await readDb();
  return buildOperationalDashboardStats(db, userId, period);
}

// Depositos antigos que os relatorios mostram com outro nome, por conta.
// Solano Black Games: as transferencias para Panobianco Ibiti contam como SOLDIM MATRIZ.
const REPORT_DEPOSIT_ALIASES_BY_OWNER_EMAIL = {
  "solanoblackgames@gmail.com": { "panobianco ibiti": "SOLDIM MATRIZ" }
};

function reportDepositAliases(ownerEmail) {
  return REPORT_DEPOSIT_ALIASES_BY_OWNER_EMAIL[String(ownerEmail || "").trim().toLowerCase()] || null;
}

function reportDepositName(aliases, name) {
  return (aliases && aliases[normalizeText(name)]) || name;
}

function applyReportDepositAliases(db, ownerEmail) {
  const aliases = reportDepositAliases(ownerEmail);
  if (!aliases) return db;
  return {
    ...db,
    transferLots: (db.transferLots || []).map((lot) => ({
      ...lot,
      depositoOrigem: reportDepositName(aliases, lot.depositoOrigem),
      depositoDestino: reportDepositName(aliases, lot.depositoDestino)
    }))
  };
}

// Painel de TV: bipados, cadastrados, triados e transferidos (hoje, mes, ano) + destinos do ano.
const TV_DASHBOARD_SETTINGS_KEY = "tv_dashboard";
const LOT_KEY_SETTINGS_KEY = "lot_launch_key";
const LOT_KEY_USE_SETTINGS_KEY = "lot_launch_key_use";
const TV_DASHBOARD_METRICS = ["scanned", "created", "triaged", "transferred"];

export async function getTvDashboardStats(userId, now = new Date()) {
  await ensureStore();
  const today = dashboardLocalDay(now);
  const year = today.slice(0, 4);
  // America/Sao_Paulo esta fixo em UTC-3 (sem horario de verao desde 2019).
  const yearStart = `${year}-01-01T00:00:00-03:00`;
  const rows = [];

  if (hasPostgres()) {
    const ownerResult = await query("select email from users where id = $1", [userId]);
    const aliases = reportDepositAliases(ownerResult.rows[0]?.email);
    const dayExpr = (column) => `to_char(${column} at time zone '${DASHBOARD_TIME_ZONE}', 'YYYY-MM-DD')`;
    const [scanned, created, triaged, transferred] = await Promise.all([
      query(
        `select ${dayExpr("s.created_at")} as day, count(*)::int as total
           from scans s join lots l on l.id = s.lot_id
          where l.user_id = $1 and s.created_at >= $2::timestamptz
          group by 1`,
        [userId, yearStart]
      ),
      query(
        `select ${dayExpr("p.created_at")} as day, count(*)::int as total
           from products p join lots l on l.id = p.lot_id
          where l.user_id = $1 and p.created_at >= $2::timestamptz and p.origem <> 'planilha'
          group by 1`,
        [userId, yearStart]
      ),
      query(
        `select ${dayExpr("diagnosed_at")} as day, count(*)::int as total
           from triage_items
          where user_id = $1 and diagnosed_at >= $2::timestamptz
          group by 1`,
        [userId, yearStart]
      ),
      query(
        `select ${dayExpr("i.created_at")} as day, t.deposito_destino as destination,
                coalesce(sum(i.quantidade), 0)::int as total, count(distinct t.id)::int as lots
           from transfer_items i join transfer_lots t on t.id = i.transfer_lot_id
          where t.user_id = $1 and i.created_at >= $2::timestamptz
          group by 1, 2`,
        [userId, yearStart]
      )
    ]);
    for (const row of scanned.rows) rows.push({ metric: "scanned", day: row.day, total: Number(row.total || 0) });
    for (const row of created.rows) rows.push({ metric: "created", day: row.day, total: Number(row.total || 0) });
    for (const row of triaged.rows) rows.push({ metric: "triaged", day: row.day, total: Number(row.total || 0) });
    for (const row of transferred.rows) {
      rows.push({ metric: "transferred", day: row.day, total: Number(row.total || 0), destination: reportDepositName(aliases, row.destination), lots: Number(row.lots || 0) });
    }
    return buildTvDashboardStats(rows, { now, today, year });
  }

  const db = await readDb();
  const aliases = reportDepositAliases((db.users || []).find((user) => user.id === userId)?.email);
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  const inYear = (value) => dashboardLocalDay(value).startsWith(year);
  for (const scan of db.scans || []) {
    if (lotIds.has(scan.lotId) && inYear(scan.createdAt)) rows.push({ metric: "scanned", day: dashboardLocalDay(scan.createdAt), total: 1 });
  }
  for (const product of db.products || []) {
    if (lotIds.has(product.lotId) && product.origem !== "planilha" && inYear(product.createdAt)) {
      rows.push({ metric: "created", day: dashboardLocalDay(product.createdAt), total: 1 });
    }
  }
  for (const item of db.triageItems || []) {
    if (item.userId === userId && item.diagnosedAt && inYear(item.diagnosedAt)) rows.push({ metric: "triaged", day: dashboardLocalDay(item.diagnosedAt), total: 1 });
  }
  const transferLots = new Map((db.transferLots || []).filter((lot) => lot.userId === userId).map((lot) => [lot.id, lot]));
  const transferLotDays = new Set();
  for (const item of db.transferItems || []) {
    const lot = transferLots.get(item.transferLotId);
    if (!lot || !inYear(item.createdAt)) continue;
    const day = dashboardLocalDay(item.createdAt);
    const lotKey = `${day}\u0000${lot.id}`;
    rows.push({ metric: "transferred", day, total: Number(item.quantidade || 0), destination: reportDepositName(aliases, lot.depositoDestino), lots: transferLotDays.has(lotKey) ? 0 : 1 });
    transferLotDays.add(lotKey);
  }
  return buildTvDashboardStats(rows, { now, today, year });
}

function buildTvDashboardStats(rows, { now, today, year }) {
  const month = today.slice(0, 7);
  const metrics = Object.fromEntries(TV_DASHBOARD_METRICS.map((key) => [key, { today: 0, month: 0, year: 0 }]));
  metrics.transferred.lotsToday = 0;
  const months = Array.from({ length: Number(month.slice(5, 7)) }, (_, index) => {
    const key = `${year}-${String(index + 1).padStart(2, "0")}`;
    return { month: key, ...Object.fromEntries(TV_DASHBOARD_METRICS.map((metric) => [metric, 0])) };
  });
  const destinations = new Map();

  for (const row of rows) {
    if (!row.day?.startsWith(year) || row.day > today) continue;
    const target = metrics[row.metric];
    if (!target) continue;
    const total = Number(row.total || 0);
    target.year += total;
    if (row.day.startsWith(month)) target.month += total;
    if (row.day === today) {
      target.today += total;
      if (row.metric === "transferred") metrics.transferred.lotsToday += Number(row.lots || 0);
    }
    const monthRow = months[Number(row.day.slice(5, 7)) - 1];
    if (monthRow) monthRow[row.metric] += total;

    if (row.metric === "transferred") {
      const label = String(row.destination || "").trim() || "Sem destino";
      const key = normalizeText(label);
      const current = destinations.get(key) || { destination: label, year: 0, today: 0 };
      current.year += total;
      if (row.day === today) current.today += total;
      destinations.set(key, current);
    }
  }

  return {
    generatedAt: now.toISOString(),
    today,
    year: Number(year),
    metrics,
    months,
    destinations: [...destinations.values()].sort((a, b) => b.year - a.year || a.destination.localeCompare(b.destination))
  };
}

function createTvDashboardToken() {
  return randomUUID().replace(/-/g, "");
}

export async function getTvDashboardToken(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("select value from user_settings where user_id = $1 and key = $2 limit 1", [userId, TV_DASHBOARD_SETTINGS_KEY]);
    return String(result.rows[0]?.value?.token || "") || null;
  }
  const db = await readDb();
  const setting = (db.userSettings || []).find((item) => item.userId === userId && item.key === TV_DASHBOARD_SETTINGS_KEY);
  return String(setting?.value?.token || "") || null;
}

export async function rotateTvDashboardToken(userId) {
  await ensureStore();
  const value = { token: createTvDashboardToken() };
  const now = new Date().toISOString();
  if (hasPostgres()) {
    await query(
      `insert into user_settings (user_id, key, value, updated_at)
       values ($1, $2, $3, $4)
       on conflict (user_id, key)
       do update set value = excluded.value, updated_at = excluded.updated_at`,
      [userId, TV_DASHBOARD_SETTINGS_KEY, value, now]
    );
    return value.token;
  }
  const db = await readDb();
  db.userSettings = db.userSettings || [];
  const existing = db.userSettings.find((item) => item.userId === userId && item.key === TV_DASHBOARD_SETTINGS_KEY);
  if (existing) {
    existing.value = value;
    existing.updatedAt = now;
  } else {
    db.userSettings.push({ userId, key: TV_DASHBOARD_SETTINGS_KEY, value, createdAt: now, updatedAt: now });
  }
  await writeDb(db);
  return value.token;
}

// Cache das vendas do Bling usado pelo painel (pedidos do mes atual e anterior, por conta).
function tvSalesCacheKey(account) {
  return `tv_sales_cache_${String(account || "principal").replace(/[^a-z0-9_-]/gi, "")}`;
}

export async function getTvSalesCache(userId, account) {
  return getUserSettingValue(userId, tvSalesCacheKey(account));
}

async function getUserSettingValue(userId, key) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("select value from user_settings where user_id = $1 and key = $2 limit 1", [userId, key]);
    return result.rows[0]?.value || null;
  }
  const db = await readDb();
  return (db.userSettings || []).find((item) => item.userId === userId && item.key === key)?.value || null;
}

export async function saveTvSalesCache(userId, account, value) {
  return saveUserSettingValue(userId, tvSalesCacheKey(account), value);
}

async function saveUserSettingValue(userId, key, value) {
  await ensureStore();
  const now = new Date().toISOString();
  if (hasPostgres()) {
    await query(
      `insert into user_settings (user_id, key, value, updated_at)
       values ($1, $2, $3, $4)
       on conflict (user_id, key)
       do update set value = excluded.value, updated_at = excluded.updated_at`,
      [userId, key, JSON.stringify(value), now]
    );
    return;
  }
  const db = await readDb();
  db.userSettings = db.userSettings || [];
  const existing = db.userSettings.find((item) => item.userId === userId && item.key === key);
  if (existing) {
    existing.value = value;
    existing.updatedAt = now;
  } else {
    db.userSettings.push({ userId, key, value, createdAt: now, updatedAt: now });
  }
  await writeDb(db);
}

// Chave de lancamento de lote (src/chave-lote.js): o banco guarda so o hash.
// O ultimo uso fica em outra linha, para nunca regravar uma chave que acabou de ser trocada ou revogada.
export async function getLotKeyStatus(userId) {
  const value = await getUserSettingValue(userId, LOT_KEY_SETTINGS_KEY);
  if (!value?.hash) return null;
  const use = await getUserSettingValue(userId, LOT_KEY_USE_SETTINGS_KEY);
  return {
    final: value.final || "",
    criadaEm: value.criadaEm || null,
    ultimoUso: use?.em && use.em >= value.criadaEm ? { em: use.em, lote: use.lote || "" } : null
  };
}

export async function saveLotKey(userId, { hash, final }) {
  await saveUserSettingValue(userId, LOT_KEY_SETTINGS_KEY, { hash, final, criadaEm: new Date().toISOString() });
  return getLotKeyStatus(userId);
}

export async function revokeLotKey(userId) {
  await saveUserSettingValue(userId, LOT_KEY_SETTINGS_KEY, {});
}

export async function recordLotKeyUse(userId, lote) {
  await saveUserSettingValue(userId, LOT_KEY_USE_SETTINGS_KEY, { em: new Date().toISOString(), lote });
}

// So vale enquanto a conta for de dono: excluida ou rebaixada a operador, a chave para de funcionar.
export async function findOwnerIdByLotKeyHash(hash) {
  if (!/^[a-f0-9]{64}$/.test(String(hash || ""))) return null;
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      `select s.user_id
         from user_settings s
         join users u on u.id = s.user_id
        where s.key = $1 and s.value->>'hash' = $2 and u.parent_user_id is null
        limit 1`,
      [LOT_KEY_SETTINGS_KEY, hash]
    );
    return result.rows[0]?.user_id || null;
  }
  const db = await readDb();
  const userId = (db.userSettings || []).find((item) => item.key === LOT_KEY_SETTINGS_KEY && item.value?.hash === hash)?.userId;
  return (db.users || []).some((user) => user.id === userId && !user.parentUserId) ? userId : null;
}

// Vendas lancadas a mao no painel (copiadas do Bling); null desliga e volta para a leitura automatica.
export async function getTvSalesManual(userId) {
  return getTvSalesCache(userId, "manual");
}

export async function saveTvSalesManual(userId, value) {
  return saveTvSalesCache(userId, "manual", value || null);
}

// Ranking de operadores do painel: mesmas etapas da equipe no dashboard, hoje e no mes.
const TV_OPERATOR_RANKING_LIMIT = 8;

export async function getTvOperatorRanking(userId, now = new Date()) {
  await ensureStore();
  const today = dashboardLocalDay(now);
  const month = today.slice(0, 7);
  const monthStart = `${month}-01T00:00:00-03:00`;
  let rows;
  let users;
  if (hasPostgres()) {
    const [activityResult, usersResult] = await Promise.all([
      query(
        `select operator_user_id, action,
                to_char(created_at at time zone '${DASHBOARD_TIME_ZONE}', 'YYYY-MM-DD') as day,
                count(*)::int as total
           from operator_activities
          where owner_user_id = $1 and action = any($2::text[]) and created_at >= $3::timestamptz
          ${DASHBOARD_TEAM_ACTIVITY_SQL}
          group by 1, 2, 3`,
        [userId, DASHBOARD_TEAM_ACTIONS, monthStart]
      ),
      query("select id, name from users where parent_user_id = $1", [userId])
    ]);
    rows = activityResult.rows.map((row) => ({ operatorUserId: row.operator_user_id, action: row.action, day: row.day, total: Number(row.total || 0) }));
    users = usersResult.rows;
  } else {
    const db = await readDb();
    rows = (db.operatorActivities || [])
      .filter((activity) => activity.ownerUserId === userId && DASHBOARD_TEAM_ACTIONS.includes(activity.action) && isCountedTeamActivity(activity))
      .map((activity) => ({ operatorUserId: activity.operatorUserId, action: activity.action, day: dashboardLocalDay(activity.createdAt), total: 1 }));
    users = (db.users || []).filter((user) => user.parentUserId === userId);
  }
  return buildTvOperatorRanking(rows, users, { today, month });
}

function buildTvOperatorRanking(rows, users, { today, month }) {
  const names = new Map(users.map((user) => [user.id, String(user.name || "").trim() || "Operador"]));
  const stages = DASHBOARD_TEAM_STAGES.map((stage) => ({ key: stage.key, label: stage.label, totals: new Map() }));
  for (const row of rows) {
    if (!row.day?.startsWith(month) || row.day > today) continue;
    const stage = stages.find((item) => DASHBOARD_TEAM_STAGES.find((candidate) => candidate.key === item.key).actions.includes(row.action));
    if (!stage || !names.has(row.operatorUserId)) continue;
    const current = stage.totals.get(row.operatorUserId) || { name: names.get(row.operatorUserId), today: 0, month: 0 };
    current.month += row.total;
    if (row.day === today) current.today += row.total;
    stage.totals.set(row.operatorUserId, current);
  }
  return {
    today,
    month,
    stages: stages.map(({ key, label, totals }) => {
      const list = [...totals.values()];
      return {
        key,
        label,
        today: list.filter((row) => row.today > 0).sort((a, b) => b.today - a.today).slice(0, TV_OPERATOR_RANKING_LIMIT).map(({ name, today: items }) => ({ name, items })),
        month: list.filter((row) => row.month > 0).sort((a, b) => b.month - a.month).slice(0, TV_OPERATOR_RANKING_LIMIT).map(({ name, month: items }) => ({ name, items }))
      };
    })
  };
}

export async function findUserIdByTvDashboardToken(token) {
  const normalized = String(token || "").trim();
  if (!/^[a-f0-9]{32}$/.test(normalized)) return null;
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("select user_id from user_settings where key = $1 and value->>'token' = $2 limit 1", [TV_DASHBOARD_SETTINGS_KEY, normalized]);
    return result.rows[0]?.user_id || null;
  }
  const db = await readDb();
  return (db.userSettings || []).find((item) => item.key === TV_DASHBOARD_SETTINGS_KEY && item.value?.token === normalized)?.userId || null;
}

export async function getTriageItem(userId, code) {
  await ensureStore();
  const normalized = normalizeCode(code);
  if (hasPostgres()) {
    const result = await query("select * from triage_items where user_id = $1 and upper(code) = upper($2) limit 1", [userId, normalized]);
    if (!result.rows.length) throw notFound("Item de triagem nao encontrado.");
    return enrichTriageGradeComparison(userId, triageItemFromRow(result.rows[0]));
  }

  const db = await readDb();
  const item = (db.triageItems || []).find((candidate) => candidate.userId === userId && normalizeCode(candidate.code) === normalized);
  if (!item) throw notFound("Item de triagem nao encontrado.");
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  return enrichTriageGradeComparisonFromDb(db, userId, item, lotIds);
}

// ---- Videos do laudo (uso interno, 60 dias) ----
// Postgres: bytes em triage_videos.data (bytea). JSON (dev/teste): metadados em db.triageVideos e bytes em data/triage-videos.
const VIDEOS_DIR = path.join(DATA_DIR, "triage-videos");
const videoPath = (video) => path.join(VIDEOS_DIR, `${video.id}.${extensaoVideo(video.mime)}`);

function videoMeta(video) {
  return { id: video.id, triageCode: video.triageCode, mime: video.mime, size: video.size, createdAt: new Date(video.createdAt).toISOString() };
}

async function removerArquivosVideo(videos) {
  for (const video of videos) {
    try {
      await fs.unlink(videoPath(video));
    } catch (error) {
      if (error.code !== "ENOENT") console.error("Falha ao apagar arquivo de video:", error.message);
    }
  }
}

// id: o celular manda o seu (reenvio nao duplica). substituirId: regravar troca aquele video do mesmo laudo
// (nao conta no limite e so e apagado depois que o novo foi gravado).
export async function addTriageVideo(workspaceUserId, { triageCode, mime, buffer, createdBy = null, id: idEnviado = "", substituirId = "" } = {}) {
  await ensureStore();
  const code = normalizeCode(triageCode);
  const id = String(idEnviado || "") || randomUUID();
  const substituir = String(substituirId || "");
  const size = buffer.length;
  if (hasPostgres()) {
    const found = await query("select id, code from triage_items where user_id = $1 and upper(code) = upper($2) limit 1", [workspaceUserId, code]);
    if (!found.rows.length) throw laudoNaoEncontrado(code);
    const inserted = await query(
      `insert into triage_videos (id, user_id, triage_item_id, triage_code, mime, size, data, created_by)
       select $1::text, $2::text, $3::text, $4::text, $5::text, $6::int, $7::bytea, $8::text
       where (select count(*) from triage_videos where user_id = $2::text and triage_item_id = $3::text and id <> $10::text) < $9::int
       returning id, triage_code, mime, size, created_at`,
      [id, workspaceUserId, found.rows[0].id, found.rows[0].code, mime, size, buffer, createdBy, MAX_VIDEOS_POR_LAUDO, substituir]
    );
    if (!inserted.rows.length) throw limiteVideos();
    if (substituir) await query("delete from triage_videos where user_id = $1 and triage_item_id = $2 and id = $3", [workspaceUserId, found.rows[0].id, substituir]);
    const row = inserted.rows[0];
    return videoMeta({ id: row.id, triageCode: row.triage_code, mime: row.mime, size: row.size, createdAt: row.created_at });
  }

  const db = await readDb();
  const item = (db.triageItems || []).find((candidate) => candidate.userId === workspaceUserId && normalizeCode(candidate.code) === code);
  if (!item) throw laudoNaoEncontrado(code);
  db.triageVideos = db.triageVideos || [];
  if (db.triageVideos.filter((video) => video.userId === workspaceUserId && video.triageItemId === item.id && video.id !== substituir).length >= MAX_VIDEOS_POR_LAUDO) throw limiteVideos();
  const video = { id, userId: workspaceUserId, triageItemId: item.id, triageCode: item.code, mime, size, createdBy, createdAt: new Date().toISOString() };
  await fs.mkdir(VIDEOS_DIR, { recursive: true });
  await fs.writeFile(videoPath(video), buffer);
  db.triageVideos.push(video);
  const substituidos = substituir ? db.triageVideos.filter((candidate) => candidate.id === substituir && candidate.userId === workspaceUserId && candidate.triageItemId === item.id) : [];
  db.triageVideos = db.triageVideos.filter((candidate) => !substituidos.includes(candidate));
  await writeDb(db);
  await removerArquivosVideo(substituidos);
  return videoMeta(video);
}

// So metadados: nunca os bytes.
export async function listTriageVideos(workspaceUserId, triageCode) {
  await ensureStore();
  const code = normalizeCode(triageCode);
  if (hasPostgres()) {
    // Pelo id do laudo (o codigo do laudo pode ser renomeado): devolve o codigo atual.
    const result = await query(
      `select v.id, t.code as triage_code, v.mime, v.size, v.created_at
       from triage_videos v join triage_items t on t.id = v.triage_item_id
       where v.user_id = $1 and t.user_id = $1 and upper(t.code) = upper($2)
       order by v.created_at asc`,
      [workspaceUserId, code]
    );
    return result.rows.map((row) => videoMeta({ id: row.id, triageCode: row.triage_code, mime: row.mime, size: row.size, createdAt: row.created_at }));
  }
  const db = await readDb();
  const item = (db.triageItems || []).find((candidate) => candidate.userId === workspaceUserId && normalizeCode(candidate.code) === code);
  if (!item) return [];
  return (db.triageVideos || [])
    .filter((video) => video.userId === workspaceUserId && video.triageItemId === item.id)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .map((video) => videoMeta({ ...video, triageCode: item.code }));
}

export async function getTriageVideo(workspaceUserId, id) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("select id, triage_code, mime, size, created_at, data from triage_videos where user_id = $1 and id = $2 limit 1", [workspaceUserId, String(id || "")]);
    if (!result.rows.length) throw notFound("Video nao encontrado.");
    const row = result.rows[0];
    return { ...videoMeta({ id: row.id, triageCode: row.triage_code, mime: row.mime, size: row.size, createdAt: row.created_at }), buffer: row.data };
  }
  const db = await readDb();
  const video = (db.triageVideos || []).find((candidate) => candidate.userId === workspaceUserId && candidate.id === String(id || ""));
  if (!video) throw notFound("Video nao encontrado.");
  let buffer;
  try {
    buffer = await fs.readFile(videoPath(video));
  } catch {
    throw notFound("Video nao encontrado.");
  }
  return { ...videoMeta(video), buffer };
}

export async function deleteTriageVideo(workspaceUserId, id) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("delete from triage_videos where user_id = $1 and id = $2 returning id", [workspaceUserId, String(id || "")]);
    if (!result.rows.length) throw notFound("Video nao encontrado.");
    return { id: String(id) };
  }
  const db = await readDb();
  const video = (db.triageVideos || []).find((candidate) => candidate.userId === workspaceUserId && candidate.id === String(id || ""));
  if (!video) throw notFound("Video nao encontrado.");
  db.triageVideos = db.triageVideos.filter((candidate) => candidate !== video);
  await writeDb(db);
  await removerArquivosVideo([video]);
  return { id: video.id };
}

// Apaga videos com mais de N dias (padrao 60). now existe para teste. Devolve quantos apagou.
export async function purgeOldTriageVideos({ days = DIAS_RETENCAO_VIDEO, now = Date.now() } = {}) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(TRIAGE_VIDEOS_PURGE_SQL, [days]);
    return result.rowCount || 0;
  }
  const db = await readDb();
  const limite = now - days * 86_400_000;
  const velhos = (db.triageVideos || []).filter((video) => new Date(video.createdAt).getTime() < limite);
  if (!velhos.length) return 0;
  db.triageVideos = db.triageVideos.filter((video) => !velhos.includes(video));
  await writeDb(db);
  await removerArquivosVideo(velhos);
  return velhos.length;
}

export async function lookupTriageItemByScan(userId, value) {
  await ensureStore();
  const scanToken = publicTokenFromScan(value);
  if (scanToken) {
    if (hasPostgres()) {
      const result = await query("select * from triage_items where user_id = $1 and public_token = $2 limit 1", [userId, scanToken]);
      return result.rows[0] ? triageItemFromRow(result.rows[0]) : null;
    }
    const tokenDb = await readDb();
    return (tokenDb.triageItems || []).find((item) => item.userId === userId && item.publicToken && item.publicToken === scanToken) || null;
  }
  const candidates = triageCodeCandidates(value);
  if (!candidates.length) return null;

  if (hasPostgres()) {
    const result = await query(
      `select *
       from triage_items
       where user_id = $1
         and (
           upper(code) = any($2::text[])
           or upper(security_seal_code) = any($2::text[])
         )
       order by updated_at desc
       limit 1`,
      [userId, candidates]
    );
    return result.rows[0] ? triageItemFromRow(result.rows[0]) : null;
  }

  const db = await readDb();
  return (db.triageItems || [])
    .filter((item) => item.userId === userId && (candidates.includes(normalizeCode(item.code)) || candidates.includes(normalizeCode(item.securitySealCode))))
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))[0] || null;
}

export async function createTriageItem({ userId, createdByUserId, operatorUserId = null, payload = {} }) {
  await ensureStore();
  const scanned = await findTriageItemScannedAsSku(userId, payload.sku);
  if (scanned) return { ...scanned, scanned: true };
  const now = new Date().toISOString();
  const input = await hydrateTriageInputProduct(userId, normalizeTriageInput({
    ...payload,
    id: randomUUID(),
    userId,
    createdByUserId: createdByUserId || userId,
    operatorUserId,
    code: await nextTriageCode(userId),
    status: "aguardando_teste",
    destination: "",
    diagnosisCondition: "",
    diagnosis: "",
    leilao: false,
    publicToken: "",
    createdAt: now,
    updatedAt: now,
    diagnosedAt: null
  }));
  const item = await hydrateTriageInputPrice(userId, input);
  // So o SKU decide se e leilao (nunca EAN nem codigo ML); o cliente nao define leilao nem token.
  if (await isAuctionSku(userId, item.sku)) {
    item.leilao = true;
    item.publicToken = newTriagePublicToken();
  }

  await ensureTriageSecuritySealAvailable({ userId, securitySealCode: item.securitySealCode });
  await ensureTriageSerialAvailable({ userId, serial: item.serial });

  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      // Serializa criacoes do mesmo operador para que bipagens simultaneas nao gerem duas etiquetas.
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [`triage-create:${userId}:${item.createdByUserId}`]);
      const open = await client.query(
        `select * from triage_items
         where user_id = $1
           and created_by_user_id = $2
           and status = 'aguardando_teste'
           and created_at >= $3
         order by created_at
         limit 1`,
        [userId, item.createdByUserId, TRIAGE_OPEN_LABEL_RULE_SINCE]
      );
      if (open.rows.length) {
        await client.query("commit");
        return { ...(await enrichTriageGradeComparison(userId, triageItemFromRow(open.rows[0]))), openPending: true };
      }
      await insertTriageItemRows(client, [item]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return enrichTriageGradeComparison(userId, item);
  }

  const db = await readDb();
  db.triageItems = db.triageItems || [];
  const open = findOpenTriageLabel(db.triageItems, item);
  if (open) {
    const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
    return { ...enrichTriageGradeComparisonFromDb(db, userId, open, lotIds), openPending: true };
  }
  db.triageItems.push(item);
  await writeDb(db);
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  return enrichTriageGradeComparisonFromDb(db, userId, item, lotIds);
}

const TRIAGE_PUBLIC_TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

function newTriagePublicToken() {
  return randomBytes(16).toString("base64url");
}

function auctionSkuVerdict(flags, sku) {
  if (!flags.length) return false;
  const allAuction = flags.every(Boolean);
  if (!allAuction && flags.some(Boolean)) console.warn(`SKU ${sku} esta em lote de leilao e em lote comum; item nao marcado como leilao.`);
  return allAuction;
}

// SKU exato (sem caixa e sem espacos). Vale leilao so se todos os produtos com esse SKU estao em lote de leilao.
export async function isAuctionSku(userId, sku) {
  const normalized = String(sku || "").trim().toUpperCase();
  if (!normalized) return false;
  await ensureStore();
  if (hasPostgres()) {
    let result;
    try {
      result = await query(
        `select l.leilao
         from products p
         join lots l on l.id = p.lot_id
         where l.user_id = $1 and upper(trim(p.sku)) = $2`,
        [userId, normalized]
      );
    } catch (error) {
      // Banco sem a coluna lots.leilao: nada e leilao, a triagem de TV segue normal.
      if (error.code === "42703") return false;
      throw error;
    }
    return auctionSkuVerdict(result.rows.map((row) => Boolean(row.leilao)), normalized);
  }
  const db = await readDb();
  const lotsById = new Map((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => [lot.id, lot]));
  const flags = (db.products || [])
    .filter((product) => lotsById.has(product.lotId) && String(product.sku || "").trim().toUpperCase() === normalized)
    .map((product) => Boolean(lotsById.get(product.lotId).leilao));
  return auctionSkuVerdict(flags, normalized);
}

// Promove item antigo quando o lote foi marcado depois. Nunca troca um token existente.
export async function ensureTriageItemAuction(userId, code) {
  await ensureStore();
  const normalized = normalizeCode(code);
  const current = await getTriageItem(userId, normalized);
  if (current.leilao && current.publicToken) return current;
  if (!(await isAuctionSku(userId, current.sku))) return current;
  const token = newTriagePublicToken();
  if (hasPostgres()) {
    try {
      await query(
        "update triage_items set leilao = true, public_token = $3 where user_id = $1 and upper(code) = upper($2) and public_token = ''",
        [userId, normalized, token]
      );
    } catch (error) {
      // Sem as colunas novas no banco, devolve o item como esta, sem promover.
      if (error.code === "42703") return current;
      throw error;
    }
    return getTriageItem(userId, normalized);
  }
  const db = await readDb();
  const item = (db.triageItems || []).find((candidate) => candidate.userId === userId && normalizeCode(candidate.code) === normalized);
  if (item && !item.publicToken) {
    item.leilao = true;
    item.publicToken = token;
    await writeDb(db);
  }
  return getTriageItem(userId, normalized);
}

// Itens de triagem cujo SKU e de um produto do lote, promovidos a leilao quando cabe. So voltam os de leilao, com foto, em ordem de codigo.
export async function listLotAuctionTriageItems(userId, lotId) {
  await ensureStore();
  const id = String(lotId || "").trim();
  if (!id) return [];
  let codes;
  if (hasPostgres()) {
    const result = await query(
      `select t.code
       from triage_items t
       where t.user_id = $1 and t.sku <> ''
         and upper(trim(t.sku)) in (
           select upper(trim(p.sku)) from products p join lots l on l.id = p.lot_id
           where l.id = $2 and l.user_id = $1 and trim(p.sku) <> ''
         )
       order by t.code`,
      [userId, id]
    );
    codes = result.rows.map((row) => row.code);
  } else {
    const db = await readDb();
    const lot = (db.lots || []).find((candidate) => candidate.id === id && candidate.userId === userId);
    if (!lot) return [];
    const skus = new Set((db.products || []).filter((product) => product.lotId === id).map((product) => String(product.sku || "").trim().toUpperCase()).filter(Boolean));
    codes = (db.triageItems || [])
      .filter((item) => item.userId === userId && skus.has(String(item.sku || "").trim().toUpperCase()))
      .map((item) => item.code)
      .sort();
  }
  const items = [];
  for (const code of codes) {
    const item = await ensureTriageItemAuction(userId, code);
    if (item?.leilao === true && item.publicToken) items.push(item);
  }
  return items;
}

// Busca publica: o token e a unica chave, entao so formato exato (22 caracteres, caixa respeitada) consulta o banco.
export async function getTriageItemByPublicToken(token) {
  const value = String(token ?? "");
  if (!TRIAGE_PUBLIC_TOKEN_RE.test(value)) return null;
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("select * from triage_items where public_token = $1 and public_token <> '' limit 1", [value]);
    return result.rows[0] ? triageItemFromRow(result.rows[0]) : null;
  }
  const db = await readDb();
  return (db.triageItems || []).find((item) => item.publicToken && item.publicToken === value) || null;
}

function findOpenTriageLabel(items = [], item = {}) {
  return items
    .filter((candidate) => candidate.userId === item.userId
      && candidate.createdByUserId === item.createdByUserId
      && candidate.status === "aguardando_teste"
      && String(candidate.createdAt || "") >= TRIAGE_OPEN_LABEL_RULE_SINCE)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0] || null;
}

// QR de etiqueta, codigo LAB-... ou lacre bipado no campo SKU abre o laudo existente em vez de criar outro.
async function findTriageItemScannedAsSku(userId, sku) {
  const raw = String(sku || "").trim();
  if (!raw) return null;
  const found = await lookupTriageItemByScan(userId, raw);
  if (found) return getTriageItem(userId, found.code);
  if (/LAB-\d{8}-\d{6}/i.test(raw) || /ETIQUEFACIL/i.test(raw) || publicTokenFromScan(raw)) {
    throw new Error("O codigo bipado e o QR de uma etiqueta de laudo, nao um SKU, e essa etiqueta nao foi encontrada.");
  }
  return null;
}

async function hydrateTriageInputPrice(userId, item) {
  if (Number(item.valorUnit || 0) > 0) return item;

  if (hasPostgres()) {
    const result = await query(
      `
        select valor_unit
        from triage_items
        where user_id = $1
          and valor_unit > 0
          and (
            ($2 <> '' and upper(trim(sku)) = upper(trim($2)))
            or ($3 <> '' and upper(trim(product_code)) = upper(trim($3)))
            or ($4 <> '' and upper(trim(codigo_bling2)) = upper(trim($4)))
            or ($5 <> '' and upper(trim(asin)) = upper(trim($5)))
          )
        order by created_at desc
        limit 1
      `,
      [userId, item.sku || "", item.productCode || "", item.codigoBling2 || "", item.asin || ""]
    );
    const previousPrice = Number(result.rows[0]?.valor_unit || 0);
    return previousPrice > 0 ? { ...item, valorUnit: roundMoney(previousPrice) } : item;
  }

  const db = await readDb();
  const previousPrice = findPreviousTriageItemPrice(db.triageItems || [], item);
  return previousPrice ? { ...item, valorUnit: previousPrice } : item;
}

export const TRIAGE_PHOTO_REQUIRED = "Tire a foto do teste antes de salvar o laudo.";

export async function updateTriageDiagnosis({ userId, code, operatorUserId = null, payload = {}, settings = null, photoOnly = false }) {
  await ensureStore();
  const diagnosisCondition = normalizeTriageDiagnosisCondition(payload.diagnosisCondition ?? payload.diagnosis_condition);
  const triageSettings = normalizeTriageTransferSettings(settings || await getUserTriageTransferSettings(userId));
  const rule = findTriageDiagnosisOption(triageSettings, diagnosisCondition);
  if (!rule) throw new Error("Diagnostico nao configurado para a triagem.");
  const destination = normalizeTriageDestination(rule.destination);
  const diagnosis = String(payload.diagnosis ?? payload.description ?? payload.descricaoDiagnostico ?? payload.descricao_diagnostico ?? "").trim();
  let diagnosisPhoto = normalizeTriageDiagnosisPhoto(payload.diagnosisPhoto ?? payload.photo ?? payload.foto ?? "");
  const currentItem = await getTriageItem(userId, code);
  // Todo laudo exige foto do teste (sem ela o agrupamento trava no fechamento); salvar de novo sem foto mantem a atual.
  if (!diagnosisPhoto) diagnosisPhoto = normalizeTriageDiagnosisPhoto(currentItem.diagnosisPhoto || "");
  if (!diagnosisPhoto) throw new Error(currentItem.leilao ? "Item de leilao precisa da foto do teste." : TRIAGE_PHOTO_REQUIRED);
  const gradeAvaliada = normalizeGradeValue(payload.gradeAvaliada ?? payload.grade_avaliada ?? payload.gradeTestada ?? payload.grade_testada ?? payload.grade);
  // "OK venda direta" so sai com grade aceita e sem detalhe na descricao. Adicionar foto a um laudo ja salvo nao reabre isso.
  if (!photoOnly) {
    const blockReason = triageDiagnosisBlockReason({ diagnosisCondition, gradeAvaliada, diagnosis });
    if (blockReason) throw new Error(blockReason);
  }
  if (!photoOnly) await assertRediagnosisAllowedForBag({ userId, code, settings: triageSettings, diagnosisCondition, destination });
  const serial = !photoOnly && payload.serial !== undefined ? String(payload.serial || "").trim() : null;
  const securitySealCode = !photoOnly && payload.securitySealCode !== undefined ? normalizeCode(payload.securitySealCode) : null;
  if (serial !== null) await ensureTriageSerialAvailable({ userId, serial, ignoreCode: code });
  if (securitySealCode !== null) await ensureTriageSecuritySealAvailable({ userId, securitySealCode, ignoreCode: code });
  const now = new Date().toISOString();

  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      const current = await client.query(
        "select * from triage_items where user_id = $1 and upper(code) = upper($2) limit 1 for update",
        [userId, normalizeCode(code)]
      );
      if (!current.rows.length) throw notFound("Item de triagem nao encontrado.");
      if (!photoOnly) ensureTriageSerialFilled(serial ?? current.rows[0].serial);
      const result = await client.query(
        `update triage_items
         set status = 'diagnosticado',
             destination = $3,
             diagnosis_condition = $4,
             diagnosis = $5,
             diagnosis_photo = $6,
             grade_avaliada = $7,
             operator_user_id = case when $10 then operator_user_id else coalesce($8, operator_user_id) end,
             updated_at = $9,
             diagnosed_at = case when $10 then coalesce(diagnosed_at, $9) else $9 end,
             serial = coalesce($11, serial),
             security_seal_code = coalesce($12, security_seal_code)
         where user_id = $1 and upper(code) = upper($2)
         returning *`,
        [userId, normalizeCode(code), destination, diagnosisCondition, diagnosis, diagnosisPhoto, gradeAvaliada, operatorUserId, now, Boolean(photoOnly), serial, securitySealCode]
      );
      if (!result.rows.length) throw notFound("Item de triagem nao encontrado.");
      const item = await enrichTriageGradeComparison(userId, triageItemFromRow(result.rows[0]));
      await insertTriageEventRows(client, [
        {
          id: randomUUID(),
          userId,
          triageItemId: item.id,
          code: item.code,
          operatorUserId,
          destination,
          diagnosisCondition,
          diagnosis,
          diagnosisPhoto,
          createdAt: now
        }
      ]);
      await client.query("commit");
      return item;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  const db = await readDb();
  const item = (db.triageItems || []).find((candidate) => candidate.userId === userId && normalizeCode(candidate.code) === normalizeCode(code));
  if (!item) throw notFound("Item de triagem nao encontrado.");
  if (!photoOnly) ensureTriageSerialFilled(serial ?? item.serial);
  if (serial !== null) item.serial = serial;
  if (securitySealCode !== null) item.securitySealCode = securitySealCode;
  item.status = "diagnosticado";
  item.destination = destination;
  item.diagnosisCondition = diagnosisCondition;
  item.diagnosis = diagnosis;
  item.diagnosisPhoto = diagnosisPhoto;
  item.gradeAvaliada = gradeAvaliada;
  if (!photoOnly) item.operatorUserId = operatorUserId || item.operatorUserId || null;
  item.updatedAt = now;
  item.diagnosedAt = photoOnly ? item.diagnosedAt || now : now;
  db.triageEvents = db.triageEvents || [];
  db.triageEvents.push({
    id: randomUUID(),
    userId,
    triageItemId: item.id,
    code: item.code,
    operatorUserId,
    destination,
    diagnosisCondition,
    diagnosis,
    diagnosisPhoto,
    createdAt: now
  });
  await writeDb(db);
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  return enrichTriageGradeComparisonFromDb(db, userId, item, lotIds);
}

export async function listTriageDiagnosisHistory({ userId, code }) {
  await ensureStore();
  const item = await getTriageItem(userId, code);

  let history;
  if (hasPostgres()) {
    const result = await query(
      "select * from triage_events where user_id = $1 and triage_item_id = $2 order by created_at desc",
      [userId, item.id]
    );
    history = result.rows.map(triageEventFromRow);
  } else {
    const db = await readDb();
    history = (db.triageEvents || [])
      .filter((event) => event.userId === userId && event.triageItemId === item.id)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  if (!history.length && item.diagnosis) {
    return [
      {
        id: `current-${item.id}`,
        userId: item.userId,
        triageItemId: item.id,
        code: item.code,
        operatorUserId: item.operatorUserId,
        destination: item.destination,
        diagnosisCondition: item.diagnosisCondition || "",
        diagnosis: item.diagnosis,
        diagnosisPhoto: item.diagnosisPhoto,
        createdAt: item.diagnosedAt || item.updatedAt || item.createdAt
      }
    ];
  }
  return history;
}

async function ensureTriageSecuritySealAvailable({ userId, securitySealCode, ignoreCode = "" }) {
  const normalizedSeal = normalizeCode(securitySealCode);
  if (!normalizedSeal) return;
  const ignored = normalizeCode(ignoreCode);

  if (hasPostgres()) {
    const result = await query(
      `select code
       from triage_items
       where user_id = $1
         and upper(trim(security_seal_code)) = $2
         and ($3 = '' or upper(code) <> upper($3))
       limit 1`,
      [userId, normalizedSeal, ignored]
    );
    if (result.rows.length) throw new Error("Este lacre de seguranca ja esta vinculado a outro item de triagem.");
    return;
  }

  const db = await readDb();
  const duplicate = (db.triageItems || []).find((item) =>
    item.userId === userId &&
    normalizeCode(item.securitySealCode) === normalizedSeal &&
    (!ignored || normalizeCode(item.code) !== ignored)
  );
  if (duplicate) throw new Error("Este lacre de seguranca ja esta vinculado a outro item de triagem.");
}

function ensureTriageSerialFilled(serial) {
  if (!String(serial || "").trim()) throw new Error("Informe o numero de serie em Editar dados antes de salvar o laudo.");
}

// Numero de serie, assim como o lacre, identifica uma unidade fisica e nao pode se repetir entre laudos.
async function ensureTriageSerialAvailable({ userId, serial, ignoreCode = "" }) {
  const normalizedSerial = normalizeCode(serial);
  if (!normalizedSerial) return;
  const ignored = normalizeCode(ignoreCode);

  // Ao editar um laudo sem trocar o serial, nao revalida: seriais repetidos gravados antes da regra continuam editaveis.
  if (hasPostgres()) {
    const result = await query(
      `select code
       from triage_items
       where user_id = $1
         and upper(trim(serial)) = $2
       order by (upper(code) = upper($3)) desc
       limit 2`,
      [userId, normalizedSerial, ignored]
    );
    if (ignored && result.rows.some((row) => normalizeCode(row.code) === ignored)) return;
    if (result.rows.length) throw new Error(`Este numero de serie ja esta vinculado ao laudo ${result.rows[0].code}.`);
    return;
  }

  const db = await readDb();
  const sameSerial = (db.triageItems || []).filter((item) => item.userId === userId && normalizeCode(item.serial) === normalizedSerial);
  if (ignored && sameSerial.some((item) => normalizeCode(item.code) === ignored)) return;
  if (sameSerial.length) throw new Error(`Este numero de serie ja esta vinculado ao laudo ${sameSerial[0].code}.`);
}

export async function updateTriageSale({ userId, code, payload = {} }) {
  await ensureStore();
  const saleNumber = payload.mercadoLivreSaleNumber === undefined ? null : String(payload.mercadoLivreSaleNumber).trim();
  if (saleNumber !== null && saleNumber !== "" && !/^\d{1,40}$/.test(saleNumber)) throw new Error("Informe um numero de venda Mercado Livre valido, com ate 40 digitos.");
  const packagePhoto = payload.packagePhoto === undefined ? null : normalizeTriageDiagnosisPhoto(payload.packagePhoto);
  const now = new Date().toISOString();
  if (hasPostgres()) {
    const result = await query(
      `update triage_items set mercado_livre_sale_number = coalesce($3, mercado_livre_sale_number), package_photo = coalesce($4, package_photo), updated_at = $5 where user_id = $1 and upper(code) = upper($2) returning *`,
      [userId, normalizeCode(code), saleNumber, packagePhoto, now]
    );
    if (!result.rows.length) throw notFound("Item de triagem nao encontrado.");
    return enrichTriageGradeComparison(userId, triageItemFromRow(result.rows[0]));
  }
  const db = await readDb();
  const item = (db.triageItems || []).find((entry) => entry.userId === userId && normalizeCode(entry.code) === normalizeCode(code));
  if (!item) throw notFound("Item de triagem nao encontrado.");
  if (saleNumber !== null) item.mercadoLivreSaleNumber = saleNumber;
  if (packagePhoto !== null) item.packagePhoto = packagePhoto;
  item.updatedAt = now;
  await writeDb(db);
  return item;
}

export async function updateTriageItemDetails({ userId, code, payload = {} }) {
  await ensureStore();
  const currentCode = normalizeCode(code);
  const nextCode = normalizeCode(payload.code || currentCode);
  if (!nextCode) throw new Error("Informe a identificacao interna.");
  const hasValorUnit = payload.valorUnit !== undefined || payload.valor_unit !== undefined || payload.preco !== undefined;
  const hasPrecoCusto = payload.precoCusto !== undefined || payload.preco_custo !== undefined || payload.custo !== undefined;

  const details = {
    productCode: normalizeCode(payload.productCode || payload.codigoMl),
    sku: normalizeCode(payload.sku),
    ean: String(payload.ean || "").trim(),
    asin: normalizeCode(payload.asin),
    codigoBling2: normalizeCode(payload.codigoBling2),
    descricao: String(payload.descricao || payload.description || "").trim(),
    valorUnit: hasValorUnit ? decimalMoney(payload.valorUnit ?? payload.valor_unit ?? payload.preco) : null,
    precoCusto: hasPrecoCusto ? decimalMoney(payload.precoCusto ?? payload.preco_custo ?? payload.custo) : null,
    serial: String(payload.serial || "").trim(),
    gradeAvaliada: normalizeGradeValue(payload.gradeAvaliada ?? payload.grade_avaliada ?? payload.gradeTestada ?? payload.grade_testada ?? payload.grade),
    securitySealCode: normalizeCode(payload.securitySealCode ?? payload.security_seal_code ?? payload.lacreSeguranca ?? payload.lacre),
    alturaCaixa: optionalNum(payload.alturaCaixa ?? payload.altura_caixa ?? payload.altura),
    larguraCaixa: optionalNum(payload.larguraCaixa ?? payload.largura_caixa ?? payload.largura),
    comprimentoCaixa: optionalNum(payload.comprimentoCaixa ?? payload.comprimento_caixa ?? payload.comprimento ?? payload.profundidade),
    pesoCaixa: optionalNum(payload.pesoCaixa ?? payload.peso_caixa ?? payload.peso)
  };
  if (!details.descricao && !details.sku && !details.ean && !details.asin && !details.productCode) {
    throw new Error("Informe pelo menos uma identificacao do produto.");
  }
  const now = new Date().toISOString();
  await ensureTriageSecuritySealAvailable({ userId, securitySealCode: details.securitySealCode, ignoreCode: currentCode });
  await ensureTriageSerialAvailable({ userId, serial: details.serial, ignoreCode: currentCode });

  if (hasPostgres()) {
    if (nextCode !== currentCode) {
      const duplicate = await query(
        "select id from triage_items where user_id = $1 and upper(code) = upper($2) and upper(code) <> upper($3) limit 1",
        [userId, nextCode, currentCode]
      );
      if (duplicate.rows.length) throw new Error("Ja existe um item de triagem com esta identificacao interna.");
    }

    const result = await query(
      `update triage_items
       set code = $3,
           product_code = $4,
           sku = $5,
           ean = $6,
           asin = $7,
           codigo_bling2 = $8,
           descricao = $9,
           valor_unit = case when $10::numeric is not null and $10::numeric > 0 then $10::numeric else valor_unit end,
           preco_custo = case when $11::numeric is not null and $11::numeric > 0 then $11::numeric else preco_custo end,
           serial = $12,
           grade_avaliada = $13,
           security_seal_code = $14,
           altura_caixa = $15,
           largura_caixa = $16,
           comprimento_caixa = $17,
           peso_caixa = $18,
           updated_at = $19
       where user_id = $1 and upper(code) = upper($2)
       returning *`,
      [
        userId,
        currentCode,
        nextCode,
        details.productCode,
        details.sku,
        details.ean,
        details.asin,
        details.codigoBling2,
        details.descricao,
        details.valorUnit,
        details.precoCusto,
        details.serial,
        details.gradeAvaliada,
        details.securitySealCode,
        details.alturaCaixa || null,
        details.larguraCaixa || null,
        details.comprimentoCaixa || null,
        details.pesoCaixa || null,
        now
      ]
    );
    if (!result.rows.length) throw notFound("Item de triagem nao encontrado.");
    return enrichTriageGradeComparison(userId, triageItemFromRow(result.rows[0]));
  }

  const db = await readDb();
  const item = (db.triageItems || []).find((candidate) => candidate.userId === userId && normalizeCode(candidate.code) === currentCode);
  if (!item) throw notFound("Item de triagem nao encontrado.");
  if (nextCode !== currentCode) {
    const duplicate = (db.triageItems || []).find(
      (candidate) => candidate.userId === userId && candidate.id !== item.id && normalizeCode(candidate.code) === nextCode
    );
    if (duplicate) throw new Error("Ja existe um item de triagem com esta identificacao interna.");
  }
  if (!details.valorUnit) delete details.valorUnit;
  if (!details.precoCusto) delete details.precoCusto;
  Object.assign(item, details, { code: nextCode, updatedAt: now });
  await writeDb(db);
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  return enrichTriageGradeComparisonFromDb(db, userId, item, lotIds);
}

// Com SKU, so o produto daquele SKU muda: codigo ML/EAN se repete entre modelos e o laudo pode trazer
// o codigo de outro produto. O codigo so vale quando o laudo nao tem SKU.
export async function updateProductRegistrationFromTriage({ userId, item }) {
  await ensureStore();
  const sku = normalizeCode(item?.sku);
  const productCode = normalizeCode(item?.productCode || item?.codigoBling2);
  const asin = normalizeCode(item?.asin);
  const ean = String(item?.ean || "").trim();
  if (!sku && !productCode && !asin) return null;
  if (!ean && !asin) return null;

  if (hasPostgres()) {
    const result = await query(
      `
        update products p
        set ean = case when $4 <> '' then $4 else p.ean end,
            codigo_ml = case when $5 <> '' then $5 else p.codigo_ml end
        where exists (select 1 from lots l where l.id = p.lot_id and l.user_id = $1)
          and (
            ($2 <> '' and upper(trim(p.sku)) = upper(trim($2)))
            or ($2 = '' and $3 <> '' and upper(trim(p.codigo_ml)) = upper(trim($3)))
            or ($2 = '' and $5 <> '' and upper(trim(p.codigo_ml)) = upper(trim($5)))
          )
        returning *
      `,
      [userId, sku, productCode, ean, asin]
    );
    return result.rows[0] ? productFromRow(result.rows[0]) : null;
  }

  const db = await readDb();
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  const product = (db.products || []).find((candidate) => {
    if (!lotIds.has(candidate.lotId)) return false;
    if (sku) return normalizeCode(candidate.sku) === sku;
    return (productCode && normalizeCode(candidate.codigoMl) === productCode) ||
      (asin && normalizeCode(candidate.codigoMl) === asin);
  });
  if (!product) return null;
  if (ean) product.ean = ean;
  if (asin) product.codigoMl = asin;
  await writeDb(db);
  return product;
}

export async function getTriageDeletePolicy({ userId, requesterUserId = null, isOwner = false }) {
  await ensureStore();
  const requesterId = String(requesterUserId || "").trim();
  let recentCodes = new Set();
  if (!isOwner && requesterId) {
    if (hasPostgres()) {
      const result = await query(
        "select code from triage_items where user_id = $1 and created_by_user_id = $2 order by created_at desc limit 5",
        [userId, requesterId]
      );
      recentCodes = new Set(result.rows.map((row) => normalizeCode(row.code)));
    } else {
      const db = await readDb();
      recentCodes = new Set((db.triageItems || [])
        .filter((item) => item.userId === userId && item.createdByUserId === requesterId)
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
        .slice(0, 5)
        .map((item) => normalizeCode(item.code)));
    }
  }
  return (item = {}) => isOwner || Boolean(requesterId && item.createdByUserId === requesterId
    && (item.status === "aguardando_teste" || recentCodes.has(normalizeCode(item.code))));
}

export async function canDeleteTriageItem({ userId, code, requesterUserId = null, isOwner = false }) {
  await ensureStore();
  if (isOwner) return true;
  const requesterId = String(requesterUserId || "").trim();
  const normalized = normalizeCode(code);
  if (!requesterId || !normalized) return false;

  if (hasPostgres()) {
    const result = await query(
      `select code
       from triage_items
       where user_id = $1 and created_by_user_id = $2
       order by created_at desc
       limit 5`,
      [userId, requesterId]
    );
    if (result.rows.some((row) => normalizeCode(row.code) === normalized)) return true;
    const pending = await query(
      "select 1 from triage_items where user_id = $1 and created_by_user_id = $2 and upper(code) = upper($3) and status = 'aguardando_teste' limit 1",
      [userId, requesterId, normalized]
    );
    return pending.rows.length > 0;
  }

  const db = await readDb();
  const own = (db.triageItems || [])
    .filter((item) => item.userId === userId && item.createdByUserId === requesterId)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return own.slice(0, 5).some((item) => normalizeCode(item.code) === normalized)
    || own.some((item) => item.status === "aguardando_teste" && normalizeCode(item.code) === normalized);
}

export async function deleteTriageItem({ userId, code, requesterUserId = null, isOwner = true }) {
  await ensureStore();
  const normalized = normalizeCode(code);
  if (!(await canDeleteTriageItem({ userId, code: normalized, requesterUserId, isOwner }))) {
    const error = new Error("Operador pode excluir apenas as 5 ultimas etiquetas que gerou ou as suas que ainda estao sem laudo.");
    error.status = 403;
    throw error;
  }

  if (hasPostgres()) {
    const result = await query(
      "delete from triage_items where user_id = $1 and upper(code) = upper($2) returning *",
      [userId, normalized]
    );
    if (!result.rows.length) throw notFound("Item de triagem nao encontrado.");
    return triageItemFromRow(result.rows[0]);
  }

  const db = await readDb();
  const index = (db.triageItems || []).findIndex((candidate) => candidate.userId === userId && normalizeCode(candidate.code) === normalized);
  if (index < 0) throw notFound("Item de triagem nao encontrado.");
  const [item] = db.triageItems.splice(index, 1);
  const videosDoItem = (db.triageVideos || []).filter((video) => video.triageItemId === item.id);
  db.triageVideos = (db.triageVideos || []).filter((video) => video.triageItemId !== item.id);
  await writeDb(db);
  await removerArquivosVideo(videosDoItem);
  return item;
}

// Resolve o codigo bipado na triagem. Devolve null, o produto (formato triageLookupFromProduct)
// ou { ambiguous: true, candidates } quando o codigo ML/EAN serve para mais de um modelo.
export async function lookupTriageProduct(userId, code) {
  await ensureStore();
  const normalized = normalizeCode(code);
  if (!normalized) return null;

  if (hasPostgres()) {
    const productResult = await query(
      `
        select
          p.*,
          l.id as lot__id,
          l.nome_arquivo as lot__nome_arquivo,
          l.created_at as lot__created_at,
          (
            upper(trim(p.sku)) = upper(trim($2))
            or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2))
          ) as sku_exato,
          -- Conferido e ja triado por SKU: separa lotes com o mesmo codigo ML (ver resolveTriageMatches).
          coalesce((select sum(r.qtd_conferida) from rz_items r where r.product_id = p.id), 0) as triagem_conferido,
          (select count(*) from triage_items t where t.user_id = $1 and upper(trim(t.sku)) = upper(trim(p.sku))) as triagem_triado
        from products p
        join lots l on l.id = p.lot_id
        where l.user_id = $1
          and (
            upper(trim(p.sku)) = upper(trim($2))
            or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2))
            or upper(trim(p.codigo_ml)) = upper(trim($2))
            or upper(trim(p.ean)) = upper(trim($2))
          )
        order by p.created_at desc
        limit 50
      `,
      [userId, normalized]
    );
    return resolveTriageMatches(
      productResult.rows.map((row) => ({
        exact: Boolean(row.sku_exato),
        createdAt: row.created_at,
        checked: Number(row.triagem_conferido || 0),
        triaged: Number(row.triagem_triado || 0),
        lookup: triageLookupFromProduct(productFromRow(row), row)
      }))
    );
  }

  const db = await readDb();
  const checkedByProduct = new Map();
  for (const item of db.rzItems || []) {
    if (!item.productId) continue;
    checkedByProduct.set(item.productId, Number(checkedByProduct.get(item.productId) || 0) + Number(item.qtdConferida || 0));
  }
  const triagedBySku = new Map();
  for (const item of db.triageItems || []) {
    if (item.userId !== userId) continue;
    const sku = normalizeCode(item.sku);
    triagedBySku.set(sku, Number(triagedBySku.get(sku) || 0) + 1);
  }
  return resolveTriageMatches(
    findTransferProducts(db, userId, normalized).map((product) => ({
      exact: normalizeCode(product.sku) === normalized || normalizeCode(code39BarcodeValue(product.sku)) === normalized,
      createdAt: product.createdAt,
      checked: Number(checkedByProduct.get(product.id) || 0),
      triaged: Number(triagedBySku.get(normalizeCode(product.sku)) || 0),
      lookup: triageLookupFromProduct(product, { lot__nome_arquivo: product.sourceLotName || "" })
    }))
  );
}

const TRIAGE_MODEL_STOP = /^(hdr\d+\w*|\d+hz|wifi\d*|usb\d*\w*|hdmi\d*\w*|ddr\d+|\d+gb|\d+tb|\d+w|\d+v|\d+mah|\d+mp|\d+ms|\d+ml|\d+l|\d+kg|\d+g|\d+cm|\d+mm|\d+x\d+\w*|\d{2,3}(ips|va|tn|hd|fhd|uhd|qhd|wqhd|led|qled|oled)|\d+pol\w*|\d+k|ger\d+|\d{4})$/;

// Marcas (o mesmo fabricante conta como uma), tipos e tamanhos em polegadas para reconhecer o mesmo
// produto escrito de jeitos diferentes, ex.: "Monitor LG UltraGear 24 IPS" e "Monitor LG 24GS60F UltraGear".
const TRIAGE_MODEL_BRANDS = {
  tcl: "tcl", semp: "tcl", lg: "lg", samsung: "samsung", philco: "britania", britania: "britania", aoc: "tpv", philips: "tpv",
  aiwa: "aiwa", multilaser: "multilaser", sony: "sony", playstation: "sony", hisense: "hisense", toshiba: "toshiba",
  panasonic: "panasonic", motorola: "motorola", xiaomi: "xiaomi", redmi: "xiaomi", apple: "apple", iphone: "apple",
  jbl: "jbl", positivo: "positivo", lenovo: "lenovo", dell: "dell", acer: "acer", asus: "asus", nintendo: "nintendo"
};
const TRIAGE_MODEL_KINDS = ["tv", "monitor"];
const TRIAGE_MODEL_SIZE = /^(19|20|22|24|27|28|29|32|34|39|40|42|43|48|49|50|55|58|60|63|65|70|75|77|80|83|85|86|98|100)$/;

function triageModelNorm(text) {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function triageModelTokens(normalized, minLength = 4) {
  return new Set(normalized.split(" ").filter((word) => word.length >= minLength && /[a-z]/.test(word) && /\d/.test(word) && !TRIAGE_MODEL_STOP.test(word)));
}

function triageModelTokensMatch(tokensA, tokensB) {
  for (const a of tokensA) {
    for (const b of tokensB) {
      if (a === b) return true;
      // "h5000f" dentro de "ls32h5000fgxzd": mesmo codigo de modelo com prefixo/sufixo do fabricante.
      const [short, long] = a.length <= b.length ? [a, b] : [b, a];
      if (short.length >= 5 && long.includes(short)) return true;
    }
  }
  return false;
}

function triageModelFamily(words) {
  const brand = words.map((word) => TRIAGE_MODEL_BRANDS[word]).find(Boolean) || "";
  const kind = TRIAGE_MODEL_KINDS.find((item) => words.includes(item)) || "";
  // Tamanho solto ("24") ou no comeco do codigo do modelo ("24gs60f", "55p8k").
  const size = words.find((word) => TRIAGE_MODEL_SIZE.test(word))
    || words.map((word) => (/^(\d{2,3})[a-z]/.exec(word) || [])[1]).find((digits) => digits && TRIAGE_MODEL_SIZE.test(digits))
    || "";
  return brand && kind && size ? `${brand}|${kind}|${size}` : "";
}

// As duas descricoes trazem codigo de modelo e os codigos nao batem: modelos diferentes.
export function triageModelsConflict(descA, descB) {
  const a = triageModelTokens(triageModelNorm(descA), 3);
  const b = triageModelTokens(triageModelNorm(descB), 3);
  return Boolean(a.size && b.size && !triageModelTokensMatch(a, b));
}

export function isSameTriageModel(descA, descB) {
  const a = triageModelNorm(descA);
  const b = triageModelNorm(descB);
  if (a === b) return true;
  if (triageModelTokensMatch(triageModelTokens(a), triageModelTokens(b))) return true;
  const listA = a.split(" ").filter(Boolean);
  const listB = b.split(" ").filter(Boolean);
  const wordsA = new Set(listA);
  const wordsB = new Set(listB);
  let common = 0;
  for (const word of wordsA) if (wordsB.has(word)) common += 1;
  const union = wordsA.size + wordsB.size - common;
  if (union > 0 && common / union >= 0.8) return true;
  // Mesma marca, tipo (TV/monitor) e tamanho e o mesmo modelo, a menos que as duas descricoes tragam
  // codigos de modelo diferentes (ex.: TCL 55 "p8k" x "t6c" continuam modelos diferentes).
  const family = triageModelFamily(listA);
  if (!family || family !== triageModelFamily(listB)) return false;
  return !triageModelsConflict(descA, descB);
}

const TRIAGE_PENDING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

// Mesmo modelo em varios lotes: fica o mais novo. Excecao: o mais novo ainda nao comecou
// (0 conferido e 0 triado nesse SKU) e outro lote que chegou junto (ate 30 dias antes) tem peca
// conferida sem laudo; ai o laudo vai para esse lote. Ex.: 1559 LOTE e 1543 LOTE com o mesmo codigo ML.
function pickTriageGroupMember(members) {
  const newest = members[0];
  if (!(Number(newest.checked) === 0 && Number(newest.triaged) === 0)) return newest.lookup;
  const newestTime = new Date(newest.createdAt).getTime();
  if (!Number.isFinite(newestTime)) return newest.lookup;
  const pending = members.find((member) => Number(member.checked) - Number(member.triaged) > 0
    && newestTime - new Date(member.createdAt).getTime() <= TRIAGE_PENDING_WINDOW_MS);
  return (pending || newest).lookup;
}

// entries: [{ exact, lookup, createdAt?, checked?, triaged? }] do mais novo para o mais antigo.
export function resolveTriageMatches(entries = []) {
  if (!entries.length) return null;
  const exact = entries.find((entry) => entry.exact);
  if (exact) return exact.lookup;
  let rows = entries;
  const described = rows.filter((entry) => String(entry.lookup?.descricao || "").trim());
  if (described.length) rows = described;
  const groups = [];
  for (const row of rows) {
    const descricao = row.lookup.descricao;
    // Uma descricao sem codigo de modelo nao pode servir de ponte entre dois modelos com codigos diferentes.
    const group = groups.find((members) => members.some((member) => isSameTriageModel(member.lookup.descricao, descricao))
      && !members.some((member) => triageModelsConflict(member.lookup.descricao, descricao)));
    if (group) group.push(row);
    else groups.push([row]);
  }
  if (groups.length <= 1) return pickTriageGroupMember(rows);
  return { ambiguous: true, candidates: groups.map(pickTriageGroupMember) };
}

export async function updateOperatorPasswordForOwner(ownerUserId, operatorUserId, password) {
  await ensureStore();
  const normalizedPassword = String(password || "");
  if (normalizedPassword.length < 4) throw new Error("Informe uma senha com pelo menos 4 caracteres.");
  const passwordHash = await bcrypt.hash(normalizedPassword, 10);

  if (hasPostgres()) {
    const result = await query(
      "update users set password_hash = $1 where id = $2 and parent_user_id = $3 returning id",
      [passwordHash, operatorUserId, ownerUserId]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { ok: true };
  }

  const db = await readDb();
  const operator = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!operator) throw notFound("Operador nao encontrado.");
  operator.passwordHash = passwordHash;
  await writeDb(db);
  return { ok: true };
}

async function hydrateTriageInputProduct(userId, item) {
  const lookupCodes = [
    item.sku,
    item.productCode,
    item.codigoBling2,
    item.asin,
    item.ean
  ].map((value) => String(value || "").trim()).filter(Boolean);
  if (!lookupCodes.length) return item;
  const hasMissingText = ["descricao", "ean", "asin", "codigoBling2"].some((field) => !String(item[field] || "").trim());
  const hasMissingMoney = Number(item.valorUnit || 0) <= 0 || Number(item.precoCusto || 0) <= 0;
  const hasMissingLogistics = ["alturaCaixa", "larguraCaixa", "comprimentoCaixa", "pesoCaixa"].some((field) => !item[field]);
  if (!hasMissingText && !hasMissingMoney && !hasMissingLogistics) return item;

  for (const code of lookupCodes) {
    const product = await lookupTriageProduct(userId, code);
    if (!product) continue;
    if (product.ambiguous) {
      // Operador ja escolheu o modelo na tela (descricao preenchida): ignora e segue.
      if (String(item.descricao || "").trim()) continue;
      const error = new Error(`Este codigo serve para ${product.candidates.length} modelos. Escolha o modelo na tela ou bipe o SKU da etiqueta do lote.`);
      error.status = 409;
      error.code = "TRIAGE_CODE_AMBIGUOUS";
      throw error;
    }
    return mergeTriageProductData(item, product);
  }
  return item;
}

function mergeTriageProductData(item, product) {
  const merged = { ...item };
  for (const field of ["descricao", "ean", "asin", "codigoBling2", "alturaCaixa", "larguraCaixa", "comprimentoCaixa", "pesoCaixa"]) {
    if (!String(merged[field] || "").trim() && product[field]) merged[field] = product[field];
  }
  if (Number(merged.valorUnit || 0) <= 0 && Number(product.valorUnit || 0) > 0) merged.valorUnit = product.valorUnit;
  if (Number(merged.precoCusto || 0) <= 0 && Number(product.precoCusto || 0) > 0) merged.precoCusto = product.precoCusto;
  if (!String(merged.productCode || "").trim() && product.productCode) merged.productCode = product.productCode;
  if (!String(merged.sku || "").trim() && product.sku) merged.sku = product.sku;
  return merged;
}

export async function updateOperatorForOwner({ ownerUserId, operatorUserId, name, email, operatorCode }) {
  await ensureStore();
  const normalizedName = String(name || "").trim();
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const normalizedOperatorCode = Number(operatorCode);

  if (!normalizedName || !normalizedEmail) throw new Error("Informe nome e e-mail.");
  if (!normalizedEmail.includes("@")) throw new Error("Informe um e-mail valido.");
  if (!Number.isInteger(normalizedOperatorCode) || normalizedOperatorCode <= 0) {
    throw new Error("Informe um codigo de operador valido.");
  }

  if (hasPostgres()) {
    const emailResult = await query("select id from users where email = $1 and id <> $2 limit 1", [normalizedEmail, operatorUserId]);
    if (emailResult.rows.length) throw new Error("E-mail ja cadastrado.");
    const codeResult = await query(
      "select id from users where parent_user_id = $1 and operator_code = $2 and id <> $3 limit 1",
      [ownerUserId, normalizedOperatorCode, operatorUserId]
    );
    if (codeResult.rows.length) throw new Error("Codigo de operador ja cadastrado.");
    const result = await query(
      "update users set name = $3, email = $4, operator_code = $5 where id = $2 and parent_user_id = $1 returning *",
      [ownerUserId, operatorUserId, normalizedName, normalizedEmail, normalizedOperatorCode]
    );
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { user: sanitizeUser(userFromRow(result.rows[0])) };
  }

  const db = await readDb();
  const operator = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!operator) throw notFound("Operador nao encontrado.");
  if (db.users.some((item) => item.id !== operatorUserId && item.email === normalizedEmail)) {
    throw new Error("E-mail ja cadastrado.");
  }
  if (db.users.some((item) => item.id !== operatorUserId && item.parentUserId === ownerUserId && Number(item.operatorCode) === normalizedOperatorCode)) {
    throw new Error("Codigo de operador ja cadastrado.");
  }
  operator.name = normalizedName;
  operator.email = normalizedEmail;
  operator.operatorCode = normalizedOperatorCode;
  await writeDb(db);
  return { user: sanitizeUser(operator) };
}

export async function deleteOperatorForOwner(ownerUserId, operatorUserId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("delete from users where id = $2 and parent_user_id = $1 returning id", [ownerUserId, operatorUserId]);
    if (!result.rows.length) throw notFound("Operador nao encontrado.");
    return { ok: true };
  }

  const db = await readDb();
  const operator = db.users.find((item) => item.id === operatorUserId && item.parentUserId === ownerUserId);
  if (!operator) throw notFound("Operador nao encontrado.");
  db.users = db.users.filter((item) => item.id !== operatorUserId);
  db.operatorActivities = (db.operatorActivities || []).filter((activity) => activity.operatorUserId !== operatorUserId);
  db.skuReservations = (db.skuReservations || []).filter((reservation) => reservation.operatorUserId !== operatorUserId);
  await writeDb(db);
  return { ok: true };
}

export async function deleteUser(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("delete from users where id = $1 returning id", [userId]);
    if (!result.rows.length) throw notFound("UsuÃ¡rio nÃ£o encontrado.");
    return { ok: true };
  }

  const db = await readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw notFound("UsuÃ¡rio nÃ£o encontrado.");
  const lotIds = new Set(db.lots.filter((lot) => lot.userId === userId).map((lot) => lot.id));
  const productIds = new Set(db.products.filter((product) => lotIds.has(product.lotId)).map((product) => product.id));
  db.users = db.users.filter((item) => item.id !== userId);
  db.lots = db.lots.filter((lot) => lot.userId !== userId);
  db.products = db.products.filter((product) => !lotIds.has(product.lotId));
  db.rzItems = db.rzItems.filter((item) => !lotIds.has(item.lotId) && !productIds.has(item.productId));
  db.scans = db.scans.filter((scan) => !lotIds.has(scan.lotId));
  db.labels = db.labels.filter((label) => label.userId !== userId && !lotIds.has(label.lotId) && !productIds.has(label.productId));
  db.skuReservations = (db.skuReservations || []).filter((reservation) => reservation.userId !== userId && !lotIds.has(reservation.lotId));
  db.blingIntegrations = (db.blingIntegrations || []).filter((integration) => integration.userId !== userId);
  db.blingSyncJobs = (db.blingSyncJobs || []).filter((job) => job.userId !== userId);
  db.operatorInvites = (db.operatorInvites || []).filter((invite) => invite.ownerUserId !== userId);
  db.userSettings = (db.userSettings || []).filter((setting) => setting.userId !== userId);
  await writeDb(db);
  return { ok: true };
}

export async function deleteUserLot(userId, lotId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("delete from lots where id = $1 and user_id = $2 returning id", [lotId, userId]);
    if (!result.rows.length) throw notFound("Lote nÃƒÂ£o encontrado.");
    return { ok: true };
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nÃƒÂ£o encontrado.");
  const productIds = new Set(db.products.filter((product) => product.lotId === lot.id).map((product) => product.id));
  db.lots = db.lots.filter((item) => item.id !== lot.id);
  db.products = db.products.filter((product) => product.lotId !== lot.id);
  db.rzItems = db.rzItems.filter((item) => item.lotId !== lot.id && !productIds.has(item.productId));
  db.scans = db.scans.filter((scan) => scan.lotId !== lot.id);
  db.labels = db.labels.filter((label) => label.lotId !== lot.id && !productIds.has(label.productId));
  db.skuReservations = (db.skuReservations || []).filter((reservation) => reservation.lotId !== lot.id);
  await writeDb(db);
  return { ok: true };
}

export async function updateUserLotDescription(userId, lotId, description) {
  return updateUserLotDetails(userId, lotId, { descricao: description });
}

export async function updateUserLotDetails(userId, lotId, payload = {}) {
  await ensureStore();
  const nomeArquivo = String(payload.descricao ?? payload.nomeArquivo ?? "").trim().slice(0, 140);
  if (!nomeArquivo) throw new Error("Informe a descricao do lote.");
  const costUpdate = normalizeLotCostUpdate(payload);
  let changedProducts = [];

  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      const result = await client.query(
        `
          update lots
          set nome_arquivo = $3,
              tipo_custo = coalesce($4, tipo_custo),
              custo_medio_unitario = case when $4 is null then custo_medio_unitario else $5 end,
              percentual_custo = case when $4 is null then percentual_custo else $6 end
          where id = $1
            and user_id = $2
          returning *
        `,
        [
          lotId,
          userId,
          nomeArquivo,
          costUpdate?.tipoCusto || null,
          costUpdate?.custoMedioUnitario ?? null,
          costUpdate?.percentualCusto ?? null
        ]
      );
      if (!result.rows.length) throw notFound("Lote nao encontrado.");
      if (costUpdate) {
        const productsResult = await client.query(
          `
            update products
            set preco_custo = case
              when $3 = 'variable' then round((valor_unit * ($4::numeric / 100))::numeric, 2)
              else $5::numeric
            end
            where lot_id = $1
              and exists (select 1 from lots where id = $1 and user_id = $2)
              and preco_custo is distinct from case
                when $3 = 'variable' then round((valor_unit * ($4::numeric / 100))::numeric, 2)
                else $5::numeric
              end
            returning *
          `,
          [lotId, userId, costUpdate.tipoCusto, costUpdate.percentualCusto, costUpdate.custoMedioUnitario]
        );
        changedProducts = productsResult.rows.map(productFromRow);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return { lot: await getUserLotDetail(userId, lotId), changedProducts };
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  lot.nomeArquivo = nomeArquivo;
  if (costUpdate) {
    lot.tipoCusto = costUpdate.tipoCusto;
    lot.custoMedioUnitario = costUpdate.custoMedioUnitario;
    lot.percentualCusto = costUpdate.percentualCusto;
    for (const product of db.products || []) {
      if (product.lotId !== lot.id) continue;
      const nextCost = lotCostForProduct(lot, product);
      if (nextCost !== Number(product.precoCusto || 0)) {
        product.precoCusto = nextCost;
        changedProducts.push(product);
      }
    }
  }
  await writeDb(db);
  return { lot: summarizeLot(db, lot, true), changedProducts };
}

export async function updateUserLotOperatorVisibility(userId, lotId, hidden) {
  await ensureStore();
  const ocultoOperadores = Boolean(hidden);
  if (hasPostgres()) {
    const result = await query(
      "update lots set oculto_operadores = $3 where id = $1 and user_id = $2 returning id",
      [lotId, userId, ocultoOperadores]
    );
    if (!result.rows.length) throw notFound("Lote nao encontrado.");
    return getUserLotDetail(userId, lotId);
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  lot.ocultoOperadores = ocultoOperadores;
  await writeDb(db);
  return summarizeLot(db, lot, true);
}

// Baixa automatica: a bipagem conta no pallet da planilha que ainda espera a peca, sem o operador
// trocar de tela. Ligada lote a lote pelo dono da conta.
export async function updateUserLotAutoPallet(userId, lotId, enabled) {
  await ensureStore();
  const baixaAutomaticaPallet = Boolean(enabled);
  if (hasPostgres()) {
    const result = await query(
      "update lots set baixa_automatica_pallet = $3 where id = $1 and user_id = $2 returning id",
      [lotId, userId, baixaAutomaticaPallet]
    );
    if (!result.rows.length) throw notFound("Lote nao encontrado.");
    return getUserLotDetail(userId, lotId);
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  lot.baixaAutomaticaPallet = baixaAutomaticaPallet;
  await writeDb(db);
  return summarizeLot(db, lot, true);
}

function normalizeSkuPrefix(value) {
  return String(value || "").trim().toUpperCase();
}

function auctionPrefixConflict(prefixo, other) {
  const error = new Error(
    `Lote de leilao precisa de prefixo de SKU exclusivo. O prefixo ${prefixo} ja e usado no lote ${other}.`
  );
  error.status = 409;
  return error;
}

const AUCTION_LOT_LOCKED_MESSAGE = "Este lote ja tem itens de leilao com laudo publico e nao pode ser desmarcado.";
const AUCTION_LOT_NO_PREFIX_MESSAGE = "Lote de leilao precisa de prefixo de SKU.";

function auctionLotError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// Antes de criar um lote ja marcado como leilao: o prefixo nao pode estar em nenhum lote da conta.
export async function assertAuctionSkuPrefixFree(userId, skuPrefix) {
  await ensureStore();
  const prefixo = normalizeSkuPrefix(skuPrefix);
  if (!prefixo) throw auctionLotError(AUCTION_LOT_NO_PREFIX_MESSAGE, 400);
  if (hasPostgres()) {
    const conflict = await query(
      "select nome_arquivo from lots where user_id = $1 and upper(btrim(coalesce(prefixo_sku, ''))) = $2 limit 1",
      [userId, prefixo]
    );
    if (conflict.rows.length) throw auctionPrefixConflict(prefixo, conflict.rows[0].nome_arquivo);
    return;
  }
  const db = await readDb();
  const other = (db.lots || []).find((item) => item.userId === userId && normalizeSkuPrefix(item.prefixoSku) === prefixo);
  if (other) throw auctionPrefixConflict(prefixo, other.nomeArquivo);
}

// Lote de leilao precisa de prefixo de SKU exclusivo na conta: o SKU do item aponta para um unico lote.
export async function updateUserLotAuction(userId, lotId, leilao) {
  await ensureStore();
  const marcar = Boolean(leilao);
  if (hasPostgres()) {
    const found = await query("select prefixo_sku from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    if (!found.rows.length) throw notFound("Lote nao encontrado.");
    if (!marcar) {
      let promoted;
      try {
        promoted = await query(
          `select 1
           from triage_items t
           where t.user_id = $1 and t.leilao = true and t.sku <> ''
             and upper(trim(t.sku)) in (
               select upper(trim(p.sku)) from products p join lots l on l.id = p.lot_id
               where l.id = $2 and l.user_id = $1 and trim(p.sku) <> ''
             )
           limit 1`,
          [userId, lotId]
        );
      } catch (error) {
        if (error.code !== "42703") throw error;
        promoted = { rows: [] };
      }
      if (promoted.rows.length) throw auctionLotError(AUCTION_LOT_LOCKED_MESSAGE, 409);
    }
    if (marcar) {
      const prefixo = normalizeSkuPrefix(found.rows[0].prefixo_sku);
      if (!prefixo) throw auctionLotError(AUCTION_LOT_NO_PREFIX_MESSAGE, 400);
      const conflict = await query(
        "select nome_arquivo from lots where user_id = $1 and id <> $2 and upper(btrim(coalesce(prefixo_sku, ''))) = $3 limit 1",
        [userId, lotId, prefixo]
      );
      if (conflict.rows.length) throw auctionPrefixConflict(prefixo, conflict.rows[0].nome_arquivo);
    }
    await query("update lots set leilao = $3 where id = $1 and user_id = $2", [lotId, userId, marcar]);
    return getUserLotDetail(userId, lotId);
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  if (!marcar) {
    const lotSkus = new Set((db.products || []).filter((product) => product.lotId === lot.id).map((product) => String(product.sku || "").trim().toUpperCase()).filter(Boolean));
    const promoted = (db.triageItems || []).some((item) => item.userId === userId && item.leilao === true && lotSkus.has(String(item.sku || "").trim().toUpperCase()));
    if (promoted) throw auctionLotError(AUCTION_LOT_LOCKED_MESSAGE, 409);
  }
  if (marcar) {
    const prefixo = normalizeSkuPrefix(lot.prefixoSku);
    if (!prefixo) throw auctionLotError(AUCTION_LOT_NO_PREFIX_MESSAGE, 400);
    const other = db.lots.find(
      (item) => item.userId === userId && item.id !== lotId && normalizeSkuPrefix(item.prefixoSku) === prefixo
    );
    if (other) throw auctionPrefixConflict(prefixo, other.nomeArquivo);
  }
  lot.leilao = marcar;
  await writeDb(db);
  return summarizeLot(db, lot, true);
}

export async function isUserLotHiddenFromOperators(userId, lotId) {
  await ensureStore();
  if (hasPostgres()) {
    try {
      const result = await query("select oculto_operadores from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
      return Boolean(result.rows[0]?.oculto_operadores);
    } catch (error) {
      // Sem a coluna no banco, nenhum lote esta oculto: nao bloqueia a operacao.
      if (error.code === "42703") return false;
      throw error;
    }
  }

  const db = await readDb();
  return Boolean(getUserLotFromDb(db, userId, lotId)?.ocultoOperadores);
}

export async function getStoreHealth() {
  await ensureStore();
  if (!hasPostgres()) return { ok: true, storage: "json" };
  await query("select 1");
  return { ok: true, storage: "postgres" };
}

export async function getUserBlingIntegration(userId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(`
      select b.*, (
        select j.error_message from bling_sync_jobs j
        where j.user_id = b.user_id and j.status in ('failed', 'stopped')
          and j.updated_at >= b.updated_at and j.error_message ~* $2
        order by j.updated_at desc limit 1
      ) as authorization_error
      from bling_integrations b where b.user_id = $1 limit 1
    `, [userId, BLING_AUTHORIZATION_ERROR_PATTERN]);
    const row = result.rows[0];
    return withBlingAuthorizationFailure(publicBlingIntegration(row ? blingIntegrationFromRow(row) : null), row?.authorization_error);
  }

  const db = await readDb();
  const integration = (db.blingIntegrations || []).find((item) => item.userId === userId) || null;
  const failure = (db.blingSyncJobs || []).find((job) =>
    job.userId === userId && ["failed", "stopped"].includes(job.status) &&
    String(job.updatedAt || "") >= String(integration?.updatedAt || "") && isBlingAuthorizationFailure(job.errorMessage)
  );
  return withBlingAuthorizationFailure(publicBlingIntegration(integration), integration && failure?.errorMessage);
}

export async function getUserBlingCredentials(userId) {
  await ensureStore();
  return getPrivateUserBlingIntegration(userId);
}

export async function saveUserBlingIntegration(userId, payload = {}) {
  await ensureStore();
  const existing = await getPrivateUserBlingIntegration(userId);
  const integration = normalizeBlingIntegration(userId, payload, existing);

  if (hasPostgres()) {
    await query(
      `
        insert into bling_integrations (
          user_id,
          client_id,
          client_secret,
          access_token,
          refresh_token,
          token_expires_at,
          updated_at
        )
        values ($1, $2, $3, $4, $5, $6, $7)
        on conflict (user_id) do update set
          client_id = excluded.client_id,
          client_secret = excluded.client_secret,
          access_token = excluded.access_token,
          refresh_token = excluded.refresh_token,
          token_expires_at = excluded.token_expires_at,
          updated_at = excluded.updated_at
      `,
      [
        integration.userId,
        integration.clientId,
        integration.clientSecret,
        integration.accessToken,
        integration.refreshToken,
        integration.tokenExpiresAt,
        integration.updatedAt
      ]
    );
    return publicBlingIntegration(integration);
  }

  const db = await readDb();
  const index = (db.blingIntegrations || []).findIndex((item) => item.userId === userId);
  if (index >= 0) db.blingIntegrations[index] = integration;
  else db.blingIntegrations.push(integration);
  await writeDb(db);
  return publicBlingIntegration(integration);
}

export async function deleteUserBlingIntegration(userId) {
  await ensureStore();
  if (hasPostgres()) {
    await query("delete from bling_integrations where user_id = $1", [userId]);
    return { ok: true };
  }

  const db = await readDb();
  db.blingIntegrations = (db.blingIntegrations || []).filter((integration) => integration.userId !== userId);
  await writeDb(db);
  return { ok: true };
}

// ---- Contas Bling adicionais (ex.: Ecommerce) ----
// A conta principal continua em bling_integrations (todo o fluxo atual usa ela). Contas extras
// ficam em bling_account_integrations, uma linha por (usuario, conta), com a empresa do token
// para impedir que a mesma empresa seja conectada nas duas contas.

export const BLING_PRIMARY_ACCOUNT = "principal";
export const BLING_EXTRA_ACCOUNTS = ["ecommerce"];

export function normalizeBlingAccount(value) {
  const account = String(value || "").trim().toLowerCase();
  if (!account || account === BLING_PRIMARY_ACCOUNT) return BLING_PRIMARY_ACCOUNT;
  if (!BLING_EXTRA_ACCOUNTS.includes(account)) throw new Error(`Conta Bling desconhecida: ${account}.`);
  return account;
}

export async function getBlingCategoryMappings(userId, account) {
  return (await getUserSettingValue(userId, blingCategoryMappingsKey(account)))?.mappings || [];
}

export async function saveBlingCategoryMappings(userId, account, mappings) {
  await saveUserSettingValue(userId, blingCategoryMappingsKey(account), { mappings });
  return mappings;
}

function blingCategoryMappingsKey(account) {
  return "bling_category_mappings_" + normalizeBlingAccount(account);
}

export async function getBlingAccountCredentials(userId, account) {
  const normalized = normalizeBlingAccount(account);
  if (normalized === BLING_PRIMARY_ACCOUNT) return getUserBlingCredentials(userId);
  return getPrivateBlingAccountIntegration(userId, normalized);
}

export async function getBlingAccountIntegration(userId, account) {
  const normalized = normalizeBlingAccount(account);
  if (normalized === BLING_PRIMARY_ACCOUNT) return { account: normalized, ...(await getUserBlingIntegration(userId)) };
  const integration = await getPrivateBlingAccountIntegration(userId, normalized);
  return {
    account: normalized,
    ...publicBlingIntegration(integration),
    companyId: integration?.companyId || "",
    companyName: integration?.companyName || "",
    hasOwnApp: Boolean(integration?.clientId && integration?.clientSecret)
  };
}

export async function saveBlingAccountIntegration(userId, account, payload = {}) {
  const normalized = normalizeBlingAccount(account);
  if (normalized === BLING_PRIMARY_ACCOUNT) return saveUserBlingIntegration(userId, payload);
  await ensureStore();
  const existing = await getPrivateBlingAccountIntegration(userId, normalized);
  const integration = {
    ...normalizeBlingIntegration(userId, payload, existing),
    account: normalized,
    companyId: String(payload.companyId ?? existing?.companyId ?? "").trim(),
    companyName: String(payload.companyName ?? existing?.companyName ?? "").trim()
  };

  if (hasPostgres()) {
    await ensureBlingAccountIntegrationsTablePg();
    await query(
      `insert into bling_account_integrations
         (user_id, account, client_id, client_secret, access_token, refresh_token, token_expires_at, company_id, company_name, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (user_id, account) do update set
         client_id = excluded.client_id,
         client_secret = excluded.client_secret,
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         token_expires_at = excluded.token_expires_at,
         company_id = excluded.company_id,
         company_name = excluded.company_name,
         updated_at = excluded.updated_at`,
      [
        integration.userId,
        integration.account,
        integration.clientId,
        integration.clientSecret,
        integration.accessToken,
        integration.refreshToken,
        integration.tokenExpiresAt,
        integration.companyId,
        integration.companyName,
        integration.updatedAt
      ]
    );
  } else {
    const db = await readDb();
    db.blingAccountIntegrations = (db.blingAccountIntegrations || []).filter((item) => !(item.userId === userId && item.account === normalized));
    db.blingAccountIntegrations.push(integration);
    await writeDb(db);
  }
  return getBlingAccountIntegration(userId, normalized);
}

export async function deleteBlingAccountIntegration(userId, account) {
  const normalized = normalizeBlingAccount(account);
  if (normalized === BLING_PRIMARY_ACCOUNT) return deleteUserBlingIntegration(userId);
  await ensureStore();
  if (hasPostgres()) {
    await ensureBlingAccountIntegrationsTablePg();
    await query("delete from bling_account_integrations where user_id = $1 and account = $2", [userId, normalized]);
    return { ok: true };
  }
  const db = await readDb();
  db.blingAccountIntegrations = (db.blingAccountIntegrations || []).filter((item) => !(item.userId === userId && item.account === normalized));
  await writeDb(db);
  return { ok: true };
}

async function getPrivateBlingAccountIntegration(userId, account) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureBlingAccountIntegrationsTablePg();
    const result = await query("select * from bling_account_integrations where user_id = $1 and account = $2 limit 1", [userId, account]);
    return result.rows[0] ? blingAccountIntegrationFromRow(result.rows[0]) : null;
  }
  const db = await readDb();
  return (db.blingAccountIntegrations || []).find((item) => item.userId === userId && item.account === account) || null;
}

let blingAccountIntegrationsTableReady = false;

async function ensureBlingAccountIntegrationsTablePg() {
  if (blingAccountIntegrationsTableReady) return;
  await query(`
    create table if not exists bling_account_integrations (
      user_id text not null references users(id) on delete cascade,
      account text not null,
      client_id text not null default '',
      client_secret text not null default '',
      access_token text not null default '',
      refresh_token text not null default '',
      token_expires_at timestamptz,
      company_id text not null default '',
      company_name text not null default '',
      updated_at timestamptz not null default now(),
      primary key (user_id, account)
    );
  `);
  blingAccountIntegrationsTableReady = true;
}

function blingAccountIntegrationFromRow(row) {
  return {
    ...blingIntegrationFromRow(row),
    account: row.account,
    companyId: row.company_id || "",
    companyName: row.company_name || ""
  };
}

async function ensureBlingSyncJobsNullableLotId() {
  if (blingSyncJobsNullableLotIdReady) return;
  await query("alter table bling_sync_jobs alter column lot_id drop not null");
  blingSyncJobsNullableLotIdReady = true;
}

export async function enqueueBlingSyncJob({
  userId,
  lotId,
  productId,
  sku,
  type = "product",
  payload = {},
  errorMessage = "",
  nextRunAt = new Date().toISOString()
}) {
  await ensureStore();
  const normalized = normalizeBlingSyncJob({ userId, lotId, productId, sku, type, payload, errorMessage, nextRunAt });
  if (!normalized.userId || !normalized.productId || !normalized.sku) throw new Error("Produto sem dados suficientes para entrar na fila do Bling.");

  if (hasPostgres()) {
    if (!normalized.lotId) await ensureBlingSyncJobsNullableLotId();
    const result = await query(
      `
        insert into bling_sync_jobs (
          id, user_id, lot_id, product_id, sku, type, status, payload, error_message, attempts, next_run_at, created_at, updated_at
        )
        values ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, 0, $9, $10, $10)
        on conflict (product_id, type) do update set
          user_id = excluded.user_id,
          lot_id = excluded.lot_id,
          sku = excluded.sku,
          status = 'pending',
          attempts = 0,
          payload = case
            when excluded.type in ('stock_entry', 'stock_exit') then
              jsonb_set(
                jsonb_set(
                  excluded.payload,
                  '{item,quantidade}',
                  to_jsonb(coalesce((bling_sync_jobs.payload #>> '{item,quantidade}')::numeric, 0) + coalesce((excluded.payload #>> '{item,quantidade}')::numeric, 0))
                ),
                '{item,qtdConferida}',
                to_jsonb(coalesce((bling_sync_jobs.payload #>> '{item,qtdConferida}')::numeric, 0) + coalesce((excluded.payload #>> '{item,qtdConferida}')::numeric, 0))
              )
            when excluded.type = 'stock_transfer' and ${startedTransferSql("bling_sync_jobs.payload")} then bling_sync_jobs.payload
            else excluded.payload
          end,
          error_message = excluded.error_message,
          next_run_at = excluded.next_run_at,
          updated_at = excluded.updated_at
        returning *
      `,
      [
        normalized.id,
        normalized.userId,
        normalized.lotId || null,
        normalized.productId,
        normalized.sku,
        normalized.type,
        normalized.payload,
        normalized.errorMessage,
        normalized.nextRunAt,
        normalized.createdAt
      ]
    );
    if (normalized.lotId) await setProductBlingAlert(normalized.userId, normalized.lotId, normalized.productId, blingQueueAlertMessage(normalized));
    return blingSyncJobFromRow(result.rows[0]);
  }

  const db = await readDb();
  db.blingSyncJobs = db.blingSyncJobs || [];
  const index = db.blingSyncJobs.findIndex((job) => job.productId === normalized.productId && job.type === normalized.type);
  if (index >= 0) {
    const payload = isStockMovementJob(normalized.type)
      ? mergeStockMovementPayload(db.blingSyncJobs[index].payload, normalized.payload)
      // transferencia pela metade: mantem a lista e o andamento, senao a fila moveria tudo de novo
      : normalized.type === "stock_transfer" && isStartedTransfer(db.blingSyncJobs[index].payload)
        ? db.blingSyncJobs[index].payload
        : normalized.payload;
    db.blingSyncJobs[index] = {
      ...db.blingSyncJobs[index],
      ...normalized,
      id: db.blingSyncJobs[index].id,
      attempts: 0,
      payload,
      status: "pending",
      updatedAt: normalized.updatedAt
    };
  } else {
    db.blingSyncJobs.push(normalized);
  }
  const product = db.products.find((item) => item.id === normalized.productId && item.lotId === normalized.lotId);
  if (product) {
    product.blingAlertMessage = blingQueueAlertMessage(normalized);
    product.blingAlertDismissed = false;
  }
  await writeDb(db);
  return db.blingSyncJobs.find((job) => job.productId === normalized.productId && job.type === normalized.type);
}

export async function ensureActiveSkuReservation({ userId, lotId, operatorUserId = null }) {
  await ensureStore();
  const operatorKey = skuReservationOperatorKey(userId, operatorUserId);
  if (hasPostgres()) return ensureActiveSkuReservationPg({ userId, lotId, operatorUserId: operatorKey });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: operatorKey });
  await writeDb(db);
  return reservation;
}

async function ensureActiveSkuReservationPg({ userId, lotId, operatorUserId }) {
  const client = await getPgPool().connect();
  try {
    await ensureSkuReservationSchema(client);
    await client.query("begin");
    const lot = await getLockedUserLotPg(client, userId, lotId);
    const reservation = await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId });
    await client.query("commit");
    return reservation;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function consumeSkuReservationForProduct({ userId, lot, operatorUserId = null, productId }) {
  const operatorKey = skuReservationOperatorKey(userId, operatorUserId);
  if (hasPostgres()) return consumeSkuReservationForProductPg({ userId, lot, operatorUserId: operatorKey, productId });

  const db = await readDb();
  const dbLot = getUserLotFromDb(db, userId, lot.id);
  if (!dbLot) throw notFound("Lote nao encontrado.");
  db.skuReservations = db.skuReservations || [];
  const reservation = ensureActiveSkuReservationInDb(db, { userId, lot: dbLot, operatorUserId: operatorKey });
  consumeSkuReservationInDb(reservation, productId);
  await writeDb(db);
  return reservation;
}

async function consumeSkuReservationForProductPg({ userId, lot, operatorUserId, productId }) {
  const client = await getPgPool().connect();
  try {
    await ensureSkuReservationSchema(client);
    await client.query("begin");
    const lockedLot = await getLockedUserLotPg(client, userId, lot.id);
    const reservation = await consumeSkuReservationInPg(client, { userId, lot: lockedLot, operatorUserId, productId });
    await client.query("commit");
    return reservation;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function getLockedUserLotPg(client, userId, lotId) {
  const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1 for update", [lotId, userId]);
  const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
  if (!lot) throw notFound("Lote nao encontrado.");
  return lot;
}

async function ensureSkuReservationSchema(client) {
  await client.query(`
    create table if not exists sku_reservations (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      lot_id text not null references lots(id) on delete cascade,
      operator_user_id text not null,
      sku text not null,
      sequence integer not null,
      status text not null default 'reserved',
      reserved_at timestamptz not null default now(),
      expires_at timestamptz not null,
      consumed_at timestamptz,
      product_id text references products(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `);
  await client.query("alter table products add column if not exists split_source_product_id text references products(id) on delete set null");
  await client.query("alter table sku_reservations add column if not exists operator_user_id text not null default ''");
  await client.query("alter table sku_reservations add column if not exists consumed_at timestamptz");
  await client.query("alter table sku_reservations add column if not exists product_id text references products(id) on delete set null");
  await client.query("create index if not exists sku_reservations_lot_status_sequence_idx on sku_reservations(lot_id, status, sequence)");
  await client.query("create index if not exists sku_reservations_operator_active_idx on sku_reservations(lot_id, operator_user_id, status)");
  await client.query("create index if not exists products_lot_split_source_idx on products(lot_id, split_source_product_id)");
}

async function expireSkuReservationsPg(client) {
  await client.query(
    `
      update sku_reservations
      set status = 'expired',
          updated_at = now()
      where status = 'reserved'
        and expires_at < now()
        and product_id is null
    `
  );
}

async function ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId }) {
  await expireSkuReservationsPg(client);
  const active = await client.query(
    `
      select *
      from sku_reservations
      where lot_id = $1
        and operator_user_id = $2
        and status = 'reserved'
        and expires_at >= now()
      order by reserved_at asc
      limit 1
    `,
    [lot.id, operatorUserId]
  );
  if (active.rows[0]) return skuReservationFromRow(active.rows[0]);

  const available = await client.query(
    `
      select *
      from sku_reservations
      where lot_id = $1
        and status = 'expired'
        and product_id is null
      order by sequence asc
      limit 1
      for update
    `,
    [lot.id]
  );
  const now = new Date().toISOString();
  if (available.rows[0]) {
    const updated = await client.query(
      `
        update sku_reservations
        set user_id = $2,
            operator_user_id = $3,
            status = 'reserved',
            reserved_at = $4,
            expires_at = $5,
            consumed_at = null,
            product_id = null,
            updated_at = $4
        where id = $1
        returning *
      `,
      [available.rows[0].id, userId, operatorUserId, now, endOfTodayIso()]
    );
    return skuReservationFromRow(updated.rows[0]);
  }

  const sequence = Number(lot.proximoSequencialSku || 1);
  const reservation = buildSkuReservation({ userId, lot, operatorUserId, sequence });
  const inserted = await client.query(
    `
      insert into sku_reservations (
        id, user_id, lot_id, operator_user_id, sku, sequence, status, reserved_at, expires_at, consumed_at, product_id, created_at, updated_at
      )
      values ($1, $2, $3, $4, $5, $6, 'reserved', $7, $8, null, null, $9, $9)
      returning *
    `,
    [reservation.id, userId, lot.id, operatorUserId, reservation.sku, reservation.sequence, reservation.reservedAt, reservation.expiresAt, reservation.createdAt]
  );
  await client.query("update lots set proximo_sequencial_sku = proximo_sequencial_sku + 1 where id = $1", [lot.id]);
  lot.proximoSequencialSku = sequence + 1;
  return skuReservationFromRow(inserted.rows[0]);
}

async function consumeSkuReservationInPg(client, { userId, lot, operatorUserId, productId }) {
  const reservation = await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId });
  const now = new Date().toISOString();
  const result = await client.query(
    `
      update sku_reservations
      set status = 'consumed',
          consumed_at = $2,
          product_id = $3,
          updated_at = $2
      where id = $1
      returning *
    `,
    [reservation.id, now, productId]
  );
  return skuReservationFromRow(result.rows[0]);
}

export async function listDueBlingSyncJobs({ limit = 25 } = {}) {
  await ensureStore();
  const now = new Date().toISOString();
  if (hasPostgres()) {
    const result = await query(
      `
        select *
        from bling_sync_jobs
        where status in ('pending', 'failed', 'wms_pending', 'wms_failed')
          and next_run_at <= $1
        order by
          case when status in ('pending', 'wms_pending') then 0 else 1 end asc,
          case type
            when 'wms_inventory_entry' then -1
            when 'product' then 0
            when 'product_delete' then 1
            else 2
          end asc,
          next_run_at asc,
          created_at asc
        limit $2
      `,
      [now, limit]
    );
    return result.rows.map(blingSyncJobFromRow);
  }

  const db = await readDb();
  return (db.blingSyncJobs || [])
    .filter((job) => ["pending", "failed", "wms_pending", "wms_failed"].includes(job.status) && String(job.nextRunAt || "") <= now)
    .sort(
      (a, b) =>
        blingSyncJobQueuePriority(a) - blingSyncJobQueuePriority(b) ||
        String(a.nextRunAt || "").localeCompare(String(b.nextRunAt || "")) ||
        String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
    )
    .slice(0, limit);
}

export async function markBlingSyncJobSucceeded(jobId, { processedPayload = null } = {}) {
  await ensureStore();
  // Bipagens novas do mesmo produto sao somadas no job enquanto ele roda; desconta so o que ja foi lancado.
  const processed = stockMovementProcessedQuantities(processedPayload);
  if (hasPostgres()) {
    if (!processed) {
      const result = await query("delete from bling_sync_jobs where id = $1 returning *", [jobId]);
      return finishDeletedBlingSyncJobPg(result.rows[0] && blingSyncJobFromRow(result.rows[0]));
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const now = new Date().toISOString();
      const kept = await query(
        `
          update bling_sync_jobs
          set payload = jsonb_set(
                jsonb_set(
                  payload,
                  '{item,quantidade}',
                  to_jsonb(coalesce((payload #>> '{item,quantidade}')::numeric, 0) - $2)
                ),
                '{item,qtdConferida}',
                to_jsonb(greatest(coalesce((payload #>> '{item,qtdConferida}')::numeric, 0) - $3, 0))
              ),
              status = 'pending',
              attempts = 0,
              error_message = '',
              next_run_at = $4,
              updated_at = $4
          where id = $1
            and coalesce((payload #>> '{item,quantidade}')::numeric, 0) > $2
          returning *
        `,
        [jobId, processed.quantidade, processed.qtdConferida, now]
      );
      if (kept.rows.length) return { ok: true, job: blingSyncJobFromRow(kept.rows[0]), remaining: true };
      const deleted = await query(
        "delete from bling_sync_jobs where id = $1 and coalesce((payload #>> '{item,quantidade}')::numeric, 0) <= $2 returning *",
        [jobId, processed.quantidade]
      );
      if (deleted.rows.length) return finishDeletedBlingSyncJobPg(blingSyncJobFromRow(deleted.rows[0]));
      const exists = await query("select 1 from bling_sync_jobs where id = $1 limit 1", [jobId]);
      if (!exists.rows.length) return { ok: true, job: null };
    }
    return { ok: true, job: null, remaining: true };
  }

  const db = await readDb();
  const current = (db.blingSyncJobs || []).find((item) => item.id === jobId) || null;
  const currentQuantity = Number(current?.payload?.item?.quantidade || 0);
  if (current && processed && currentQuantity > processed.quantidade) {
    const item = current.payload.item;
    const now = new Date().toISOString();
    current.payload = {
      ...current.payload,
      item: {
        ...item,
        quantidade: currentQuantity - processed.quantidade,
        qtdConferida: Math.max(0, Number(item.qtdConferida || 0) - processed.qtdConferida)
      }
    };
    Object.assign(current, { status: "pending", attempts: 0, errorMessage: "", nextRunAt: now, updatedAt: now });
    await writeDb(db);
    return { ok: true, job: current, remaining: true };
  }

  const job = current;
  db.blingSyncJobs = (db.blingSyncJobs || []).filter((item) => item.id !== jobId);
  if (job) {
    const hasRemaining = (db.blingSyncJobs || []).some((item) => item.productId === job.productId && ["pending", "failed", "stopped"].includes(item.status));
    const product = db.products.find((item) => item.id === job.productId && item.lotId === job.lotId);
    if (!hasRemaining && product && isBlingQueueAlert(product.blingAlertMessage)) {
      product.blingAlertMessage = "";
      product.blingAlertDismissed = false;
    }
  }
  await writeDb(db);
  return { ok: true, job };
}

function stockMovementProcessedQuantities(payload) {
  const item = payload?.item;
  if (!item) return null;
  return {
    quantidade: Number(item.quantidade ?? 1) || 0,
    qtdConferida: Number(item.qtdConferida ?? 1) || 0
  };
}

async function finishDeletedBlingSyncJobPg(job) {
  if (job) {
    const remaining = await query(
      "select 1 from bling_sync_jobs where product_id = $1 and status in ('pending', 'failed', 'stopped') limit 1",
      [job.productId]
    );
    if (!remaining.rows.length && job.lotId) await clearProductBlingQueueAlert(job.userId, job.lotId, job.productId);
  }
  return { ok: true, job };
}

// So a conta principal usa a fila geral; as entradas do WMS voltam quando a conta delas reconecta.
export async function resumeUserBlingSyncJobs(userId, { account = BLING_PRIMARY_ACCOUNT } = {}) {
  await ensureStore();
  const now = new Date().toISOString();
  const statuses = account === BLING_PRIMARY_ACCOUNT ? ["pending", "failed", "stopped"] : [];
  if (hasPostgres()) {
    const result = await query(
      `
        update bling_sync_jobs
        set attempts = case when status in ('stopped', 'wms_stopped') then 0 else attempts end,
            status = case when status = 'wms_stopped' then 'wms_pending' else 'pending' end,
            next_run_at = $2,
            updated_at = $2
        where user_id = $1
          and (status = any($3::text[]) or (status = 'wms_stopped' and coalesce(payload->>'account', $5) = $4))
        returning id
      `,
      [userId, now, statuses, account, BLING_PRIMARY_ACCOUNT]
    );
    return { resumed: result.rows.length };
  }
  const db = await readDb();
  const jobs = (db.blingSyncJobs || []).filter((job) => job.userId === userId && (
    statuses.includes(job.status) || (job.status === "wms_stopped" && (job.payload?.account || BLING_PRIMARY_ACCOUNT) === account)
  ));
  for (const job of jobs) {
    if (["stopped", "wms_stopped"].includes(job.status)) job.attempts = 0;
    job.status = job.status === "wms_stopped" ? "wms_pending" : "pending";
    job.nextRunAt = now;
    job.updatedAt = now;
  }
  await writeDb(db);
  return { resumed: jobs.length };
}

// Andamento de uma transferencia da fila, gravado antes de cada movimento no Bling (ver syncBlingStockTransfers).
export async function saveStockTransferProgress(jobId, progresso) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      `update bling_sync_jobs set payload = jsonb_set(payload, '{progresso}', $2::jsonb), updated_at = now()
       where id = $1 and type = 'stock_transfer' returning id`,
      [jobId, JSON.stringify(progresso)]
    );
    if (!result.rows.length) throw new Error("Transferencia nao encontrada na fila do Bling.");
    return;
  }
  const db = await readDb();
  const job = (db.blingSyncJobs || []).find((item) => item.id === jobId && item.type === "stock_transfer");
  if (!job) throw new Error("Transferencia nao encontrada na fila do Bling.");
  job.payload = { ...job.payload, progresso };
  job.updatedAt = new Date().toISOString();
  await writeDb(db);
}

// Existe na fila um envio deste agrupamento que ja comecou a mover estoque no Bling?
export async function hasStartedStockTransfer(transferLotId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      `select 1 from bling_sync_jobs where type = 'stock_transfer' and payload->>'transferLotId' = $1 and ${startedTransferSql("payload")} limit 1`,
      [transferLotId]
    );
    return result.rows.length > 0;
  }
  const db = await readDb();
  return (db.blingSyncJobs || []).some((job) => job.type === "stock_transfer" && job.payload?.transferLotId === transferLotId && isStartedTransfer(job.payload));
}

// Ja mexeu no estoque (ou pode ter mexido, quando ficou "enviando" sem resposta).
function isStartedTransfer(payload = {}) {
  return Number(payload?.progresso?.feitos || 0) > 0 || Boolean(payload?.progresso?.enviando);
}

function startedTransferSql(payload) {
  return `(coalesce((${payload} #>> '{progresso,feitos}')::int, 0) > 0 or coalesce((${payload} #>> '{progresso,enviando}')::boolean, false))`;
}

// stop: para o item na primeira falha (movimento sem confirmacao precisa de conferencia, nao de nova tentativa).
export async function markBlingSyncJobFailed(jobId, errorMessage = "", { stop = false } = {}) {
  await ensureStore();
  const now = new Date();
  if (hasPostgres()) {
    const current = await query("select * from bling_sync_jobs where id = $1 limit 1", [jobId]);
    const job = current.rows[0] && blingSyncJobFromRow(current.rows[0]);
    if (!job) return { ok: false };
    const failure = blingJobFailure(job.attempts, errorMessage, now);
    const result = await query(
      `
        update bling_sync_jobs
        set status = $6,
            attempts = $2,
            error_message = $3,
            next_run_at = $4,
            updated_at = $5
        where id = $1
        returning *
      `,
      [jobId, failure.attempts, String(errorMessage || "").slice(0, 500), failure.nextRunAt, now.toISOString(), stop || failure.stopped ? "stopped" : "failed"]
    );
    const updated = blingSyncJobFromRow(result.rows[0]);
    if (updated.lotId) await setProductBlingAlert(updated.userId, updated.lotId, updated.productId, blingQueueAlertMessage(updated));
    return { ok: true, job: updated };
  }

  const db = await readDb();
  const job = (db.blingSyncJobs || []).find((item) => item.id === jobId);
  if (!job) return { ok: false };
  const failure = blingJobFailure(job.attempts, errorMessage, now);
  job.status = stop || failure.stopped ? "stopped" : "failed";
  job.attempts = failure.attempts;
  job.errorMessage = String(errorMessage || "").slice(0, 500);
  job.nextRunAt = failure.nextRunAt;
  job.updatedAt = now.toISOString();
  const product = db.products.find((item) => item.id === job.productId && item.lotId === job.lotId);
  if (product) {
    product.blingAlertMessage = blingQueueAlertMessage(job);
    product.blingAlertDismissed = false;
  }
  await writeDb(db);
  return { ok: true, job };
}

export async function transitionWmsBlingEntry(job, status, errorMessage = "") {
  await ensureStore();
  const now = new Date();
  const failure = status === "failed" ? blingJobFailure(job.attempts, errorMessage, now) : null;
  const { attempts, nextRunAt } = failure || job;
  const updated = { status: failure ? (failure.stopped ? "wms_stopped" : "wms_failed") : status, attempts, nextRunAt, updatedAt: now.toISOString(), errorMessage: errorMessage.slice(0, 500) };
  if (hasPostgres()) {
    const result = await query(
      `update bling_sync_jobs set status = $4, attempts = $5, next_run_at = $6, updated_at = $7, error_message = $8
       where id = $1 and type = 'wms_inventory_entry' and status = $2 and updated_at = $3
       returning *`,
      [job.id, job.status, job.updatedAt, updated.status, attempts, nextRunAt, updated.updatedAt, updated.errorMessage]
    );
    return result.rows[0] ? blingSyncJobFromRow(result.rows[0]) : null;
  }
  return serializeLocalWmsWrite(async () => {
    const db = await readDb();
    const current = db.blingSyncJobs.find((row) => row.id === job.id && row.type === WMS_BLING_ENTRY_JOB);
    if (!current || current.status !== job.status || current.updatedAt !== job.updatedAt) return null;
    Object.assign(current, updated);
    await writeDb(db);
    return current;
  });
}

export async function getBlingAppConfig() {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("select value from app_settings where key = $1 limit 1", ["bling_app_config"]);
    return normalizeBlingAppConfig(result.rows[0]?.value || {});
  }

  const db = await readDb();
  return normalizeBlingAppConfig(db.appSettings?.blingAppConfig || {});
}

export async function saveBlingAppConfig(payload = {}) {
  await ensureStore();
  const appConfig = normalizeBlingAppConfig(payload);
  if (!appConfig.clientId || !appConfig.clientSecret) throw new Error("Informe Client ID e Client Secret do Bling.");

  if (hasPostgres()) {
    await query(
      `
        insert into app_settings (key, value, updated_at)
        values ($1, $2, $3)
        on conflict (key) do update set
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
      ["bling_app_config", appConfig, new Date().toISOString()]
    );
    return publicBlingAppConfig(appConfig);
  }

  const db = await readDb();
  db.appSettings = db.appSettings || {};
  db.appSettings.blingAppConfig = appConfig;
  await writeDb(db);
  return publicBlingAppConfig(appConfig);
}

export async function replaceCatalogProducts(products) {
  await ensureStore();
  const now = new Date().toISOString();
  const normalized = normalizeCatalogProducts(products, now);

  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      await client.query("delete from catalog_products");
      await insertCatalogProductRows(client, normalized);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return { count: normalized.length };
  }

  const db = await readDb();
  db.catalogProducts = normalized;
  await writeDb(db);
  return { count: normalized.length };
}

export async function getUserLotSummaries(userId) {
  await ensureStore();
  if (hasPostgres()) {
    return getUserLotSummariesPg(userId);
  }

  const db = await readDb();
  return db.lots
    .filter((lot) => lot.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((lot) => summarizeLot(db, lot));
}

async function getUserLotSummariesPg(userId) {
  const [lotsResult, rzResult] = await Promise.all([
    query(
      `
        select
          l.*,
          count(distinct p.id)::int as total_products,
          count(distinct p.id) filter (where p.origem = any($2::text[]))::int as total_excess_external
        from lots l
        left join products p on p.lot_id = l.id
        where l.user_id = $1
        group by l.id
        order by l.created_at desc
      `,
      [userId, EXCESS_EXPORT_ORIGINS]
    ),
    query(
      `
        with item_totals as (
          select
            ri.lot_id,
            ri.codigo_rz,
            ri.product_id,
            bool_or(ri.tipo_item = 'excedente_externo') as is_external_excess,
            sum(ri.qtd_esperada)::numeric as expected,
            sum(ri.qtd_conferida)::numeric as checked
          from rz_items ri
          join lots l on l.id = ri.lot_id
          where l.user_id = $1
          group by ri.lot_id, ri.codigo_rz, ri.product_id
        )
        select
          it.lot_id,
          it.codigo_rz,
          coalesce(sum(it.expected), 0)::numeric as expected,
          coalesce(sum(it.checked), 0)::numeric as checked,
          coalesce(sum(it.expected * coalesce(p.valor_unit, 0)), 0)::numeric as expected_value,
          coalesce(sum(case when it.is_external_excess then 0 else least(it.checked, it.expected) * coalesce(p.valor_unit, 0) end), 0)::numeric as checked_value,
          coalesce(sum(greatest(0, it.expected - it.checked)), 0)::numeric as missing,
          coalesce(sum(case when it.is_external_excess then it.checked else greatest(0, it.checked - it.expected) end), 0)::numeric as excess,
          coalesce(sum(greatest(0, it.expected - it.checked) * coalesce(p.valor_unit, 0)), 0)::numeric as missing_value,
          coalesce(sum((case when it.is_external_excess then it.checked else greatest(0, it.checked - it.expected) end) * coalesce(p.valor_unit, 0)), 0)::numeric as excess_value
        from item_totals it
        left join products p on p.id = it.product_id
        group by it.lot_id, it.codigo_rz
        order by it.codigo_rz asc
      `,
      [userId]
    )
  ]);

  const rzsByLot = new Map();
  for (const row of rzResult.rows) {
    const expected = num(row.expected);
    const checked = num(row.checked);
    const expectedValue = num(row.expected_value);
    const checkedValue = num(row.checked_value);
    const rz = {
      codigoRz: row.codigo_rz,
      expected,
      checked,
      qtyPercent: percent(checked, expected),
      expectedValue: roundMoney(expectedValue),
      checkedValue: roundMoney(checkedValue),
      valuePercent: percent(checkedValue, expectedValue),
      missing: num(row.missing),
      excess: num(row.excess),
      missingValue: roundMoney(num(row.missing_value)),
      excessValue: roundMoney(num(row.excess_value))
    };
    const rzs = rzsByLot.get(row.lot_id) || [];
    rzs.push(rz);
    rzsByLot.set(row.lot_id, rzs);
  }

  return lotsResult.rows.map((row) => {
    const lot = lotFromRow(row);
    const rzs = rzsByLot.get(lot.id) || [];
    const expectedQty = rzs.reduce((sum, rz) => sum + rz.expected, 0);
    const checkedQty = rzs.reduce((sum, rz) => sum + rz.checked, 0);
    const expectedValue = rzs.reduce((sum, rz) => sum + rz.expectedValue, 0);
    const checkedValue = rzs.reduce((sum, rz) => sum + rz.checkedValue, 0);
    const excessValue = rzs.reduce((sum, rz) => sum + rz.excessValue, 0);
    return {
      ...lot,
      totalProducts: Number(row.total_products || 0),
      totalItems: expectedQty,
      totalExcessExternal: Number(row.total_excess_external || 0),
      progress: {
        expectedQty,
        checkedQty,
        qtyPercent: percent(checkedQty, expectedQty),
        expectedValue: roundMoney(expectedValue),
        checkedValue: roundMoney(checkedValue),
        excessValue: roundMoney(excessValue),
        checkedPlusExcessValue: roundMoney(checkedValue + excessValue),
        valuePercent: percent(checkedValue, expectedValue)
      },
      rzs
    };
  });
}

function percent(value, total) {
  if (!total) return 0;
  return Math.round((Number(value || 0) / Number(total || 0)) * 100);
}

export async function createLotFromImport({ userId, originalName, auctionPercent, fornecedor, skuPrefix, imported, averageCost = 0, costMode = "fixed", costPercent = 0, ocultoOperadores = false, recusarRepetido = false }) {
  await ensureStore();
  const tipoCusto = costMode === "variable" ? "variable" : "fixed";
  const lot = {
    id: randomUUID(),
    userId,
    nomeArquivo: originalName,
    percentualArremate: auctionPercent,
    custoMedioUnitario: tipoCusto === "fixed" ? roundMoney(Number(averageCost || 0)) : 0,
    tipoCusto,
    percentualCusto: tipoCusto === "variable" ? roundMoney(Number(costPercent || 0)) : 0,
    fornecedor,
    prefixoSku: skuPrefix,
    proximoSequencialSku: imported.nextSequence,
    noSheetSuggestions: normalizeNoSheetSuggestions(imported.suggestions || []),
    ocultoOperadores: Boolean(ocultoOperadores),
    createdAt: new Date().toISOString()
  };

  const products = imported.products.map((product) => ({ ...product, lotId: lot.id }));
  const rzItems = imported.items.map((item) => {
    const product = products.find((candidate) => candidate.id === item.productTempId);
    const { productTempId, ...cleanItem } = item;
    return { ...cleanItem, lotId: lot.id, productId: product.id };
  });

  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      if (recusarRepetido) {
        // Trava por conta: dois envios ao mesmo tempo nao passam juntos pela checagem.
        await client.query("select pg_advisory_xact_lock(hashtext($1))", [`lote-agente:${userId}`]);
        const existing = await client.query("select nome_arquivo, prefixo_sku from lots where user_id = $1", [userId]);
        assertLotNotRepeated(lot, existing.rows.map((row) => ({ nomeArquivo: row.nome_arquivo, prefixoSku: row.prefixo_sku })));
      }
      await insertLotRows(client, { lots: [lot], products, rzItems });
      if (lot.ocultoOperadores) await client.query("update lots set oculto_operadores = true where id = $1", [lot.id]);
      for (const product of products) {
        await mergePendingCatalogRequestPg(client, await buildLotCatalogRequestPg(client, { userId, lot, product }));
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return summarizeLot({ ...emptyDb(), lots: [lot], products, rzItems }, lot);
  }

  const db = await readDb();
  if (recusarRepetido) assertLotNotRepeated(lot, db.lots.filter((item) => item.userId === userId));
  db.lots.push(lot);
  db.products.push(...products);
  db.rzItems.push(...rzItems);
  for (const product of products) {
    mergePendingCatalogRequest(db.catalogRequests, buildLotCatalogRequest(db, { userId, lot, product }));
  }
  await writeDb(db);
  return summarizeLot(db, lot);
}

function assertLotNotRepeated(lot, existingLots) {
  const name = (value) => String(value || "").trim().replace(/\.xlsx?$/i, "").replace(/\s+/g, " ").toLowerCase();
  const prefix = (value) => String(value || "").trim().toUpperCase();
  const repeated = existingLots.find((item) => prefix(item.prefixoSku) === prefix(lot.prefixoSku) || name(item.nomeArquivo) === name(lot.nomeArquivo));
  if (!repeated) return;
  const error = new Error(`Ja existe o lote "${repeated.nomeArquivo}" (prefixo ${repeated.prefixoSku}). Nada foi lancado.`);
  error.status = 409;
  error.code = "LOTE_REPETIDO";
  throw error;
}

export async function addImportedRzsToLot({ userId, lotId, imported }) {
  await ensureStore();
  if (!imported?.products?.length) throw new Error("Nenhum item com Codigo ML, Pallet e quantidade foi encontrado na planilha.");

  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1 for update", [lotId, userId]);
      if (!lotResult.rows.length) throw notFound("Lote nao encontrado.");
      const lot = lotFromRow(lotResult.rows[0]);
      const existingProducts = (await client.query("select * from products where lot_id = $1 for update", [lot.id])).rows.map(productFromRow);
      const existingItems = (await client.query("select * from rz_items where lot_id = $1", [lot.id])).rows.map(rzItemFromRow);
      const prepared = prepareImportedRzsForLot({ lot, existingProducts, existingItems, imported });

      await insertLotRows(client, { products: prepared.productsToInsert, rzItems: prepared.rzItemsToInsert });
      for (const update of prepared.productQuantityUpdates) {
        await client.query("update products set qtd_total = qtd_total + $1 where id = $2", [update.quantity, update.productId]);
      }
      await client.query("update lots set proximo_sequencial_sku = $2 where id = $1", [lot.id, prepared.nextSequence]);
      for (const product of prepared.productsToInsert) {
        await mergePendingCatalogRequestPg(client, await buildLotCatalogRequestPg(client, { userId, lot, product }));
      }
      await client.query("commit");
      return await getUserLotDetail(userId, lot.id);
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const existingProducts = db.products.filter((product) => product.lotId === lot.id);
  const existingItems = db.rzItems.filter((item) => item.lotId === lot.id);
  const prepared = prepareImportedRzsForLot({ lot, existingProducts, existingItems, imported });

  db.products.push(...prepared.productsToInsert);
  db.rzItems.push(...prepared.rzItemsToInsert);
  for (const update of prepared.productQuantityUpdates) {
    const product = db.products.find((item) => item.id === update.productId);
    if (product) product.qtdTotal = requiredInt(product.qtdTotal) + update.quantity;
  }
  lot.proximoSequencialSku = prepared.nextSequence;
  for (const product of prepared.productsToInsert) {
    mergePendingCatalogRequest(db.catalogRequests, buildLotCatalogRequest(db, { userId, lot, product }));
  }
  await writeDb(db);
  return getUserLotDetail(userId, lot.id);
}

export async function createDiverseLot({ userId, name, fornecedor, skuPrefix, startSequence, averageCost, costMode = "fixed", costPercent = 0, suggestions = [] }) {
  await ensureStore();
  const sequence = normalizeStartSequence(startSequence);
  const tipoCusto = costMode === "variable" ? "variable" : "fixed";
  const percentualCusto = tipoCusto === "variable" ? roundMoney(Number(costPercent || 0)) : 0;
  const custoMedioUnitario = tipoCusto === "fixed" ? roundMoney(Number(averageCost || 0)) : 0;
  if (tipoCusto === "fixed" && (!Number.isFinite(custoMedioUnitario) || custoMedioUnitario <= 0)) {
    throw new Error("Informe o custo medio por unidade para criar lote sem planilha.");
  }
  if (tipoCusto === "variable" && (!Number.isFinite(percentualCusto) || percentualCusto <= 0)) {
    throw new Error("Informe o percentual do custo variavel para criar lote sem planilha.");
  }
  const lot = {
    id: randomUUID(),
    userId,
    nomeArquivo: name,
    percentualArremate: 0,
    custoMedioUnitario,
    tipoCusto,
    percentualCusto,
    fornecedor,
    prefixoSku: skuPrefix,
    proximoSequencialSku: sequence,
    noSheetSuggestions: normalizeNoSheetSuggestions(suggestions),
    createdAt: new Date().toISOString()
  };

  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      await insertLotRows(client, { lots: [lot] });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return summarizeLot({ ...emptyDb(), lots: [lot] }, lot, true);
  }

  const db = await readDb();
  db.lots.push(lot);
  await writeDb(db);
  return summarizeLot(db, lot, true);
}

export async function updateNoSheetSuggestions({ userId, lotId, suggestions }) {
  await ensureStore();
  const normalized = normalizeNoSheetSuggestions(suggestions);
  if (hasPostgres()) {
    const result = await query(
      "update lots set no_sheet_suggestions = $3 where id = $1 and user_id = $2 returning *",
      [lotId, userId, JSON.stringify(normalized)]
    );
    if (!result.rows.length) throw notFound("Lote nao encontrado.");
    return { lot: await getUserLotDetail(userId, lotId), suggestions: normalized };
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  lot.noSheetSuggestions = normalized;
  await writeDb(db);
  return { lot: summarizeLot(db, lot, true), suggestions: normalized };
}

export async function suggestNoSheetProducts({ userId, lotId, query: search }) {
  await ensureStore();
  const term = normalizeSearchText(search);
  const terms = normalizeSearchTerms(search);
  if (term.length < 2 || !terms.length) return { suggestions: [], source: "empty" };

  const lot = await getUserLotDetail(userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");

  const lotSuggestions = (lot.noSheetSuggestions || [])
    .filter((suggestion) => searchTermsMatch(suggestion.descricao, search))
    .slice(0, 12)
    .map((suggestion) => ({ ...suggestion, source: "lista_lote" }));
  if (lotSuggestions.length) return { suggestions: lotSuggestions, source: "lista_lote" };

  if (hasPostgres()) {
    const params = [userId, lotId];
    const termWhere = sqlAllTermsCondition("lower(p.descricao)", search, params);
    const result = await query(
      `
        select distinct on (upper(trim(p.codigo_ml))) p.*
        from products p
        join lots l on l.id = p.lot_id
        where l.user_id = $1
          and l.id <> $2
          and ${termWhere}
        order by upper(trim(p.codigo_ml)), p.created_at desc
        limit 12
      `,
      params
    );
    return { suggestions: result.rows.map((row) => productSuggestionFromProduct(productFromRow(row))), source: "historico" };
  }

  const db = await readDb();
  const userLotIds = new Set(db.lots.filter((candidate) => candidate.userId === userId && candidate.id !== lotId).map((candidate) => candidate.id));
  const byCode = new Map();
  for (const product of db.products || []) {
    if (!userLotIds.has(product.lotId)) continue;
    if (!searchTermsMatch(product.descricao, search)) continue;
    const key = normalizeCode(product.codigoMl);
    const current = byCode.get(key);
    if (!current || String(product.createdAt || "").localeCompare(String(current.createdAt || "")) > 0) byCode.set(key, product);
  }
  return {
    suggestions: [...byCode.values()]
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, 12)
      .map(productSuggestionFromProduct),
    source: "historico"
  };
}

export async function getUserLotDetail(userId, lotId) {
  await ensureStore();
  if (hasPostgres()) {
    const db = await readPgUserLotsDb(userId, { lotId });
    const lot = db.lots[0];
    return lot ? summarizeLot(db, lot, true) : null;
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  return lot ? summarizeLot(db, lot, true) : null;
}

// ---- Pallet fechado (bipagem sem planilha) ----
// Fechar grava quem e quando; o pallet fechado nao aceita mais bipagem ate o dono/admin reabrir.
// A tabela nasce no primeiro uso (nao depende do PG_AUTO_MIGRATE).
let palletClosuresTableReady = null;

function ensurePalletClosuresTablePg() {
  if (!palletClosuresTableReady) {
    palletClosuresTableReady = query(`
      create table if not exists pallet_closures (
        lot_id text not null,
        codigo_rz text not null,
        closed_at timestamptz not null default now(),
        closed_by_user_id text,
        closed_by_name text not null default '',
        primary key (lot_id, codigo_rz)
      )
    `).catch((error) => {
      palletClosuresTableReady = null;
      throw error;
    });
  }
  return palletClosuresTableReady;
}

function palletClosureFromRow(row) {
  if (!row) return null;
  return {
    lotId: row.lot_id,
    codigoRz: row.codigo_rz,
    closedAt: row.closed_at instanceof Date ? row.closed_at.toISOString() : row.closed_at,
    closedByUserId: row.closed_by_user_id || null,
    closedByName: row.closed_by_name || ""
  };
}

export async function listPalletClosures(lotId) {
  await ensureStore();
  if (hasPostgres()) {
    await ensurePalletClosuresTablePg();
    const result = await query("select * from pallet_closures where lot_id = $1 order by codigo_rz", [String(lotId)]);
    return result.rows.map(palletClosureFromRow);
  }
  const db = await readDb();
  return (db.palletClosures || []).filter((closure) => closure.lotId === String(lotId));
}

export async function getPalletClosure(lotId, codigoRz) {
  const code = normalizeCode(codigoRz);
  if (!code) return null;
  await ensureStore();
  if (hasPostgres()) {
    await ensurePalletClosuresTablePg();
    const result = await query("select * from pallet_closures where lot_id = $1 and codigo_rz = $2", [String(lotId), code]);
    return palletClosureFromRow(result.rows[0]);
  }
  const db = await readDb();
  return (db.palletClosures || []).find((closure) => closure.lotId === String(lotId) && closure.codigoRz === code) || null;
}

// Fechar de novo um pallet ja fechado mantem o primeiro registro.
export async function closePallet({ lotId, codigoRz, userId = null, userName = "" }) {
  const code = normalizeCode(codigoRz);
  if (!code) throw new Error("Informe o Pallet.");
  await ensureStore();
  if (hasPostgres()) {
    await ensurePalletClosuresTablePg();
    await query(
      `insert into pallet_closures (lot_id, codigo_rz, closed_at, closed_by_user_id, closed_by_name)
       values ($1, $2, now(), $3, $4)
       on conflict (lot_id, codigo_rz) do nothing`,
      [String(lotId), code, userId, String(userName || "")]
    );
    return getPalletClosure(lotId, code);
  }
  const db = await readDb();
  db.palletClosures ||= [];
  let closure = db.palletClosures.find((item) => item.lotId === String(lotId) && item.codigoRz === code);
  if (!closure) {
    closure = { lotId: String(lotId), codigoRz: code, closedAt: new Date().toISOString(), closedByUserId: userId, closedByName: String(userName || "") };
    db.palletClosures.push(closure);
    await writeDb(db);
  }
  return closure;
}

export async function reopenPallet({ lotId, codigoRz }) {
  const code = normalizeCode(codigoRz);
  if (!code) throw new Error("Informe o Pallet.");
  await ensureStore();
  if (hasPostgres()) {
    await ensurePalletClosuresTablePg();
    const result = await query("delete from pallet_closures where lot_id = $1 and codigo_rz = $2", [String(lotId), code]);
    return result.rowCount > 0;
  }
  const db = await readDb();
  const before = (db.palletClosures || []).length;
  db.palletClosures = (db.palletClosures || []).filter((item) => !(item.lotId === String(lotId) && item.codigoRz === code));
  if (db.palletClosures.length === before) return false;
  await writeDb(db);
  return true;
}

async function getUserLotRzDetail(userId, lotId, codigoRz) {
  if (hasPostgres()) {
    const db = await readPgUserLotsDb(userId, { lotId, codigoRz });
    const lot = db.lots[0];
    return lot ? summarizeLot(db, lot, true) : null;
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) return null;
  return summarizeLot(scopeDbToLotRz(db, lot.id, codigoRz), lot, true);
}

function scopeDbToLotRz(db, lotId, codigoRz) {
  const rzItems = (db.rzItems || []).filter((item) => item.lotId === lotId && item.codigoRz === codigoRz);
  const productIds = new Set(rzItems.map((item) => item.productId));
  return {
    ...db,
    products: (db.products || []).filter((product) => product.lotId === lotId && productIds.has(product.id)),
    rzItems,
    scans: (db.scans || []).filter((scan) => scan.lotId === lotId && scan.codigoRz === codigoRz)
  };
}

export async function updateLotProduct({ userId, lotId, productId, payload }) {
  await ensureStore();
  const normalized = normalizeEditableProduct(payload);
  if (hasPostgres()) {
    const result = await query(
      `
        update products
        set codigo_ml = $4,
            descricao = $5,
            valor_unit = $6,
            preco_custo = $7,
            ncm = $8,
            ean = $9,
            data_validade = $10,
            link = $11,
            foto = $12,
            altura_caixa = $13,
            largura_caixa = $14,
            comprimento_caixa = $15,
            peso_caixa = $16,
            localizacao_estoque = $17,
            categoria = $18,
            subcategoria = $19,
            bling_alert_message = case
              when coalesce(ncm, '') <> $8 or coalesce(ean, '') <> $9 then ''
              else bling_alert_message
            end,
            bling_alert_dismissed = case
              when coalesce(ncm, '') <> $8 or coalesce(ean, '') <> $9 then false
              else bling_alert_dismissed
            end
        where id = $1
          and lot_id = $2
          and exists (select 1 from lots where id = $2 and user_id = $3)
        returning *
      `,
      [
        productId,
        lotId,
        userId,
        normalized.codigoMl,
        normalized.descricao,
        normalized.valorUnit,
        normalized.precoCusto,
        normalized.ncm,
        normalized.ean,
        normalized.dataValidade,
        normalized.link,
        normalized.foto,
        normalized.alturaCaixa || null,
        normalized.larguraCaixa || null,
        normalized.comprimentoCaixa || null,
        normalized.pesoCaixa || null,
        normalized.localizacaoEstoque,
        normalized.categoria,
        normalized.subcategoria
      ]
    );
    if (!result.rows.length) throw notFound("Produto nao encontrado neste lote.");
    await query(
      `
        update rz_items
        set valor_total = round((qtd_esperada * $3::numeric)::numeric, 2)
        where lot_id = $1
          and product_id = $2
      `,
      [lotId, productId, normalized.valorUnit]
    );
    return { product: productFromRow(result.rows[0]), lot: await getUserLotDetail(userId, lotId) };
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const product = db.products.find((item) => item.id === productId && item.lotId === lot.id);
  if (!product) throw notFound("Produto nao encontrado neste lote.");
  const clearedAlert = product.ncm !== normalized.ncm || product.ean !== normalized.ean;
  Object.assign(product, normalized);
  if (clearedAlert) {
    product.blingAlertMessage = "";
    product.blingAlertDismissed = false;
  }
  for (const item of db.rzItems || []) {
    if (item.lotId === lot.id && item.productId === product.id) {
      item.valorTotal = roundMoney(Number(item.qtdEsperada || 0) * Number(product.valorUnit || 0));
    }
  }
  await writeDb(db);
  return { product, lot: summarizeLot(db, lot, true) };
}

export async function updateLotProductBlingAlerts({ userId, lotId, syncResult }) {
  const alertsBySku = collectBlingAlertsBySku(syncResult);
  if (!alertsBySku.size) return null;

  await ensureStore();
  if (hasPostgres()) {
    for (const [sku, message] of alertsBySku) {
      await query(
        `
          update products
          set bling_alert_message = $4
          where lot_id = $1
            and upper(trim(sku)) = upper(trim($2))
            and exists (select 1 from lots where id = $1 and user_id = $3)
        `,
        [lotId, sku, userId, message]
      );
    }
    return getUserLotDetail(userId, lotId);
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) return null;
  for (const product of db.products || []) {
    const message = alertsBySku.get(normalizeCode(product.sku));
    if (product.lotId === lot.id && message) product.blingAlertMessage = message;
  }
  await writeDb(db);
  return summarizeLot(db, lot, true);
}

export async function dismissLotProductBlingAlert({ userId, lotId, productId }) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      `
        update products
        set bling_alert_dismissed = true
        where id = $1
          and lot_id = $2
          and exists (select 1 from lots where id = $2 and user_id = $3)
        returning *
      `,
      [productId, lotId, userId]
    );
    if (!result.rows.length) throw notFound("Produto nao encontrado neste lote.");
    return { product: productFromRow(result.rows[0]), lot: await getUserLotDetail(userId, lotId) };
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const product = db.products.find((item) => item.id === productId && item.lotId === lot.id);
  if (!product) throw notFound("Produto nao encontrado neste lote.");
  product.blingAlertDismissed = true;
  await writeDb(db);
  return { product, lot: summarizeLot(db, lot, true) };
}

export async function splitLotProduct({ userId, operatorUserId = null, lotId, productId, codigoRz, payload }) {
  await ensureStore();
  const kitQuantity = Math.round(Number(payload?.kitQuantity || 0));
  const sellableQuantity = Math.round(Number(payload?.sellableQuantity || 0));
  const descricao = String(payload?.descricao || "").trim();
  if (!Number.isFinite(kitQuantity) || kitQuantity < 2) throw new Error("Informe a quantidade original do kit.");
  if (!Number.isFinite(sellableQuantity) || sellableQuantity < 1) throw new Error("Informe quantas unidades ficaram vendaveis.");
  if (sellableQuantity > kitQuantity) throw new Error("A quantidade vendavel nao pode ser maior que o kit original.");
  if (!descricao) throw new Error("Informe o titulo do produto unitario.");

  if (hasPostgres()) return splitLotProductPg({ userId, operatorUserId, lotId, productId, codigoRz, kitQuantity, sellableQuantity, descricao });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const product = db.products.find((item) => item.id === productId && item.lotId === lot.id);
  if (!product) throw notFound("Produto nao encontrado neste lote.");
  const item = db.rzItems.find((candidate) => candidate.lotId === lot.id && candidate.productId === product.id && candidate.codigoRz === codigoRz);
  if (!item) throw notFound("Item nao encontrado nesta RZ.");

  const split = calculateSplitProductValues(product, item, { kitQuantity, sellableQuantity, descricao });
  const existingSplit = findSplitProductForOriginal(db.products, lot.id, product.id);
  const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);
  const fromExcess = isSplitSourceUnitExcess(item);
  const totalDecrement = !fromExcess || product.origem === "excedente_externo" ? 1 : 0;
  const originalProduct = { ...product, qtdTotal: Math.max(0, Number(product.qtdTotal || 0) - totalDecrement) };
  let newProduct = existingSplit;
  if (newProduct) {
    newProduct.descricao = split.descricao;
    newProduct.valorUnit = split.valorUnit;
    newProduct.precoCusto = split.precoCusto;
    newProduct.qtdTotal = Number(newProduct.qtdTotal || 0) + sellableQuantity;
    newProduct.blingAlertDismissed = false;
  } else {
    const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
    newProduct = {
      ...product,
      id: randomUUID(),
      codigoMl: generateSplitCodigoMl({ ...lot, proximoSequencialSku: reservation.sequence }, new Set((db.products || []).map((item) => normalizeCode(item.codigoMl)))),
      sku: reservation.sku,
      descricao: split.descricao,
      valorUnit: split.valorUnit,
      precoCusto: split.precoCusto,
      qtdTotal: sellableQuantity,
      origem: product.origem || "planilha",
      splitSourceProductId: product.id,
      createdAt: new Date().toISOString(),
      blingAlertMessage: "",
      blingAlertDismissed: false
    };
    consumeSkuReservationInDb(reservation, newProduct.id);
    db.products.push(newProduct);
    ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
  }
  product.qtdTotal = originalProduct.qtdTotal;
  if (!fromExcess) item.qtdEsperada = Math.max(0, Number(item.qtdEsperada || 0) - 1);
  item.qtdConferida = Math.max(0, Number(item.qtdConferida || 0) - 1);
  item.valorTotal = roundMoney(Number(product.valorUnit || 0) * Number(item.qtdEsperada || 0));
  item.tipoItem = splitItemType(item.tipoItem, item.qtdConferida, item.qtdEsperada);

  const splitItem = db.rzItems.find((candidate) => candidate.lotId === lot.id && candidate.productId === newProduct.id && candidate.codigoRz === codigoRz);
  if (splitItem) {
    if (!fromExcess) splitItem.qtdEsperada = Number(splitItem.qtdEsperada || 0) + sellableQuantity;
    splitItem.qtdConferida = Number(splitItem.qtdConferida || 0) + sellableQuantity;
    splitItem.valorTotal = roundMoney(Number(splitItem.qtdEsperada || 0) * Number(newProduct.valorUnit || 0));
    splitItem.tipoItem = splitItemType(splitItem.tipoItem, splitItem.qtdConferida, splitItem.qtdEsperada);
  } else {
    db.rzItems.push(buildSplitRzItem(lot, newProduct, codigoRz, sellableQuantity, { fromExcess, sourceType: item.tipoItem }));
  }

  await writeDb(db);
  return { product: newProduct, originalProduct, lot: summarizeLot(db, lot, true) };
}

export function calculateSplitProductValues(product, item, { kitQuantity, sellableQuantity, descricao = "" }) {
  const valorUnit = roundMoney(Number(product?.valorUnit || 0) / kitQuantity);
  const precoCusto = roundMoney(Number(product?.precoCusto || 0) / kitQuantity);
  return {
    descricao: String(descricao || "").trim() || splitProductDescription(product?.descricao, kitQuantity, sellableQuantity),
    valorUnit,
    precoCusto,
    qtdTotal: Math.max(0, Number(product?.qtdTotal || 0) - Number(item?.qtdEsperada || 0) + sellableQuantity),
    valorTotal: roundMoney(valorUnit * sellableQuantity)
  };
}

export async function getLotBlingData(userId, lotId, kind) {
  await ensureStore();
  if (hasPostgres()) {
    const lotResult = await query("select * from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) return null;
    const origins = blingOriginsForKind(kind);
    const products = await query("select * from products where lot_id = $1 and origem = any($2::text[]) order by created_at asc", [lot.id, origins]);
    return { lot, products: products.rows.map(productFromRow) };
  }

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) return null;
  return { lot, products: getBlingProducts(db, lot, kind) };
}

/**
 * Colunas de transfer_items sem o conteúdo da foto (que pode ter centenas de KB em base64).
 * Usada na lista de agrupamentos: a lista inteira de uma conta passou de 500 MB em fotos e
 * derrubava o servidor (30/11). A lista só precisa saber se há foto; o detalhe traz a foto.
 */
const TRANSFER_ITEM_COLUMNS_WITHOUT_PHOTO = `
  ti.id, ti.transfer_lot_id, ti.triage_item_id, ti.source_lot_id, ti.product_id,
  ti.codigo_ml, ti.sku, ti.descricao, ti.ean, ti.diagnosis_condition,
  ''::text as diagnosis_photo, (ti.diagnosis_photo <> '') as has_diagnosis_photo,
  ti.triage_destination, ti.quantidade, ti.quantidade_conferida, ti.wms_location,
  ti.force_reason, ti.force_code, ti.force_at, ti.created_at`;

// photoFacts: diz quais itens tem foto valida (trava do fechamento), com ou sem o conteudo das fotos.
function transferItemsWithTriageCodeQuery(whereClause, { photos = true, photoFacts = photos } = {}) {
  return `
    select ${photos ? "ti.*" : TRANSFER_ITEM_COLUMNS_WITHOUT_PHOTO},
      coalesce(nullif(ti.triage_code, ''), tri.code, '') as triage_code,
      coalesce(tri.descricao, '') as triage_descricao,
      coalesce(tri.security_seal_code, '') as security_seal_code
      ${photoFacts ? `, coalesce(p.foto, '') as product_photo, (coalesce(tri.diagnosis_photo, '') <> '') as has_triage_photo` : ""}
    from transfer_items ti
    left join triage_items tri on tri.id = ti.triage_item_id
    ${photoFacts ? "left join products p on p.id = ti.product_id" : ""}
    where ${whereClause}
  `;
}

/** Situações de agrupamento ainda em andamento: aparecem na lista padrão mesmo quando antigos. */
const TRANSFER_LOT_ACTIVE_STATUSES = ["open", "checking", "ready_sync", "divergent"];
const TRANSFER_LOT_SEARCH_LIMIT = 100;

const likePattern = (text) => `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
// Busca sem acento, como a tela faz (normalizeSearchText): "televisao" acha "Televisão".
const ACCENTED = "áàâãäéèêëíìîïóòôõöúùûüçñ";
const UNACCENTED = "aaaaaeeeeiiiiooooouuuucn";
const foldSql = (column) => `translate(lower(${column}), '${ACCENTED}', '${UNACCENTED}')`;

/**
 * Agrupamentos de uma conta, sem o conteúdo das fotos.
 * - sem opções: todos (comportamento antigo);
 * - { recentDays }: criados nos últimos N dias, mais os ainda em andamento de qualquer data;
 * - { query, limit }: busca em todas as datas por nome/descrição do agrupamento ou SKU/código/EAN/descrição de item.
 */
export async function listTransferLots(userId, { recentDays = null, query: search = "", limit = TRANSFER_LOT_SEARCH_LIMIT } = {}) {
  await ensureStore();
  const searchText = String(search || "").trim();
  const days = Number(recentDays);
  if (hasPostgres()) {
    await ensureTransferItemWmsColumnsPg();
    let lots;
    if (searchText) {
      lots = await query(
        `select tl.* from transfer_lots tl
         where tl.user_id = $1
           and (${foldSql("tl.name")} like $2 or ${foldSql("tl.descricao")} like $2 or exists (
             select 1 from transfer_items ti
             where ti.transfer_lot_id = tl.id
               and (${foldSql("ti.sku")} like $2 or ${foldSql("ti.codigo_ml")} like $2
                 or ${foldSql("ti.ean")} like $2 or ${foldSql("ti.descricao")} like $2)))
         order by tl.created_at desc
         limit $3`,
        [userId, likePattern(normalizeSearchText(searchText)), Math.max(1, Number(limit) || TRANSFER_LOT_SEARCH_LIMIT)]
      );
    } else if (days > 0) {
      lots = await query(
        `select * from transfer_lots
         where user_id = $1 and (created_at > now() - make_interval(days => $2) or status = any($3::text[]))
         order by created_at desc`,
        [userId, days, TRANSFER_LOT_ACTIVE_STATUSES]
      );
    } else {
      lots = await query("select * from transfer_lots where user_id = $1 order by created_at desc", [userId]);
    }
    const lotIds = lots.rows.map((row) => row.id);
    const items = lotIds.length
      ? await query(`${transferItemsWithTriageCodeQuery("ti.transfer_lot_id = any($1::text[])", { photos: false })} order by ti.created_at asc`, [lotIds])
      : { rows: [] };
    const reports = lotIds.length
      ? await query("select * from transfer_divergence_reports where transfer_lot_id = any($1::text[]) order by created_at desc", [lotIds])
      : { rows: [] };
    const pgLots = lots.rows.map(transferLotFromRow);
    return summarizeTransferLots(pgLots, items.rows.map(transferItemFromRow), reports.rows.map(transferDivergenceReportFromRow), await bagSettingsFor(userId, pgLots));
  }

  const db = await readDb();
  const allItems = db.transferItems || [];
  let userLots = (db.transferLots || []).filter((lot) => lot.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (searchText) {
    const needle = normalizeSearchText(searchText);
    const has = (value) => normalizeSearchText(value).includes(needle);
    userLots = userLots
      .filter((lot) => has(lot.name) || has(lot.descricao) || allItems.some((item) =>
        item.transferLotId === lot.id && (has(item.sku) || has(item.codigoMl) || has(item.ean) || has(item.descricao))))
      .slice(0, Math.max(1, Number(limit) || TRANSFER_LOT_SEARCH_LIMIT));
  } else if (days > 0) {
    const since = Date.now() - days * 24 * 60 * 60 * 1000;
    userLots = userLots.filter((lot) => new Date(lot.createdAt).getTime() > since || TRANSFER_LOT_ACTIVE_STATUSES.includes(lot.status));
  }
  return summarizeTransferLots(userLots, allItems.map(transferItemWithoutPhoto), db.transferDivergenceReports || [], await bagSettingsFor(userId, userLots));
}

/** Para a lista: tira o conteúdo da foto e diz só se ela existe. */
function transferItemWithoutPhoto(item) {
  return { ...item, diagnosisPhoto: "", hasDiagnosisPhoto: Boolean(item.diagnosisPhoto || item.hasDiagnosisPhoto) };
}

/**
 * Trava de foto do agrupamento: cada item precisa de uma foto antes de fechar.
 * Vale a foto tirada no agrupamento, a do laudo ou a do cadastro do produto (link ou imagem de verdade).
 */
const PRODUCT_PHOTO_RE = /^(https?:\/\/\S+|data:image\/)/i;

function transferItemPhotoFacts(item, { productPhoto = "", hasTriagePhoto = false } = {}) {
  const photo = String(productPhoto || "").trim();
  const usable = PRODUCT_PHOTO_RE.test(photo);
  return {
    productPhoto: usable ? photo : "",
    hasPhoto: Boolean(item.diagnosisPhoto || item.hasDiagnosisPhoto || hasTriagePhoto || usable)
  };
}

function transferItemsWithPhotoFactsJson(db, transferLotId) {
  return (db.transferItems || []).filter((item) => item.transferLotId === transferLotId).map((item) => ({
    ...item,
    ...transferItemPhotoFacts(item, {
      productPhoto: item.productId ? (db.products || []).find((product) => product.id === item.productId)?.foto : "",
      hasTriagePhoto: Boolean(item.triageItemId && (db.triageItems || []).find((triage) => triage.id === item.triageItemId)?.diagnosisPhoto)
    })
  }));
}

/** Motivo para nao fechar um agrupamento aberto, ou "" se pode. Ja fechados antes da trava seguem o fluxo normal. */
export function transferMissingPhotoRefusal(lot) {
  if (!lot || lot.status !== "open") return "";
  const missing = (lot.items || []).filter((item) => !item.hasPhoto);
  if (!missing.length) return "";
  const skus = missing.slice(0, 10).map((item) => item.sku || item.codigoMl).join(", ");
  const rest = missing.length > 10 ? ` e mais ${missing.length - 10}` : "";
  return `Nao da para fechar sem foto. ${missing.length === 1 ? "Falta foto em 1 item" : `Faltam fotos em ${missing.length} itens`}: ${skus}${rest}.`;
}

function assertTransferPhotos(lot) {
  const refusal = transferMissingPhotoRefusal(lot);
  if (refusal) throw Object.assign(new Error(refusal), { status: 409 });
}

/** Grava a foto de um item enquanto o agrupamento esta aberto. A foto do laudo nunca e trocada por aqui. */
export async function setTransferItemPhoto({ userId, transferLotId, itemId, photo }) {
  await ensureStore();
  const value = normalizeTriageDiagnosisPhoto(photo);
  if (!value) throw new Error("Envie a foto do item.");
  const refuse = (lot, item) => {
    if (!lot) throw notFound("Lote de transferencia nao encontrado.");
    if (lot.status !== "open") throw new Error("Agrupamento ja fechado. A foto so entra enquanto ele esta aberto.");
    if (!item) throw notFound("Item nao encontrado no lote.");
    if (item.triageItemId && item.diagnosisPhoto) throw new Error("Este item ja tem a foto do laudo.");
  };
  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      const lotResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
      const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
      const itemResult = lot
        ? await client.query("select * from transfer_items where id = $1 and transfer_lot_id = $2 limit 1 for update", [itemId, lot.id])
        : { rows: [] };
      refuse(lot, itemResult.rows[0] && transferItemFromRow(itemResult.rows[0]));
      await client.query("update transfer_items set diagnosis_photo = $3 where id = $1 and transfer_lot_id = $2", [itemId, lot.id, value]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return { lot: await getTransferLotDetail(userId, transferLotId) };
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  const item = lot && (db.transferItems || []).find((candidate) => candidate.id === itemId && candidate.transferLotId === lot.id);
  refuse(lot, item);
  item.diagnosisPhoto = value;
  await writeDb(db);
  return { lot: await getTransferLotDetail(userId, transferLotId) };
}

/** photos: false = consulta periodica (PC e celular a cada 5s): sem o conteudo das fotos, so quem tem. */
export async function getTransferLotDetail(userId, transferLotId, { photos = true } = {}) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureTransferItemWmsColumnsPg();
    const lotResult = await query("select * from transfer_lots where id = $1 and user_id = $2 limit 1", [transferLotId, userId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) return null;
    const [items, reports] = await Promise.all([
      query(`${transferItemsWithTriageCodeQuery("ti.transfer_lot_id = $1", { photos, photoFacts: true })} order by ti.created_at asc`, [lot.id]),
      query("select * from transfer_divergence_reports where transfer_lot_id = $1 order by created_at desc", [lot.id])
    ]);
    return summarizeTransferLot(lot, items.rows.map(transferItemFromRow), reports.rows.map(transferDivergenceReportFromRow), await bagSettingsFor(userId, [lot]));
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) return null;
  const items = transferItemsWithPhotoFactsJson(db, lot.id);
  return summarizeTransferLot(lot, photos ? items : items.map(transferItemWithoutPhoto), db.transferDivergenceReports || [], await bagSettingsFor(userId, [lot]));
}

export async function getTriageTransferLot(userId, triageItemId) {
  await ensureStore();
  const normalizedTriageItemId = String(triageItemId || "").trim();
  if (!normalizedTriageItemId) return null;

  if (hasPostgres()) {
    await ensureTransferLotTriageColumnsPg();
    await ensureTransferItemWmsColumnsPg();
    const lotResult = await query(
      "select * from transfer_lots where user_id = $1 and source = 'triage' and triage_item_id = $2 order by created_at desc limit 1",
      [userId, normalizedTriageItemId]
    );
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) return null;
    const [items, reports] = await Promise.all([
      query(`${transferItemsWithTriageCodeQuery("ti.transfer_lot_id = $1")} order by ti.created_at asc`, [lot.id]),
      query("select * from transfer_divergence_reports where transfer_lot_id = $1 order by created_at desc", [lot.id])
    ]);
    return summarizeTransferLot(lot, items.rows.map(transferItemFromRow), reports.rows.map(transferDivergenceReportFromRow));
  }

  const db = await readDb();
  const lot = (db.transferLots || [])
    .filter((item) => item.userId === userId && item.source === "triage" && item.triageItemId === normalizedTriageItemId)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
  return lot ? summarizeTransferLot(lot, db.transferItems || [], db.transferDivergenceReports || []) : null;
}

export async function getPublicTransferLotDetail(transferLotId) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureTransferItemWmsColumnsPg();
    const lotResult = await query("select * from transfer_lots where id = $1 limit 1", [transferLotId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) return null;
    const [items, reports] = await Promise.all([
      query(`${transferItemsWithTriageCodeQuery("ti.transfer_lot_id = $1")} order by ti.created_at asc`, [lot.id]),
      query("select * from transfer_divergence_reports where transfer_lot_id = $1 order by created_at desc", [lot.id])
    ]);
    return summarizeTransferLot(lot, items.rows.map(transferItemFromRow), reports.rows.map(transferDivergenceReportFromRow), await bagSettingsFor(lot.userId, [lot]));
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId);
  if (!lot) return null;
  return summarizeTransferLot(lot, db.transferItems || [], db.transferDivergenceReports || [], await bagSettingsFor(lot.userId, [lot]));
}

export async function listWmsExpedition(userId) {
  await ensureWmsUnitsBackfilled(userId);
  return runWmsOperation(userId, async (state) => ({ result: summarizeWmsExpedition(state) }), { readOnly: true });
}

// Reserva as unidades FIFO (inventario primeiro, depois laudo mais antigo) do deposito do pedido.
export async function createWmsExpeditionOrder({ userId, pedidoNumero, lojaNome = "", blingPedidoId = "", blingStoreId = "", wmsDepositName = "", items = [] }) {
  await ensureStore();
  const settings = await getUserTriageTransferSettings(userId);
  const order = normalizeWmsExpeditionOrder({
    userId,
    pedidoNumero,
    lojaNome,
    blingPedidoId,
    wmsDepositName: wmsDepositName || resolveWmsDepositForStore(settings, { lojaNome, blingStoreId })
  });
  const normalizedItems = normalizeWmsExpeditionItems(order.id, items);
  if (!normalizedItems.length) throw new Error("Adicione pelo menos um produto ao pedido.");
  await ensureWmsUnitsBackfilled(userId);

  return runWmsOperation(userId, async (state) => {
    const { reservations, missing } = reserveWmsUnitsFifo({ order, items: normalizedItems, units: state.units });
    if (missing.length) throw new Error(`Saldo WMS insuficiente para o produto ${missing[0].sku}.`);
    const reservedUnits = reservations.map((reservation) => ({
      ...state.units.find((unit) => unit.id === reservation.unitId),
      status: WMS_UNIT_STATUS.reserved,
      orderId: order.id,
      updatedAt: order.createdAt
    }));
    const nextState = {
      ...state,
      orders: [order, ...state.orders],
      items: [...state.items, ...normalizedItems],
      reservations: [...state.reservations, ...reservations],
      units: mergeById(state.units, reservedUnits)
    };
    return {
      changes: {
        orders: { insert: [order] },
        items: { insert: normalizedItems },
        reservations: { insert: reservations },
        units: { update: reservedUnits }
      },
      result: { order: summarizeWmsExpedition(nextState).orders.find((candidate) => candidate.id === order.id) }
    };
  });
}

// Coleta: posicao + laudo (ou SKU quando a unidade nao tem laudo). Segue a rota e a FIFO.
export async function scanWmsExpeditionPick({ userId, orderId, positionCode, productCode, operatorName = "" }) {
  await ensureWmsUnitsBackfilled(userId);
  return runWmsOperation(userId, async (state) => {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    if (!order) throw notFound("Pedido de expedicao nao encontrado.");
    if (order.status === "completed") throw new Error("Este pedido ja foi finalizado.");
    const reservations = state.reservations.filter((reservation) => reservation.orderId === order.id);
    const resolved = resolveWmsPick({ reservations, units: state.units, positionCode, productCode });
    const now = new Date().toISOString();
    const item = state.items.find((candidate) => candidate.id === resolved.reservation.itemId);
    if (!item) throw notFound("Produto nao esta pendente neste pedido.");

    const pick = {
      id: randomUUID(),
      orderId: order.id,
      itemId: item.id,
      unitId: resolved.unit?.id || resolved.reservation.unitId || null,
      wmsLocation: resolved.reservation.wmsLocation,
      code: resolved.code,
      createdAt: now
    };
    const reservation = { ...resolved.reservation, status: "picked", pickedAt: now };
    const updatedItem = { ...item, quantidadeSeparada: Number(item.quantidadeSeparada || 0) + 1 };
    const orderItems = state.items.filter((candidate) => candidate.orderId === order.id).map((candidate) => candidate.id === item.id ? updatedItem : candidate);
    const complete = orderItems.every((candidate) => Number(candidate.quantidadeSeparada || 0) >= Number(candidate.quantidade || 0));
    const updatedOrder = { ...order, status: complete ? "ready_print" : "picking" };
    const unit = resolved.unit ? { ...resolved.unit, status: WMS_UNIT_STATUS.picked, orderId: order.id, updatedAt: now } : null;
    const movement = buildWmsMovement({ userId, unit: unit || { depositName: order.wmsDepositName, sku: item.sku }, type: "coleta", fromLocation: pick.wmsLocation, code: pick.code, orderId: order.id, operatorName, now });

    const nextState = {
      ...state,
      orders: mergeById(state.orders, [updatedOrder]),
      items: mergeById(state.items, [updatedItem]),
      reservations: mergeById(state.reservations, [reservation]),
      picks: [...state.picks, pick],
      units: unit ? mergeById(state.units, [unit]) : state.units
    };
    return {
      changes: {
        orders: { update: [updatedOrder] },
        items: { update: [updatedItem] },
        reservations: { update: [reservation] },
        picks: { insert: [pick] },
        units: { update: unit ? [unit] : [] },
        movements: { insert: [movement] }
      },
      result: { pick, expedition: summarizeWmsExpedition(nextState) }
    };
  });
}

// Marca como Atendido so no Etiquefacil (o pedido ja chegou Atendido do Bling). Nao lancar saida
// no Bling aqui: o pedido nasce no Bling, que ja baixou o estoque; lancar de novo baixaria em dobro.
export async function completeWmsExpeditionOrder({ userId, orderId, operatorName = "" }) {
  await ensureWmsUnitsBackfilled(userId);
  return runWmsOperation(userId, async (state) => {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    if (!order) throw notFound("Pedido de expedicao nao encontrado.");
    const items = state.items.filter((item) => item.orderId === order.id);
    if (items.some((item) => Number(item.quantidadeSeparada || 0) < Number(item.quantidade || 0))) throw new Error("Separe todos os produtos antes de finalizar.");
    const now = new Date().toISOString();
    const updatedOrder = { ...order, status: "completed", completedAt: order.completedAt || now };
    const shippedUnits = state.units
      .filter((unit) => unit.orderId === order.id && unit.status === WMS_UNIT_STATUS.picked)
      .map((unit) => ({ ...unit, status: WMS_UNIT_STATUS.shipped, updatedAt: now }));
    const movements = shippedUnits.map((unit) => buildWmsMovement({ userId, unit, type: "expedicao", fromLocation: unit.location, orderId: order.id, operatorName, now }));
    const nextState = {
      ...state,
      orders: mergeById(state.orders, [updatedOrder]),
      units: state.units.filter((unit) => !shippedUnits.some((shipped) => shipped.id === unit.id))
    };
    return {
      changes: { orders: { update: [updatedOrder] }, units: { update: shippedUnits }, movements: { insert: movements } },
      result: { expedition: summarizeWmsExpedition(nextState) }
    };
  });
}

// Saldo do WMS para a tela de gestao: linhas por posicao/produto e as unidades (laudos).
export async function listWmsStock(userId, { depositName = "", search = "" } = {}) {
  await ensureWmsUnitsBackfilled(userId);
  return runWmsOperation(userId, async (state) => {
    const deposit = normalizeText(depositName);
    const term = normalizeCode(search);
    const units = state.units.filter((unit) => (
      (!deposit || normalizeText(unit.depositName) === deposit) &&
      (!term || [unit.location, unit.sku, unit.codigoMl, unit.ean, unit.triageCode].some((value) => String(value || "").includes(term)) || normalizeCode(unit.descricao).includes(term))
    ));
    const rows = summarizeWmsUnits(units);
    const inventoryUnitIds = units.filter((unit) => unit.triageCode && unit.source === "inventory" && normalizeText(unit.depositName) === "venda b2b").map((unit) => unit.id);
    if (inventoryUnitIds.length) {
      const jobs = hasPostgres()
        ? (await query("select * from bling_sync_jobs where user_id = $1 and type = $2 and product_id = any($3::text[])", [userId, WMS_BLING_ENTRY_JOB, inventoryUnitIds])).rows.map(blingSyncJobFromRow)
        : (await readDb()).blingSyncJobs.filter((job) => job.userId === userId && job.type === WMS_BLING_ENTRY_JOB);
      const jobByUnit = new Map(jobs.map((job) => [job.productId, job]));
      for (const unit of units) {
        const job = jobByUnit.get(unit.id);
        if (job) {
          const interrupted = job.status === "sending" && Date.now() - Date.parse(job.updatedAt) > 5 * 60_000;
          unit.blingEntry = { status: interrupted ? "needs_review" : job.status.replace(/^wms_/, ""), error: job.errorMessage, needsAuthorization: isBlingAuthorizationNeeded(job.errorMessage) };
        }
      }
    }
    return {
      result: {
        rows,
        units: units.sort(compareWmsUnitsFifo),
        totals: {
          units: units.length,
          stored: units.filter((unit) => unit.status === WMS_UNIT_STATUS.stored).length,
          reserved: units.filter((unit) => unit.status === WMS_UNIT_STATUS.reserved).length,
          picked: units.filter((unit) => unit.status === WMS_UNIT_STATUS.picked).length,
          withoutLaudo: units.filter((unit) => !unit.triageCode).length,
          notValidated: units.filter((unit) => unit.blingValidated === false).length,
          positions: new Set(units.map((unit) => unit.location)).size
        }
      }
    };
  }, { readOnly: true });
}

export async function listWmsMovements(userId, { limit = 200, search = "" } = {}) {
  await ensureStore();
  const term = normalizeCode(search);
  const max = Math.min(1000, Math.max(1, Number(limit) || 200));
  if (hasPostgres()) {
    await ensureWmsExpeditionTablesPg();
    const result = term
      ? await query(
        `select * from wms_movements
         where user_id = $1 and (sku = $2 or triage_code = $2 or from_location = $2 or to_location = $2 or code = $2)
         order by created_at desc limit $3`,
        [userId, term, max]
      )
      : await query("select * from wms_movements where user_id = $1 order by created_at desc limit $2", [userId, max]);
    return result.rows.map(wmsMovementFromRow);
  }
  const db = await readDb();
  return (db.wmsMovements || [])
    .filter((movement) => movement.userId === userId && (!term || [movement.sku, movement.triageCode, movement.fromLocation, movement.toLocation, movement.code].includes(term)))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, max);
}

// Posicoes onde o mesmo produto ja esta: sugestao na entrada WMS para guardar junto.
export async function suggestWmsLocationsForCode(userId, { code = "", depositName = "" } = {}) {
  const normalized = normalizeCode(code);
  if (!normalized) return [];
  await ensureWmsUnitsBackfilled(userId);
  return runWmsOperation(userId, async (state) => {
    const triageCode = extractTriageCode(normalized);
    const reference = triageCode
      ? await findTriageItemByCode(userId, triageCode)
      : { sku: normalized, codigoMl: normalized, ean: normalized };
    if (!reference) return { result: [] };
    const product = {
      sku: reference.sku || reference.productCode || "",
      codigoMl: reference.codigoMl || reference.asin || "",
      ean: reference.ean || ""
    };
    return { result: suggestWmsLocations(state.units, { ...product, depositName }).slice(0, 5) };
  }, { readOnly: true });
}

// Inventário com laudo no Venda B2B também agenda uma entrada de uma unidade no Bling.
export async function registerWmsInventory({ userId, depositName, location, code, quantity = 1, operatorName = "", lookupProduct = null }) {
  await ensureStore();
  const settings = await getUserTriageTransferSettings(userId);
  const deposit = triageDestinationWmsConfig(settings, depositName);
  if (!deposit) throw new Error("Escolha um deposito com WMS configurado.");
  const normalizedLocation = assertValidWmsPosition(deposit, location);
  const normalizedCode = normalizeCode(code);
  if (!normalizedCode) throw new Error("Bipe o laudo ou o SKU do produto.");
  const triageCode = extractTriageCode(normalizedCode);
  const now = new Date().toISOString();
  let units = [];
  let blingEntryJob = null;
  let blingMissing = false;

  if (triageCode) {
    const triageItem = await findTriageItemByCode(userId, triageCode);
    if (!triageItem) throw notFound(`Laudo ${triageCode} nao encontrado.`);
    units = [buildWmsUnit({
      userId,
      depositName: deposit.depositName,
      location: normalizedLocation,
      source: "inventory",
      sku: triageItem.sku || triageItem.productCode,
      codigoMl: triageItem.asin || triageItem.productCode,
      ean: triageItem.ean,
      descricao: triageItem.descricao,
      triageItemId: triageItem.id,
      triageCode,
      fifoAt: triageItem.diagnosedAt || triageItem.createdAt,
      blingValidated: normalizeText(deposit.depositName) === "venda b2b" ? null : true,
      createdBy: operatorName,
      now
    })];
    if (normalizeText(deposit.depositName) === "venda b2b") {
      const [unit] = units;
      if (!unit.sku) throw new Error(`O laudo ${triageCode} precisa de SKU para dar entrada no Bling.`);
      await ensureWmsUnitsBackfilled(userId);
      blingEntryJob = normalizeBlingSyncJob({
        userId,
        productId: unit.id,
        sku: unit.sku,
        type: WMS_BLING_ENTRY_JOB,
        // Workers anteriores ao recurso só consomem pending/failed.
        status: "wms_pending",
        payload: {
          account: normalizeBlingAccount(deposit.blingAccount),
          depositName: unit.depositName,
          observation: `Inventário WMS ${triageCode} (${unit.id})`
        }
      });
    }
  } else {
    const qty = Math.floor(Number(quantity) || 0);
    if (qty < 1 || qty > 500) throw new Error("Informe uma quantidade entre 1 e 500.");
    let product = null;
    let blingValidated = null;
    if (lookupProduct) {
      // SKU fora do Bling tambem e guardado: fica marcado como pendente (blingValidated = false)
      // ate ser cadastrado e revalidado em "Revalidar pendentes".
      try {
        product = await lookupProduct(normalizedCode);
        blingValidated = Boolean(product);
        blingMissing = !product;
      } catch (error) {
        if (error.wmsLookupUnavailable !== true) throw error;
        blingValidated = false;
      }
    }
    units = Array.from({ length: qty }, () => buildWmsUnit({
      userId,
      depositName: deposit.depositName,
      location: normalizedLocation,
      source: "inventory",
      sku: product?.sku || normalizedCode,
      codigoMl: product?.codigoMl || "",
      ean: product?.ean || "",
      descricao: product?.descricao || "",
      fifoAt: "2000-01-01T00:00:00.000Z",
      blingValidated,
      createdBy: operatorName,
      now
    }));
  }

  return runWmsOperation(userId, async (state) => {
    if (triageCode) {
      const existing = state.units.find((unit) => unit.triageCode === triageCode);
      if (existing) throw new Error(`O laudo ${triageCode} ja esta no WMS na posicao ${existing.location}.`);
    }
    const movements = units.map((unit) => buildWmsMovement({ userId, unit, type: "inventario", toLocation: unit.location, code: normalizedCode, operatorName, now }));
    return {
      changes: { units: { insert: units }, movements: { insert: movements }, blingJobs: blingEntryJob ? { insert: [blingEntryJob] } : null },
      result: { units, blingValidated: units[0]?.blingValidated ?? null, blingMissing, blingEntryQueued: Boolean(blingEntryJob) }
    };
  });
}

// Reconsulta no Bling os SKUs guardados como pendentes (nao cadastrados ou sem resposta do Bling)
// e tira a marca dos que ja foram cadastrados. Entradas do WMS paradas voltam para a fila quando o SKU
// existe no Bling. As consultas ficam fora da transacao.
export async function revalidateWmsPendingSkus({ userId, depositName = "", lookupProduct, maxSkus = 100 }) {
  const deposit = String(depositName || "").trim();
  const isPending = (unit) => unit.blingValidated === false && unit.sku && (!deposit || unit.depositName === deposit);
  const pendingSkus = await runWmsOperation(userId, async (state) => ({
    result: [...new Set(state.units.filter(isPending).map((unit) => unit.sku))]
  }), { readOnly: true });
  const stoppedEntries = await listStoppedWmsBlingEntries(userId, deposit);
  const waitingSkus = [...new Set([...pendingSkus, ...stoppedEntries.map((job) => job.sku)])];
  const skus = waitingSkus.slice(0, maxSkus);
  const found = new Set();
  const failed = [];
  for (const sku of skus) {
    try {
      if (await lookupProduct(sku)) found.add(sku);
    } catch {
      failed.push(sku);
    }
  }
  const unitsUpdated = found.size ? await runWmsOperation(userId, async (state) => {
    const now = new Date().toISOString();
    const units = state.units
      .filter((unit) => isPending(unit) && found.has(unit.sku))
      .map((unit) => ({ ...unit, blingValidated: true, updatedAt: now }));
    return { changes: { units: { update: units } }, result: units.length };
  }) : 0;
  const entriesResumed = await resumeStoppedWmsBlingEntries(stoppedEntries.filter((job) => found.has(job.sku)).map((job) => job.id));
  return {
    checked: skus.length,
    registered: [...found],
    stillPending: skus.filter((sku) => !found.has(sku) && !failed.includes(sku)),
    failed,
    unitsUpdated,
    entriesResumed,
    truncated: waitingSkus.length > skus.length
  };
}

async function listStoppedWmsBlingEntries(userId, deposit) {
  const jobs = hasPostgres()
    ? (await query("select * from bling_sync_jobs where user_id = $1 and type = $2 and status = 'wms_stopped'", [userId, WMS_BLING_ENTRY_JOB])).rows.map(blingSyncJobFromRow)
    : ((await readDb()).blingSyncJobs || []).filter((job) => job.userId === userId && job.type === WMS_BLING_ENTRY_JOB && job.status === "wms_stopped");
  return jobs.filter((job) => job.sku && (!deposit || normalizeText(job.payload?.depositName) === normalizeText(deposit)));
}

async function resumeStoppedWmsBlingEntries(jobIds) {
  if (!jobIds.length) return 0;
  const now = new Date().toISOString();
  if (hasPostgres()) {
    const result = await query(
      `update bling_sync_jobs set status = 'wms_pending', attempts = 0, next_run_at = $2, updated_at = $2
       where id = any($1::text[]) and type = 'wms_inventory_entry' and status = 'wms_stopped' returning id`,
      [jobIds, now]
    );
    return result.rows.length;
  }
  return serializeLocalWmsWrite(async () => {
    const db = await readDb();
    const jobs = db.blingSyncJobs.filter((job) => jobIds.includes(job.id) && job.type === WMS_BLING_ENTRY_JOB && job.status === "wms_stopped");
    for (const job of jobs) Object.assign(job, { status: "wms_pending", attempts: 0, nextRunAt: now, updatedAt: now });
    await writeDb(db);
    return jobs.length;
  });
}

// Reenderecar: move unidades de uma posicao para outra (laudo especifico ou N unidades do SKU).
export async function relocateWmsUnits({ userId, fromLocation, toLocation, code, quantity = 1, reason = "", operatorName = "" }) {
  await ensureStore();
  const normalizedCode = normalizeCode(code);
  if (!normalizeWmsLocation(fromLocation)) throw new Error("Bipe a posicao de origem.");
  if (!normalizedCode) throw new Error("Bipe o laudo ou o SKU do produto.");
  const settings = await getUserTriageTransferSettings(userId);
  // A origem pode vir da etiqueta antiga do JZ: traduz para a posicao do deposito que a reconhece.
  const rawFrom = normalizeWmsLocation(fromLocation);
  const from = (settings.wmsDeposits || []).some((deposit) => isValidWmsPosition(deposit, rawFrom))
    ? rawFrom
    : (settings.wmsDeposits || []).map((deposit) => translateJzWmsLocation(deposit, fromLocation)).find(Boolean) || rawFrom;
  await ensureWmsUnitsBackfilled(userId);
  return runWmsOperation(userId, async (state) => {
    const triageCode = extractTriageCode(normalizedCode);
    const atOrigin = state.units
      .filter((unit) => unit.location === from && unit.status === WMS_UNIT_STATUS.stored)
      .filter((unit) => (triageCode ? unit.triageCode === triageCode : wmsUnitMatchesCode(unit, normalizedCode)))
      .sort(compareWmsUnitsFifo);
    if (!atOrigin.length) {
      const reserved = state.units.find((unit) => unit.location === from && unit.status !== WMS_UNIT_STATUS.stored && (triageCode ? unit.triageCode === triageCode : wmsUnitMatchesCode(unit, normalizedCode)));
      if (reserved) throw new Error("Esta unidade esta reservada para um pedido e nao pode ser movida agora.");
      throw new Error(`Produto nao encontrado na posicao ${from}.`);
    }
    const qty = triageCode ? 1 : Math.floor(Number(quantity) || 0);
    if (qty < 1) throw new Error("Informe a quantidade a mover.");
    if (qty > atOrigin.length) throw new Error(`So ha ${atOrigin.length} unidade(s) livres deste produto em ${from}.`);
    const deposit = triageDestinationWmsConfig(settings, atOrigin[0].depositName);
    const to = assertValidWmsPosition(deposit, toLocation);
    if (to === from) throw new Error("A posicao de destino e igual a de origem.");
    const now = new Date().toISOString();
    const moved = atOrigin.slice(0, qty).map((unit) => ({ ...unit, location: to, updatedAt: now }));
    const movements = moved.map((unit) => buildWmsMovement({ userId, unit, type: "reenderecamento", fromLocation: from, toLocation: to, code: normalizedCode, reason, operatorName, now }));
    return { changes: { units: { update: moved }, movements: { insert: movements } }, result: { moved: moved.length, from, to } };
  });
}

export async function reportTransferLotDivergence({ userId = null, transferLotId, type, description, code = "", reporterName = "", reporterUserId = null }) {
  await ensureStore();
  const report = buildTransferDivergenceReport({ transferLotId, type, description, code, reporterName, reporterUserId });
  if (hasPostgres()) return reportTransferLotDivergencePg({ userId, report });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && (!userId || item.userId === userId));
  if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
  bagRefusalForBaggedLotJson(db, lot);
  await assertBagReceivable(lot);
  db.transferDivergenceReports = db.transferDivergenceReports || [];
  db.transferDivergenceReports.push(report);
  if (lot.status !== "synced") lot.status = "divergent";
  await writeDb(db);
  return { report, lot: userId ? await getTransferLotDetail(userId, transferLotId) : await getPublicTransferLotDetail(transferLotId) };
}

function buildTransferLotWithAutomaticName(db, { userId, descricao = "", depositoOrigem, depositoDestino, type = "transferencia", createdByUserId = null }) {
  const creatorId = createdByUserId || userId;
  const creator = (db.users || []).find((user) => user.id === creatorId) || null;
  const existingCount = (db.transferLots || []).filter((lot) => (
    lot.userId === userId && (lot.createdByUserId || lot.userId) === creatorId
  )).length;
  return buildTransferLotRecord({
    userId,
    descricao,
    depositoOrigem,
    depositoDestino,
    type,
    createdByUserId,
    creator,
    sequence: existingCount + 1
  });
}

function buildTransferLotRecord({
  userId,
  descricao = "",
  depositoOrigem,
  depositoDestino,
  type = "transferencia",
  createdByUserId = null,
  creator = null,
  sequence = 1,
  source = "manual",
  triageItemId = null,
  diagnosisCondition = "",
  triageDestination = "",
  wmsEnabled = false,
  wmsPrefix = ""
}) {
  const createdAt = new Date().toISOString();
  return {
    id: randomUUID(),
    userId,
    name: formatTransferLotName({ creator, sequence, createdAt }),
    descricao: String(descricao || "").trim().slice(0, 80),
    depositoOrigem,
    depositoDestino,
    type: normalizeTransferLotType(type),
    status: "open",
    createdByUserId,
    createdAt,
    syncedAt: null,
    receivedTotal: null,
    receivedAt: null,
    receivedByName: "",
    source: source || "manual",
    triageItemId: triageItemId || null,
    diagnosisCondition: diagnosisCondition || "",
    triageDestination: triageDestination || "",
    wmsEnabled: Boolean(wmsEnabled),
    wmsPrefix: String(wmsPrefix || "").trim(),
    bagDestination: "",
    baggedIntoTransferLotId: "",
    dispatchAuction: "",
    dispatchCarrier: "",
    dispatchedAt: null,
    dispatchedByUserId: null
  };
}

function formatTransferLotName({ creator = null, sequence = 1, createdAt = new Date().toISOString() }) {
  const creatorName = String(creator?.name || "").trim();
  const creatorCode = creator?.operatorCode ? `Operador ${creator.operatorCode}` : "";
  const label = creatorName || creatorCode || "Operador";
  return `${label} ${formatCompactDate(createdAt)}-${String(sequence).padStart(3, "0")}`;
}

function formatCompactDate(value) {
  const date = new Date(value);
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = String(date.getFullYear()).slice(-2);
  return `${day}${month}${year}`;
}

// Nome do agrupamento criado a mao: "KEV-141226-03" (3 letras do criador, data BRT, numero do dia na conta).
// A triagem continua usando formatTransferLotName (nome antigo).
export function transferLotInitials(name) {
  const letters = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z]/g, "")
    .toUpperCase();
  return letters.length >= 3 ? letters.slice(0, 3) : "OPR";
}

export function transferLotBrtDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "2-digit" })
    .formatToParts(new Date(value))
    .reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {});
  return `${parts.day}${parts.month}${parts.year}`;
}

export function formatManualTransferLotName({ creator = null, sequence = 1, createdAt = new Date().toISOString() }) {
  return `${transferLotInitials(creator?.name)}-${transferLotBrtDate(createdAt)}-${String(sequence).padStart(2, "0")}`;
}

function nextManualTransferLotSequenceJson(db, { userId, datePart }) {
  const pattern = new RegExp(`^[A-Z]{3}-${datePart}-(\\d+)$`);
  let max = 0;
  for (const lot of db.transferLots || []) {
    if (lot.userId !== userId) continue;
    const match = pattern.exec(String(lot.name || ""));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

export async function createTransferLot({ userId, descricao = "", depositoOrigem, depositoDestino, type = "transferencia", tipo = "", createdByUserId = null, bagDestination = "" }) {
  await ensureStore();
  type = normalizeTransferLotType(type || tipo);
  let bagSettings = null;
  let bagWms = null;
  const bagCode = String(bagDestination || "").trim();
  if (bagCode) {
    bagSettings = await getUserTriageTransferSettings(userId);
    const bag = bagDestinationOf(bagSettings, bagCode);
    type = "transferencia";
    depositoOrigem = bag.depositoOrigem;
    depositoDestino = bag.depositoDestino;
    bagDestination = bag.code;
    bagWms = triageDestinationWmsConfig(bagSettings, bag.depositoDestino);
  }
  const depositoOrigemValue = String(depositoOrigem || (type === "leilao" ? "Geral" : "")).trim();
  const depositoDestinoValue = String(depositoDestino || (type === "leilao" ? "Leilao" : "")).trim();
  if (!depositoOrigemValue) throw new Error("Informe o estoque de origem.");
  if (!depositoDestinoValue) throw new Error("Informe o estoque de destino.");
  if (type === "transferencia" && normalizeText(depositoOrigemValue) === normalizeText(depositoDestinoValue)) throw new Error("Origem e destino precisam ser diferentes.");

  if (hasPostgres()) {
    await ensureTransferLotTriageColumnsPg(); // DDL fora da transacao (memoizado por processo)
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      // serializa a numeracao do dia por conta
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [`agrup:${userId}`]);
      const creatorResult = await client.query("select * from users where id = $1 limit 1", [createdByUserId || userId]);
      const creator = creatorResult.rows[0] ? userFromRow(creatorResult.rows[0]) : null;
      const lot = buildTransferLotRecord({
        userId,
        descricao,
        depositoOrigem: depositoOrigemValue,
        depositoDestino: depositoDestinoValue,
        type,
        createdByUserId,
        creator
      });
      const maxResult = await client.query(
        "select max(substring(name from '-(\\d+)$')::int) as max from transfer_lots where user_id = $1 and name ~ ('^[A-Z]{3}-' || $2::text || '-\\d+$')",
        [userId, transferLotBrtDate(lot.createdAt)]
      );
      lot.name = formatManualTransferLotName({ creator, sequence: Number(maxResult.rows[0]?.max || 0) + 1, createdAt: lot.createdAt });
      applyBagFieldsToLot(lot, bagDestination, bagWms);
      await insertTransferLotRows(client, [lot]);
      await client.query("commit");
      return summarizeTransferLot(lot, [], [], bagSettings);
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  const db = await readDb();
  const lot = buildTransferLotWithAutomaticName(db, {
    userId,
    descricao,
    depositoOrigem: depositoOrigemValue,
    depositoDestino: depositoDestinoValue,
    type,
    createdByUserId
  });
  lot.name = formatManualTransferLotName({
    creator: (db.users || []).find((user) => user.id === (createdByUserId || userId)) || null,
    sequence: nextManualTransferLotSequenceJson(db, { userId, datePart: transferLotBrtDate(lot.createdAt) }),
    createdAt: lot.createdAt
  });
  applyBagFieldsToLot(lot, bagDestination, bagWms);
  db.transferLots.push(lot);
  await writeDb(db);
  return summarizeTransferLot(lot, [], [], bagSettings);
}

function applyBagFieldsToLot(lot, bagDestination, wmsConfig) {
  if (!bagDestination) return;
  lot.bagDestination = bagDestination;
  lot.wmsEnabled = Boolean(wmsConfig);
  lot.wmsPrefix = String(wmsConfig?.prefix || "").trim();
}

// Configuracoes de triagem so sao lidas quando algum lote da lista e bag.
async function bagSettingsFor(userId, lots) {
  return (lots || []).some((lot) => lot.bagDestination) ? await getUserTriageTransferSettings(userId) : null;
}

// Rediagnostico para outro deposito e recusado (antes de salvar o laudo) quando o laudo esta numa bag ja liberada.
async function assertRediagnosisAllowedForBag({ userId, code, settings, diagnosisCondition, destination }) {
  const newDeposit = laudoDepositFor(settings, { diagnosisCondition, destination }) || "";
  let bag = null;
  if (hasPostgres()) {
    // bag sincronizada conta como sincronizado: o laudo segue o fluxo normal (novo automatico)
    const result = await query(
      `select bag.* from transfer_lots bag
       join transfer_lots auto on auto.bagged_into_transfer_lot_id = bag.id
       join triage_items ti on ti.id = auto.triage_item_id
       where ti.user_id = $1 and upper(ti.code) = upper($2) and auto.user_id = $1 and auto.source = 'triage' and auto.status = 'bagged'
         and bag.status <> 'synced'
       order by auto.created_at desc
       limit 1`,
      [userId, normalizeCode(code)]
    );
    bag = result.rows[0] ? transferLotFromRow(result.rows[0]) : null;
  } else {
    const db = await readDb();
    const laudo = (db.triageItems || []).find((candidate) => candidate.userId === userId && normalizeCode(candidate.code) === normalizeCode(code));
    const auto = laudo ? activeBaggedTriageTransferJson(db, userId, laudo.id) : null;
    bag = auto ? (db.transferLots || []).find((candidate) => candidate.id === auto.baggedIntoTransferLotId) : null;
  }
  if (bag && bag.status !== "open" && normalizeText(bag.depositoDestino) !== normalizeText(newDeposit)) {
    throw new Error(`Este laudo esta na bag ${bag.name}, ja liberada.`);
  }
}

// Automatico "na bag" cuja bag ja foi sincronizada e estado final, como um automatico sincronizado.
function isBaggedIntoSyncedBagJson(db, lot) {
  if (lot?.status !== "bagged") return false;
  return (db.transferLots || []).some((candidate) => candidate.id === lot.baggedIntoTransferLotId && candidate.status === "synced");
}

function activeBaggedTriageTransferJson(db, userId, triageItemId) {
  return (db.transferLots || [])
    .filter((candidate) => candidate.userId === userId && candidate.source === "triage" && candidate.triageItemId === triageItemId &&
      candidate.status === "bagged" && !isBaggedIntoSyncedBagJson(db, candidate))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] || null;
}

// Pg: mesma regra (a = alias do automatico).
const PG_NOT_IN_SYNCED_BAG = "not (a.status = 'bagged' and exists (select 1 from transfer_lots b where b.id = a.bagged_into_transfer_lot_id and b.status = 'synced'))";
const PG_PEEK_ACTIVE_BAGGED = `select a.bagged_into_transfer_lot_id from transfer_lots a
  where a.user_id = $1 and a.source = 'triage' and a.triage_item_id = $2 and a.status = 'bagged' and ${PG_NOT_IN_SYNCED_BAG}
  order by a.created_at desc limit 1`;

// Sob o lock do laudo, o automatico aponta para outra bag que nao travamos: se ela existe, um scan
// concorrente ensacou o laudo (tentar de novo pega a bag certa na ordem bag -> laudo -> automatico).
// A leitura e sem lock (travar agora inverteria a ordem); uma bag apagada nao volta, entao "nao existe" e estavel.
async function assertBagStillGonePg(client, bagId) {
  if (!bagId) return;
  const found = await client.query("select id from transfer_lots where id = $1 limit 1", [bagId]);
  if (found.rows.length) throw Object.assign(new Error("Este laudo mudou de bag; tente novamente."), { staleBagPeek: true });
}

// O chamador refaz a transacao inteira (peek novo ja ve a bag que o scan concorrente travou e gravou).
async function retryOnStaleBagPeek(run, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (!error?.staleBagPeek || attempt >= attempts) throw error;
    }
  }
}

// Rediagnostico sem transferencia: o laudo sai da bag se ela ainda esta aberta (bag liberada nao muda).
async function takeLaudoOutOfOpenBag({ userId, triageItemId }) {
  if (!triageItemId) return;
  if (hasPostgres()) {
    await retryOnStaleBagPeek(async () => {
      const client = await getPgPool().connect();
      try {
        await client.query("begin");
        // ordem de locks: bag -> laudo -> agrupamento automatico
        const peek = await client.query(PG_PEEK_ACTIVE_BAGGED, [userId, triageItemId]);
        const bagId = peek.rows[0]?.bagged_into_transfer_lot_id || "";
        let bag = null;
        if (bagId) {
          const bagResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [bagId, userId]);
          bag = bagResult.rows[0] ? transferLotFromRow(bagResult.rows[0]) : null;
        }
        await client.query("select id from triage_items where id = $1 for update", [triageItemId]);
        const autoResult = await client.query(
          `select * from transfer_lots a
           where a.user_id = $1 and a.source = 'triage' and a.triage_item_id = $2 and a.status = 'bagged' and ${PG_NOT_IN_SYNCED_BAG}
           order by a.created_at desc limit 1 for update`,
          [userId, triageItemId]
        );
        const auto = autoResult.rows[0] ? transferLotFromRow(autoResult.rows[0]) : null;
        if (auto && (!bag || bag.id !== auto.baggedIntoTransferLotId)) {
          // o peek (sem lock) nao viu a bag atual; bag sumida fica como no JSON (nada a tirar)
          await assertBagStillGonePg(client, auto.baggedIntoTransferLotId);
        } else if (auto && bag?.status === "open") {
          await client.query("delete from transfer_items where transfer_lot_id = $1 and triage_item_id = $2", [bag.id, triageItemId]);
          await restoreBaggedTriageTransferPg(client, { userId, bagId: bag.id, triageItemId });
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    });
    return;
  }
  const db = await readDb();
  const auto = activeBaggedTriageTransferJson(db, userId, triageItemId);
  const bag = auto && (db.transferLots || []).find((candidate) => candidate.id === auto.baggedIntoTransferLotId);
  if (!bag || bag.status !== "open") return;
  db.transferItems = (db.transferItems || []).filter((candidate) => !(candidate.transferLotId === bag.id && candidate.triageItemId === triageItemId));
  restoreBaggedTriageTransferJson(db, bag, triageItemId);
  await writeDb(db);
}

export async function createOrUpdateTriageTransfer({ userId, item, createdByUserId = null, settings = null }) {
  await ensureStore();
  if (item?.leilao) {
    await takeLaudoOutOfOpenBag({ userId, triageItemId: item?.id });
    return { status: "skipped", reason: "leilao" };
  }
  const triageSettings = normalizeTriageTransferSettings(settings || await getUserTriageTransferSettings(userId));
  const rule = findTriageDiagnosisOption(triageSettings, item?.diagnosisCondition);
  if (!triageSettings.enabled || !rule?.transferEnabled) {
    await takeLaudoOutOfOpenBag({ userId, triageItemId: item?.id });
    return { status: "skipped", reason: "disabled" };
  }

  const depositoOrigem = String(rule.depositOrigin || triageSettings.defaultOriginDeposit || "").trim();
  const depositoDestino = laudoDepositFor(triageSettings, item) || "";
  if (!depositoOrigem) throw new Error("Configure o deposito de origem da regra de triagem.");
  if (!depositoDestino) throw new Error("Configure o deposito de destino da regra de triagem.");
  if (normalizeText(depositoOrigem) === normalizeText(depositoDestino)) throw new Error("Origem e destino da regra de triagem precisam ser diferentes.");

  const now = new Date().toISOString();
  const transferProduct = transferProductFromTriageItem(item);
  const descricao = `Triagem ${item.code} - ${rule.label || item.diagnosisCondition}`;
  const wmsConfig = triageDestinationWmsConfig(triageSettings, depositoDestino);
  const wmsEnabled = Boolean(wmsConfig);
  const wmsPrefix = wmsConfig?.prefix || "";

  if (hasPostgres()) {
    await ensureTransferLotTriageColumnsPg(); // DDL fora da transacao (memoizado por processo)
    await ensureTransferItemWmsColumnsPg();
    return retryOnStaleBagPeek(async () => {
      const client = await getPgPool().connect();
      try {
        await client.query("begin");
        // ordem de locks: bag -> laudo -> agrupamento automatico (igual ao scan da bag)
        const peek = await client.query(PG_PEEK_ACTIVE_BAGGED, [userId, item.id]);
        const peekedBagId = peek.rows[0]?.bagged_into_transfer_lot_id || "";
        let bag = null;
        if (peekedBagId) {
          const bagResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [peekedBagId, userId]);
          bag = bagResult.rows[0] ? transferLotFromRow(bagResult.rows[0]) : null;
        }
        await client.query("select id from triage_items where id = $1 for update", [item.id]);
        // automatico "na bag" de bag sincronizada e final (como synced): rediagnostico cria um novo
        const existingResult = await client.query(
          `select * from transfer_lots a
           where a.user_id = $1 and a.source = 'triage' and a.triage_item_id = $2 and a.status <> 'synced' and ${PG_NOT_IN_SYNCED_BAG}
           order by a.created_at desc limit 1 for update`,
          [userId, item.id]
        );
        let lot = existingResult.rows[0] ? transferLotFromRow(existingResult.rows[0]) : null;
        let status = "updated";
        if (lot?.status === "bagged") {
          if (!bag || bag.id !== lot.baggedIntoTransferLotId) {
            // so devolve se a bag realmente nao existe; se existe, um scan concorrente ensacou o laudo
            await assertBagStillGonePg(client, lot.baggedIntoTransferLotId);
            await client.query("update transfer_lots set status = 'waiting_store', bagged_into_transfer_lot_id = '' where id = $1 and status = 'bagged'", [lot.id]);
            lot = { ...lot, status: "waiting_store", baggedIntoTransferLotId: "" };
          } else {
            if (normalizeText(bag.depositoDestino) === normalizeText(depositoDestino)) {
              await client.query("commit");
              return { status, lot: await getTransferLotDetail(userId, lot.id) };
            }
            if (bag.status !== "open") throw new Error(`Este laudo esta na bag ${bag.name}, ja liberada.`);
            await client.query("delete from transfer_items where transfer_lot_id = $1 and triage_item_id = $2", [bag.id, item.id]);
            await restoreBaggedTriageTransferPg(client, { userId, bagId: bag.id, triageItemId: item.id });
            lot = { ...lot, status: "waiting_store", baggedIntoTransferLotId: "" };
          }
        }
        if (lot) {
          await client.query(
            `update transfer_lots
             set descricao = $2, deposito_origem = $3, deposito_destino = $4, status = 'waiting_store',
                 diagnosis_condition = $5, triage_destination = $6, wms_enabled = $7, wms_prefix = $8
             where id = $1`,
            [lot.id, descricao, depositoOrigem, depositoDestino, item.diagnosisCondition || "", rule.destination || item.destination || "", wmsEnabled, wmsPrefix]
          );
          lot = { ...lot, descricao, depositoOrigem, depositoDestino, status: "waiting_store", diagnosisCondition: item.diagnosisCondition || "", triageDestination: rule.destination || item.destination || "", wmsEnabled, wmsPrefix };
          await client.query("delete from transfer_items where transfer_lot_id = $1", [lot.id]);
        } else {
          const creatorId = createdByUserId || userId;
          const [creatorResult, sequenceResult] = await Promise.all([
            client.query("select * from users where id = $1 limit 1", [creatorId]),
            client.query(
              "select count(*)::int as total from transfer_lots where user_id = $1 and coalesce(created_by_user_id, user_id) = $2",
              [userId, creatorId]
            )
          ]);
          lot = buildTransferLotRecord({
            userId,
            descricao,
            depositoOrigem,
            depositoDestino,
            createdByUserId,
            creator: creatorResult.rows[0] ? userFromRow(creatorResult.rows[0]) : null,
            sequence: Number(sequenceResult.rows[0]?.total || 0) + 1,
            source: "triage",
            triageItemId: item.id,
            diagnosisCondition: item.diagnosisCondition || "",
            triageDestination: rule.destination || item.destination || "",
            wmsEnabled,
            wmsPrefix
          });
          lot.status = "waiting_store";
          await insertTransferLotRows(client, [lot]);
          status = "created";
        }
        await insertTransferItemRows(client, [buildTransferItem(lot.id, transferProduct)]);
        await client.query("commit");
        return { status, lot: await getTransferLotDetail(userId, lot.id) };
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    });
  }

  const db = await readDb();
  db.transferLots = db.transferLots || [];
  db.transferItems = db.transferItems || [];
  let lot = db.transferLots
    .filter((candidate) => candidate.userId === userId && candidate.source === "triage" && candidate.triageItemId === item.id && candidate.status !== "synced" &&
      !isBaggedIntoSyncedBagJson(db, candidate))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
  let status = "updated";
  if (lot?.status === "bagged") {
    const bag = db.transferLots.find((candidate) => candidate.id === lot.baggedIntoTransferLotId);
    if (bag) {
      if (normalizeText(bag.depositoDestino) === normalizeText(depositoDestino)) {
        return { status, lot: summarizeTransferLot(lot, db.transferItems || []) };
      }
      if (bag.status !== "open") throw new Error(`Este laudo esta na bag ${bag.name}, ja liberada.`);
      db.transferItems = db.transferItems.filter((candidate) => !(candidate.transferLotId === bag.id && candidate.triageItemId === item.id));
      restoreBaggedTriageTransferJson(db, bag, item.id);
    } else {
      lot.status = "waiting_store";
      lot.baggedIntoTransferLotId = "";
    }
  }
  if (lot) {
    lot.descricao = descricao;
    lot.depositoOrigem = depositoOrigem;
    lot.depositoDestino = depositoDestino;
    lot.status = "waiting_store";
    lot.diagnosisCondition = item.diagnosisCondition || "";
    lot.triageDestination = rule.destination || item.destination || "";
    lot.wmsEnabled = wmsEnabled;
    lot.wmsPrefix = wmsPrefix;
    db.transferItems = db.transferItems.filter((transferItem) => transferItem.transferLotId !== lot.id);
  } else {
    lot = buildTransferLotWithAutomaticName(db, {
      userId,
      descricao,
      depositoOrigem,
      depositoDestino,
      createdByUserId
    });
    lot.status = "waiting_store";
    lot.source = "triage";
    lot.triageItemId = item.id;
    lot.diagnosisCondition = item.diagnosisCondition || "";
    lot.triageDestination = rule.destination || item.destination || "";
    lot.wmsEnabled = wmsEnabled;
    lot.wmsPrefix = wmsPrefix;
    db.transferLots.push(lot);
    status = "created";
  }
  db.transferItems.push(buildTransferItem(lot.id, transferProduct));
  await writeDb(db);
  return { status, lot: summarizeTransferLot(lot, db.transferItems || []) };
}

// Aba antiga aberta no PC nao pode colocar item (sem foto) num agrupamento ja fechado.
const TRANSFER_CLOSED_SCAN_REFUSAL = "Agrupamento ja fechado. Nao aceita mais bipagem.";

export async function scanTransferLot({ userId, transferLotId, code, externalProduct = null }) {
  await ensureStore();
  let normalized = normalizeCode(code);
  if (!normalized) throw new Error("Informe o Codigo ML ou SKU.");
  // O token do QR diferencia caixa e normalizeCode poe tudo em maiusculas: resolve para o codigo LAB da mesma conta antes.
  if (publicTokenFromScan(code)) {
    const byToken = await lookupTriageItemByScan(userId, code);
    if (byToken) normalized = normalizeCode(byToken.code);
  }
  const normalizedExternalProduct = normalizeExternalTransferProduct(externalProduct, normalized);
  if (hasPostgres()) return scanTransferLotPg({ userId, transferLotId, code: normalized, externalProduct: normalizedExternalProduct });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  if (lot.status === "synced") throw new Error("Este lote ja foi enviado ao Bling.");
  if (!lot.bagDestination && lot.status !== "open") throw new Error(TRANSFER_CLOSED_SCAN_REFUSAL);

  if (lot.bagDestination) {
    if (lot.status !== "open") throw new Error(BAG_RELEASED_SCAN_REFUSAL);
    const bagSettings = normalizeTriageTransferSettings(await getUserTriageTransferSettings(userId));
    const triageItem = findBagTriageItemJson(db, userId, normalized);
    const facts = bagScanFactsFromLots(bagLotFactsJson(db, triageItem), lot, newestTriageTransferJson(db, userId, triageItem));
    const absorb = decideBagLaudoScan({ settings: bagSettings, triageItem, bag: lot, facts });
    const triageProduct = transferProductFromTriageItem(triageItem);
    if (absorb) {
      const triageTransfer = (db.transferLots || []).find((candidate) => candidate.id === absorb.id);
      triageTransfer.status = "bagged";
      triageTransfer.baggedIntoTransferLotId = lot.id;
    }
    db.transferItems.push(buildTransferItem(lot.id, triageProduct));
    await writeDb(db);
    return {
      status: "added",
      product: triageProduct,
      lot: summarizeTransferLot(lot, db.transferItems || [], db.transferDivergenceReports || [], bagSettings),
      baggedTriageTransferLotId: absorb ? absorb.id : ""
    };
  }

  let product = isAuctionGrouping(lot)
    ? findAuctionGroupingTriageProduct(db, userId, normalized, lot.id) || findTransferProduct(db, userId, normalized) || normalizedExternalProduct
    : findTransferProduct(db, userId, normalized) || findLaudoTransferProductJson(db, userId, normalized) || normalizedExternalProduct;
  if (!product) throw notFound(isAuctionGrouping(lot) ? "Produto nao encontrado. Bipe uma etiqueta de triagem ou SKU valido." : "Produto nao encontrado nos lotes deste usuario.");
  const existing = findExistingTransferItem(db.transferItems || [], lot.id, product);
  // Bipou SKU/EAN (o comum na operacao) e a linha esta sem foto: leva a foto do laudo mais recente do mesmo SKU.
  // Copia o produto: o objeto pode ser o proprio cadastro do banco e nao deve ganhar a foto.
  if (!isAuctionGrouping(lot) && !product.diagnosisPhoto && !existing?.diagnosisPhoto) {
    const photo = latestLaudoPhotoForSkuJson(db, userId, product.sku, lot.depositoDestino);
    if (photo) product = { ...product, diagnosisPhoto: photo };
  }
  const now = new Date().toISOString();
  if (existing) {
    if (isAuctionGrouping(lot) && product.triageItemId) throw new Error("Esta etiqueta de triagem ja esta neste agrupamento.");
    existing.quantidade += 1;
    existing.createdAt = now;
    if (!existing.diagnosisPhoto && product.diagnosisPhoto) existing.diagnosisPhoto = product.diagnosisPhoto;
  } else {
    db.transferItems.push(buildTransferItem(lot.id, product));
  }
  await writeDb(db);
  return { status: existing ? "updated" : "added", product, lot: summarizeTransferLot(lot, db.transferItems || []) };
}

export async function releaseTransferLotForStore({ userId, transferLotId }) {
  await ensureStore();
  if (hasPostgres()) {
    const existing = await getTransferLotDetail(userId, transferLotId, { photos: false });
    if (existing) await bagRefusalForBaggedLotPg({ query }, existing);
    if (existing?.bagExit) throw new Error(EXIT_BAG_RELEASE_REFUSAL);
    assertTransferPhotos(existing);
    const nextStatus = isAuctionGrouping(existing) ? "ready_sync" : "waiting_store";
    const result = await query(
      "update transfer_lots set status = $3 where id = $1 and user_id = $2 and status <> 'synced' and status <> 'bagged' returning *",
      [transferLotId, userId, nextStatus]
    );
    if (!result.rows.length) {
      const again = await getTransferLotDetail(userId, transferLotId);
      if (again) await bagRefusalForBaggedLotPg({ query }, again);
      throw notFound("Lote de transferencia nao encontrado.");
    }
    return { lot: await getTransferLotDetail(userId, transferLotId) };
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  if (lot.status === "synced") throw new Error("Este lote ja foi enviado ao Bling.");
  bagRefusalForBaggedLotJson(db, lot);
  if (lot.bagDestination && (await bagSettingsFor(userId, [lot]))?.destinations?.some((d) => d.code === lot.bagDestination && d.exit)) {
    throw new Error(EXIT_BAG_RELEASE_REFUSAL);
  }
  assertTransferPhotos({ ...lot, items: transferItemsWithPhotoFactsJson(db, lot.id) });
  lot.status = isAuctionGrouping(lot) ? "ready_sync" : "waiting_store";
  await writeDb(db);
  return { lot: summarizeTransferLot(lot, db.transferItems || [], [], await bagSettingsFor(userId, [lot])) };
}

const EXIT_BAG_RELEASE_REFUSAL = "Use Registrar saida para esta bag.";

function assertBagDispatchable(lot, settings, itemCount) {
  const isExit = Boolean(lot.bagDestination) && (settings?.destinations || []).some((d) => d.code === lot.bagDestination && d.exit);
  if (!isExit) throw new Error("Registrar saida so vale para bag de saida.");
  if (lot.status !== "open") throw new Error("Esta bag ja foi liberada ou enviada.");
  if (!itemCount) throw new Error("Bag sem itens para dar saida.");
}

// Saida da bag de leilao: grava quem levou, marca tudo como recebido e deixa pronta para o Bling.
export async function registerBagDispatch({ userId, transferLotId, auctionName, carrierName, dispatchedByUserId = null }) {
  await ensureStore();
  const auction = String(auctionName || "").trim();
  const carrier = String(carrierName || "").trim();
  if (!auction) throw new Error("Informe para qual leilao vai.");
  if (!carrier) throw new Error("Informe quem levou.");
  const now = new Date().toISOString();
  if (hasPostgres()) {
    await ensureTransferLotTriageColumnsPg(); // DDL fora da transacao
    await ensureTransferItemWmsColumnsPg();
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      const current = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
      if (!current.rows[0]) throw notFound("Lote de transferencia nao encontrado.");
      const lot = transferLotFromRow(current.rows[0]);
      const count = await client.query("select count(*)::int as total from transfer_items where transfer_lot_id = $1", [lot.id]);
      assertBagDispatchable(lot, lot.bagDestination ? await getUserTriageTransferSettings(userId) : null, count.rows[0].total);
      await client.query("update transfer_items set quantidade_conferida = quantidade where transfer_lot_id = $1", [lot.id]);
      await client.query(
        "update transfer_lots set status = 'ready_sync', dispatch_auction = $3, dispatch_carrier = $4, dispatched_at = $5, dispatched_by_user_id = $6 where id = $1 and user_id = $2",
        [lot.id, userId, auction, carrier, now, dispatchedByUserId || null]
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return { lot: await getTransferLotDetail(userId, transferLotId) };
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  const items = (db.transferItems || []).filter((item) => item.transferLotId === lot.id);
  assertBagDispatchable(lot, lot.bagDestination ? await getUserTriageTransferSettings(userId) : null, items.length);
  for (const item of items) item.quantidadeConferida = Number(item.quantidade || 0);
  lot.status = "ready_sync";
  lot.dispatchAuction = auction;
  lot.dispatchCarrier = carrier;
  lot.dispatchedAt = now;
  lot.dispatchedByUserId = dispatchedByUserId || null;
  await writeDb(db);
  return { lot: await getTransferLotDetail(userId, transferLotId) };
}

export async function receiveTransferLotScan({ userId, transferLotId, code, wmsLocation = "" }) {
  await ensureStore();
  const normalized = normalizeCode(extractTriageCode(code) || code);
  if (!normalized) throw new Error("Informe o Codigo ML, SKU ou EAN.");
  if (hasPostgres()) return receiveTransferLotScanPg({ userId, transferLotId, code: normalized, wmsLocation });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
  if (lot.status === "synced") throw new Error("Esta transferencia ja foi enviada ao Bling.");
  if (lot.status === "open") throw new Error("A remessa ainda nao foi liberada pelo CD.");
  bagRefusalForBaggedLotJson(db, lot);
  await assertBagReceivable(lot);
  const normalizedWmsLocation = await resolveTransferWmsLocation(lot, wmsLocation);

  const item = findTransferItemForReceive(db.transferItems || [], lot.id, normalized, db.triageItems || []);
  if (!item) throw notFound("Produto nao previsto nesta remessa.");
  if (Number(item.quantidadeConferida || 0) >= Number(item.quantidade || 0)) throw new Error("Produto ja conferido nesta remessa.");
  item.quantidadeConferida = Number(item.quantidadeConferida || 0) + 1;
  if (normalizedWmsLocation) item.wmsLocation = normalizedWmsLocation;
  item.createdAt = new Date().toISOString();
  if (normalizedWmsLocation) addWmsUnitForReceivedItemJson(db, { lot, item, location: normalizedWmsLocation, code: normalized });
  updateTransferLotReceivingStatus(lot, db.transferItems || []);
  await writeDb(db);
  return { status: item.quantidadeConferida > Number(item.quantidade || 0) ? "over" : "received", item, lot: summarizeTransferLot(lot, db.transferItems || []) };
}

export async function receivePublicTransferLotScan({ transferLotId, code, wmsLocation = "" }) {
  await ensureStore();
  const normalized = normalizeCode(extractTriageCode(code) || code);
  if (!normalized) throw new Error("Informe o Codigo ML, SKU ou EAN.");
  if (hasPostgres()) return receiveTransferLotScanPg({ transferLotId, code: normalized, wmsLocation });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId);
  if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
  if (lot.status === "synced") throw new Error("Esta transferencia ja foi enviada ao Bling.");
  if (lot.status === "open") throw new Error("A remessa ainda nao foi liberada pelo CD.");
  bagRefusalForBaggedLotJson(db, lot);
  await assertBagReceivable(lot);
  const normalizedWmsLocation = await resolveTransferWmsLocation(lot, wmsLocation);

  const item = findTransferItemForReceive(db.transferItems || [], lot.id, normalized, db.triageItems || []);
  if (!item) throw notFound("Produto nao previsto nesta remessa.");
  if (Number(item.quantidadeConferida || 0) >= Number(item.quantidade || 0)) throw new Error("Produto ja conferido nesta remessa.");
  item.quantidadeConferida = Number(item.quantidadeConferida || 0) + 1;
  if (normalizedWmsLocation) item.wmsLocation = normalizedWmsLocation;
  item.createdAt = new Date().toISOString();
  if (normalizedWmsLocation) addWmsUnitForReceivedItemJson(db, { lot, item, location: normalizedWmsLocation, code: normalized });
  updateTransferLotReceivingStatus(lot, db.transferItems || []);
  await writeDb(db);
  return { status: item.quantidadeConferida > Number(item.quantidade || 0) ? "over" : "received", item, lot: summarizeTransferLot(lot, db.transferItems || []) };
}

export async function forceReceivePublicTransferLotScan({ transferLotId, code, reason, wmsLocation = "" }) {
  await ensureStore();
  const normalized = normalizeCode(extractTriageCode(code) || code);
  const normalizedReason = normalizeForceTransferReason(reason);
  if (!normalized) throw new Error("Informe o Codigo ML, SKU ou EAN.");
  if (hasPostgres()) return forceReceiveTransferLotScanPg({ transferLotId, code: normalized, reason: normalizedReason, wmsLocation });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId);
  if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
  if (lot.status === "synced") throw new Error("Esta transferencia ja foi enviada ao Bling.");
  if (lot.status === "open") throw new Error("A remessa ainda nao foi liberada pelo CD.");
  bagRefusalForBaggedLotJson(db, lot);
  await assertBagReceivable(lot);
  const normalizedWmsLocation = await resolveTransferWmsLocation(lot, wmsLocation);

  const product = findTransferProduct(db, lot.userId, normalized);
  if (!product) throw notFound("Produto nao encontrado nos lotes deste usuario.");
  const existingPlanned = (db.transferItems || []).find((item) => item.transferLotId === lot.id && item.productId === product.id && Number(item.quantidade || 0) > 0);
  if (existingPlanned) throw new Error("Produto previsto na remessa. Use a conferencia normal.");

  const existingForced = (db.transferItems || []).find((item) => item.transferLotId === lot.id && item.productId === product.id && Number(item.quantidade || 0) === 0);
  const now = new Date().toISOString();
  const occurrence = buildForcedTransferOccurrence({ transferLotId: lot.id, code: normalized, reason: normalizedReason, itemId: existingForced?.id || null, createdAt: now });
  db.transferForcedOccurrences = db.transferForcedOccurrences || [];
  if (existingForced) {
    existingForced.quantidadeConferida = Number(existingForced.quantidadeConferida || 0) + 1;
    existingForced.forceReason = normalizedReason;
    existingForced.forceCode = normalized;
    existingForced.forceAt = now;
    if (normalizedWmsLocation) existingForced.wmsLocation = normalizedWmsLocation;
    existingForced.createdAt = now;
    occurrence.itemId = existingForced.id;
  } else {
    const item = {
      ...buildTransferItem(lot.id, product),
      quantidade: 0,
      quantidadeConferida: 1,
      wmsLocation: normalizedWmsLocation,
      forceReason: normalizedReason,
      forceCode: normalized,
      forceAt: now
    };
    db.transferItems.push(item);
    occurrence.itemId = item.id;
  }
  db.transferForcedOccurrences.push(occurrence);
  const forcedItem = (db.transferItems || []).find((candidate) => candidate.id === occurrence.itemId);
  if (normalizedWmsLocation && forcedItem) addWmsUnitForReceivedItemJson(db, { lot, item: forcedItem, location: normalizedWmsLocation, code: normalized });
  updateTransferLotReceivingStatus(lot, db.transferItems || []);
  await writeDb(db);
  const item = forcedItem;
  return { status: "forced", item, occurrence, lot: summarizeTransferLot(lot, db.transferItems || []) };
}

// Estrutura ja enviada ao Bling nao volta: desfazer a bipagem nao mexe mais nela.
const UNDO_SYNCED_REFUSAL = "Esta transferencia ja foi enviada ao Bling.";

export async function undoPublicTransferLotScan({ transferLotId, itemId }) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureWmsExpeditionTablesPg(); // DDL fora da transacao
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      // mesma ordem do recebimento (estrutura -> item): o status recalculado nao corre com outra bipagem
      const lotResult = await client.query("select * from transfer_lots where id = $1 limit 1 for update", [transferLotId]);
      const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
      if (lot?.status === "synced") throw new Error(UNDO_SYNCED_REFUSAL);
      const result = await client.query(
        "update transfer_items set quantidade_conferida = greatest(quantidade_conferida - 1, 0) where id = $1 and transfer_lot_id = $2 returning *",
        [itemId, transferLotId]
      );
      if (!result.rows.length) {
        await client.query("rollback");
        return null;
      }
      const changedItem = transferItemFromRow(result.rows[0]);
      const undoneUnit = await client.query(
        `delete from wms_units where id = (
           select id from wms_units where transfer_item_id = $1 and status = 'stored' order by created_at desc limit 1
         ) returning *`,
        [itemId]
      );
      if (undoneUnit.rows[0]) {
        const unit = wmsUnitFromRow(undoneUnit.rows[0]);
        await insertWmsMovementRows(client, [buildWmsMovement({ userId: unit.userId, unit, type: "estorno_entrada", fromLocation: unit.location, reason: "Bipagem desfeita na entrada" })]);
      }
      if (Number(changedItem.quantidade || 0) === 0 && Number(changedItem.quantidadeConferida || 0) === 0) {
        await client.query("delete from transfer_items where id = $1 and transfer_lot_id = $2", [itemId, transferLotId]);
      }
      if (lot) {
        const itemsResult = await client.query("select * from transfer_items where transfer_lot_id = $1", [transferLotId]);
        updateTransferLotReceivingStatus(lot, itemsResult.rows.map(transferItemFromRow));
        await client.query("update transfer_lots set status = $2 where id = $1 and status not in ('synced', 'bagged')", [transferLotId, lot.status]);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return getPublicTransferLotDetail(transferLotId);
  }

  const db = await readDb();
  if ((db.transferLots || []).find((candidate) => candidate.id === transferLotId)?.status === "synced") throw new Error(UNDO_SYNCED_REFUSAL);
  const item = (db.transferItems || []).find((candidate) => candidate.id === itemId && candidate.transferLotId === transferLotId);
  if (!item) return null;
  item.quantidadeConferida = Math.max(0, Number(item.quantidadeConferida || 0) - 1);
  const undoneUnit = (db.wmsUnits || [])
    .filter((unit) => unit.transferItemId === item.id && unit.status === WMS_UNIT_STATUS.stored)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
  if (undoneUnit) {
    db.wmsUnits = db.wmsUnits.filter((unit) => unit.id !== undoneUnit.id);
    db.wmsMovements = db.wmsMovements || [];
    db.wmsMovements.push(buildWmsMovement({ userId: undoneUnit.userId, unit: undoneUnit, type: "estorno_entrada", fromLocation: undoneUnit.location, reason: "Bipagem desfeita na entrada" }));
  }
  if (Number(item.quantidade || 0) === 0 && Number(item.quantidadeConferida || 0) === 0) {
    db.transferItems = (db.transferItems || []).filter((candidate) => candidate.id !== item.id);
  }
  const lot = (db.transferLots || []).find((candidate) => candidate.id === transferLotId);
  if (lot) updateTransferLotReceivingStatus(lot, db.transferItems || []);
  await writeDb(db);
  return lot ? summarizeTransferLot(lot, db.transferItems || []) : null;
}

export async function decrementTransferLotItem({ userId, transferLotId, itemId }) {
  await ensureStore();
  if (hasPostgres()) return decrementTransferLotItemPg({ userId, transferLotId, itemId });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  if (lot.status === "synced") throw new Error("Este lote ja foi enviado ao Bling.");
  const item = (db.transferItems || []).find((candidate) => candidate.id === itemId && candidate.transferLotId === lot.id);
  if (!item) throw notFound("Item nao encontrado no lote.");
  if (lot.bagDestination && item.triageItemId) throw new Error("Para tirar o laudo da bag, exclua o item.");
  item.quantidade -= 1;
  if (item.quantidade <= 0) db.transferItems = db.transferItems.filter((candidate) => candidate.id !== item.id);
  await writeDb(db);
  return { lot: summarizeTransferLot(lot, db.transferItems || [], [], await bagSettingsFor(userId, [lot])) };
}

export async function deleteTransferLotItem({ userId, transferLotId, itemId }) {
  await ensureStore();
  if (hasPostgres()) return deleteTransferLotItemPg({ userId, transferLotId, itemId });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  if (lot.status !== "open") throw new Error("So e possivel excluir itens enquanto o CD esta montando a remessa.");
  const item = (db.transferItems || []).find((candidate) => candidate.id === itemId && candidate.transferLotId === lot.id);
  if (!item) throw notFound("Item nao encontrado no lote.");
  const deletedItem = { ...item };
  let removedLaudo = null;
  if (lot.bagDestination && item.triageItemId) {
    const restoredId = restoreBaggedTriageTransferJson(db, lot, item.triageItemId);
    removedLaudo = { code: (db.triageItems || []).find((candidate) => candidate.id === item.triageItemId)?.code || "", triageTransferLotId: restoredId };
  }
  db.transferItems = (db.transferItems || []).filter((candidate) => candidate.id !== item.id);
  await writeDb(db);
  return { item: deletedItem, lot: summarizeTransferLot(lot, db.transferItems || [], [], await bagSettingsFor(userId, [lot])), ...(removedLaudo ? { removedLaudo } : {}) };
}

// Devolve o agrupamento automatico da triagem a "waiting_store" so se ele esta na bag informada.
function restoreBaggedTriageTransferJson(db, bag, triageItemId) {
  const triageTransfer = (db.transferLots || []).find(
    (candidate) => candidate.userId === bag.userId && candidate.source === "triage" && candidate.triageItemId === triageItemId &&
      candidate.status === "bagged" && candidate.baggedIntoTransferLotId === bag.id
  );
  if (!triageTransfer) return "";
  triageTransfer.status = "waiting_store";
  triageTransfer.baggedIntoTransferLotId = "";
  return triageTransfer.id;
}

export async function deleteBag({ userId, transferLotId }) {
  await ensureStore();
  if (hasPostgres()) return deleteBagPg({ userId, transferLotId });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  if (!lot.bagDestination) throw new Error("Este agrupamento nao e uma bag.");
  if (lot.status !== "open") throw new Error("So e possivel excluir a bag enquanto ela esta aberta.");
  const restoredTriageTransferLotIds = [];
  for (const item of (db.transferItems || []).filter((candidate) => candidate.transferLotId === lot.id && candidate.triageItemId)) {
    const restoredId = restoreBaggedTriageTransferJson(db, lot, item.triageItemId);
    if (restoredId) restoredTriageTransferLotIds.push(restoredId);
  }
  db.transferItems = (db.transferItems || []).filter((candidate) => candidate.transferLotId !== lot.id);
  db.transferLots = db.transferLots.filter((candidate) => candidate.id !== lot.id);
  await writeDb(db);
  return { restoredTriageTransferLotIds };
}

export async function deleteLotRzItem({ userId, lotId, codigoRz, itemId }) {
  await ensureStore();
  if (hasPostgres()) return deleteLotRzItemPg({ userId, lotId, codigoRz, itemId });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");

  const item = (db.rzItems || []).find((candidate) => candidate.id === itemId && candidate.lotId === lot.id && candidate.codigoRz === codigoRz);
  if (!item) throw notFound("Item nao encontrado nesta RZ.");
  const product = (db.products || []).find((candidate) => candidate.id === item.productId && candidate.lotId === lot.id);

  db.rzItems = (db.rzItems || []).filter(
    (candidate) => !(candidate.lotId === lot.id && candidate.codigoRz === codigoRz && candidate.productId === item.productId)
  );
  const productStillUsed = (db.rzItems || []).some((candidate) => candidate.productId === item.productId);
  if (!productStillUsed) db.products = (db.products || []).filter((candidate) => candidate.id !== item.productId);
  db.scans.push({
    id: randomUUID(),
    lotId: lot.id,
    codigoRz,
    codigoMl: product?.codigoMl || "",
    status: "item_excluido",
    createdAt: new Date().toISOString()
  });
  await writeDb(db);
  return { item: { ...item, product }, lot: summarizeLot(db, lot, true) };
}

export async function confirmPublicTransferLotTotal({ transferLotId, receivedTotal, reporterName = "" }) {
  await ensureStore();
  const quantity = normalizeTransferReceivedTotal(receivedTotal);
  if (hasPostgres()) return confirmTransferLotTotalPg({ transferLotId, receivedTotal: quantity, reporterName });

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId);
  if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
  if (lot.status === "open") throw new Error("A remessa ainda nao foi liberada pelo CD.");
  if (lot.status === "synced") throw new Error("Esta transferencia ja foi enviada ao Bling.");
  bagRefusalForBaggedLotJson(db, lot);
  await assertBagReceivable(lot);
  const previous = lot.bagDestination ? bagTotalPreviousState(lot) : null;
  if (lot.bagDestination) {
    // bag: so o total certo fecha, e cada peca fica conferida (o que vai ao Bling e o que volta e o mesmo)
    const bagItems = (db.transferItems || []).filter((item) => item.transferLotId === lot.id);
    assertBagTotalConfirmable(bagItems, quantity);
    for (const item of bagItems) item.quantidadeConferida = Number(item.quantidade || 0);
  }

  applyTransferLotTotalConfirmation(lot, db.transferItems || [], db.transferDivergenceReports || [], {
    receivedTotal: quantity,
    reporterName
  });
  await writeDb(db);
  return {
    status: transferLotTotalConfirmationStatus(lot, db.transferItems || []),
    lot: summarizeTransferLot(lot, db.transferItems || [], db.transferDivergenceReports || [], await bagSettingsFor(lot.userId, [lot])),
    ...(previous ? { bagUndo: { previous, confirmedAt: lot.receivedAt } } : {})
  };
}

// Estado da bag antes do "Confirmar total", para desfazer se o envio nao entrar na fila.
function bagTotalPreviousState(lot) {
  return {
    status: lot.status,
    receivedTotal: lot.receivedTotal ?? null,
    receivedAt: lot.receivedAt || null,
    receivedByName: lot.receivedByName || ""
  };
}

// Desfaz o "Confirmar total" de uma bag cujo envio nao entrou na fila: nada foi ao Bling, entao as pecas voltam
// a nao conferidas e a bag ao estado anterior. So desfaz a propria confirmacao (received_at igual) de bag nao enviada.
export async function undoBagTotalConfirmation({ transferLotId, previous, confirmedAt }) {
  await ensureStore();
  if (!previous || !confirmedAt) throw new Error("Confirmacao da bag sem estado anterior para desfazer.");
  if (hasPostgres()) {
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      await client.query("select id from transfer_lots where id = $1 limit 1 for update", [transferLotId]);
      const reverted = await client.query(
        `update transfer_lots set status = $2, received_total = $3, received_at = $4, received_by_name = $5
         where id = $1 and bag_destination <> '' and status <> 'synced' and received_at = $6::timestamptz
         returning id`,
        [transferLotId, previous.status, previous.receivedTotal, previous.receivedAt, previous.receivedByName || "", confirmedAt]
      );
      if (!reverted.rows.length) throw new Error("A confirmacao desta bag mudou e nao pode ser desfeita.");
      await client.query("update transfer_items set quantidade_conferida = 0 where transfer_lot_id = $1", [transferLotId]);
      // o enfileiramento pode ter gravado o job antes de falhar (resposta perdida): tira o job junto, senao ele
      // moveria pecas ja nao conferidas. Filtra pelo transferLotId do payload (bag de 1 peca usa a chave do item).
      await client.query(
        "delete from bling_sync_jobs where type = 'stock_transfer' and status in ('pending', 'failed', 'stopped') and payload->>'transferLotId' = $1",
        [transferLotId]
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return { ok: true };
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId);
  if (!lot?.bagDestination || lot.status === "synced" || lot.receivedAt !== confirmedAt) {
    throw new Error("A confirmacao desta bag mudou e nao pode ser desfeita.");
  }
  lot.status = previous.status;
  lot.receivedTotal = previous.receivedTotal;
  lot.receivedAt = previous.receivedAt;
  lot.receivedByName = previous.receivedByName || "";
  for (const item of (db.transferItems || []).filter((candidate) => candidate.transferLotId === lot.id)) item.quantidadeConferida = 0;
  // mesmo motivo do Pg: job gravado antes da falha sai na mesma escrita
  db.blingSyncJobs = (db.blingSyncJobs || []).filter((job) => !(
    job.type === "stock_transfer" && ["pending", "failed", "stopped"].includes(job.status) && job.payload?.transferLotId === transferLotId
  ));
  await writeDb(db);
  return { ok: true };
}

export async function deleteLotProductRegistration({ userId, lotId, productId }) {
  await ensureStore();
  if (hasPostgres()) return deleteLotProductRegistrationPg({ userId, lotId, productId });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const product = (db.products || []).find((candidate) => candidate.id === productId && candidate.lotId === lot.id);
  if (!product) throw notFound("Produto nao encontrado neste lote.");

  const deletedItems = (db.rzItems || []).filter((candidate) => candidate.lotId === lot.id && candidate.productId === product.id);
  db.rzItems = (db.rzItems || []).filter((candidate) => !(candidate.lotId === lot.id && candidate.productId === product.id));
  db.products = (db.products || []).filter((candidate) => candidate.id !== product.id);
  db.labels = (db.labels || []).filter((candidate) => candidate.productId !== product.id);
  db.scans.push({
    id: randomUUID(),
    lotId: lot.id,
    codigoRz: deletedItems[0]?.codigoRz || "",
    codigoMl: product.codigoMl || "",
    status: "produto_excluido",
    createdAt: new Date().toISOString()
  });
  await writeDb(db);
  return { product, deletedItems, lot: summarizeLot(db, lot, true) };
}

let kitNameReservation = Promise.resolve();

export async function reserveBlingKitName(userId, transferLotId) {
  await ensureStore();
  if (hasPostgres()) {
    await query(`create table if not exists bling_kit_names (
      user_id text not null, transfer_lot_id text not null, sequence integer not null,
      primary key (user_id, transfer_lot_id), unique (user_id, sequence)
    )`);
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [`bling-kit-name:${userId}`]);
      let result = await client.query("select sequence from bling_kit_names where user_id = $1 and transfer_lot_id = $2", [userId, transferLotId]);
      if (!result.rows.length) result = await client.query(`insert into bling_kit_names (user_id, transfer_lot_id, sequence)
        select $1, $2, coalesce(max(sequence), 0) + 1 from bling_kit_names where user_id = $1 returning sequence`, [userId, transferLotId]);
      await client.query("commit");
      return `LOTE ${String(result.rows[0].sequence).padStart(3, "0")}`;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally { client.release(); }
  }
  const pending = kitNameReservation.then(async () => {
    const db = await readDb();
    db.blingKitNames ||= [];
    let reserved = db.blingKitNames.find((row) => row.userId === userId && row.transferLotId === transferLotId);
    if (!reserved) {
      const sequence = Math.max(0, ...db.blingKitNames.filter((row) => row.userId === userId).map((row) => row.sequence)) + 1;
      reserved = { userId, transferLotId, sequence };
      db.blingKitNames.push(reserved);
      await writeDb(db);
    }
    return `LOTE ${String(reserved.sequence).padStart(3, "0")}`;
  });
  kitNameReservation = pending.catch(() => {});
  return pending;
}

export async function markTransferLotSynced(userId, transferLotId) {
  await ensureStore();
  const syncedAt = new Date().toISOString();
  if (hasPostgres()) {
    const client = await getPgPool().connect();
    const restoredTriageTransferLotIds = [];
    try {
      await client.query("begin");
      // ordem de locks: bag -> laudo -> agrupamento automatico
      const current = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
      const lot = current.rows[0] ? transferLotFromRow(current.rows[0]) : null;
      if (lot) await bagRefusalForBaggedLotPg(client, lot);
      const result = await client.query(
        "update transfer_lots set status = 'synced', synced_at = $3 where id = $1 and user_id = $2 and status <> 'bagged' returning *",
        [transferLotId, userId, syncedAt]
      );
      if (!result.rows.length) throw notFound("Lote de transferencia nao encontrado.");
      if (lot.bagDestination) {
        // mesma regra de transferItemsForBling: sem peca conferida foi tudo; com alguma, so o conferido
        const itemsResult = await client.query("select * from transfer_items where transfer_lot_id = $1", [lot.id]);
        for (const triageItemId of bagTriageItemIdsNotSentToBling(itemsResult.rows.map(transferItemFromRow))) {
          await client.query("select id from triage_items where id = $1 for update", [triageItemId]);
          const restoredId = await restoreBaggedTriageTransferPg(client, { userId, bagId: lot.id, triageItemId });
          if (restoredId) restoredTriageTransferLotIds.push(restoredId);
        }
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return { ok: true, syncedAt, restoredTriageTransferLotIds };
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  bagRefusalForBaggedLotJson(db, lot);
  lot.status = "synced";
  lot.syncedAt = syncedAt;
  const restoredTriageTransferLotIds = [];
  if (lot.bagDestination) {
    // mesma regra de transferItemsForBling: sem peca conferida foi tudo; com alguma, so o conferido
    const lotItems = (db.transferItems || []).filter((candidate) => candidate.transferLotId === lot.id);
    for (const triageItemId of bagTriageItemIdsNotSentToBling(lotItems)) {
      const restoredId = restoreBaggedTriageTransferJson(db, lot, triageItemId);
      if (restoredId) restoredTriageTransferLotIds.push(restoredId);
    }
  }
  await writeDb(db);
  return { ok: true, syncedAt, restoredTriageTransferLotIds };
}

const BAG_CLOSE_MISSING_REFUSAL = "So bag recebida no destino pode ser fechada com faltantes.";
const BAG_ALREADY_SENT_REFUSAL = "Esta bag ja foi enviada.";

function assertBagClosableWithMissing(lot, settings) {
  if (!lot) throw notFound("Lote de transferencia nao encontrado.");
  if (!lot.bagDestination || isExitBag(lot, settings)) throw new Error(BAG_CLOSE_MISSING_REFUSAL);
  if (lot.status === "synced") throw new Error(BAG_ALREADY_SENT_REFUSAL);
  if (lot.status === "open") throw new Error(BAG_CLOSE_OPEN_REFUSAL);
  // conferida pelo total: fecha so pela fila do Bling (com job pendente ou sem job, fechar aqui faria a peca sumir)
  if (lot.receivedTotal !== null && lot.receivedTotal !== undefined) throw new Error(BAG_CLOSE_TOTAL_REFUSAL);
}

// Fecha a bag sem chamar o Bling: o que foi conferido ja foi movido (bipagem), o resto volta ao agrupamento do laudo.
export async function closeBagWithMissing({ userId, transferLotId }) {
  await ensureStore();
  const syncedAt = new Date().toISOString();
  const restoredTriageTransferLotIds = [];
  if (hasPostgres()) {
    const client = await getPgPool().connect();
    let lot;
    try {
      await client.query("begin");
      // ordem de locks: bag -> laudo -> agrupamento automatico
      const current = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
      const before = current.rows[0] ? transferLotFromRow(current.rows[0]) : null;
      assertBagClosableWithMissing(before, before?.bagDestination && !before.dispatchedAt ? await getUserTriageTransferSettings(userId) : null);
      const result = await client.query(
        "update transfer_lots set status = 'synced', synced_at = $3 where id = $1 and user_id = $2 and status not in ('synced', 'open') and received_total is null returning *",
        [transferLotId, userId, syncedAt]
      );
      if (!result.rows.length) throw new Error(BAG_ALREADY_SENT_REFUSAL);
      lot = transferLotFromRow(result.rows[0]);
      const itemsResult = await client.query("select * from transfer_items where transfer_lot_id = $1", [lot.id]);
      const ids = bagTriageItemIdsNotSentToBling(itemsResult.rows.map(transferItemFromRow), { requireReceived: true }).sort();
      for (const triageItemId of ids) {
        await client.query("select id from triage_items where id = $1 for update", [triageItemId]);
        const restoredId = await restoreBaggedTriageTransferPg(client, { userId, bagId: lot.id, triageItemId });
        if (restoredId) restoredTriageTransferLotIds.push(restoredId);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    return { lot, restoredTriageTransferLotIds };
  }

  const db = await readDb();
  const lot = (db.transferLots || []).find((item) => item.id === transferLotId && item.userId === userId);
  assertBagClosableWithMissing(lot, lot?.bagDestination && !lot.dispatchedAt ? await getUserTriageTransferSettings(userId) : null);
  lot.status = "synced";
  lot.syncedAt = syncedAt;
  const lotItems = (db.transferItems || []).filter((candidate) => candidate.transferLotId === lot.id);
  for (const triageItemId of bagTriageItemIdsNotSentToBling(lotItems, { requireReceived: true })) {
    const restoredId = restoreBaggedTriageTransferJson(db, lot, triageItemId);
    if (restoredId) restoredTriageTransferLotIds.push(restoredId);
  }
  await writeDb(db);
  return { lot: { ...lot }, restoredTriageTransferLotIds };
}

// palletAutomatico: a tela sabe lidar com a baixa em outro pallet (telas antigas nao mandam).
// confirmarExcedente: o operador confirmou que a peca sobra mesmo com o lote todo completo.
export async function scanLotRz({ userId, lotId, codigoRz, codigoMl, palletAutomatico = false, confirmarExcedente = false }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  if (!normalizedMl) throw new Error("Informe o CÃ³digo ML.");

  if (hasPostgres()) return scanLotRzPg({ userId, lotId, codigoRz, codigoMl: normalizedMl, palletAutomatico, confirmarExcedente });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nÃ£o encontrado.");

  const palletAberto = codigoRz;
  if (palletAutomatico && lot.baixaAutomaticaPallet) {
    const productIds = new Set(db.products.filter((product) => product.lotId === lot.id && productMatchesScannedCode(product, normalizedMl)).map((product) => product.id));
    const target = productIds.size === 1
      ? chooseAutoPallet(
        db.rzItems
          .filter((item) => item.lotId === lot.id && productIds.has(item.productId))
          .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id))),
        {
          codigoRz,
          closedRzs: (db.palletClosures || []).filter((closure) => closure.lotId === lot.id).map((closure) => closure.codigoRz),
          confirmarExcedente
        }
      )
      : null;
    if (target?.confirmar) {
      return { scan: unconfirmedExcessScan({ lotId: lot.id, codigoRz, codigoMl: normalizedMl, palletFechado: target.palletFechado }), lot: summarizeLot(scopeDbToLotRz(db, lot.id, codigoRz), lot, true) };
    }
    if (target) codigoRz = target.codigoRz;
  }

  const rzItems = db.rzItems.filter((item) => item.lotId === lot.id && item.codigoRz === codigoRz);
  const sameRzItems = findRzItemsByScannedCode(rzItems, db.products, normalizedMl);
  const sameRzItem = chooseRzItemForScan(sameRzItems);
  const scan = {
    id: randomUUID(),
    lotId: lot.id,
    codigoRz,
    codigoMl: normalizedMl,
    status: "ok",
    createdAt: new Date().toISOString()
  };
  if (palletAberto !== codigoRz) scan.palletAberto = palletAberto;

  if (sameRzItem) {
    const moved = isPalletRzItemType(sameRzItem.tipoItem) && Number(sameRzItem.qtdConferida || 0) >= Number(sameRzItem.qtdEsperada || 0)
      ? takePendingSheetUnitInDb(db, { lotId: lot.id, productId: sameRzItem.productId, codigoRz })
      : null;
    if (moved) {
      sameRzItem.qtdEsperada += 1;
      sameRzItem.valorTotal = roundMoney(Number(sameRzItem.valorTotal || 0) + moved.unitValue);
      scan.movedFromRz = moved.codigoRz;
    }
    sameRzItem.qtdConferida += 1;
    const scannedProduct = db.products.find((product) => product.id === sameRzItem.productId);
    if (scannedProduct?.origem === "excedente_externo") scannedProduct.qtdTotal += 1;
    if (sameRzItem.qtdConferida > sameRzItem.qtdEsperada) {
      sameRzItem.tipoItem = sameRzItem.tipoItem === "esperado" ? "excedente_outro_rz" : sameRzItem.tipoItem;
      scan.status = "excedente";
    }
  } else {
    const sameLotProduct = findLotProductByScannedCode(db.products, lot.id, normalizedMl);
    if (sameLotProduct) {
      scan.status = "outro_rz";
      const productItems = db.rzItems
        .filter((item) => item.lotId === lot.id && item.productId === sameLotProduct.id)
        .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      scan.suggestedRzs = suggestRzsForOtherPalletScan(productItems, codigoRz);
    } else {
      const history = findExternalExcessHistory(db, userId, lot.id, normalizedMl, 5);
      scan.status = history.length ? "historico" : "desconhecido";
      scan.history = history;
    }
  }

  db.scans.push(scan);
  await writeDb(db);
  return { scan, lot: summarizeLot(scopeDbToLotRz(db, lot.id, codigoRz), lot, true) };
}

export async function incrementLotRzItemScan({ userId, lotId, codigoRz, itemId }) {
  await ensureStore();
  if (hasPostgres()) return incrementLotRzItemScanPg({ userId, lotId, codigoRz, itemId });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");

  const item = (db.rzItems || []).find((candidate) => candidate.id === itemId && candidate.lotId === lot.id && candidate.codigoRz === codigoRz);
  if (!item) throw notFound("Item nao encontrado nesta RZ.");
  const product = (db.products || []).find((candidate) => candidate.id === item.productId && candidate.lotId === lot.id);
  if (!product) throw notFound("Produto nao encontrado neste lote.");

  const moved = isPalletRzItemType(item.tipoItem) && Number(item.qtdConferida || 0) >= Number(item.qtdEsperada || 0)
    ? takePendingSheetUnitInDb(db, { lotId: lot.id, productId: product.id, codigoRz })
    : null;
  if (moved) {
    item.qtdEsperada += 1;
    item.valorTotal = roundMoney(Number(item.valorTotal || 0) + moved.unitValue);
  }
  item.qtdConferida += 1;
  const scan = {
    id: randomUUID(),
    lotId: lot.id,
    codigoRz,
    codigoMl: product.codigoMl || product.sku || "",
    status: item.qtdConferida > item.qtdEsperada ? "excedente" : "ok",
    createdAt: new Date().toISOString()
  };
  if (item.qtdConferida > item.qtdEsperada && item.tipoItem === "esperado") item.tipoItem = "excedente_outro_rz";
  if (product.origem === "excedente_externo") product.qtdTotal += 1;
  db.scans.push(scan);
  await writeDb(db);
  return { scan, item: { ...item, product }, product, lot: summarizeLot(scopeDbToLotRz(db, lot.id, codigoRz), lot, true) };
}

// Lista sem o codigo da etiqueta (ex.: eShop do Mercado Livre): o operador bipa a caixa, o codigo
// nao existe no lote e ele escolhe a linha da lista. O codigo vira o Codigo ML da linha, para as
// proximas caixas cairem nela em vez de virar excedente duplicado. Nao conta a peca: a tela bipa
// de novo pelo caminho normal (entrada no Bling, etiqueta).
function isSheetProduct(product) {
  return (product?.origem || "planilha") === "planilha";
}

function codeOwnerSku(products, productId, code) {
  const owner = products.find((candidate) =>
    candidate.id !== productId && (normalizeCode(candidate.codigoMl) === code || normalizeCode(candidate.sku) === code)
  );
  return owner ? owner.sku || owner.codigoMl || "outro produto" : "";
}

export async function linkLotRzItemCode({ userId, lotId, codigoRz, itemId, codigoMl }) {
  await ensureStore();
  const code = normalizeCode(codigoMl);
  if (!code) throw new Error("Informe o codigo bipado.");
  if (hasPostgres()) return linkLotRzItemCodePg({ userId, lotId, codigoRz, itemId, code });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const item = (db.rzItems || []).find((candidate) => candidate.id === itemId && candidate.lotId === lot.id && candidate.codigoRz === codigoRz);
  if (!item) throw notFound("Item nao encontrado nesta RZ.");
  const lotProducts = (db.products || []).filter((candidate) => candidate.lotId === lot.id);
  const product = lotProducts.find((candidate) => candidate.id === item.productId);
  if (!product) throw notFound("Produto nao encontrado neste lote.");
  if (!isSheetProduct(product)) throw new Error("So linhas da lista podem receber o codigo bipado.");
  const ownerSku = codeOwnerSku(lotProducts, product.id, code);
  if (ownerSku) throw new Error(`Este codigo ja pertence ao SKU ${ownerSku} neste lote.`);

  const previousCodigoMl = product.codigoMl || "";
  product.codigoMl = code;
  await writeDb(db);
  return { product, previousCodigoMl };
}

async function linkLotRzItemCodePg({ userId, lotId, codigoRz, itemId, code }) {
  const client = await getPgPool().connect();
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nao encontrado.");
    const productResult = await client.query(
      `
        select p.*
        from rz_items ri
        join products p on p.id = ri.product_id
        where ri.id = $1 and ri.lot_id = $2 and ri.codigo_rz = $3
        limit 1
        for update of p
      `,
      [itemId, lot.id, codigoRz]
    );
    const row = productResult.rows[0];
    if (!row) throw notFound("Item nao encontrado nesta RZ.");
    const product = productFromRow(row);
    if (!isSheetProduct(product)) throw new Error("So linhas da lista podem receber o codigo bipado.");
    const ownerResult = await client.query(
      `
        select sku, codigo_ml
        from products
        where lot_id = $1
          and id <> $2
          and (upper(trim(codigo_ml)) = $3 or upper(trim(sku)) = $3)
        limit 1
      `,
      [lot.id, product.id, code]
    );
    const owner = ownerResult.rows[0];
    if (owner) throw new Error(`Este codigo ja pertence ao SKU ${owner.sku || owner.codigo_ml || "outro produto"} neste lote.`);

    await client.query("update products set codigo_ml = $1 where id = $2", [code, product.id]);
    await client.query("commit");
    return { product: { ...product, codigoMl: code }, previousCodigoMl: product.codigoMl || "" };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function decrementLotRzScan({ userId, lotId, codigoRz, codigoMl }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  if (!normalizedMl) throw new Error("Informe o CÃ³digo ML para diminuir.");

  if (hasPostgres()) return decrementLotRzScanPg({ userId, lotId, codigoRz, codigoMl: normalizedMl });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nÃ£o encontrado.");

  const rzItems = db.rzItems.filter((item) => item.lotId === lot.id && item.codigoRz === codigoRz);
  const sameRzItems = findRzItemsByScannedCode(rzItems, db.products, normalizedMl);
  const sameRzItem = chooseRzItemForDecrement(sameRzItems);
  if (!sameRzItem) throw notFound("CÃ³digo ML nÃ£o encontrado neste RZ.");
  if (sameRzItem.qtdConferida <= 0) throw new Error("Este CÃ³digo ML jÃ¡ estÃ¡ com quantidade conferida zerada.");

  sameRzItem.qtdConferida -= 1;
  const product = db.products.find((item) => item.id === sameRzItem.productId);
  if (product?.origem === "excedente_externo") product.qtdTotal = Math.max(0, Number(product.qtdTotal || 0) - 1);
  if (sameRzItem.tipoItem === "excedente_outro_rz" && sameRzItem.qtdConferida <= sameRzItem.qtdEsperada) {
    sameRzItem.tipoItem = "esperado";
  }

  const scan = {
    id: randomUUID(),
    lotId: lot.id,
    codigoRz,
    codigoMl: normalizedMl,
    status: "diminuido",
    createdAt: new Date().toISOString()
  };
  db.scans.push(scan);
  await writeDb(db);
  return { scan, lot: summarizeLot(db, lot, true) };
}

export async function decrementDiverseLotItemQuantity({ userId, lotId, codigoRz, codigoMl }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  const normalizedRz = String(codigoRz || "").trim().toUpperCase();
  if (!normalizedMl) throw new Error("Informe o Codigo ML para diminuir.");
  if (!normalizedRz) throw new Error("Informe a remessa.");

  if (hasPostgres()) return decrementDiverseLotItemQuantityPg({ userId, lotId, codigoRz: normalizedRz, codigoMl: normalizedMl });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");

  const rzItems = db.rzItems.filter((item) => item.lotId === lot.id && item.codigoRz === normalizedRz);
  const matches = findRzItemsByScannedCode(rzItems, db.products, normalizedMl);
  const productIds = new Set(matches.map((item) => item.productId).filter(Boolean));
  if (productIds.size > 1) throw new Error("Codigo corresponde a mais de um produto nesta remessa.");
  const item = matches[0];
  if (!item) throw notFound("Produto nao encontrado nesta remessa.");
  if (!isNoSheetRzItem(item)) throw new Error("Esta diminuicao esta disponivel apenas para itens sem planilha.");
  if (Number(item.qtdEsperada || 0) <= 0) throw new Error("Este produto ja esta com quantidade zerada.");

  const product = db.products.find((candidate) => candidate.id === item.productId);
  item.qtdEsperada = Math.max(0, Number(item.qtdEsperada || 0) - 1);
  item.valorTotal = roundMoney(item.qtdEsperada * Number(product?.valorUnit || 0));
  if (product) product.qtdTotal = Math.max(0, Number(product.qtdTotal || 0) - 1);
  if (item.qtdEsperada <= 0 && Number(item.qtdConferida || 0) <= 0) {
    db.rzItems = db.rzItems.filter((candidate) => candidate.id !== item.id);
    const stillUsed = db.rzItems.some((candidate) => candidate.productId === item.productId);
    if (!stillUsed) db.products = db.products.filter((candidate) => candidate.id !== item.productId);
  }

  db.scans.push({
    id: randomUUID(),
    lotId: lot.id,
    codigoRz: normalizedRz,
    codigoMl: normalizedMl,
    status: "quantidade_diminuida",
    createdAt: new Date().toISOString()
  });
  await writeDb(db);
  return { lot: summarizeLot(db, lot, true) };
}

export async function createExternalExcess({ userId, createdByUserId = userId, operatorUserId = null, lotId, codigoRz, codigoMl }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  if (hasPostgres()) return createExternalExcessPg({ userId, createdByUserId, operatorUserId, lotId, codigoRz, codigoMl: normalizedMl });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nÃ£o encontrado.");

  const history = findExternalExcessHistory(db, userId, lot.id, normalizedMl, 1)[0];
  if (!history) throw notFound("Codigo ML nao encontrado no banco historico.");

  const existing = db.products.find((product) => product.lotId === lot.id && product.codigoMl === normalizedMl);
  if (existing) throw new Error("Este CÃ³digo ML jÃ¡ existe no lote atual.");

  const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);
  const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
  const { product, item } = buildExternalExcessRecords(lot, history, codigoRz, normalizedMl, { createdByUserId, operatorUserId, sku: reservation.sku });
  consumeSkuReservationInDb(reservation, product.id);
  db.products.push(product);
  db.rzItems.push(item);
  ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
  await writeDb(db);
  return { product, lot: summarizeLot(db, lot, true) };
}

export async function createManualExternalExcess({ userId, createdByUserId = userId, operatorUserId = null, lotId, codigoRz, codigoMl, manualProduct }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  if (!normalizedMl) throw new Error("Informe o Codigo ML.");
  if (hasPostgres()) return createManualExternalExcessPg({ userId, createdByUserId, operatorUserId, lotId, codigoRz, codigoMl: normalizedMl, manualProduct });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");

  const existing = db.products.find((product) => product.lotId === lot.id && product.codigoMl === normalizedMl);
  if (existing) throw new Error("Este Codigo ML ja existe no lote atual.");

  const sourceManual = normalizeManualProduct(manualProduct, normalizedMl);
  const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);
  const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
  const { product, item } = buildExternalExcessRecords(lot, sourceManual, codigoRz, normalizedMl, { createdByUserId, operatorUserId, sku: reservation.sku });
  consumeSkuReservationInDb(reservation, product.id);
  db.products.push(product);
  db.rzItems.push(item);
  mergePendingCatalogRequest(db.catalogRequests, buildCatalogRequest({ userId, createdByUserId, operatorUserId, lot, product, type: "create", payload: sourceManual }));
  db.scans.push({
    id: randomUUID(),
    lotId: lot.id,
    codigoRz,
    codigoMl: normalizedMl,
    status: "cadastro_manual",
    createdAt: new Date().toISOString()
  });
  ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
  await writeDb(db);
  return { status: "cadastro_manual", product, lot: summarizeLot(db, lot, true) };
}

export async function getExternalExcessProduct({ userId, lotId, codigoRz, codigoMl }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  if (!normalizedMl) throw new Error("Informe o Codigo ML.");
  if (hasPostgres()) return getExternalExcessProductPg({ userId, lotId, codigoRz, codigoMl: normalizedMl });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");

  const item = db.rzItems.find((candidate) => {
    const product = db.products.find((entry) => entry.id === candidate.productId);
    return (
      candidate.lotId === lot.id &&
      candidate.codigoRz === codigoRz &&
      candidate.tipoItem === "excedente_externo" &&
      product?.codigoMl === normalizedMl &&
      product?.origem === "excedente_externo"
    );
  });
  if (!item) throw notFound("Excedente externo nao encontrado nesta RZ.");
  return db.products.find((product) => product.id === item.productId);
}

export async function deleteExternalExcess({ userId, lotId, codigoRz, codigoMl }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  if (!normalizedMl) throw new Error("Informe o Codigo ML.");
  if (hasPostgres()) return deleteExternalExcessPg({ userId, lotId, codigoRz, codigoMl: normalizedMl });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");

  const product = await getExternalExcessProduct({ userId, lotId, codigoRz, codigoMl: normalizedMl });
  db.products = db.products.filter((candidate) => candidate.id !== product.id);
  db.rzItems = db.rzItems.filter((candidate) => candidate.productId !== product.id);
  db.scans.push({
    id: randomUUID(),
    lotId: lot.id,
    codigoRz,
    codigoMl: normalizedMl,
    status: "excedente_excluido",
    createdAt: new Date().toISOString()
  });
  await writeDb(db);
  return { product, lot: summarizeLot(db, lot, true) };
}

export async function addDiverseLotItem({ userId, createdByUserId = userId, operatorUserId = null, lotId, codigoMl, codigoRz, manualProduct, valorUnitOverride, quantidade = 1, preview = false, allowDuplicate = false }) {
  await ensureStore();
  const normalizedMl = normalizeCode(codigoMl);
  const normalizedRz = String(codigoRz || "").trim().toUpperCase();
  if (!normalizedMl) throw new Error("Informe o CÃƒÂ³digo ML.");
  if (!normalizedRz) throw new Error("Informe o RZ.");
  const expectedQuantity = normalizeExpectedQuantity(quantidade);
  if (hasPostgres()) return addDiverseLotItemPg({ userId, createdByUserId, operatorUserId, lotId, codigoMl: normalizedMl, codigoRz: normalizedRz, manualProduct, valorUnitOverride, quantidade: expectedQuantity, preview, allowDuplicate });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nÃƒÂ£o encontrado.");
  const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);

  const existing = db.products.find((product) => product.lotId === lot.id && product.codigoMl === normalizedMl);
  if (existing && preview) return { status: "preview_existing", product: existing, lot: summarizeLot(db, lot, true) };
  if (existing) {
    if (!allowDuplicate) {
      const error = new Error("SKU ja cadastrado neste lote. Confirme que deseja somar quantidade antes de continuar.");
      error.status = 409;
      error.code = "duplicate_requires_confirmation";
      throw error;
    }
    const item = db.rzItems.find((candidate) => candidate.productId === existing.id && candidate.codigoRz === normalizedRz);
    if (item) {
      if (Number(item.qtdConferida || 0) >= Number(item.qtdEsperada || 0)) {
        const moved = isPalletRzItemType(item.tipoItem)
          ? takePendingSheetUnitInDb(db, { lotId: lot.id, productId: existing.id, codigoRz: normalizedRz })
          : null;
        if (!moved) throw new Error("Quantidade prevista ja conferida para este SKU.");
        item.qtdEsperada += 1;
        item.qtdConferida += 1;
        item.valorTotal = roundMoney(Number(item.valorTotal || 0) + moved.unitValue);
        await writeDb(db);
        return { status: "conferido_rz", product: existing, quantityApplied: 1, stockEntryRequired: true, movedFromRz: moved.codigoRz, lot: summarizeLot(db, lot, true) };
      }
      item.qtdConferida += 1;
      await writeDb(db);
      return { status: "conferido_rz", product: existing, quantityApplied: 1, stockEntryRequired: true, lot: summarizeLot(db, lot, true) };
    }
    const moved = takePendingSheetUnitInDb(db, { lotId: lot.id, productId: existing.id, codigoRz: normalizedRz });
    if (moved) {
      db.rzItems.push({ ...buildDiverseRzItem(lot, existing, normalizedRz, { quantidade: 1, qtdConferida: 1 }), valorTotal: moved.unitValue });
      await writeDb(db);
      return { status: "mesmo_sku_novo_rz", product: existing, quantityApplied: 1, movedFromRz: moved.codigoRz, lot: summarizeLot(db, lot, true) };
    }
    db.rzItems.push(buildDiverseRzItem(lot, existing, normalizedRz, { quantidade: expectedQuantity, qtdConferida: 1 }));
    existing.qtdTotal += expectedQuantity;
    await writeDb(db);
    return { status: "mesmo_sku_novo_rz", product: existing, quantityApplied: 1, lot: summarizeLot(db, lot, true) };
  }

  const history = findApprovedProductHistory(db, userId, lot.id, normalizedMl)[0];
  const previousHistory = history ? null : findProductHistory(db, userId, lot.id, normalizedMl)[0];
  const source = history || previousHistory || findCatalogProduct(db, normalizedMl);
  if (!existing && source && preview) {
    return { status: "preview", product: { ...source, codigoMl: normalizedMl }, source: history || previousHistory ? "historico" : "catalogo_oculto", lot: summarizeLot(db, lot, true) };
  }
  if (previousHistory) {
    const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
    const { product, item } = buildDiverseLotRecords(lot, previousHistory, normalizedMl, normalizedRz, { valorUnitOverride, createdByUserId, operatorUserId, sku: reservation.sku, quantidade: expectedQuantity, qtdConferida: 1 });
    consumeSkuReservationInDb(reservation, product.id);
    db.products.push(product);
    db.rzItems.push(item);
    ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
    await writeDb(db);
    return { status: "criado", product, parent: previousHistory, source: "historico", quantityApplied: 1, lot: summarizeLot(db, lot, true) };
  }
  if (!history && source) {
    const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
    const { product, item } = buildDiverseLotRecords(lot, source, normalizedMl, normalizedRz, { valorUnitOverride, createdByUserId, operatorUserId, sku: reservation.sku, quantidade: expectedQuantity, qtdConferida: 1 });
    consumeSkuReservationInDb(reservation, product.id);
    db.products.push(product);
    db.rzItems.push(item);
    ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
    await writeDb(db);
    return { status: "criado", product, parent: null, source: "catalogo_oculto", quantityApplied: 1, lot: summarizeLot(db, lot, true) };
  }
  if (!history && manualProduct) {
    const sourceManual = normalizeManualProduct(manualProduct, normalizedMl);
    const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
    const { product, item } = buildDiverseLotRecords(lot, sourceManual, normalizedMl, normalizedRz, { origem: "lote_sem_planilha_manual", createdByUserId, operatorUserId, sku: reservation.sku, quantidade: expectedQuantity, qtdConferida: 1 });
    consumeSkuReservationInDb(reservation, product.id);
    db.products.push(product);
    db.rzItems.push(item);
    mergePendingCatalogRequest(db.catalogRequests, buildCatalogRequest({ userId, createdByUserId, operatorUserId, lot, product, type: "create", payload: sourceManual }));
    ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
    await writeDb(db);
    return { status: "cadastro_manual", product, quantityApplied: 1, lot: summarizeLot(db, lot, true) };
  }

  if (!history) {
    const error = new Error("Codigo ML nao encontrado no banco historico. Preencha o cadastro manual para seguir.");
    error.status = 404;
    error.code = "manual_required";
    throw error;
  }

  const reservation = ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
  const { product, item } = buildDiverseLotRecords(lot, history, normalizedMl, normalizedRz, { valorUnitOverride, createdByUserId, operatorUserId, sku: reservation.sku, quantidade: expectedQuantity, qtdConferida: 1 });
  consumeSkuReservationInDb(reservation, product.id);
  db.products.push(product);
  db.rzItems.push(item);
  ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId: reservationOperatorId });
  await writeDb(db);
  return { status: "criado", product, parent: history, quantityApplied: 1, lot: summarizeLot(db, lot, true) };
}

export async function suggestCatalogUpdate({ userId, createdByUserId = userId, operatorUserId = null, lotId, productId, payload }) {
  await ensureStore();
  if (hasPostgres()) return suggestCatalogUpdatePg({ userId, createdByUserId, operatorUserId, lotId, productId, payload });

  const db = await readDb();
  const lot = getUserLotFromDb(db, userId, lotId);
  if (!lot) throw notFound("Lote nao encontrado.");
  const product = db.products.find((item) => item.id === productId && item.lotId === lot.id);
  if (!product) throw notFound("Produto nao encontrado.");
  const normalized = normalizeManualProduct({ ...product, ...payload }, product.codigoMl);
  mergePendingCatalogRequest(db.catalogRequests, buildCatalogRequest({ userId, createdByUserId, operatorUserId, lot, product, type: "update", payload: normalized }));
  await writeDb(db);
  return { ok: true };
}

export async function listCatalogRequestsForAdmin() {
  await ensureStore();
  if (hasPostgres()) {
    const [result, usersResult] = await Promise.all([
      query(`
      select cr.*, u.name as user_name, u.email as user_email
      from catalog_requests cr
      left join users u on u.id = cr.user_id
      where cr.status = 'pending'
        and upper(trim(cr.codigo_ml)) ~ '^[A-Z]{4}[0-9]{5}$'
      order by cr.created_at desc
    `),
      query("select id, name, email, created_at from users")
    ]);
    const usersById = new Map(usersResult.rows.map((row) => [row.id, sanitizeUser(userFromRow(row))]));
    return result.rows.map((row) => withCatalogReviewSignals(enrichCatalogRequestDoubleChecks(catalogRequestFromRow(row), usersById)));
  }

  const db = await readDb();
  const usersById = new Map(db.users.map((user) => [user.id, sanitizeUser(user)]));
  return (db.catalogRequests || [])
    .filter((request) => request.status === "pending" && isStandardMlCode(request.codigoMl))
    .map((request) => withCatalogReviewSignals(enrichCatalogRequestDoubleChecks({
      ...request,
      user: usersById.get(request.userId) || null
    }, usersById)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function withCatalogReviewSignals(request) {
  return { ...request, reviewSignals: computeCatalogReviewSignals(request) };
}

export async function listRejectedCatalogRequestsForAdmin() {
  await ensureStore();
  if (hasPostgres()) {
    const [result, usersResult] = await Promise.all([
      query(`
      select crr.*, u.name as user_name, u.email as user_email
      from catalog_rejected_requests crr
      left join users u on u.id = crr.user_id
      where upper(trim(crr.codigo_ml)) ~ '^[A-Z]{4}[0-9]{5}$'
      order by crr.rejected_at desc
      limit 200
    `),
      query("select id, name, email, created_at from users")
    ]);
    const usersById = new Map(usersResult.rows.map((row) => [row.id, sanitizeUser(userFromRow(row))]));
    return result.rows.map((row) => enrichCatalogRequestDoubleChecks({
      ...catalogRejectedRequestFromRow(row),
      user: row.user_name || row.user_email ? { name: row.user_name || "", email: row.user_email || "" } : null
    }, usersById));
  }

  const db = await readDb();
  const usersById = new Map(db.users.map((user) => [user.id, sanitizeUser(user)]));
  return (db.catalogRejectedRequests || [])
    .filter((request) => isStandardMlCode(request.codigoMl))
    .map((request) => enrichCatalogRequestDoubleChecks({
      ...request,
      user: usersById.get(request.userId) || null
    }, usersById))
    .sort((a, b) => String(b.rejectedAt || "").localeCompare(String(a.rejectedAt || "")))
    .slice(0, 200);
}

export async function listCatalogProductsForAdmin(search = "") {
  await ensureStore();
  const term = String(search || "").trim();
  if (hasPostgres()) {
    const params = [];
    let where = "";
    if (term) {
      where = `where ${sqlAllTermsCondition("lower(concat_ws(' ', codigo_ml, descricao, ean))", term, params)}`;
    }
    const result = await query(
      `select * from catalog_products ${where} order by updated_at desc, codigo_ml asc limit 200`,
      params
    );
    return result.rows.map(catalogProductFromRow);
  }

  const normalized = term.toLowerCase();
  return (await readDb()).catalogProducts
    .filter((product) => {
      if (!normalized) return true;
      return searchTermsMatch([product.codigoMl, product.descricao, product.ean].join(" "), term);
    })
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
    .slice(0, 200);
}

export async function countCatalogProductsForAdmin(search = "") {
  await ensureStore();
  const term = String(search || "").trim();
  if (hasPostgres()) {
    const params = [];
    const where = term ? `where ${sqlAllTermsCondition("lower(concat_ws(' ', codigo_ml, descricao, ean))", term, params)}` : "";
    const result = await query(`select count(*)::int as total from catalog_products ${where}`, params);
    return result.rows[0]?.total || 0;
  }

  const products = (await readDb()).catalogProducts || [];
  if (!term) return products.length;
  return products.filter((product) => searchTermsMatch([product.codigoMl, product.descricao, product.ean].join(" "), term)).length;
}

export async function deleteCatalogProductForAdmin(productId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query("delete from catalog_products where id = $1 returning id", [productId]);
    if (!result.rows.length) throw notFound("Produto do banco historico nao encontrado.");
    return { ok: true };
  }

  const db = await readDb();
  const before = db.catalogProducts.length;
  db.catalogProducts = db.catalogProducts.filter((product) => product.id !== productId);
  if (db.catalogProducts.length === before) throw notFound("Produto do banco historico nao encontrado.");
  await writeDb(db);
  return { ok: true };
}

export async function reviewCatalogRequest(requestId, action, options = {}) {
  await ensureStore();
  if (hasPostgres()) return reviewCatalogRequestPg(requestId, action, options);

  const db = await readDb();
  applyCatalogReview(db, requestId, action, options);
  await writeDb(db);
  return { ok: true };
}

function applyCatalogReview(db, requestId, action, options = {}) {
  const request = (db.catalogRequests || []).find((item) => item.id === requestId);
  if (!request) throw notFound("Sugestao nao encontrada.");
  if (request.status !== "pending") throw new Error("Esta sugestao ja foi analisada.");
  if (!isStandardMlCode(request.codigoMl)) throw new Error("Codigo ML fora do padrao aceito para sugestoes.");

  if (action === "approve") {
    upsertCatalogProduct(db, selectCatalogApprovalPayload(request, options.selectedCheckId));
    db.catalogRequests = (db.catalogRequests || []).filter((item) => item.id !== requestId);
  } else if (action === "reject") {
    const reviewedAt = new Date().toISOString();
    db.catalogRejectedRequests = db.catalogRejectedRequests || [];
    db.catalogRejectedRequests.push(buildRejectedCatalogRequest(request, reviewedAt));
    db.catalogRequests = (db.catalogRequests || []).filter((item) => item.id !== requestId);
  } else {
    throw new Error("Acao invalida.");
  }
}

// Revisa varias sugestoes de uma vez. Cada item e independente: uma falha nao desfaz as outras.
export async function reviewCatalogRequests(items, action) {
  await ensureStore();
  if (!["approve", "reject"].includes(action)) throw new Error("Acao invalida.");
  const list = (Array.isArray(items) ? items : [])
    .map((item) => ({ id: String(item?.id || ""), selectedCheckId: item?.selectedCheckId || "base" }))
    .filter((item) => item.id);
  const done = [];
  const failed = [];

  if (hasPostgres()) {
    for (const item of list) {
      try {
        await reviewCatalogRequestPg(item.id, action, { selectedCheckId: item.selectedCheckId });
        done.push(item.id);
      } catch (error) {
        failed.push({ id: item.id, error: error.message });
      }
    }
    return { done, failed };
  }

  const db = await readDb();
  for (const item of list) {
    try {
      applyCatalogReview(db, item.id, action, { selectedCheckId: item.selectedCheckId });
      done.push(item.id);
    } catch (error) {
      failed.push({ id: item.id, error: error.message });
    }
  }
  if (done.length) await writeDb(db);
  return { done, failed };
}

export async function searchProducts(userId, search) {
  await ensureStore();
  const queryText = String(search || "").trim();
  const normalizedQuery = normalizeCode(queryText);
  const terms = normalizeSearchTerms(queryText);
  if (!normalizedQuery || !terms.length) return [];
  if (hasPostgres()) {
    const params = [userId];
    const haystack = "lower(concat_ws(' ', p.codigo_ml, p.sku, p.descricao, p.ean, p.link, p.foto, l.nome_arquivo))";
    const termWhere = sqlAllTermsCondition(haystack, queryText, params);
    params.push(normalizedQuery);
    const exactParam = params.length;
    const result = await query(
      `
        select
          p.*,
          l.id as lot__id,
          l.user_id as lot__user_id,
          l.nome_arquivo as lot__nome_arquivo,
          l.percentual_arremate as lot__percentual_arremate,
          l.custo_medio_unitario as lot__custo_medio_unitario,
          l.tipo_custo as lot__tipo_custo,
          l.percentual_custo as lot__percentual_custo,
          l.fornecedor as lot__fornecedor,
          l.prefixo_sku as lot__prefixo_sku,
          l.proximo_sequencial_sku as lot__proximo_sequencial_sku,
          l.created_at as lot__created_at,
          coalesce(array_agg(ri.codigo_rz order by ri.codigo_rz) filter (where ri.id is not null), '{}') as rzs
        from products p
        join lots l on l.id = p.lot_id
        left join rz_items ri on ri.product_id = p.id
        where l.user_id = $1
          and (
            ${termWhere}
            or upper(trim(p.codigo_ml)) = $${exactParam}
            or upper(trim(p.sku)) = $${exactParam}
            or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = $${exactParam}
            or upper(trim(p.ean)) = $${exactParam}
            or exists (
              select 1 from rz_items ri_match
              where ri_match.product_id = p.id
                and upper(trim(ri_match.codigo_rz)) = $${exactParam}
            )
          )
        group by p.id, l.id
        order by
          case
            when upper(trim(p.codigo_ml)) = $${exactParam} then 0
            when upper(trim(p.ean)) = $${exactParam} then 1
            when upper(trim(p.sku)) = $${exactParam} then 2
            else 3
          end,
          p.created_at desc
        limit 80
      `,
      params
    );
    return result.rows.map((row) => ({
      ...productFromRow(row),
      lot: lotFromPrefixedRow(row, "lot__"),
      rzs: row.rzs || []
    }));
  }

  const db = await readDb();
  const lotsById = new Map(db.lots.filter((lot) => lot.userId === userId).map((lot) => [lot.id, lot]));
  return (db.products || [])
    .filter((product) => lotsById.has(product.lotId) && productMatchesProductSearch(product, queryText, db, lotsById))
    .sort((a, b) => productSearchRank(a, normalizedQuery) - productSearchRank(b, normalizedQuery) || String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 80)
    .map((product) => ({
      ...product,
      lot: lotsById.get(product.lotId),
      rzs: db.rzItems.filter((item) => item.productId === product.id).map((item) => item.codigoRz)
    }));
}

function productMatchesProductSearch(product, search, db, lotsById) {
  const normalized = normalizeCode(search);
  const rzText = (db.rzItems || [])
    .filter((item) => item.productId === product.id)
    .map((item) => item.codigoRz)
    .join(" ");
  const lot = lotsById.get(product.lotId);
  return [
    product.codigoMl,
    product.sku,
    product.ean
  ].some((value) => normalizeCode(value) === normalized)
    || normalizeCode((product.sku || "").replace(/[^0-9A-Z .$/+%-]/gi, "-")) === normalized
    || searchTermsMatch([
      product.codigoMl,
      product.sku,
      product.descricao,
      product.ean,
      product.link,
      product.foto,
      lot?.nomeArquivo,
      rzText
    ].join(" "), search);
}

function productSearchRank(product, normalizedQuery) {
  if (normalizeCode(product.codigoMl) === normalizedQuery) return 0;
  if (normalizeCode(product.ean) === normalizedQuery) return 1;
  if (normalizeCode(product.sku) === normalizedQuery) return 2;
  if (normalizeCode((product.sku || "").replace(/[^0-9A-Z .$/+%-]/gi, "-")) === normalizedQuery) return 2;
  return 3;
}

export async function getUserProductWithLot(userId, productId) {
  await ensureStore();
  if (hasPostgres()) {
    const result = await query(
      `
        select
          p.*,
          l.id as lot__id,
          l.user_id as lot__user_id,
          l.nome_arquivo as lot__nome_arquivo,
          l.percentual_arremate as lot__percentual_arremate,
          l.custo_medio_unitario as lot__custo_medio_unitario,
          l.tipo_custo as lot__tipo_custo,
          l.percentual_custo as lot__percentual_custo,
          l.fornecedor as lot__fornecedor,
          l.prefixo_sku as lot__prefixo_sku,
          l.proximo_sequencial_sku as lot__proximo_sequencial_sku,
          l.created_at as lot__created_at
        from products p
        join lots l on l.id = p.lot_id
        where p.id = $1 and l.user_id = $2
        limit 1
      `,
      [productId, userId]
    );
    const row = result.rows[0];
    return row ? { product: productFromRow(row), lot: lotFromPrefixedRow(row, "lot__") } : null;
  }

  const db = await readDb();
  const product = db.products.find((item) => item.id === productId);
  const lot = product && db.lots.find((item) => item.id === product.lotId && item.userId === userId);
  return product && lot ? { product, lot } : null;
}

// Categoria que este produto ja tem em outro cadastro da mesma conta: mesmo Codigo ML em outro lote,
// depois o catalogo aprovado, depois a mesma descricao. Nunca olha produtos de outras contas.
export async function findKnownProductCategory(userId, { productId = "", codigoMl = "", descricao = "" } = {}) {
  await ensureStore();
  const code = String(codigoMl || "").trim().toUpperCase();
  const description = String(descricao || "").trim().toLowerCase();
  const pick = (row, source) => (row && String(row.categoria || "").trim()
    ? { categoria: String(row.categoria).trim(), subcategoria: String(row.subcategoria || "").trim(), ncm: String(row.ncm || "").trim(), source }
    : null);

  if (hasPostgres()) {
    if (code) {
      const sameCode = await query(
        `
          select p.categoria, p.subcategoria, p.ncm
          from products p
          join lots l on l.id = p.lot_id
          where l.user_id = $1
            and p.id::text <> $2
            and upper(trim(p.codigo_ml)) = $3
            and trim(coalesce(p.categoria, '')) <> ''
          order by p.created_at desc
          limit 1
        `,
        [userId, String(productId || ""), code]
      );
      const found = pick(sameCode.rows[0], "mesmo_codigo");
      if (found) return found;
      const catalog = await query(
        "select categoria, subcategoria, ncm from catalog_products where upper(trim(codigo_ml)) = $1 and trim(coalesce(categoria, '')) <> '' limit 1",
        [code]
      );
      const fromCatalog = pick(catalog.rows[0], "catalogo");
      if (fromCatalog) return fromCatalog;
    }
    if (description) {
      const sameDescription = await query(
        `
          select p.categoria, p.subcategoria, p.ncm
          from products p
          join lots l on l.id = p.lot_id
          where l.user_id = $1
            and p.id::text <> $2
            and lower(trim(p.descricao)) = $3
            and trim(coalesce(p.categoria, '')) <> ''
          order by p.created_at desc
          limit 1
        `,
        [userId, String(productId || ""), description]
      );
      return pick(sameDescription.rows[0], "mesma_descricao");
    }
    return null;
  }

  const db = await readDb();
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  const candidates = (db.products || [])
    .filter((product) => lotIds.has(product.lotId) && product.id !== productId && String(product.categoria || "").trim())
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  if (code) {
    const found = pick(candidates.find((product) => String(product.codigoMl || "").trim().toUpperCase() === code), "mesmo_codigo");
    if (found) return found;
    const fromCatalog = pick(findCatalogProduct(db, code), "catalogo");
    if (fromCatalog) return fromCatalog;
  }
  if (description) {
    return pick(candidates.find((product) => String(product.descricao || "").trim().toLowerCase() === description), "mesma_descricao");
  }
  return null;
}

export async function createLabel(userId, productId, quantity = 1) {
  await ensureStore();
  const labelQuantity = Math.max(1, Math.round(Number(quantity || 1)));
  if (hasPostgres()) {
    const result = await query(
      `
        select
          p.*,
          l.id as lot__id,
          l.user_id as lot__user_id,
          l.nome_arquivo as lot__nome_arquivo,
          l.percentual_arremate as lot__percentual_arremate,
          l.custo_medio_unitario as lot__custo_medio_unitario,
          l.tipo_custo as lot__tipo_custo,
          l.percentual_custo as lot__percentual_custo,
          l.fornecedor as lot__fornecedor,
          l.prefixo_sku as lot__prefixo_sku,
          l.proximo_sequencial_sku as lot__proximo_sequencial_sku,
          l.created_at as lot__created_at
        from products p
        join lots l on l.id = p.lot_id
        where p.id = $1 and l.user_id = $2
        limit 1
      `,
      [productId, userId]
    );
    const row = result.rows[0];
    if (!row) return null;
    const product = productFromRow(row);
    const lot = lotFromPrefixedRow(row, "lot__");
    const labels = Array.from({ length: labelQuantity }, () => ({
      id: randomUUID(),
      productId: product.id,
      lotId: lot.id,
      userId,
      createdAt: new Date().toISOString()
    }));
    for (const label of labels) {
      await query(
        `insert into labels (id, product_id, lot_id, user_id, created_at)
         values ($1, $2, $3, $4, $5)`,
        [label.id, label.productId, label.lotId, label.userId, label.createdAt]
      );
    }
    return { label: labels[0], labels, product, lot };
  }

  const db = await readDb();
  const product = db.products.find((item) => item.id === productId);
  const lot = product && db.lots.find((item) => item.id === product.lotId && item.userId === userId);
  if (!product || !lot) return null;
  const labels = Array.from({ length: labelQuantity }, () => ({
    id: randomUUID(),
    productId: product.id,
    lotId: lot.id,
    userId,
    createdAt: new Date().toISOString()
  }));
  db.labels.push(...labels);
  await writeDb(db);
  return { label: labels[0], labels, product, lot };
}

async function ensurePgStore() {
  if (shouldSkipPgMigrations()) {
    await assertPgSchemaReady();
    await ensurePgLightweightColumns();
    return;
  }

  await query(`
    create table if not exists users (
      id text primary key,
      tenant_id text not null,
      tenant_name text not null,
      parent_user_id text references users(id) on delete cascade,
      role text not null default 'owner',
      operator_code integer,
      accepted_deposits jsonb not null default '[]'::jsonb,
      triage_access boolean not null default false,
      transfer_access boolean not null default false,
      stock_transfer_acceptance_access boolean not null default false,
      operator_stats_access boolean not null default false,
      large_qr_label_access boolean not null default false,
      view_sale_price_access boolean,
      view_cost_price_access boolean,
      name text not null,
      email text not null unique,
      password_hash text not null,
      created_at timestamptz not null default now()
    );

    create table if not exists lots (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      nome_arquivo text not null,
      percentual_arremate numeric not null,
      custo_medio_unitario numeric not null default 0,
      tipo_custo text not null default 'fixed',
      percentual_custo numeric not null default 0,
      fornecedor text not null,
      prefixo_sku text not null,
      proximo_sequencial_sku integer not null,
      no_sheet_suggestions jsonb not null default '[]'::jsonb,
      created_at timestamptz not null default now()
    );

    create table if not exists products (
      id text primary key,
      lot_id text not null references lots(id) on delete cascade,
      created_by_user_id text references users(id) on delete set null,
      operator_user_id text references users(id) on delete set null,
      codigo_ml text not null,
      sku text not null,
      descricao text not null,
      valor_unit numeric not null default 0,
      preco_custo numeric not null default 0,
      qtd_total integer not null default 0,
      categoria text not null default '',
      subcategoria text not null default '',
      ncm text not null default '',
      ean text not null default '',
      data_validade text not null default '',
      link text not null default '',
      foto text not null default '',
      altura_caixa numeric,
      largura_caixa numeric,
      comprimento_caixa numeric,
      peso_caixa numeric,
      localizacao_estoque text not null default '',
      bling_alert_message text not null default '',
      bling_alert_dismissed boolean not null default false,
      origem text not null default 'planilha',
      split_source_product_id text references products(id) on delete set null,
      created_at timestamptz not null default now()
    );

    create table if not exists catalog_products (
      id text primary key,
      codigo_ml text not null unique,
      descricao text not null,
      valor_unit numeric not null default 0,
      preco_custo numeric not null default 0,
      categoria text not null default '',
      subcategoria text not null default '',
      ncm text not null default '',
      ean text not null default '',
      data_validade text not null default '',
      link text not null default '',
      foto text not null default '',
      altura_caixa numeric,
      largura_caixa numeric,
      comprimento_caixa numeric,
      peso_caixa numeric,
      localizacao_estoque text not null default '',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create table if not exists rz_items (
      id text primary key,
      lot_id text not null references lots(id) on delete cascade,
      product_id text not null references products(id) on delete cascade,
      codigo_rz text not null,
      endereco_wms text not null default '',
      qtd_esperada integer not null default 0,
      qtd_conferida integer not null default 0,
      condicao_grade text not null default '',
      valor_total numeric not null default 0,
      tipo_item text not null default 'esperado',
      created_at timestamptz not null default now()
    );

    create table if not exists scans (
      id text primary key,
      lot_id text not null references lots(id) on delete cascade,
      codigo_rz text not null,
      codigo_ml text not null,
      status text not null,
      history jsonb,
      created_at timestamptz not null default now()
    );

    create table if not exists labels (
      id text primary key,
      product_id text not null references products(id) on delete cascade,
      lot_id text not null references lots(id) on delete cascade,
      user_id text not null references users(id) on delete cascade,
      created_at timestamptz not null default now()
    );

    create table if not exists sku_reservations (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      lot_id text not null references lots(id) on delete cascade,
      operator_user_id text not null,
      sku text not null,
      sequence integer not null,
      status text not null default 'reserved',
      reserved_at timestamptz not null default now(),
      expires_at timestamptz not null,
      consumed_at timestamptz,
      product_id text references products(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create table if not exists bling_integrations (
      user_id text primary key references users(id) on delete cascade,
      client_id text not null default '',
      client_secret text not null default '',
      access_token text not null default '',
      refresh_token text not null default '',
      token_expires_at timestamptz,
      updated_at timestamptz not null default now()
    );

    create table if not exists bling_sync_jobs (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      lot_id text references lots(id) on delete cascade,
      product_id text not null,
      sku text not null,
      type text not null,
      status text not null default 'pending',
      payload jsonb not null default '{}'::jsonb,
      error_message text not null default '',
      attempts integer not null default 0,
      next_run_at timestamptz not null default now(),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (product_id, type)
    );

    create table if not exists app_settings (
      key text primary key,
      value jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default now()
    );

    create table if not exists user_settings (
      user_id text not null references users(id) on delete cascade,
      key text not null,
      value jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (user_id, key)
    );

    create table if not exists transfer_lots (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      name text not null,
      descricao text not null default '',
      deposito_origem text not null,
      deposito_destino text not null,
      grouping_type text not null default 'transferencia',
      status text not null default 'open',
      created_by_user_id text references users(id) on delete set null,
      created_at timestamptz not null default now(),
      synced_at timestamptz,
      received_total integer,
      received_at timestamptz,
      received_by_name text not null default '',
      source text not null default 'manual',
      triage_item_id text,
      diagnosis_condition text not null default '',
      triage_destination text not null default '',
      wms_enabled boolean not null default false,
      wms_prefix text not null default ''
    );

    create table if not exists transfer_items (
      id text primary key,
      transfer_lot_id text not null references transfer_lots(id) on delete cascade,
      triage_item_id text,
      triage_code text not null default '',
      source_lot_id text references lots(id) on delete set null,
      product_id text references products(id) on delete set null,
      codigo_ml text not null,
      sku text not null,
      descricao text not null,
      ean text not null default '',
      diagnosis_condition text not null default '',
      diagnosis_photo text not null default '',
      triage_destination text not null default '',
      quantidade integer not null default 0,
      force_reason text not null default '',
      force_code text not null default '',
      force_at timestamptz,
      created_at timestamptz not null default now()
    );

    create table if not exists transfer_forced_occurrences (
      id text primary key,
      transfer_lot_id text not null references transfer_lots(id) on delete cascade,
      transfer_item_id text references transfer_items(id) on delete set null,
      code text not null,
      reason text not null,
      created_at timestamptz not null default now()
    );

    create table if not exists transfer_divergence_reports (
      id text primary key,
      transfer_lot_id text not null references transfer_lots(id) on delete cascade,
      reporter_user_id text references users(id) on delete set null,
      reporter_name text not null default '',
      type text not null,
      code text not null default '',
      description text not null,
      created_at timestamptz not null default now()
    );

    create table if not exists wms_expedition_orders (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      pedido_numero text not null,
      loja_nome text not null default '',
      bling_pedido_id text not null default '',
      wms_deposit_name text not null default '',
      status text not null default 'open',
      created_at timestamptz not null default now(),
      completed_at timestamptz
    );

    create table if not exists wms_expedition_items (
      id text primary key,
      order_id text not null references wms_expedition_orders(id) on delete cascade,
      sku text not null,
      codigo_ml text not null default '',
      descricao text not null default '',
      ean text not null default '',
      quantidade integer not null default 1,
      quantidade_separada integer not null default 0,
      created_at timestamptz not null default now()
    );

    create table if not exists wms_expedition_reservations (
      id text primary key,
      order_id text not null references wms_expedition_orders(id) on delete cascade,
      item_id text not null references wms_expedition_items(id) on delete cascade,
      wms_location text not null,
      sku text not null default '',
      codigo_ml text not null default '',
      ean text not null default '',
      status text not null default 'active',
      created_at timestamptz not null default now(),
      picked_at timestamptz,
      released_at timestamptz
    );

    create table if not exists wms_expedition_picks (
      id text primary key,
      order_id text not null references wms_expedition_orders(id) on delete cascade,
      item_id text not null references wms_expedition_items(id) on delete cascade,
      wms_location text not null,
      code text not null,
      created_at timestamptz not null default now()
    );

    create table if not exists operator_activities (
      id text primary key,
      owner_user_id text not null references users(id) on delete cascade,
      operator_user_id text not null references users(id) on delete cascade,
      action text not null,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    );

    create table if not exists operator_invites (
      id text primary key,
      owner_user_id text not null references users(id) on delete cascade,
      token_hash text not null unique,
      expires_at timestamptz not null,
      created_at timestamptz not null default now()
    );

    create table if not exists triage_items (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      created_by_user_id text references users(id) on delete set null,
      operator_user_id text references users(id) on delete set null,
      code text not null,
      product_code text not null default '',
      sku text not null default '',
      ean text not null default '',
      asin text not null default '',
      codigo_bling2 text not null default '',
      descricao text not null default '',
      valor_unit numeric not null default 0,
      preco_custo numeric not null default 0,
      serial text not null default '',
      grade_avaliada text not null default '',
      security_seal_code text not null default '',
      altura_caixa numeric,
      largura_caixa numeric,
      comprimento_caixa numeric,
      peso_caixa numeric,
      status text not null default 'aguardando_teste',
      destination text not null default '',
      diagnosis_condition text not null default '',
      diagnosis text not null default '',
      diagnosis_photo text not null default '',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      diagnosed_at timestamptz
    );

    create table if not exists triage_events (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      triage_item_id text not null references triage_items(id) on delete cascade,
      code text not null,
      operator_user_id text references users(id) on delete set null,
      destination text not null default '',
      diagnosis_condition text not null default '',
      diagnosis text not null default '',
      diagnosis_photo text not null default '',
      created_at timestamptz not null default now()
    );

    create table if not exists catalog_requests (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      created_by_user_id text references users(id) on delete set null,
      operator_user_id text references users(id) on delete set null,
      lot_id text references lots(id) on delete set null,
      product_id text references products(id) on delete set null,
      type text not null,
      status text not null default 'pending',
      codigo_ml text not null,
      descricao text not null,
      valor_unit numeric not null default 0,
      preco_custo numeric not null default 0,
      categoria text not null default '',
      subcategoria text not null default '',
      ncm text not null default '',
      ean text not null default '',
      data_validade text not null default '',
      link text not null default '',
      foto text not null default '',
      altura_caixa numeric,
      largura_caixa numeric,
      comprimento_caixa numeric,
      peso_caixa numeric,
      localizacao_estoque text not null default '',
      scope text not null default 'individual',
      alert_message text not null default '',
      double_checks jsonb not null default '[]'::jsonb,
      created_at timestamptz not null default now(),
      reviewed_at timestamptz
    );

    create table if not exists catalog_rejected_requests (
      id text primary key,
      original_request_id text not null,
      user_id text not null,
      created_by_user_id text,
      operator_user_id text,
      lot_id text,
      product_id text,
      type text not null,
      status text not null default 'rejected',
      codigo_ml text not null,
      descricao text not null,
      valor_unit numeric not null default 0,
      preco_custo numeric not null default 0,
      categoria text not null default '',
      subcategoria text not null default '',
      ncm text not null default '',
      ean text not null default '',
      data_validade text not null default '',
      link text not null default '',
      foto text not null default '',
      altura_caixa numeric,
      largura_caixa numeric,
      comprimento_caixa numeric,
      peso_caixa numeric,
      localizacao_estoque text not null default '',
      scope text not null default 'individual',
      alert_message text not null default '',
      double_checks jsonb not null default '[]'::jsonb,
      created_at timestamptz not null,
      rejected_at timestamptz not null default now()
    );

    alter table users add column if not exists tenant_id text;
    alter table users add column if not exists tenant_name text;
    alter table users add column if not exists parent_user_id text references users(id) on delete cascade;
    alter table users add column if not exists role text not null default 'owner';
    alter table users add column if not exists operator_code integer;
    alter table users add column if not exists accepted_deposits jsonb not null default '[]'::jsonb;
    alter table users add column if not exists triage_access boolean not null default false;
    alter table users add column if not exists transfer_access boolean not null default false;
    alter table users add column if not exists stock_transfer_acceptance_access boolean not null default false;
    alter table users add column if not exists operator_stats_access boolean not null default false;
    alter table users add column if not exists large_qr_label_access boolean not null default false;
    alter table users add column if not exists view_sale_price_access boolean;
    alter table users add column if not exists view_cost_price_access boolean;
    update users set tenant_id = id where tenant_id is null or tenant_id = '';
    update users set tenant_name = name where tenant_name is null or tenant_name = '';
    update users set role = 'operator' where parent_user_id is not null and (role is null or role = 'owner');
    with numbered_operators as (
      select
        id,
        1000 + row_number() over (partition by parent_user_id order by created_at asc, id asc) as generated_code
      from users
      where parent_user_id is not null and operator_code is null
    )
    update users u
    set operator_code = n.generated_code
    from numbered_operators n
    where u.id = n.id;
    alter table users alter column tenant_id set not null;
    alter table users alter column tenant_name set not null;
    alter table lots add column if not exists custo_medio_unitario numeric not null default 0;
    alter table lots add column if not exists tipo_custo text not null default 'fixed';
    alter table lots add column if not exists percentual_custo numeric not null default 0;
    alter table lots add column if not exists no_sheet_suggestions jsonb not null default '[]'::jsonb;
    alter table lots add column if not exists oculto_operadores boolean not null default false;
    alter table lots add column if not exists leilao boolean not null default false;
    alter table lots add column if not exists baixa_automatica_pallet boolean not null default false;
    alter table scans add column if not exists pallet_aberto text;
    alter table products add column if not exists ean text not null default '';
    alter table products add column if not exists ncm text not null default '';
    alter table products add column if not exists data_validade text not null default '';
    alter table products add column if not exists link text not null default '';
    alter table products add column if not exists foto text not null default '';
    alter table products add column if not exists created_by_user_id text references users(id) on delete set null;
    alter table products add column if not exists operator_user_id text references users(id) on delete set null;
    alter table products add column if not exists altura_caixa numeric;
    alter table products add column if not exists largura_caixa numeric;
    alter table products add column if not exists comprimento_caixa numeric;
    alter table products add column if not exists peso_caixa numeric;
    alter table products add column if not exists localizacao_estoque text not null default '';
    alter table products add column if not exists bling_alert_message text not null default '';
    alter table products add column if not exists bling_alert_dismissed boolean not null default false;
    alter table products add column if not exists split_source_product_id text references products(id) on delete set null;
    alter table sku_reservations add column if not exists operator_user_id text not null default '';
    alter table sku_reservations add column if not exists consumed_at timestamptz;
    alter table sku_reservations add column if not exists product_id text references products(id) on delete set null;
    alter table bling_sync_jobs add column if not exists payload jsonb not null default '{}'::jsonb;
    alter table bling_sync_jobs add column if not exists error_message text not null default '';
    alter table bling_sync_jobs add column if not exists attempts integer not null default 0;
    alter table bling_sync_jobs add column if not exists next_run_at timestamptz not null default now();
    alter table bling_sync_jobs alter column lot_id drop not null;
    alter table bling_sync_jobs drop constraint if exists bling_sync_jobs_product_id_fkey;
    create unique index if not exists bling_sync_jobs_product_type_idx on bling_sync_jobs(product_id, type);
    alter table catalog_products add column if not exists ean text not null default '';
    alter table catalog_products add column if not exists ncm text not null default '';
    alter table catalog_products add column if not exists data_validade text not null default '';
    alter table catalog_products add column if not exists link text not null default '';
    alter table catalog_products add column if not exists foto text not null default '';
    alter table catalog_requests add column if not exists ean text not null default '';
    alter table catalog_requests add column if not exists ncm text not null default '';
    alter table catalog_requests add column if not exists data_validade text not null default '';
    alter table catalog_requests add column if not exists link text not null default '';
    alter table catalog_requests add column if not exists foto text not null default '';
    alter table catalog_requests add column if not exists scope text not null default 'individual';
    alter table catalog_requests add column if not exists alert_message text not null default '';
    alter table catalog_requests add column if not exists double_checks jsonb not null default '[]'::jsonb;
    alter table catalog_requests add column if not exists created_by_user_id text references users(id) on delete set null;
    alter table catalog_requests add column if not exists operator_user_id text references users(id) on delete set null;
    alter table catalog_products add column if not exists altura_caixa numeric;
    alter table catalog_products add column if not exists largura_caixa numeric;
    alter table catalog_products add column if not exists comprimento_caixa numeric;
    alter table catalog_products add column if not exists peso_caixa numeric;
    alter table catalog_products add column if not exists localizacao_estoque text not null default '';
    alter table catalog_requests add column if not exists altura_caixa numeric;
    alter table catalog_requests add column if not exists largura_caixa numeric;
    alter table catalog_requests add column if not exists comprimento_caixa numeric;
    alter table catalog_requests add column if not exists peso_caixa numeric;
    alter table catalog_requests add column if not exists localizacao_estoque text not null default '';
    alter table triage_items add column if not exists diagnosis_photo text not null default '';
    alter table triage_items add column if not exists diagnosis_condition text not null default '';
    alter table triage_events add column if not exists diagnosis_condition text not null default '';
    alter table triage_items add column if not exists altura_caixa numeric;
    alter table triage_items add column if not exists largura_caixa numeric;
    alter table triage_items add column if not exists comprimento_caixa numeric;
    alter table triage_items add column if not exists peso_caixa numeric;
    alter table triage_items add column if not exists mercado_livre_sale_number text not null default '';
    alter table triage_items add column if not exists package_photo text not null default '';
    alter table triage_items add column if not exists valor_unit numeric not null default 0;
    alter table triage_items add column if not exists preco_custo numeric not null default 0;
    alter table triage_items add column if not exists grade_avaliada text not null default '';
    alter table triage_items add column if not exists security_seal_code text not null default '';
    alter table triage_items add column if not exists leilao boolean not null default false;
    alter table triage_items add column if not exists public_token text not null default '';
    create unique index if not exists triage_items_public_token_idx on triage_items (public_token) where public_token <> '';
    create index if not exists triage_events_item_created_idx on triage_events(triage_item_id, created_at desc);
    alter table catalog_rejected_requests add column if not exists created_by_user_id text;
    alter table catalog_rejected_requests add column if not exists operator_user_id text;
    alter table catalog_rejected_requests add column if not exists scope text not null default 'individual';
    alter table catalog_rejected_requests add column if not exists alert_message text not null default '';
    alter table catalog_rejected_requests add column if not exists ncm text not null default '';
    alter table catalog_rejected_requests add column if not exists data_validade text not null default '';
    alter table catalog_rejected_requests add column if not exists altura_caixa numeric;
    alter table catalog_rejected_requests add column if not exists largura_caixa numeric;
    alter table catalog_rejected_requests add column if not exists comprimento_caixa numeric;
    alter table catalog_rejected_requests add column if not exists peso_caixa numeric;
    alter table catalog_rejected_requests add column if not exists localizacao_estoque text not null default '';
    alter table transfer_items add column if not exists quantidade_conferida integer not null default 0;
    alter table transfer_items add column if not exists wms_location text not null default '';
    alter table transfer_items add column if not exists triage_item_id text;
    alter table transfer_items add column if not exists triage_code text not null default '';
    alter table transfer_items add column if not exists diagnosis_condition text not null default '';
    alter table transfer_items add column if not exists diagnosis_photo text not null default '';
    alter table transfer_items add column if not exists triage_destination text not null default '';
    alter table transfer_items add column if not exists force_reason text not null default '';
    alter table transfer_items add column if not exists force_code text not null default '';
    alter table transfer_items add column if not exists force_at timestamptz;
    alter table transfer_lots add column if not exists descricao text not null default '';
    alter table transfer_lots add column if not exists grouping_type text not null default 'transferencia';
    alter table transfer_lots add column if not exists received_total integer;
    alter table transfer_lots add column if not exists received_at timestamptz;
    alter table transfer_lots add column if not exists received_by_name text not null default '';
    alter table transfer_lots add column if not exists source text not null default 'manual';
    alter table transfer_lots add column if not exists triage_item_id text;
    alter table transfer_lots add column if not exists diagnosis_condition text not null default '';
    alter table transfer_lots add column if not exists triage_destination text not null default '';
    alter table transfer_lots add column if not exists wms_enabled boolean not null default false;
    alter table transfer_lots add column if not exists wms_prefix text not null default '';
    alter table transfer_lots add column if not exists bag_destination text not null default '';
    alter table transfer_lots add column if not exists bagged_into_transfer_lot_id text not null default '';
    alter table transfer_lots add column if not exists dispatch_auction text not null default '';
    alter table transfer_lots add column if not exists dispatch_carrier text not null default '';
    alter table transfer_lots add column if not exists dispatched_at timestamptz;
    alter table transfer_lots add column if not exists dispatched_by_user_id text;
    update catalog_requests set created_by_user_id = user_id where created_by_user_id is null or created_by_user_id = '';
    update catalog_rejected_requests set created_by_user_id = user_id where created_by_user_id is null or created_by_user_id = '';

    alter table products
      alter column valor_unit type numeric using coalesce(nullif(replace(valor_unit::text, ',', '.'), '')::numeric, 0),
      alter column preco_custo type numeric using coalesce(nullif(replace(preco_custo::text, ',', '.'), '')::numeric, 0),
      alter column altura_caixa type numeric using nullif(replace(altura_caixa::text, ',', '.'), '')::numeric,
      alter column largura_caixa type numeric using nullif(replace(largura_caixa::text, ',', '.'), '')::numeric,
      alter column comprimento_caixa type numeric using nullif(replace(comprimento_caixa::text, ',', '.'), '')::numeric,
      alter column peso_caixa type numeric using nullif(replace(peso_caixa::text, ',', '.'), '')::numeric;
    alter table catalog_products
      alter column valor_unit type numeric using coalesce(nullif(replace(valor_unit::text, ',', '.'), '')::numeric, 0),
      alter column preco_custo type numeric using coalesce(nullif(replace(preco_custo::text, ',', '.'), '')::numeric, 0),
      alter column altura_caixa type numeric using nullif(replace(altura_caixa::text, ',', '.'), '')::numeric,
      alter column largura_caixa type numeric using nullif(replace(largura_caixa::text, ',', '.'), '')::numeric,
      alter column comprimento_caixa type numeric using nullif(replace(comprimento_caixa::text, ',', '.'), '')::numeric,
      alter column peso_caixa type numeric using nullif(replace(peso_caixa::text, ',', '.'), '')::numeric;
    alter table catalog_requests
      alter column valor_unit type numeric using coalesce(nullif(replace(valor_unit::text, ',', '.'), '')::numeric, 0),
      alter column preco_custo type numeric using coalesce(nullif(replace(preco_custo::text, ',', '.'), '')::numeric, 0),
      alter column altura_caixa type numeric using nullif(replace(altura_caixa::text, ',', '.'), '')::numeric,
      alter column largura_caixa type numeric using nullif(replace(largura_caixa::text, ',', '.'), '')::numeric,
      alter column comprimento_caixa type numeric using nullif(replace(comprimento_caixa::text, ',', '.'), '')::numeric,
      alter column peso_caixa type numeric using nullif(replace(peso_caixa::text, ',', '.'), '')::numeric;
    alter table catalog_rejected_requests
      alter column valor_unit type numeric using coalesce(nullif(replace(valor_unit::text, ',', '.'), '')::numeric, 0),
      alter column preco_custo type numeric using coalesce(nullif(replace(preco_custo::text, ',', '.'), '')::numeric, 0),
      alter column altura_caixa type numeric using nullif(replace(altura_caixa::text, ',', '.'), '')::numeric,
      alter column largura_caixa type numeric using nullif(replace(largura_caixa::text, ',', '.'), '')::numeric,
      alter column comprimento_caixa type numeric using nullif(replace(comprimento_caixa::text, ',', '.'), '')::numeric,
      alter column peso_caixa type numeric using nullif(replace(peso_caixa::text, ',', '.'), '')::numeric;
    alter table triage_items
      alter column valor_unit type numeric using coalesce(nullif(replace(valor_unit::text, ',', '.'), '')::numeric, 0),
      alter column preco_custo type numeric using coalesce(nullif(replace(preco_custo::text, ',', '.'), '')::numeric, 0),
      alter column altura_caixa type numeric using nullif(replace(altura_caixa::text, ',', '.'), '')::numeric,
      alter column largura_caixa type numeric using nullif(replace(largura_caixa::text, ',', '.'), '')::numeric,
      alter column comprimento_caixa type numeric using nullif(replace(comprimento_caixa::text, ',', '.'), '')::numeric,
      alter column peso_caixa type numeric using nullif(replace(peso_caixa::text, ',', '.'), '')::numeric;

    create index if not exists users_tenant_id_idx on users(tenant_id);
    create index if not exists users_parent_user_id_idx on users(parent_user_id);
    create index if not exists lots_user_id_idx on lots(user_id);
    create index if not exists products_lot_id_idx on products(lot_id);
    create index if not exists products_codigo_ml_idx on products(codigo_ml);
    create index if not exists products_lot_codigo_ml_idx on products(lot_id, codigo_ml);
    create index if not exists products_lot_codigo_ml_norm_idx on products(lot_id, upper(trim(codigo_ml)));
    create index if not exists products_lot_sku_norm_idx on products(lot_id, upper(trim(sku)));
    create index if not exists products_sku_norm_idx on products(upper(trim(sku)));
    create index if not exists products_codigo_ml_norm_idx on products(upper(trim(codigo_ml)));
    create index if not exists products_lot_sku_code39_idx on products(lot_id, regexp_replace(upper(trim(sku)), '[^0-9A-Z .$/+%-]', '-', 'g'));
    create index if not exists products_lot_ean_norm_idx on products(lot_id, upper(trim(ean)));
    create index if not exists products_lot_split_source_idx on products(lot_id, split_source_product_id);
    create index if not exists sku_reservations_lot_status_sequence_idx on sku_reservations(lot_id, status, sequence);
    create index if not exists sku_reservations_operator_active_idx on sku_reservations(lot_id, operator_user_id, status);
    create index if not exists catalog_products_codigo_ml_idx on catalog_products(codigo_ml);
    create index if not exists rz_items_lot_id_idx on rz_items(lot_id);
    create index if not exists rz_items_product_id_idx on rz_items(product_id);
    create index if not exists rz_items_lot_codigo_rz_idx on rz_items(lot_id, codigo_rz);
    create index if not exists scans_lot_id_idx on scans(lot_id);
    create index if not exists scans_lot_rz_codigo_ml_norm_created_idx on scans(lot_id, codigo_rz, upper(trim(codigo_ml)), created_at desc);
    create index if not exists labels_product_id_idx on labels(product_id);
    create index if not exists labels_lot_id_idx on labels(lot_id);
    create index if not exists labels_user_id_idx on labels(user_id);
    create index if not exists bling_integrations_updated_at_idx on bling_integrations(updated_at);
    create index if not exists operator_activities_owner_user_id_idx on operator_activities(owner_user_id);
    create index if not exists operator_activities_operator_user_id_idx on operator_activities(operator_user_id);
    create index if not exists operator_activities_action_idx on operator_activities(action);
    create index if not exists operator_activities_created_at_idx on operator_activities(created_at);
    create index if not exists operator_invites_owner_user_id_idx on operator_invites(owner_user_id);
    create index if not exists operator_invites_expires_at_idx on operator_invites(expires_at);
    create unique index if not exists triage_items_user_code_idx on triage_items(user_id, code);
    create index if not exists triage_items_user_security_seal_norm_idx on triage_items(user_id, upper(trim(security_seal_code))) where security_seal_code <> '';
    create index if not exists triage_items_user_status_idx on triage_items(user_id, status);
    create index if not exists triage_items_user_destination_idx on triage_items(user_id, destination);
    create index if not exists triage_items_user_diagnosis_condition_idx on triage_items(user_id, diagnosis_condition);
    create index if not exists triage_items_price_sku_idx on triage_items(user_id, upper(trim(sku))) where valor_unit > 0;
    create index if not exists triage_items_price_product_code_idx on triage_items(user_id, upper(trim(product_code))) where valor_unit > 0;
    create index if not exists triage_items_price_bling_code_idx on triage_items(user_id, upper(trim(codigo_bling2))) where valor_unit > 0;
    create index if not exists triage_items_price_asin_idx on triage_items(user_id, upper(trim(asin))) where valor_unit > 0;
    create index if not exists transfer_lots_user_id_idx on transfer_lots(user_id);
    create index if not exists transfer_items_transfer_lot_id_idx on transfer_items(transfer_lot_id);
    create index if not exists transfer_items_sku_idx on transfer_items(sku);
    create index if not exists transfer_forced_occurrences_transfer_lot_id_idx on transfer_forced_occurrences(transfer_lot_id);
    create index if not exists transfer_divergence_reports_transfer_lot_id_idx on transfer_divergence_reports(transfer_lot_id);
    create index if not exists catalog_requests_status_idx on catalog_requests(status);
    create index if not exists catalog_requests_codigo_ml_idx on catalog_requests(codigo_ml);
    create index if not exists catalog_rejected_requests_codigo_ml_idx on catalog_rejected_requests(codigo_ml);
    create index if not exists catalog_rejected_requests_rejected_at_idx on catalog_rejected_requests(rejected_at);
  `);
  await query(`
    insert into catalog_rejected_requests (
      id,
      original_request_id,
      user_id,
      created_by_user_id,
      operator_user_id,
      lot_id,
      product_id,
      type,
      status,
      codigo_ml,
      descricao,
      valor_unit,
      preco_custo,
      categoria,
      subcategoria,
      ncm,
      ean,
      link,
      foto,
      altura_caixa,
      largura_caixa,
      comprimento_caixa,
      peso_caixa,
      localizacao_estoque,
      double_checks,
      created_at,
      rejected_at
    )
    select
      cr.id || '-rejected',
      cr.id,
      cr.user_id,
      cr.created_by_user_id,
      cr.operator_user_id,
      cr.lot_id,
      cr.product_id,
      cr.type,
      'rejected',
      cr.codigo_ml,
      cr.descricao,
      cr.valor_unit,
      cr.preco_custo,
      cr.categoria,
      cr.subcategoria,
      cr.ncm,
      cr.ean,
      cr.link,
      cr.foto,
      cr.altura_caixa,
      cr.largura_caixa,
      cr.comprimento_caixa,
      cr.peso_caixa,
      cr.localizacao_estoque,
      cr.double_checks,
      cr.created_at,
      coalesce(cr.reviewed_at, now())
    from catalog_requests cr
    where cr.status = 'rejected'
      and not exists (
        select 1 from catalog_rejected_requests crr where crr.original_request_id = cr.id
      )
    on conflict (id) do nothing
  `);
  await query("delete from catalog_requests where status = 'rejected'");
  try {
    await query(TRIAGE_VIDEOS_SCHEMA_SQL);
  } catch (error) {
    console.error("Falha ao garantir a tabela triage_videos:", error.message);
  }
  await backfillPgCatalogLotSuggestions();
}

// Colunas novas e baratas que precisam existir mesmo quando as migracoes completas estao desligadas.
async function ensurePgLightweightColumns() {
  try {
    await query("alter table lots add column if not exists oculto_operadores boolean not null default false");
  } catch (error) {
    console.error("Falha ao garantir coluna lots.oculto_operadores:", error.message);
  }
  try {
    await query("alter table lots add column if not exists leilao boolean not null default false");
  } catch (error) {
    console.error("Falha ao garantir coluna lots.leilao:", error.message);
  }
  try {
    await query("alter table lots add column if not exists baixa_automatica_pallet boolean not null default false");
    await query("alter table scans add column if not exists pallet_aberto text");
  } catch (error) {
    console.error("Falha ao garantir colunas da baixa automatica no pallet:", error.message);
  }
  try {
    await query("alter table triage_items add column if not exists leilao boolean not null default false");
    await query("alter table triage_items add column if not exists public_token text not null default ''");
    await query("create unique index if not exists triage_items_public_token_idx on triage_items (public_token) where public_token <> ''");
  } catch (error) {
    console.error("Falha ao garantir colunas de leilao em triage_items:", error.message);
  }
  try {
    await query(TRIAGE_VIDEOS_SCHEMA_SQL);
  } catch (error) {
    console.error("Falha ao garantir a tabela triage_videos:", error.message);
  }
}

function shouldSkipPgMigrations() {
  return process.env.NODE_ENV === "production" && process.env.PG_AUTO_MIGRATE !== "true";
}

async function assertPgSchemaReady() {
  const requiredTables = [
    "users",
    "lots",
    "products",
    "rz_items",
    "scans",
    "labels",
    "bling_integrations",
    "bling_sync_jobs",
    "app_settings",
    "user_settings",
    "transfer_lots",
    "transfer_items",
    "operator_activities",
    "operator_invites",
    "triage_items",
    "triage_events",
    "catalog_products",
    "catalog_requests",
    "catalog_rejected_requests"
  ];
  const result = await query(
    `
      select table_name
      from information_schema.tables
      where table_schema = 'public'
        and table_name = any($1::text[])
    `,
    [requiredTables]
  );
  const found = new Set(result.rows.map((row) => row.table_name));
  const missing = requiredTables.filter((table) => !found.has(table));
  if (missing.length) {
    throw new Error(`Schema PostgreSQL incompleto. Execute com PG_AUTO_MIGRATE=true uma vez. Tabelas ausentes: ${missing.join(", ")}.`);
  }
  await ensureTriageGradeColumnPg();
}

async function ensureTriageGradeColumnPg() {
  await query("alter table if exists triage_items add column if not exists grade_avaliada text not null default ''");
}

async function backfillPgCatalogLotSuggestions() {
  const flag = await query("select value from app_settings where key = $1 limit 1", [CATALOG_LOT_SUGGESTIONS_BACKFILL_KEY]);
  if (flag.rows.length) return;
  if (process.env.BACKFILL_CATALOG_LOT_SUGGESTIONS !== "true") {
    await query(
      `insert into app_settings (key, value, updated_at)
       values ($1, $2, now())
       on conflict (key) do nothing`,
      [CATALOG_LOT_SUGGESTIONS_BACKFILL_KEY, { skippedAt: new Date().toISOString(), reason: "disabled_on_startup" }]
    );
    return;
  }

  const client = await getPgPool().connect();
  try {
    await client.query("begin");
    const products = await client.query(`
      select
        p.*,
        l.id as lot__id,
        l.user_id as lot__user_id,
        l.nome_arquivo as lot__nome_arquivo,
        l.percentual_arremate as lot__percentual_arremate,
        l.custo_medio_unitario as lot__custo_medio_unitario,
        l.tipo_custo as lot__tipo_custo,
        l.percentual_custo as lot__percentual_custo,
        l.fornecedor as lot__fornecedor,
        l.prefixo_sku as lot__prefixo_sku,
        l.proximo_sequencial_sku as lot__proximo_sequencial_sku,
        l.created_at as lot__created_at
      from products p
      join lots l on l.id = p.lot_id
      where p.origem = 'planilha'
        and trim(coalesce(p.codigo_ml, '')) <> ''
      order by p.created_at asc
    `);

    for (const row of products.rows) {
      const product = productFromRow(row);
      const lot = lotFromPrefixedRow(row, "lot__");
      await mergePendingCatalogRequestPg(client, await buildLotCatalogRequestPg(client, { userId: lot.userId, lot, product }));
    }

    await client.query(
      `insert into app_settings (key, value, updated_at)
       values ($1, $2, now())
       on conflict (key) do nothing`,
      [CATALOG_LOT_SUGGESTIONS_BACKFILL_KEY, { completedAt: new Date().toISOString(), products: products.rows.length }]
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function readPgDb() {
  await ensureWmsExpeditionTablesPg();
  const [users, lots, products, rzItems, scans, labels, skuReservations, blingIntegrations, blingSyncJobs, userSettings, transferLots, transferItems, transferForcedOccurrences, transferDivergenceReports, wmsExpeditionOrders, wmsExpeditionItems, wmsExpeditionReservations, wmsExpeditionPicks, operatorActivities, triageItems, triageEvents, catalogProducts, catalogRequests, catalogRejectedRequests] = await Promise.all([
    query("select * from users order by created_at asc"),
    query("select * from lots order by created_at asc"),
    query("select * from products order by created_at asc"),
    query("select * from rz_items order by created_at asc"),
    query("select * from scans order by created_at asc"),
    query("select * from labels order by created_at asc"),
    query("select * from sku_reservations order by created_at asc"),
    query("select * from bling_integrations order by updated_at asc"),
    query("select * from bling_sync_jobs order by next_run_at asc, created_at asc"),
    query("select * from user_settings order by updated_at asc"),
    query("select * from transfer_lots order by created_at asc"),
    query("select * from transfer_items order by created_at asc"),
    query("select * from transfer_forced_occurrences order by created_at asc"),
    query("select * from transfer_divergence_reports order by created_at asc"),
    query("select * from wms_expedition_orders order by created_at asc"),
    query("select * from wms_expedition_items order by created_at asc"),
    query("select * from wms_expedition_reservations order by created_at asc"),
    query("select * from wms_expedition_picks order by created_at asc"),
    query("select * from operator_activities order by created_at asc"),
    query("select * from triage_items order by created_at asc"),
    query("select * from triage_events order by created_at asc"),
    query("select * from catalog_products order by codigo_ml asc"),
    query("select * from catalog_requests order by created_at asc"),
    query("select * from catalog_rejected_requests order by rejected_at asc")
  ]);

  return {
    users: users.rows.map(userFromRow),
    lots: lots.rows.map(lotFromRow),
    products: products.rows.map(productFromRow),
    rzItems: rzItems.rows.map(rzItemFromRow),
    scans: scans.rows.map(scanFromRow),
    labels: labels.rows.map(labelFromRow),
    skuReservations: skuReservations.rows.map(skuReservationFromRow),
    blingIntegrations: blingIntegrations.rows.map(blingIntegrationFromRow),
    blingSyncJobs: blingSyncJobs.rows.map(blingSyncJobFromRow),
    userSettings: userSettings.rows.map(userSettingFromRow),
    transferLots: transferLots.rows.map(transferLotFromRow),
    transferItems: transferItems.rows.map(transferItemFromRow),
    transferForcedOccurrences: transferForcedOccurrences.rows.map(transferForcedOccurrenceFromRow),
    transferDivergenceReports: transferDivergenceReports.rows.map(transferDivergenceReportFromRow),
    wmsExpeditionOrders: wmsExpeditionOrders.rows.map(wmsExpeditionOrderFromRow),
    wmsExpeditionItems: wmsExpeditionItems.rows.map(wmsExpeditionItemFromRow),
    wmsExpeditionReservations: wmsExpeditionReservations.rows.map(wmsExpeditionReservationFromRow),
    wmsExpeditionPicks: wmsExpeditionPicks.rows.map(wmsExpeditionPickFromRow),
    operatorActivities: operatorActivities.rows.map(operatorActivityFromRow),
    triageItems: triageItems.rows.map(triageItemFromRow),
    triageEvents: triageEvents.rows.map(triageEventFromRow),
    catalogProducts: catalogProducts.rows.map(catalogProductFromRow),
    catalogRequests: catalogRequests.rows.map(catalogRequestFromRow),
    catalogRejectedRequests: catalogRejectedRequests.rows.map(catalogRejectedRequestFromRow)
  };
}

async function writePgDb(db) {
  await ensureTransferLotTriageColumnsPg(); // DDL fora da transacao
  await ensureTransferItemWmsColumnsPg();
  await ensureWmsExpeditionTablesPg();
  const client = await getPgPool().connect();
  try {
    await client.query("begin");
    await client.query("delete from catalog_rejected_requests");
    await client.query("delete from catalog_requests");
    await client.query("delete from triage_events");
    await client.query("delete from triage_items");
    await client.query("delete from operator_activities");
    await client.query("delete from wms_expedition_picks");
    await client.query("delete from wms_expedition_reservations");
    await client.query("delete from wms_expedition_items");
    await client.query("delete from wms_expedition_orders");
    await client.query("delete from transfer_divergence_reports");
    await client.query("delete from transfer_forced_occurrences");
    await client.query("delete from transfer_items");
    await client.query("delete from transfer_lots");
    await client.query("delete from bling_sync_jobs");
    await client.query("delete from sku_reservations");
    await client.query("delete from bling_integrations");
    await client.query("delete from user_settings");
    await client.query("delete from labels");
    await client.query("delete from scans");
    await client.query("delete from rz_items");
    await client.query("delete from products");
    await client.query("delete from lots");
    await client.query("delete from users");
    await client.query("delete from catalog_products");

    await insertRows(
      client,
      "users",
      ["id", "tenant_id", "tenant_name", "parent_user_id", "role", "operator_code", "accepted_deposits", "triage_access", "transfer_access", "stock_transfer_acceptance_access", "operator_stats_access", "large_qr_label_access", "view_sale_price_access", "view_cost_price_access", "name", "email", "password_hash", "created_at"],
      (db.users || []).map((user) => [
        user.id,
        user.tenantId || user.id,
        user.tenantName || user.name,
        user.parentUserId || null,
        user.role || (user.parentUserId ? "operator" : "owner"),
        optionalInt(user.operatorCode) || null,
        JSON.stringify(normalizeAcceptedDeposits(user.acceptedDeposits || [])),
        Boolean(user.triageAccess),
        Boolean(user.transferAccess),
        Boolean(user.stockTransferAcceptanceAccess),
        Boolean(user.operatorStatsAccess),
        Boolean(user.largeQrLabelAccess),
        userCanViewSalePrice(user),
        userCanViewCostPrice(user),
        user.name,
        user.email,
        user.passwordHash,
        user.createdAt
      ])
    );
    await insertRows(
      client,
      "user_settings",
      ["user_id", "key", "value", "created_at", "updated_at"],
      (db.userSettings || []).map((setting) => [
        setting.userId,
        setting.key,
        setting.value || {},
        setting.createdAt || setting.updatedAt || new Date().toISOString(),
        setting.updatedAt || setting.createdAt || new Date().toISOString()
      ])
    );
    await insertRows(
      client,
      "lots",
      ["id", "user_id", "nome_arquivo", "percentual_arremate", "custo_medio_unitario", "tipo_custo", "percentual_custo", "fornecedor", "prefixo_sku", "proximo_sequencial_sku", "created_at"],
      (db.lots || []).map((lot) => [
        lot.id,
        lot.userId,
        lot.nomeArquivo,
        lot.percentualArremate,
        lot.custoMedioUnitario || 0,
        lot.tipoCusto || "fixed",
        lot.percentualCusto || 0,
        lot.fornecedor,
        lot.prefixoSku,
        optionalInt(lot.proximoSequencialSku),
        lot.createdAt
      ])
    );
    await insertRows(
      client,
      "products",
      ["id", "lot_id", "codigo_ml", "sku", "descricao", "valor_unit", "preco_custo", "qtd_total", "categoria", "subcategoria", "ncm", "ean", "data_validade", "link", "foto", "altura_caixa", "largura_caixa", "comprimento_caixa", "peso_caixa", "localizacao_estoque", "bling_alert_message", "bling_alert_dismissed", "origem", "split_source_product_id", "created_at"],
      (db.products || []).map((product) => [
        product.id,
        product.lotId,
        product.codigoMl,
        product.sku,
        product.descricao,
        product.valorUnit,
        product.precoCusto,
        requiredInt(product.qtdTotal),
        product.categoria || "",
        product.subcategoria || "",
        product.ncm || "",
        product.ean || "",
        product.dataValidade || "",
        product.link || "",
        product.foto || "",
        product.alturaCaixa || null,
        product.larguraCaixa || null,
        product.comprimentoCaixa || null,
        product.pesoCaixa || null,
        product.localizacaoEstoque || "",
        product.blingAlertMessage || "",
        Boolean(product.blingAlertDismissed),
        product.origem || "planilha",
        product.splitSourceProductId || null,
        product.createdAt
      ])
    );
    await insertRows(
      client,
      "rz_items",
      ["id", "lot_id", "product_id", "codigo_rz", "endereco_wms", "qtd_esperada", "qtd_conferida", "condicao_grade", "valor_total", "tipo_item", "created_at"],
      (db.rzItems || []).map((item) => [
        item.id,
        item.lotId,
        item.productId,
        item.codigoRz,
        item.enderecoWms || "",
        requiredInt(item.qtdEsperada),
        requiredInt(item.qtdConferida),
        item.condicaoGrade || "",
        item.valorTotal || 0,
        item.tipoItem || "esperado",
        item.createdAt
      ])
    );
    await insertRows(
      client,
      "scans",
      ["id", "lot_id", "codigo_rz", "codigo_ml", "status", "history", "created_at"],
      (db.scans || []).map((scan) => [
        scan.id,
        scan.lotId,
        scan.codigoRz,
        scan.codigoMl,
        scan.status,
        scan.history ? JSON.stringify(scan.history) : null,
        scan.createdAt
      ])
    );
    await insertRows(
      client,
      "labels",
      ["id", "product_id", "lot_id", "user_id", "created_at"],
      (db.labels || []).map((label) => [label.id, label.productId, label.lotId, label.userId, label.createdAt])
    );
    await insertSkuReservationRows(client, db.skuReservations || []);
    await insertBlingIntegrationRows(client, db.blingIntegrations || []);
    await insertBlingSyncJobRows(client, db.blingSyncJobs || []);
    await insertTransferLotRows(client, db.transferLots || []);
    await insertTransferItemRows(client, db.transferItems || []);
    await insertTransferForcedOccurrenceRows(client, db.transferForcedOccurrences || []);
    await insertTransferDivergenceReportRows(client, db.transferDivergenceReports || []);
    await insertWmsExpeditionOrderRows(client, db.wmsExpeditionOrders || []);
    await insertWmsExpeditionItemRows(client, db.wmsExpeditionItems || []);
    await insertWmsExpeditionReservationRows(client, db.wmsExpeditionReservations || []);
    await insertWmsExpeditionPickRows(client, db.wmsExpeditionPicks || []);
    await insertOperatorActivityRows(client, db.operatorActivities || []);
    await insertTriageItemRows(client, db.triageItems || []);
    await insertTriageEventRows(client, db.triageEvents || []);
    await insertCatalogProductRows(client, db.catalogProducts || []);
    await insertCatalogRequestRows(client, db.catalogRequests || []);
    await insertCatalogRejectedRequestRows(client, db.catalogRejectedRequests || []);

    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function readPgUserLotsDb(userId, { lotId, codigoRz } = {}) {
  const lotParams = lotId ? [userId, lotId] : [userId];
  const lotsResult = await query(
    `select * from lots where user_id = $1 ${lotId ? "and id = $2" : ""} order by created_at asc`,
    lotParams
  );
  const lots = lotsResult.rows.map(lotFromRow);
  if (!lots.length) return { ...emptyDb(), lots };

  const lotIds = lots.map((lot) => lot.id);
  const scopedProductsSql = codigoRz
    ? `
        select distinct p.*
        from products p
        join rz_items ri on ri.product_id = p.id
        where p.lot_id = any($1::text[])
          and ri.lot_id = p.lot_id
          and ri.codigo_rz = $2
        order by p.created_at asc
      `
    : "select * from products where lot_id = any($1::text[]) order by created_at asc";
  const scopedRzItemsSql = codigoRz
    ? "select * from rz_items where lot_id = any($1::text[]) and codigo_rz = $2 order by created_at asc"
    : "select * from rz_items where lot_id = any($1::text[]) order by created_at asc";
  const scopedScansSql = codigoRz
    ? `
        select distinct on (lot_id, codigo_rz, upper(trim(codigo_ml)))
          *
        from scans
        where lot_id = any($1::text[])
          and codigo_rz = $2
        order by lot_id, codigo_rz, upper(trim(codigo_ml)), created_at desc
      `
    : `
        select distinct on (lot_id, codigo_rz, upper(trim(codigo_ml)))
          *
        from scans
        where lot_id = any($1::text[])
        order by lot_id, codigo_rz, upper(trim(codigo_ml)), created_at desc
      `;
  const scopedParams = codigoRz ? [lotIds, codigoRz] : [lotIds];
  const [products, rzItems, scans, users] = await Promise.all([
    query(scopedProductsSql, scopedParams),
    query(scopedRzItemsSql, scopedParams),
    query(scopedScansSql, scopedParams),
    query(
      "select id, name, email, tenant_name, parent_user_id, role, operator_code, created_at from users where id = $1 or parent_user_id = $1",
      [userId]
    )
  ]);

  return {
    ...emptyDb(),
    users: users.rows.map(userFromRow),
    lots,
    products: products.rows.map(productFromRow),
    rzItems: rzItems.rows.map(rzItemFromRow),
    scans: scans.rows.map(scanFromRow)
  };
}

async function insertLotRows(client, { lots = [], products = [], rzItems = [] }) {
  await insertRows(
    client,
    "lots",
    ["id", "user_id", "nome_arquivo", "percentual_arremate", "custo_medio_unitario", "tipo_custo", "percentual_custo", "fornecedor", "prefixo_sku", "proximo_sequencial_sku", "no_sheet_suggestions", "created_at"],
    lots.map((lot) => [
      lot.id,
      lot.userId,
      lot.nomeArquivo,
      lot.percentualArremate,
      lot.custoMedioUnitario || 0,
      lot.tipoCusto || "fixed",
      lot.percentualCusto || 0,
      lot.fornecedor,
      lot.prefixoSku,
      requiredInt(lot.proximoSequencialSku),
      JSON.stringify(normalizeNoSheetSuggestions(lot.noSheetSuggestions)),
      lot.createdAt
    ])
  );
  await insertRows(
    client,
    "products",
    ["id", "lot_id", "created_by_user_id", "operator_user_id", "codigo_ml", "sku", "descricao", "valor_unit", "preco_custo", "qtd_total", "categoria", "subcategoria", "ncm", "ean", "data_validade", "link", "foto", "altura_caixa", "largura_caixa", "comprimento_caixa", "peso_caixa", "localizacao_estoque", "bling_alert_message", "bling_alert_dismissed", "origem", "split_source_product_id", "created_at"],
    products.map((product) => [
      product.id,
      product.lotId,
      product.createdByUserId || null,
      product.operatorUserId || null,
      product.codigoMl,
      product.sku,
      product.descricao,
      product.valorUnit,
      product.precoCusto,
      requiredInt(product.qtdTotal),
      product.categoria || "",
      product.subcategoria || "",
      product.ncm || "",
      product.ean || "",
      product.dataValidade || "",
      product.link || "",
      product.foto || "",
      product.alturaCaixa || null,
      product.larguraCaixa || null,
      product.comprimentoCaixa || null,
      product.pesoCaixa || null,
      product.localizacaoEstoque || "",
      product.blingAlertMessage || "",
      Boolean(product.blingAlertDismissed),
      product.origem || "planilha",
      product.splitSourceProductId || null,
      product.createdAt
    ])
  );
  await insertRows(
    client,
    "rz_items",
    ["id", "lot_id", "product_id", "codigo_rz", "endereco_wms", "qtd_esperada", "qtd_conferida", "condicao_grade", "valor_total", "tipo_item", "created_at"],
    rzItems.map((item) => [
      item.id,
      item.lotId,
      item.productId,
      item.codigoRz,
      item.enderecoWms || "",
      requiredInt(item.qtdEsperada),
      requiredInt(item.qtdConferida),
      item.condicaoGrade || "",
      item.valorTotal || 0,
      item.tipoItem || "esperado",
      item.createdAt
    ])
  );
}

async function insertSkuReservationRows(client, reservations = []) {
  await insertRows(
    client,
    "sku_reservations",
    ["id", "user_id", "lot_id", "operator_user_id", "sku", "sequence", "status", "reserved_at", "expires_at", "consumed_at", "product_id", "created_at", "updated_at"],
    reservations.map((reservation) => [
      reservation.id,
      reservation.userId,
      reservation.lotId,
      reservation.operatorUserId,
      reservation.sku,
      Number(reservation.sequence || 0),
      reservation.status || "reserved",
      reservation.reservedAt || reservation.createdAt || new Date().toISOString(),
      reservation.expiresAt || endOfTodayIso(),
      reservation.consumedAt || null,
      reservation.productId || null,
      reservation.createdAt || reservation.reservedAt || new Date().toISOString(),
      reservation.updatedAt || reservation.createdAt || reservation.reservedAt || new Date().toISOString()
    ])
  );
}

async function insertCatalogProductRows(client, products = []) {
  await insertRows(
    client,
    "catalog_products",
    ["id", "codigo_ml", "descricao", "valor_unit", "preco_custo", "categoria", "subcategoria", "ncm", "ean", "data_validade", "link", "foto", "altura_caixa", "largura_caixa", "comprimento_caixa", "peso_caixa", "localizacao_estoque", "created_at", "updated_at"],
    products.map((product) => [
      product.id,
      product.codigoMl,
      product.descricao,
      product.valorUnit,
      product.precoCusto,
      product.categoria || "",
      product.subcategoria || "",
      product.ncm || "",
      product.ean || "",
      product.dataValidade || "",
      product.link || "",
      product.foto || "",
      product.alturaCaixa || null,
      product.larguraCaixa || null,
      product.comprimentoCaixa || null,
      product.pesoCaixa || null,
      product.localizacaoEstoque || "",
      product.createdAt,
      product.updatedAt || product.createdAt
    ])
  );
}

async function insertBlingIntegrationRows(client, integrations = []) {
  await insertRows(
    client,
    "bling_integrations",
    ["user_id", "client_id", "client_secret", "access_token", "refresh_token", "token_expires_at", "updated_at"],
    integrations.map((integration) => [
      integration.userId,
      integration.clientId || "",
      integration.clientSecret || "",
      integration.accessToken || "",
      integration.refreshToken || "",
      integration.tokenExpiresAt || null,
      integration.updatedAt
    ])
  );
}

async function insertBlingSyncJobRows(client, jobs = []) {
  await insertRows(
    client,
    "bling_sync_jobs",
    ["id", "user_id", "lot_id", "product_id", "sku", "type", "status", "payload", "error_message", "attempts", "next_run_at", "created_at", "updated_at"],
    jobs.map((job) => [
      job.id,
      job.userId,
      job.lotId,
      job.productId,
      job.sku,
      job.type || "product",
      job.status || "pending",
      JSON.stringify(job.payload || {}),
      job.errorMessage || "",
      Number(job.attempts || 0),
      job.nextRunAt || new Date().toISOString(),
      job.createdAt || new Date().toISOString(),
      job.updatedAt || job.createdAt || new Date().toISOString()
    ])
  );
}

async function insertTransferLotRows(client, lots = []) {
  const target = client || { query };
  // com client (transacao aberta) nao roda DDL: ALTER pegaria AccessExclusive e causaria deadlock;
  // as colunas ja existem pelo ensureStore e pelo helper memoizado chamado fora da transacao
  if (hasPostgres() && !client) await ensureTransferLotTriageColumnsPg();
  await insertRows(
    target,
    "transfer_lots",
    ["id", "user_id", "name", "descricao", "deposito_origem", "deposito_destino", "grouping_type", "status", "created_by_user_id", "created_at", "synced_at", "received_total", "received_at", "received_by_name", "source", "triage_item_id", "diagnosis_condition", "triage_destination", "wms_enabled", "wms_prefix", "bag_destination", "bagged_into_transfer_lot_id", "dispatch_auction", "dispatch_carrier", "dispatched_at", "dispatched_by_user_id"],
    lots.map((lot) => [
      lot.id,
      lot.userId,
      lot.name,
      lot.descricao || "",
      lot.depositoOrigem,
      lot.depositoDestino,
      normalizeTransferLotType(lot.type || lot.groupingType),
      lot.status || "open",
      lot.createdByUserId || null,
      lot.createdAt,
      lot.syncedAt || null,
      lot.receivedTotal ?? null,
      lot.receivedAt || null,
      lot.receivedByName || "",
      lot.source || "manual",
      lot.triageItemId || null,
      lot.diagnosisCondition || "",
      lot.triageDestination || "",
      Boolean(lot.wmsEnabled),
      lot.wmsPrefix || "",
      lot.bagDestination || "",
      lot.baggedIntoTransferLotId || "",
      lot.dispatchAuction || "",
      lot.dispatchCarrier || "",
      lot.dispatchedAt || null,
      lot.dispatchedByUserId || null
    ])
  );
}

// Uma vez por processo, sempre pelo pool (fora de transacao), como ensureTransferItemWmsColumnsPg.
let transferLotTriageColumnsReady = null;

function ensureTransferLotTriageColumnsPg() {
  if (!transferLotTriageColumnsReady) {
    transferLotTriageColumnsReady = addTransferLotTriageColumnsPg().catch((error) => {
      transferLotTriageColumnsReady = null;
      throw error;
    });
  }
  return transferLotTriageColumnsReady;
}

async function addTransferLotTriageColumnsPg() {
  await query(`
    alter table transfer_lots add column if not exists source text not null default 'manual';
    alter table transfer_lots add column if not exists grouping_type text not null default 'transferencia';
    alter table transfer_lots add column if not exists triage_item_id text;
    alter table transfer_lots add column if not exists diagnosis_condition text not null default '';
    alter table transfer_lots add column if not exists triage_destination text not null default '';
    alter table transfer_lots add column if not exists wms_enabled boolean not null default false;
    alter table transfer_lots add column if not exists wms_prefix text not null default '';
    alter table transfer_lots add column if not exists bag_destination text not null default '';
    alter table transfer_lots add column if not exists bagged_into_transfer_lot_id text not null default '';
    alter table transfer_lots add column if not exists dispatch_auction text not null default '';
    alter table transfer_lots add column if not exists dispatch_carrier text not null default '';
    alter table transfer_lots add column if not exists dispatched_at timestamptz;
    alter table transfer_lots add column if not exists dispatched_by_user_id text;
  `);
}

async function ensureUserStockTransferAcceptanceColumnPg(target = { query }) {
  await target.query("alter table users add column if not exists stock_transfer_acceptance_access boolean not null default false");
}

async function ensureUserAcceptedDepositsColumnPg(target = { query }) {
  await target.query("alter table users add column if not exists accepted_deposits jsonb not null default '[]'::jsonb");
}

async function ensureUserPriceViewColumnsPg(target = { query }) {
  await target.query(`
    alter table users add column if not exists view_sale_price_access boolean;
    alter table users add column if not exists view_cost_price_access boolean;
  `);
}

async function insertTransferItemRows(client, items = []) {
  const target = client || { query };
  // com client (transacao aberta) nao roda DDL: o chamador garante as colunas pelo pool antes do begin
  if (hasPostgres() && !client) await ensureTransferItemWmsColumnsPg();
  await insertRows(
    target,
    "transfer_items",
    ["id", "transfer_lot_id", "triage_item_id", "triage_code", "source_lot_id", "product_id", "codigo_ml", "sku", "descricao", "ean", "diagnosis_condition", "diagnosis_photo", "triage_destination", "quantidade", "quantidade_conferida", "wms_location", "force_reason", "force_code", "force_at", "created_at"],
    items.map((item) => [
      item.id,
      item.transferLotId,
      item.triageItemId || null,
      item.triageCode || "",
      item.sourceLotId || null,
      item.productId || null,
      item.codigoMl,
      item.sku,
      item.descricao,
      item.ean || "",
      item.diagnosisCondition || "",
      item.diagnosisPhoto || "",
      item.triageDestination || "",
      requiredInt(item.quantidade),
      requiredInt(item.quantidadeConferida),
      item.wmsLocation || "",
      item.forceReason || "",
      item.forceCode || "",
      item.forceAt || null,
      item.createdAt
    ])
  );
}

/**
 * Garante as colunas de transfer_items uma vez por processo. Antes rodava 5 ALTER TABLE a cada
 * abertura da lista ou de um agrupamento; cada ALTER trava a tabela, mesmo quando a coluna já
 * existe, e enfileirava as bipagens. As mesmas colunas também são criadas no ensureStore.
 */
let transferItemWmsColumnsReady = null;

export function ensureTransferItemWmsColumnsPg(target = { query }) {
  if (!transferItemWmsColumnsReady) {
    transferItemWmsColumnsReady = addTransferItemWmsColumnsPg(target).catch((error) => {
      transferItemWmsColumnsReady = null;
      throw error;
    });
  }
  return transferItemWmsColumnsReady;
}

async function addTransferItemWmsColumnsPg(target) {
  await target.query(`
    alter table transfer_items add column if not exists wms_location text not null default '';
    alter table transfer_items add column if not exists triage_item_id text;
    alter table transfer_items add column if not exists diagnosis_condition text not null default '';
    alter table transfer_items add column if not exists diagnosis_photo text not null default '';
    alter table transfer_items add column if not exists triage_destination text not null default '';
  `);
}

async function insertTransferForcedOccurrenceRows(client, occurrences = []) {
  const target = client || { query };
  await insertRows(
    target,
    "transfer_forced_occurrences",
    ["id", "transfer_lot_id", "transfer_item_id", "code", "reason", "created_at"],
    occurrences.map((occurrence) => [
      occurrence.id,
      occurrence.transferLotId,
      occurrence.itemId || null,
      occurrence.code,
      occurrence.reason,
      occurrence.createdAt
    ])
  );
}

async function insertTransferDivergenceReportRows(client, reports = []) {
  const target = client || { query };
  await insertRows(
    target,
    "transfer_divergence_reports",
    ["id", "transfer_lot_id", "reporter_user_id", "reporter_name", "type", "code", "description", "created_at"],
    reports.map((report) => [
      report.id,
      report.transferLotId,
      report.reporterUserId || null,
      report.reporterName || "",
      report.type,
      report.code || "",
      report.description,
      report.createdAt
    ])
  );
}

async function insertWmsExpeditionOrderRows(client, orders = []) {
  const target = client || { query };
  // com client (transacao aberta) nao roda DDL: o chamador garante as tabelas pelo pool antes do begin
  if (!client) await ensureWmsExpeditionTablesPg();
  await insertRows(
    target,
    "wms_expedition_orders",
    ["id", "user_id", "pedido_numero", "loja_nome", "bling_pedido_id", "wms_deposit_name", "status", "created_at", "completed_at"],
    orders.map((order) => [
      order.id,
      order.userId,
      order.pedidoNumero,
      order.lojaNome || "",
      order.blingPedidoId || "",
      order.wmsDepositName || "",
      order.status || "open",
      order.createdAt,
      order.completedAt || null
    ])
  );
}

async function insertWmsExpeditionItemRows(client, items = []) {
  const target = client || { query };
  // com client (transacao aberta) nao roda DDL: o chamador garante as tabelas pelo pool antes do begin
  if (!client) await ensureWmsExpeditionTablesPg();
  await insertRows(
    target,
    "wms_expedition_items",
    ["id", "order_id", "sku", "codigo_ml", "descricao", "ean", "quantidade", "quantidade_separada", "created_at"],
    items.map((item) => [
      item.id,
      item.orderId,
      item.sku,
      item.codigoMl || "",
      item.descricao || "",
      item.ean || "",
      requiredInt(item.quantidade),
      requiredInt(item.quantidadeSeparada),
      item.createdAt
    ])
  );
}

async function insertWmsExpeditionReservationRows(client, reservations = []) {
  const target = client || { query };
  // com client (transacao aberta) nao roda DDL: o chamador garante as tabelas pelo pool antes do begin
  if (!client) await ensureWmsExpeditionTablesPg();
  await insertRows(
    target,
    "wms_expedition_reservations",
    ["id", "order_id", "item_id", "wms_location", "sku", "codigo_ml", "ean", "status", "created_at", "picked_at", "released_at", "unit_id", "triage_code"],
    reservations.map((reservation) => [
      reservation.id,
      reservation.orderId,
      reservation.itemId,
      reservation.wmsLocation,
      reservation.sku || "",
      reservation.codigoMl || "",
      reservation.ean || "",
      reservation.status || "active",
      reservation.createdAt,
      reservation.pickedAt || null,
      reservation.releasedAt || null,
      reservation.unitId || null,
      reservation.triageCode || ""
    ])
  );
}

async function insertWmsExpeditionPickRows(client, picks = []) {
  const target = client || { query };
  // com client (transacao aberta) nao roda DDL: o chamador garante as tabelas pelo pool antes do begin
  if (!client) await ensureWmsExpeditionTablesPg();
  await insertRows(
    target,
    "wms_expedition_picks",
    ["id", "order_id", "item_id", "wms_location", "code", "created_at", "unit_id"],
    picks.map((pick) => [
      pick.id,
      pick.orderId,
      pick.itemId,
      pick.wmsLocation,
      pick.code,
      pick.createdAt,
      pick.unitId || null
    ])
  );
}

// Uma vez por processo, sempre pelo pool (fora de transacao), como ensureTransferItemWmsColumnsPg.
function ensureWmsExpeditionTablesPg() {
  if (!hasPostgres()) return Promise.resolve();
  if (!wmsExpeditionTablesReady) {
    wmsExpeditionTablesReady = createWmsExpeditionTablesPg().catch((error) => {
      wmsExpeditionTablesReady = null;
      throw error;
    });
  }
  return wmsExpeditionTablesReady;
}

async function createWmsExpeditionTablesPg() {
  await query(`
    create table if not exists wms_expedition_orders (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      pedido_numero text not null,
      loja_nome text not null default '',
      bling_pedido_id text not null default '',
      wms_deposit_name text not null default '',
      status text not null default 'open',
      created_at timestamptz not null default now(),
      completed_at timestamptz
    );

    alter table wms_expedition_orders add column if not exists wms_deposit_name text not null default '';

    create table if not exists wms_expedition_items (
      id text primary key,
      order_id text not null references wms_expedition_orders(id) on delete cascade,
      sku text not null,
      codigo_ml text not null default '',
      descricao text not null default '',
      ean text not null default '',
      quantidade integer not null default 1,
      quantidade_separada integer not null default 0,
      created_at timestamptz not null default now()
    );

    create table if not exists wms_expedition_reservations (
      id text primary key,
      order_id text not null references wms_expedition_orders(id) on delete cascade,
      item_id text not null references wms_expedition_items(id) on delete cascade,
      wms_location text not null,
      sku text not null default '',
      codigo_ml text not null default '',
      ean text not null default '',
      status text not null default 'active',
      created_at timestamptz not null default now(),
      picked_at timestamptz,
      released_at timestamptz
    );

    create table if not exists wms_expedition_picks (
      id text primary key,
      order_id text not null references wms_expedition_orders(id) on delete cascade,
      item_id text not null references wms_expedition_items(id) on delete cascade,
      wms_location text not null,
      code text not null,
      created_at timestamptz not null default now()
    );
  `);
  await ensureWmsUnitTablesPg();
}

async function insertOperatorActivityRows(client, activities = []) {
  await insertRows(
    client,
    "operator_activities",
    ["id", "owner_user_id", "operator_user_id", "action", "metadata", "created_at"],
    activities.map((activity) => [
      activity.id,
      activity.ownerUserId,
      activity.operatorUserId,
      activity.action,
      JSON.stringify(activity.metadata || {}),
      activity.createdAt
    ])
  );
}

async function insertTriageItemRows(client, items = []) {
  const target = client || { query };
  // So inclui leilao/public_token quando algum item e de leilao: o insert de TV nao depende das colunas novas.
  const withAuction = items.some((item) => item.leilao === true);
  await insertRows(
    target,
    "triage_items",
    [
      "id",
      "user_id",
      "created_by_user_id",
      "operator_user_id",
      "code",
      "product_code",
      "sku",
      "ean",
      "asin",
      "codigo_bling2",
      "descricao",
      "valor_unit",
      "preco_custo",
      "serial",
      "grade_avaliada",
      "security_seal_code",
      "altura_caixa",
      "largura_caixa",
      "comprimento_caixa",
      "peso_caixa",
      "status",
      "destination",
      "diagnosis_condition",
      "diagnosis",
      "diagnosis_photo",
      "mercado_livre_sale_number",
      "package_photo",
      ...(withAuction ? ["leilao", "public_token"] : []),
      "created_at",
      "updated_at",
      "diagnosed_at"
    ],
    items.map((item) => [
      item.id,
      item.userId,
      item.createdByUserId || item.userId,
      item.operatorUserId || null,
      item.code,
      item.productCode || "",
      item.sku || "",
      item.ean || "",
      item.asin || "",
      item.codigoBling2 || "",
      item.descricao || "",
      item.valorUnit || 0,
      item.precoCusto || 0,
      item.serial || "",
      item.gradeAvaliada || "",
      item.securitySealCode || "",
      item.alturaCaixa || null,
      item.larguraCaixa || null,
      item.comprimentoCaixa || null,
      item.pesoCaixa || null,
      item.status || "aguardando_teste",
      item.destination || "",
      item.diagnosisCondition || "",
      item.diagnosis || "",
      item.diagnosisPhoto || "",
      item.mercadoLivreSaleNumber || "",
      item.packagePhoto || "",
      ...(withAuction ? [Boolean(item.leilao), item.publicToken || ""] : []),
      item.createdAt,
      item.updatedAt || item.createdAt,
      item.diagnosedAt || null
    ])
  );
}

async function insertTriageEventRows(client, events = []) {
  const target = client || { query };
  await insertRows(
    target,
    "triage_events",
    ["id", "user_id", "triage_item_id", "code", "operator_user_id", "destination", "diagnosis_condition", "diagnosis", "diagnosis_photo", "created_at"],
    events.map((event) => [
      event.id,
      event.userId,
      event.triageItemId,
      event.code || "",
      event.operatorUserId || null,
      event.destination || "",
      event.diagnosisCondition || "",
      event.diagnosis || "",
      event.diagnosisPhoto || "",
      event.createdAt
    ])
  );
}

async function insertCatalogRequestRows(client, requests = []) {
  await insertRows(
    client,
    "catalog_requests",
    [
      "id",
      "user_id",
      "created_by_user_id",
      "operator_user_id",
      "lot_id",
      "product_id",
      "type",
      "status",
      "codigo_ml",
      "descricao",
      "valor_unit",
      "preco_custo",
      "categoria",
      "subcategoria",
      "ncm",
      "ean",
      "data_validade",
      "link",
      "foto",
      "altura_caixa",
      "largura_caixa",
      "comprimento_caixa",
      "peso_caixa",
      "localizacao_estoque",
      "scope",
      "alert_message",
      "double_checks",
      "created_at",
      "reviewed_at"
    ],
    requests.map((request) => [
      request.id,
      request.userId,
      request.createdByUserId || request.userId,
      request.operatorUserId || null,
      request.lotId || null,
      request.productId || null,
      request.type,
      request.status || "pending",
      request.codigoMl,
      request.descricao,
      request.valorUnit,
      request.precoCusto || 0,
      request.categoria || "",
      request.subcategoria || "",
      request.ncm || "",
      request.ean || "",
      request.dataValidade || "",
      request.link || "",
      request.foto || "",
      request.alturaCaixa || null,
      request.larguraCaixa || null,
      request.comprimentoCaixa || null,
      request.pesoCaixa || null,
      request.localizacaoEstoque || "",
      request.scope || "individual",
      request.alertMessage || "",
      JSON.stringify(request.doubleChecks || []),
      request.createdAt,
      request.reviewedAt || null
    ])
  );
}

async function insertCatalogRejectedRequestRows(client, requests = []) {
  await insertRows(
    client,
    "catalog_rejected_requests",
    [
      "id",
      "original_request_id",
      "user_id",
      "created_by_user_id",
      "operator_user_id",
      "lot_id",
      "product_id",
      "type",
      "status",
      "codigo_ml",
      "descricao",
      "valor_unit",
      "preco_custo",
      "categoria",
      "subcategoria",
      "ncm",
      "ean",
      "data_validade",
      "link",
      "foto",
      "altura_caixa",
      "largura_caixa",
      "comprimento_caixa",
      "peso_caixa",
      "localizacao_estoque",
      "scope",
      "alert_message",
      "double_checks",
      "created_at",
      "rejected_at"
    ],
    requests.map((request) => [
      request.id,
      request.originalRequestId,
      request.userId,
      request.createdByUserId || request.userId,
      request.operatorUserId || null,
      request.lotId || null,
      request.productId || null,
      request.type,
      request.status || "rejected",
      request.codigoMl,
      request.descricao,
      request.valorUnit,
      request.precoCusto || 0,
      request.categoria || "",
      request.subcategoria || "",
      request.ncm || "",
      request.ean || "",
      request.dataValidade || "",
      request.link || "",
      request.foto || "",
      request.alturaCaixa || null,
      request.larguraCaixa || null,
      request.comprimentoCaixa || null,
      request.pesoCaixa || null,
      request.localizacaoEstoque || "",
      request.scope || "individual",
      request.alertMessage || "",
      JSON.stringify(request.doubleChecks || []),
      request.createdAt,
      request.rejectedAt
    ])
  );
}

async function scanLotRzPg({ userId, lotId, codigoRz, codigoMl, palletAutomatico = false, confirmarExcedente = false }) {
  if (palletAutomatico) await ensurePalletClosuresTablePg();
  const client = await getPgPool().connect();
  const palletAberto = codigoRz;
  let scan;
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nÃ£o encontrado.");

    if (palletAutomatico && lot.baixaAutomaticaPallet) {
      const target = await chooseAutoPalletPg(client, { lotId: lot.id, codigoRz, codigoMl, confirmarExcedente });
      if (target?.confirmar) scan = unconfirmedExcessScan({ lotId: lot.id, codigoRz, codigoMl, palletFechado: target.palletFechado });
      else if (target) codigoRz = target.codigoRz;
    }
    // Nada e gravado enquanto o operador nao confirma o excedente.
    if (scan) {
      await client.query("rollback");
      return { scan, lot: await getUserLotRzDetail(userId, lotId, codigoRz) };
    }

    scan = {
      id: randomUUID(),
      lotId: lot.id,
      codigoRz,
      codigoMl,
      status: "ok",
      createdAt: new Date().toISOString()
    };
    if (palletAberto !== codigoRz) scan.palletAberto = palletAberto;

    const sameRzResult = await client.query(
      `
        select
          ri.*,
          p.codigo_ml as product_codigo_ml,
          p.sku as product_sku,
          p.origem as product_origem
        from rz_items ri
        join products p on p.id = ri.product_id
        where ri.lot_id = $1
          and ri.codigo_rz = $2
          and (
            upper(trim(p.codigo_ml)) = upper(trim($3))
            or upper(trim(p.sku)) = upper(trim($3))
            or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($3))
          )
        order by ri.created_at asc
        for update of ri
      `,
      [lot.id, codigoRz, codigoMl]
    );

    ensureUnambiguousPgScanRows(sameRzResult.rows);
    const sameRzItem = choosePgRzItemForScan(sameRzResult.rows);
    if (sameRzItem) {
      const nextQtdConferida = Number(sameRzItem.qtd_conferida) + 1;
      const moved = isPalletRzItemType(sameRzItem.tipo_item) && nextQtdConferida > Number(sameRzItem.qtd_esperada)
        ? await takePendingSheetUnitPg(client, { lotId: lot.id, productId: sameRzItem.product_id, codigoRz })
        : null;
      if (moved) {
        await client.query(
          "update rz_items set qtd_esperada = qtd_esperada + 1, valor_total = valor_total + $2 where id = $1",
          [sameRzItem.id, moved.unitValue]
        );
        sameRzItem.qtd_esperada = Number(sameRzItem.qtd_esperada) + 1;
        scan.movedFromRz = moved.codigoRz;
      }
      const nextTipoItem =
        nextQtdConferida > Number(sameRzItem.qtd_esperada) && sameRzItem.tipo_item === "esperado" ? "excedente_outro_rz" : sameRzItem.tipo_item;
      await client.query("update rz_items set qtd_conferida = $1, tipo_item = $2 where id = $3", [nextQtdConferida, nextTipoItem, sameRzItem.id]);
      if (sameRzItem.product_origem === "excedente_externo") {
        await client.query("update products set qtd_total = qtd_total + 1 where id = $1", [sameRzItem.product_id]);
      }
      if (nextQtdConferida > Number(sameRzItem.qtd_esperada)) scan.status = "excedente";
    } else {
      const sameLotProduct = await client.query(
        `
          select id
          from products
          where lot_id = $1
            and (
              upper(trim(codigo_ml)) = upper(trim($2))
              or upper(trim(sku)) = upper(trim($2))
              or regexp_replace(upper(trim(sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2))
            )
        `,
        [lot.id, codigoMl]
      );
      ensureUnambiguousPgScanRows(sameLotProduct.rows);
      if (sameLotProduct.rows.length) {
        scan.status = "outro_rz";
        const productItems = await client.query(
          `select codigo_rz as "codigoRz", qtd_esperada as "qtdEsperada", qtd_conferida as "qtdConferida"
           from rz_items where lot_id = $1 and product_id = $2 order by created_at asc, id asc`,
          [lot.id, sameLotProduct.rows[0].id]
        );
        scan.suggestedRzs = suggestRzsForOtherPalletScan(productItems.rows, codigoRz);
      } else {
        const history = await findPgExternalExcessHistory(client, userId, lot.id, codigoMl, 5);
        scan.status = history.length ? "historico" : "desconhecido";
        scan.history = history;
      }
    }

    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [scan.id, scan.lotId, scan.codigoRz, scan.codigoMl, scan.status, scan.history ? JSON.stringify(scan.history) : null, scan.createdAt]
    );
    if (scan.palletAberto) await client.query("update scans set pallet_aberto = $2 where id = $1", [scan.id, scan.palletAberto]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { scan, lot: await getUserLotRzDetail(userId, lotId, codigoRz) };
}

async function incrementLotRzItemScanPg({ userId, lotId, codigoRz, itemId }) {
  const client = await getPgPool().connect();
  let scan;
  let product;
  let item;
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nao encontrado.");

    const itemResult = await client.query(
      `
        select
          ri.*,
          p.id as product_id,
          p.created_by_user_id as product_created_by_user_id,
          p.operator_user_id as product_operator_user_id,
          p.codigo_ml as product_codigo_ml,
          p.sku as product_sku,
          p.descricao as product_descricao,
          p.valor_unit as product_valor_unit,
          p.preco_custo as product_preco_custo,
          p.qtd_total as product_qtd_total,
          p.categoria as product_categoria,
          p.subcategoria as product_subcategoria,
          p.ncm as product_ncm,
          p.ean as product_ean,
          p.link as product_link,
          p.foto as product_foto,
          p.origem as product_origem,
          p.created_at as product_created_at
        from rz_items ri
        join products p on p.id = ri.product_id
        where ri.id = $1
          and ri.lot_id = $2
          and ri.codigo_rz = $3
        limit 1
        for update of ri
      `,
      [itemId, lot.id, codigoRz]
    );
    const row = itemResult.rows[0];
    if (!row) throw notFound("Item nao encontrado nesta RZ.");

    const nextQtdConferida = Number(row.qtd_conferida) + 1;
    const moved = isPalletRzItemType(row.tipo_item) && nextQtdConferida > Number(row.qtd_esperada)
      ? await takePendingSheetUnitPg(client, { lotId: lot.id, productId: row.product_id, codigoRz })
      : null;
    if (moved) {
      await client.query(
        "update rz_items set qtd_esperada = qtd_esperada + 1, valor_total = valor_total + $2 where id = $1",
        [row.id, moved.unitValue]
      );
      row.qtd_esperada = Number(row.qtd_esperada) + 1;
    }
    const nextTipoItem =
      nextQtdConferida > Number(row.qtd_esperada) && row.tipo_item === "esperado" ? "excedente_outro_rz" : row.tipo_item;
    await client.query("update rz_items set qtd_conferida = $1, tipo_item = $2 where id = $3", [nextQtdConferida, nextTipoItem, row.id]);
    if (row.product_origem === "excedente_externo") {
      await client.query("update products set qtd_total = qtd_total + 1 where id = $1", [row.product_id]);
    }

    scan = {
      id: randomUUID(),
      lotId: lot.id,
      codigoRz,
      codigoMl: row.product_codigo_ml || row.product_sku || "",
      status: nextQtdConferida > Number(row.qtd_esperada) ? "excedente" : "ok",
      createdAt: new Date().toISOString()
    };
    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [scan.id, scan.lotId, scan.codigoRz, scan.codigoMl, scan.status, null, scan.createdAt]
    );

    item = rzItemFromRow({ ...row, qtd_conferida: nextQtdConferida, tipo_item: nextTipoItem });
    product = productFromRow({
      id: row.product_id,
      lot_id: lot.id,
      created_by_user_id: row.product_created_by_user_id,
      operator_user_id: row.product_operator_user_id,
      codigo_ml: row.product_codigo_ml,
      sku: row.product_sku,
      descricao: row.product_descricao,
      valor_unit: row.product_valor_unit,
      preco_custo: row.product_preco_custo,
      qtd_total: row.product_qtd_total,
      categoria: row.product_categoria,
      subcategoria: row.product_subcategoria,
      ncm: row.product_ncm,
      ean: row.product_ean,
      link: row.product_link,
      foto: row.product_foto,
      origem: row.product_origem,
      created_at: row.product_created_at
    });
    item.product = product;
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { scan, item, product, lot: await getUserLotRzDetail(userId, lotId, codigoRz) };
}

async function splitLotProductPg({ userId, operatorUserId = null, lotId, productId, codigoRz, kitQuantity, sellableQuantity, descricao }) {
  const client = await getPgPool().connect();
  let product;
  let originalProduct;
  try {
    await ensureSkuReservationSchema(client);
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1 for update", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nao encontrado.");

    const productResult = await client.query("select * from products where id = $1 and lot_id = $2 for update", [productId, lot.id]);
    const current = productResult.rows[0] && productFromRow(productResult.rows[0]);
    if (!current) throw notFound("Produto nao encontrado neste lote.");

    const itemResult = await client.query(
      "select * from rz_items where lot_id = $1 and product_id = $2 and codigo_rz = $3 for update",
      [lot.id, current.id, codigoRz]
    );
    const item = itemResult.rows[0];
    if (!item) throw notFound("Item nao encontrado nesta RZ.");

    const split = calculateSplitProductValues(current, rzItemFromRow(item), { kitQuantity, sellableQuantity, descricao });
    const fromExcess = isSplitSourceUnitExcess(rzItemFromRow(item));
    const totalDecrement = !fromExcess || current.origem === "excedente_externo" ? 1 : 0;
    const updatedOriginal = await client.query(
      `update products
       set qtd_total = greatest(qtd_total - $3, 0)
       where id = $1 and lot_id = $2
       returning *`,
      [current.id, lot.id, totalDecrement]
    );
    originalProduct = productFromRow(updatedOriginal.rows[0]);

    const now = new Date().toISOString();
    const existingSplit = await client.query(
      "select * from products where lot_id = $1 and split_source_product_id = $2 order by created_at asc limit 1 for update",
      [lot.id, current.id]
    );
    if (existingSplit.rows[0]) {
      const updatedSplit = await client.query(
        `
          update products
          set descricao = $2,
              valor_unit = $3,
              preco_custo = $4,
              qtd_total = qtd_total + $5,
              bling_alert_dismissed = false
          where id = $1
          returning *
        `,
        [existingSplit.rows[0].id, split.descricao, split.valorUnit, split.precoCusto, sellableQuantity]
      );
      product = productFromRow(updatedSplit.rows[0]);
    } else {
      const usedCodes = await client.query("select codigo_ml from products where lot_id = $1", [lot.id]);
      const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);
      const reservation = await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
      const codigoMl = generateSplitCodigoMl({ ...lot, proximoSequencialSku: reservation.sequence }, new Set(usedCodes.rows.map((row) => normalizeCode(row.codigo_ml))));
      const newProductResult = await client.query(
        `insert into products (
           id, lot_id, created_by_user_id, operator_user_id, codigo_ml, sku, descricao,
           valor_unit, preco_custo, qtd_total, categoria, subcategoria, ncm, ean,
           data_validade, link, foto, altura_caixa, largura_caixa, comprimento_caixa,
           peso_caixa, localizacao_estoque, origem, split_source_product_id, created_at
         )
         values (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12, $13, $14,
           $15, $16, $17, $18, $19, $20,
           $21, $22, $23, $24, $25
         )
         returning *`,
        [
          randomUUID(),
          lot.id,
          current.createdByUserId || null,
          current.operatorUserId || null,
          codigoMl,
          reservation.sku,
          split.descricao,
          split.valorUnit,
          split.precoCusto,
          sellableQuantity,
          current.categoria || "",
          current.subcategoria || "",
          current.ncm || "",
          current.ean || "",
          current.dataValidade || "",
          current.link || "",
          current.foto || "",
          current.alturaCaixa || null,
          current.larguraCaixa || null,
          current.comprimentoCaixa || null,
          current.pesoCaixa || null,
          current.localizacaoEstoque || "",
          current.origem || "planilha",
          current.id,
          now
        ]
      );
      product = productFromRow(newProductResult.rows[0]);
      await consumeSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId, productId: product.id });
      await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
    }

    const nextOriginalEsperada = Math.max(0, Number(item.qtd_esperada || 0) - (fromExcess ? 0 : 1));
    const nextOriginalConferida = Math.max(0, Number(item.qtd_conferida || 0) - 1);
    await client.query(
      `update rz_items
       set qtd_esperada = $6::integer,
           qtd_conferida = $7::integer,
           valor_total = round(($6::integer * $4::numeric)::numeric, 2),
           tipo_item = $5
       where id = $1 and lot_id = $2 and product_id = $3`,
      [
        item.id,
        lot.id,
        current.id,
        current.valorUnit || 0,
        splitItemType(item.tipo_item, nextOriginalConferida, nextOriginalEsperada),
        nextOriginalEsperada,
        nextOriginalConferida
      ]
    );

    const splitItemResult = await client.query(
      "select * from rz_items where lot_id = $1 and product_id = $2 and codigo_rz = $3 limit 1 for update",
      [lot.id, product.id, codigoRz]
    );
    if (splitItemResult.rows[0]) {
      const splitRow = splitItemResult.rows[0];
      const nextSplitEsperada = Number(splitRow.qtd_esperada || 0) + (fromExcess ? 0 : sellableQuantity);
      const nextSplitConferida = Number(splitRow.qtd_conferida || 0) + sellableQuantity;
      await client.query(
        `update rz_items
         set qtd_esperada = $2::integer,
             qtd_conferida = $3::integer,
             valor_total = round(($2::integer * $4::numeric)::numeric, 2),
             tipo_item = $5
         where id = $1`,
        [splitRow.id, nextSplitEsperada, nextSplitConferida, product.valorUnit || 0, splitItemType(splitRow.tipo_item, nextSplitConferida, nextSplitEsperada)]
      );
    } else {
      await insertLotRows(client, { rzItems: [buildSplitRzItem(lot, product, codigoRz, sellableQuantity, { fromExcess, sourceType: item.tipo_item })] });
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { product, originalProduct, lot: await getUserLotDetail(userId, lotId) };
}

async function decrementLotRzScanPg({ userId, lotId, codigoRz, codigoMl }) {
  const client = await getPgPool().connect();
  let scan;
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nÃ£o encontrado.");

    const sameRzResult = await client.query(
      `
        select
          ri.*,
          p.codigo_ml as product_codigo_ml,
          p.sku as product_sku,
          p.origem as product_origem
        from rz_items ri
        join products p on p.id = ri.product_id
        where ri.lot_id = $1
          and ri.codigo_rz = $2
          and (
            upper(trim(p.codigo_ml)) = upper(trim($3))
            or upper(trim(p.sku)) = upper(trim($3))
            or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($3))
          )
        order by ri.created_at asc
        for update of ri
      `,
      [lot.id, codigoRz, codigoMl]
    );

    ensureUnambiguousPgScanRows(sameRzResult.rows);
    const sameRzItem = choosePgRzItemForDecrement(sameRzResult.rows);
    if (!sameRzItem) throw notFound("CÃ³digo ML nÃ£o encontrado neste RZ.");
    if (Number(sameRzItem.qtd_conferida) <= 0) throw new Error("Este CÃ³digo ML jÃ¡ estÃ¡ com quantidade conferida zerada.");

    const nextQtdConferida = Number(sameRzItem.qtd_conferida) - 1;
    const nextTipoItem =
      sameRzItem.tipo_item === "excedente_outro_rz" && nextQtdConferida <= Number(sameRzItem.qtd_esperada) ? "esperado" : sameRzItem.tipo_item;
    await client.query("update rz_items set qtd_conferida = $1, tipo_item = $2 where id = $3", [
      nextQtdConferida,
      nextTipoItem,
      sameRzItem.id
    ]);
    if (sameRzItem.product_origem === "excedente_externo") {
      await client.query("update products set qtd_total = greatest(qtd_total - 1, 0) where id = $1", [sameRzItem.product_id]);
    }

    scan = {
      id: randomUUID(),
      lotId: lot.id,
      codigoRz,
      codigoMl,
      status: "diminuido",
      createdAt: new Date().toISOString()
    };
    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [scan.id, scan.lotId, scan.codigoRz, scan.codigoMl, scan.status, null, scan.createdAt]
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { scan, lot: await getUserLotDetail(userId, lotId) };
}

async function decrementDiverseLotItemQuantityPg({ userId, lotId, codigoRz, codigoMl }) {
  const client = await getPgPool().connect();
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nao encontrado.");

    const itemResult = await client.query(
      `
        select
          ri.*,
          p.codigo_ml as product_codigo_ml,
          p.sku as product_sku,
          p.valor_unit as product_valor_unit
        from rz_items ri
        join products p on p.id = ri.product_id
        where ri.lot_id = $1
          and ri.codigo_rz = $2
          and (
            upper(trim(p.codigo_ml)) = upper(trim($3))
            or upper(trim(p.sku)) = upper(trim($3))
            or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($3))
          )
        order by ri.created_at asc
        for update of ri
      `,
      [lot.id, codigoRz, codigoMl]
    );
    ensureUnambiguousPgScanRows(itemResult.rows);
    const item = itemResult.rows[0];
    if (!item) throw notFound("Produto nao encontrado nesta remessa.");
    if (!isNoSheetRzItem({ tipoItem: item.tipo_item })) throw new Error("Esta diminuicao esta disponivel apenas para itens sem planilha.");
    if (Number(item.qtd_esperada || 0) <= 0) throw new Error("Este produto ja esta com quantidade zerada.");

    const nextExpected = Math.max(0, Number(item.qtd_esperada || 0) - 1);
    if (nextExpected <= 0 && Number(item.qtd_conferida || 0) <= 0) {
      await client.query("delete from rz_items where id = $1", [item.id]);
    } else {
      await client.query(
        "update rz_items set qtd_esperada = $1, valor_total = $2 where id = $3",
        [nextExpected, roundMoney(nextExpected * Number(item.product_valor_unit || 0)), item.id]
      );
    }
    await client.query("update products set qtd_total = greatest(qtd_total - 1, 0) where id = $1", [item.product_id]);
    const stillUsed = await client.query("select 1 from rz_items where product_id = $1 limit 1", [item.product_id]);
    if (!stillUsed.rows.length) await client.query("delete from products where id = $1", [item.product_id]);

    const scan = {
      id: randomUUID(),
      lotId: lot.id,
      codigoRz,
      codigoMl,
      status: "quantidade_diminuida",
      createdAt: new Date().toISOString()
    };
    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [scan.id, scan.lotId, scan.codigoRz, scan.codigoMl, scan.status, null, scan.createdAt]
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { lot: await getUserLotDetail(userId, lotId) };
}

async function createExternalExcessPg({ userId, createdByUserId = userId, operatorUserId = null, lotId, codigoRz, codigoMl }) {
  const client = await getPgPool().connect();
  let product;
  try {
    await ensureSkuReservationSchema(client);
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1 for update", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nÃ£o encontrado.");

    const history = (await findPgExternalExcessHistory(client, userId, lot.id, codigoMl, 1))[0];
    if (!history) throw notFound("Codigo ML nao encontrado no banco historico.");

    const existing = await client.query("select id from products where lot_id = $1 and codigo_ml = $2 limit 1", [lot.id, codigoMl]);
    if (existing.rows.length) throw new Error("Este CÃ³digo ML jÃ¡ existe no lote atual.");

    const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);
    const reservation = await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
    const records = buildExternalExcessRecords(lot, history, codigoRz, codigoMl, { createdByUserId, operatorUserId, sku: reservation.sku });
    product = records.product;
    await insertLotRows(client, { products: [records.product], rzItems: [records.item] });
    await consumeSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId, productId: records.product.id });
    await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { product, lot: await getUserLotDetail(userId, lotId) };
}

async function createManualExternalExcessPg({ userId, createdByUserId = userId, operatorUserId = null, lotId, codigoRz, codigoMl, manualProduct }) {
  const client = await getPgPool().connect();
  let result;
  try {
    await ensureSkuReservationSchema(client);
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1 for update", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nao encontrado.");

    const existing = await client.query("select id from products where lot_id = $1 and codigo_ml = $2 limit 1", [lot.id, codigoMl]);
    if (existing.rows.length) throw new Error("Este Codigo ML ja existe no lote atual.");

    const source = normalizeManualProduct(manualProduct, codigoMl);
    const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);
    const reservation = await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
    const records = buildExternalExcessRecords(lot, source, codigoRz, codigoMl, { createdByUserId, operatorUserId, sku: reservation.sku });
    await insertLotRows(client, { products: [records.product], rzItems: [records.item] });
    await mergePendingCatalogRequestPg(client, buildCatalogRequest({ userId, createdByUserId, operatorUserId, lot, product: records.product, type: "create", payload: source }));
    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), lot.id, codigoRz, codigoMl, "cadastro_manual", null, new Date().toISOString()]
    );
    await consumeSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId, productId: records.product.id });
    await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
    result = { status: "cadastro_manual", product: records.product };
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getUserLotDetail(userId, lotId) };
}

async function getExternalExcessProductPg({ userId, lotId, codigoRz, codigoMl }) {
  const result = await query(
    `
      select p.*
      from products p
      join lots l on l.id = p.lot_id
      join rz_items ri on ri.product_id = p.id
      where l.id = $1
        and l.user_id = $2
        and ri.codigo_rz = $3
        and p.codigo_ml = $4
        and p.origem = 'excedente_externo'
        and ri.tipo_item = 'excedente_externo'
      limit 1
    `,
    [lotId, userId, codigoRz, codigoMl]
  );
  if (!result.rows.length) throw notFound("Excedente externo nao encontrado nesta RZ.");
  return productFromRow(result.rows[0]);
}

async function deleteExternalExcessPg({ userId, lotId, codigoRz, codigoMl }) {
  const client = await getPgPool().connect();
  let product;
  try {
    await client.query("begin");
    const result = await client.query(
      `
        select p.*
        from products p
        join lots l on l.id = p.lot_id
        join rz_items ri on ri.product_id = p.id
        where l.id = $1
          and l.user_id = $2
          and ri.codigo_rz = $3
          and p.codigo_ml = $4
          and p.origem = 'excedente_externo'
          and ri.tipo_item = 'excedente_externo'
        limit 1
        for update of p
      `,
      [lotId, userId, codigoRz, codigoMl]
    );
    if (!result.rows.length) throw notFound("Excedente externo nao encontrado nesta RZ.");
    product = productFromRow(result.rows[0]);
    await client.query("delete from products where id = $1", [product.id]);
    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), lotId, codigoRz, codigoMl, "excedente_excluido", null, new Date().toISOString()]
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { product, lot: await getUserLotDetail(userId, lotId) };
}

async function addDiverseLotItemPg({ userId, createdByUserId = userId, operatorUserId = null, lotId, codigoMl, codigoRz, manualProduct, valorUnitOverride, quantidade = 1, preview = false, allowDuplicate = false }) {
  const client = await getPgPool().connect();
  let result;
  try {
    await ensureSkuReservationSchema(client);
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1 for update", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nÃƒÂ£o encontrado.");
    const reservationOperatorId = skuReservationOperatorKey(userId, operatorUserId);
    const expectedQuantity = normalizeExpectedQuantity(quantidade);

    const existingResult = await client.query("select * from products where lot_id = $1 and codigo_ml = $2 limit 1 for update", [lot.id, codigoMl]);
    const existing = existingResult.rows[0] && productFromRow(existingResult.rows[0]);
    if (existing && preview) {
      await client.query("commit");
      return { status: "preview_existing", product: existing, lot: await getUserLotDetail(userId, lotId) };
    }
    if (existing) {
      if (!allowDuplicate) {
        const error = new Error("SKU ja cadastrado neste lote. Confirme que deseja somar quantidade antes de continuar.");
        error.status = 409;
        error.code = "duplicate_requires_confirmation";
        throw error;
      }
      const itemResult = await client.query("select * from rz_items where product_id = $1 and codigo_rz = $2 limit 1 for update", [existing.id, codigoRz]);
      const existingItem = itemResult.rows[0];
      if (existingItem) {
        if (Number(existingItem.qtd_conferida || 0) >= Number(existingItem.qtd_esperada || 0)) {
          const moved = isPalletRzItemType(existingItem.tipo_item)
            ? await takePendingSheetUnitPg(client, { lotId: lot.id, productId: existing.id, codigoRz })
            : null;
          if (!moved) throw new Error("Quantidade prevista ja conferida para este SKU.");
          await client.query(
            "update rz_items set qtd_esperada = qtd_esperada + 1, qtd_conferida = qtd_conferida + 1, valor_total = valor_total + $2 where id = $1",
            [existingItem.id, moved.unitValue]
          );
          result = { status: "conferido_rz", product: existing, quantityApplied: 1, stockEntryRequired: true, movedFromRz: moved.codigoRz };
        } else {
          await client.query(
            `
              update rz_items
              set qtd_conferida = qtd_conferida + 1
              where id = $1
            `,
            [existingItem.id]
          );
          result = { status: "conferido_rz", product: existing, quantityApplied: 1, stockEntryRequired: true };
        }
      } else {
        const moved = await takePendingSheetUnitPg(client, { lotId: lot.id, productId: existing.id, codigoRz });
        if (moved) {
          const movedItem = { ...buildDiverseRzItem(lot, existing, codigoRz, { quantidade: 1, qtdConferida: 1 }), valorTotal: moved.unitValue };
          await insertLotRows(client, { rzItems: [movedItem] });
          result = { status: "mesmo_sku_novo_rz", product: existing, quantityApplied: 1, movedFromRz: moved.codigoRz };
        } else {
          await insertLotRows(client, { rzItems: [buildDiverseRzItem(lot, existing, codigoRz, { quantidade: expectedQuantity, qtdConferida: 1 })] });
          await client.query("update products set qtd_total = qtd_total + $2 where id = $1", [existing.id, expectedQuantity]);
          result = { status: "mesmo_sku_novo_rz", product: { ...existing, qtdTotal: existing.qtdTotal + expectedQuantity }, quantityApplied: 1 };
        }
      }
    } else {
      const approvedHistory = (await findPgProductHistory(client, userId, lot.id, codigoMl, 1))[0];
      const previousHistory = approvedHistory ? null : (await findPgPreviousProductHistory(client, userId, lot.id, codigoMl, 1))[0];
      const catalogProduct = approvedHistory || previousHistory ? null : await findPgCatalogProduct(client, codigoMl);
      const history = approvedHistory || previousHistory || catalogProduct;
      if (history && preview) {
        await client.query("commit");
        return { status: "preview", product: { ...history, codigoMl }, source: approvedHistory || previousHistory ? "historico" : "catalogo_oculto", lot: await getUserLotDetail(userId, lotId) };
      }
      if (!history && manualProduct) {
        const source = normalizeManualProduct(manualProduct, codigoMl);
        const reservation = await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
        const records = buildDiverseLotRecords(lot, source, codigoMl, codigoRz, { origem: "lote_sem_planilha_manual", createdByUserId, operatorUserId, sku: reservation.sku, quantidade: expectedQuantity, qtdConferida: 1 });
        await insertLotRows(client, { products: [records.product], rzItems: [records.item] });
        await mergePendingCatalogRequestPg(client, buildCatalogRequest({ userId, createdByUserId, operatorUserId, lot, product: records.product, type: "create", payload: source }));
        await consumeSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId, productId: records.product.id });
        await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
        result = { status: "cadastro_manual", product: records.product, parent: null, quantityApplied: 1 };
        await client.query("commit");
        return { ...result, lot: await getUserLotDetail(userId, lotId) };
      }

      if (!history) {
        const error = new Error("Codigo ML nao encontrado no banco historico. Preencha o cadastro manual para seguir.");
        error.status = 404;
        error.code = "manual_required";
        throw error;
      }

      const reservation = await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
      const records = buildDiverseLotRecords(lot, history, codigoMl, codigoRz, { valorUnitOverride, createdByUserId, operatorUserId, sku: reservation.sku, quantidade: expectedQuantity, qtdConferida: 1 });
      await insertLotRows(client, { products: [records.product], rzItems: [records.item] });
      await consumeSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId, productId: records.product.id });
      await ensureActiveSkuReservationInPg(client, { userId, lot, operatorUserId: reservationOperatorId });
      result = { status: "criado", product: records.product, parent: history, quantityApplied: 1 };
    }

    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getUserLotDetail(userId, lotId) };
}

// Bipagem na bag: uma transacao so, sem DDL dentro dela (DDL pegaria AccessExclusive e causaria deadlock).
async function scanLaudoIntoBagTransactionPg({ userId, transferLotId, code }) {
  const bagSettings = normalizeTriageTransferSettings(await getUserTriageTransferSettings(userId));
  await ensureTransferItemWmsColumnsPg(); // DDL fora da transacao
  const client = await getPgPool().connect();
  let result;
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote de transferencia nao encontrado.");
    if (lot.status === "synced") throw new Error("Este lote ja foi enviado ao Bling.");
    result = await scanLaudoIntoBagPg(client, { userId, lot, code, bagSettings });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { ...result, lot: await getTransferLotDetail(userId, transferLotId) };
}

const BAG_RELEASED_SCAN_REFUSAL = "Esta bag ja foi liberada.";

async function scanLaudoIntoBagPg(client, { userId, lot, code, bagSettings }) {
  // lot ja vem travado (for update) pelo chamador
  if (lot.status !== "open") throw new Error(BAG_RELEASED_SCAN_REFUSAL);
  const candidates = triageCodeCandidates(code);
  const itemResult = candidates.length
    ? await client.query(
      "select * from triage_items where user_id = $1 and upper(code) = any($2::text[]) order by created_at desc limit 1",
      [userId, candidates]
    )
    : { rows: [] };
  if (!itemResult.rows[0]) throw new Error(BAG_SCAN_LAUDO_ONLY_MESSAGE);
  // rele o laudo ja travado: o diagnostico lido antes do lock pode ter mudado (rediagnostico concorrente)
  const lockedItem = await client.query("select * from triage_items where id = $1 for update", [itemResult.rows[0].id]);
  if (!lockedItem.rows[0]) throw new Error(BAG_SCAN_LAUDO_ONLY_MESSAGE);
  const triageItem = triageItemFromRow(lockedItem.rows[0]);
  const triageResult = await client.query(
    "select * from transfer_lots where user_id = $1 and source = 'triage' and triage_item_id = $2 order by created_at desc limit 1 for update",
    [userId, triageItem.id]
  );
  const triageTransfer = triageResult.rows[0] ? transferLotFromRow(triageResult.rows[0]) : null;
  const factsResult = await client.query(
    `select tl.id, tl.name, tl.bag_destination, tl.grouping_type, tl.status
     from transfer_items ti
     join transfer_lots tl on tl.id = ti.transfer_lot_id
     where ti.triage_item_id = $1 and tl.user_id = $2`,
    [triageItem.id, userId]
  );
  const lotFacts = factsResult.rows.map((row) => ({
    id: row.id,
    name: row.name,
    bagDestination: row.bag_destination || "",
    type: normalizeTransferLotType(row.grouping_type),
    status: row.status
  }));
  const absorb = decideBagLaudoScan({ settings: bagSettings, triageItem, bag: lot, facts: bagScanFactsFromLots(lotFacts, lot, triageTransfer) });
  if (absorb) {
    await client.query("update transfer_lots set status = 'bagged', bagged_into_transfer_lot_id = $2 where id = $1", [absorb.id, lot.id]);
  }
  const triageProduct = transferProductFromTriageItem(triageItem);
  await insertTransferItemRows(client, [buildTransferItem(lot.id, triageProduct)]);
  return { status: "added", product: triageProduct, baggedTriageTransferLotId: absorb ? absorb.id : "" };
}

async function scanTransferLotPg({ userId, transferLotId, code, externalProduct = null }) {
  const peek = await query("select bag_destination from transfer_lots where id = $1 and user_id = $2 limit 1", [transferLotId, userId]);
  if (peek.rows[0]?.bag_destination) return scanLaudoIntoBagTransactionPg({ userId, transferLotId, code });
  await ensureTransferItemWmsColumnsPg(); // DDL fora da transacao
  const client = await getPgPool().connect();
  let result;
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote de transferencia nao encontrado.");
    if (lot.status === "synced") throw new Error("Este lote ja foi enviado ao Bling.");
    if (lot.status !== "open") throw new Error(TRANSFER_CLOSED_SCAN_REFUSAL);

    let product = isAuctionGrouping(lot)
      ? await findPgAuctionGroupingTriageProduct(client, userId, code, lot.id) || await findPgTransferProduct(client, userId, code) || externalProduct
      : await findPgTransferProduct(client, userId, code) || await findPgLaudoTransferProduct(client, userId, code) || externalProduct;
    if (!product) throw notFound(isAuctionGrouping(lot) ? "Produto nao encontrado. Bipe uma etiqueta de triagem ou SKU valido." : "Produto nao encontrado nos lotes deste usuario.");
    const itemResult = product.triageItemId
      ? await client.query("select * from transfer_items where transfer_lot_id = $1 and triage_item_id = $2 limit 1 for update", [lot.id, product.triageItemId])
      : product.id
      ? await client.query("select * from transfer_items where transfer_lot_id = $1 and product_id = $2 limit 1 for update", [lot.id, product.id])
      : await client.query(
        `select * from transfer_items
         where transfer_lot_id = $1
           and product_id is null
           and (
             upper(trim(codigo_ml)) = upper(trim($2))
             or upper(trim(sku)) = upper(trim($2))
             or regexp_replace(upper(trim(sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2))
             or upper(trim(ean)) = upper(trim($2))
           )
         limit 1 for update`,
        [lot.id, code]
      );
    const existing = itemResult.rows[0] && transferItemFromRow(itemResult.rows[0]);
    // Bipou SKU/EAN (o comum na operacao) e a linha esta sem foto: leva a foto do laudo mais recente do mesmo SKU,
    // preferindo um laudo que foi para o mesmo deposito; depois, RMA so com RMA (nao leva foto de peca quebrada para venda).
    if (!isAuctionGrouping(lot) && !product.diagnosisPhoto && !existing?.diagnosisPhoto && product.sku) {
      const photo = await client.query(
        `select ti.diagnosis_photo from triage_items ti
         where ti.user_id = $1 and upper(trim(ti.sku)) = upper(trim($2)) and coalesce(ti.diagnosis_photo, '') <> ''
         order by exists (
             select 1 from transfer_lots tl
             where tl.triage_item_id = ti.id and tl.source = 'triage'
               and upper(trim(tl.deposito_destino)) = upper(trim($3))
           ) desc,
           (upper(coalesce(ti.destination, '')) = 'RMA') = (upper(coalesce($3, '')) like '%RMA%') desc,
           ti.diagnosed_at desc nulls last
         limit 1`,
        [userId, product.sku, lot.depositoDestino || ""]
      );
      if (photo.rows[0]?.diagnosis_photo) product = { ...product, diagnosisPhoto: photo.rows[0].diagnosis_photo };
    }
    const now = new Date().toISOString();
    if (existing) {
      if (isAuctionGrouping(lot) && product.triageItemId) throw new Error("Esta etiqueta de triagem ja esta neste agrupamento.");
      await client.query(
        `update transfer_items set quantidade = quantidade + 1, created_at = $2,
           diagnosis_photo = coalesce(nullif(diagnosis_photo, ''), $3) where id = $1`,
        [existing.id, now, product.diagnosisPhoto || ""]
      );
      result = { status: "updated", product };
    } else {
      await insertTransferItemRows(client, [buildTransferItem(lot.id, product)]);
      result = { status: "added", product };
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getTransferLotDetail(userId, transferLotId) };
}

async function receiveTransferLotScanPg({ userId, transferLotId, code, wmsLocation = "" }) {
  await ensureTransferItemWmsColumnsPg(); // DDL fora da transacao
  await ensureWmsExpeditionTablesPg(); // unidade WMS do recebimento grava dentro da transacao
  const client = await getPgPool().connect();
  let result;
  try {
    await client.query("begin");
    const lotResult = userId
      ? await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId])
      : await client.query("select * from transfer_lots where id = $1 limit 1 for update", [transferLotId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
    if (lot.status === "synced") throw new Error("Esta transferencia ja foi enviada ao Bling.");
    if (lot.status === "open") throw new Error("A remessa ainda nao foi liberada pelo CD.");
    await bagRefusalForBaggedLotPg(client, lot);
    await assertBagReceivable(lot);

    const itemResult = await client.query(
      `select ti.*, coalesce(nullif(ti.triage_code, ''), tri.code, '') as triage_code
       , coalesce(tri.descricao, '') as triage_descricao
       , coalesce(tri.security_seal_code, '') as security_seal_code
       from transfer_items ti
       left join triage_items tri on tri.id = ti.triage_item_id
       where ti.transfer_lot_id = $1
         and (
           upper(trim(ti.codigo_ml)) = upper(trim($2))
           or upper(trim(ti.sku)) = upper(trim($2))
           or regexp_replace(upper(trim(ti.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2))
           or upper(trim(ti.ean)) = upper(trim($2))
           or upper(trim(coalesce(nullif(ti.triage_code, ''), tri.code, ''))) = upper(trim($2))
           or upper(trim(coalesce(tri.security_seal_code, ''))) = upper(trim($2))
         )
       order by case when ti.quantidade_conferida < ti.quantidade then 0 else 1 end, ti.created_at asc
       limit 1 for update of ti`,
      [lot.id, code]
    );
    if (!itemResult.rows.length) throw notFound("Produto nao previsto nesta remessa.");

    const item = transferItemFromRow(itemResult.rows[0]);
    if (Number(item.quantidadeConferida || 0) >= Number(item.quantidade || 0)) throw new Error("Produto ja conferido nesta remessa.");
    const normalizedWmsLocation = await resolveTransferWmsLocation(lot, wmsLocation);
    const nextReceived = Number(item.quantidadeConferida || 0) + 1;
    const now = new Date().toISOString();
    await client.query("update transfer_items set quantidade_conferida = $2, wms_location = $3, created_at = $4 where id = $1", [item.id, nextReceived, normalizedWmsLocation || item.wmsLocation || "", now]);
    if (normalizedWmsLocation) await addWmsUnitForReceivedItemPg(client, { lot, item, location: normalizedWmsLocation, code, now });

    const itemsResult = await client.query("select * from transfer_items where transfer_lot_id = $1", [lot.id]);
    const items = itemsResult.rows.map((row) => row.id === item.id ? { ...transferItemFromRow(row), quantidadeConferida: nextReceived, wmsLocation: normalizedWmsLocation || item.wmsLocation || "", createdAt: now } : transferItemFromRow(row));
    updateTransferLotReceivingStatus(lot, items);
    await client.query("update transfer_lots set status = $2 where id = $1", [lot.id, lot.status]);
    result = { status: nextReceived > Number(item.quantidade || 0) ? "over" : "received", item: { ...item, quantidadeConferida: nextReceived, wmsLocation: normalizedWmsLocation || item.wmsLocation || "", createdAt: now } };
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: userId ? await getTransferLotDetail(userId, transferLotId) : await getPublicTransferLotDetail(transferLotId) };
}

async function confirmTransferLotTotalPg({ transferLotId, receivedTotal, reporterName = "" }) {
  const client = await getPgPool().connect();
  let result;
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from transfer_lots where id = $1 limit 1 for update", [transferLotId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
    if (lot.status === "synced") throw new Error("Esta transferencia ja foi enviada ao Bling.");
    if (lot.status === "open") throw new Error("A remessa ainda nao foi liberada pelo CD.");
    await bagRefusalForBaggedLotPg(client, lot);
    await assertBagReceivable(lot);

    const itemsResult = await client.query("select * from transfer_items where transfer_lot_id = $1", [lot.id]);
    let lotItems = itemsResult.rows.map(transferItemFromRow);
    const previous = lot.bagDestination ? bagTotalPreviousState(lot) : null;
    if (lot.bagDestination) {
      // bag: recusa antes de qualquer escrita; total certo marca cada peca conferida na mesma transacao
      assertBagTotalConfirmable(lotItems, receivedTotal);
      await client.query("update transfer_items set quantidade_conferida = quantidade where transfer_lot_id = $1", [lot.id]);
      lotItems = lotItems.map((item) => ({ ...item, quantidadeConferida: Number(item.quantidade || 0) }));
    }
    const reports = [];
    applyTransferLotTotalConfirmation(lot, lotItems, reports, { receivedTotal, reporterName });
    await client.query(
      "update transfer_lots set status = $2, received_total = $3, received_at = $4, received_by_name = $5 where id = $1",
      [lot.id, lot.status, lot.receivedTotal, lot.receivedAt, lot.receivedByName]
    );
    if (reports.length) await insertTransferDivergenceReportRows(client, reports);
    result = {
      status: transferLotTotalConfirmationStatus(lot, lotItems),
      ...(previous ? { bagUndo: { previous, confirmedAt: lot.receivedAt } } : {})
    };
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getPublicTransferLotDetail(transferLotId) };
}

async function forceReceiveTransferLotScanPg({ transferLotId, code, reason, wmsLocation = "" }) {
  await ensureTransferItemWmsColumnsPg(); // DDL fora da transacao
  await ensureWmsExpeditionTablesPg(); // unidade WMS do recebimento grava dentro da transacao
  const client = await getPgPool().connect();
  let result;
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from transfer_lots where id = $1 limit 1 for update", [transferLotId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
    if (lot.status === "synced") throw new Error("Esta transferencia ja foi enviada ao Bling.");
    if (lot.status === "open") throw new Error("A remessa ainda nao foi liberada pelo CD.");
    await bagRefusalForBaggedLotPg(client, lot);
    await assertBagReceivable(lot);
    const normalizedWmsLocation = await resolveTransferWmsLocation(lot, wmsLocation);

    const product = await findPgTransferProduct(client, lot.userId, code);
    if (!product) throw notFound("Produto nao encontrado nos lotes deste usuario.");
    const existingResult = await client.query(
      "select * from transfer_items where transfer_lot_id = $1 and product_id = $2 for update",
      [lot.id, product.id]
    );
    const existingItems = existingResult.rows.map(transferItemFromRow);
    if (existingItems.some((item) => Number(item.quantidade || 0) > 0)) throw new Error("Produto previsto na remessa. Use a conferencia normal.");

    const now = new Date().toISOString();
    let item = existingItems.find((candidate) => Number(candidate.quantidade || 0) === 0);
    if (item) {
      const nextReceived = Number(item.quantidadeConferida || 0) + 1;
      await client.query(
        "update transfer_items set quantidade_conferida = $2, wms_location = $3, force_reason = $4, force_code = $5, force_at = $6, created_at = $6 where id = $1",
        [item.id, nextReceived, normalizedWmsLocation || item.wmsLocation || "", reason, code, now]
      );
      item = { ...item, quantidadeConferida: nextReceived, wmsLocation: normalizedWmsLocation || item.wmsLocation || "", forceReason: reason, forceCode: code, forceAt: now };
    } else {
      item = {
        ...buildTransferItem(lot.id, product),
        quantidade: 0,
        quantidadeConferida: 1,
        wmsLocation: normalizedWmsLocation,
        forceReason: reason,
        forceCode: code,
        forceAt: now
      };
      await insertTransferItemRows(client, [item]);
    }
    const occurrence = buildForcedTransferOccurrence({ transferLotId: lot.id, itemId: item.id, code, reason, createdAt: now });
    await insertTransferForcedOccurrenceRows(client, [occurrence]);
    if (normalizedWmsLocation) await addWmsUnitForReceivedItemPg(client, { lot, item, location: normalizedWmsLocation, code, now });

    const itemsResult = await client.query("select * from transfer_items where transfer_lot_id = $1", [lot.id]);
    updateTransferLotReceivingStatus(lot, itemsResult.rows.map(transferItemFromRow));
    await client.query("update transfer_lots set status = $2 where id = $1", [lot.id, lot.status]);
    result = { status: "forced", item, occurrence };
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getPublicTransferLotDetail(transferLotId) };
}

async function reportTransferLotDivergencePg({ userId = null, report }) {
  const client = await getPgPool().connect();
  try {
    await client.query("begin");
    const lotResult = userId
      ? await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [report.transferLotId, userId])
      : await client.query("select * from transfer_lots where id = $1 limit 1 for update", [report.transferLotId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Remessa de transferencia nao encontrada.");
    await bagRefusalForBaggedLotPg(client, lot);
    await assertBagReceivable(lot);
    await insertTransferDivergenceReportRows(client, [report]);
    if (lot.status !== "synced") await client.query("update transfer_lots set status = 'divergent' where id = $1", [lot.id]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return {
    report,
    lot: userId ? await getTransferLotDetail(userId, report.transferLotId) : await getPublicTransferLotDetail(report.transferLotId)
  };
}

async function decrementTransferLotItemPg({ userId, transferLotId, itemId }) {
  const client = await getPgPool().connect();
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote de transferencia nao encontrado.");
    if (lot.status === "synced") throw new Error("Este lote ja foi enviado ao Bling.");
    const item = await client.query("select * from transfer_items where id = $1 and transfer_lot_id = $2 limit 1 for update", [itemId, lot.id]);
    if (!item.rows.length) throw notFound("Item nao encontrado no lote.");
    if (lot.bagDestination && item.rows[0].triage_item_id) throw new Error("Para tirar o laudo da bag, exclua o item.");
    if (Number(item.rows[0].quantidade || 0) <= 1) await client.query("delete from transfer_items where id = $1", [itemId]);
    else await client.query("update transfer_items set quantidade = quantidade - 1 where id = $1", [itemId]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { lot: await getTransferLotDetail(userId, transferLotId) };
}

async function deleteTransferLotItemPg({ userId, transferLotId, itemId }) {
  const client = await getPgPool().connect();
  let result = {};
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote de transferencia nao encontrado.");
    if (lot.status !== "open") throw new Error("So e possivel excluir itens enquanto o CD esta montando a remessa.");
    const item = await client.query("select * from transfer_items where id = $1 and transfer_lot_id = $2 limit 1 for update", [itemId, lot.id]);
    if (!item.rows.length) throw notFound("Item nao encontrado no lote.");
    const triageItemId = item.rows[0].triage_item_id || "";
    let removedLaudo = null;
    if (lot.bagDestination && triageItemId) {
      // ordem de locks: bag -> laudo -> agrupamento automatico
      const triageRow = await client.query("select code from triage_items where id = $1 for update", [triageItemId]);
      const restoredId = await restoreBaggedTriageTransferPg(client, { userId, bagId: lot.id, triageItemId });
      removedLaudo = { code: triageRow.rows[0]?.code || "", triageTransferLotId: restoredId };
    }
    await client.query("delete from transfer_items where id = $1 and transfer_lot_id = $2", [itemId, lot.id]);
    result = { item: transferItemFromRow(item.rows[0]), ...(removedLaudo ? { removedLaudo } : {}) };
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getTransferLotDetail(userId, transferLotId) };
}

async function restoreBaggedTriageTransferPg(client, { userId, bagId, triageItemId }) {
  const result = await client.query(
    `update transfer_lots set status = 'waiting_store', bagged_into_transfer_lot_id = ''
     where user_id = $1 and source = 'triage' and triage_item_id = $2 and status = 'bagged' and bagged_into_transfer_lot_id = $3
     returning id`,
    [userId, triageItemId, bagId]
  );
  return result.rows[0]?.id || "";
}

async function deleteBagPg({ userId, transferLotId }) {
  const client = await getPgPool().connect();
  const restoredTriageTransferLotIds = [];
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from transfer_lots where id = $1 and user_id = $2 limit 1 for update", [transferLotId, userId]);
    const lot = lotResult.rows[0] && transferLotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote de transferencia nao encontrado.");
    if (!lot.bagDestination) throw new Error("Este agrupamento nao e uma bag.");
    if (lot.status !== "open") throw new Error("So e possivel excluir a bag enquanto ela esta aberta.");
    const items = await client.query("select distinct triage_item_id from transfer_items where transfer_lot_id = $1 and triage_item_id is not null order by triage_item_id", [lot.id]);
    for (const row of items.rows) {
      await client.query("select id from triage_items where id = $1 for update", [row.triage_item_id]);
      const restoredId = await restoreBaggedTriageTransferPg(client, { userId, bagId: lot.id, triageItemId: row.triage_item_id });
      if (restoredId) restoredTriageTransferLotIds.push(restoredId);
    }
    await client.query("delete from transfer_items where transfer_lot_id = $1", [lot.id]);
    await client.query("delete from transfer_lots where id = $1 and user_id = $2", [lot.id, userId]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { restoredTriageTransferLotIds };
}

async function deleteLotRzItemPg({ userId, lotId, codigoRz, itemId }) {
  const client = await getPgPool().connect();
  let result = {};
  try {
    await client.query("begin");
    const lotResult = await client.query("select * from lots where id = $1 and user_id = $2 limit 1", [lotId, userId]);
    const lot = lotResult.rows[0] && lotFromRow(lotResult.rows[0]);
    if (!lot) throw notFound("Lote nao encontrado.");

    const itemResult = await client.query(
      `select
         ri.*,
         p.codigo_ml as product_codigo_ml,
         p.sku as product_sku,
         p.descricao as product_descricao
       from rz_items ri
       join products p on p.id = ri.product_id
       where ri.id = $1
         and ri.lot_id = $2
         and ri.codigo_rz = $3
       limit 1
       for update of ri`,
      [itemId, lot.id, codigoRz]
    );
    const item = itemResult.rows[0];
    if (!item) throw notFound("Item nao encontrado nesta RZ.");

    await client.query("delete from rz_items where lot_id = $1 and codigo_rz = $2 and product_id = $3", [lot.id, codigoRz, item.product_id]);
    const remaining = await client.query("select 1 from rz_items where product_id = $1 limit 1", [item.product_id]);
    if (!remaining.rows.length) await client.query("delete from products where id = $1 and lot_id = $2", [item.product_id, lot.id]);
    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), lot.id, codigoRz, item.product_codigo_ml || "", "item_excluido", null, new Date().toISOString()]
    );
    result = {
      item: {
        ...rzItemFromRow(item),
        product: {
          codigoMl: item.product_codigo_ml || "",
          sku: item.product_sku || "",
          descricao: item.product_descricao || ""
        }
      }
    };
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getUserLotDetail(userId, lotId) };
}

async function deleteLotProductRegistrationPg({ userId, lotId, productId }) {
  const client = await getPgPool().connect();
  let result = {};
  try {
    await client.query("begin");
    const productResult = await client.query(
      `select p.*
       from products p
       join lots l on l.id = p.lot_id
       where p.id = $1
         and p.lot_id = $2
         and l.user_id = $3
       limit 1
       for update of p`,
      [productId, lotId, userId]
    );
    const productRow = productResult.rows[0];
    if (!productRow) throw notFound("Produto nao encontrado neste lote.");

    const itemResult = await client.query("select * from rz_items where lot_id = $1 and product_id = $2", [lotId, productId]);
    await client.query("delete from products where id = $1 and lot_id = $2", [productId, lotId]);
    await client.query(
      `insert into scans (id, lot_id, codigo_rz, codigo_ml, status, history, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), lotId, itemResult.rows[0]?.codigo_rz || "", productRow.codigo_ml || "", "produto_excluido", null, new Date().toISOString()]
    );
    result = {
      product: productFromRow(productRow),
      deletedItems: itemResult.rows.map(rzItemFromRow)
    };
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  return { ...result, lot: await getUserLotDetail(userId, lotId) };
}

async function findPgProductHistory(client, userId, currentLotId, codigoMl, limit) {
  const result = await client.query(
    `
      select
        p.*,
        l.id as lot__id,
        l.user_id as lot__user_id,
        l.nome_arquivo as lot__nome_arquivo,
        l.percentual_arremate as lot__percentual_arremate,
        l.custo_medio_unitario as lot__custo_medio_unitario,
        l.tipo_custo as lot__tipo_custo,
        l.percentual_custo as lot__percentual_custo,
        l.fornecedor as lot__fornecedor,
        l.prefixo_sku as lot__prefixo_sku,
        l.proximo_sequencial_sku as lot__proximo_sequencial_sku,
        l.created_at as lot__created_at,
        cp.codigo_ml as catalog__codigo_ml,
        cp.descricao as catalog__descricao,
        cp.valor_unit as catalog__valor_unit,
        cp.preco_custo as catalog__preco_custo,
        cp.categoria as catalog__categoria,
        cp.subcategoria as catalog__subcategoria,
        cp.ncm as catalog__ncm,
        cp.ean as catalog__ean,
        cp.data_validade as catalog__data_validade,
        cp.link as catalog__link,
        cp.foto as catalog__foto
      from products p
      join lots l on l.id = p.lot_id
      left join catalog_products cp on upper(trim(cp.codigo_ml)) = upper(trim(p.codigo_ml))
      where l.id <> $1
        and l.user_id = $4
        and upper(trim(p.codigo_ml)) = upper(trim($2))
        and cp.id is not null
      order by p.created_at desc
      limit $3
    `,
    [currentLotId, codigoMl, limit, userId]
  );

  return result.rows.map((row) => {
    const product = productFromRow(row);
    return {
      ...product,
      codigoMl: row.catalog__codigo_ml,
      descricao: row.catalog__descricao,
      valorUnit: num(row.catalog__valor_unit),
      precoCusto: num(row.catalog__preco_custo),
      categoria: row.catalog__categoria || "",
      subcategoria: row.catalog__subcategoria || "",
      ncm: row.catalog__ncm || "",
      ean: row.catalog__ean || "",
      dataValidade: row.catalog__data_validade || "",
      link: row.catalog__link || "",
      foto: row.catalog__foto || "",
      lot: lotFromPrefixedRow(row, "lot__")
    };
  });
}

async function findPgTransferProduct(client, userId, code) {
  const result = await client.query(
    `
      select
        p.*,
        l.id as lot__id,
        l.nome_arquivo as lot__nome_arquivo
      from products p
      join lots l on l.id = p.lot_id
      where l.user_id = $1
        and (
          upper(trim(p.codigo_ml)) = upper(trim($2))
          or upper(trim(p.sku)) = upper(trim($2))
          or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2))
          or upper(trim(p.ean)) = upper(trim($2))
        )
      order by p.created_at desc
      limit 1
    `,
    [userId, code]
  );
  if (!result.rows.length) return null;
  const product = productFromRow(result.rows[0]);
  return {
    ...product,
    sourceLotId: product.lotId,
    sourceLotName: result.rows[0].lot__nome_arquivo || ""
  };
}

async function findPgLaudoTransferProduct(client, userId, code) {
  const triageCode = extractTriageCode(code);
  if (!triageCode) return null;
  const result = await client.query("select * from triage_items where user_id = $1 and upper(code) = $2 order by created_at desc limit 1", [userId, triageCode]);
  const laudo = result.rows[0] ? triageItemFromRow(result.rows[0]) : null;
  const productCode = laudoProductCode(laudo, triageCode);
  return productFromLaudo(laudo, productCode, await findPgTransferProduct(client, userId, productCode));
}

async function findPgAuctionGroupingTriageProduct(client, userId, code, transferLotId) {
  const candidates = triageCodeCandidates(code);
  if (!candidates.length) return null;
  const result = await client.query(
    "select * from triage_items where user_id = $1 and upper(code) = any($2::text[]) order by created_at desc limit 1",
    [userId, candidates]
  );
  if (!result.rows.length) return null;
  const item = triageItemFromRow(result.rows[0]);
  if (item.status !== "diagnosticado") throw new Error("Item de triagem ainda nao possui laudo salvo.");
  await client.query("select id from triage_items where id = $1 for update", [item.id]);
  const existing = await client.query(
    `select tl.id
     from transfer_items ti
     join transfer_lots tl on tl.id = ti.transfer_lot_id
     where ti.triage_item_id = $1
       and ti.transfer_lot_id <> $2
       and tl.grouping_type = 'leilao'
       and tl.status <> 'synced'
     limit 1`,
    [item.id, transferLotId]
  );
  if (existing.rows.length) throw new Error("Esta etiqueta de triagem ja esta em outro agrupamento ativo.");
  const inBag = await client.query(
    `select tl.name
     from transfer_items ti
     join transfer_lots tl on tl.id = ti.transfer_lot_id
     where ti.triage_item_id = $1 and tl.user_id = $2 and coalesce(tl.bag_destination, '') <> '' and tl.status <> 'synced'
     limit 1`,
    [item.id, userId]
  );
  if (inBag.rows.length) throw new Error(`Este laudo ja esta na bag ${inBag.rows[0].name}.`);
  return transferProductFromTriageItem(item);
}

async function findPgPreviousProductHistory(client, userId, currentLotId, codigoMl, limit) {
  const result = await client.query(
    `
      select
        p.*,
        l.id as lot__id,
        l.user_id as lot__user_id,
        l.nome_arquivo as lot__nome_arquivo,
        l.percentual_arremate as lot__percentual_arremate,
        l.custo_medio_unitario as lot__custo_medio_unitario,
        l.tipo_custo as lot__tipo_custo,
        l.percentual_custo as lot__percentual_custo,
        l.fornecedor as lot__fornecedor,
        l.prefixo_sku as lot__prefixo_sku,
        l.proximo_sequencial_sku as lot__proximo_sequencial_sku,
        l.created_at as lot__created_at
      from products p
      join lots l on l.id = p.lot_id
      where l.id <> $1
        and l.user_id = $4
        and upper(trim(p.codigo_ml)) = upper(trim($2))
      order by p.created_at desc
      limit $3
    `,
    [currentLotId, codigoMl, limit, userId]
  );

  return result.rows.map((row) => ({
    ...productFromRow(row),
    lot: lotFromPrefixedRow(row, "lot__")
  }));
}

function findCatalogProduct(db, codigoMl) {
  const normalized = String(codigoMl || "").trim().toUpperCase();
  return (db.catalogProducts || []).find((product) => String(product.codigoMl || "").trim().toUpperCase() === normalized) || null;
}

function findExternalExcessHistory(db, userId, currentLotId, codigoMl, limit = 5) {
  const approvedHistory = findApprovedProductHistory(db, userId, currentLotId, codigoMl);
  const previousHistory = approvedHistory.length ? [] : findProductHistory(db, userId, currentLotId, codigoMl);
  const catalogProduct = approvedHistory.length || previousHistory.length ? null : findCatalogProduct(db, codigoMl);
  return [...approvedHistory, ...previousHistory, ...(catalogProduct ? [catalogProduct] : [])].slice(0, limit);
}

async function findPgCatalogProduct(client, codigoMl) {
  const result = await client.query("select * from catalog_products where upper(trim(codigo_ml)) = upper(trim($1)) limit 1", [codigoMl]);
  return result.rows[0] ? catalogProductFromRow(result.rows[0]) : null;
}

async function findPgExternalExcessHistory(client, userId, currentLotId, codigoMl, limit = 5) {
  const approvedHistory = await findPgProductHistory(client, userId, currentLotId, codigoMl, limit);
  if (approvedHistory.length) return approvedHistory;

  const previousHistory = await findPgPreviousProductHistory(client, userId, currentLotId, codigoMl, limit);
  if (previousHistory.length) return previousHistory;

  const catalogProduct = await findPgCatalogProduct(client, codigoMl);
  return catalogProduct ? [catalogProduct] : [];
}

async function suggestCatalogUpdatePg({ userId, createdByUserId = userId, operatorUserId = null, lotId, productId, payload }) {
  const client = await getPgPool().connect();
  try {
    const productResult = await client.query(
      `
        select p.*, l.id as lot_id, l.user_id
        from products p
        join lots l on l.id = p.lot_id
        where p.id = $1 and l.id = $2 and l.user_id = $3
        limit 1
      `,
      [productId, lotId, userId]
    );
    const row = productResult.rows[0];
    if (!row) throw notFound("Produto nao encontrado.");
    const product = productFromRow(row);
    const lot = { id: lotId };
    const normalized = normalizeManualProduct({ ...product, ...payload }, product.codigoMl);
    await mergePendingCatalogRequestPg(client, buildCatalogRequest({ userId, createdByUserId, operatorUserId, lot, product, type: "update", payload: normalized }));
    return { ok: true };
  } finally {
    client.release();
  }
}

async function reviewCatalogRequestPg(requestId, action, options = {}) {
  const client = await getPgPool().connect();
  try {
    await client.query("begin");
    const result = await client.query("select * from catalog_requests where id = $1 limit 1 for update", [requestId]);
    const request = result.rows[0] && catalogRequestFromRow(result.rows[0]);
    if (!request) throw notFound("Sugestao nao encontrada.");
    if (request.status !== "pending") throw new Error("Esta sugestao ja foi analisada.");
    if (!isStandardMlCode(request.codigoMl)) throw new Error("Codigo ML fora do padrao aceito para sugestoes.");

    if (action === "approve") {
      const selected = selectCatalogApprovalPayload(request, options.selectedCheckId);
      await client.query(
        `
          insert into catalog_products (id, codigo_ml, descricao, valor_unit, preco_custo, categoria, subcategoria, ncm, ean, data_validade, link, foto, altura_caixa, largura_caixa, comprimento_caixa, peso_caixa, localizacao_estoque, created_at, updated_at)
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, now(), now())
          on conflict (codigo_ml) do update set
            descricao = excluded.descricao,
            valor_unit = excluded.valor_unit,
            preco_custo = excluded.preco_custo,
            categoria = excluded.categoria,
            subcategoria = excluded.subcategoria,
            ncm = excluded.ncm,
            ean = excluded.ean,
            data_validade = excluded.data_validade,
            link = excluded.link,
            foto = excluded.foto,
            altura_caixa = excluded.altura_caixa,
            largura_caixa = excluded.largura_caixa,
            comprimento_caixa = excluded.comprimento_caixa,
            peso_caixa = excluded.peso_caixa,
            localizacao_estoque = excluded.localizacao_estoque,
            updated_at = now()
        `,
        [randomUUID(), selected.codigoMl, selected.descricao, selected.valorUnit, selected.precoCusto || 0, selected.categoria || "", selected.subcategoria || "", selected.ncm || "", selected.ean || "", selected.dataValidade || "", selected.link || "", selected.foto || "", selected.alturaCaixa || null, selected.larguraCaixa || null, selected.comprimentoCaixa || null, selected.pesoCaixa || null, selected.localizacaoEstoque || ""]
      );
      await client.query("delete from catalog_requests where id = $1", [requestId]);
    } else if (action === "reject") {
      await insertCatalogRejectedRequestRows(client, [buildRejectedCatalogRequest(request, new Date().toISOString())]);
      await client.query("delete from catalog_requests where id = $1", [requestId]);
    } else {
      throw new Error("Acao invalida.");
    }

    await client.query("commit");
    return { ok: true };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

function buildExternalExcessRecords(lot, history, codigoRz, codigoMl, options = {}) {
  const valorUnit = roundMoney(history.valorUnit);
  const sku = options.sku || formatSku(lot.prefixoSku, lot.proximoSequencialSku);
  const product = {
    id: randomUUID(),
    lotId: lot.id,
    createdByUserId: options.createdByUserId || null,
    operatorUserId: options.operatorUserId || null,
    codigoMl,
    sku,
    descricao: history.descricao,
    valorUnit,
    precoCusto: roundMoney(history.precoCusto || valorUnit * (lot.percentualArremate / 100)),
    qtdTotal: 1,
    categoria: history.categoria || "",
    subcategoria: history.subcategoria || "",
    ncm: history.ncm || "",
    ean: history.ean || "",
    dataValidade: history.dataValidade || "",
    link: history.link || "",
    foto: history.foto || "",
    alturaCaixa: history.alturaCaixa || "",
    larguraCaixa: history.larguraCaixa || "",
    comprimentoCaixa: history.comprimentoCaixa || "",
    pesoCaixa: history.pesoCaixa || "",
    localizacaoEstoque: history.localizacaoEstoque || "",
    origem: options.origem || "excedente_externo",
    createdAt: new Date().toISOString()
  };
  const item = {
    id: randomUUID(),
    lotId: lot.id,
    productId: product.id,
    codigoRz,
    enderecoWms: "",
    qtdEsperada: 0,
    qtdConferida: 1,
    condicaoGrade: "",
    valorTotal: valorUnit,
    tipoItem: "excedente_externo",
    createdAt: new Date().toISOString()
  };
  return { product, item };
}

function buildDiverseLotRecords(lot, history, codigoMl, codigoRz, options = {}) {
  const valorUnit = decimalMoney(options.valorUnitOverride === undefined || options.valorUnitOverride === "" ? history.valorUnit : options.valorUnitOverride);
  const quantidade = normalizeExpectedQuantity(options.quantidade);
  const product = {
    id: randomUUID(),
    lotId: lot.id,
    createdByUserId: options.createdByUserId || null,
    operatorUserId: options.operatorUserId || null,
    codigoMl,
    sku: options.sku || formatSku(lot.prefixoSku, lot.proximoSequencialSku),
    descricao: history.descricao,
    valorUnit,
    precoCusto: noSheetProductCost(lot, history, valorUnit),
    qtdTotal: quantidade,
    categoria: history.categoria || "",
    subcategoria: history.subcategoria || "",
    ncm: history.ncm || "",
    ean: history.ean || "",
    dataValidade: history.dataValidade || "",
    link: history.link || "",
    foto: history.foto || "",
    alturaCaixa: history.alturaCaixa || "",
    larguraCaixa: history.larguraCaixa || "",
    comprimentoCaixa: history.comprimentoCaixa || "",
    pesoCaixa: history.pesoCaixa || "",
    localizacaoEstoque: history.localizacaoEstoque || "",
    origem: options.origem || "lote_sem_planilha",
    createdAt: new Date().toISOString()
  };
  const item = buildDiverseRzItem(lot, product, codigoRz, { quantidade, qtdConferida: options.qtdConferida });
  return { product, item };
}

function noSheetProductCost(lot, history, valorUnit) {
  if (lot?.tipoCusto === "variable") {
    return roundMoney(Number(valorUnit || 0) * (Number(lot.percentualCusto || 0) / 100));
  }
  return roundMoney(Number(lot?.custoMedioUnitario || history?.precoCusto || 0));
}

function buildDiverseRzItem(lot, product, codigoRz, options = {}) {
  const quantidade = normalizeExpectedQuantity(options.quantidade);
  const qtdConferida = Math.min(quantidade, Math.max(0, requiredInt(options.qtdConferida ?? 0)));
  return {
    id: randomUUID(),
    lotId: lot.id,
    productId: product.id,
    codigoRz,
    enderecoWms: "",
    qtdEsperada: quantidade,
    qtdConferida,
    condicaoGrade: "",
    valorTotal: roundMoney(Number(product.valorUnit || 0) * quantidade),
    tipoItem: "lote_sem_planilha",
    createdAt: new Date().toISOString()
  };
}

// Peca de lote com planilha bipada num pallet: a unidade sai da RZ da planilha e vai para o pallet,
// em vez de virar uma unidade nova no lote. So pega unidade ainda nao conferida, entao a peca
// continua com uma unica entrada no Bling. Sem unidade pendente, segue como unidade nova.
function pendingSheetUnitValue(valorTotal, qtdEsperada) {
  const expected = Number(qtdEsperada || 0);
  return expected > 0 ? roundMoney(Number(valorTotal || 0) / expected) : 0;
}

function takePendingSheetUnitInDb(db, { lotId, productId, codigoRz }) {
  const item = (db.rzItems || [])
    .filter((candidate) =>
      candidate.lotId === lotId &&
      candidate.productId === productId &&
      candidate.codigoRz !== codigoRz &&
      candidate.tipoItem === "esperado" &&
      Number(candidate.qtdConferida || 0) < Number(candidate.qtdEsperada || 0)
    )
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id)))[0];
  if (!item) return null;
  const unitValue = pendingSheetUnitValue(item.valorTotal, item.qtdEsperada);
  item.qtdEsperada = Number(item.qtdEsperada) - 1;
  item.valorTotal = roundMoney(Math.max(0, Number(item.valorTotal || 0) - unitValue));
  return { codigoRz: item.codigoRz, unitValue };
}

async function takePendingSheetUnitPg(client, { lotId, productId, codigoRz }) {
  const result = await client.query(
    `
      select id, codigo_rz, qtd_esperada, valor_total
      from rz_items
      where lot_id = $1
        and product_id = $2
        and codigo_rz <> $3
        and tipo_item = 'esperado'
        and qtd_conferida < qtd_esperada
      order by created_at asc, id asc
      limit 1
      for update
    `,
    [lotId, productId, codigoRz]
  );
  const row = result.rows[0];
  if (!row) return null;
  const unitValue = pendingSheetUnitValue(row.valor_total, row.qtd_esperada);
  await client.query(
    "update rz_items set qtd_esperada = qtd_esperada - 1, valor_total = greatest(0, valor_total - $2) where id = $1",
    [row.id, unitValue]
  );
  return { codigoRz: row.codigo_rz, unitValue };
}

function isPalletRzItemType(tipoItem) {
  return tipoItem === "lote_sem_planilha";
}

function normalizeExpectedQuantity(value) {
  const quantity = requiredInt(value ?? 1);
  return quantity > 0 ? quantity : 1;
}

function prepareImportedRzsForLot({ lot, existingProducts, existingItems, imported }) {
  const productByCode = new Map(existingProducts.map((product) => [normalizeCode(product.codigoMl), product]));
  const productById = new Map(existingProducts.map((product) => [product.id, product]));
  const importedByTempId = new Map((imported.products || []).map((product) => [product.id, product]));
  const existingPairs = new Set();
  for (const item of existingItems || []) {
    const product = productById.get(item.productId);
    if (product) existingPairs.add(importedRzPairKey(product.codigoMl, item.codigoRz));
  }

  const duplicatePairs = [];
  for (const item of imported.items || []) {
    const product = importedByTempId.get(item.productTempId);
    if (product && existingPairs.has(importedRzPairKey(product.codigoMl, item.codigoRz))) {
      duplicatePairs.push(`${normalizeCode(product.codigoMl)} em ${normalizeCode(item.codigoRz)}`);
    }
  }
  if (duplicatePairs.length) {
    const uniquePairs = [...new Set(duplicatePairs)];
    const sample = uniquePairs.slice(0, 5).join(", ");
    const suffix = uniquePairs.length > 5 ? ` e mais ${uniquePairs.length - 5}` : "";
    throw new Error(`A planilha tem itens que ja existem neste lote/Pallet: ${sample}${suffix}. Remova os duplicados ou use outro Pallet.`);
  }

  const productsToInsert = [];
  const tempProductToProductId = new Map();
  const quantityByExistingProductId = new Map();
  let nextSequence = normalizeStartSequence(lot.proximoSequencialSku || 1);

  for (const product of imported.products || []) {
    const code = normalizeCode(product.codigoMl);
    const existing = productByCode.get(code);
    if (existing) {
      tempProductToProductId.set(product.id, existing.id);
      quantityByExistingProductId.set(existing.id, (quantityByExistingProductId.get(existing.id) || 0) + requiredInt(product.qtdTotal));
      continue;
    }

    const newProduct = {
      ...product,
      codigoMl: code,
      sku: formatSku(lot.prefixoSku, nextSequence++),
      lotId: lot.id
    };
    if (!Number.isFinite(Number(newProduct.precoCusto)) || Number(newProduct.precoCusto) <= 0) {
      throw new Error("Informe o custo do lote ou preencha Preco de custo nos produtos novos da planilha.");
    }
    productsToInsert.push(newProduct);
    productByCode.set(code, newProduct);
    tempProductToProductId.set(product.id, newProduct.id);
  }

  const rzItemsToInsert = (imported.items || []).map((item) => {
    const { productTempId, ...cleanItem } = item;
    return {
      ...cleanItem,
      codigoRz: normalizeCode(cleanItem.codigoRz),
      lotId: lot.id,
      productId: tempProductToProductId.get(productTempId)
    };
  }).filter((item) => item.productId);

  return {
    nextSequence,
    productsToInsert,
    rzItemsToInsert,
    productQuantityUpdates: [...quantityByExistingProductId.entries()].map(([productId, quantity]) => ({ productId, quantity }))
  };
}

function importedRzPairKey(codigoMl, codigoRz) {
  return `${normalizeCode(codigoMl)}\u0000${normalizeCode(codigoRz)}`;
}

function normalizeStartSequence(value) {
  const sequence = requiredInt(value ?? 1);
  if (sequence < 1) throw new Error("Informe o sequencial inicial do SKU sem casas decimais.");
  return sequence;
}

function normalizeNoSheetSuggestions(input) {
  const parsed = typeof input === "string" ? safeParseJsonArray(input) : input;
  const seen = new Set();
  const suggestions = [];
  for (const item of parsed || []) {
    const descricao = String(item?.descricao ?? item?.nome ?? item ?? "").trim();
    if (!descricao) continue;
    const key = normalizeSearchText(descricao);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const suggestion = {
      id: String(item?.id || key).slice(0, 120),
      descricao
    };
    const valorUnit = decimalMoney(item?.valorUnit ?? item?.valor_unit ?? item?.preco ?? item?.precoSugerido ?? item?.preco_sugerido ?? item?.maiorPreco ?? item?.maior_preco ?? item?.valorSugerido ?? item?.valor_sugerido ?? item?.price ?? item?.valor);
    if (Number.isFinite(valorUnit) && valorUnit > 0) suggestion.valorUnit = valorUnit;
    const quantidade = optionalInt(item?.quantidade ?? item?.qtd ?? item?.qty ?? item?.quantity ?? item?.qtdEsperada ?? item?.qtd_esperada ?? item?.qtdTotal ?? item?.qtd_total);
    if (Number.isInteger(quantidade) && quantidade > 0) suggestion.quantidade = quantidade;
    suggestions.push(suggestion);
  }
  return suggestions.slice(0, 1000);
}

function safeParseJsonArray(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function productSuggestionFromProduct(product) {
  return {
    id: product.id,
    source: "historico",
    codigoMl: product.codigoMl || "",
    descricao: product.descricao || "",
    valorUnit: product.valorUnit || 0,
    precoCusto: product.precoCusto || 0,
    categoria: product.categoria || "",
    subcategoria: product.subcategoria || "",
    ean: product.ean || "",
    dataValidade: product.dataValidade || "",
    link: product.link || "",
    foto: product.foto || "",
    alturaCaixa: product.alturaCaixa || "",
    larguraCaixa: product.larguraCaixa || "",
    comprimentoCaixa: product.comprimentoCaixa || "",
    pesoCaixa: product.pesoCaixa || "",
    localizacaoEstoque: product.localizacaoEstoque || ""
  };
}

function normalizeManualProduct(input = {}, codigoMl) {
  const descricao = String(input.descricao || input.nome || "").trim();
  const valorUnit = decimalMoney(input.valorUnit ?? input.preco);
  const foto = input.foto ?? input.photo ?? input.image ?? input.imagem ?? input.urlFoto ?? input.urlImagem ?? input.imageUrl ?? "";
  if (!descricao) throw new Error("Informe o nome/descricao do produto.");
  if (!Number.isFinite(valorUnit) || valorUnit <= 0) throw new Error("Informe o preco de venda do produto.");
  return {
    codigoMl: normalizeCode(codigoMl),
    descricao,
    valorUnit,
    categoria: String(input.categoria || "").trim(),
    subcategoria: String(input.subcategoria || "").trim(),
    ncm: normalizeNcmText(input.ncm),
    ean: String(input.ean || "").trim(),
    dataValidade: normalizeDateText(input.dataValidade ?? input.data_validade ?? input.validade),
    link: String(input.link || "").trim(),
    foto: String(foto || "").trim(),
    alturaCaixa: optionalNum(input.alturaCaixa ?? input.altura_caixa ?? input.altura),
    larguraCaixa: optionalNum(input.larguraCaixa ?? input.largura_caixa ?? input.largura),
    comprimentoCaixa: optionalNum(input.comprimentoCaixa ?? input.comprimento_caixa ?? input.comprimento ?? input.profundidade),
    pesoCaixa: optionalNum(input.pesoCaixa ?? input.peso_caixa ?? input.peso),
    localizacaoEstoque: String(input.localizacaoEstoque ?? input.localizacao_estoque ?? input.localizacao ?? "").trim()
  };
}

function normalizeEditableProduct(input = {}) {
  const codigoMl = normalizeCode(input.codigoMl);
  const descricao = String(input.descricao || input.nome || "").trim();
  const valorUnit = decimalMoney(input.valorUnit ?? input.preco);
  const precoCusto = decimalMoney(input.precoCusto ?? input.custo);
  const foto = input.foto ?? input.photo ?? input.image ?? input.imagem ?? input.urlFoto ?? input.urlImagem ?? input.imageUrl ?? "";
  if (!codigoMl) throw new Error("Informe o Codigo ML do produto.");
  if (!descricao) throw new Error("Informe o nome/descricao do produto.");
  if (!Number.isFinite(valorUnit) || valorUnit <= 0) throw new Error("Informe o preco de venda do produto.");
  if (!Number.isFinite(precoCusto) || precoCusto < 0) throw new Error("Informe um custo valido.");
  return {
    codigoMl,
    descricao,
    valorUnit,
    precoCusto,
    categoria: String(input.categoria || "").trim(),
    subcategoria: String(input.subcategoria || "").trim(),
    ncm: normalizeNcmText(input.ncm),
    ean: String(input.ean || "").trim(),
    dataValidade: normalizeDateText(input.dataValidade ?? input.data_validade ?? input.validade),
    link: String(input.link || "").trim(),
    foto: String(foto || "").trim(),
    alturaCaixa: optionalNum(input.alturaCaixa ?? input.altura_caixa ?? input.altura),
    larguraCaixa: optionalNum(input.larguraCaixa ?? input.largura_caixa ?? input.largura),
    comprimentoCaixa: optionalNum(input.comprimentoCaixa ?? input.comprimento_caixa ?? input.comprimento ?? input.profundidade),
    pesoCaixa: optionalNum(input.pesoCaixa ?? input.peso_caixa ?? input.peso),
    localizacaoEstoque: String(input.localizacaoEstoque ?? input.localizacao_estoque ?? input.localizacao ?? "").trim()
  };
}

function normalizeBlingSyncJob(input = {}) {
  const now = new Date().toISOString();
  return {
    id: input.id || randomUUID(),
    userId: String(input.userId || "").trim(),
    lotId: String(input.lotId || "").trim(),
    productId: String(input.productId || "").trim(),
    sku: normalizeCode(input.sku),
    type: String(input.type || "product").trim() || "product",
    status: input.status || "pending",
    payload: input.payload && typeof input.payload === "object" ? input.payload : {},
    errorMessage: String(input.errorMessage || "").slice(0, 500),
    attempts: Number(input.attempts || 0),
    nextRunAt: input.nextRunAt || now,
    createdAt: input.createdAt || now,
    updatedAt: input.updatedAt || now
  };
}

function blingQueueAlertMessage(job = {}) {
  const base =
    job.type === "stock_entry"
      ? "Entrada de estoque pendente no Bling"
      : job.type === "stock_exit"
        ? "Saida de estoque pendente no Bling"
        : job.type === "stock_balance"
          ? "Correcao de saldo pendente no Bling"
          : job.type === "stock_transfer"
            ? "Transferencia de estoque pendente no Bling"
            : job.type === "product_delete"
              ? "Exclusao de produto pendente no Bling"
              : "Produto pendente de envio ao Bling";
  const message = [base, job.errorMessage].filter(Boolean).join(": ");
  return job.status === "stopped"
    ? `${message.replace(/\.$/, "")}. Envio parado apos ${job.attempts} tentativas. Corrija o motivo e autorize o Bling de novo em Perfil para reenviar.`
    : message;
}

function isBlingQueueAlert(message = "") {
  return /pendente no Bling|pendente de envio ao Bling/i.test(String(message || ""));
}

function isStockMovementJob(type) {
  return type === "stock_entry" || type === "stock_exit";
}

function mergeStockMovementPayload(current = {}, incoming = {}) {
  const currentItem = current.item || {};
  const incomingItem = incoming.item || {};
  const quantidade = Number(currentItem.quantidade || 0) + Number(incomingItem.quantidade || 0);
  const qtdConferida = Number(currentItem.qtdConferida || 0) + Number(incomingItem.qtdConferida || 0);
  return {
    ...incoming,
    item: {
      ...incomingItem,
      quantidade,
      qtdConferida
    }
  };
}

function blingSyncJobQueuePriority(job = {}) {
  const statusPriority = ["pending", "wms_pending"].includes(job.status) ? 0 : 10;
  const typePriority = job.type === WMS_BLING_ENTRY_JOB ? -1 : job.type === "product" ? 0 : job.type === "product_delete" ? 1 : 2;
  return statusPriority + typePriority;
}

// O limite de chamadas do Bling e da conta inteira: o item espera, mas nao gasta tentativa.
function blingJobFailure(previousAttempts, errorMessage, now) {
  const rateLimited = isBlingRateLimitFailure(errorMessage);
  const attempts = Number(previousAttempts || 0) + (rateLimited ? 0 : 1);
  const delay = rateLimited ? Math.max(RATE_LIMIT_RETRY_MS, blingRetryDelayMs(attempts)) : blingRetryDelayMs(attempts);
  return {
    attempts,
    stopped: !rateLimited && attempts >= MAX_BLING_JOB_ATTEMPTS,
    nextRunAt: new Date(now.getTime() + delay).toISOString()
  };
}

function blingRetryDelayMs(attempts) {
  const minutes = Math.min(60, Math.max(1, 2 ** Math.min(Number(attempts || 1) - 1, 5)));
  return minutes * 60 * 1000;
}

async function setProductBlingAlert(userId, lotId, productId, message) {
  await query(
    `
      update products
      set bling_alert_message = $4,
          bling_alert_dismissed = false
      where id = $1
        and lot_id = $2
        and exists (select 1 from lots where id = $2 and user_id = $3)
    `,
    [productId, lotId, userId, message]
  );
}

async function clearProductBlingQueueAlert(userId, lotId, productId) {
  await query(
    `
      update products
      set bling_alert_message = '',
          bling_alert_dismissed = false
      where id = $1
        and lot_id = $2
        and bling_alert_message ilike '%pendente%'
        and exists (select 1 from lots where id = $2 and user_id = $3)
    `,
    [productId, lotId, userId]
  );
}

function collectBlingAlertsBySku(syncResult = {}) {
  const alertsBySku = new Map();
  for (const item of syncResult.results || []) {
    const sku = normalizeCode(item.sku);
    const alerts = Array.isArray(item.alerts) ? item.alerts : [];
    const messages = alerts.map((alert) => alert.message || "").filter(Boolean);
    if (item.status === "error" && item.error) messages.push(`Produto pendente de envio ao Bling: ${item.error}`);
    if (!sku || !messages.length) continue;
    alertsBySku.set(sku, messages.join(" "));
  }
  return alertsBySku;
}

function buildCatalogRequest({ userId, createdByUserId = userId, operatorUserId = null, lot, product, type, payload }) {
  const codigoMl = normalizeCode(payload.codigoMl || product.codigoMl);
  return {
    id: randomUUID(),
    userId,
    createdByUserId: createdByUserId || userId,
    operatorUserId: operatorUserId || null,
    lotId: lot.id,
    productId: product.id,
    type,
    status: "pending",
    codigoMl,
    descricao: payload.descricao || product.descricao,
    valorUnit: roundMoney(payload.valorUnit ?? product.valorUnit),
    precoCusto: roundMoney(payload.precoCusto ?? product.precoCusto),
    categoria: payload.categoria || product.categoria || "",
    subcategoria: payload.subcategoria || product.subcategoria || "",
    ncm: normalizeNcmText(payload.ncm ?? product.ncm),
    ean: payload.ean || product.ean || "",
    dataValidade: normalizeDateText(payload.dataValidade ?? product.dataValidade),
    link: payload.link || product.link || "",
    foto: payload.foto || product.foto || "",
    alturaCaixa: optionalNum(payload.alturaCaixa ?? product.alturaCaixa),
    larguraCaixa: optionalNum(payload.larguraCaixa ?? product.larguraCaixa),
    comprimentoCaixa: optionalNum(payload.comprimentoCaixa ?? product.comprimentoCaixa),
    pesoCaixa: optionalNum(payload.pesoCaixa ?? product.pesoCaixa),
    localizacaoEstoque: String(payload.localizacaoEstoque ?? product.localizacaoEstoque ?? "").trim(),
    scope: payload.scope || "individual",
    alertMessage: payload.alertMessage || "",
    createdAt: new Date().toISOString(),
    reviewedAt: null
  };
}

function buildLotCatalogRequest(db, { userId, lot, product }) {
  const existing = findCatalogProduct(db, product.codigoMl);
  return buildCatalogRequest({
    userId,
    lot,
    product,
    type: "create",
    payload: {
      ...product,
      scope: "lot",
      alertMessage: existing ? `Codigo ML ja cadastrado previamente no banco historico: ${existing.descricao || existing.codigoMl}.` : ""
    }
  });
}

async function buildLotCatalogRequestPg(client, { userId, lot, product }) {
  const existing = await findPgCatalogProduct(client, product.codigoMl);
  return buildCatalogRequest({
    userId,
    lot,
    product,
    type: "create",
    payload: {
      ...product,
      scope: "lot",
      alertMessage: existing ? `Codigo ML ja cadastrado previamente no banco historico: ${existing.descricao || existing.codigoMl}.` : ""
    }
  });
}

export function mergePendingCatalogRequest(requests, request) {
  if (!isStandardMlCode(request.codigoMl)) return null;

  const target = findMergeableCatalogRequest(requests, request);
  if (!target) {
    request.doubleChecks = normalizeDoubleChecks(request.doubleChecks);
    requests.push(request);
    return request;
  }

  const promoteToLot = (request.scope || "individual") === "lot";
  const shouldForceLotDoubleCheck = promoteToLot && (target.scope || "individual") !== "lot";
  if ((request.scope || "individual") === "lot") {
    target.scope = "lot";
    if (request.alertMessage) target.alertMessage = request.alertMessage;
  }

  if (catalogRequestHasUserCheck(target, catalogRequestActorId(request)) && !shouldForceLotDoubleCheck) return target;

  target.doubleChecks = [...normalizeDoubleChecks(target.doubleChecks), buildCatalogDoubleCheck(request)];
  return target;
}

async function mergePendingCatalogRequestPg(client, request) {
  if (!isStandardMlCode(request.codigoMl)) return null;

  const mergeable = request.type === "create"
    ? await client.query(
        `
          select id, user_id, created_by_user_id, operator_user_id, scope, double_checks
          from catalog_requests
          where status = 'pending'
            and type = 'create'
            and upper(trim(codigo_ml)) = upper(trim($1))
          order by created_at asc
          limit 1
          for update
        `,
        [request.codigoMl]
      )
    : { rows: [] };

  if (!mergeable.rows.length) {
    request.doubleChecks = normalizeDoubleChecks(request.doubleChecks);
    await insertCatalogRequestRows(client, [request]);
    return request;
  }

  const mergeableRequest = catalogRequestFromRow(mergeable.rows[0]);
  const shouldForceLotDoubleCheck = (request.scope || "individual") === "lot" && mergeableRequest.scope !== "lot";
  if (catalogRequestHasUserCheck(mergeableRequest, catalogRequestActorId(request)) && !shouldForceLotDoubleCheck) {
    if ((request.scope || "individual") === "lot") {
      await promoteCatalogRequestToLotScopePg(client, mergeable.rows[0].id, request.alertMessage || "");
    }
    return { ...request, id: mergeable.rows[0].id };
  }

  const check = buildCatalogDoubleCheck(request);
  await client.query(
    `
      update catalog_requests
      set
        double_checks = coalesce(double_checks, '[]'::jsonb) || $2::jsonb,
        scope = case when $3 = 'lot' then 'lot' else scope end,
        alert_message = case when $3 = 'lot' and $4 <> '' then $4 else alert_message end
      where id = $1
    `,
    [mergeable.rows[0].id, JSON.stringify([check]), request.scope || "individual", request.alertMessage || ""]
  );
  return { ...request, id: mergeable.rows[0].id };
}

async function promoteCatalogRequestToLotScopePg(client, requestId, alertMessage = "") {
  await client.query(
    `
      update catalog_requests
      set
        scope = 'lot',
        alert_message = case when $2 <> '' then $2 else alert_message end
      where id = $1
    `,
    [requestId, alertMessage]
  );
}

function findMergeableCatalogRequest(requests, request) {
  if (request.type !== "create") return null;
  const normalizedCode = normalizeCode(request.codigoMl);
  return (requests || []).find((candidate) => {
    return candidate.status === "pending" && candidate.type === "create" && normalizeCode(candidate.codigoMl) === normalizedCode;
  }) || null;
}

function buildCatalogDoubleCheck(request) {
  return {
    id: randomUUID(),
    userId: request.userId,
    createdByUserId: request.createdByUserId || request.userId,
    operatorUserId: request.operatorUserId || null,
    lotId: request.lotId || null,
    productId: request.productId || null,
    type: request.type,
    codigoMl: normalizeCode(request.codigoMl),
    descricao: request.descricao,
    valorUnit: roundMoney(request.valorUnit || 0),
    precoCusto: roundMoney(request.precoCusto || 0),
    categoria: request.categoria || "",
    subcategoria: request.subcategoria || "",
    ncm: request.ncm || "",
    ean: request.ean || "",
    dataValidade: request.dataValidade || "",
    link: request.link || "",
    foto: request.foto || "",
    alturaCaixa: request.alturaCaixa || "",
    larguraCaixa: request.larguraCaixa || "",
    comprimentoCaixa: request.comprimentoCaixa || "",
    pesoCaixa: request.pesoCaixa || "",
    localizacaoEstoque: request.localizacaoEstoque || "",
    scope: request.scope || "individual",
    alertMessage: request.alertMessage || "",
    createdAt: request.createdAt || new Date().toISOString()
  };
}

function catalogRequestHasUserCheck(request, userId) {
  if (!userId) return false;
  return catalogRequestActorId(request) === userId || normalizeDoubleChecks(request.doubleChecks).some((check) => catalogRequestActorId(check) === userId);
}

function catalogRequestActorId(request) {
  return request?.createdByUserId || request?.userId || null;
}

export function buildRejectedCatalogRequest(request, rejectedAt) {
  return {
    id: randomUUID(),
    originalRequestId: request.originalRequestId || request.id,
    userId: request.userId,
    createdByUserId: request.createdByUserId || request.userId,
    operatorUserId: request.operatorUserId || null,
    lotId: request.lotId || null,
    productId: request.productId || null,
    type: request.type,
    status: "rejected",
    codigoMl: normalizeCode(request.codigoMl),
    descricao: request.descricao,
    valorUnit: roundMoney(request.valorUnit || 0),
    precoCusto: roundMoney(request.precoCusto || 0),
    categoria: request.categoria || "",
    subcategoria: request.subcategoria || "",
    ncm: request.ncm || "",
    ean: request.ean || "",
    dataValidade: request.dataValidade || "",
    link: request.link || "",
    foto: request.foto || "",
    alturaCaixa: request.alturaCaixa || "",
    larguraCaixa: request.larguraCaixa || "",
    comprimentoCaixa: request.comprimentoCaixa || "",
    pesoCaixa: request.pesoCaixa || "",
    localizacaoEstoque: request.localizacaoEstoque || "",
    scope: request.scope || "individual",
    alertMessage: request.alertMessage || "",
    doubleChecks: normalizeDoubleChecks(request.doubleChecks),
    createdAt: request.createdAt || rejectedAt,
    rejectedAt
  };
}

function normalizeDoubleChecks(checks) {
  return Array.isArray(checks) ? checks : [];
}

function enrichCatalogRequestDoubleChecks(request, usersById) {
  return {
    ...request,
    user: request.user || usersById.get(request.userId) || null,
    createdByUser: usersById.get(request.createdByUserId || request.userId) || null,
    operatorUser: request.operatorUserId ? usersById.get(request.operatorUserId) || null : null,
    doubleChecks: normalizeDoubleChecks(request.doubleChecks).map((check) => ({
      ...check,
      user: usersById.get(check.userId) || null,
      createdByUser: usersById.get(check.createdByUserId || check.userId) || null,
      operatorUser: check.operatorUserId ? usersById.get(check.operatorUserId) || null : null
    }))
  };
}

export function selectCatalogApprovalPayload(request, selectedCheckId) {
  if (!selectedCheckId || selectedCheckId === "base") return request;
  const selected = normalizeDoubleChecks(request.doubleChecks).find((check) => check.id === selectedCheckId);
  if (!selected) throw new Error("Cadastro selecionado para aprovacao nao encontrado.");
  return {
    ...request,
    ...selected,
    id: request.id,
    userId: request.userId,
    lotId: request.lotId,
    productId: request.productId,
    status: request.status,
    createdAt: request.createdAt,
    reviewedAt: request.reviewedAt,
    doubleChecks: request.doubleChecks
  };
}

function splitProductDescription(description, kitQuantity, sellableQuantity) {
  const base = String(description || "").trim();
  const suffix = `unitario do kit ${kitQuantity} pecas (${sellableQuantity} vendaveis)`;
  if (!base) return suffix;
  if (base.toLowerCase().includes("unitario do kit")) return base;
  return `${base} - ${suffix}`;
}

function generateSplitCodigoMl(lot = {}, usedCodes = new Set()) {
  const prefixLetters = normalizeCode(lot.prefixoSku || "").replace(/[^A-Z]/g, "");
  const fallbackLetters = normalizeCode(`${lot.nomeArquivo || ""}${lot.fornecedor || ""}`).replace(/[^A-Z]/g, "");
  const source = prefixLetters || fallbackLetters;
  const letters = `${source}XXXX`.slice(0, 4);
  const seed = Math.max(1, Math.round(Number(lot.proximoSequencialSku || 1)));
  for (let attempt = 0; attempt < 99999; attempt += 1) {
    const sequence = ((seed + attempt - 1) % 99999) + 1;
    const candidate = `${letters}${String(sequence).padStart(5, "0")}`;
    if (!usedCodes.has(candidate)) return candidate;
  }
  throw new Error("Nao foi possivel gerar um Codigo ML disponivel para o desmembramento.");
}

function findSplitProductForOriginal(products = [], lotId, originalProductId) {
  return [...products]
    .filter((product) => product.lotId === lotId && product.splitSourceProductId === originalProductId)
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))[0] || null;
}

// A unidade desmembrada sai primeiro do excedente (bipado acima do esperado),
// para nao consumir a quantidade esperada da planilha.
export function isSplitSourceUnitExcess(item) {
  return Number(item?.qtdConferida || 0) > Number(item?.qtdEsperada || 0);
}

export function splitItemType(type, qtdConferida, qtdEsperada) {
  if (type && type !== "esperado" && type !== "excedente_outro_rz") return type;
  return Number(qtdConferida || 0) > Number(qtdEsperada || 0) ? "excedente_outro_rz" : "esperado";
}

export function buildSplitRzItem(lot, product, codigoRz, quantity, { fromExcess = false, sourceType = "esperado" } = {}) {
  const qtdConferida = Number(quantity || 0);
  const qtdEsperada = fromExcess ? 0 : qtdConferida;
  return {
    id: randomUUID(),
    lotId: lot.id,
    productId: product.id,
    codigoRz,
    enderecoWms: "",
    qtdEsperada,
    qtdConferida,
    condicaoGrade: "",
    valorTotal: roundMoney(Number(product.valorUnit || 0) * qtdEsperada),
    tipoItem: fromExcess ? splitItemType(sourceType, qtdConferida, qtdEsperada) : "esperado",
    createdAt: new Date().toISOString()
  };
}

function upsertCatalogProduct(db, request) {
  const now = new Date().toISOString();
  const codigoMl = normalizeCode(request.codigoMl);
  if (!isStandardMlCode(codigoMl)) throw new Error("Codigo ML fora do padrao aceito para sugestoes.");
  const existing = (db.catalogProducts || []).find((product) => normalizeCode(product.codigoMl) === codigoMl);
  const record = {
    id: existing?.id || randomUUID(),
    codigoMl,
    descricao: request.descricao,
    valorUnit: Number(request.valorUnit || 0),
    precoCusto: Number(request.precoCusto || 0),
    categoria: request.categoria || "",
    subcategoria: request.subcategoria || "",
    ncm: request.ncm || "",
    ean: request.ean || "",
    dataValidade: request.dataValidade || "",
    link: request.link || "",
    foto: request.foto || "",
    alturaCaixa: request.alturaCaixa || "",
    larguraCaixa: request.larguraCaixa || "",
    comprimentoCaixa: request.comprimentoCaixa || "",
    pesoCaixa: request.pesoCaixa || "",
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
  if (existing) Object.assign(existing, record);
  else db.catalogProducts.push(record);
}

function getUserLotFromDb(db, userId, lotId) {
  return db.lots.find((lot) => lot.id === lotId && lot.userId === userId);
}

function summarizeTransferLots(lots, items, reports = [], bagSettings = null) {
  return lots.map((lot) => summarizeTransferLot(lot, items, reports, bagSettings));
}

// bagSettings (triagem do dono) so e passado por quem monta bags; sem ele bagLabel fica vazio.
function summarizeTransferLot(lot, items, reports = [], bagSettings = null) {
  const bagCode = String(lot.bagDestination || "").trim();
  const bagInfo = bagCode ? (bagSettings?.destinations || []).find((destination) => destination.code === bagCode) : null;
  const lotItems = (items || []).filter((item) => item.transferLotId === lot.id);
  const lotReports = (reports || []).filter((report) => report.transferLotId === lot.id);
  const totalQty = lotItems.reduce((sum, item) => sum + Number(item.quantidade || 0), 0);
  const itemReceived = lotItems.reduce((sum, item) => sum + Number(item.quantidadeConferida || 0), 0);
  const hasManualTotal = lot.receivedTotal !== null && lot.receivedTotal !== undefined;
  const totalReceived = hasManualTotal ? Number(lot.receivedTotal || 0) : itemReceived;
  return {
    ...lot,
    type: normalizeTransferLotType(lot.type || lot.groupingType),
    bagDestination: bagCode,
    baggedIntoTransferLotId: lot.baggedIntoTransferLotId || "",
    dispatchAuction: lot.dispatchAuction || "",
    dispatchCarrier: lot.dispatchCarrier || "",
    dispatchedAt: lot.dispatchedAt || null,
    dispatchedByUserId: lot.dispatchedByUserId || null,
    bagLabel: bagInfo ? (bagInfo.label || bagInfo.code) : "",
    bagExit: Boolean(bagInfo?.exit),
    totalSkus: lotItems.length,
    totalQty,
    totalPlanned: totalQty,
    totalReceived,
    totalDifference: totalReceived - totalQty,
    totalPending: Math.max(0, totalQty - totalReceived),
    totalExcess: Math.max(0, totalReceived - totalQty),
    divergenceCount: lotReports.length,
    divergenceReports: lotReports.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    items: lotItems.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || a.sku.localeCompare(b.sku)).map((item) => ({
      ...item,
      quantidadeConferida: Number(item.quantidadeConferida || 0),
      falta: Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeConferida || 0)),
      statusConferencia: transferItemReceiveStatus(item)
    }))
  };
}

function transferItemReceiveStatus(item) {
  const planned = Number(item.quantidade || 0);
  const received = Number(item.quantidadeConferida || 0);
  if (!received) return "pendente";
  if (received < planned) return "parcial";
  if (received === planned) return "ok";
  return "sobra";
}

// ---- WMS por unidade: estado, gravacao e migracao ----

// Carrega o estado WMS da conta, calcula com funcoes puras e grava as mudancas de uma vez.
// No Postgres roda numa transacao com trava por conta: duas bipagens ao mesmo tempo nao
// reservam nem coletam a mesma unidade.
async function runWmsOperation(userId, compute, { readOnly = false } = {}) {
  await ensureStore();
  if (hasPostgres()) {
    await ensureWmsExpeditionTablesPg();
    if (readOnly) {
      const { result } = await compute(await loadWmsStatePg({ query }, userId));
      return result;
    }
    const client = await getPgPool().connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [`wms:${userId}`]);
      const { changes, result } = await compute(await loadWmsStatePg(client, userId));
      await applyWmsChangesPg(client, changes || {});
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  const runLocal = async () => {
    const db = await readDb();
    const { changes, result } = await compute(loadWmsStateJson(db, userId));
    if (!readOnly && changes) {
      applyWmsChangesJson(db, changes);
      await writeDb(db);
    }
    return result;
  };
  return serializeLocalWmsWrite(runLocal);
}

function serializeLocalWmsWrite(operation) {
  const next = localWmsWrites.then(operation);
  localWmsWrites = next.catch(() => {});
  return next;
}

async function loadWmsStatePg(target, userId) {
  const [orders, items, reservations, picks, units] = await Promise.all([
    target.query("select * from wms_expedition_orders where user_id = $1 order by created_at desc", [userId]),
    target.query(
      `select i.* from wms_expedition_items i
       join wms_expedition_orders o on o.id = i.order_id
       where o.user_id = $1 order by i.created_at asc`,
      [userId]
    ),
    target.query(
      `select r.* from wms_expedition_reservations r
       join wms_expedition_orders o on o.id = r.order_id
       where o.user_id = $1 order by r.created_at asc`,
      [userId]
    ),
    target.query(
      `select p.* from wms_expedition_picks p
       join wms_expedition_orders o on o.id = p.order_id
       where o.user_id = $1 order by p.created_at asc`,
      [userId]
    ),
    target.query("select * from wms_units where user_id = $1 and status <> 'shipped' order by created_at asc", [userId])
  ]);
  return {
    userId,
    orders: orders.rows.map(wmsExpeditionOrderFromRow),
    items: items.rows.map(wmsExpeditionItemFromRow),
    reservations: reservations.rows.map(wmsExpeditionReservationFromRow),
    picks: picks.rows.map(wmsExpeditionPickFromRow),
    units: units.rows.map(wmsUnitFromRow)
  };
}

function loadWmsStateJson(db, userId) {
  const orders = (db.wmsExpeditionOrders || [])
    .filter((order) => order.userId === userId)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const orderIds = new Set(orders.map((order) => order.id));
  const copy = (rows) => rows.map((row) => ({ ...row }));
  return {
    userId,
    orders: copy(orders),
    items: copy((db.wmsExpeditionItems || []).filter((item) => orderIds.has(item.orderId))),
    reservations: copy((db.wmsExpeditionReservations || []).filter((reservation) => orderIds.has(reservation.orderId))),
    picks: copy((db.wmsExpeditionPicks || []).filter((pick) => orderIds.has(pick.orderId))),
    units: copy((db.wmsUnits || []).filter((unit) => unit.userId === userId && unit.status !== WMS_UNIT_STATUS.shipped))
  };
}

function mergeById(rows, updates) {
  const byId = new Map((updates || []).map((row) => [row.id, row]));
  return (rows || []).map((row) => byId.get(row.id) || row);
}

const WMS_JSON_COLLECTIONS = {
  orders: "wmsExpeditionOrders",
  items: "wmsExpeditionItems",
  reservations: "wmsExpeditionReservations",
  picks: "wmsExpeditionPicks",
  units: "wmsUnits",
  movements: "wmsMovements",
  blingJobs: "blingSyncJobs"
};

function applyWmsChangesJson(db, changes) {
  for (const [key, collection] of Object.entries(WMS_JSON_COLLECTIONS)) {
    const change = changes[key];
    if (!change) continue;
    db[collection] = db[collection] || [];
    if (change.update?.length) db[collection] = mergeById(db[collection], change.update);
    if (change.delete?.length) {
      const ids = new Set(change.delete);
      db[collection] = db[collection].filter((row) => !ids.has(row.id));
    }
    if (change.insert?.length) db[collection].push(...change.insert);
  }
}

async function applyWmsChangesPg(client, changes) {
  if (changes.orders?.insert?.length) await insertWmsExpeditionOrderRows(client, changes.orders.insert);
  if (changes.items?.insert?.length) await insertWmsExpeditionItemRows(client, changes.items.insert);
  if (changes.units?.insert?.length) await insertWmsUnitRows(client, changes.units.insert);
  if (changes.reservations?.insert?.length) await insertWmsExpeditionReservationRows(client, changes.reservations.insert);
  if (changes.picks?.insert?.length) await insertWmsExpeditionPickRows(client, changes.picks.insert);
  if (changes.movements?.insert?.length) await insertWmsMovementRows(client, changes.movements.insert);
  for (const job of changes.blingJobs?.insert || []) {
    await client.query(
      `insert into bling_sync_jobs (id, user_id, product_id, sku, type, status, payload, next_run_at, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
      [job.id, job.userId, job.productId, job.sku, job.type, job.status, job.payload, job.nextRunAt, job.createdAt]
    );
  }
  for (const order of changes.orders?.update || []) {
    await client.query("update wms_expedition_orders set status = $2, completed_at = $3 where id = $1", [order.id, order.status, order.completedAt || null]);
  }
  for (const item of changes.items?.update || []) {
    await client.query("update wms_expedition_items set quantidade_separada = $2 where id = $1", [item.id, Number(item.quantidadeSeparada || 0)]);
  }
  for (const reservation of changes.reservations?.update || []) {
    await client.query(
      "update wms_expedition_reservations set status = $2, picked_at = $3, released_at = $4, unit_id = $5 where id = $1",
      [reservation.id, reservation.status, reservation.pickedAt || null, reservation.releasedAt || null, reservation.unitId || null]
    );
  }
  for (const pick of changes.picks?.update || []) {
    await client.query("update wms_expedition_picks set unit_id = $2 where id = $1", [pick.id, pick.unitId || null]);
  }
  for (const unit of changes.units?.update || []) {
    await client.query(
      "update wms_units set location = $2, status = $3, order_id = $4, bling_validated = $5, updated_at = $6 where id = $1",
      [unit.id, unit.location, unit.status, unit.orderId || null, unit.blingValidated ?? null, unit.updatedAt]
    );
  }
  if (changes.units?.delete?.length) await client.query("delete from wms_units where id = any($1::text[])", [changes.units.delete]);
}

async function findTriageItemByCode(userId, code) {
  const normalized = normalizeCode(code);
  if (!normalized) return null;
  if (hasPostgres()) {
    const result = await query("select * from triage_items where user_id = $1 and upper(code) = upper($2) limit 1", [userId, normalized]);
    return result.rows[0] ? triageItemFromRow(result.rows[0]) : null;
  }
  const db = await readDb();
  return (db.triageItems || []).find((item) => item.userId === userId && normalizeCode(item.code) === normalized) || null;
}

// Unidade WMS criada na entrada da transferencia (bipagem do produto + posicao).
function buildWmsUnitFromTransferItem({ lot, item, location, triageItem = null, now }) {
  return buildWmsUnit({
    userId: lot.userId,
    depositName: lot.depositoDestino,
    location,
    source: "transfer",
    sku: item.sku,
    codigoMl: item.codigoMl,
    ean: item.ean,
    descricao: item.descricao || triageItem?.descricao,
    triageItemId: item.triageItemId || triageItem?.id || null,
    triageCode: item.triageCode || triageItem?.code || "",
    transferItemId: item.id,
    fifoAt: triageItem?.diagnosedAt || triageItem?.createdAt || now,
    now
  });
}

function addWmsUnitForReceivedItemJson(db, { lot, item, location, code }) {
  const now = new Date().toISOString();
  const triageItem = (db.triageItems || []).find((candidate) => candidate.id === item.triageItemId) || null;
  const unit = buildWmsUnitFromTransferItem({ lot, item, location, triageItem, now });
  db.wmsUnits = db.wmsUnits || [];
  db.wmsMovements = db.wmsMovements || [];
  db.wmsUnits.push(unit);
  db.wmsMovements.push(buildWmsMovement({ userId: lot.userId, unit, type: "entrada", toLocation: location, code, now }));
  return unit;
}

// Roda dentro da transacao do recebimento: as tabelas WMS ja foram garantidas pelo pool antes do begin.
async function addWmsUnitForReceivedItemPg(client, { lot, item, location, code, now }) {
  const triageResult = item.triageItemId
    ? await client.query("select * from triage_items where id = $1 limit 1", [item.triageItemId])
    : { rows: [] };
  const triageItem = triageResult.rows[0] ? triageItemFromRow(triageResult.rows[0]) : null;
  const unit = buildWmsUnitFromTransferItem({ lot, item, location, triageItem, now });
  await insertWmsUnitRows(client, [unit]);
  await insertWmsMovementRows(client, [buildWmsMovement({ userId: lot.userId, unit, type: "entrada", toLocation: location, code, now })]);
  return unit;
}

// Valida a posicao da entrada: prefixo do deposito e existencia na grade configurada.
async function resolveTransferWmsLocation(lot, value) {
  if (!lot?.wmsEnabled) return "";
  const settings = await getUserTriageTransferSettings(lot.userId);
  const deposit = triageDestinationWmsConfig(settings, lot.depositoDestino);
  const translated = translateJzWmsLocation(deposit || { prefix: lot.wmsPrefix || normalizeWmsLocationPrefix(lot.depositoDestino) }, value);
  const location = normalizeTransferWmsLocation(lot, translated || value);
  return deposit ? assertValidWmsPosition(deposit, location) : location;
}

// Estoque WMS antigo (posicao gravada no item de transferencia) vira unidades uma unica vez.
// Coletas e reservas antigas sao ligadas as unidades para o saldo continuar o mesmo.
const wmsBackfilledUsers = new Set();

async function ensureWmsUnitsBackfilled(userId) {
  if (!userId || wmsBackfilledUsers.has(userId)) return;
  await ensureStore();
  const legacy = hasPostgres() ? await loadLegacyWmsStockPg(userId) : await loadLegacyWmsStockJson(userId);
  if (legacy.items.length) {
    await runWmsOperation(userId, async (state) => ({ changes: buildWmsBackfillChanges(state, legacy) }));
  }
  wmsBackfilledUsers.add(userId);
}

async function loadLegacyWmsStockPg(userId) {
  await ensureWmsExpeditionTablesPg();
  const [lots, items, unitCounts] = await Promise.all([
    query("select * from transfer_lots where user_id = $1 and wms_enabled = true", [userId]),
    query(
      `select ti.*, coalesce(nullif(ti.triage_code, ''), tri.code, '') as triage_code,
              tri.diagnosed_at as triage_diagnosed_at, tri.created_at as triage_created_at
       from transfer_items ti
       join transfer_lots tl on tl.id = ti.transfer_lot_id
       left join triage_items tri on tri.id = ti.triage_item_id
       where tl.user_id = $1 and tl.wms_enabled = true and trim(coalesce(ti.wms_location, '')) <> '' and ti.quantidade_conferida > 0`,
      [userId]
    ),
    query("select transfer_item_id, count(*)::int as total from wms_units where user_id = $1 and transfer_item_id is not null group by transfer_item_id", [userId])
  ]);
  const counted = new Map(unitCounts.rows.map((row) => [row.transfer_item_id, Number(row.total || 0)]));
  return {
    lots: lots.rows.map(transferLotFromRow),
    items: items.rows
      .map((row) => ({
        ...transferItemFromRow(row),
        triageFifoAt: row.triage_diagnosed_at ? iso(row.triage_diagnosed_at) : row.triage_created_at ? iso(row.triage_created_at) : null
      }))
      .filter((item) => Number(item.quantidadeConferida || 0) > Number(counted.get(item.id) || 0)),
    counted
  };
}

async function loadLegacyWmsStockJson(userId) {
  const db = await readDb();
  const lots = (db.transferLots || []).filter((lot) => lot.userId === userId && lot.wmsEnabled);
  const lotIds = new Set(lots.map((lot) => lot.id));
  const triageById = new Map((db.triageItems || []).map((item) => [item.id, item]));
  const counted = new Map();
  for (const unit of db.wmsUnits || []) {
    if (unit.userId === userId && unit.transferItemId) counted.set(unit.transferItemId, (counted.get(unit.transferItemId) || 0) + 1);
  }
  return {
    lots,
    items: (db.transferItems || [])
      .filter((item) => lotIds.has(item.transferLotId) && String(item.wmsLocation || "").trim() && Number(item.quantidadeConferida || 0) > Number(counted.get(item.id) || 0))
      .map((item) => {
        const triage = triageById.get(item.triageItemId);
        return { ...item, triageCode: item.triageCode || triage?.code || "", triageFifoAt: triage?.diagnosedAt || triage?.createdAt || null };
      }),
    counted
  };
}

function buildWmsBackfillChanges(state, legacy) {
  const now = new Date().toISOString();
  const lotsById = new Map(legacy.lots.map((lot) => [lot.id, lot]));
  const newUnits = [];
  for (const item of legacy.items) {
    const lot = lotsById.get(item.transferLotId);
    if (!lot) continue;
    const missing = Number(item.quantidadeConferida || 0) - Number(legacy.counted.get(item.id) || 0);
    for (let index = 0; index < missing; index += 1) {
      newUnits.push(buildWmsUnit({
        userId: lot.userId,
        depositName: lot.depositoDestino,
        location: item.wmsLocation,
        source: "transfer",
        sku: item.sku,
        codigoMl: item.codigoMl,
        ean: item.ean,
        descricao: item.descricao,
        triageItemId: item.triageItemId,
        triageCode: item.triageCode,
        transferItemId: item.id,
        fifoAt: item.triageFifoAt || item.createdAt || now,
        now
      }));
    }
  }

  // Coletas antigas (sem unidade) consomem unidades; reservas antigas ativas reservam.
  const pool = newUnits.slice().sort(compareWmsUnitsFifo);
  const take = (location, codes) => {
    const index = pool.findIndex((unit) => unit.location === normalizeWmsLocation(location) && codes.some((code) => code && wmsUnitMatchesCode(unit, code)));
    return index >= 0 ? pool.splice(index, 1)[0] : null;
  };
  const ordersById = new Map(state.orders.map((order) => [order.id, order]));
  const updatedPicks = [];
  for (const pick of state.picks.filter((candidate) => !candidate.unitId)) {
    const unit = take(pick.wmsLocation, [pick.code]);
    if (!unit) continue;
    const completed = ordersById.get(pick.orderId)?.status === "completed";
    unit.status = completed ? WMS_UNIT_STATUS.shipped : WMS_UNIT_STATUS.picked;
    unit.orderId = pick.orderId;
    updatedPicks.push({ ...pick, unitId: unit.id });
  }
  const updatedReservations = [];
  for (const reservation of state.reservations.filter((candidate) => candidate.status === "active" && !candidate.unitId)) {
    const unit = take(reservation.wmsLocation, [reservation.sku, reservation.codigoMl, reservation.ean]);
    if (!unit) continue;
    unit.status = WMS_UNIT_STATUS.reserved;
    unit.orderId = reservation.orderId;
    updatedReservations.push({ ...reservation, unitId: unit.id, triageCode: unit.triageCode });
  }
  return {
    units: { insert: newUnits },
    picks: { update: updatedPicks },
    reservations: { update: updatedReservations },
    movements: { insert: newUnits.map((unit) => buildWmsMovement({ userId: unit.userId, unit, type: "migracao", toLocation: unit.location, reason: "Saldo WMS anterior", now })) }
  };
}

function summarizeWmsExpedition(state) {
  const stock = summarizeWmsUnits(state.units)
    .map((row) => ({ ...row, wmsLocation: row.location, depositoDestino: row.depositName, balance: row.stored }));
  const unitsById = new Map(state.units.map((unit) => [unit.id, unit]));
  return {
    stock,
    totalStock: stock.reduce((sum, row) => sum + Number(row.balance || 0), 0),
    orders: (state.orders || []).map((order) => summarizeWmsExpeditionOrder(order, state.items, state.reservations, state.picks, unitsById, stock))
  };
}

function summarizeWmsExpeditionOrder(order, items, reservations, picks, unitsById, stock) {
  const orderItems = (items || []).filter((item) => item.orderId === order.id);
  const orderReservations = (reservations || []).filter((reservation) => reservation.orderId === order.id);
  const orderPicks = (picks || []).filter((pick) => pick.orderId === order.id);
  const route = buildWmsRouteFromReservations(orderItems, orderReservations, unitsById);
  const totalQty = orderItems.reduce((sum, item) => sum + Number(item.quantidade || 0), 0);
  const totalPicked = orderItems.reduce((sum, item) => sum + Number(item.quantidadeSeparada || 0), 0);
  const deposit = normalizeText(order.wmsDepositName);
  return {
    ...order,
    totalQty,
    totalPicked,
    totalPending: Math.max(0, totalQty - totalPicked),
    depositStock: (stock || []).filter((row) => !deposit || normalizeText(row.depositName) === deposit).reduce((sum, row) => sum + Number(row.balance || 0), 0),
    items: orderItems.map((item) => ({
      ...item,
      falta: Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeSeparada || 0)),
      route: route.filter((step) => step.itemId === item.id)
    })),
    reservations: orderReservations.sort((a, b) => compareWmsLocation(a.wmsLocation, b.wmsLocation) || String(a.createdAt || "").localeCompare(String(b.createdAt || ""))),
    picks: orderPicks.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))),
    route
  };
}

// Rota do pedido: posicoes em ordem de caminhada, com os laudos que devem ser coletados (FIFO).
function buildWmsRouteFromReservations(items, reservations, unitsById = new Map()) {
  const itemsById = new Map((items || []).map((item) => [item.id, item]));
  const grouped = new Map();
  for (const reservation of (reservations || []).filter((candidate) => candidate.status === "active")) {
    const item = itemsById.get(reservation.itemId);
    const unit = unitsById.get(reservation.unitId);
    const key = [reservation.itemId, reservation.wmsLocation].join("|");
    const current = grouped.get(key) || {
      itemId: reservation.itemId,
      sku: item?.sku || reservation.sku || "",
      codigoMl: item?.codigoMl || reservation.codigoMl || "",
      ean: item?.ean || reservation.ean || "",
      descricao: item?.descricao || unit?.descricao || "",
      wmsLocation: reservation.wmsLocation,
      quantidade: 0,
      laudos: []
    };
    current.quantidade += 1;
    const laudo = unit?.triageCode || reservation.triageCode;
    if (laudo) current.laudos.push(laudo);
    grouped.set(key, current);
  }
  return [...grouped.values()].sort((a, b) => compareWmsLocation(a.wmsLocation, b.wmsLocation) || String(a.sku || "").localeCompare(String(b.sku || "")));
}

function ensureWmsUnitTablesPg() {
  if (!hasPostgres()) return Promise.resolve();
  if (!wmsUnitTablesReady) {
    wmsUnitTablesReady = createWmsUnitTablesPg().catch((error) => {
      wmsUnitTablesReady = null;
      throw error;
    });
  }
  return wmsUnitTablesReady;
}

async function createWmsUnitTablesPg() {
  await query(`
    create table if not exists wms_units (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      deposit_name text not null default '',
      location text not null default '',
      source text not null default 'transfer',
      sku text not null default '',
      codigo_ml text not null default '',
      ean text not null default '',
      descricao text not null default '',
      triage_item_id text,
      triage_code text not null default '',
      transfer_item_id text,
      fifo_at timestamptz not null default now(),
      status text not null default 'stored',
      order_id text,
      bling_validated boolean,
      created_by text not null default '',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create index if not exists wms_units_user_status_idx on wms_units(user_id, status);
    create index if not exists wms_units_transfer_item_idx on wms_units(transfer_item_id);
    create index if not exists wms_units_triage_code_idx on wms_units(user_id, triage_code);

    create table if not exists wms_movements (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      unit_id text,
      deposit_name text not null default '',
      sku text not null default '',
      triage_code text not null default '',
      type text not null,
      from_location text not null default '',
      to_location text not null default '',
      code text not null default '',
      reason text not null default '',
      order_id text,
      operator_name text not null default '',
      created_at timestamptz not null default now()
    );
    create index if not exists wms_movements_user_created_idx on wms_movements(user_id, created_at desc);

    alter table wms_expedition_reservations add column if not exists unit_id text;
    alter table wms_expedition_reservations add column if not exists triage_code text not null default '';
    alter table wms_expedition_picks add column if not exists unit_id text;
  `);
}

async function insertWmsUnitRows(client, units = []) {
  await insertRows(
    client,
    "wms_units",
    ["id", "user_id", "deposit_name", "location", "source", "sku", "codigo_ml", "ean", "descricao", "triage_item_id", "triage_code", "transfer_item_id", "fifo_at", "status", "order_id", "bling_validated", "created_by", "created_at", "updated_at"],
    units.map((unit) => [
      unit.id,
      unit.userId,
      unit.depositName || "",
      unit.location || "",
      unit.source || "transfer",
      unit.sku || "",
      unit.codigoMl || "",
      unit.ean || "",
      unit.descricao || "",
      unit.triageItemId || null,
      unit.triageCode || "",
      unit.transferItemId || null,
      unit.fifoAt || unit.createdAt,
      unit.status || WMS_UNIT_STATUS.stored,
      unit.orderId || null,
      unit.blingValidated ?? null,
      unit.createdBy || "",
      unit.createdAt,
      unit.updatedAt || unit.createdAt
    ])
  );
}

async function insertWmsMovementRows(client, movements = []) {
  await insertRows(
    client,
    "wms_movements",
    ["id", "user_id", "unit_id", "deposit_name", "sku", "triage_code", "type", "from_location", "to_location", "code", "reason", "order_id", "operator_name", "created_at"],
    movements.map((movement) => [
      movement.id,
      movement.userId,
      movement.unitId || null,
      movement.depositName || "",
      movement.sku || "",
      movement.triageCode || "",
      movement.type,
      movement.fromLocation || "",
      movement.toLocation || "",
      movement.code || "",
      movement.reason || "",
      movement.orderId || null,
      movement.operatorName || "",
      movement.createdAt
    ])
  );
}

function wmsUnitFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    depositName: row.deposit_name || "",
    location: row.location || "",
    source: row.source || "transfer",
    sku: row.sku || "",
    codigoMl: row.codigo_ml || "",
    ean: row.ean || "",
    descricao: row.descricao || "",
    triageItemId: row.triage_item_id || null,
    triageCode: row.triage_code || "",
    transferItemId: row.transfer_item_id || null,
    fifoAt: iso(row.fifo_at),
    status: row.status || WMS_UNIT_STATUS.stored,
    orderId: row.order_id || null,
    blingValidated: row.bling_validated === null || row.bling_validated === undefined ? null : Boolean(row.bling_validated),
    createdBy: row.created_by || "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at || row.created_at)
  };
}

function wmsMovementFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    unitId: row.unit_id || null,
    depositName: row.deposit_name || "",
    sku: row.sku || "",
    triageCode: row.triage_code || "",
    type: row.type,
    fromLocation: row.from_location || "",
    toLocation: row.to_location || "",
    code: row.code || "",
    reason: row.reason || "",
    orderId: row.order_id || null,
    operatorName: row.operator_name || "",
    createdAt: iso(row.created_at)
  };
}

function findTransferItemForReceive(items, transferLotId, code, triageItems = []) {
  const normalized = normalizeCode(code);
  const triageById = new Map((triageItems || []).map((item) => [item.id, item]));
  const matches = (items || []).filter((item) => {
    const triageCode = item.triageCode || triageById.get(item.triageItemId)?.code || "";
    const securitySealCode = item.securitySealCode || triageById.get(item.triageItemId)?.securitySealCode || "";
    return item.transferLotId === transferLotId &&
      (normalizeCode(item.codigoMl) === normalized ||
        normalizeCode(item.sku) === normalized ||
        normalizeCode(code39BarcodeValue(item.sku)) === normalized ||
        normalizeCode(item.ean) === normalized ||
        normalizeCode(triageCode) === normalized ||
        normalizeCode(securitySealCode) === normalized);
  });
  return matches.find((item) => Number(item.quantidadeConferida || 0) < Number(item.quantidade || 0)) || matches[0] || null;
}

function updateTransferLotReceivingStatus(lot, items) {
  if (lot.status === "divergent" || lot.status === "bagged") return;
  const lotItems = (items || []).filter((item) => item.transferLotId === lot.id);
  const hasItems = lotItems.length > 0;
  const hasOver = lotItems.some((item) => Number(item.quantidadeConferida || 0) > Number(item.quantidade || 0));
  const allOk = hasItems && lotItems.every((item) => Number(item.quantidadeConferida || 0) === Number(item.quantidade || 0));
  if (hasOver) lot.status = "divergent";
  else if (allOk) lot.status = "ready_sync";
  else lot.status = "checking";
}

// Todos os produtos que batem com o codigo, do mais novo para o mais antigo (uso da triagem).
function findTransferProducts(db, userId, code) {
  const lots = new Map((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => [lot.id, lot]));
  const normalized = normalizeCode(code);
  return (db.products || [])
    .filter((candidate) => lots.has(candidate.lotId))
    .filter(
      (candidate) =>
        normalizeCode(candidate.codigoMl) === normalized ||
        normalizeCode(candidate.sku) === normalized ||
        normalizeCode(code39BarcodeValue(candidate.sku)) === normalized ||
        normalizeCode(candidate.ean) === normalized
    )
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .map((product) => ({ ...product, sourceLotId: product.lotId, sourceLotName: lots.get(product.lotId)?.nomeArquivo || "" }));
}

function findTransferProduct(db, userId, code) {
  const lotIds = new Set((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => lot.id));
  const normalized = normalizeCode(code);
  const product = (db.products || [])
    .filter((candidate) => lotIds.has(candidate.lotId))
    .filter(
      (candidate) =>
        normalizeCode(candidate.codigoMl) === normalized ||
        normalizeCode(candidate.sku) === normalized ||
        normalizeCode(code39BarcodeValue(candidate.sku)) === normalized ||
        normalizeCode(candidate.ean) === normalized
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!product) return null;
  const sourceLot = (db.lots || []).find((lot) => lot.id === product.lotId);
  return { ...product, sourceLotId: product.lotId, sourceLotName: sourceLot?.nomeArquivo || "" };
}

// Etiqueta do laudo bipada em agrupamento comum: entra como o produto do SKU do laudo e ja leva a foto do teste.
// O item continua somando por produto, sem vinculo com o laudo (vinculo e so de leilao e bag).
function laudoProductCode(laudo, triageCode) {
  if (!laudo) throw notFound(`Laudo ${triageCode} nao encontrado.`);
  const code = [laudo.sku, laudo.productCode, laudo.codigoBling2, laudo.asin, laudo.ean].map(normalizeCode).find(Boolean);
  if (!code) throw notFound(`Laudo ${triageCode} esta sem SKU. Bipe o SKU do produto.`);
  return code;
}

function productFromLaudo(laudo, productCode, product) {
  if (!product) throw notFound(`O SKU ${productCode} do laudo ${laudo.code} nao esta nos seus lotes. Bipe o SKU do produto.`);
  return { ...product, diagnosisPhoto: laudo.diagnosisPhoto || "" };
}

function latestLaudoPhotoForSkuJson(db, userId, sku, depositoDestino = "") {
  const wanted = normalizeCode(sku);
  if (!wanted) return "";
  const destino = normalizeCode(depositoDestino);
  const mesmoDestino = (laudo) => Boolean(destino) && (db.transferLots || []).some((lot) =>
    lot.triageItemId === laudo.id && lot.source === "triage" && normalizeCode(lot.depositoDestino) === destino);
  const laudos = (db.triageItems || [])
    .filter((item) => item.userId === userId && normalizeCode(item.sku) === wanted && item.diagnosisPhoto)
    .map((item) => ({ item, mesmo: mesmoDestino(item) ? 1 : 0, classe: (normalizeCode(item.destination) === "RMA") === destino.includes("RMA") ? 1 : 0 }))
    .sort((a, b) => (b.mesmo - a.mesmo) || (b.classe - a.classe) || String(b.item.diagnosedAt || "").localeCompare(String(a.item.diagnosedAt || "")));
  return laudos[0]?.item.diagnosisPhoto || "";
}

function findLaudoTransferProductJson(db, userId, code) {
  const triageCode = extractTriageCode(code);
  if (!triageCode) return null;
  const laudo = (db.triageItems || []).find((item) => item.userId === userId && normalizeCode(item.code) === triageCode);
  const productCode = laudoProductCode(laudo, triageCode);
  return productFromLaudo(laudo, productCode, findTransferProduct(db, userId, productCode));
}

const BAG_SCAN_LAUDO_ONLY_MESSAGE = "Bipe o laudo da peca.";

function findBagTriageItemJson(db, userId, code) {
  const candidates = triageCodeCandidates(code);
  const scanToken = publicTokenFromScan(code);
  const item = (db.triageItems || []).find((candidate) => (
    candidate.userId === userId
    && (candidates.includes(normalizeCode(candidate.code)) || (scanToken && candidate.publicToken === scanToken))
  ));
  if (!item) throw new Error(BAG_SCAN_LAUDO_ONLY_MESSAGE);
  return item;
}

// Lotes (com bag/agrupamento) que ja tem item deste laudo, no formato neutro usado pelas regras.
function bagLotFactsJson(db, triageItem) {
  const lotIds = new Set((db.transferItems || []).filter((item) => item.triageItemId === triageItem.id).map((item) => item.transferLotId));
  return (db.transferLots || []).filter((candidate) => lotIds.has(candidate.id)).map((candidate) => ({
    id: candidate.id,
    name: candidate.name,
    bagDestination: candidate.bagDestination || "",
    type: normalizeTransferLotType(candidate.type || candidate.groupingType),
    status: candidate.status
  }));
}

function newestTriageTransferJson(db, userId, triageItem) {
  return (db.transferLots || [])
    .filter((candidate) => candidate.userId === userId && candidate.source === "triage" && candidate.triageItemId === triageItem.id)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] || null;
}

function bagScanFactsFromLots(lotFacts, bag, triageTransfer) {
  const active = (lotFacts || []).filter((candidate) => candidate.status !== "synced");
  return {
    inThisBag: (lotFacts || []).some((candidate) => candidate.id === bag.id),
    otherBag: active.find((candidate) => candidate.bagDestination && candidate.id !== bag.id) || null,
    auction: active.find((candidate) => !candidate.bagDestination && candidate.type === "leilao") || null,
    triageTransfer: triageTransfer || null
  };
}

// Regras 2 a 6 da bipagem de laudo na bag. Devolve o agrupamento automatico a absorver (ou null).
function decideBagLaudoScan({ settings, triageItem, bag, facts }) {
  assertLaudoFitsBag(settings, triageItem, bag);
  if (facts.inThisBag) throw new Error("Este laudo ja esta nesta bag.");
  if (facts.otherBag) throw new Error(`Este laudo ja esta na bag ${facts.otherBag.name}.`);
  if (facts.auction) throw new Error(`Este laudo ja esta no agrupamento de leilao ${facts.auction.name}.`);
  const transfer = facts.triageTransfer;
  if (!transfer) return null;
  const deposit = transfer.depositoDestino;
  if (transfer.status === "synced") throw new Error(`Esta peca ja foi recebida em ${deposit}.`);
  if (["checking", "divergent", "ready_sync"].includes(transfer.status)) throw new Error(`O recebimento desta peca ja comecou em ${deposit}.`);
  if (transfer.status === "waiting_store" || transfer.status === "open") return transfer;
  throw new Error(`Este laudo ja esta numa bag.`);
}

function bagRefusalForBaggedLotJson(db, lot) {
  if (lot.status !== "bagged") return;
  const bag = (db.transferLots || []).find((candidate) => candidate.id === lot.baggedIntoTransferLotId);
  throw new Error(`Esta peca esta na bag ${bag?.name || ""}; receba pela bag.`.replace("bag ;", "bag;"));
}

async function bagRefusalForBaggedLotPg(client, lot) {
  if (lot.status !== "bagged") return;
  const result = await client.query("select name from transfer_lots where id = $1", [lot.baggedIntoTransferLotId || null]);
  throw new Error(`Esta peca esta na bag ${result.rows[0]?.name || ""}; receba pela bag.`.replace("bag ;", "bag;"));
}

// Bag de saida (leilao) nao passa por recebimento, total, forcado nem divergencia no destino.
// Le a configuracao pelo pool (sem DDL), entao pode ser chamada com a transacao aberta.
async function assertBagReceivable(lot) {
  if (!lot?.bagDestination) return;
  const settings = lot.dispatchedAt ? null : await getUserTriageTransferSettings(lot.userId);
  if (isExitBag(lot, settings)) throw new Error(EXIT_BAG_RECEIVE_REFUSAL);
}

// Total da bag: so fecha do zero (sem peca ja conferida, que ja foi ao Bling pela bipagem) e com o total esperado.
function assertBagTotalConfirmable(items, receivedTotal) {
  if ((items || []).some((item) => Number(item.quantidadeConferida || 0) > 0)) throw new Error(BAG_TOTAL_AFTER_PIECES_REFUSAL);
  const expected = (items || []).reduce((sum, item) => sum + Number(item.quantidade || 0), 0);
  if (Number(receivedTotal) !== expected) throw new Error(BAG_TOTAL_MISMATCH_REFUSAL);
}

function findAuctionGroupingTriageProduct(db, userId, code, transferLotId) {
  const candidates = triageCodeCandidates(code);
  const scanToken = publicTokenFromScan(code);
  const item = (db.triageItems || []).find((candidate) => (
    candidate.userId === userId
    && (candidates.includes(normalizeCode(candidate.code)) || (scanToken && candidate.publicToken === scanToken))
  ));
  if (!item) return null;
  if (item.status !== "diagnosticado") throw new Error("Item de triagem ainda nao possui laudo salvo.");
  const inBag = bagLotFactsJson(db, item).find((candidate) => candidate.bagDestination && candidate.status !== "synced");
  if (inBag) throw new Error(`Este laudo ja esta na bag ${inBag.name}.`);
  const alreadyGrouped = (db.transferItems || []).some((transferItem) => {
    if (transferItem.transferLotId === transferLotId) return false;
    if (transferItem.triageItemId !== item.id) return false;
    const lot = (db.transferLots || []).find((candidate) => candidate.id === transferItem.transferLotId);
    return lot && isAuctionGrouping(lot) && lot.status !== "synced";
  });
  if (alreadyGrouped) throw new Error("Esta etiqueta de triagem ja esta em outro agrupamento ativo.");
  return transferProductFromTriageItem(item);
}

function findExistingTransferItem(items, transferLotId, product) {
  return (items || []).find((item) => {
    if (item.transferLotId !== transferLotId) return false;
    if (product.triageItemId) return item.triageItemId === product.triageItemId;
    if (product.id) return item.productId === product.id;
    if (item.productId) return false;
    const codigoMl = normalizeCode(product.codigoMl);
    const sku = normalizeCode(product.sku);
    const ean = normalizeCode(product.ean);
    return (
      (codigoMl && normalizeCode(item.codigoMl) === codigoMl) ||
      (sku && normalizeCode(item.sku) === sku) ||
      (sku && normalizeCode(code39BarcodeValue(item.sku)) === sku) ||
      (ean && normalizeCode(item.ean) === ean)
    );
  });
}

function normalizeExternalTransferProduct(input, fallbackCode) {
  if (!input) return null;
  const sku = normalizeCode(input.sku || input.codigo || input.productCode || input.codigoBling2 || fallbackCode);
  const codigoMl = normalizeCode(input.codigoMl || input.productCode || input.codigoBling2 || sku || fallbackCode);
  const descricao = String(input.descricao || input.nome || sku || fallbackCode || "").trim();
  if (!sku && !codigoMl) return null;
  return {
    id: null,
    lotId: null,
    sourceLotId: null,
    sourceLotName: "Bling",
    codigoMl: codigoMl || sku,
    sku: sku || codigoMl,
    descricao: descricao || sku || codigoMl,
    ean: String(input.ean || input.gtin || input.gtinEmbalagem || "").trim(),
    origem: "bling",
    createdAt: input.createdAt || new Date().toISOString()
  };
}

function normalizeTransferLotType(value) {
  const normalized = normalizeCode(value || "transferencia");
  if (["LEILAO", "LEILÃO", "AUCTION"].includes(normalized)) return "leilao";
  if (["TRANSFERENCIA", "TRANSFERÊNCIA", "TRANSFER", "MANUAL", ""].includes(normalized)) return "transferencia";
  return "transferencia";
}

function isAuctionGrouping(lot = {}) {
  return normalizeTransferLotType(lot.type || lot.groupingType) === "leilao";
}

function triageLookupFromProduct(product, row = {}) {
  return {
    productCode: product.codigoMl || "",
    sku: product.sku || "",
    ean: product.ean || "",
    asin: product.codigoMl || "",
    codigoBling2: product.codigoMl || "",
    descricao: product.descricao || "",
    valorUnit: product.valorUnit || 0,
    precoCusto: product.precoCusto || 0,
    categoria: product.categoria || "",
    subcategoria: product.subcategoria || "",
    alturaCaixa: product.alturaCaixa || "",
    larguraCaixa: product.larguraCaixa || "",
    comprimentoCaixa: product.comprimentoCaixa || "",
    pesoCaixa: product.pesoCaixa || "",
    source: "produto",
    sourceLotId: product.sourceLotId || product.lotId || row.lot__id || "",
    sourceLotName: product.sourceLotName || row.lot__nome_arquivo || ""
  };
}

function buildTransferItem(transferLotId, product) {
  return {
    id: randomUUID(),
    transferLotId,
    triageItemId: product.triageItemId || null,
    triageCode: product.triageCode || "",
    securitySealCode: product.securitySealCode || "",
    sourceLotId: product.sourceLotId || product.lotId || null,
    productId: product.id,
    codigoMl: product.codigoMl || "",
    sku: product.sku || "",
    descricao: product.descricao || "",
    ean: product.ean || "",
    diagnosisCondition: product.diagnosisCondition || "",
    diagnosisPhoto: product.diagnosisPhoto || "",
    triageDestination: product.triageDestination || product.destination || "",
    quantidade: 1,
    quantidadeConferida: 0,
    createdAt: new Date().toISOString()
  };
}

function normalizeForceTransferReason(reason) {
  const normalized = String(reason || "").trim();
  if (normalized.length < 5) throw new Error("Descreva o ocorrido antes de forcar a transferencia.");
  if (normalized.length > 1000) throw new Error("A descricao do ocorrido deve ter no maximo 1000 caracteres.");
  return normalized;
}

function buildTransferDivergenceReport({ transferLotId, type, description, code = "", reporterName = "", reporterUserId = null }) {
  const normalizedType = normalizeTransferDivergenceType(type);
  const normalizedDescription = String(description || "").trim();
  if (!transferLotId) throw new Error("Remessa nao informada.");
  if (normalizedDescription.length < 5) throw new Error("Descreva a divergencia com pelo menos 5 caracteres.");
  if (normalizedDescription.length > 1000) throw new Error("A descricao da divergencia deve ter no maximo 1000 caracteres.");
  return {
    id: randomUUID(),
    transferLotId,
    reporterUserId: reporterUserId || null,
    reporterName: String(reporterName || "").trim().slice(0, 120),
    type: normalizedType,
    code: normalizeCode(code || "").slice(0, 120),
    description: normalizedDescription,
    createdAt: new Date().toISOString()
  };
}

function normalizeTransferDivergenceType(type) {
  const normalized = String(type || "").trim().toLowerCase();
  const allowed = new Set(["falta", "sobra", "avaria", "produto_trocado", "outro"]);
  if (!allowed.has(normalized)) throw new Error("Selecione o tipo da divergencia.");
  return normalized;
}

function buildForcedTransferOccurrence({ transferLotId, itemId = null, code, reason, createdAt = new Date().toISOString() }) {
  return {
    id: randomUUID(),
    transferLotId,
    itemId,
    code,
    reason,
    createdAt
  };
}

function blingOriginsForKind(kind) {
  if (kind === "complete") return ["planilha", ...NO_SHEET_ORIGINS, "lote_sem_planilha_manual"];
  if (kind === "excess") return EXCESS_EXPORT_ORIGINS;
  throw new Error("Tipo de exportaÃ§Ã£o invÃ¡lido.");
}

function normalizeCatalogProducts(products, now) {
  const byCode = new Map();
  for (const input of products || []) {
    const codigoMl = normalizeCode(input.codigoMl);
    const descricao = String(input.descricao || "").trim();
    if (!codigoMl || !descricao) continue;
    byCode.set(codigoMl, {
      id: input.id || randomUUID(),
      codigoMl,
      descricao,
      valorUnit: Number(input.valorUnit || 0),
      precoCusto: Number(input.precoCusto || 0),
      categoria: String(input.categoria || "").trim(),
      subcategoria: String(input.subcategoria || "").trim(),
      ean: String(input.ean || "").trim(),
      dataValidade: normalizeDateText(input.dataValidade ?? input.data_validade ?? input.validade),
      link: String(input.link || "").trim(),
      foto: String(input.foto || "").trim(),
      createdAt: input.createdAt || now,
      updatedAt: now
    });
  }
  return [...byCode.values()].sort((a, b) => a.codigoMl.localeCompare(b.codigoMl));
}

function notFound(message) {
  const error = new Error(message);
  error.status = 404;
  return error;
}

async function query(sql, params) {
  return getPgPool().query(sql, params);
}

function userFromRow(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id || row.id,
    tenantName: row.tenant_name || row.name,
    parentUserId: row.parent_user_id || null,
    role: row.role || (row.parent_user_id ? "operator" : "owner"),
    operatorCode: row.operator_code ? Number(row.operator_code) : null,
    acceptedDeposits: normalizeAcceptedDeposits(row.accepted_deposits || []),
    triageAccess: Boolean(row.triage_access),
    transferAccess: Boolean(row.transfer_access),
    stockTransferAcceptanceAccess: Boolean(row.stock_transfer_acceptance_access),
    operatorStatsAccess: Boolean(row.operator_stats_access),
    largeQrLabelAccess: Boolean(row.large_qr_label_access),
    viewSalePriceAccess: row.view_sale_price_access,
    viewCostPriceAccess: row.view_cost_price_access,
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    createdAt: iso(row.created_at)
  };
}

function triageItemFromRow(row) {
  return {
    mercadoLivreSaleNumber: row.mercado_livre_sale_number || "",
    packagePhoto: row.package_photo || "",
    leilao: Boolean(row.leilao),
    publicToken: row.public_token || "",
    id: row.id,
    userId: row.user_id,
    createdByUserId: row.created_by_user_id || row.user_id,
    operatorUserId: row.operator_user_id || null,
    code: row.code,
    productCode: row.product_code || "",
    sku: row.sku || "",
    ean: row.ean || "",
    asin: row.asin || "",
    codigoBling2: row.codigo_bling2 || "",
    descricao: row.descricao || "",
    valorUnit: num(row.valor_unit),
    precoCusto: num(row.preco_custo),
    serial: row.serial || "",
    gradeAvaliada: row.grade_avaliada || "",
    securitySealCode: row.security_seal_code || "",
    alturaCaixa: row.altura_caixa === null || row.altura_caixa === undefined ? "" : num(row.altura_caixa),
    larguraCaixa: row.largura_caixa === null || row.largura_caixa === undefined ? "" : num(row.largura_caixa),
    comprimentoCaixa: row.comprimento_caixa === null || row.comprimento_caixa === undefined ? "" : num(row.comprimento_caixa),
    pesoCaixa: row.peso_caixa === null || row.peso_caixa === undefined ? "" : num(row.peso_caixa),
    status: row.status || "aguardando_teste",
    destination: row.destination || "",
    diagnosisCondition: row.diagnosis_condition || "",
    diagnosis: row.diagnosis || "",
    diagnosisPhoto: row.diagnosis_photo || "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at || row.created_at),
    diagnosedAt: row.diagnosed_at ? iso(row.diagnosed_at) : null
  };
}

function triageEventFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    triageItemId: row.triage_item_id,
    code: row.code || "",
    operatorUserId: row.operator_user_id || null,
    destination: row.destination || "",
    diagnosisCondition: row.diagnosis_condition || "",
    diagnosis: row.diagnosis || "",
    diagnosisPhoto: row.diagnosis_photo || "",
    createdAt: iso(row.created_at)
  };
}

function userFromPrefixedRow(row, prefix) {
  return {
    id: row[`${prefix}id`],
    tenantId: row[`${prefix}tenant_id`] || row[`${prefix}id`],
    tenantName: row[`${prefix}tenant_name`] || row[`${prefix}name`],
    parentUserId: row[`${prefix}parent_user_id`] || null,
    role: row[`${prefix}role`] || (row[`${prefix}parent_user_id`] ? "operator" : "owner"),
    operatorCode: row[`${prefix}operator_code`] ? Number(row[`${prefix}operator_code`]) : null,
    triageAccess: Boolean(row[`${prefix}triage_access`]),
    transferAccess: Boolean(row[`${prefix}transfer_access`]),
    stockTransferAcceptanceAccess: Boolean(row[`${prefix}stock_transfer_acceptance_access`]),
    operatorStatsAccess: Boolean(row[`${prefix}operator_stats_access`]),
    largeQrLabelAccess: Boolean(row[`${prefix}large_qr_label_access`]),
    viewSalePriceAccess: row[`${prefix}view_sale_price_access`],
    viewCostPriceAccess: row[`${prefix}view_cost_price_access`],
    name: row[`${prefix}name`],
    email: row[`${prefix}email`],
    passwordHash: row[`${prefix}password_hash`],
    createdAt: iso(row[`${prefix}created_at`])
  };
}

function lotFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    nomeArquivo: row.nome_arquivo,
    percentualArremate: num(row.percentual_arremate),
    custoMedioUnitario: num(row.custo_medio_unitario),
    tipoCusto: row.tipo_custo || "fixed",
    percentualCusto: num(row.percentual_custo),
    fornecedor: row.fornecedor,
    prefixoSku: row.prefixo_sku,
    proximoSequencialSku: Number(row.proximo_sequencial_sku),
    noSheetSuggestions: normalizeNoSheetSuggestions(row.no_sheet_suggestions || []),
    ocultoOperadores: Boolean(row.oculto_operadores),
    leilao: Boolean(row.leilao),
    baixaAutomaticaPallet: Boolean(row.baixa_automatica_pallet),
    createdAt: iso(row.created_at)
  };
}

function lotFromPrefixedRow(row, prefix) {
  return {
    id: row[`${prefix}id`],
    userId: row[`${prefix}user_id`],
    nomeArquivo: row[`${prefix}nome_arquivo`],
    percentualArremate: num(row[`${prefix}percentual_arremate`]),
    custoMedioUnitario: num(row[`${prefix}custo_medio_unitario`]),
    tipoCusto: row[`${prefix}tipo_custo`] || "fixed",
    percentualCusto: num(row[`${prefix}percentual_custo`]),
    fornecedor: row[`${prefix}fornecedor`],
    prefixoSku: row[`${prefix}prefixo_sku`],
    proximoSequencialSku: Number(row[`${prefix}proximo_sequencial_sku`]),
    noSheetSuggestions: normalizeNoSheetSuggestions(row[`${prefix}no_sheet_suggestions`] || []),
    ocultoOperadores: Boolean(row[`${prefix}oculto_operadores`]),
    leilao: Boolean(row[`${prefix}leilao`]),
    createdAt: iso(row[`${prefix}created_at`])
  };
}

function productFromRow(row) {
  return {
    id: row.id,
    lotId: row.lot_id,
    createdByUserId: row.created_by_user_id || null,
    operatorUserId: row.operator_user_id || null,
    codigoMl: row.codigo_ml,
    sku: row.sku,
    descricao: row.descricao,
    valorUnit: num(row.valor_unit),
    precoCusto: num(row.preco_custo),
    qtdTotal: Number(row.qtd_total),
    categoria: row.categoria || "",
    subcategoria: row.subcategoria || "",
    ncm: row.ncm || "",
    ean: row.ean || "",
    dataValidade: row.data_validade || "",
    link: row.link || "",
    foto: row.foto || "",
    alturaCaixa: row.altura_caixa === null || row.altura_caixa === undefined ? "" : num(row.altura_caixa),
    larguraCaixa: row.largura_caixa === null || row.largura_caixa === undefined ? "" : num(row.largura_caixa),
    comprimentoCaixa: row.comprimento_caixa === null || row.comprimento_caixa === undefined ? "" : num(row.comprimento_caixa),
    pesoCaixa: row.peso_caixa === null || row.peso_caixa === undefined ? "" : num(row.peso_caixa),
    localizacaoEstoque: row.localizacao_estoque || "",
    blingAlertMessage: row.bling_alert_message || "",
    blingAlertDismissed: Boolean(row.bling_alert_dismissed),
    origem: row.origem || "planilha",
    splitSourceProductId: row.split_source_product_id || "",
    createdAt: iso(row.created_at)
  };
}

function transferProductFromTriageItem(item = {}) {
  const sku = normalizeCode(item.sku || item.productCode || item.codigoBling2 || item.asin || item.code);
  const codigoMl = normalizeCode(item.productCode || item.codigoBling2 || item.asin || sku || item.code);
  if (!sku && !codigoMl) throw new Error("Item de triagem sem SKU ou codigo para transferencia.");
  return {
    id: null,
    triageItemId: item.id || null,
    triageCode: item.code || "",
    securitySealCode: item.securitySealCode || "",
    lotId: null,
    sourceLotId: null,
    sourceLotName: "Triagem",
    codigoMl: codigoMl || sku,
    sku: sku || codigoMl,
    descricao: String(item.descricao || item.code || sku || codigoMl).trim(),
    ean: String(item.ean || "").trim(),
    diagnosisCondition: item.diagnosisCondition || "",
    diagnosisPhoto: item.diagnosisPhoto || "",
    triageDestination: item.destination || "",
    origem: "triagem",
    createdAt: item.updatedAt || item.createdAt || new Date().toISOString()
  };
}

function productFromPrefixedStatsRow(row, prefix) {
  return {
    id: row[`${prefix}id`],
    lotId: row[`${prefix}lot_id`],
    codigoMl: row[`${prefix}codigo_ml`] || "",
    sku: row[`${prefix}sku`] || "",
    descricao: row[`${prefix}descricao`] || "",
    ean: row[`${prefix}ean`] || "",
    valorUnit: num(row[`${prefix}valor_unit`]),
    precoCusto: num(row[`${prefix}preco_custo`]),
    qtdTotal: Number(row[`${prefix}qtd_total`] || 0),
    createdAt: iso(row[`${prefix}created_at`])
  };
}

function blingSyncJobFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    lotId: row.lot_id,
    productId: row.product_id,
    sku: row.sku,
    type: row.type || "product",
    status: row.status || "pending",
    payload: row.payload || {},
    errorMessage: row.error_message || "",
    attempts: Number(row.attempts || 0),
    nextRunAt: iso(row.next_run_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at)
  };
}

function skuReservationFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    lotId: row.lot_id,
    operatorUserId: row.operator_user_id,
    sku: row.sku,
    sequence: Number(row.sequence || 0),
    status: row.status || "reserved",
    reservedAt: iso(row.reserved_at),
    expiresAt: iso(row.expires_at),
    consumedAt: row.consumed_at ? iso(row.consumed_at) : "",
    productId: row.product_id || "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at)
  };
}

function skuReservationOperatorKey(userId, operatorUserId) {
  return String(operatorUserId || userId || "").trim();
}

function endOfTodayIso(now = new Date()) {
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return end.toISOString();
}

function isExpiredSkuReservation(reservation, now = new Date()) {
  return reservation?.status === "reserved" && reservation.expiresAt && new Date(reservation.expiresAt).getTime() < now.getTime();
}

function expireSkuReservations(reservations = [], now = new Date()) {
  let changed = false;
  for (const reservation of reservations) {
    if (!isExpiredSkuReservation(reservation, now)) continue;
    reservation.status = "expired";
    reservation.updatedAt = now.toISOString();
    changed = true;
  }
  return changed;
}

function ensureActiveSkuReservationInDb(db, { userId, lot, operatorUserId }) {
  db.skuReservations = db.skuReservations || [];
  expireSkuReservations(db.skuReservations);
  const active = db.skuReservations.find(
    (reservation) =>
      reservation.lotId === lot.id &&
      reservation.operatorUserId === operatorUserId &&
      reservation.status === "reserved" &&
      !isExpiredSkuReservation(reservation)
  );
  if (active) return active;

  const available = db.skuReservations
    .filter((reservation) => reservation.lotId === lot.id && reservation.status === "expired" && !reservation.productId)
    .sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0))[0];
  const now = new Date().toISOString();
  if (available) {
    Object.assign(available, {
      userId,
      operatorUserId,
      status: "reserved",
      reservedAt: now,
      expiresAt: endOfTodayIso(),
      consumedAt: "",
      productId: "",
      updatedAt: now
    });
    return available;
  }

  const sequence = Number(lot.proximoSequencialSku || 1);
  const reservation = buildSkuReservation({ userId, lot, operatorUserId, sequence });
  lot.proximoSequencialSku = sequence + 1;
  db.skuReservations.push(reservation);
  return reservation;
}

function consumeSkuReservationInDb(reservation, productId) {
  const now = new Date().toISOString();
  Object.assign(reservation, {
    status: "consumed",
    consumedAt: now,
    productId,
    updatedAt: now
  });
  return reservation;
}

function buildSkuReservation({ userId, lot, operatorUserId, sequence }) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    userId,
    lotId: lot.id,
    operatorUserId,
    sku: formatSku(lot.prefixoSku, sequence),
    sequence: Number(sequence || 0),
    status: "reserved",
    reservedAt: now,
    expiresAt: endOfTodayIso(),
    consumedAt: "",
    productId: "",
    createdAt: now,
    updatedAt: now
  };
}

function buildOperationalDashboardStats(db, userId, period = {}) {
  const range = normalizeOperatorActivityRange(period);
  const periodDays = operationalDashboardPeriodDays(period, range);
  const userMap = new Map((db.users || []).map((user) => [user.id, sanitizeUser(user)]));
  const owner = userMap.get(userId) || { id: userId, name: "Conta principal", email: "", role: "owner" };
  userMap.set(userId, owner);
  db = applyReportDepositAliases(db, owner.email);

  const allLots = (db.lots || []).filter((lot) => lot.userId === userId);
  const allLotIds = new Set(allLots.map((lot) => lot.id));
  const allProducts = (db.products || []).filter((product) => allLotIds.has(product.lotId));
  const allRzItems = (db.rzItems || []).filter((item) => allLotIds.has(item.lotId));
  const lots = allLots.filter((lot) => isOperationalDashboardDateInRange(lot.createdAt, range));
  const lotIds = new Set(lots.map((lot) => lot.id));
  const products = allProducts.filter((product) => isOperationalDashboardDateInRange(product.createdAt || product.updatedAt, range));
  const rzItems = allRzItems.filter((item) => isOperationalDashboardDateInRange(item.updatedAt || item.createdAt, range));
  const transfers = (db.transferLots || []).filter((lot) => lot.userId === userId && isOperationalDashboardDateInRange(lot.createdAt, range));
  const transferIds = new Set(transfers.map((lot) => lot.id));
  const transferItems = (db.transferItems || []).filter((item) => transferIds.has(item.transferLotId));
  const reports = (db.transferDivergenceReports || []).filter((report) => transferIds.has(report.transferLotId));
  const triageItems = (db.triageItems || []).filter((item) => (
    item.userId === userId
    && isOperationalDashboardDateInRange(item.diagnosedAt || item.updatedAt || item.createdAt, range)
  ));
  const transferredTriageItemIds = transferredTriageIdsFromLots(transfers);
  for (const item of transferItems) {
    if (item.triageItemId) transferredTriageItemIds.add(item.triageItemId);
  }

  const productsById = new Map(allProducts.map((product) => [product.id, product]));
  const productsBySku = new Map();
  const productsByCode = new Map();
  for (const product of allProducts) {
    const sku = normalizeCode(product.sku);
    const code = normalizeCode(product.codigoMl);
    if (sku && !productsBySku.has(sku)) productsBySku.set(sku, product);
    if (code && !productsByCode.has(code)) productsByCode.set(code, product);
  }

  const operatorRows = new Map();
  const todayLocalDay = operatorActivityLocalDay(new Date().toISOString());
  const operatorFor = (operatorId) => {
    const id = operatorId || userId;
    const user = userMap.get(id) || null;
    const current = operatorRows.get(id) || {
      operatorId: id,
      name: user?.name || (id === userId ? "Conta principal" : "Sem operador"),
      email: user?.email || "",
      operatorCode: user?.operatorCode || null,
      lotCount: 0,
      lotSkus: 0,
      lotQty: 0,
      lotValue: 0,
      lotCost: 0,
      todayLotSkus: 0,
      todayLotQty: 0,
      todayLotValue: 0,
      todayLotCost: 0,
      lotCheckedQty: 0,
      lotCheckedValue: 0,
      lotCheckedCost: 0,
      transferCount: 0,
      transferQty: 0,
      transferReceived: 0,
      transferValue: 0,
      transferCost: 0,
      transferReceivedValue: 0,
      transferReceivedCost: 0,
      totalValue: 0,
      totalCost: 0,
      _lotIds: new Set(),
      _transferIds: new Set()
    };
    operatorRows.set(id, current);
    return current;
  };

  const qtyByProduct = new Map();
  const checkedByProduct = new Map();
  const checkedProductIds = new Set();
  const rzKeys = new Set();
  for (const item of rzItems) {
    qtyByProduct.set(item.productId, Number(qtyByProduct.get(item.productId) || 0) + Number(item.qtdEsperada || 0));
    checkedByProduct.set(item.productId, Number(checkedByProduct.get(item.productId) || 0) + Number(item.qtdConferida || 0));
    if (Number(item.qtdConferida || 0) > 0) checkedProductIds.add(item.productId);
    rzKeys.add(`${item.lotId}\u0000${item.codigoRz}`);
  }

  const conferenceProducts = allProducts.filter((product) => products.includes(product) || checkedProductIds.has(product.id));
  const scanCredits = operationalScanCreditsByProduct(db, userId, range, allProducts);
  let lotQty = 0;
  let lotCheckedQty = 0;
  let lotValue = 0;
  let lotCost = 0;
  let lotCheckedValue = 0;
  let lotCheckedCost = 0;
  for (const product of conferenceProducts) {
    const qty = Number(qtyByProduct.get(product.id) || product.qtdTotal || 0);
    const checked = Number(checkedByProduct.get(product.id) || 0);
    const value = roundMoney(qty * Number(product.valorUnit || 0));
    const cost = roundMoney(qty * Number(product.precoCusto || 0));
    const checkedValue = roundMoney(Math.min(qty, checked) * Number(product.valorUnit || 0));
    const checkedCost = roundMoney(Math.min(qty, checked) * Number(product.precoCusto || 0));
    lotQty += qty;
    lotCheckedQty += checked;
    lotValue += value;
    lotCost += cost;
    lotCheckedValue += checkedValue;
    lotCheckedCost += checkedCost;

    const row = operatorFor(product.operatorUserId || product.createdByUserId || userId);
    row._lotIds.add(product.lotId);
    row.lotSkus += 1;
    row.lotQty += qty;
    row.lotValue = roundMoney(row.lotValue + value);
    row.lotCost = roundMoney(row.lotCost + cost);
    if (operatorActivityLocalDay(product.createdAt) === todayLocalDay) {
      row.todayLotSkus += 1;
      row.todayLotQty += qty;
      row.todayLotValue = roundMoney(row.todayLotValue + value);
      row.todayLotCost = roundMoney(row.todayLotCost + cost);
    }
    // Produto sem operador (planilha importada) caia todo na conta principal: o bipado vai para quem bipou,
    // pelos scan_ml do periodo, limitado ao conferido do produto. O resto continua com o dono do produto.
    let ownerCheckedUnits = Math.min(qty, checked);
    if ((product.operatorUserId || product.createdByUserId || userId) === userId && ownerCheckedUnits > 0) {
      for (const [scannerId, units] of scanCredits.get(product.id) || []) {
        if (!ownerCheckedUnits) break;
        const take = Math.min(units, ownerCheckedUnits);
        ownerCheckedUnits -= take;
        const scannerRow = operatorFor(scannerId);
        scannerRow.lotCheckedQty += take;
        scannerRow.lotCheckedValue = roundMoney(scannerRow.lotCheckedValue + take * Number(product.valorUnit || 0));
        scannerRow.lotCheckedCost = roundMoney(scannerRow.lotCheckedCost + take * Number(product.precoCusto || 0));
      }
    }
    row.lotCheckedQty += ownerCheckedUnits;
    row.lotCheckedValue = roundMoney(row.lotCheckedValue + ownerCheckedUnits * Number(product.valorUnit || 0));
    row.lotCheckedCost = roundMoney(row.lotCheckedCost + ownerCheckedUnits * Number(product.precoCusto || 0));
  }

  const statusCounts = {};
  for (const transfer of transfers) {
    statusCounts[transfer.status || "open"] = Number(statusCounts[transfer.status || "open"] || 0) + 1;
    const row = operatorFor(transfer.createdByUserId || userId);
    row._transferIds.add(transfer.id);
  }

  let transferQty = 0;
  let transferReceived = 0;
  let transferValue = 0;
  let transferCost = 0;
  let transferReceivedValue = 0;
  let transferReceivedCost = 0;
  const transfersById = new Map(transfers.map((transfer) => [transfer.id, transfer]));
  const commercialTransferLotIds = new Set(transfers.filter((transfer) => isCommercialStoreTransferDestination(transfer.depositoDestino)).map((transfer) => transfer.id));
  let commercialTransferQty = 0;
  let commercialTransferReceived = 0;
  let commercialTransferValue = 0;
  let commercialTransferCost = 0;
  let commercialTransferReceivedValue = 0;
  let commercialTransferReceivedCost = 0;
  const transferDestinationRows = new Map();
  const materialDestinationRows = new Map();
  for (const transfer of transfers) {
    const destination = String(transfer.depositoDestino || "Sem destino").trim() || "Sem destino";
    const key = normalizeText(destination);
    const row = transferDestinationRows.get(key) || {
      destination,
      total: 0,
      quantity: 0,
      received: 0,
      pending: 0,
      value: 0,
      cost: 0,
      receivedValue: 0,
      receivedCost: 0
    };
    row.total += 1;
    transferDestinationRows.set(key, row);
    const materialRow = materialDestinationRows.get(key) || {
      destination,
      transfers: 0,
      triageOnly: 0,
      quantity: 0,
      value: 0,
      cost: 0,
      received: 0,
      pending: 0,
      receivedValue: 0,
      receivedCost: 0
    };
    materialRow.transfers += 1;
    materialDestinationRows.set(key, materialRow);
  }
  const plannedQtyByTransfer = new Map();
  for (const item of transferItems) {
    plannedQtyByTransfer.set(item.transferLotId, Number(plannedQtyByTransfer.get(item.transferLotId) || 0) + Number(item.quantidade || 0));
  }
  for (const item of transferItems) {
    const product = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
    const unitValue = Number(product?.valorUnit || 0);
    const unitCost = Number(product?.precoCusto || 0);
    const qty = Number(item.quantidade || 0);
    const transfer = transfersById.get(item.transferLotId);
    const plannedForTransfer = Number(plannedQtyByTransfer.get(item.transferLotId) || 0);
    const hasManualTotal = transfer?.receivedTotal !== null && transfer?.receivedTotal !== undefined;
    const received = hasManualTotal && plannedForTransfer > 0
      ? qty * (Number(transfer.receivedTotal || 0) / plannedForTransfer)
      : Number(item.quantidadeConferida || 0);
    const value = roundMoney(qty * unitValue);
    const cost = roundMoney(qty * unitCost);
    const receivedValue = roundMoney(Math.min(qty, received) * unitValue);
    const receivedCost = roundMoney(Math.min(qty, received) * unitCost);
    transferQty += qty;
    transferReceived += received;
    transferValue += value;
    transferCost += cost;
    transferReceivedValue += receivedValue;
    transferReceivedCost += receivedCost;
    if (commercialTransferLotIds.has(item.transferLotId)) {
      commercialTransferQty += qty;
      commercialTransferReceived += received;
      commercialTransferValue = roundMoney(commercialTransferValue + value);
      commercialTransferCost = roundMoney(commercialTransferCost + cost);
      commercialTransferReceivedValue = roundMoney(commercialTransferReceivedValue + receivedValue);
      commercialTransferReceivedCost = roundMoney(commercialTransferReceivedCost + receivedCost);
    }
    const destinationKey = normalizeText(transfer?.depositoDestino || "Sem destino");
    const destinationRow = transferDestinationRows.get(destinationKey);
    if (destinationRow) {
      destinationRow.quantity += qty;
      destinationRow.received += received;
      destinationRow.value = roundMoney(destinationRow.value + value);
      destinationRow.cost = roundMoney(destinationRow.cost + cost);
      destinationRow.receivedValue = roundMoney(destinationRow.receivedValue + receivedValue);
      destinationRow.receivedCost = roundMoney(destinationRow.receivedCost + receivedCost);
      destinationRow.pending = Math.max(0, destinationRow.quantity - destinationRow.received);
    }
    const materialRow = materialDestinationRows.get(destinationKey);
    if (materialRow) {
      materialRow.quantity += qty;
      materialRow.received += received;
      materialRow.value = roundMoney(materialRow.value + value);
      materialRow.cost = roundMoney(materialRow.cost + cost);
      materialRow.receivedValue = roundMoney(materialRow.receivedValue + receivedValue);
      materialRow.receivedCost = roundMoney(materialRow.receivedCost + receivedCost);
      materialRow.pending = Math.max(0, materialRow.quantity - materialRow.received);
    }
    const row = operatorFor(transfer?.createdByUserId || userId);
    row.transferQty += qty;
    row.transferReceived += received;
    row.transferValue = roundMoney(row.transferValue + value);
    row.transferCost = roundMoney(row.transferCost + cost);
    row.transferReceivedValue = roundMoney(row.transferReceivedValue + receivedValue);
    row.transferReceivedCost = roundMoney(row.transferReceivedCost + receivedCost);
  }

  const triageDestinationRows = new Map();
  const triageDiagnosisConditionRows = new Map();
  let triageValue = 0;
  let triageCost = 0;
  let triageDiagnosedValue = 0;
  let triageDiagnosedCost = 0;
  let triageDiagnosed = 0;
  for (const item of triageItems) {
    const product = findTriageStatsProduct(allProducts, allLotIds, item);
    const value = triageStatMoney(product?.valorUnit, item.valorUnit, findPreviousTriageItemPrice(triageItems, item));
    const cost = triageStatMoney(product?.precoCusto, item.precoCusto);
    const destination = String(item.destination || "").trim().toUpperCase() || TRIAGE_PENDING_DESTINATION_LABEL;
    const row = triageDestinationRows.get(destination) || { destination, total: 0, totalValue: 0, totalCost: 0 };
    row.total += 1;
    row.totalValue = roundMoney(row.totalValue + value);
    row.totalCost = roundMoney(row.totalCost + cost);
    triageDestinationRows.set(destination, row);
    if (!transferredTriageItemIds.has(item.id) && item.destination) {
      const materialDestination = destinationLabelForStats(item.destination);
      const materialKey = normalizeText(materialDestination);
      const materialRow = materialDestinationRows.get(materialKey) || {
        destination: materialDestination,
        transfers: 0,
        triageOnly: 0,
        quantity: 0,
        value: 0,
        cost: 0,
        received: 0,
        pending: 0,
        receivedValue: 0,
        receivedCost: 0
      };
      materialRow.triageOnly += 1;
      materialRow.quantity += 1;
      materialRow.pending += 1;
      materialRow.value = roundMoney(materialRow.value + value);
      materialRow.cost = roundMoney(materialRow.cost + cost);
      materialDestinationRows.set(materialKey, materialRow);
    }
    if (item.diagnosisCondition) {
      const condition = String(item.diagnosisCondition).trim().toUpperCase();
      const conditionRow = triageDiagnosisConditionRows.get(condition) || { condition, total: 0, totalValue: 0, totalCost: 0 };
      conditionRow.total += 1;
      conditionRow.totalValue = roundMoney(conditionRow.totalValue + value);
      conditionRow.totalCost = roundMoney(conditionRow.totalCost + cost);
      triageDiagnosisConditionRows.set(condition, conditionRow);
    }
    triageValue = roundMoney(triageValue + value);
    triageCost = roundMoney(triageCost + cost);
    if (isTriageItemCompleted(item, transferredTriageItemIds)) {
      triageDiagnosed += 1;
      triageDiagnosedValue = roundMoney(triageDiagnosedValue + value);
      triageDiagnosedCost = roundMoney(triageDiagnosedCost + cost);
    }

    const operatorRow = operatorFor(item.operatorUserId || item.createdByUserId || userId);
    operatorRow.triageCount = Number(operatorRow.triageCount || 0) + 1;
    operatorRow.triageValue = roundMoney(Number(operatorRow.triageValue || 0) + value);
    operatorRow.triageCost = roundMoney(Number(operatorRow.triageCost || 0) + cost);
  }

  const operatorStats = [...operatorRows.values()].map((row) => {
    row.lotCount = row._lotIds.size;
    row.transferCount = row._transferIds.size;
    row.triageCount = Number(row.triageCount || 0);
    row.triageValue = roundMoney(Number(row.triageValue || 0));
    row.triageCost = roundMoney(Number(row.triageCost || 0));
    row.totalValue = roundMoney(Number(row.lotCheckedValue || 0) + Number(row.transferReceivedValue || 0) + Number(row.triageValue || 0));
    row.totalCost = roundMoney(Number(row.lotCheckedCost || 0) + Number(row.transferReceivedCost || 0) + Number(row.triageCost || 0));
    delete row._lotIds;
    delete row._transferIds;
    return row;
  }).sort((a, b) => b.totalValue - a.totalValue || b.transferReceivedValue - a.transferReceivedValue || a.name.localeCompare(b.name));

  const recentTransfers = transfers
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .map((transfer) => {
      const items = transferItems.filter((item) => item.transferLotId === transfer.id);
      const planned = items.reduce((sum, item) => sum + Number(item.quantidade || 0), 0);
      const hasManualTotal = transfer.receivedTotal !== null && transfer.receivedTotal !== undefined;
      const received = hasManualTotal ? Number(transfer.receivedTotal || 0) : items.reduce((sum, item) => sum + Number(item.quantidadeConferida || 0), 0);
      const value = items.reduce((sum, item) => {
        const product = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
        return sum + Number(item.quantidade || 0) * Number(product?.valorUnit || 0);
      }, 0);
      const cost = items.reduce((sum, item) => {
        const product = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
        return sum + Number(item.quantidade || 0) * Number(product?.precoCusto || 0);
      }, 0);
      const receivedValue = items.reduce((sum, item) => {
        const product = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
        const qty = Number(item.quantidade || 0);
        const receivedQty = hasManualTotal && planned > 0 ? qty * (received / planned) : Number(item.quantidadeConferida || 0);
        return sum + Math.min(qty, receivedQty) * Number(product?.valorUnit || 0);
      }, 0);
      const receivedCost = items.reduce((sum, item) => {
        const product = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
        const qty = Number(item.quantidade || 0);
        const receivedQty = hasManualTotal && planned > 0 ? qty * (received / planned) : Number(item.quantidadeConferida || 0);
        return sum + Math.min(qty, receivedQty) * Number(product?.precoCusto || 0);
      }, 0);
      const user = userMap.get(transfer.createdByUserId || userId);
      return {
        id: transfer.id,
        name: transfer.name,
        status: transfer.status,
        depositoOrigem: transfer.depositoOrigem,
        depositoDestino: transfer.depositoDestino,
        planned,
        received,
        pending: Math.max(0, planned - received),
        value: roundMoney(value),
        cost: roundMoney(cost),
        receivedValue: roundMoney(receivedValue),
        receivedCost: roundMoney(receivedCost),
        createdAt: transfer.createdAt,
        operator: user ? publicDashboardUser(user) : null
      };
    })
    .filter((transfer) => Number(transfer.received || 0) > 0)
    .slice(0, 8);

  const recentLots = lots
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 8)
    .map((lot) => {
      const lotProducts = products.filter((product) => product.lotId === lot.id);
      const expected = lotProducts.reduce((sum, product) => sum + Number(qtyByProduct.get(product.id) || product.qtdTotal || 0), 0);
      const value = lotProducts.reduce((sum, product) => sum + Number(qtyByProduct.get(product.id) || product.qtdTotal || 0) * Number(product.valorUnit || 0), 0);
      const cost = lotProducts.reduce((sum, product) => sum + Number(qtyByProduct.get(product.id) || product.qtdTotal || 0) * Number(product.precoCusto || 0), 0);
      return {
        id: lot.id,
        name: lot.nomeArquivo,
        fornecedor: lot.fornecedor,
        skus: lotProducts.length,
        expected,
        value: roundMoney(value),
        cost: roundMoney(cost),
        createdAt: lot.createdAt
      };
    });

  const awaitingAcceptance = buildAwaitingAcceptanceStats(db, userId, {
    productsById,
    productsBySku,
    productsByCode
  });

  const triage = {
    total: triageItems.length,
    diagnosed: triageDiagnosed,
    pending: Math.max(0, triageItems.length - triageDiagnosed),
    value: roundMoney(triageValue),
    cost: roundMoney(triageCost),
    diagnosedValue: roundMoney(triageDiagnosedValue),
    diagnosedCost: roundMoney(triageDiagnosedCost),
    destinations: [...triageDestinationRows.values()]
      .sort((a, b) => b.totalValue - a.totalValue || b.total - a.total || a.destination.localeCompare(b.destination))
      .slice(0, 6),
    diagnosisConditions: [...triageDiagnosisConditionRows.values()]
      .sort((a, b) => b.totalValue - a.totalValue || b.total - a.total || a.condition.localeCompare(b.condition))
      .slice(0, 6)
  };
  const sectors = [
    {
      key: "conference",
      name: "Conferencia",
      quantity: lotQty,
      completed: lotCheckedQty,
      value: roundMoney(lotCheckedValue),
      cost: roundMoney(lotCheckedCost),
      pending: Math.max(0, lotQty - lotCheckedQty)
    },
    {
      key: "transfer",
      name: "Transferencias",
      quantity: transferQty,
      completed: transferReceived,
      value: roundMoney(transferReceivedValue),
      cost: roundMoney(transferReceivedCost),
      pending: Math.max(0, transferQty - transferReceived)
    },
    {
      key: "triage",
      name: "Triagem",
      quantity: triageItems.length,
      completed: triageDiagnosed,
      value: roundMoney(triageDiagnosedValue),
      cost: roundMoney(triageDiagnosedCost),
      pending: Math.max(0, triageItems.length - triageDiagnosed)
    }
  ];

  const overview = buildDashboardOverview({
    db,
    userId,
    period,
    range,
    userMap,
    lookups: { productsById, productsBySku, productsByCode },
    conference: { quantity: lotQty, checked: lotCheckedQty, value: lotCheckedValue },
    transfers,
    transferItems,
    triageItems,
    triageDestinationRows,
    transferredTriageItemIds,
    awaitingAcceptance,
    divergenceReports: reports.length
  });

  return {
    generatedAt: new Date().toISOString(),
    overview,
    period: {
      startDate: period.startDate || "",
      endDate: period.endDate || "",
      days: periodDays,
      isPeriod: periodDays > 1
    },
    lots: {
      total: lots.length,
      skus: products.length,
      remessas: rzKeys.size,
      quantity: lotQty,
      checkedQuantity: lotCheckedQty,
      value: roundMoney(lotValue),
      cost: roundMoney(lotCost),
      checkedValue: roundMoney(lotCheckedValue),
      checkedCost: roundMoney(lotCheckedCost)
    },
    transfers: {
      total: transfers.length,
      items: transferItems.length,
      quantity: transferQty,
      received: transferReceived,
      pending: Math.max(0, transferQty - transferReceived),
      value: roundMoney(transferValue),
      cost: roundMoney(transferCost),
      receivedValue: roundMoney(transferReceivedValue),
      receivedCost: roundMoney(transferReceivedCost),
      commercialStore: {
        total: commercialTransferLotIds.size,
        quantity: commercialTransferQty,
        received: commercialTransferReceived,
        pending: Math.max(0, commercialTransferQty - commercialTransferReceived),
        value: roundMoney(commercialTransferValue),
        cost: roundMoney(commercialTransferCost),
        receivedValue: roundMoney(commercialTransferReceivedValue),
        receivedCost: roundMoney(commercialTransferReceivedCost)
      },
      destinations: [...transferDestinationRows.values()]
        .map((row) => ({ ...row, pending: Math.max(0, Number(row.quantity || 0) - Number(row.received || 0)) }))
        .sort((a, b) => b.value - a.value || b.quantity - a.quantity || a.destination.localeCompare(b.destination)),
      divergenceReports: reports.length,
      statusCounts,
      awaitingAcceptance
    },
    triage,
    sectors,
    operators: operatorStats,
    recentLots,
    recentTransfers,
    materialDestinations: [...materialDestinationRows.values()]
      .sort((a, b) => b.value - a.value || b.quantity - a.quantity || a.destination.localeCompare(b.destination))
  };
}

const TRIAGE_PENDING_DESTINATION_LABEL = "AGUARDANDO TRIAGEM";
const AWAITING_ACCEPTANCE_STATUS = "waiting_store";
const AWAITING_ACCEPTANCE_STALE_DAYS = 7;

// Agrupamentos liberados que o estoque de destino ainda nao confirmou.
// Nao usa o filtro de periodo: e uma fila acumulada, o que importa e o que esta parado hoje.
function buildAwaitingAcceptanceStats(db, userId, lookups = {}, now = new Date()) {
  const { productsById = new Map(), productsBySku = new Map(), productsByCode = new Map() } = lookups;
  const triageById = new Map((db.triageItems || []).filter((item) => item.userId === userId).map((item) => [item.id, item]));
  const waiting = (db.transferLots || []).filter((lot) => lot.userId === userId && lot.status === AWAITING_ACCEPTANCE_STATUS);
  const waitingIds = new Set(waiting.map((lot) => lot.id));
  const itemsByLot = new Map();
  for (const item of db.transferItems || []) {
    if (!waitingIds.has(item.transferLotId)) continue;
    const list = itemsByLot.get(item.transferLotId) || [];
    list.push(item);
    itemsByLot.set(item.transferLotId, list);
  }
  const staleLimit = now.getTime() - AWAITING_ACCEPTANCE_STALE_DAYS * 86400000;
  const destinations = new Map();
  let quantity = 0;
  let value = 0;
  let cost = 0;
  let stale = 0;
  let oldestCreatedAt = null;
  for (const lot of waiting) {
    let lotQty = 0;
    let lotValue = 0;
    let lotCost = 0;
    for (const item of itemsByLot.get(lot.id) || []) {
      const product = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
      const triageItem = item.triageItemId ? triageById.get(item.triageItemId) : null;
      const qty = Number(item.quantidade || 0);
      lotQty += qty;
      lotValue += qty * Number(product?.valorUnit || triageItem?.valorUnit || 0);
      lotCost += qty * Number(product?.precoCusto || triageItem?.precoCusto || 0);
    }
    quantity += lotQty;
    value += lotValue;
    cost += lotCost;
    const createdTime = new Date(lot.createdAt || "").getTime();
    if (Number.isFinite(createdTime)) {
      if (createdTime < staleLimit) stale += 1;
      if (!oldestCreatedAt || createdTime < new Date(oldestCreatedAt).getTime()) oldestCreatedAt = lot.createdAt;
    }
    const destination = String(lot.depositoDestino || "Sem destino").trim() || "Sem destino";
    const key = normalizeText(destination);
    const row = destinations.get(key) || { destination, total: 0, quantity: 0, value: 0, cost: 0, fromTriage: 0, oldestCreatedAt: null };
    row.total += 1;
    if (lot.createdAt && (!row.oldestCreatedAt || String(lot.createdAt) < String(row.oldestCreatedAt))) row.oldestCreatedAt = lot.createdAt;
    row.quantity += lotQty;
    row.value = roundMoney(row.value + lotValue);
    row.cost = roundMoney(row.cost + lotCost);
    if (lot.source === "triage") row.fromTriage += 1;
    destinations.set(key, row);
  }
  return {
    total: waiting.length,
    quantity,
    value: roundMoney(value),
    cost: roundMoney(cost),
    stale,
    staleDays: AWAITING_ACCEPTANCE_STALE_DAYS,
    oldestCreatedAt,
    destinations: [...destinations.values()].sort((a, b) => b.total - a.total || a.destination.localeCompare(b.destination))
  };
}

const DASHBOARD_STORE_DEPOSIT = "SOLDIM MATRIZ";
const DASHBOARD_TIME_ZONE = "America/Sao_Paulo";
const DASHBOARD_CHART_MAX_DAYS = 31;
const DASHBOARD_NON_SALEABLE_DESTINATIONS = new Set(["RMA", "AGUARDANDO TRIAGEM"]);
const DASHBOARD_TEAM_STAGES = [
  { key: "conference", label: "Conferência", actions: ["scan_ml", "create_manual_product", "create_external_excess"] },
  { key: "transfer", label: "Transferência", actions: ["scan_transfer", "confirm_transfer_total"] },
  { key: "triage", label: "Triagem", actions: ["triage_diagnosis"] }
];
const DASHBOARD_TEAM_ACTIONS = DASHBOARD_TEAM_STAGES.flatMap((stage) => stage.actions);

// Uma peca = um evento contado, para quem fez:
// - cadastro manual sem planilha ja vem com o scan_ml (status cadastro_manual): o create nao conta de novo;
// - bipagem da conferencia que falhou (codigo desconhecido, so no historico, outra RZ) nao e peca;
//   a peca entra no cadastro que vem depois. Eventos antigos sem status seguem contando como antes;
// - excedente pelo historico so conta quando gravado com status (eventos novos): nos antigos a peca ja
//   estava contada na bipagem que falhou.
const FAILED_SCAN_STATUSES = ["desconhecido", "historico", "outro_rz"];
const DASHBOARD_TEAM_ACTIVITY_SQL = `
  and not (action = 'create_manual_product' and coalesce(metadata->>'source', '') = 'diverse_lot')
  and not (action = 'scan_ml' and coalesce(metadata->>'status', '') in ('desconhecido', 'historico', 'outro_rz'))
  and not (action = 'create_external_excess' and metadata->>'status' is null)
`;

// Quem bipou cada produto no periodo: Map(productId -> [[operatorId, unidades], ...]), do maior para o menor.
// A bipagem da conferencia so grava o codigo; o lote vem junto, entao o codigo e procurado dentro do lote.
function operationalScanCreditsByProduct(db, userId, range, products = []) {
  const byId = new Map(products.map((product) => [product.id, product]));
  const byLotCode = new Map();
  for (const product of products) {
    for (const code of [product.codigoMl, product.sku]) {
      const key = `${product.lotId}\u0000${normalizeCode(code)}`;
      if (normalizeCode(code) && !byLotCode.has(key)) byLotCode.set(key, product);
    }
  }
  const rows = db.operatorScanCounts || (db.operatorActivities || [])
    .filter((activity) => activity.ownerUserId === userId && activity.action === "scan_ml" && isCountedTeamActivity(activity) && isOperatorActivityInRange(activity, range))
    .map((activity) => ({
      operatorUserId: activity.operatorUserId,
      lotId: activity.metadata?.lotId || "",
      productId: activity.metadata?.productId || "",
      codigo: activity.metadata?.codigoMl || "",
      total: 1
    }));
  const credits = new Map();
  for (const row of rows) {
    if (!row.operatorUserId || row.operatorUserId === userId) continue;
    const product = byId.get(row.productId) || byLotCode.get(`${row.lotId}\u0000${normalizeCode(row.codigo)}`);
    if (!product) continue;
    const perOperator = credits.get(product.id) || new Map();
    perOperator.set(row.operatorUserId, Number(perOperator.get(row.operatorUserId) || 0) + Number(row.total || 0));
    credits.set(product.id, perOperator);
  }
  return new Map([...credits].map(([productId, perOperator]) => [
    productId,
    [...perOperator].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
  ]));
}

function isCountedTeamActivity(activity = {}) {
  const metadata = activity.metadata || {};
  if (activity.action === "create_manual_product" && metadata.source === "diverse_lot") return false;
  if (activity.action === "scan_ml" && FAILED_SCAN_STATUSES.includes(metadata.status)) return false;
  if (activity.action === "create_external_excess" && !metadata.status) return false;
  return true;
}

function dashboardLocalDay(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: DASHBOARD_TIME_ZONE }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

function dashboardDayList(startDay, endDay) {
  const days = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay) || !/^\d{4}-\d{2}-\d{2}$/.test(endDay) || startDay > endDay) return days;
  const cursor = new Date(`${startDay}T12:00:00Z`);
  const end = new Date(`${endDay}T12:00:00Z`);
  while (cursor <= end && days.length < 400) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

function isDashboardBusinessDay(day) {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

function dashboardMonthBusinessDays(today) {
  const month = today.slice(0, 7);
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const days = dashboardDayList(`${month}-01`, `${month}-${String(lastDay).padStart(2, "0")}`).filter(isDashboardBusinessDay);
  return {
    month,
    total: days.length,
    elapsed: days.filter((day) => day <= today).length,
    remaining: days.filter((day) => day > today).length
  };
}

// Visao do administrador: ritmo por etapa, fluxo, alertas, envio para a loja, destinos e equipe.
function buildDashboardOverview(input) {
  const {
    db,
    userId,
    period = {},
    range = {},
    userMap = new Map(),
    lookups = {},
    conference = {},
    transfers = [],
    transferItems = [],
    triageItems = [],
    triageDestinationRows = new Map(),
    transferredTriageItemIds = new Set(),
    awaitingAcceptance = {},
    divergenceReports = 0,
    now = new Date()
  } = input;
  const { productsById = new Map(), productsBySku = new Map(), productsByCode = new Map() } = lookups;
  const today = dashboardLocalDay(now);
  const startDay = /^\d{4}-\d{2}-\d{2}$/.test(String(period.startDate || "")) ? String(period.startDate) : "";
  const endDayRaw = /^\d{4}-\d{2}-\d{2}$/.test(String(period.endDate || "")) ? String(period.endDate) : today;
  const endDay = endDayRaw > today ? today : endDayRaw;
  const periodDays = startDay ? dashboardDayList(startDay, endDay) : [];
  const businessDays = periodDays.filter(isDashboardBusinessDay).length || (periodDays.length ? 1 : 0);
  const perDay = (total) => (businessDays ? Number(total || 0) / businessDays : null);
  const month = dashboardMonthBusinessDays(today);
  const storeKey = normalizeText(DASHBOARD_STORE_DEPOSIT);
  const triageById = new Map((db.triageItems || []).filter((item) => item.userId === userId).map((item) => [item.id, item]));
  const unitPrice = (item) => {
    const product = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
    const triageItem = item.triageItemId ? triageById.get(item.triageItemId) : null;
    return { value: Number(product?.valorUnit || triageItem?.valorUnit || 0), cost: Number(product?.precoCusto || triageItem?.precoCusto || 0) };
  };

  // Transferencias e envio para a loja no periodo
  const transfersById = new Map(transfers.map((transfer) => [transfer.id, transfer]));
  let transferUnits = 0;
  let storeUnits = 0;
  let storeDirectUnits = 0;
  let storeValue = 0;
  const storeDaily = new Map();
  for (const item of transferItems) {
    const transfer = transfersById.get(item.transferLotId);
    if (!transfer) continue;
    const qty = Number(item.quantidade || 0);
    transferUnits += qty;
    if (normalizeText(transfer.depositoDestino) !== storeKey) continue;
    const price = unitPrice(item);
    storeUnits += qty;
    storeValue += qty * price.value;
    if (transfer.source !== "triage") storeDirectUnits += qty;
    const day = dashboardLocalDay(transfer.createdAt);
    const row = storeDaily.get(day) || { quantity: 0, value: 0 };
    row.quantity += qty;
    row.value += qty * price.value;
    storeDaily.set(day, row);
  }
  const storeReceived = (db.transferLots || [])
    .filter((lot) => lot.userId === userId && normalizeText(lot.depositoDestino) === storeKey && lot.receivedAt && isOperationalDashboardDateInRange(lot.receivedAt, range))
    .reduce((sum, lot) => sum + Number(lot.receivedTotal || 0), 0);
  const chartStart = (() => {
    const first = startDay || [...storeDaily.keys()].filter(Boolean).sort()[0] || today;
    const days = dashboardDayList(first, endDay);
    return days.length > DASHBOARD_CHART_MAX_DAYS ? days[days.length - DASHBOARD_CHART_MAX_DAYS] : first;
  })();
  const storeSeries = dashboardDayList(chartStart, endDay)
    .filter((day) => isDashboardBusinessDay(day) || storeDaily.has(day))
    .map((day) => ({ day, quantity: storeDaily.get(day)?.quantity || 0, value: roundMoney(storeDaily.get(day)?.value || 0) }));

  // Fila da triagem (todas as datas)
  const allTriage = (db.triageItems || []).filter((item) => item.userId === userId);
  const triageQueue = allTriage.filter((item) => !isTriageItemCompleted(item, transferredTriageItemIds));
  const triageQueueValue = triageQueue.reduce((sum, item) => sum + Number(item.valorUnit || 0), 0);
  const triageDiagnosed = triageItems.filter((item) => isTriageItemCompleted(item, transferredTriageItemIds)).length;

  const awaitingDestinations = awaitingAcceptance.destinations || [];
  const storeAwaiting = awaitingDestinations.find((row) => normalizeText(row.destination) === storeKey) || { total: 0, quantity: 0, value: 0, oldestCreatedAt: null };

  const monthProjection = (rate) => (rate === null ? null : Math.round(rate * month.total));
  const queueDays = (queue, rate) => (rate && queue > 0 ? Math.ceil(queue / rate) : null);
  const conferenceQueue = Math.max(0, Number(conference.quantity || 0) - Number(conference.checked || 0));
  const stages = [
    {
      key: "conference",
      name: "Conferência",
      unit: "unidades",
      total: Number(conference.checked || 0),
      perDay: perDay(conference.checked),
      queueLabel: "Na fila",
      queue: conferenceQueue,
      queueDays: queueDays(conferenceQueue, perDay(conference.checked)),
      monthProjection: monthProjection(perDay(conference.checked))
    },
    {
      key: "transfer",
      name: "Transferência",
      unit: "unidades",
      total: transferUnits,
      perDay: perDay(transferUnits),
      queueLabel: "Aguardando aceite",
      queue: Number(awaitingAcceptance.quantity || 0),
      queueDays: null,
      monthProjection: monthProjection(perDay(transferUnits))
    },
    {
      key: "triage",
      name: "Triagem",
      unit: "itens",
      total: triageDiagnosed,
      perDay: perDay(triageDiagnosed),
      queueLabel: "Aguardando",
      queue: triageQueue.length,
      queueDays: queueDays(triageQueue.length, perDay(triageDiagnosed)),
      monthProjection: monthProjection(perDay(triageDiagnosed))
    },
    {
      key: "store",
      name: "Envio para loja",
      unit: "unidades",
      total: storeUnits,
      perDay: perDay(storeUnits),
      queueLabel: "Sem conferência da loja",
      queue: Number(storeAwaiting.total || 0),
      queueUnit: "agrup.",
      queueDays: null,
      monthProjection: monthProjection(perDay(storeUnits))
    }
  ];

  // Destinos da triagem: vendavel x RMA x fila
  const destinations = [...triageDestinationRows.values()]
    .map((row) => ({ destination: row.destination, total: row.total, value: roundMoney(row.totalValue), cost: roundMoney(row.totalCost), saleable: !DASHBOARD_NON_SALEABLE_DESTINATIONS.has(row.destination) }))
    .sort((a, b) => Number(b.saleable) - Number(a.saleable) || b.value - a.value || b.total - a.total);
  const saleableValue = destinations.filter((row) => row.saleable).reduce((sum, row) => sum + row.value, 0);
  const rmaRow = destinations.find((row) => row.destination === "RMA") || { total: 0, value: 0 };
  const pendingRow = destinations.find((row) => row.destination === "AGUARDANDO TRIAGEM") || { total: 0, value: 0 };
  const triageTotal = triageItems.length;

  // Alertas que pedem decisao, ordenados pelo valor em risco
  const alerts = [];
  const shortDate = (value) => {
    const day = dashboardLocalDay(value);
    return day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : "";
  };
  const diagnosedTotal = destinations.filter((row) => row.destination !== "AGUARDANDO TRIAGEM").reduce((sum, row) => sum + row.total, 0);
  if (rmaRow.total && diagnosedTotal) {
    const share = Math.round((rmaRow.total / diagnosedTotal) * 100);
    // RMA nao fica parado: segue em bag para venda direta em lote, por valor menor.
    if (share >= 20) alerts.push({ key: "rma_share", severity: "medium", value: rmaRow.value, title: `${share}% da triagem foi para RMA`, detail: `${rmaRow.total} itens, ${formatDashboardMoney(rmaRow.value)} em preço de venda seguem em bag para venda direta em lote, com valor menor.` });
  }
  if (storeAwaiting.total) {
    alerts.push({ key: "store_awaiting", severity: "high", value: storeAwaiting.value, title: `${storeAwaiting.total} envios à loja sem conferência`, detail: `A loja não confirmou o recebimento de ${storeAwaiting.quantity} unidades.${storeAwaiting.oldestCreatedAt ? ` O mais antigo é de ${shortDate(storeAwaiting.oldestCreatedAt)}.` : ""}` });
  }
  const triageAwaiting = awaitingDestinations.filter((row) => row.fromTriage > 0);
  const triageAwaitingTotal = triageAwaiting.reduce((sum, row) => sum + row.fromTriage, 0);
  if (triageAwaitingTotal) {
    const value = triageAwaiting.reduce((sum, row) => sum + (row.total ? (row.value * row.fromTriage) / row.total : 0), 0);
    alerts.push({ key: "triage_awaiting", severity: "high", value, title: `${triageAwaitingTotal} transferências da triagem aguardando aceite`, detail: triageAwaiting.map((row) => `${row.destination} ${row.fromTriage}`).join(", ") + "." });
  }
  const topSaleable = destinations.filter((row) => row.saleable).sort((a, b) => b.value - a.value)[0];
  const diagnosedValue = destinations.filter((row) => row.destination !== "AGUARDANDO TRIAGEM").reduce((sum, row) => sum + row.value, 0);
  if (topSaleable && diagnosedValue) {
    const share = Math.round((topSaleable.value / diagnosedValue) * 100);
    if (share >= 40) alerts.push({ key: "concentration", severity: "medium", value: topSaleable.value, title: `${share}% do valor triado foi para ${topSaleable.destination}`, detail: `${topSaleable.total} itens, ${formatDashboardMoney(topSaleable.value)}. Dependência de um canal.` });
  }
  if (triageQueue.length) {
    alerts.push({ key: "triage_queue", severity: "medium", value: triageQueueValue, title: `${triageQueue.length} itens aguardando triagem`, detail: `${formatDashboardMoney(triageQueueValue)} em preço de venda na fila do laboratório.` });
  }
  if (divergenceReports) {
    alerts.push({ key: "divergences", severity: "medium", value: 0, title: `${divergenceReports} divergências relatadas no período`, detail: "Conferir os agrupamentos com divergencia." });
  }
  alerts.sort((a, b) => (a.severity === b.severity ? b.value - a.value : a.severity === "high" ? -1 : 1));

  // Equipe: cada operador medido na etapa em que trabalhou
  const activityDaily = db.operatorActivityDaily || (db.operatorActivities || [])
    .filter((activity) => activity.ownerUserId === userId && DASHBOARD_TEAM_ACTIONS.includes(activity.action) && isCountedTeamActivity(activity) && isOperatorActivityInRange(activity, range))
    .map((activity) => ({ operatorUserId: activity.operatorUserId, action: activity.action, day: dashboardLocalDay(activity.createdAt), total: 1 }));
  const teamRows = new Map();
  for (const row of activityDaily) {
    const stage = DASHBOARD_TEAM_STAGES.find((item) => item.actions.includes(row.action));
    if (!stage) continue;
    const key = `${row.operatorUserId}\u0000${stage.key}`;
    const current = teamRows.get(key) || { operatorUserId: row.operatorUserId, stage: stage.key, stageLabel: stage.label, items: 0, days: new Set() };
    current.items += Number(row.total || 0);
    if (row.day) current.days.add(row.day);
    teamRows.set(key, current);
  }
  const team = [...teamRows.values()]
    .map((row) => {
      const user = userMap.get(row.operatorUserId);
      const days = row.days.size;
      return {
        operatorUserId: row.operatorUserId,
        name: user?.name || "Operador",
        operatorCode: user?.operatorCode || null,
        stage: row.stage,
        stageLabel: row.stageLabel,
        items: row.items,
        days,
        perDay: days ? row.items / days : 0
      };
    })
    .sort((a, b) => b.items - a.items);

  const shipments = buildDashboardShipments({ db, userId, transfers, transferItems, triageById, lookups });
  const shipmentDays = new Set(shipments.rows.map((row) => row.day).filter(Boolean));
  const shipmentChartStart = (() => {
    const first = startDay || [...shipmentDays].sort()[0] || today;
    const days = dashboardDayList(first, endDay);
    return days.length > DASHBOARD_CHART_MAX_DAYS ? days[days.length - DASHBOARD_CHART_MAX_DAYS] : first;
  })();
  shipments.days = dashboardDayList(shipmentChartStart, endDay).filter((day) => isDashboardBusinessDay(day) || shipmentDays.has(day));
  shipments.businessDays = businessDays;

  return {
    today,
    businessDays,
    month,
    storeDeposit: DASHBOARD_STORE_DEPOSIT,
    shipments,
    stages,
    flow: {
      conferred: Number(conference.checked || 0),
      conferredValue: roundMoney(Number(conference.value || 0)),
      storeDirect: storeDirectUnits,
      triageTotal,
      triageDiagnosed,
      triageQueue: triageQueue.length,
      destinations: destinations.map(({ destination, total, saleable }) => ({ destination, total, saleable }))
        .sort((a, b) => b.total - a.total)
    },
    alerts,
    store: {
      sent: storeUnits,
      sentValue: roundMoney(storeValue),
      received: storeReceived,
      perDay: perDay(storeUnits),
      series: storeSeries
    },
    destinations,
    destinationTotals: {
      saleableValue: roundMoney(saleableValue),
      rmaValue: roundMoney(rmaRow.value),
      pendingValue: roundMoney(pendingRow.value)
    },
    team
  };
}

const DASHBOARD_UNKNOWN_LOT_ID = "sem-lote";

// Envios do periodo agregados por lote de origem, destino e dia.
// Quantidade, valor de venda (varejo), custo e quanto o destino ja confirmou.
function buildDashboardShipments({ db, userId, transfers = [], transferItems = [], triageById = new Map(), lookups = {} }) {
  const { productsById = new Map(), productsBySku = new Map(), productsByCode = new Map() } = lookups;
  const lotInfo = new Map((db.lots || []).filter((lot) => lot.userId === userId).map((lot) => [lot.id, lot]));
  const transfersById = new Map(transfers.map((transfer) => [transfer.id, transfer]));
  const plannedByTransfer = new Map();
  for (const item of transferItems) {
    plannedByTransfer.set(item.transferLotId, Number(plannedByTransfer.get(item.transferLotId) || 0) + Number(item.quantidade || 0));
  }
  const findProduct = (item) => {
    const direct = productsById.get(item.productId) || productsBySku.get(normalizeCode(item.sku)) || productsByCode.get(normalizeCode(item.codigoMl));
    if (direct) return direct;
    const triageItem = item.triageItemId ? triageById.get(item.triageItemId) : null;
    if (!triageItem) return null;
    return productsBySku.get(normalizeCode(triageItem.sku))
      || productsByCode.get(normalizeCode(triageItem.productCode))
      || productsByCode.get(normalizeCode(triageItem.codigoBling2))
      || productsByCode.get(normalizeCode(triageItem.asin))
      || null;
  };
  const rows = new Map();
  const transferCounts = new Map();
  for (const item of transferItems) {
    const transfer = transfersById.get(item.transferLotId);
    if (!transfer) continue;
    const qty = Number(item.quantidade || 0);
    if (!qty) continue;
    const product = findProduct(item);
    const triageItem = item.triageItemId ? triageById.get(item.triageItemId) : null;
    const unitValue = Number(product?.valorUnit || triageItem?.valorUnit || 0);
    const unitCost = Number(product?.precoCusto || triageItem?.precoCusto || 0);
    const lotId = (item.sourceLotId && lotInfo.has(item.sourceLotId) ? item.sourceLotId : "") || (product?.lotId && lotInfo.has(product.lotId) ? product.lotId : "") || DASHBOARD_UNKNOWN_LOT_ID;
    const destination = String(transfer.depositoDestino || "Sem destino").trim() || "Sem destino";
    const planned = Number(plannedByTransfer.get(transfer.id) || 0);
    const hasManualTotal = transfer.receivedTotal !== null && transfer.receivedTotal !== undefined;
    const receivedRaw = hasManualTotal && planned > 0
      ? qty * (Number(transfer.receivedTotal || 0) / planned)
      : Number(item.quantidadeConferida || 0);
    const received = Math.min(qty, receivedRaw);
    const day = dashboardLocalDay(transfer.createdAt);
    const key = `${lotId}\u0000${destination}\u0000${day}`;
    const row = rows.get(key) || { lot: lotId, destination, day, quantity: 0, value: 0, cost: 0, received: 0 };
    row.quantity += qty;
    row.value += qty * unitValue;
    row.cost += qty * unitCost;
    row.received += received;
    rows.set(key, row);
    const countKey = `${lotId}\u0000${destination}`;
    const transfersForKey = transferCounts.get(countKey) || new Set();
    transfersForKey.add(transfer.id);
    transferCounts.set(countKey, transfersForKey);
  }
  const usedLots = new Set([...rows.values()].map((row) => row.lot));
  const lots = [...usedLots]
    .map((id) => {
      if (id === DASHBOARD_UNKNOWN_LOT_ID) return { id, name: "Sem lote identificado", fornecedor: "", createdAt: "" };
      const lot = lotInfo.get(id);
      return { id, name: lot?.nomeArquivo || "Lote", fornecedor: lot?.fornecedor || "", createdAt: lot?.createdAt || "" };
    })
    .sort((a, b) => (a.id === DASHBOARD_UNKNOWN_LOT_ID) - (b.id === DASHBOARD_UNKNOWN_LOT_ID) || String(b.createdAt).localeCompare(String(a.createdAt)));
  return {
    unknownLotId: DASHBOARD_UNKNOWN_LOT_ID,
    lots,
    rows: [...rows.values()].map((row) => ({
      ...row,
      value: roundMoney(row.value),
      cost: roundMoney(row.cost),
      received: Math.round(row.received * 100) / 100
    })),
    transfers: [...transferCounts.entries()].map(([key, ids]) => {
      const [lot, destination] = key.split("\u0000");
      return { lot, destination, total: ids.size, ids: [...ids] };
    })
  };
}

function formatDashboardMoney(value) {
  const number = Number(value || 0);
  if (Math.abs(number) >= 1000000) return `R$ ${(number / 1000000).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi`;
  if (Math.abs(number) >= 10000) return `R$ ${Math.round(number / 1000).toLocaleString("pt-BR")} mil`;
  return number.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function isOperationalDashboardDateInRange(value, range) {
  if (!range.startAt && !range.endAt) return true;
  return isWithinDateRange(value, range);
}

function operationalDashboardPeriodDays(period = {}) {
  const normalized = {
    startDate: String(period.startDate || "").trim(),
    endDate: String(period.endDate || "").trim()
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(normalized.endDate)) return 0;
  if (normalized.startDate > normalized.endDate) [normalized.startDate, normalized.endDate] = [normalized.endDate, normalized.startDate];
  const start = new Date(`${normalized.startDate}T00:00:00`);
  const end = new Date(`${normalized.endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  return Math.max(1, Math.round((end - start) / 86400000) + 1);
}

function isCommercialStoreTransferDestination(destination) {
  return new Set([
    "loja",
    "venda b2b",
    "venda direta",
    "bag venda direta",
    "soldim matriz"
  ]).has(normalizeText(destination));
}

function destinationLabelForStats(destination) {
  const value = String(destination || "").trim().toUpperCase();
  const labels = {
    ECOMMERCE: "Ecommerce",
    LOJA: "Loja",
    VENDA_DIRETA: "Venda Direta",
    RMA: "RMA"
  };
  return labels[value] || String(destination || "Sem destino").trim() || "Sem destino";
}

function publicDashboardUser(user) {
  return {
    id: user.id,
    name: user.name || "",
    email: user.email || "",
    operatorCode: user.operatorCode || null
  };
}

function buildTriageStatsFromRows(rows = [], { range = {}, now = new Date() } = {}) {
  const byOperator = new Map();
  const destinations = new Map();
  const diagnosisConditions = new Map();
  const transferDestinations = new Map();
  const grades = new Map();
  const lots = new Map();
  const daily = new Map();
  const pendingItems = [];
  const diagnosisHours = [];
  let totalValue = 0;
  let totalCost = 0;
  let diagnosedTotal = 0;
  let storeTransferTotal = 0;
  let storeTransferValue = 0;
  let storeTransferCost = 0;

  for (const row of rows) {
    const item = row.item || {};
    const salePrice = Number(row.salePrice || 0);
    const costPrice = Number(row.costPrice || 0);
    totalValue += salePrice;
    totalCost += costPrice;
    const completed = isTriageItemCompleted(item);
    const hours = completed ? triageDiagnosisHours(item) : null;
    if (completed) diagnosedTotal += 1;
    if (hours !== null) diagnosisHours.push(hours);
    if (!completed) pendingItems.push(row);
    const isRma = String(item.destination || "").trim().toUpperCase() === "RMA";

    const createdDay = operatorActivityLocalDay(item.createdAt);
    if (createdDay) {
      const dayStats = daily.get(createdDay) || emptyTriageDay(createdDay);
      dayStats.triaged += 1;
      dayStats.totalValue = roundMoney(dayStats.totalValue + salePrice);
      daily.set(createdDay, dayStats);
    }
    const diagnosedDay = completed ? operatorActivityLocalDay(item.diagnosedAt) : "";
    if (diagnosedDay) {
      const dayStats = daily.get(diagnosedDay) || emptyTriageDay(diagnosedDay);
      dayStats.diagnosed += 1;
      daily.set(diagnosedDay, dayStats);
    }

    const grade = String(item.gradeAvaliada || "").trim().toUpperCase();
    const gradeStats = grades.get(grade) || { grade, total: 0, totalValue: 0, totalCost: 0 };
    gradeStats.total += 1;
    gradeStats.totalValue = roundMoney(gradeStats.totalValue + salePrice);
    gradeStats.totalCost = roundMoney(gradeStats.totalCost + costPrice);
    grades.set(grade, gradeStats);

    const lotKey = row.lot?.id || "";
    const lotStats = lots.get(lotKey) || {
      lotId: lotKey,
      name: row.lot?.nomeArquivo || row.lot?.prefixoSku || "",
      total: 0,
      diagnosed: 0,
      pending: 0,
      rma: 0,
      totalValue: 0,
      totalCost: 0,
      diagnosisHoursTotal: 0,
      diagnosisHoursCount: 0
    };
    lotStats.total += 1;
    lotStats.totalValue = roundMoney(lotStats.totalValue + salePrice);
    lotStats.totalCost = roundMoney(lotStats.totalCost + costPrice);
    if (completed) lotStats.diagnosed += 1;
    else lotStats.pending += 1;
    if (isRma) lotStats.rma += 1;
    if (hours !== null) {
      lotStats.diagnosisHoursTotal += hours;
      lotStats.diagnosisHoursCount += 1;
    }
    lots.set(lotKey, lotStats);

    if (item.destination) {
      const destination = String(item.destination).trim().toUpperCase();
      const destinationStats = destinations.get(destination) || { destination, total: 0, totalValue: 0, totalCost: 0 };
      destinationStats.total += 1;
      destinationStats.totalValue = roundMoney(destinationStats.totalValue + salePrice);
      destinationStats.totalCost = roundMoney(destinationStats.totalCost + costPrice);
      destinations.set(destination, destinationStats);
    }
    if (item.diagnosisCondition) {
      const condition = String(item.diagnosisCondition).trim().toUpperCase();
      const conditionStats = diagnosisConditions.get(condition) || { condition, total: 0, totalValue: 0, totalCost: 0 };
      conditionStats.total += 1;
      conditionStats.totalValue = roundMoney(conditionStats.totalValue + salePrice);
      conditionStats.totalCost = roundMoney(conditionStats.totalCost + costPrice);
      diagnosisConditions.set(condition, conditionStats);
    }
    if (item.triageTransferDepositDestination) {
      const transferDestination = String(item.triageTransferDepositDestination).trim();
      const transferKey = normalizeText(transferDestination);
      const transferStats = transferDestinations.get(transferKey) || { destination: transferDestination, total: 0, totalValue: 0, totalCost: 0 };
      transferStats.total += 1;
      transferStats.totalValue = roundMoney(transferStats.totalValue + salePrice);
      transferStats.totalCost = roundMoney(transferStats.totalCost + costPrice);
      transferDestinations.set(transferKey, transferStats);
      if (transferKey === normalizeText("Loja")) {
        storeTransferTotal += 1;
        storeTransferValue = roundMoney(storeTransferValue + salePrice);
        storeTransferCost = roundMoney(storeTransferCost + costPrice);
      }
    }

    const user = row.user || null;
    const operatorId = user?.id || item.operatorUserId || item.createdByUserId || "sem-operador";
    const current = byOperator.get(operatorId) || {
      operatorId,
      name: user?.name || "Sem operador",
      email: user?.email || "",
      operatorCode: user?.operatorCode || null,
      total: 0,
      diagnosed: 0,
      pending: 0,
      totalValue: 0,
      totalCost: 0,
      diagnosisHoursTotal: 0,
      diagnosisHoursCount: 0
    };
    current.total += 1;
    current.totalValue = roundMoney(current.totalValue + salePrice);
    current.totalCost = roundMoney(current.totalCost + costPrice);
    if (completed) current.diagnosed += 1;
    else current.pending += 1;
    if (hours !== null) {
      current.diagnosisHoursTotal += hours;
      current.diagnosisHoursCount += 1;
    }
    byOperator.set(operatorId, current);
  }

  const destinationRows = [...destinations.values()]
    .sort((a, b) => b.total - a.total || a.destination.localeCompare(b.destination));
  const diagnosisConditionRows = [...diagnosisConditions.values()]
    .sort((a, b) => b.total - a.total || a.condition.localeCompare(b.condition));
  const transferDestinationRows = [...transferDestinations.values()]
    .sort((a, b) => b.totalValue - a.totalValue || b.total - a.total || a.destination.localeCompare(b.destination));

  return {
    total: rows.length,
    diagnosedTotal,
    pendingTotal: rows.length - diagnosedTotal,
    totalValue: roundMoney(totalValue),
    totalCost: roundMoney(totalCost),
    mainDestination: destinationRows[0] || null,
    destinations: destinationRows,
    diagnosisConditions: diagnosisConditionRows,
    transferDestinations: transferDestinationRows,
    storeTransfer: {
      total: storeTransferTotal,
      totalValue: roundMoney(storeTransferValue),
      totalCost: roundMoney(storeTransferCost)
    },
    diagnosisTime: {
      averageHours: averageHours(diagnosisHours),
      medianHours: medianHours(diagnosisHours),
      measured: diagnosisHours.length
    },
    oldestPending: pendingItems
      .sort((a, b) => String(a.item?.createdAt || "").localeCompare(String(b.item?.createdAt || "")))
      .slice(0, 8)
      .map((row) => ({
        code: row.item?.code || "",
        sku: row.product?.sku || row.item?.sku || "",
        descricao: row.item?.descricao || row.product?.descricao || "",
        lotName: row.lot?.nomeArquivo || "",
        operatorName: row.user?.name || row.user?.email || "",
        createdAt: row.item?.createdAt || null,
        ageHours: triageHoursBetween(row.item?.createdAt, now)
      })),
    daily: fillTriageDays(daily, range),
    grades: [...grades.values()].sort((a, b) => (a.grade ? 0 : 1) - (b.grade ? 0 : 1) || a.grade.localeCompare(b.grade)),
    lots: [...lots.values()]
      .map(finishTriageHoursStats)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
    operators: [...byOperator.values()]
      .map(finishTriageHoursStats)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  };
}

function triageStatsTotals(rows = []) {
  let diagnosedTotal = 0;
  let totalValue = 0;
  let totalCost = 0;
  const hours = [];
  for (const row of rows) {
    totalValue += Number(row.salePrice || 0);
    totalCost += Number(row.costPrice || 0);
    if (!isTriageItemCompleted(row.item || {})) continue;
    diagnosedTotal += 1;
    const value = triageDiagnosisHours(row.item || {});
    if (value !== null) hours.push(value);
  }
  return {
    total: rows.length,
    diagnosedTotal,
    totalValue: roundMoney(totalValue),
    totalCost: roundMoney(totalCost),
    averageDiagnosisHours: averageHours(hours)
  };
}

function normalizeTriageStatsLotIds(period = {}) {
  const raw = [period.lotIds, period.lotId].flat().flatMap((value) => String(value || "").split(","));
  return [...new Set(raw.map((value) => value.trim()).filter(Boolean))];
}

// Periodo anterior com o mesmo numero de dias; so existe quando inicio e fim foram informados.
function previousTriageStatsPeriod(period = {}) {
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  let startDate = String(period.startDate || "").trim();
  let endDate = String(period.endDate || "").trim();
  if (!pattern.test(startDate) || !pattern.test(endDate)) return null;
  if (startDate > endDate) [startDate, endDate] = [endDate, startDate];
  const dayMs = 24 * 60 * 60 * 1000;
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  const days = Math.round((end - start) / dayMs) + 1;
  return {
    startDate: new Date(start - days * dayMs).toISOString().slice(0, 10),
    endDate: new Date(start - dayMs).toISOString().slice(0, 10)
  };
}

function triageHoursBetween(from, to) {
  const start = Date.parse(from || "");
  const end = to instanceof Date ? to.getTime() : Date.parse(to || "");
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round(((end - start) / 3600000) * 10) / 10;
}

function triageDiagnosisHours(item = {}) {
  return item.diagnosedAt ? triageHoursBetween(item.createdAt, item.diagnosedAt) : null;
}

function averageHours(values = []) {
  if (!values.length) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

function medianHours(values = []) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return Math.round(value * 10) / 10;
}

function finishTriageHoursStats({ diagnosisHoursTotal, diagnosisHoursCount, ...stats }) {
  return {
    ...stats,
    averageDiagnosisHours: diagnosisHoursCount ? Math.round((diagnosisHoursTotal / diagnosisHoursCount) * 10) / 10 : null
  };
}

function emptyTriageDay(date) {
  return { date, triaged: 0, diagnosed: 0, totalValue: 0 };
}

// Dias sem movimento entram zerados para o grafico nao pular datas.
function fillTriageDays(daily, range = {}) {
  const startDay = range.startAt ? operatorActivityLocalDay(range.startAt) : [...daily.keys()].sort()[0];
  const endDay = range.endAt ? operatorActivityLocalDay(range.endAt) : [...daily.keys()].sort().at(-1);
  if (!startDay || !endDay) return [];
  const result = [];
  const dayMs = 24 * 60 * 60 * 1000;
  let cursor = Date.parse(`${startDay}T00:00:00Z`);
  const last = Date.parse(`${endDay}T00:00:00Z`);
  while (cursor <= last && result.length < 366) {
    const day = new Date(cursor).toISOString().slice(0, 10);
    result.push(daily.get(day) || emptyTriageDay(day));
    cursor += dayMs;
  }
  return result;
}

function latestTriageTransferByItemId(transferLots = []) {
  const byItemId = new Map();
  for (const lot of transferLots || []) {
    if (lot?.source !== "triage" || !lot.triageItemId) continue;
    const current = byItemId.get(lot.triageItemId);
    if (!current || String(lot.createdAt || "").localeCompare(String(current.createdAt || "")) > 0) {
      byItemId.set(lot.triageItemId, lot);
    }
  }
  return byItemId;
}

function transferredTriageIdsFromLots(transferLots = []) {
  return new Set((transferLots || [])
    .filter((lot) => lot?.source === "triage" && lot.triageItemId)
    .map((lot) => lot.triageItemId));
}

function isTriageItemCompleted(item = {}, transferredTriageItemIds = null) {
  return item.status === "diagnosticado" || Boolean(item.triageTransferred) || Boolean(transferredTriageItemIds?.has(item.id));
}

function findTriageStatsProduct(products = [], lotIds = new Set(), item = {}) {
  const sku = normalizeCode(item.sku);
  const codes = [item.productCode, item.codigoBling2, item.asin].map(normalizeCode).filter(Boolean);
  return products
    .filter((product) => lotIds.has(product.lotId))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .find((product) => {
      if (sku && normalizeCode(product.sku) === sku) return true;
      return codes.some((code) => normalizeCode(product.codigoMl) === code);
    }) || null;
}

async function enrichTriageGradeComparison(userId, item = {}, lotId = "") {
  const gradeData = await findExpectedGradeData(userId, item, lotId);
  return applyTriageGradeComparison(item, gradeData);
}

// Mesma regra de findExpectedGradeData, mas com uma consulta para a lista inteira em vez de uma por etiqueta.
async function findExpectedGradeDataForItems(userId, items = [], lotId = "") {
  const itemCodes = (item) => [item.productCode, item.codigoBling2, item.asin].map(normalizeCode).filter(Boolean);
  const skus = [...new Set(items.map((item) => normalizeCode(item.sku)).filter(Boolean))];
  const codes = [...new Set(items.flatMap(itemCodes))];
  const bySku = new Map();
  const byCode = new Map();
  const add = (map, key, grades) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, new Set());
    for (const grade of grades) map.get(key).add(grade);
  };
  if (skus.length || codes.length) {
    const result = await query(
      `
        select
          upper(trim(p.sku)) as sku_key,
          regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') as sku_code39,
          upper(trim(p.codigo_ml)) as code_key,
          array_agg(distinct nullif(trim(ri.condicao_grade), '')) filter (where nullif(trim(ri.condicao_grade), '') is not null) as expected_grades
        from products p
        join lots l on l.id = p.lot_id
        left join rz_items ri on ri.product_id = p.id and ri.lot_id = p.lot_id
        where l.user_id = $1
          and ($4::text = '' or l.id = $4::text)
          and (
            upper(trim(p.sku)) = any($2::text[])
            or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = any($2::text[])
            or upper(trim(p.codigo_ml)) = any($3::text[])
          )
        group by 1, 2, 3
      `,
      [userId, skus, codes, String(lotId || "").trim()]
    );
    for (const row of result.rows) {
      const grades = row.expected_grades || [];
      add(bySku, row.sku_key, grades);
      add(bySku, row.sku_code39, grades);
      add(byCode, row.code_key, grades);
    }
  }
  return (item) => {
    const sku = normalizeCode(item.sku);
    const found = [...(bySku.get(sku) || []), ...itemCodes(item).flatMap((code) => [...(byCode.get(code) || [])])];
    const expectedGrades = normalizeGradeList(found);
    return { expectedGrades, expectedGrade: expectedGrades.join(", ") };
  };
}

async function findExpectedGradeData(userId, item = {}, lotId = "") {
  const sku = normalizeCode(item.sku);
  const codes = [item.productCode, item.codigoBling2, item.asin].map(normalizeCode).filter(Boolean);
  if (!sku && !codes.length) return { expectedGrades: [], expectedGrade: "", expectedGradeComparison: "sem_esperado" };

  const params = [userId, sku, codes, String(lotId || "").trim()];
  const result = await query(
    `
      select array_agg(distinct nullif(trim(ri.condicao_grade), '')) filter (where nullif(trim(ri.condicao_grade), '') is not null) as expected_grades
      from products p
      join lots l on l.id = p.lot_id
      left join rz_items ri on ri.product_id = p.id and ri.lot_id = p.lot_id
      where l.user_id = $1
        and ($4::text = '' or l.id = $4::text)
        and (
          ($2 <> '' and upper(trim(p.sku)) = upper(trim($2)))
          or ($2 <> '' and regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2)))
          or (cardinality($3::text[]) > 0 and upper(trim(p.codigo_ml)) = any($3::text[]))
        )
    `,
    params
  );
  const expectedGrades = normalizeGradeList(result.rows[0]?.expected_grades || []);
  return { expectedGrades, expectedGrade: expectedGrades.join(", ") };
}

function enrichTriageGradeComparisonFromDb(db, userId, item = {}, lotIds = new Set()) {
  const product = findTriageStatsProduct(db.products || [], lotIds, item);
  if (!product) return applyTriageGradeComparison(item, { expectedGrades: [], expectedGrade: "" });
  const expectedGrades = normalizeGradeList((db.rzItems || [])
    .filter((rzItem) => rzItem.productId === product.id && rzItem.lotId === product.lotId)
    .map((rzItem) => rzItem.condicaoGrade));
  return applyTriageGradeComparison(item, { expectedGrades, expectedGrade: expectedGrades.join(", ") });
}

function applyTriageGradeComparison(item = {}, { expectedGrades = [], expectedGrade = "" } = {}) {
  const gradeAvaliada = normalizeGradeValue(item.gradeAvaliada);
  return {
    ...item,
    gradeAvaliada,
    gradeEsperada: expectedGrade || expectedGrades.join(", "),
    gradeEsperadaLista: expectedGrades,
    gradeComparacao: compareTriageGrades(expectedGrades, gradeAvaliada)
  };
}

function normalizeGradeList(values = []) {
  return [...new Set((values || []).map(normalizeGradeValue).filter(Boolean))]
    .sort((a, b) => gradeRank(a) - gradeRank(b) || a.localeCompare(b));
}

function normalizeGradeValue(value) {
  const text = String(value || "").trim().toUpperCase();
  if (!text) return "";
  const match = text.match(/[A-D]/);
  return match ? match[0] : text.slice(0, 20);
}

function compareTriageGrades(expectedGrades = [], evaluatedGrade = "") {
  const expected = normalizeGradeList(expectedGrades);
  const evaluated = normalizeGradeValue(evaluatedGrade);
  if (!evaluated) return expected.length ? "pendente" : "sem_esperado";
  if (!expected.length) return "sem_esperado";
  if (expected.includes(evaluated)) return "igual";
  const evaluatedRank = gradeRank(evaluated);
  const ranks = expected.map(gradeRank).filter((rank) => Number.isFinite(rank));
  if (!Number.isFinite(evaluatedRank) || !ranks.length) return "divergente";
  if (evaluatedRank < Math.min(...ranks)) return "melhor";
  if (evaluatedRank > Math.max(...ranks)) return "pior";
  return "divergente";
}

function gradeRank(grade) {
  const rank = ["A", "B", "C", "D"].indexOf(normalizeGradeValue(grade));
  return rank >= 0 ? rank : Number.POSITIVE_INFINITY;
}

function triageStatMoney(...values) {
  for (const value of values) {
    const number = Number(value || 0);
    if (Number.isFinite(number) && number > 0) return roundMoney(number);
  }
  return 0;
}

function findPreviousTriageItemPrice(items = [], item = {}) {
  const sku = normalizeCode(item.sku);
  const productCode = normalizeCode(item.productCode);
  const codigoBling2 = normalizeCode(item.codigoBling2);
  const asin = normalizeCode(item.asin);
  const matches = items
    .filter((candidate) => candidate.userId === item.userId)
    .filter((candidate) => candidate.id !== item.id)
    .filter((candidate) => Number(candidate.valorUnit || 0) > 0)
    .filter((candidate) => {
      if (sku && normalizeCode(candidate.sku) === sku) return true;
      if (productCode && normalizeCode(candidate.productCode) === productCode) return true;
      if (codigoBling2 && normalizeCode(candidate.codigoBling2) === codigoBling2) return true;
      if (asin && normalizeCode(candidate.asin) === asin) return true;
      return false;
    })
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return matches.length ? roundMoney(Number(matches[0].valorUnit || 0)) : null;
}

function catalogProductFromRow(row) {
  return {
    id: row.id,
    codigoMl: row.codigo_ml,
    descricao: row.descricao,
    valorUnit: num(row.valor_unit),
    precoCusto: num(row.preco_custo),
    categoria: row.categoria || "",
    subcategoria: row.subcategoria || "",
    ncm: row.ncm || "",
    ean: row.ean || "",
    dataValidade: row.data_validade || "",
    link: row.link || "",
    foto: row.foto || "",
    alturaCaixa: row.altura_caixa === null || row.altura_caixa === undefined ? "" : num(row.altura_caixa),
    larguraCaixa: row.largura_caixa === null || row.largura_caixa === undefined ? "" : num(row.largura_caixa),
    comprimentoCaixa: row.comprimento_caixa === null || row.comprimento_caixa === undefined ? "" : num(row.comprimento_caixa),
    pesoCaixa: row.peso_caixa === null || row.peso_caixa === undefined ? "" : num(row.peso_caixa),
    localizacaoEstoque: row.localizacao_estoque || "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at || row.created_at)
  };
}

function catalogRequestFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    createdByUserId: row.created_by_user_id || row.user_id,
    operatorUserId: row.operator_user_id || null,
    lotId: row.lot_id,
    productId: row.product_id,
    type: row.type,
    status: row.status,
    codigoMl: row.codigo_ml,
    descricao: row.descricao,
    valorUnit: num(row.valor_unit),
    precoCusto: num(row.preco_custo),
    categoria: row.categoria || "",
    subcategoria: row.subcategoria || "",
    ncm: row.ncm || "",
    ean: row.ean || "",
    dataValidade: row.data_validade || "",
    link: row.link || "",
    foto: row.foto || "",
    alturaCaixa: row.altura_caixa === null || row.altura_caixa === undefined ? "" : num(row.altura_caixa),
    larguraCaixa: row.largura_caixa === null || row.largura_caixa === undefined ? "" : num(row.largura_caixa),
    comprimentoCaixa: row.comprimento_caixa === null || row.comprimento_caixa === undefined ? "" : num(row.comprimento_caixa),
    pesoCaixa: row.peso_caixa === null || row.peso_caixa === undefined ? "" : num(row.peso_caixa),
    localizacaoEstoque: row.localizacao_estoque || "",
    scope: row.scope || "individual",
    alertMessage: row.alert_message || "",
    doubleChecks: parseJsonArray(row.double_checks),
    createdAt: iso(row.created_at),
    reviewedAt: row.reviewed_at ? iso(row.reviewed_at) : null,
    user: row.user_name || row.user_email ? { name: row.user_name || "", email: row.user_email || "" } : null
  };
}

function catalogRejectedRequestFromRow(row) {
  return {
    id: row.id,
    originalRequestId: row.original_request_id,
    userId: row.user_id,
    createdByUserId: row.created_by_user_id || row.user_id,
    operatorUserId: row.operator_user_id || null,
    lotId: row.lot_id,
    productId: row.product_id,
    type: row.type,
    status: row.status,
    codigoMl: row.codigo_ml,
    descricao: row.descricao,
    valorUnit: num(row.valor_unit),
    precoCusto: num(row.preco_custo),
    categoria: row.categoria || "",
    subcategoria: row.subcategoria || "",
    ncm: row.ncm || "",
    ean: row.ean || "",
    dataValidade: row.data_validade || "",
    link: row.link || "",
    foto: row.foto || "",
    alturaCaixa: row.altura_caixa === null || row.altura_caixa === undefined ? "" : num(row.altura_caixa),
    larguraCaixa: row.largura_caixa === null || row.largura_caixa === undefined ? "" : num(row.largura_caixa),
    comprimentoCaixa: row.comprimento_caixa === null || row.comprimento_caixa === undefined ? "" : num(row.comprimento_caixa),
    pesoCaixa: row.peso_caixa === null || row.peso_caixa === undefined ? "" : num(row.peso_caixa),
    localizacaoEstoque: row.localizacao_estoque || "",
    scope: row.scope || "individual",
    alertMessage: row.alert_message || "",
    doubleChecks: parseJsonArray(row.double_checks),
    createdAt: iso(row.created_at),
    rejectedAt: iso(row.rejected_at)
  };
}

function rzItemFromRow(row) {
  return {
    id: row.id,
    lotId: row.lot_id,
    productId: row.product_id,
    codigoRz: row.codigo_rz,
    enderecoWms: row.endereco_wms || "",
    qtdEsperada: Number(row.qtd_esperada),
    qtdConferida: Number(row.qtd_conferida),
    condicaoGrade: row.condicao_grade || "",
    valorTotal: num(row.valor_total),
    tipoItem: row.tipo_item || "esperado",
    createdAt: iso(row.created_at)
  };
}

function chooseRzItemForScan(items) {
  return items.find((item) => item.qtdConferida < item.qtdEsperada) || items[0] || null;
}

function findRzItemsByScannedCode(rzItems, products, code) {
  const productsById = new Map(products.map((product) => [product.id, product]));
  const matches = rzItems.filter((item) => productMatchesScannedCode(productsById.get(item.productId), code));
  ensureUnambiguousItemMatches(matches);
  return matches;
}

// Bipagem recusada por ser de outro pallet: diz em quais pallets a peca esta na planilha,
// primeiro os que ainda tem peca faltando (depois a ordem da planilha), para bipar la.
function suggestRzsForOtherPalletScan(productItems, currentRz) {
  const byRz = new Map();
  for (const item of productItems) {
    if (!item.codigoRz || item.codigoRz === currentRz) continue;
    const entry = byRz.get(item.codigoRz) || { codigoRz: item.codigoRz, pendente: 0, order: byRz.size };
    entry.pendente += Math.max(0, Number(item.qtdEsperada || 0) - Number(item.qtdConferida || 0));
    byRz.set(item.codigoRz, entry);
  }
  return [...byRz.values()]
    .sort((a, b) => Number(b.pendente > 0) - Number(a.pendente > 0) || a.order - b.order)
    .slice(0, 5)
    .map(({ codigoRz, pendente }) => ({ codigoRz, pendente }));
}

// Baixa automatica: em qual pallet da planilha a peca bipada conta. Recebe as linhas do produto no lote.
// Pallet aberto na tela primeiro; depois a ordem da planilha, pulando pallets fechados. Sem peca faltando,
// pede confirmacao antes de virar excedente. null = segue a bipagem comum (ex.: pallet montado sem planilha).
function chooseAutoPallet(items, { codigoRz, closedRzs = [], confirmarExcedente = false }) {
  if (items.some((item) => item.codigoRz === codigoRz && !SHEET_ITEM_TYPES.has(item.tipoItem))) return null;
  const closed = new Set(closedRzs.map(normalizeCode));
  const isPending = (item) => Number(item.qtdConferida || 0) < Number(item.qtdEsperada || 0);
  const sheetItems = items.filter((item) => SHEET_ITEM_TYPES.has(item.tipoItem));
  const open = sheetItems.filter((item) => !closed.has(normalizeCode(item.codigoRz)));
  const current = open.filter((item) => item.codigoRz === codigoRz);
  const ordered = [...current, ...open.filter((item) => item.codigoRz !== codigoRz)];
  const pending = ordered.find(isPending);
  if (pending) return { codigoRz: pending.codigoRz };
  // A vaga existe, mas em pallet fechado: nao e excedente, o encarregado precisa reabrir.
  const pendingClosed = sheetItems.find(isPending);
  if (pendingClosed && !confirmarExcedente) return { confirmar: true, palletFechado: pendingClosed.codigoRz };
  if (!open.length) return null;
  return confirmarExcedente ? { codigoRz: ordered[0].codigoRz } : { confirmar: true };
}

const SHEET_ITEM_TYPES = new Set(["esperado", "excedente_outro_rz"]);

async function chooseAutoPalletPg(client, { lotId, codigoRz, codigoMl, confirmarExcedente }) {
  // Trava todas as linhas do produto, sempre na mesma ordem: dois operadores bipando o mesmo modelo
  // ao mesmo tempo nao ocupam a mesma vaga.
  const result = await client.query(
    `
      select ri.*
      from rz_items ri
      join products p on p.id = ri.product_id
      where ri.lot_id = $1
        and (
          upper(trim(p.codigo_ml)) = upper(trim($2))
          or upper(trim(p.sku)) = upper(trim($2))
          or regexp_replace(upper(trim(p.sku)), '[^0-9A-Z .$/+%-]', '-', 'g') = upper(trim($2))
        )
      order by ri.created_at asc, ri.id asc
      for update of ri
    `,
    [lotId, codigoMl]
  );
  const items = result.rows.map(rzItemFromRow);
  if (new Set(items.map((item) => item.productId)).size !== 1) return null;
  const closures = await client.query("select codigo_rz from pallet_closures where lot_id = $1", [lotId]);
  return chooseAutoPallet(items, { codigoRz, closedRzs: closures.rows.map((row) => row.codigo_rz), confirmarExcedente });
}

function unconfirmedExcessScan({ lotId, codigoRz, codigoMl, palletFechado = "" }) {
  return { lotId, codigoRz, codigoMl, status: "confirmar_excedente", palletFechado };
}

function findLotProductByScannedCode(products, lotId, code) {
  const matches = products.filter((product) => product.lotId === lotId && productMatchesScannedCode(product, code));
  ensureUnambiguousProductMatches(matches);
  return matches[0] || null;
}

function productMatchesScannedCode(product, code) {
  if (!product) return false;
  const normalized = normalizeCode(code);
  return (
    normalizeCode(product.codigoMl) === normalized ||
    normalizeCode(product.sku) === normalized ||
    normalizeCode(code39BarcodeValue(product.sku)) === normalized ||
    normalizeCode(product.ean) === normalized
  );
}

function ensureUnambiguousItemMatches(items) {
  ensureUnambiguousProductIds(items.map((item) => item.productId));
}

function ensureUnambiguousProductMatches(products) {
  ensureUnambiguousProductIds(products.map((product) => product.id));
}

function ensureUnambiguousProductIds(productIds) {
  const uniqueProductIds = new Set(productIds.filter(Boolean));
  if (uniqueProductIds.size > 1) {
    throw new Error("Codigo bipado corresponde a mais de um produto neste lote. Confira se a etiqueta e o Codigo ML nao estao duplicados.");
  }
}

function ensureUnambiguousPgScanRows(rows) {
  ensureUnambiguousProductIds(rows.map((row) => row.product_id || row.id));
}

function chooseRzItemForDecrement(items) {
  return (
    items.find((item) => item.qtdConferida > item.qtdEsperada) ||
    [...items].reverse().find((item) => item.qtdConferida > 0) ||
    items[0] ||
    null
  );
}

function isNoSheetRzItem(item = {}) {
  return ["entrada_diversos", "lote_sem_planilha", "lote_sem_planilha_manual"].includes(item.tipoItem || item.tipo_item);
}

function choosePgRzItemForScan(rows) {
  return rows.find((row) => Number(row.qtd_conferida) < Number(row.qtd_esperada)) || rows[0] || null;
}

function choosePgRzItemForDecrement(rows) {
  return (
    rows.find((row) => Number(row.qtd_conferida) > Number(row.qtd_esperada)) ||
    [...rows].reverse().find((row) => Number(row.qtd_conferida) > 0) ||
    rows[0] ||
    null
  );
}

function scanFromRow(row) {
  return {
    id: row.id,
    lotId: row.lot_id,
    codigoRz: row.codigo_rz,
    codigoMl: row.codigo_ml,
    status: row.status,
    history: row.history || undefined,
    palletAberto: row.pallet_aberto || undefined,
    createdAt: iso(row.created_at)
  };
}

function labelFromRow(row) {
  return {
    id: row.id,
    productId: row.product_id,
    lotId: row.lot_id,
    userId: row.user_id,
    createdAt: iso(row.created_at)
  };
}

function blingIntegrationFromRow(row) {
  return {
    userId: row.user_id,
    clientId: row.client_id || "",
    clientSecret: row.client_secret || "",
    accessToken: row.access_token || "",
    refreshToken: row.refresh_token || "",
    tokenExpiresAt: row.token_expires_at ? iso(row.token_expires_at) : null,
    updatedAt: iso(row.updated_at)
  };
}

function transferLotFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    descricao: row.descricao || "",
    depositoOrigem: row.deposito_origem,
    depositoDestino: row.deposito_destino,
    type: normalizeTransferLotType(row.grouping_type || row.type),
    status: row.status || "open",
    createdByUserId: row.created_by_user_id || null,
    createdAt: iso(row.created_at),
    syncedAt: row.synced_at ? iso(row.synced_at) : null,
    receivedTotal: row.received_total === null || row.received_total === undefined ? null : Number(row.received_total),
    receivedAt: row.received_at ? iso(row.received_at) : null,
    receivedByName: row.received_by_name || "",
    source: row.source || "manual",
    triageItemId: row.triage_item_id || null,
    diagnosisCondition: row.diagnosis_condition || "",
    triageDestination: row.triage_destination || "",
    wmsEnabled: Boolean(row.wms_enabled),
    wmsPrefix: row.wms_prefix || "",
    bagDestination: row.bag_destination || "",
    baggedIntoTransferLotId: row.bagged_into_transfer_lot_id || "",
    dispatchAuction: row.dispatch_auction || "",
    dispatchCarrier: row.dispatch_carrier || "",
    dispatchedAt: row.dispatched_at ? iso(row.dispatched_at) : null,
    dispatchedByUserId: row.dispatched_by_user_id || null
  };
}

function transferItemFromRow(row) {
  const triageCode = row.triage_code || "";
  const triageDescricao = row.triage_descricao || "";
  const descricao = String(row.descricao || "").trim();
  const fallbackDescricao = triageDescricao && (!descricao || normalizeCode(descricao) === normalizeCode(triageCode))
    ? triageDescricao
    : descricao;
  return {
    id: row.id,
    transferLotId: row.transfer_lot_id,
    triageItemId: row.triage_item_id || null,
    triageCode,
    securitySealCode: row.security_seal_code || "",
    sourceLotId: row.source_lot_id || null,
    productId: row.product_id || null,
    codigoMl: row.codigo_ml,
    sku: row.sku,
    descricao: fallbackDescricao,
    ean: row.ean || "",
    diagnosisCondition: row.diagnosis_condition || "",
    diagnosisPhoto: row.diagnosis_photo || "",
    hasDiagnosisPhoto: row.has_diagnosis_photo === undefined ? Boolean(row.diagnosis_photo) : Boolean(row.has_diagnosis_photo),
    ...(row.product_photo === undefined ? {} : transferItemPhotoFacts(
      { diagnosisPhoto: row.diagnosis_photo, hasDiagnosisPhoto: row.has_diagnosis_photo },
      { productPhoto: row.product_photo, hasTriagePhoto: Boolean(row.has_triage_photo) }
    )),
    triageDestination: row.triage_destination || "",
    quantidade: Number(row.quantidade || 0),
    quantidadeConferida: Number(row.quantidade_conferida || 0),
    wmsLocation: row.wms_location || "",
    forceReason: row.force_reason || "",
    forceCode: row.force_code || "",
    forceAt: row.force_at ? iso(row.force_at) : null,
    createdAt: iso(row.created_at)
  };
}

function transferForcedOccurrenceFromRow(row) {
  return {
    id: row.id,
    transferLotId: row.transfer_lot_id,
    itemId: row.transfer_item_id || null,
    code: row.code,
    reason: row.reason,
    createdAt: iso(row.created_at)
  };
}

function transferDivergenceReportFromRow(row) {
  return {
    id: row.id,
    transferLotId: row.transfer_lot_id,
    reporterUserId: row.reporter_user_id || null,
    reporterName: row.reporter_name || "",
    type: row.type,
    code: row.code || "",
    description: row.description,
    createdAt: iso(row.created_at)
  };
}

function wmsExpeditionOrderFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    pedidoNumero: row.pedido_numero,
    lojaNome: row.loja_nome || "",
    blingPedidoId: row.bling_pedido_id || "",
    wmsDepositName: row.wms_deposit_name || "",
    status: row.status || "open",
    createdAt: iso(row.created_at),
    completedAt: row.completed_at ? iso(row.completed_at) : null
  };
}

function wmsExpeditionItemFromRow(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    sku: row.sku,
    codigoMl: row.codigo_ml || "",
    descricao: row.descricao || "",
    ean: row.ean || "",
    quantidade: Number(row.quantidade || 0),
    quantidadeSeparada: Number(row.quantidade_separada || 0),
    createdAt: iso(row.created_at)
  };
}

function wmsExpeditionReservationFromRow(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    itemId: row.item_id,
    wmsLocation: row.wms_location,
    sku: row.sku || "",
    codigoMl: row.codigo_ml || "",
    ean: row.ean || "",
    status: row.status || "active",
    createdAt: iso(row.created_at),
    pickedAt: row.picked_at ? iso(row.picked_at) : null,
    releasedAt: row.released_at ? iso(row.released_at) : null,
    unitId: row.unit_id || null,
    triageCode: row.triage_code || ""
  };
}

function wmsExpeditionPickFromRow(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    itemId: row.item_id,
    wmsLocation: row.wms_location,
    code: row.code,
    createdAt: iso(row.created_at),
    unitId: row.unit_id || null
  };
}

function operatorActivityFromRow(row) {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    operatorUserId: row.operator_user_id,
    action: row.action,
    metadata: parseJsonObject(row.metadata),
    createdAt: iso(row.created_at)
  };
}

function operatorInviteFromRow(row) {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    tokenHash: row.token_hash,
    expiresAt: iso(row.expires_at),
    createdAt: iso(row.created_at)
  };
}

async function getOperatorInviteByTokenHash(tokenHash) {
  const now = new Date();
  if (hasPostgres()) {
    await query("delete from operator_invites where expires_at <= now()");
    const result = await query("select * from operator_invites where token_hash = $1 and expires_at > now() limit 1", [tokenHash]);
    return result.rows[0] ? operatorInviteFromRow(result.rows[0]) : null;
  }

  const db = await readDb();
  const invite = (db.operatorInvites || []).find((item) => item.tokenHash === tokenHash && new Date(item.expiresAt) > now) || null;
  const hasExpired = (db.operatorInvites || []).some((item) => new Date(item.expiresAt) <= now);
  if (hasExpired) {
    db.operatorInvites = (db.operatorInvites || []).filter((item) => new Date(item.expiresAt) > now);
    await writeDb(db);
  }
  return invite;
}

function publicOperatorInvite(invite, owner) {
  return {
    id: invite.id,
    ownerName: owner.tenantName || owner.name,
    expiresAt: invite.expiresAt,
    createdAt: invite.createdAt
  };
}

function operatorStatsFromRow(row) {
  return {
    total: Number(row.activity_total || 0),
    logins: Number(row.login_total || 0),
    searches: Number(row.search_total || 0),
    scans: Number(row.scan_total || 0),
    registrationScans: Number(row.registration_scan_total || 0),
    transferScans: Number(row.transfer_scan_total || 0),
    creates: Number(row.create_total || 0),
    entryItems: Number(row.entry_item_total || 0),
    entryDailyTotals: mergeDailyTotals(normalizeDailyTotals(row.entry_day_totals), normalizeDailyTotals(row.sheet_pallet_day_totals)),
    createDailyTotals: normalizeDailyTotals(row.create_day_totals),
    lotViews: Number(row.lot_view_total || 0),
    palletViews: Number(row.pallet_view_total || 0),
    productionErrors: Number(row.production_error_total || 0),
    dailyTotals: normalizeDailyTotals(row.day_totals),
    lastActivityAt: row.last_activity_at ? iso(row.last_activity_at) : null
  };
}

function summarizeOperatorActivities(activities, operatorUserId, range = {}, operator = {}, db = {}) {
  const productStats = summarizeOperatorEntryProducts(db, operatorUserId, range);
  const stats = {
    total: 0,
    logins: 0,
    searches: 0,
    scans: 0,
    registrationScans: productStats.found,
    transferScans: 0,
    creates: 0,
    entryItems: 0,
    entryDailyTotals: { ...productStats.entryDailyTotals },
    createDailyTotals: { ...productStats.createDailyTotals },
    lotViews: 0,
    palletViews: 0,
    productionErrors: 0,
    dailyTotals: {},
    lastActivityAt: null
  };
  let fallbackCreates = 0;
  for (const activity of activities || []) {
    if (activity.operatorUserId !== operatorUserId) continue;
    if (!isOperatorActivityInRange(activity, range)) continue;
    if (isIgnoredOperatorActivity(activity, operator)) continue;
    if (isOperatorDashboardActivity(activity.action)) {
      stats.total += 1;
      const day = operatorActivityLocalDay(activity.createdAt);
      if (day) stats.dailyTotals[day] = (stats.dailyTotals[day] || 0) + 1;
    }
    if (activity.action === "login") stats.logins += 1;
    if (activity.action === "search_ml") stats.searches += 1;
    if (activity.action === "scan_ml" || activity.action === "scan_transfer") stats.scans += 1;
    if (activity.action === "scan_ml" && activity.metadata?.source !== "diverse_lot" && !FAILED_SCAN_STATUSES.includes(activity.metadata?.status)) {
      stats.registrationScans += 1;
      stats.entryItems += 1;
      const day = operatorActivityLocalDay(activity.createdAt);
      if (day) stats.entryDailyTotals[day] = (stats.entryDailyTotals[day] || 0) + 1;
    }
    if (isSheetProductPalletScan(activity, db)) {
      stats.registrationScans += 1;
      stats.entryItems += 1;
      const day = operatorActivityLocalDay(activity.createdAt);
      if (day) stats.entryDailyTotals[day] = (stats.entryDailyTotals[day] || 0) + 1;
    }
    if (activity.action === "scan_transfer") stats.transferScans += 1;
    if (activity.action === "create_manual_product" || activity.action === "create_external_excess") {
      if (activity.metadata?.source !== "diverse_lot") fallbackCreates += 1;
    }
    if (activity.action === "view_lot") stats.lotViews += 1;
    if (activity.action === "view_pallet") stats.palletViews += 1;
    if (activity.action === "report_transfer_divergence") stats.productionErrors += 1;
    if (!stats.lastActivityAt || activity.createdAt > stats.lastActivityAt) stats.lastActivityAt = activity.createdAt;
  }
  stats.creates = productStats.created || fallbackCreates;
  if (!productStats.created && fallbackCreates) {
    for (const activity of activities || []) {
      if (activity.operatorUserId !== operatorUserId) continue;
      if (!isOperatorActivityInRange(activity, range)) continue;
      if (isIgnoredOperatorActivity(activity, operator)) continue;
      if (!["create_manual_product", "create_external_excess"].includes(activity.action)) continue;
      if (activity.metadata?.source === "diverse_lot") continue;
      const day = operatorActivityLocalDay(activity.createdAt);
      if (!day) continue;
      stats.createDailyTotals[day] = (stats.createDailyTotals[day] || 0) + 1;
      stats.entryDailyTotals[day] = (stats.entryDailyTotals[day] || 0) + 1;
    }
  }
  stats.entryItems += productStats.total || fallbackCreates;
  return stats;
}

const ENTRY_PRODUCT_ORIGINS = new Set(["lote_sem_planilha", "entrada_diversos", "lote_sem_planilha_manual", "excedente_externo"]);

// Peca de lote com planilha bipada num pallet pela tela sem planilha: o produto e da planilha,
// entao a contagem por produto nao credita ninguem. Conta pela bipagem de quem bipou.
function isSheetProductPalletScan(activity, db = {}) {
  if (activity.action !== "scan_ml" || activity.metadata?.source !== "diverse_lot") return false;
  if (!["mesmo_sku_novo_rz", "conferido_rz"].includes(activity.metadata?.status)) return false;
  const productId = activity.metadata?.productId;
  const product = productId ? (db.products || []).find((candidate) => candidate.id === productId) : null;
  return Boolean(product) && !ENTRY_PRODUCT_ORIGINS.has(product.origem);
}

function mergeDailyTotals(...totals) {
  const merged = {};
  for (const daily of totals) {
    for (const [day, total] of Object.entries(daily || {})) merged[day] = (merged[day] || 0) + Number(total || 0);
  }
  return merged;
}

function summarizeOperatorEntryProducts(db = {}, operatorUserId, range = {}) {
  const lotIds = new Set((db.lots || []).map((lot) => lot.id));
  const result = { found: 0, created: 0, total: 0, entryDailyTotals: {}, createDailyTotals: {} };
  for (const product of db.products || []) {
    const responsibleUserId = product.operatorUserId || product.createdByUserId || "";
    if (responsibleUserId !== operatorUserId) continue;
    if (product.lotId && !lotIds.has(product.lotId)) continue;
    if (!isWithinDateRange(product.createdAt, range)) continue;
    const day = operatorActivityLocalDay(product.createdAt);
    if (product.origem === "lote_sem_planilha" || product.origem === "entrada_diversos") {
      const quantity = Math.max(Number(product.qtdTotal || 0), 1);
      result.found += quantity;
      result.total += quantity;
      if (day) result.entryDailyTotals[day] = (result.entryDailyTotals[day] || 0) + quantity;
    }
    if (product.origem === "lote_sem_planilha_manual" || product.origem === "excedente_externo") {
      const quantity = Math.max(Number(product.qtdTotal || 0), 1);
      result.created += quantity;
      result.total += quantity;
      if (day) {
        result.createDailyTotals[day] = (result.createDailyTotals[day] || 0) + quantity;
        result.entryDailyTotals[day] = (result.entryDailyTotals[day] || 0) + quantity;
      }
    }
  }
  return result;
}

function isOperatorDashboardActivity(action) {
  return OPERATOR_DASHBOARD_ACTIONS.includes(action);
}

function operatorActivityLocalDay(createdAt) {
  if (!createdAt) return "";
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/Sao_Paulo",
    year: "numeric"
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return byType.year && byType.month && byType.day ? `${byType.year}-${byType.month}-${byType.day}` : "";
}

function isIgnoredOperatorActivity(activity, operator = {}) {
  const operatorText = `${operator.name || ""} ${operator.email || ""}`;
  return /eduarda/i.test(operatorText) && ignoredEduardaActivityDays(activity).some((day) => ["2026-06-24", "2026-06-26"].includes(day));
}

function ignoredEduardaActivityDays(activity) {
  if (!activity?.createdAt) return [];
  const utcDay = activity.createdAt.slice(0, 10);
  const localDay = operatorActivityLocalDay(activity.createdAt);
  return [utcDay, localDay].filter(Boolean);
}

function normalizeDailyTotals(value) {
  const source = value && typeof value === "object" ? value : {};
  return Object.fromEntries(
    Object.entries(source)
      .map(([day, total]) => [day, Number(total || 0)])
      .filter(([day, total]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && total > 0)
  );
}

function normalizeOperatorActivityRange(period = {}) {
  let startAt = parseOperatorDateBound(period.startDate, false);
  let endAt = parseOperatorDateBound(period.endDate, true);
  if (startAt && endAt && startAt > endAt) [startAt, endAt] = [endAt, startAt];
  return { startAt, endAt };
}

function parseOperatorDateBound(value, endOfDay) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}-03:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isOperatorActivityInRange(activity, range) {
  const createdAt = activity.createdAt || "";
  if (range.startAt && createdAt < range.startAt) return false;
  if (range.endAt && createdAt > range.endAt) return false;
  return true;
}

function isWithinDateRange(createdAt, range) {
  const value = createdAt || "";
  if (range.startAt && value < range.startAt) return false;
  if (range.endAt && value > range.endAt) return false;
  return true;
}

function iso(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "1970-01-01T00:00:00.000Z" : date.toISOString();
}

function num(value) {
  return Number(value || 0);
}

function userSettingFromRow(row) {
  return {
    userId: row.user_id,
    key: row.key,
    value: row.value || {},
    createdAt: iso(row.created_at || row.updated_at),
    updatedAt: iso(row.updated_at || row.created_at)
  };
}

function decimalMoney(value) {
  return roundMoney(parseNumber(value));
}

function normalizeLotCostUpdate(input = {}) {
  const hasCostMode = input.tipoCusto !== undefined || input.costMode !== undefined;
  const hasFixedCost = input.custoMedioUnitario !== undefined || input.averageCost !== undefined;
  const hasVariableCost = input.percentualCusto !== undefined || input.costPercent !== undefined;
  if (!hasCostMode && !hasFixedCost && !hasVariableCost) return null;

  const tipoCusto = String(input.tipoCusto ?? input.costMode ?? "fixed").trim() === "variable" ? "variable" : "fixed";
  const custoMedioUnitario = tipoCusto === "fixed"
    ? decimalMoney(input.custoMedioUnitario ?? input.averageCost)
    : 0;
  const percentualCusto = tipoCusto === "variable"
    ? decimalMoney(input.percentualCusto ?? input.costPercent)
    : 0;

  if (tipoCusto === "fixed" && (!Number.isFinite(custoMedioUnitario) || custoMedioUnitario <= 0)) {
    throw new Error("Informe um custo fixo unitario valido.");
  }
  if (tipoCusto === "variable" && (!Number.isFinite(percentualCusto) || percentualCusto <= 0)) {
    throw new Error("Informe um percentual de custo valido.");
  }

  return { tipoCusto, custoMedioUnitario, percentualCusto };
}

function lotCostForProduct(lot, product) {
  if (lot?.tipoCusto === "variable") {
    return roundMoney(Number(product?.valorUnit || 0) * (Number(lot.percentualCusto || 0) / 100));
  }
  return roundMoney(Number(lot?.custoMedioUnitario || 0));
}

function requiredInt(value) {
  const number = parseNumber(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  if (!Number.isInteger(number)) throw new Error("Campo de quantidade recebeu um valor decimal. Confira os dados vindos do Bling.");
  return number;
}

function optionalInt(value) {
  if (value === undefined || value === null || value === "") return null;
  return requiredInt(value);
}

function optionalNum(value) {
  if (value === undefined || value === null || value === "") return "";
  const number = parseNumber(value);
  if (!Number.isFinite(number) || number < 0) throw new Error("Informe dimensoes da caixa validas.");
  return roundMoney(number);
}

function normalizeCode(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeTransferReceivedTotal(value) {
  const quantity = Number(value);
  if (!Number.isFinite(quantity)) throw new Error("Informe o total recebido da remessa.");
  const rounded = Math.round(quantity);
  if (rounded !== quantity) throw new Error("Informe o total recebido sem casas decimais.");
  if (rounded < 0) throw new Error("O total recebido nao pode ser negativo.");
  return rounded;
}

function normalizeWmsExpeditionOrder({ userId, pedidoNumero, lojaNome = "", blingPedidoId = "", wmsDepositName = "" }) {
  const normalizedPedido = String(pedidoNumero || "").trim();
  if (!userId) throw new Error("Usuario nao informado.");
  if (!normalizedPedido) throw new Error("Informe o numero do pedido.");
  return {
    id: randomUUID(),
    userId,
    pedidoNumero: normalizedPedido,
    lojaNome: String(lojaNome || "").trim().slice(0, 120),
    blingPedidoId: String(blingPedidoId || "").trim(),
    wmsDepositName: String(wmsDepositName || "").trim(),
    status: "open",
    createdAt: new Date().toISOString(),
    completedAt: null
  };
}

function resolveWmsDepositForStore(settings = {}, { lojaNome = "", blingStoreId = "" } = {}) {
  const storeNameKey = normalizeText(lojaNome);
  const storeIdKey = normalizeWmsLocationPrefix(blingStoreId);
  for (const deposit of normalizeWmsDeposits(settings.wmsDeposits || [])) {
    const stores = Array.isArray(deposit.stores) ? deposit.stores : [];
    const match = stores.some((store) => {
      const nameMatches = storeNameKey && normalizeText(store.name) === storeNameKey;
      const idMatches = storeIdKey && normalizeWmsLocationPrefix(store.blingStoreId) === storeIdKey;
      return nameMatches || idMatches;
    });
    if (match) return deposit.depositName;
  }
  return "";
}

function normalizeWmsExpeditionItems(orderId, items = []) {
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      const sku = normalizeCode(item.sku || item.codigo || item.productCode);
      const codigoMl = normalizeCode(item.codigoMl || item.asin || item.codigoBling2 || item.productCode || sku);
      const ean = normalizeCode(item.ean);
      const quantidade = requiredInt(item.quantidade || item.qtd || 1);
      const descricao = String(item.descricao || item.nome || sku || codigoMl || ean || "").trim();
      if (!sku && !codigoMl && !ean) return null;
      if (quantidade <= 0) throw new Error("A quantidade do item precisa ser maior que zero.");
      return {
        id: randomUUID(),
        orderId,
        sku: sku || codigoMl || ean,
        codigoMl: codigoMl || sku || "",
        descricao: descricao || sku || codigoMl || ean,
        ean,
        quantidade,
        quantidadeSeparada: 0,
        createdAt: new Date().toISOString()
      };
    })
    .filter(Boolean);
}

function normalizeWmsPositionCode(value) {
  return normalizeWmsLocationPrefix(value);
}

function normalizeTransferWmsLocation(lot, value) {
  if (!lot?.wmsEnabled) return "";
  const location = String(value || "").trim().toUpperCase();
  if (!location) throw new Error("Informe a posicao WMS para alocar o produto.");
  const expected = normalizeWmsLocationPrefix(lot.wmsPrefix || lot.depositoDestino);
  const actual = normalizeWmsLocationPrefix(location);
  if (!expected || (actual !== expected && !actual.startsWith(`${expected}-`))) {
    const receivedDeposit = actual.split("-")[0] || "outro deposito";
    throw new Error(`Esta posicao pertence a ${receivedDeposit}. Este produto deve ser alocado no deposito ${lot.depositoDestino}.`);
  }
  return location;
}

function normalizeWmsLocationPrefix(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function transferLotTotalConfirmationStatus(lot, items) {
  const expected = (items || []).filter((item) => item.transferLotId === lot.id).reduce((sum, item) => sum + Number(item.quantidade || 0), 0);
  return Number(lot.receivedTotal || 0) === expected ? "matched" : "divergent";
}

function applyTransferLotTotalConfirmation(lot, items, reports, { receivedTotal, reporterName = "" }) {
  const now = new Date().toISOString();
  const expected = (items || []).filter((item) => item.transferLotId === lot.id).reduce((sum, item) => sum + Number(item.quantidade || 0), 0);
  lot.receivedTotal = receivedTotal;
  lot.receivedAt = now;
  lot.receivedByName = String(reporterName || "").trim().slice(0, 120);
  lot.status = receivedTotal === expected ? "ready_sync" : "divergent";
  if (receivedTotal !== expected) {
    const difference = receivedTotal - expected;
    reports.push(buildTransferDivergenceReport({
      transferLotId: lot.id,
      type: difference < 0 ? "falta" : "sobra",
      description: `Total da remessa divergente. Esperado: ${expected}. Recebido informado: ${receivedTotal}. Diferenca: ${difference}.`,
      reporterName: lot.receivedByName
    }));
  }
}

// Token do laudo publico em uma URL bipada (com ou sem esquema, com ou sem barra no final). Caixa respeitada.
export function publicTokenFromScan(value) {
  const raw = String(value ?? "").trim();
  const at = raw.indexOf("/p/");
  if (at < 0) return "";
  const token = raw.slice(at + 3).split(/[/?#]/)[0];
  return TRIAGE_PUBLIC_TOKEN_RE.test(token) ? token : "";
}

function triageCodeCandidates(value) {
  const raw = String(value || "").trim();
  const candidates = [];
  const addCandidate = (candidate) => {
    const normalized = normalizeCode(candidate);
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  };

  addCandidate(raw);
  try {
    const url = new URL(raw);
    const parts = url.pathname.split("/").filter(Boolean).map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
    const triageIndex = parts.findIndex((part) => normalizeCode(part) === "TRIAGEM");
    if (triageIndex >= 0) {
      const viewIndex = normalizeCode(parts[triageIndex + 1]) === "VISUALIZAR" ? triageIndex + 2 : triageIndex + 1;
      addCandidate(parts[viewIndex]);
    }
    const reportIndex = parts.findIndex((part) => normalizeCode(part) === "LAUDO");
    if (reportIndex >= 0) addCandidate(parts[reportIndex + 1]);
  } catch {
    // Leitores podem enviar apenas o codigo, sem formato de URL.
  }

  const match = raw.match(/LAB-\d{8}-\d{6}/i);
  if (match) addCandidate(match[0]);
  return candidates;
}

function normalizeSearchText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeRawSearchTerms(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function normalizeSearchTerms(value) {
  return normalizeSearchText(value).split(/\s+/).filter(Boolean);
}

export function searchTermsMatch(value, search) {
  const terms = normalizeSearchTerms(search);
  if (!terms.length) return true;
  const haystack = normalizeSearchText(value);
  return terms.every((term) => haystack.includes(term));
}

function sqlAllTermsCondition(expression, search, params) {
  const rawTerms = normalizeRawSearchTerms(search);
  const normalizedTerms = normalizeSearchTerms(search);
  const conditions = normalizedTerms.map((term, index) => {
    const alternatives = [...new Set([term, rawTerms[index]].filter(Boolean))];
    const placeholders = alternatives.map((alternative) => {
      params.push(`%${alternative}%`);
      return `${expression} like $${params.length}`;
    });
    return `(${placeholders.join(" or ")})`;
  });
  return conditions.length ? conditions.join(" and ") : "true";
}

function code39BarcodeValue(value) {
  return normalizeCode(value).replace(/[^0-9A-Z .$/+%-]/g, "-");
}

function normalizeAcceptedDeposits(input = []) {
  const values = Array.isArray(input)
    ? input
    : String(input || "")
      .split(/[,\n;]/)
      .map((item) => item.trim());
  const seen = new Set();
  const normalized = [];
  for (const value of values) {
    const deposit = String(value || "").trim();
    const key = normalizeText(deposit);
    if (!deposit || seen.has(key)) continue;
    seen.add(key);
    normalized.push(deposit);
  }
  return normalized;
}

export function userCanAcceptDeposit(user, depositName) {
  if (!user) return false;
  const role = user.role || (user.parentUserId ? "operator" : "owner");
  if (role === "admin" || role === "owner") return true;
  if (!user.stockTransferAcceptanceAccess) return false;
  const allowed = normalizeAcceptedDeposits(user.acceptedDeposits || user.accepted_deposits || []);
  const expected = normalizeText(depositName);
  return Boolean(expected && allowed.some((deposit) => normalizeText(deposit) === expected));
}

function normalizeDbTenants(db) {
  let changed = false;
  for (const user of db.users || []) {
    if (!user.tenantId) {
      user.tenantId = user.id;
      changed = true;
    }
    if (!user.tenantName) {
      user.tenantName = user.name;
      changed = true;
    }
    if (user.parentUserId === undefined) {
      user.parentUserId = null;
      changed = true;
    }
    if (!user.role) {
      user.role = user.parentUserId ? "operator" : "owner";
      changed = true;
    }
    if (user.triageAccess === undefined) {
      user.triageAccess = false;
      changed = true;
    }
    if (user.transferAccess === undefined) {
      user.transferAccess = false;
      changed = true;
    }
    if (user.stockTransferAcceptanceAccess === undefined) {
      user.stockTransferAcceptanceAccess = false;
      changed = true;
    }
    if (!Array.isArray(user.acceptedDeposits)) {
      user.acceptedDeposits = normalizeAcceptedDeposits(user.acceptedDeposits || []);
      changed = true;
    }
    if (user.operatorStatsAccess === undefined) {
      user.operatorStatsAccess = false;
      changed = true;
    }
    if (user.largeQrLabelAccess === undefined) {
      user.largeQrLabelAccess = false;
      changed = true;
    }
    if (user.viewSalePriceAccess === undefined) {
      user.viewSalePriceAccess = user.role !== "operator";
      changed = true;
    }
    if (user.viewCostPriceAccess === undefined) {
      user.viewCostPriceAccess = user.role !== "operator";
      changed = true;
    }
  }
  const operatorsByOwner = new Map();
  for (const user of db.users || []) {
    if (!user.parentUserId) continue;
    const operators = operatorsByOwner.get(user.parentUserId) || [];
    operators.push(user);
    operatorsByOwner.set(user.parentUserId, operators);
  }

  for (const operators of operatorsByOwner.values()) {
    operators.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id)));
    const usedCodes = new Set(operators.map((user) => Number(user.operatorCode || 0)).filter(Boolean));
    let nextCode = 1001;
    for (const user of operators) {
      if (user.operatorCode) continue;
      while (usedCodes.has(nextCode)) nextCode += 1;
      user.operatorCode = nextCode;
      usedCodes.add(nextCode);
      changed = true;
    }
  }
  return changed;
}

async function nextTriageCode(userId) {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const prefix = `LAB-${day}-`;
  let codes = [];
  if (hasPostgres()) {
    const result = await query("select code from triage_items where user_id = $1 and code like $2", [userId, `${prefix}%`]);
    codes = result.rows.map((row) => row.code);
  } else {
    const db = await readDb();
    codes = (db.triageItems || [])
      .filter((item) => item.userId === userId && String(item.code || "").startsWith(prefix))
      .map((item) => item.code);
  }

  const nextNumber = codes.reduce((highest, code) => {
    const suffix = String(code || "").slice(prefix.length);
    return /^\d+$/.test(suffix) ? Math.max(highest, Number(suffix)) : highest;
  }, 0) + 1;
  return `${prefix}${String(nextNumber).padStart(6, "0")}`;
}

function normalizeTriageInput(input = {}) {
  const descricao = String(input.descricao || input.description || "").trim();
  const sku = normalizeCode(input.sku);
  const ean = String(input.ean || "").trim();
  const asin = normalizeCode(input.asin);
  const productCode = normalizeCode(input.productCode || input.codigoMl || input.codigo || sku || asin || ean);
  if (!descricao && !sku && !ean && !asin && !productCode) throw new Error("Informe pelo menos uma identificacao do produto.");
  return {
    id: input.id,
    userId: input.userId,
    createdByUserId: input.createdByUserId || input.userId,
    operatorUserId: input.operatorUserId || null,
    code: normalizeCode(input.code),
    productCode,
    sku,
    ean,
    asin,
    codigoBling2: normalizeCode(input.codigoBling2),
    descricao,
    valorUnit: decimalMoney(input.valorUnit ?? input.valor_unit ?? input.preco),
    precoCusto: decimalMoney(input.precoCusto ?? input.preco_custo ?? input.custo),
    serial: String(input.serial || "").trim(),
    gradeAvaliada: normalizeGradeValue(input.gradeAvaliada ?? input.grade_avaliada ?? input.gradeTestada ?? input.grade_testada ?? input.grade),
    securitySealCode: normalizeCode(input.securitySealCode ?? input.security_seal_code ?? input.lacreSeguranca ?? input.lacre),
    alturaCaixa: optionalNum(input.alturaCaixa ?? input.altura_caixa ?? input.altura),
    larguraCaixa: optionalNum(input.larguraCaixa ?? input.largura_caixa ?? input.largura),
    comprimentoCaixa: optionalNum(input.comprimentoCaixa ?? input.comprimento_caixa ?? input.comprimento ?? input.profundidade),
    pesoCaixa: optionalNum(input.pesoCaixa ?? input.peso_caixa ?? input.peso),
    leilao: Boolean(input.leilao),
    publicToken: String(input.publicToken || "").trim(),
    status: input.status || "aguardando_teste",
    destination: input.destination || "",
    diagnosisCondition: normalizeTriageDiagnosisCondition(input.diagnosisCondition ?? input.diagnosis_condition, { allowEmpty: true }),
    diagnosis: String(input.diagnosis || "").trim(),
    diagnosisPhoto: normalizeTriageDiagnosisPhoto(input.diagnosisPhoto ?? input.diagnosis_photo ?? input.photo ?? input.foto ?? ""),
    createdAt: input.createdAt,
    updatedAt: input.updatedAt || input.createdAt,
    diagnosedAt: input.diagnosedAt || null
  };
}

function normalizeTriageDestination(value) {
  const destination = normalizeCode(value);
  if (!destination) throw new Error("Destino invalido.");
  if (destination.length > 40) throw new Error("Destino deve ter no maximo 40 caracteres.");
  return destination;
}

export function normalizeConferenceSettings(input = {}) {
  const sourceFields = input.fields || input.conferenceRegistration?.fields || {};
  const fields = {};
  for (const [key, defaults] of Object.entries(CONFERENCE_FIELD_DEFAULTS)) {
    const incoming = sourceFields[key] || {};
    const enabled = incoming.enabled === undefined ? defaults.enabled : Boolean(incoming.enabled);
    fields[key] = {
      enabled,
      required: enabled ? Boolean(incoming.required) : false
    };
    if (Object.prototype.hasOwnProperty.call(defaults, "printOnLabel")) {
      fields[key].printOnLabel = enabled ? Boolean(incoming.printOnLabel) : false;
    }
    if (Object.prototype.hasOwnProperty.call(defaults, "askBeforePrint")) {
      fields[key].askBeforePrint = enabled ? Boolean(incoming.askBeforePrint) : false;
    }
  }
  const hasCustomNcm = Object.prototype.hasOwnProperty.call(input, "ncmByCategory") || Object.prototype.hasOwnProperty.call(input, "ncm_by_category");
  return {
    fields,
    reviewBeforePrint: Boolean(input.reviewBeforePrint ?? input.review_before_print),
    ncmByCategory: normalizeNcmByCategory(hasCustomNcm ? input.ncmByCategory || input.ncm_by_category || [] : DEFAULT_NCM_BY_CATEGORY)
  };
}

function normalizeNcmText(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 8);
}

function normalizeDateText(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = String(value).trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const br = text.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
  if (!br) return text;
  const year = br[3].length === 2 ? `20${br[3]}` : br[3];
  return `${year}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
}

function normalizeNcmByCategory(rows = []) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => ({
      category: String(row.category || row.categoria || "").trim(),
      ncm: normalizeNcmText(row.ncm),
      note: String(row.note || row.observacao || row.observacaoFiscal || "").trim()
    }))
    .filter((row) => row.category && row.ncm);
}

function normalizePriceDisplaySettings(input = {}) {
  const discountPercent = Number(input.discountPercent ?? input.discount_percent ?? PRICE_DISPLAY_DEFAULTS.discountPercent);
  const boundedDiscount = Number.isFinite(discountPercent)
    ? Math.min(95, Math.max(0, roundMoney(discountPercent)))
    : PRICE_DISPLAY_DEFAULTS.discountPercent;
  const discountLabel = String(input.discountLabel ?? input.discount_label ?? PRICE_DISPLAY_DEFAULTS.discountLabel).trim();
  const regularLabel = String(input.regularLabel ?? input.regular_label ?? PRICE_DISPLAY_DEFAULTS.regularLabel).trim();
  const labelNameMaxFontSize = Number(input.labelNameMaxFontSize ?? input.label_name_max_font_size ?? PRICE_DISPLAY_DEFAULTS.labelNameMaxFontSize);
  return {
    enabled: Boolean(input.enabled),
    discountPercent: boundedDiscount,
    discountLabel: discountLabel || PRICE_DISPLAY_DEFAULTS.discountLabel,
    regularLabel: regularLabel || PRICE_DISPLAY_DEFAULTS.regularLabel,
    labelNameMaxFontSize: Number.isFinite(labelNameMaxFontSize)
      ? Math.min(72, Math.max(8, Math.round(labelNameMaxFontSize * 10) / 10))
      : PRICE_DISPLAY_DEFAULTS.labelNameMaxFontSize
  };
}

export function normalizeTriageTransferSettings(input = {}) {
  const defaults = DEFAULT_TRIAGE_TRANSFER_SETTINGS;
  const defaultOriginDeposit = String(input.defaultOriginDeposit ?? input.default_origin_deposit ?? defaults.defaultOriginDeposit).trim();
  const destinations = normalizeTriageTransferDestinations(input.destinations || defaults.destinations);
  const wmsDeposits = normalizeWmsDeposits(input.wmsDeposits || input.wms_deposits || defaults.wmsDeposits || []);
  const destinationCodes = new Set(destinations.map((item) => item.code));
  const diagnosisOptions = normalizeTriageDiagnosisOptions(input.diagnosisOptions || input.diagnosis_options || defaults.diagnosisOptions, {
    defaultOriginDeposit,
    destinationCodes,
    destinations
  });
  return {
    enabled: input.enabled === undefined ? defaults.enabled : Boolean(input.enabled),
    defaultOriginDeposit,
    destinations,
    diagnosisOptions,
    wmsDeposits
  };
}

function triageDestinationWmsConfig(settings, depositName) {
  const expected = normalizeWmsDepositKey(depositName);
  return expected ? (settings?.wmsDeposits || []).find((item) => normalizeWmsDepositKey(item.depositName) === expected) || null : null;
}

function normalizeWmsDepositKey(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeTriageTransferDestinations(input = []) {
  const rows = Array.isArray(input) ? input : [];
  const normalized = [];
  const seen = new Set();
  for (const row of rows) {
    const code = normalizeCode(row?.code || row?.value || row?.destination || row?.label);
    const label = String(row?.label || row?.name || row?.code || "").trim();
    const depositName = String(row?.depositName ?? row?.deposit_name ?? row?.deposito ?? label).trim();
    if (!code || seen.has(code)) continue;
    if (code.length > 40) throw new Error("Codigo de destino deve ter no maximo 40 caracteres.");
    normalized.push({ code, label: label || code, depositName, exit: Boolean(row?.exit) });
    seen.add(code);
  }
  if (!normalized.length) throw new Error("Cadastre pelo menos um destino de triagem.");
  return normalized;
}

function normalizeTriageDiagnosisOptions(input = [], { defaultOriginDeposit = "", destinationCodes = new Set(), destinations = [] } = {}) {
  const rows = Array.isArray(input) ? input : [];
  const normalized = [];
  const seen = new Set();
  for (const row of rows) {
    const code = normalizeCode(row?.code || row?.value || row?.diagnosisCondition || row?.label);
    const label = String(row?.label || row?.name || row?.code || "").trim();
    const destination = normalizeCode(row?.destination || row?.destinationCode || row?.destino);
    const transferEnabled = row?.transferEnabled === undefined && row?.transfer_enabled === undefined ? true : Boolean(row?.transferEnabled ?? row?.transfer_enabled);
    const depositOrigin = String(row?.depositOrigin ?? row?.deposit_origin ?? row?.depositoOrigem ?? defaultOriginDeposit).trim();
    const depositDestination = String(row?.depositDestination ?? row?.deposit_destination ?? row?.depositoDestino ?? destinationDepositName({ destinations }, destination)).trim();
    if (!code || seen.has(code)) continue;
    if (code.length > 60) throw new Error("Codigo de laudo deve ter no maximo 60 caracteres.");
    if (!destination || !destinationCodes.has(destination)) throw new Error(`Destino invalido para o laudo ${label || code}.`);
    if (transferEnabled && (!depositOrigin || !depositDestination)) throw new Error(`Configure origem e destino Bling para o laudo ${label || code}.`);
    normalized.push({
      code,
      label: label || code,
      destination,
      transferEnabled,
      depositOrigin,
      depositDestination,
      requireAcceptance: row?.requireAcceptance === undefined && row?.require_acceptance === undefined ? true : Boolean(row?.requireAcceptance ?? row?.require_acceptance)
    });
    seen.add(code);
  }
  if (!normalized.length) throw new Error("Cadastre pelo menos uma opcao de laudo.");
  return normalized;
}

function normalizeTriageDiagnosisCondition(value, { allowEmpty = false } = {}) {
  const condition = normalizeCode(value);
  if (!condition && allowEmpty) return "";
  if (!condition) throw new Error("Diagnostico invalido.");
  if (condition.length > 60) throw new Error("Diagnostico deve ter no maximo 60 caracteres.");
  return condition;
}

function normalizeTriageDiagnosisPhoto(value) {
  if (Array.isArray(value) || (typeof value === "string" && value.trim().startsWith("["))) {
    let values;
    try { values = Array.isArray(value) ? value : JSON.parse(value); } catch { throw new Error("Lista de fotos invalida."); }
    if (!Array.isArray(values) || values.some((photo) => typeof photo !== "string" || photo.trim().startsWith("["))) throw new Error("Lista de fotos invalida.");
    const photos = values.map(normalizeTriageDiagnosisPhoto).filter(Boolean);
    const result = photos.length > 1 ? JSON.stringify(photos) : photos[0] || "";
    if (result.length > 7 * 1024 * 1024) throw new Error("As fotos devem somar ate 5 MB.");
    return result;
  }
  const photo = String(value || "").trim();
  if (!photo) return "";
  if (photo.length > 7 * 1024 * 1024) throw new Error("A foto do laudo deve ter ate 5 MB.");
  if (/^data:image\/(png|jpe?g|webp);base64,[a-z0-9+/=]+$/i.test(photo)) return photo;
  if (/^https?:\/\/\S+$/i.test(photo)) return photo;
  throw new Error("Foto do laudo invalida. Envie uma imagem JPG, PNG ou WebP.");
}

async function getPrivateUserBlingIntegration(userId) {
  if (hasPostgres()) {
    const result = await query("select * from bling_integrations where user_id = $1 limit 1", [userId]);
    return result.rows[0] ? blingIntegrationFromRow(result.rows[0]) : null;
  }

  const db = await readDb();
  return (db.blingIntegrations || []).find((integration) => integration.userId === userId) || null;
}

function normalizeBlingIntegration(userId, input = {}, existing = null) {
  const clientId = String(input.clientId ?? existing?.clientId ?? "").trim();
  const clientSecret = String(input.clientSecret || existing?.clientSecret || "").trim();
  const accessToken = String(input.accessToken || existing?.accessToken || "").trim();
  const refreshToken = String(input.refreshToken || existing?.refreshToken || "").trim();
  const tokenExpiresAt = normalizeOptionalIso(input.tokenExpiresAt ?? existing?.tokenExpiresAt ?? null);

  if (!clientId) throw new Error("Informe o Client ID do Bling.");

  return {
    userId,
    clientId,
    clientSecret,
    accessToken,
    refreshToken,
    tokenExpiresAt,
    updatedAt: new Date().toISOString()
  };
}

function normalizeBlingAppConfig(input = {}) {
  return {
    clientId: String(input.clientId || "").trim(),
    clientSecret: String(input.clientSecret || "").trim()
  };
}

function publicBlingAppConfig(appConfig) {
  return {
    configured: Boolean(appConfig?.clientId && appConfig?.clientSecret),
    clientId: appConfig?.clientId || "",
    hasClientSecret: Boolean(appConfig?.clientSecret)
  };
}

function publicBlingIntegration(integration) {
  if (!integration) {
    return {
      connected: false,
      clientId: "",
      hasClientSecret: false,
      hasAccessToken: false,
      hasRefreshToken: false,
      tokenExpiresAt: null,
      updatedAt: null
    };
  }

  return {
    connected: Boolean(integration.accessToken && integration.refreshToken),
    clientId: integration.clientId,
    hasClientSecret: Boolean(integration.clientSecret),
    hasAccessToken: Boolean(integration.accessToken),
    hasRefreshToken: Boolean(integration.refreshToken),
    tokenExpiresAt: integration.tokenExpiresAt || null,
    updatedAt: integration.updatedAt
  };
}

function normalizeOptionalIso(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Data de expiracao do token invalida.");
  return date.toISOString();
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
