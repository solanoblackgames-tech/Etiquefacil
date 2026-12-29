import express from "express";
import session from "express-session";
import pgSession from "connect-pg-simple";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import PDFDocument from "pdfkit";
import XLSX from "xlsx";
import { pareamentoCelular } from "./celular-pareamento.js";
import { registrarRotasVideoLaudo } from "./triage-videos-rotas.js";
import { registrarRotasChaveLote } from "./chave-lote.js";
import { DIAS_RETENCAO_VIDEO } from "./triage-videos.js";
import { codigoDoScan, pareamentoAgrupamento, registrarRotasCelularAgrupamento } from "./celular-agrupamento.js";
import { respostaDaBipagemSemFotos } from "./transfer-scan-resposta.js";
import { leitorCelular, registrarRotasCelularLeitor } from "./celular-leitor.js";
import { createPublicLaudoHandlers, hostOfUrl, isPublicHost, isValidPublicBaseUrl, resolvePublicBaseUrl } from "./public-laudo.js";
import { buildAuctionReportPdf, buildAuctionReportRows, buildAuctionReportXlsx } from "./auction-report.js";
import { prepareTriagePhotoExport } from "./triage-photo-export.js";
import { buildTransferFilesArchive } from "./transfer-files-export.js";
import QRCode from "qrcode";
import { privateClassRoutes, attachPrivateClassPallets } from "./private-class-routes.js";
import { hasPrivateClassAccess, registerPrivateClassLot, withClassState } from "./private-class-labels.js";
import { syncClassLotSupplier } from "./class-lot-supplier.js";
import "dotenv/config";
import {
  blingCategoryMappingKey,
  deleteBlingProductBySku,
  createBlingAuctionKit,
  forgetBlingDeposits,
  listBlingDeposits,
  listBlingProductCategories,
  listBlingSalesOrdersForStore,
  getBlingShippingLabelPdf,
  getBlingStockBalancesForSkus,
  listBlingSalesChannels,
  listBlingSalesChannelsForDeposit,
  findBlingProductForWms,
  checkBlingConnection,
  getBlingCompany,
  lookupBlingProductForTriage,
  refreshBlingIntegrationToken,
  revokeBlingIntegrationTokens,
  syncBlingProducts,
  syncBlingStockBalances,
  syncBlingStockEntries,
  syncBlingStockMovement,
  prepareBlingWmsInventoryEntry,
  isRejectedBlingStockEntry,
  BlingTransferUnconfirmedError,
  syncBlingStockTransfers,
  updateExistingBlingProducts,
  updateBlingProductFromTriage,
  createBlingSalesReader
} from "./bling-api.js";
import { buildManualTvSales, createTvSalesSync } from "./tv-sales.js";
import { BLING_STOCK_TRANSFER_HEADERS, buildBlingCsv, buildBlingStockEntryCsv, buildBlingStockTransferRows, importSpecialistWorkbook, importUnifiedLotWorkbook, parseNumber, roundMoney } from "./domain.js";
import { getBlingTokenRateLimiter } from "./bling-rate-limit.js";
import { isBlingAuthorizationFailure, withBlingAuthorizationFailure } from "./bling-connection-status.js";
import { buildRuntimeConfig } from "./config.js";
import { createSender, initGlobalview } from "./globalview.js";
import { clientErrorRoute, noteApiError, observeApi, processHandlers, rememberSessionUser } from "./globalview-express.js";
import { DEFAULT_NCM_BY_CATEGORY } from "./ncm-categories.js";
import { confirmTotalAndQueue, dispatchBagAndSync, recordBagMissingTriage, operatorActorId, receivePieceAndSync, receiveScanForOperator, runStockTransferJob, syncTransferLotToBling } from "./bag-dispatch.js";
import { bagForceReceiveRefusal, bagManualBlingRefusal, findTriageDiagnosisOption, transferItemsForBling, transferQrPath } from "./bags.js";
import { sessionUserGuard } from "./session-user-guard.js";
import { isLaudoViewer, laudoViewerGate } from "./so-laudos.js";
import { buildSecuritySealsPdf, fullPageSealQuantity, normalizeSecuritySealOptions } from "./security-seals.js";
import { buildWmsLocationLabelsPdf, buildWmsPositionCodes, normalizeExpeditionDocument, normalizeWmsDeposit } from "./wms-labels.js";
import { buildPickingReportPage, buildShippingLabelPrintPage, buildShippingLabelWithDanfeKey } from "./shipping-labels.js";
import {
  addImportedRzsToLot,
  addDiverseLotItem,
  canDeleteTriageItem,
  getTriageDeletePolicy,
  confirmPublicTransferLotTotal,
  completeWmsExpeditionOrder,
  createExternalExcess,
  createDiverseLot,
  createLabel,
  createWmsExpeditionOrder,
  createTriageItem,
  createOrUpdateTriageTransfer,
  createTransferLot,
  createLotFromImport,
  findOwnerIdByLotKeyHash,
  getLotKeyStatus,
  recordLotKeyUse,
  revokeLotKey,
  saveLotKey,
  createManualExternalExcess,
  createOperator,
  createOperatorInvite,
  createUser,
  promoteUserToAdmin,
  updateOperatorAccountAdmin,
  deleteOperatorForOwner,
  deleteExternalExcess,
  deleteTriageItem,
  deleteUserBlingIntegration,
  deleteCatalogProductForAdmin,
  deleteLotProductRegistration,
  dismissLotProductBlingAlert,
  deleteUser,
  deleteUserLot,
  deleteLotRzItem,
  deleteBag,
  deleteTransferLotItem,
  decrementDiverseLotItemQuantity,
  decrementTransferLotItem,
  decrementLotRzScan,
  ensureStore,
  ensureActiveSkuReservation,
  enqueueBlingSyncJob,
  forceReceivePublicTransferLotScan,
  getBlingAppConfig,
  getLotBlingData,
  getOperatorInvite,
  getPgPool,
  getExternalExcessProduct,
  getPublicTransferLotDetail,
  getStoreHealth,
  getTriageItem,
  getTriageItemByPublicToken,
  publicTokenFromScan,
  getTriageStats,
  listTriageStatsItems,
  listTriageStatsRows,
  getOperationalDashboardStats,
  getTransferLotDetail,
  getTriageTransferLot,
  getPublicUserById,
  getUserProductWithLot,
  findKnownProductCategory,
  getUserBlingCredentials,
  getUserBlingIntegration,
  getUserConferenceSettings,
  getUserPriceDisplaySettings,
  getUserTriageTransferSettings,
  getUserLotDetail,
  getUserLotSummaries,
  hasPostgres,
  incrementLotRzItemScan,
  linkLotRzItemCode,
  listDueBlingSyncJobs,
  listTransferLots,
  listWmsExpedition,
  BLING_PRIMARY_ACCOUNT,
  deleteBlingAccountIntegration,
  getBlingAccountCredentials,
  getBlingAccountIntegration,
  getBlingCategoryMappings,
  normalizeBlingAccount,
  saveBlingAccountIntegration,
  saveBlingCategoryMappings,
  listWmsMovements,
  listWmsStock,
  registerWmsInventory,
  revalidateWmsPendingSkus,
  transitionWmsBlingEntry,
  WMS_BLING_ENTRY_JOB,
  relocateWmsUnits,
  suggestWmsLocationsForCode,
  markBlingSyncJobFailed,
  hasStartedStockTransfer,
  saveStockTransferProgress,
  resumeUserBlingSyncJobs,
  markBlingSyncJobSucceeded,
  markTransferLotSynced,
  closeBagWithMissing,
  undoBagTotalConfirmation,
  reserveBlingKitName,
  countCatalogProductsForAdmin,
  listCatalogProductsForAdmin,
  listCatalogRequestsForAdmin,
  listLotsForAdmin,
  listOperatorsForUser,
  listTriageDiagnosisHistory,
  listTriageItems,
  listRejectedCatalogRequestsForAdmin,
  listBlingIntegrationsForAdmin,
  listUsersForAdmin,
  lookupTriageItemByScan,
  lookupTriageProduct,
  recordOperatorActivity,
  recordWorkspaceActivity,
  listPalletClosures,
  getPalletClosure,
  closePallet,
  reopenPallet,
  receivePublicTransferLotScan,
  receiveTransferLotScan,
  registerBagDispatch,
  releaseTransferLotForStore,
  setTransferItemPhoto,
  transferMissingPhotoRefusal,
  reportTransferLotDivergence,
  reviewCatalogRequest,
  reviewCatalogRequests,
  scanLotRz,
  scanTransferLot,
  scanWmsExpeditionPick,
  searchProducts,
  splitLotProduct,
  suggestNoSheetProducts,
  suggestCatalogUpdate,
  undoPublicTransferLotScan,
  updateLotProductBlingAlerts,
  updateNoSheetSuggestions,
  updateLotProduct,
  updateUserLotDetails,
  updateUserLotAuction,
  updateUserLotAutoPallet,
  assertAuctionSkuPrefixFree,
  updateUserLotOperatorVisibility,
  isUserLotHiddenFromOperators,
  updateOperatorTriageAccess,
  updateOperatorTransferAccess,
  updateOperatorStockTransferAcceptanceAccess,
  updateOperatorAcceptedDeposits,
  updateOperatorStatsAccess,
  updateOperatorLargeQrLabelAccess,
  updateOperatorViewSalePriceAccess,
  updateOperatorViewCostPriceAccess,
  updateOperatorForOwner,
  ensureTriageItemAuction,
  listLotAuctionTriageItems,
  updateTriageDiagnosis,
  updateTriageItemDetails,
  updateTriageSale,
  updateProductRegistrationFromTriage,
  updateUserTriageAccessForAdmin,
  updateUserTransferAccessForAdmin,
  updateUserStockTransferAcceptanceAccessForAdmin,
  updateUserOperatorStatsAccessForAdmin,
  updateUserViewSalePriceAccessForAdmin,
  updateUserViewCostPriceAccessForAdmin,
  updateOperatorPasswordForOwner,
  updateUserPassword,
  saveUserBlingIntegration,
  saveUserConferenceSettings,
  saveUserPriceDisplaySettings,
  saveUserTriageTransferSettings,
  saveBlingAppConfig,
  acceptOperatorInvite,
  verifyUser,
  userCanAcceptDeposit,
  getTvDashboardStats,
  getTvOperatorRanking,
  getTvSalesCache,
  getTvSalesManual,
  saveTvSalesManual,
  saveTvSalesCache,
  addTriageVideo,
  listTriageVideos,
  getTriageVideo,
  deleteTriageVideo,
  purgeOldTriageVideos,
  getTvDashboardToken,
  rotateTvDashboardToken,
  findUserIdByTvDashboardToken
} from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });
const config = buildRuntimeConfig();
// globalview: sem GLOBALVIEW_URL e GLOBALVIEW_INGEST_KEY nada é enviado.
initGlobalview(
  createSender({
    url: config.globalviewUrl,
    key: config.globalviewKey,
    appVersion: process.env.SOURCE_COMMIT || process.env.npm_package_version || undefined,
    environment: config.nodeEnv
  })
);
processHandlers();
const PostgresSessionStore = pgSession(session);
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const ADMIN_PASSWORD_HASH = String(process.env.ADMIN_PASSWORD_HASH || "").trim();
const EXPEDITION_LABEL_CACHE_MS = 30 * 60 * 1000;
const WMS_BLING_LOOKUP_TIMEOUT_MS = 6000;
const WMS_BLING_COMPARE_MAX_SKUS = 500;
const expeditionLabelCache = new Map();
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const loginFailures = new Map();
const LARGE_QR_LABEL_EMAIL = "solanoblackgames@gmail.com";
const BLING_AUTHORIZATION_REQUIRED = "BLING_AUTHORIZATION_REQUIRED";
const BLING_STOCK_DEPOSIT = process.env.BLING_STOCK_DEPOSIT || "Geral";
const usePgSessionStore = hasPostgres();
const ADMIN_USER = {
  id: "backoffice-admin",
  tenantId: "backoffice",
  tenantName: "Back Office",
  name: "Back Office",
  email: ADMIN_EMAIL,
  role: "admin"
};

app.set("trust proxy", config.trustProxy);
// globalview: observa as respostas da /api desde o início, para ver também falhas do JSON e da sessão
// (ex.: banco fora do ar). Fica antes do embrulho de res.json mais abaixo.
app.use("/api", observeApi({ tenantIds: config.globalviewTenantIds }));
app.use(express.json({ limit: "8mb" }));
app.use(express.urlencoded({ extended: true, limit: "8mb" }));
app.use(
  session({
    secret: config.sessionSecret,
    store: usePgSessionStore
      ? new PostgresSessionStore({
          pool: getPgPool(),
          createTableIfMissing: true
        })
      : undefined,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: config.cookieSecure,
      maxAge: 1000 * 60 * 60 * 12
    }
  })
);
// globalview: guarda quem estava logado no início (o logout apaga a sessão) e recebe erros do navegador.
app.use("/api", rememberSessionUser());
// Aba aberta com um usuario e login trocado em outra aba: recusa antes de gravar no nome errado.
app.use("/api", sessionUserGuard());
// Login "So laudos": antes dos arquivos estaticos e de todas as rotas; so passa o que o modulo libera.
app.use(laudoViewerGate({ refreshUser: refreshSessionUser, findItem: lookupTriageItemByScan, getLabel: laudoLabel, findGrouping: findGroupingForLaudoViewer }));
clientErrorRoute(app, { tenantIds: config.globalviewTenantIds });
app.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body) => originalJson(sanitizeOperatorCostPayload(req, body));
  next();
});
app.get("/", (req, res, next) => {
  if (!req.query.code && !req.query.error) return next();
  return requireAuth(req, res, () =>
    requireOwner(req, res, () => handleBlingOAuthCallback(req, res, getBlingRootRedirectUri(req)))
  );
});
app.use((req, res, next) => {
  if (["/", "/index.html", "/app.js", "/styles.css"].includes(req.path)) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
  }
  next();
});
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/api/config", (req, res) => {
  res.json({ downloadMode: config.downloadMode });
});

app.post("/api/labels/qr", requireAuth, async (req, res) => {
  try {
    await refreshSessionUser(req);
    const value = String(req.body?.value || "").trim();
    if (!value) throw new Error("Informe o codigo para gerar o QR Code.");
    const dataUrl = await QRCode.toDataURL(value, { margin: 1, width: 520, errorCorrectionLevel: "M" });
    res.json({ dataUrl });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/healthz", async (req, res) => {
  res.set("X-Etiquefacil-WMS-Bling", "inventory-entry");
  try {
    res.set("X-Etiquefacil-Bling-Sync", "oauth-v3");
    res.json(await getStoreHealth());
  } catch (error) {
    res.status(503).json({ ok: false, error: error.message });
  }
});

app.get("/api/me", async (req, res) => {
  try {
    res.json({ user: await refreshSessionUser(req) });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/register", async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) throw new Error("Informe nome, e-mail e senha.");
    const user = await userWithLargeQrLabelAccess(await createUser({ name, email, password }));
    req.session.user = user;
    res.json({ user });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const attemptKey = loginAttemptKey(req);
    const lockedForMs = loginLockRemainingMs(attemptKey);
    if (lockedForMs > 0) {
      const minutes = Math.ceil(lockedForMs / 60000);
      return res.status(429).json({ error: `Muitas tentativas de login. Tente novamente em ${minutes} min.` });
    }

    if (await isAdminLogin(req.body.email, req.body.password)) {
      loginFailures.delete(attemptKey);
      req.session.user = ADMIN_USER;
      return res.json({ user: ADMIN_USER });
    }

    const user = await userWithLargeQrLabelAccess(await verifyUser(req.body.email || "", req.body.password || ""));
    if (!user) {
      registerLoginFailure(attemptKey);
      return res.status(401).json({ error: "Login ou senha inválidos." });
    }
    loginFailures.delete(attemptKey);
    req.session.user = user;
    await recordOperatorActivity(user, "login");
    res.json({ user });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/admin/users", requireAdmin, async (req, res) => {
  res.json({ users: await listUsersForAdmin() });
});

app.get("/api/admin/bling-integrations", requireAdmin, async (req, res) => {
  res.json({ integrations: await listBlingIntegrationsForAdmin() });
});

app.delete("/api/admin/bling-integrations/:userId", requireAdmin, async (req, res) => {
  try {
    res.json(await revokeAndDeleteUserBlingIntegration(req.params.userId));
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/admin/lots", requireAdmin, async (req, res) => {
  res.json({ lots: await listLotsForAdmin() });
});

app.get("/api/admin/catalog-requests", requireAdmin, async (req, res) => {
  res.json({ requests: await listCatalogRequestsForAdmin() });
});

app.get("/api/admin/catalog-rejected-requests", requireAdmin, async (req, res) => {
  res.json({ requests: await listRejectedCatalogRequestsForAdmin() });
});

app.get("/api/admin/catalog-products", requireAdmin, async (req, res) => {
  const [products, matching] = await Promise.all([
    listCatalogProductsForAdmin(req.query.q),
    countCatalogProductsForAdmin(req.query.q)
  ]);
  res.json({ products, matching });
});

app.get("/api/admin/catalog-products/count", requireAdmin, async (req, res) => {
  res.json({ total: await countCatalogProductsForAdmin() });
});

app.delete("/api/admin/catalog-products/:productId", requireAdmin, async (req, res) => {
  try {
    res.json(await deleteCatalogProductForAdmin(req.params.productId));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/admin/catalog-requests/bulk-review", requireAdmin, async (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length) throw new Error("Nenhuma sugestao selecionada.");
    if (items.length > 200) throw new Error("Envie no maximo 200 sugestoes por vez.");
    res.json(await reviewCatalogRequests(items, req.body?.action));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/admin/catalog-requests/:requestId/:action", requireAdmin, async (req, res) => {
  try {
    res.json(await reviewCatalogRequest(req.params.requestId, req.params.action, { selectedCheckId: req.body?.selectedCheckId }));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/admin/users", requireAdmin, async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) throw new Error("Informe nome, e-mail e senha.");
    const user = await createUser({ name, email, password });
    res.json({ user });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/admin-access", requireAdmin, async (req, res) => {
  try {
    res.json(await promoteUserToAdmin(req.params.userId));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/password", requireAdmin, async (req, res) => {
  try {
    res.json(await updateUserPassword(req.params.userId, req.body.password));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/triage-access", requireAdmin, async (req, res) => {
  try {
    res.json(await updateUserTriageAccessForAdmin(req.params.userId, Boolean(req.body?.triageAccess)));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/transfer-access", requireAdmin, async (req, res) => {
  try {
    res.json(await updateUserTransferAccessForAdmin(req.params.userId, Boolean(req.body?.transferAccess)));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/stock-transfer-acceptance-access", requireAdmin, async (req, res) => {
  try {
    res.json(await updateUserStockTransferAcceptanceAccessForAdmin(req.params.userId, Boolean(req.body?.stockTransferAcceptanceAccess)));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/operator-stats-access", requireAdmin, async (req, res) => {
  try {
    res.json(await updateUserOperatorStatsAccessForAdmin(req.params.userId, Boolean(req.body?.operatorStatsAccess)));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/view-sale-price-access", requireAdmin, async (req, res) => {
  try {
    res.json(await updateUserViewSalePriceAccessForAdmin(req.params.userId, Boolean(req.body?.viewSalePriceAccess)));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/admin/users/:userId/view-cost-price-access", requireAdmin, async (req, res) => {
  try {
    res.json(await updateUserViewCostPriceAccessForAdmin(req.params.userId, Boolean(req.body?.viewCostPriceAccess)));
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/admin/users/:userId", requireAdmin, async (req, res) => {
  try {
    res.json(await deleteUser(req.params.userId));
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots", requireAuth, async (req, res) => {
  try {
    await recordOperatorActivity(req.session.user, "view_lots");
    const lots = await getUserLotSummaries(workspaceUserId(req));
    res.json({ lots: isOperatorSession(req) ? lots.filter((lot) => !lot.ocultoOperadores) : lots });
  } catch (error) {
    sendError(res, error);
  }
});

// Lotes ocultos nao podem ser abertos nem receber entradas de operadores.
app.use("/api/lots/:lotId", async (req, res, next) => {
  if (!req.session?.user || !isOperatorSession(req)) return next();
  try {
    if (await isUserLotHiddenFromOperators(workspaceUserId(req), req.params.lotId)) {
      return res.status(403).json({ error: "Este lote nao esta ativo na producao." });
    }
    next();
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/template", requireAuth, requireOwner, async (req, res) => {
  const workbook = buildLotImportTemplateWorkbook();
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="modelo-importacao-lote-etiquefacil.xlsx"');
  res.send(buffer);
});

app.get("/api/diverse-lots/suggestions-template", requireAuth, requireOwner, async (req, res) => {
  const workbook = buildNoSheetSuggestionTemplateWorkbook();
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="modelo-sugestoes-lote-avulso.xlsx"');
  res.send(buffer);
});

app.get("/api/qr.svg", requireAuth, async (req, res) => {
  try {
    const value = String(req.query.value || "").trim();
    if (!value) throw new Error("Informe o valor do QR.");
    const svg = await QRCode.toString(value, { type: "svg", margin: 1, width: 260, errorCorrectionLevel: "M" });
    res.setHeader("Content-Type", "image/svg+xml");
    res.send(svg);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/operators", requireAuth, requireOperatorStatsAccess, async (req, res) => {
  res.json({
    operators: await listOperatorsForUser(workspaceUserId(req), {
      startDate: req.query.startDate,
      endDate: req.query.endDate
    })
  });
});

app.post("/api/operators", requireAuth, requireOwner, async (req, res) => {
  try {
    const { name, email, password, soLaudos } = req.body;
    if (!name || !email || !password) throw new Error("Informe nome, e-mail e senha.");
    res.json({ operator: await createOperator({ ownerUserId: workspaceUserId(req), name, email, password, soLaudos: soLaudos === true || soLaudos === "on" }) });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/account-admin-access", requireAuth, requireOwner, async (req, res) => {
  try {
    if (req.params.operatorUserId === req.session.user.id) return res.status(403).json({ error: "Voce nao pode alterar seu proprio acesso." });
    if (typeof req.body.accountAdminAccess !== "boolean") return res.status(400).json({ error: "Informe o acesso administrativo." });
    res.json(await updateOperatorAccountAdmin({ ownerUserId: workspaceUserId(req), operatorUserId: req.params.operatorUserId, accountAdminAccess: req.body.accountAdminAccess }));
  } catch (error) { sendError(res, error); }
});

app.patch("/api/operators/:operatorUserId", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await updateOperatorForOwner({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      name: req.body?.name,
      email: req.body?.email,
      operatorCode: req.body?.operatorCode
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/triage-access", requireAuth, requireOwner, requireTriageAccess, async (req, res) => {
  try {
    res.json(await updateOperatorTriageAccess({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      triageAccess: Boolean(req.body?.triageAccess)
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/transfer-access", requireAuth, requireOwner, requireTransferAccess, async (req, res) => {
  try {
    res.json(await updateOperatorTransferAccess({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      transferAccess: Boolean(req.body?.transferAccess)
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/stock-transfer-acceptance-access", requireAuth, requireOwner, requireOwnerFeature("stockTransferAcceptanceAccess", "Entrada WMS nao liberada para esta conta."), async (req, res) => {
  try {
    res.json(await updateOperatorStockTransferAcceptanceAccess({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      stockTransferAcceptanceAccess: Boolean(req.body?.stockTransferAcceptanceAccess)
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/accepted-deposits", requireAuth, requireOwner, requireOwnerFeature("stockTransferAcceptanceAccess", "Entrada WMS nao liberada para esta conta."), async (req, res) => {
  try {
    res.json(await updateOperatorAcceptedDeposits({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      acceptedDeposits: req.body?.acceptedDeposits || req.body?.depositos || []
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/operator-stats-access", requireAuth, requireOwner, requireOwnerFeature("operatorStatsAccess", "Operadores e estatisticas nao liberados para esta conta."), async (req, res) => {
  try {
    res.json(await updateOperatorStatsAccess({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      operatorStatsAccess: Boolean(req.body?.operatorStatsAccess)
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/large-qr-label-access", requireAuth, requireOwner, requireLargeQrLabelOwnerAccess, async (req, res) => {
  try {
    res.json(await updateOperatorLargeQrLabelAccess({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      largeQrLabelAccess: Boolean(req.body?.largeQrLabelAccess)
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/view-sale-price-access", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await updateOperatorViewSalePriceAccess({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      viewSalePriceAccess: Boolean(req.body?.viewSalePriceAccess)
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorUserId/view-cost-price-access", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await updateOperatorViewCostPriceAccess({
      ownerUserId: workspaceUserId(req),
      operatorUserId: req.params.operatorUserId,
      viewCostPriceAccess: Boolean(req.body?.viewCostPriceAccess)
    }));
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/operators/:operatorId/password", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await updateOperatorPasswordForOwner(workspaceUserId(req), req.params.operatorId, req.body.password));
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/operators/:operatorUserId", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await deleteOperatorForOwner(workspaceUserId(req), req.params.operatorUserId));
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/profile/conference-settings", requireAuth, async (req, res) => {
  try {
    res.json({ settings: await getUserConferenceSettings(workspaceUserId(req)) });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/profile/conference-settings", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json({ settings: await saveUserConferenceSettings(workspaceUserId(req), req.body || {}) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/profile/ncm-categories/template", requireAuth, requireOwner, async (req, res) => {
  try {
    const settings = await getUserConferenceSettings(workspaceUserId(req));
    const workbook = buildNcmCategoryWorkbook(settings.ncmByCategory?.length ? settings.ncmByCategory : DEFAULT_NCM_BY_CATEGORY);
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="base-categoria-ncm-etiquefacil.xlsx"');
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/profile/ncm-categories", requireAuth, requireOwner, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) throw new Error("Envie uma planilha .xlsx com as colunas Categoria e NCM.");
    const ncmByCategory = parseNcmCategoryFile(req.file);
    const current = await getUserConferenceSettings(workspaceUserId(req));
    const settings = await saveUserConferenceSettings(workspaceUserId(req), { ...current, ncmByCategory });
    res.json({ settings, count: settings.ncmByCategory.length });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/profile/price-display-settings", requireAuth, async (req, res) => {
  try {
    res.json({ settings: await getUserPriceDisplaySettings(workspaceUserId(req)) });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/profile/price-display-settings", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json({ settings: await saveUserPriceDisplaySettings(workspaceUserId(req), req.body || {}) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/profile/triage-transfer-settings", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    res.json({ settings: await getUserTriageTransferSettings(workspaceUserId(req)) });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/profile/triage-transfer-settings", requireAuth, requireOwner, requireTriageAccess, async (req, res) => {
  try {
    res.json({ settings: await saveUserTriageTransferSettings(workspaceUserId(req), req.body || {}) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/triage/items", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    res.json({
      items: await withTriageListData(req, await listTriageItems(workspaceUserId(req), {
        lotId: req.query.lotId
      }))
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/triage/security-seals.pdf", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const options = normalizeSecuritySealOptions(req.query || {});
    const buffer = await buildSecuritySealsPdf(options);
    const firstCode = `${options.prefix}-${String(options.start).padStart(6, "0")}`;
    const fileName = `lacres-seguranca-${safeFileName(firstCode)}-${fullPageSealQuantity(options)}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/triage/stats", requireAuth, requireTriageAccess, requireOperatorStatsAccess, async (req, res) => {
  try {
    res.json({
      stats: await getTriageStats(workspaceUserId(req), {
        startDate: req.query.startDate,
        endDate: req.query.endDate,
        lotId: req.query.lotId,
        lotIds: req.query.lotIds
      })
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/triage/stats/items", requireAuth, requireTriageAccess, requireOperatorStatsAccess, async (req, res) => {
  try {
    res.json(await listTriageStatsItems(
      workspaceUserId(req),
      { startDate: req.query.startDate, endDate: req.query.endDate, lotId: req.query.lotId, lotIds: req.query.lotIds },
      {
        status: req.query.status || "",
        diagnosisCondition: req.query.diagnosisCondition || "",
        destination: req.query.destination || "",
        grade: req.query.grade,
        operatorId: req.query.operatorId || "",
        transferDestination: req.query.transferDestination || ""
      }
    ));
  } catch (error) {
    sendError(res, error);
  }
});

app.get(["/api/triage/stats/export.xlsx", "/api/triage/stats/export.zip"], requireAuth, requireTriageAccess, requireOperatorStatsAccess, async (req, res) => {
  try {
    const withPhotos = req.path.endsWith(".zip");
    const rows = await listTriageStatsRows(workspaceUserId(req), {
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      lotId: req.query.lotId,
      lotIds: req.query.lotIds,
      includePhotos: withPhotos,
      itemFilter: {
        status: req.query.status || "",
        diagnosisCondition: req.query.diagnosisCondition || "",
        destination: req.query.destination || "",
        grade: req.query.grade,
        operatorId: req.query.operatorId || "",
        transferDestination: req.query.transferDestination || ""
      }
    });
    const bundle = withPhotos ? prepareTriagePhotoExport(rows) : null;
    const workbook = buildTriageStatsExportWorkbook(rows, bundle?.photos);
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
    const lotNames = new Set(rows.map((row) => row.lot?.nomeArquivo).filter(Boolean));
    const filteredByLot = Boolean(req.query.lotId || req.query.lotIds);
    const lotName = lotNames.size === 1 ? [...lotNames][0] : filteredByLot ? "lotes-agrupados" : "todos-lotes";
    const cardName = req.query.diagnosisCondition || req.query.destination || req.query.status || req.query.operatorId || req.query.transferDestination
      || (req.query.grade !== undefined ? req.query.grade || "sem-grade" : "");
    const exportName = `${safeFileName(lotName)}${cardName ? `-${safeFileName(cardName)}` : ""}`;
    const fileName = `${exportName}-triagem-laudos.xlsx`;
    if (bundle) {
      bundle.zip.file(fileName, buffer);
      const archive = await bundle.zip.generateAsync({ type: "nodebuffer" });
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${exportName}-triagem-com-fotos.zip"`);
      res.send(archive);
      return;
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/dashboard/operations", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json({
      stats: await getOperationalDashboardStats(workspaceUserId(req), {
        startDate: req.query.startDate,
        endDate: req.query.endDate
      })
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/dashboard/tv-link", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json({ token: await getTvDashboardToken(workspaceUserId(req)) });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/dashboard/tv-link", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json({ token: await rotateTvDashboardToken(workspaceUserId(req)) });
  } catch (error) {
    sendError(res, error);
  }
});

// Vendas do painel lancadas a mao (copiadas dos dashboards do Bling) enquanto a leitura automatica nao funciona.
app.get("/api/dashboard/tv-sales-manual", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json({ manual: await getTvSalesManual(workspaceUserId(req)) });
  } catch (error) {
    sendError(res, error);
  }
});

app.put("/api/dashboard/tv-sales-manual", requireAuth, requireOwner, async (req, res) => {
  try {
    const manual = req.body?.manual ?? null;
    if (manual !== null && (typeof manual !== "object" || Array.isArray(manual))) {
      return res.status(400).json({ error: "Lancamento invalido: envie um objeto JSON." });
    }
    const userId = workspaceUserId(req);
    await saveTvSalesManual(userId, manual);
    tvDashboardCache.delete(userId);
    res.json({ manual, preview: buildManualTvSales(manual) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/painel-manual", (req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.sendFile(path.join(__dirname, "..", "public", "tv-manual.html"));
});

// Painel da TV: acesso somente leitura pelo token do link, sem login.
const tvDashboardCache = new Map();
const TV_DASHBOARD_CACHE_MS = 10 * 1000;
// Vendas do Bling (JZ + Ecommerce) para o rodizio da TV; sincroniza so com a TV aberta.
const tvSalesSync = createTvSalesSync({
  async getReader(userId, account) {
    const integration = await getRequiredBlingAccountCredentials(userId, account).catch(() => null);
    return integration ? createBlingSalesReader({ integration, saveIntegration: blingAccountSaver(userId, account) }) : null;
  },
  loadCache: getTvSalesCache,
  saveCache: saveTvSalesCache
});

app.get("/api/public/tv/:token", async (req, res) => {
  try {
    const userId = await findUserIdByTvDashboardToken(req.params.token);
    if (!userId) return res.status(404).json({ error: "Link do painel invalido ou substituido." });
    res.setHeader("Cache-Control", "no-store, max-age=0");
    let cached = tvDashboardCache.get(userId);
    if (!cached || Date.now() - cached.at >= TV_DASHBOARD_CACHE_MS) {
      const [stats, operators, manualSales] = await Promise.all([
        getTvDashboardStats(userId),
        getTvOperatorRanking(userId),
        getTvSalesManual(userId)
      ]);
      cached = { at: Date.now(), payload: { stats, operators }, manualSales };
      tvDashboardCache.set(userId, cached);
    }
    // Com vendas lancadas a mao, o painel nao consulta o Bling.
    const sales = cached.manualSales ? buildManualTvSales(cached.manualSales) : tvSalesSync.touch(userId);
    res.json({ ...cached.payload, sales });
  } catch (error) {
    sendError(res, error);
  }
});

// Celular bipa itens do agrupamento. Registrado antes das rotas /api/celular/:token e /celular/:token.
registrarRotasCelularAgrupamento(app, {
  pareamento: pareamentoAgrupamento,
  requireAuth,
  requireTransferAccess,
  workspaceUserId,
  publicBaseUrl,
  getTransferLotDetail,
  scan: scanTransferLotWithBlingFallback,
  decrement: decrementTransferLotItem,
  setPhoto: setTransferItemPhoto,
  loadUser: async (userId) => {
    if (userId === ADMIN_USER.id) return ADMIN_USER;
    return publicUserForId(userId);
  },
  hasTransferAccess: async (user) => user.role === "admin" || userHasWorkspaceFeature(user, "transferAccess"),
  recordActivity: recordOperatorActivity,
  publicTokenFromScan,
  sendError
});

// Celular como leitor de codigo de barras do PC. Tambem antes das rotas /api/celular/:token.
registrarRotasCelularLeitor(app, { leitor: leitorCelular, requireAuth, workspaceUserId, publicBaseUrl, sendError });

// Celular tira foto do laudo: PC pareia por QR (login), celular so usa o token.
app.post("/api/celular/pareamento", requireAuth, requireTriageAccess, (req, res) => {
  const { token, expiraEm } = pareamentoCelular.gerar({ userId: req.session.user.id, workspaceUserId: workspaceUserId(req) });
  res.json({ token, url: `${publicBaseUrl(req)}/celular/${token}`, expiraEm });
});

app.post("/api/celular/pareamento/:token/pc", requireAuth, (req, res) => {
  try {
    const userId = req.session.user.id;
    const { expiraEm } = pareamentoCelular.informarLaudoAberto(req.params.token, userId, req.body?.laudo);
    const fotos = pareamentoCelular.consumirFotos(req.params.token, userId);
    res.json({ fotos, expiraEm, celularConectado: pareamentoCelular.celularConectado(req.params.token), videosVersao: pareamentoCelular.videosVersao(req.params.token) });
  } catch (error) {
    sendError(res, error);
  }
});

// Video curto do laudo (so uso interno, apagado apos 60 dias): celular envia so com o token, grava direto no banco.
registrarRotasVideoLaudo(app, {
  pareamento: pareamentoCelular,
  store: { addTriageVideo, listTriageVideos, getTriageVideo, deleteTriageVideo },
  requireAuth,
  requireTriageAccess,
  workspaceUserId,
  sendError
});

app.get("/api/celular/:token/estado", (req, res) => {
  const estado = pareamentoCelular.estado(req.params.token);
  if (!estado) return res.status(404).json({ error: "QR vencido. Gere outro no PC." });
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, laudoAberto: estado.laudoAberto, pcConectado: estado.pcConectado });
});

app.post("/api/celular/:token/fotos", (req, res) => {
  try {
    res.json({ ok: true, ...pareamentoCelular.adicionarFoto(req.params.token, req.body || {}) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/celular/:token", (req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.sendFile(path.join(__dirname, "..", "public", "celular.html"));
});

app.get("/tv/:token", (req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.sendFile(path.join(__dirname, "..", "public", "tv.html"));
});

// Laudo publico de leilao (QR da etiqueta): sem login, so o token abre.
const publicLaudo = createPublicLaudoHandlers({
  getItem: getTriageItemByPublicToken,
  getLabel: laudoLabel
});
app.get("/p/:token", (req, res) => publicLaudo.page(req, res).catch((error) => sendError(res, error)));
app.get("/p/:token/foto/:n", (req, res) => publicLaudo.photo(req, res).catch((error) => sendError(res, error)));

app.get("/api/triage/wms-labels.pdf", requireAuth, requireOwner, requireTriageAccess, async (req, res) => {
  try {
    const options = normalizeWmsDeposit(req.query || {});
    const buffer = await buildWmsLocationLabelsPdf(options);
    const total = buildWmsPositionCodes(options).length;
    const fileName = `posicoes-wms-${safeFileName(options.prefix)}-${total}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

// Nomes dos laudos da conta (codigo -> nome configurado). Quem nao tem triagem (loja, recebimento de
// transferencia) tambem ve a coluna Diagnostico e precisa do nome configurado, nao do codigo antigo.
async function triageDiagnosisLabels(userId) {
  try {
    const settings = await getUserTriageTransferSettings(userId);
    return (settings.diagnosisOptions || []).map(({ code, label }) => ({ code, label }));
  } catch {
    return [];
  }
}

app.get("/api/triage/diagnosis-labels", requireAuth, async (req, res) => {
  res.json({ labels: await triageDiagnosisLabels(workspaceUserId(req)) });
});

app.get("/api/triage/settings", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    res.json({ settings: await getUserTriageTransferSettings(workspaceUserId(req)) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/triage/lookup", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const code = req.query.code || "";
    const triageItem = await lookupTriageItemByScan(userId, code);
    if (triageItem) {
      return res.json({
        item: await withTriageQrData(req, triageItem, { includeHistory: isOwnerSession(req), includeTransfer: true })
      });
    }

    const localProduct = await lookupTriageProduct(userId, code);
    // Bipagem usa cadastro local; Bling recebe depois de salvar.
    if (localProduct?.ambiguous) return res.json({ product: null, candidates: localProduct.candidates });
    res.json({ product: localProduct || null });
  } catch (error) {
    sendError(res, error);
  }
});

function isNotFoundLookupError(error) {
  const text = String(error?.message || "").toLowerCase();
  return error?.status === 404 || text.includes("nao encontrado") || text.includes("não encontrado") || text.includes("not found");
}

app.post("/api/triage/items", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const item = await createTriageItem({
      userId,
      createdByUserId: req.session.user?.id,
      operatorUserId: operatorUserId(req),
      payload: req.body || {}
    });
    if (item.openPending || item.scanned) {
      return res.json({
        item: await withTriageQrData(req, item, { includeHistory: isOwnerSession(req), includeTransfer: true }),
        openPending: Boolean(item.openPending),
        scanned: Boolean(item.scanned)
      });
    }
    await updateProductRegistrationFromTriage({ userId, item });
    await recordOperatorActivity(req.session.user, "triage_create", { code: item.code });
    // Cadastro confirmado: sincroniza sem atrasar a etiqueta.
    syncTriageItemToBling(userId, item).then((result) => {
      if (result?.ok === false && !result.skipped) console.warn("Bling pendente para etiqueta", item.code, result.error);
    }).catch((error) => console.error("Falha ao sincronizar etiqueta", item.code, error));
    res.json({ item: await withTriageQrData(req, item), bling: { ok: true, skipped: true, pending: true } });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/triage/items/:code", requireAuth, requireTriageViewOrStockTransferAcceptanceAccess, async (req, res) => {
  try {
    res.json({ item: await withTriageQrData(req, await getTriageItem(workspaceUserId(req), req.params.code), { includeHistory: isOwnerSession(req), includeTransfer: true }) });
  } catch (error) {
    sendError(res, error);
  }
});

function mergeTriageProductLookup(primary = {}, fallback = null) {
  if (!fallback) return primary;
  const merged = { ...primary };
  for (const field of ["descricao", "ean", "asin", "categoria", "subcategoria", "alturaCaixa", "larguraCaixa", "comprimentoCaixa", "pesoCaixa"]) {
    if (!hasLookupValue(merged[field]) && hasLookupValue(fallback[field])) merged[field] = fallback[field];
  }
  for (const field of ["valorUnit", "precoCusto"]) {
    if (Number(merged[field] || 0) <= 0 && Number(fallback[field] || 0) > 0) merged[field] = fallback[field];
  }
  if (!hasLookupValue(merged.productCode) && hasLookupValue(fallback.productCode)) merged.productCode = fallback.productCode;
  if (!hasLookupValue(merged.codigoBling2) && hasLookupValue(fallback.codigoBling2)) merged.codigoBling2 = fallback.codigoBling2;
  if (!hasLookupValue(merged.sku) && hasLookupValue(fallback.sku)) merged.sku = fallback.sku;
  return merged;
}

function hasLookupValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

app.patch("/api/triage/items/:code/sale", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const item = await updateTriageSale({ userId: workspaceUserId(req), code: req.params.code, payload: req.body || {} });
    await recordOperatorActivity(req.session.user, "triage_sale_update", { code: item.code });
    res.json({ item: await withTriageQrData(req, item, { includeHistory: isOwnerSession(req), includeTransfer: true }) });
  } catch (error) { sendError(res, error); }
});

app.patch("/api/triage/items/:code/details", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const item = await updateTriageItemDetails({
      userId,
      code: req.params.code,
      payload: req.body || {}
    });
    await updateProductRegistrationFromTriage({ userId, item });
    const bling = await syncTriageItemToBling(userId, item);
    await recordOperatorActivity(req.session.user, "triage_details_update", { code: item.code });
    res.json({ item: await withTriageQrData(req, item, { includeHistory: isOwnerSession(req), includeTransfer: true }), bling });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/triage/items/:code/diagnosis", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    await ensureTriageItemAuction(userId, req.params.code);
    const item = await updateTriageDiagnosis({
      userId,
      code: req.params.code,
      operatorUserId: operatorUserId(req) || req.session.user?.id,
      payload: req.body || {},
      photoOnly: String(req.body?.photoOnly || "") === "1"
    });
    const transfer = await createOrUpdateTriageTransfer({
      userId,
      item,
      createdByUserId: req.session.user?.id
    });
    await recordOperatorActivity(req.session.user, "triage_diagnosis", { code: item.code, destination: item.destination, diagnosisCondition: item.diagnosisCondition });
    res.json({ item: await withTriageQrData(req, item, { includeHistory: isOwnerSession(req), includeTransfer: true }), transfer });
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/triage/items/:code", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const item = await deleteTriageItem({
      userId: workspaceUserId(req),
      code: req.params.code,
      requesterUserId: req.session.user?.id,
      isOwner: isOwnerSession(req)
    });
    res.json({ ok: true, item });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/operator-invites", requireAuth, requireOwner, async (req, res) => {
  try {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const invite = await createOperatorInvite({
      ownerUserId: workspaceUserId(req),
      tokenHash: hashInviteToken(token),
      expiresAt
    });
    res.json({ invite, url: `${req.protocol}://${req.get("host")}/operadores/cadastro/${encodeURIComponent(token)}` });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/operator-invites/:token", async (req, res) => {
  try {
    res.json({ invite: await getOperatorInvite(hashInviteToken(req.params.token)) });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/operator-invites/:token/accept", async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) throw new Error("Informe nome, e-mail e senha.");
    const user = await acceptOperatorInvite({ tokenHash: hashInviteToken(req.params.token), name, email, password });
    req.session.user = user;
    await recordOperatorActivity(user, "login");
    res.json({ user });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/bling/deposits", requireAuth, requireTransferOrTriageAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const account = normalizeBlingAccount(req.query.account);
    const integration = await getRequiredBlingAccountCredentials(userId, account);
    const deposits = await listBlingDeposits({
      integration,
      saveIntegration: blingAccountSaver(userId, account),
      refresh: req.query.refresh === "1"
    });
    res.json({ deposits });
  } catch (error) {
    if (isBlingAuthorizationFailure(error.message)) error.code = BLING_AUTHORIZATION_REQUIRED;
    sendError(res, error);
  }
});

// Lojas (canais de venda) da conta Bling, para cada usuario escolher quais entram na expedicao.
app.get("/api/bling/sales-channels", requireAuth, requireTransferOrTriageAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const account = normalizeBlingAccount(req.query.account);
    const integration = await getRequiredBlingAccountCredentials(userId, account);
    const saveIntegration = blingAccountSaver(userId, account);
    const depositName = String(req.query.deposit || "").trim();
    const channels = depositName
      ? await listBlingSalesChannelsForDeposit({ integration, depositName, saveIntegration })
      : await listBlingSalesChannels({ integration, saveIntegration });
    res.json({ channels });
  } catch (error) {
    sendError(res, error);
  }
});

// ---- Gestao de saldos WMS (por unidade/laudo) ----
app.get("/api/wms/stock", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const [stock, settings] = await Promise.all([
      listWmsStock(userId, { depositName: req.query.deposit || "", search: req.query.q || "" }),
      getUserTriageTransferSettings(userId)
    ]);
    const wmsDeposits = (settings.wmsDeposits || []).filter((deposit) => deposit.depositName);
    res.json({
      ...stock,
      deposits: wmsDeposits.map((deposit) => deposit.depositName),
      // Grade de cada deposito para o mapa de posicoes.
      layouts: wmsDeposits.map((deposit) => ({ depositName: deposit.depositName, prefix: deposit.prefix, rowsConfig: deposit.rowsConfig || [] }))
    });
  } catch (error) {
    sendError(res, error);
  }
});

// Compara o saldo fisico do WMS (unidades guardadas, reservadas e coletadas) com o saldo do Bling por SKU.
app.get("/api/wms/bling-compare", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const depositName = String(req.query.deposit || "").trim();
    if (!depositName) throw new Error("Escolha o deposito para comparar.");
    const stock = await listWmsStock(userId, { depositName });
    const bySku = new Map();
    for (const unit of stock.units) {
      const row = bySku.get(unit.sku) || { sku: unit.sku, descricao: unit.descricao, wms: 0 };
      row.wms += 1;
      bySku.set(unit.sku, row);
    }
    const skus = [...bySku.keys()].filter(Boolean).slice(0, WMS_BLING_COMPARE_MAX_SKUS);
    const account = await blingAccountForWmsDeposit(userId, depositName);
    const integration = await getRequiredBlingAccountCredentials(userId, account);
    const balances = skus.length
      ? await getBlingStockBalancesForSkus({ integration, skus, depositoName: depositName, saveIntegration: blingAccountSaver(userId, account) })
      : { results: [] };
    const bySkuBling = new Map(balances.results.map((result) => [result.sku, result]));
    const rows = skus.map((sku) => {
      const blingResult = bySkuBling.get(sku);
      const bling = blingResult?.status === "found" ? Number(blingResult.balance || 0) : null;
      const wms = bySku.get(sku).wms;
      return { ...bySku.get(sku), bling, blingStatus: blingResult?.status || "not_found", diff: wms - (bling ?? 0) };
    }).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || a.sku.localeCompare(b.sku));
    res.json({ depositName, rows, truncated: bySku.size > skus.length });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/wms/movements", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  try {
    res.json({ movements: await listWmsMovements(workspaceUserId(req), { search: req.query.q || "", limit: req.query.limit }) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/wms/suggestion", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  try {
    res.json({ suggestions: await suggestWmsLocationsForCode(workspaceUserId(req), { code: req.query.code || "", depositName: req.query.deposit || "" }) });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/public/transfer-lots/:transferLotId/wms-suggestion", async (req, res) => {
  try {
    const lot = await getPublicTransferLotDetail(req.params.transferLotId);
    if (!lot?.wmsEnabled) return res.json({ suggestions: [] });
    res.json({ suggestions: await suggestWmsLocationsForCode(lot.userId, { code: req.query.code || "", depositName: lot.depositoDestino }) });
  } catch (error) {
    sendError(res, error);
  }
});

// No Venda B2B, a guarda por laudo também agenda a entrada no Bling.
app.post("/api/wms/inventory", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const lookupProduct = await wmsBlingProductLookup(userId, req.body?.depositName);
    const result = await registerWmsInventory({
      userId,
      depositName: req.body?.depositName,
      location: req.body?.location,
      code: req.body?.code,
      quantity: req.body?.quantity,
      operatorName: req.session.user?.name || "",
      lookupProduct
    });
    await recordOperatorActivity(req.session.user, "wms_inventory", { location: req.body?.location, code: req.body?.code, quantity: result.units.length });
    if (result.blingEntryQueued) scheduleBlingSyncQueue();
    res.json({ ...result, warning: result.blingMissing ? "SKU nao cadastrado no Bling - guardado e marcado como pendente" : "" });
  } catch (error) {
    sendError(res, error);
  }
});

// Reconsulta no Bling os SKUs pendentes (guardados sem cadastro) e tira a marca dos que ja foram cadastrados.
app.post("/api/wms/revalidate-bling", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const depositName = String(req.body?.depositName || "").trim();
    const settings = await getUserTriageTransferSettings(userId);
    const deposits = depositName ? [depositName] : (settings.wmsDeposits || []).map((deposit) => deposit.depositName).filter(Boolean);
    const summary = { checked: 0, registered: [], stillPending: [], failed: [], unitsUpdated: 0, entriesResumed: 0, truncated: false };
    for (const name of deposits) {
      const lookupProduct = await wmsBlingProductLookup(userId, name);
      const result = await revalidateWmsPendingSkus({ userId, depositName: name, lookupProduct });
      summary.checked += result.checked;
      summary.registered.push(...result.registered);
      summary.stillPending.push(...result.stillPending);
      summary.failed.push(...result.failed);
      summary.unitsUpdated += result.unitsUpdated;
      summary.entriesResumed += result.entriesResumed;
      summary.truncated ||= result.truncated;
    }
    if (summary.entriesResumed) scheduleBlingSyncQueue();
    res.json(summary);
  } catch (error) {
    sendError(res, error);
  }
});

// Consulta o produto no Bling da conta do deposito. Sem conexao ou sem resposta, o erro sai marcado
// como wmsLookupUnavailable para a guarda seguir com a unidade pendente de validacao.
async function wmsBlingProductLookup(userId, depositName) {
  const account = await blingAccountForWmsDeposit(userId, depositName);
  const integration = await getRequiredBlingAccountCredentials(userId, account).catch(() => null);
  return async (code) => {
    if (!integration) throw Object.assign(new Error("Bling nao conectado."), { wmsLookupUnavailable: true });
    try {
      return await withTimeout(
        findBlingProductForWms({ integration, code, saveIntegration: blingAccountSaver(userId, account) }),
        WMS_BLING_LOOKUP_TIMEOUT_MS
      );
    } catch (error) {
      throw Object.assign(error, { wmsLookupUnavailable: true });
    }
  };
}

app.post("/api/wms/relocate", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  try {
    const result = await relocateWmsUnits({
      userId: workspaceUserId(req),
      fromLocation: req.body?.fromLocation,
      toLocation: req.body?.toLocation,
      code: req.body?.code,
      quantity: req.body?.quantity,
      reason: req.body?.reason,
      operatorName: req.session.user?.name || ""
    });
    await recordOperatorActivity(req.session.user, "wms_relocate", result);
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/wms/expedition", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const expedition = await listWmsExpedition(workspaceUserId(req));
    const settings = await getUserTriageTransferSettings(workspaceUserId(req));
    res.json({ ...expedition, wmsDeposits: settings.wmsDeposits || settings.wms_deposits || [] });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/wms/expedition/orders", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const result = await createWmsExpeditionOrder({
      userId: workspaceUserId(req),
      pedidoNumero: req.body?.pedidoNumero || req.body?.numero,
      lojaNome: req.body?.lojaNome,
      blingPedidoId: req.body?.blingPedidoId,
      blingStoreId: req.body?.blingStoreId,
      wmsDepositName: req.body?.wmsDepositName || req.body?.depositoWms,
      items: req.body?.items || []
    });
    await recordOperatorActivity(req.session.user, "create_wms_expedition_order", { orderId: result.order?.id, pedidoNumero: result.order?.pedidoNumero });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/wms/expedition/bling-orders", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const lojaNome = String(req.body?.lojaNome || "").trim();
    const blingStoreId = String(req.body?.blingStoreId || "").trim();
    const wmsDepositName = String(req.body?.wmsDepositName || req.body?.depositoWms || "").trim();
    if (!lojaNome && !blingStoreId) throw new Error("Escolha uma loja para puxar os pedidos do Bling.");
    if (!wmsDepositName) throw new Error("Esta loja nao esta vinculada a um deposito WMS.");

    const account = await blingAccountForWmsDeposit(userId, wmsDepositName);
    const integration = await getRequiredBlingAccountCredentials(userId, account);
    const blingOrders = await listBlingSalesOrdersForStore({
      integration,
      storeName: lojaNome,
      storeId: blingStoreId,
      saveIntegration: blingAccountSaver(userId, account)
    });
    const current = await listWmsExpedition(userId);
    const existingKeys = new Set((current.orders || []).flatMap((order) => [
      order.blingPedidoId ? `id:${order.blingPedidoId}` : "",
      order.pedidoNumero ? `numero:${order.pedidoNumero}` : ""
    ].filter(Boolean)));

    const imported = [];
    const skipped = [];
    const pending = [];
    for (const order of blingOrders) {
      const key = order.blingPedidoId ? `id:${order.blingPedidoId}` : `numero:${order.pedidoNumero}`;
      if (existingKeys.has(key)) {
        skipped.push({ ...order, reason: "Pedido ja esta na expedicao." });
        continue;
      }
      try {
        const result = await createWmsExpeditionOrder({
          userId,
          pedidoNumero: order.pedidoNumero,
          lojaNome: lojaNome || order.lojaNome,
          blingPedidoId: order.blingPedidoId,
          wmsDepositName,
          items: order.items
        });
        imported.push(result.order);
        existingKeys.add(key);
      } catch (error) {
        pending.push({ ...order, reason: error.message });
      }
    }

    await recordOperatorActivity(req.session.user, "sync_wms_expedition_bling_orders", {
      lojaNome,
      blingStoreId,
      wmsDepositName,
      imported: imported.length,
      pending: pending.length,
      skipped: skipped.length
    });
    res.json({ imported, pending, skipped, expedition: await listWmsExpedition(userId) });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/wms/expedition/orders/:orderId/pick", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const result = await scanWmsExpeditionPick({
      userId: workspaceUserId(req),
      orderId: req.params.orderId,
      positionCode: req.body?.positionCode || req.body?.posicaoWms,
      productCode: req.body?.productCode || req.body?.code,
      operatorName: req.session.user?.name || ""
    });
    await recordOperatorActivity(req.session.user, "pick_wms_expedition", {
      orderId: req.params.orderId,
      positionCode: result.pick?.wmsLocation,
      code: result.pick?.code
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

// O pedido ja chega Atendido do Bling (o vendedor marca). Aqui ele vira Atendido so no Etiquefacil.
app.post("/api/wms/expedition/orders/:orderId/complete", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const result = await completeWmsExpeditionOrder({ userId: workspaceUserId(req), orderId: req.params.orderId, operatorName: req.session.user?.name || "" });
    await recordOperatorActivity(req.session.user, "complete_wms_expedition_order", { orderId: req.params.orderId });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

// Prepara o documento da expedicao conforme a loja: etiqueta de envio + DANFE key 10x15
// (marketplace, baixada do Bling) ou relatorio de produtos coletados (venda direta).
app.post("/api/wms/expedition/orders/:orderId/document", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const order = await findWmsExpeditionOrder(userId, req.params.orderId);
    if (Number(order.totalPending || 0) > 0) throw new Error("Separe todos os produtos antes de imprimir.");
    const kind = await expeditionDocumentForOrder(userId, order);
    const base = `/api/wms/expedition/orders/${encodeURIComponent(order.id)}`;
    if (kind === "shipping_label") await getExpeditionShippingLabel(userId, order);
    await recordOperatorActivity(req.session.user, "print_wms_expedition_label", { orderId: order.id, pedidoNumero: order.pedidoNumero, kind });
    res.json({ kind, printUrl: kind === "picking_report" ? `${base}/picking-report` : `${base}/shipping-label/print` });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/wms/expedition/orders/:orderId/picking-report", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const order = await findWmsExpeditionOrder(workspaceUserId(req), req.params.orderId);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(buildPickingReportPage({ order, printedBy: req.session.user?.name || "", printedAt: new Date() }));
  } catch (error) {
    res.status(error.status || 400).type("text/plain").send(error.message);
  }
});

app.get("/api/wms/expedition/orders/:orderId/shipping-label.pdf", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const order = await findWmsExpeditionOrder(userId, req.params.orderId);
    const buffer = await getExpeditionShippingLabel(userId, order);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="etiqueta-pedido-${safeFileName(order.pedidoNumero)}-danfe-key-100x150.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/wms/expedition/orders/:orderId/shipping-label/print", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const order = await findWmsExpeditionOrder(workspaceUserId(req), req.params.orderId);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(buildShippingLabelPrintPage({
      title: `Etiqueta pedido ${order.pedidoNumero}`,
      pdfUrl: `/api/wms/expedition/orders/${encodeURIComponent(order.id)}/shipping-label.pdf?t=${Date.now()}`
    }));
  } catch (error) {
    res.status(error.status || 400).type("text/plain").send(error.message);
  }
});

app.get("/vendor/pdfjs/:file", (req, res) => {
  const file = String(req.params.file || "");
  if (!["pdf.mjs", "pdf.worker.mjs"].includes(file)) return res.status(404).send("Arquivo nao encontrado.");
  res.type("text/javascript");
  res.sendFile(path.join(__dirname, "..", "node_modules", "pdfjs-dist", "build", file));
});

app.get("/api/transfer-lots", requireAuth, requireTransferAccess, async (req, res) => {
  // Sem try/catch, uma falha aqui (ex.: resposta grande demais) derrubava o processo inteiro.
  try {
    // Sem busca: só os agrupamentos dos últimos 30 dias e os ainda em andamento (a conta da operação
    // tinha 5 mil+ e a tela ficava lenta). Com ?q=: busca em todas as datas, até 100 resultados.
    const search = String(req.query.q || "").trim().slice(0, 100);
    if (!search) await recordOperatorActivity(req.session.user, "view_transfer_lots");
    const lots = search
      ? await listTransferLots(workspaceUserId(req), { query: search })
      : await listTransferLots(workspaceUserId(req), { recentDays: 30 });
    res.json({ lots });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const lot = await createTransferLot({
      userId: workspaceUserId(req),
      descricao: req.body.descricao,
      depositoOrigem: req.body.depositoOrigem,
      depositoDestino: req.body.depositoDestino,
      type: req.body.type || req.body.tipo,
      bagDestination: req.body.bagDestination,
      createdByUserId: req.session.user?.id
    });
    await recordOperatorActivity(req.session.user, "create_transfer_lot", { transferLotId: lot.id });
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/transfer-lots/:transferLotId", requireAuth, requireTransferViewOrAcceptanceAccess, async (req, res) => {
  let lot = await getTransferLotDetail(workspaceUserId(req), req.params.transferLotId, { photos: req.query.fotos !== "0" });
  if (!lot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
  if (!req.session.user?.transferAccess) lot = await requireTransferLotAcceptanceDeposit(req, res, lot);
  res.json({ lot });
});

app.get("/api/public/transfer-lots/:transferLotId", requirePublicTransferReceiveAllowed, async (req, res) => {
  const lot = await getPublicTransferLotDetail(req.params.transferLotId);
  if (!lot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
  res.json({ lot, diagnosisLabels: lot.userId ? await triageDiagnosisLabels(lot.userId) : [] });
});

app.post("/api/transfer-lots/:transferLotId/scan", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    // O token do QR publico (/p/<token>) diferencia maiusculas: codigoDoScan preserva a caixa dele.
    const code = codigoDoScan(req.body.code || req.body.codigoMl, publicTokenFromScan);
    await recordOperatorActivity(req.session.user, "scan_transfer", { transferLotId: req.params.transferLotId, code });
    const result = await scanTransferLotWithBlingFallback({
      userId: workspaceUserId(req),
      transferLotId: req.params.transferLotId,
      code
    });
    if (result?.lot?.bagDestination) {
      await recordOperatorActivity(req.session.user, "bag_add_triage", {
        transferLotId: req.params.transferLotId,
        code,
        triageTransferLotId: result.baggedTriageTransferLotId || ""
      });
    }
    res.json(respostaDaBipagemSemFotos(result));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/release", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const result = await releaseTransferLotForStore({ userId: workspaceUserId(req), transferLotId: req.params.transferLotId });
    await recordOperatorActivity(req.session.user, "release_transfer_lot", { transferLotId: req.params.transferLotId });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/receive-scan", requireAuth, requireStockTransferAcceptanceAccess, async (req, res) => {
  try {
    await requireTransferLotAcceptanceDeposit(req, res);
    const code = String(req.body.code || req.body.codigoMl || "").trim().toUpperCase();
    const wmsLocation = String(req.body.wmsLocation || req.body.posicaoWms || "").trim();
    await recordOperatorActivity(req.session.user, "receive_transfer", { transferLotId: req.params.transferLotId, code, wmsLocation });
    res.json(await receiveScanForOperator({
      userId: workspaceUserId(req),
      transferLotId: req.params.transferLotId,
      code,
      wmsLocation,
      observacaoFor: (lot) => transferAcceptanceObservation(lot, req.session.user),
      actorUserId: operatorActorId(req.session.user)
    }, blingTransferDeps));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/close-missing", requireAuth, requireStockTransferAcceptanceAccess, async (req, res) => {
  try {
    await requireTransferLotAcceptanceDeposit(req, res);
    const userId = workspaceUserId(req);
    const result = await closeBagWithMissing({ userId, transferLotId: req.params.transferLotId });
    const restoredIds = result.restoredTriageTransferLotIds || [];
    try {
      await recordOperatorActivity(req.session.user, "bag_close_missing", { transferLotId: req.params.transferLotId, restoredCount: restoredIds.length });
    } catch (activityError) {
      console.warn("Falha ao registrar bag_close_missing:", activityError?.message || activityError);
    }
    await recordBagMissingTriage(blingTransferDeps, { ownerUserId: userId, actorUserId: operatorActorId(req.session.user), transferLotId: req.params.transferLotId, restoredIds });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/divergence-reports", requireAuth, requireStockTransferAcceptanceAccess, async (req, res) => {
  try {
    await requireTransferLotAcceptanceDeposit(req, res);
    const payload = {
      userId: workspaceUserId(req),
      transferLotId: req.params.transferLotId,
      type: req.body.type,
      code: req.body.code,
      description: req.body.description,
      reporterName: req.body.reporterName || req.session.user?.name || "",
      reporterUserId: req.session.user?.id || null
    };
    const result = await reportTransferLotDivergence(payload);
    await recordOperatorActivity(req.session.user, "report_transfer_divergence", {
      transferLotId: req.params.transferLotId,
      reportId: result.report.id,
      type: result.report.type,
      code: result.report.code
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/confirm-total", requireAuth, requireStockTransferAcceptanceAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const existingLot = await getTransferLotDetail(userId, req.params.transferLotId);
    if (!existingLot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
    await requireTransferLotAcceptanceDeposit(req, res, existingLot);
    const { result, transfer: transferResult } = await confirmTotalAndQueue({
      transferLotId: req.params.transferLotId,
      receivedTotal: req.body?.receivedTotal,
      reporterName: req.body?.reporterName || operatorAuditLabel(req.session.user),
      observacaoFor: (lot) => transferAcceptanceObservation(lot, req.session.user),
      actorUserId: operatorActorId(req.session.user)
    }, blingTransferDeps);
    const currentLot = await getTransferLotDetail(userId, req.params.transferLotId);
    res.json({ ...result, lot: currentLot, transfer: transferResult });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/force-receive-scan", requireAuth, requireStockTransferAcceptanceAccess, async (req, res) => {
  let result = null;
  try {
    const userId = workspaceUserId(req);
    const existingLot = await getTransferLotDetail(userId, req.params.transferLotId);
    if (!existingLot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
    await requireTransferLotAcceptanceDeposit(req, res, existingLot);
    const forceRefusal = bagForceReceiveRefusal(existingLot);
    if (forceRefusal) return res.status(400).json({ error: forceRefusal });
    const code = String(req.body.code || req.body.codigoMl || "").trim().toUpperCase();
    const reason = normalizeRequiredJustification(req.body.reason || req.body.justificativa);
    const wmsLocation = String(req.body.wmsLocation || req.body.posicaoWms || "").trim();
    result = await forceReceivePublicTransferLotScan({ transferLotId: req.params.transferLotId, code, reason, wmsLocation });
    let transferResult;
    try {
      transferResult = await syncSingleReceivedTransferItem(result.lot, result.item, {
        observacao: transferAcceptanceObservation(result.lot, req.session.user)
      });
    } catch (blingError) {
      await enqueueStockTransferSync({
        userId: result.lot.userId,
        lot: result.lot,
        items: [{ ...result.item, quantidade: 1 }],
        observacao: transferAcceptanceObservation(result.lot, req.session.user),
        errorMessage: blingError.message
      });
      transferResult = { ok: false, queued: true, error: blingError.message };
    }
    res.json({ ...result, transfer: transferResult });
  } catch (error) {
    if (result?.item?.id) await undoPublicTransferLotScan({ transferLotId: req.params.transferLotId, itemId: result.item.id }).catch(() => null);
    sendError(res, error);
  }
});

app.post("/api/public/transfer-lots/:transferLotId/receive-scan", requirePublicTransferReceiveAllowed, async (req, res) => {
  try {
    const code = String(req.body.code || req.body.codigoMl || "").trim().toUpperCase();
    const wmsLocation = String(req.body.wmsLocation || req.body.posicaoWms || "").trim();
    res.json(await receivePieceAndSync({ transferLotId: req.params.transferLotId, code, wmsLocation }, blingTransferDeps));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/public/transfer-lots/:transferLotId/confirm-total", requirePublicTransferReceiveAllowed, async (req, res) => {
  try {
    const { result, transfer: transferResult } = await confirmTotalAndQueue({
      transferLotId: req.params.transferLotId,
      receivedTotal: req.body.receivedTotal ?? req.body.totalRecebido,
      reporterName: req.body.reporterName,
      observacaoFor: (lot) => `Transferencia Etiquefacil ${lot.name} - conferencia total loja (${lot.totalReceived}/${lot.totalPlanned})`
    }, blingTransferDeps);
    const currentLot = await getPublicTransferLotDetail(req.params.transferLotId);
    res.json({ ...result, lot: currentLot, transfer: transferResult });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/public/transfer-lots/:transferLotId/force-receive-scan", requirePublicTransferReceiveAllowed, async (req, res) => {
  let result = null;
  try {
    const forceRefusal = bagForceReceiveRefusal(await getPublicTransferLotDetail(req.params.transferLotId));
    if (forceRefusal) return res.status(400).json({ error: forceRefusal });
    const code = String(req.body.code || req.body.codigoMl || "").trim().toUpperCase();
    const reason = String(req.body.reason || req.body.descricao || "").trim();
    const wmsLocation = String(req.body.wmsLocation || req.body.posicaoWms || "").trim();
    result = await forceReceivePublicTransferLotScan({ transferLotId: req.params.transferLotId, code, reason, wmsLocation });
    let transferResult;
    try {
      transferResult = await syncSingleReceivedTransferItem(result.lot, result.item);
    } catch (blingError) {
      const items = [{ ...result.item, quantidade: 1 }];
      await enqueueStockTransferSync({
        userId: result.lot.userId,
        lot: result.lot,
        items,
        observacao: `Transferencia Etiquefacil ${result.lot.name} - conferencia QR`,
        errorMessage: blingError.message
      });
      transferResult = { ok: false, queued: true, error: blingError.message };
    }
    res.json({ ...result, transfer: transferResult });
  } catch (error) {
    if (result?.item?.id) await undoPublicTransferLotScan({ transferLotId: req.params.transferLotId, itemId: result.item.id }).catch(() => null);
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/items/:itemId/photo", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const { transferLotId, itemId } = req.params;
    const result = await setTransferItemPhoto({ userId: workspaceUserId(req), transferLotId, itemId, photo: req.body?.photo });
    await recordOperatorActivity(req.session.user, "transfer_item_photo", { transferLotId, itemId });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/items/:itemId/decrement", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    res.json(await decrementTransferLotItem({ userId: workspaceUserId(req), transferLotId: req.params.transferLotId, itemId: req.params.itemId }));
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/transfer-lots/:transferLotId/items/:itemId", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const reason = String(req.body?.reason || req.body?.justificativa || "").trim();
    const result = await deleteTransferLotItem({ userId: workspaceUserId(req), transferLotId: req.params.transferLotId, itemId: req.params.itemId });
    await recordOperatorActivity(req.session.user, "delete_transfer_item", {
      transferLotId: req.params.transferLotId,
      itemId: req.params.itemId,
      codigoMl: result.item?.codigoMl || "",
      sku: result.item?.sku || "",
      quantidade: result.item?.quantidade || 0,
      reason
    });
    if (result.removedLaudo) {
      await recordOperatorActivity(req.session.user, "bag_remove_triage", {
        transferLotId: req.params.transferLotId,
        code: result.removedLaudo.code,
        triageTransferLotId: result.removedLaudo.triageTransferLotId
      });
    }
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/transfer-lots/:transferLotId", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const result = await deleteBag({ userId: workspaceUserId(req), transferLotId: req.params.transferLotId });
    await recordOperatorActivity(req.session.user, "bag_delete", {
      transferLotId: req.params.transferLotId,
      restoredTriageTransferLotIds: result.restoredTriageTransferLotIds
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/public/transfer-lots/:transferLotId/divergence-reports", requirePublicTransferReceiveAllowed, async (req, res) => {
  try {
    const result = await reportTransferLotDivergence({
      transferLotId: req.params.transferLotId,
      type: req.body.type,
      code: req.body.code,
      description: req.body.description,
      reporterName: req.body.reporterName
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/transfer-lots/:transferLotId/qr.svg", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const lot = await getTransferLotDetail(workspaceUserId(req), req.params.transferLotId);
    if (!lot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
    const url = `${req.protocol}://${req.get("host")}${transferQrPath(lot)}`;
    const svg = await QRCode.toString(url, { type: "svg", margin: 1, width: 240, errorCorrectionLevel: "M" });
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.send(svg);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/transfer-lots/:transferLotId/files", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const lot = await getTransferLotDetail(workspaceUserId(req), req.params.transferLotId);
    if (!lot) return res.status(404).json({ error: "Agrupamento nao encontrado." });
    if (!lot.items.length) return res.status(400).json({ error: "Nenhum item neste agrupamento." });
    const archive = await buildTransferFilesArchive(lot);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(lot.name)}-arquivos-do-lote.zip"`);
    res.send(archive);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/transfer-lots/:transferLotId/bling", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const lot = await getTransferLotDetail(workspaceUserId(req), req.params.transferLotId);
    if (!lot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
    if (!lot.items.length) return res.status(404).json({ error: "Nenhum item bipado nesta estrutura." });
    const rows = buildBlingStockTransferRows(transferItemsForBling(lot), {
      depositoOrigem: lot.depositoOrigem,
      depositoDestino: lot.depositoDestino,
      observacao: `Transferencia ${lot.name}`
    });
    const worksheet = XLSX.utils.json_to_sheet(rows, { header: BLING_STOCK_TRANSFER_HEADERS });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Transferencia");
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${transferFileName(lot)}"`);
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/bling/kit", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const lot = await getTransferLotDetail(userId, req.params.transferLotId);
    if (!lot) return res.status(404).json({ error: "Agrupamento nao encontrado." });
    const kitRefusal = bagManualBlingRefusal(lot, "kit");
    if (kitRefusal) return res.status(400).json({ error: kitRefusal });
    // Criar o kit encerra a montagem: vale a mesma trava de foto do fechamento.
    const photoRefusal = transferMissingPhotoRefusal(lot);
    if (photoRefusal) return res.status(409).json({ error: photoRefusal });
    const salePrice = Number(req.body.salePrice);
    if (!Number.isFinite(salePrice) || salePrice <= 0) return res.status(400).json({ error: "Informe um preco de venda maior que zero." });
    const integration = await getRequiredBlingCredentials(userId);
    const productName = await reserveBlingKitName(userId, lot.id);
    const result = await createBlingAuctionKit({ integration, lot, productName, salePrice, saveIntegration: (payload) => saveUserBlingIntegration(userId, payload) });
    await markTransferLotSynced(userId, lot.id);
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/transfer-lots/:transferLotId/bling/sync", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const lot = await getTransferLotDetail(userId, req.params.transferLotId);
    if (!lot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
    const syncRefusal = bagManualBlingRefusal(lot, "sync");
    if (syncRefusal) return res.status(400).json({ error: syncRefusal });
    const outcome = await syncTransferLotToBling({ userId, lot, user: req.session.user }, blingTransferDeps);
    res.status(outcome.status).json(outcome.body);
  } catch (error) {
    sendError(res, error);
  }
});

const blingTransferDeps = {
  getRequiredBlingCredentials: (...args) => getRequiredBlingCredentials(...args),
  syncBlingStockTransfers: (...args) => syncBlingStockTransfers(...args),
  saveIntegration: (...args) => saveUserBlingIntegration(...args),
  markTransferLotSynced: (...args) => markTransferLotSynced(...args),
  enqueueStockTransferSync: (...args) => enqueueStockTransferSync(...args),
  hasStartedStockTransfer: (...args) => hasStartedStockTransfer(...args),
  saveStockTransferProgress: (...args) => saveStockTransferProgress(...args),
  recordActivity: (...args) => recordOperatorActivity(...args),
  transferItemsForBling: (...args) => transferItemsForBling(...args),
  registerBagDispatch: (...args) => registerBagDispatch(...args),
  getTransferLotDetail: (...args) => getTransferLotDetail(...args),
  recordWorkspaceActivity: (...args) => recordWorkspaceActivity(...args),
  confirmPublicTransferLotTotal: (...args) => confirmPublicTransferLotTotal(...args),
  undoBagTotalConfirmation: (...args) => undoBagTotalConfirmation(...args),
  scheduleBlingSyncQueue: () => scheduleBlingSyncQueue(),
  receivePublicTransferLotScan: (...args) => receivePublicTransferLotScan(...args),
  syncSingleReceivedTransferItem: (...args) => syncSingleReceivedTransferItem(...args),
  undoPublicTransferLotScan: (...args) => undoPublicTransferLotScan(...args),
  receiveTransferLotScan: (...args) => receiveTransferLotScan(...args)
};

app.post("/api/transfer-lots/:transferLotId/dispatch", requireAuth, requireTransferAccess, async (req, res) => {
  try {
    const result = await dispatchBagAndSync({
      userId: workspaceUserId(req),
      transferLotId: req.params.transferLotId,
      auctionName: req.body?.auctionName,
      carrierName: req.body?.carrierName,
      dispatchedByUserId: req.session.user.id,
      user: req.session.user
    }, blingTransferDeps);
    res.status(result.status).json(result.body);
  } catch (error) {
    sendError(res, error);
  }
});

async function syncSingleReceivedTransferItem(lot, item, { observacao = "" } = {}) {
  if (!lot?.userId) throw new Error("Dono da estrutura nao encontrado para transferir no Bling.");
  const integration = await getRequiredBlingCredentials(lot.userId);
  return syncBlingStockTransfers({
    integration,
    items: [{ ...item, quantidade: 1 }],
    depositoOrigemName: lot.depositoOrigem,
    depositoDestinoName: lot.depositoDestino,
    observacao: observacao || `Transferencia Etiquefacil ${lot.name} - conferencia QR`,
    saveIntegration: (payload) => saveUserBlingIntegration(lot.userId, payload)
  });
}

function transferAcceptanceObservation(lot, user) {
  return `Transf-EF ${lot?.name || ""} - aceite por ${operatorAuditLabel(user)}`.trim();
}

app.get("/api/integrations/bling", requireAuth, requireOwner, async (req, res) => {
  try {
    const validate = req.query.validate === "1" || req.query.validate === "true";
    const [integration, appConfig] = await Promise.all([
      validateUserBlingIntegration(workspaceUserId(req), { validate }),
      getBlingAppConfig()
    ]);
    const appConfigured = hasBlingAppConfig() || Boolean(appConfig.clientId && appConfig.clientSecret);
    res.json({ integration: { ...integration, appConfigured, authorizeUrl: appConfigured ? "/api/integrations/bling/authorize" : null } });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/integrations/bling/config", requireAuth, requireOwner, async (req, res) => {
  try {
    const clientId = String(req.body.clientId || "").trim();
    const clientSecret = String(req.body.clientSecret || "").trim();
    if (!clientId || !clientSecret) throw new Error("Informe Client ID e Client Secret do Bling.");
    await saveBlingAppConfig({ clientId, clientSecret });
    const integration = await getUserBlingIntegration(workspaceUserId(req));
    res.json({ integration: { ...integration, appConfigured: true, authorizeUrl: "/api/integrations/bling/authorize" } });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/integrations/bling/authorize", requireAuth, requireOwner, async (req, res) => {
  try {
    const account = normalizeBlingAccount(req.query.account);
    const blingApp = await getBlingAccountAppCredentials(workspaceUserId(req), account);
    const state = randomBytes(24).toString("hex");
    req.session.blingOAuthState = state;
    req.session.blingOAuthAccount = account;
    const url = new URL("https://www.bling.com.br/Api/v3/oauth/authorize");
    url.searchParams.set("client_id", blingApp.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("state", state);
    res.redirect(url.toString());
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/integrations/bling/callback", requireAuth, requireOwner, async (req, res) => {
  return handleBlingOAuthCallback(req, res, getBlingRedirectUri(req));
});

async function handleBlingOAuthCallback(req, res, redirectUri) {
  const account = normalizeBlingAccount(req.session.blingOAuthAccount);
  try {
    const userId = workspaceUserId(req);
    const blingApp = await getBlingAccountAppCredentials(userId, account);
    if (req.query.error) throw new Error(String(req.query.error_description || req.query.error));
    if (!req.query.code) throw new Error("Bling nao retornou o codigo de autorizacao.");
    if (!req.query.state || req.query.state !== req.session.blingOAuthState) throw new Error("Retorno OAuth invalido. Tente autorizar novamente.");
    req.session.blingOAuthState = null;
    req.session.blingOAuthAccount = null;

    const token = await exchangeBlingAuthorizationCodeWithFallback(blingApp, String(req.query.code), getBlingRedirectUriCandidates(req, redirectUri));
    const credentials = {
      clientId: blingApp.clientId,
      clientSecret: blingApp.clientSecret,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      tokenExpiresAt: token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000).toISOString() : null
    };
    if (account === BLING_PRIMARY_ACCOUNT) {
      await saveUserBlingIntegration(userId, credentials);
      forgetBlingDeposits(userId, account);
      await resumeUserBlingSyncJobs(userId);
      scheduleBlingSyncQueue();
    } else {
      const company = await assertDistinctBlingCompany(userId, credentials);
      await saveBlingAccountIntegration(userId, account, { ...credentials, companyId: company?.id || "", companyName: company?.name || "" });
      forgetBlingDeposits(userId, account);
      await resumeUserBlingSyncJobs(userId, { account });
      scheduleBlingSyncQueue();
    }
    res.redirect(`/perfil?bling=connected${account === BLING_PRIMARY_ACCOUNT ? "" : `&account=${account}`}`);
  } catch (error) {
    req.session.blingOAuthState = null;
    req.session.blingOAuthAccount = null;
    console.error("Falha no callback OAuth do Bling:", {
      userId: workspaceUserId(req),
      message: error.message
    });
    res.redirect(`/perfil?bling=error&message=${encodeURIComponent(error.message)}`);
  }
}

// Conexoes Bling da conta: principal (fluxo atual) e contas extras como a do Ecommerce.
app.get("/api/integrations/bling/accounts", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const accounts = await Promise.all(["principal", "ecommerce"].map((account) => getBlingAccountIntegration(userId, account)));
    const primaryApp = await getBlingAppCredentials(userId).catch(() => null);
    res.json({
      accounts: accounts.map((integration) => ({
        ...integration,
        hasOwnApp: integration.account !== BLING_PRIMARY_ACCOUNT && Boolean(integration.clientId) && integration.clientId !== primaryApp?.clientId,
        authorizeUrl: `/api/integrations/bling/authorize?account=${encodeURIComponent(integration.account)}`
      }))
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/integrations/bling/accounts/:account/categories", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const account = normalizeBlingAccount(req.params.account);
    const [mappings, categories] = await Promise.all([
      getBlingCategoryMappings(userId, account),
      readBlingProductCategories(userId, account)
    ]);
    res.json({ categories, mappings });
  } catch (error) {
    sendError(res, error);
  }
});

app.put("/api/integrations/bling/accounts/:account/categories", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const account = normalizeBlingAccount(req.params.account);
    if (!Array.isArray(req.body?.mappings)) throw new Error("Informe os vínculos de categorias.");
    const keys = new Set();
    const mappings = req.body.mappings.map((mapping) => {
      const category = typeof mapping?.category === "string" ? mapping.category.trim() : "";
      const subcategory = typeof mapping?.subcategory === "string" ? mapping.subcategory.trim() : "";
      const blingCategoryId = mapping?.blingCategoryId;
      if (!category || !Number.isSafeInteger(blingCategoryId) || blingCategoryId <= 0) {
        throw new Error("Informe a categoria do EtiqueFácil e selecione uma categoria do Bling em cada vínculo.");
      }
      const key = blingCategoryMappingKey(category, subcategory);
      if (keys.has(key)) throw new Error("Já existe um vínculo para esta categoria e subcategoria do EtiqueFácil.");
      keys.add(key);
      return { category, subcategory, blingCategoryId };
    });
    if (mappings.length) {
      const categories = await readBlingProductCategories(userId, account);
      const ids = new Set(categories.map(({ id }) => id));
      if (mappings.some(({ blingCategoryId }) => !ids.has(blingCategoryId))) {
        throw new Error("Uma categoria selecionada não existe mais nesta conta do Bling. Atualize ou remova o vínculo.");
      }
    }
    res.json({ mappings: await saveBlingCategoryMappings(userId, account, mappings) });
  } catch (error) {
    sendError(res, error);
  }
});

async function readBlingProductCategories(userId, account) {
  const integration = await getRequiredBlingAccountCredentials(userId, account);
  try {
    return await listBlingProductCategories({ integration, saveIntegration: blingAccountSaver(userId, account) });
  } catch (error) {
    if (error.status === 403) throw new Error("O aplicativo Bling precisa de permissão para consultar Categorias de Produtos. Habilite essa permissão e reconecte a conta.");
    throw error;
  }
}

// Aplicativo proprio (Client ID/Secret) para uma conta extra. Sem isso, usa o mesmo app da principal.
app.post("/api/integrations/bling/accounts/:account/config", requireAuth, requireOwner, async (req, res) => {
  try {
    const account = normalizeBlingAccount(req.params.account);
    if (account === BLING_PRIMARY_ACCOUNT) throw new Error("Use a configuracao do aplicativo principal.");
    const clientId = String(req.body.clientId || "").trim();
    const clientSecret = String(req.body.clientSecret || "").trim();
    if (!clientId || !clientSecret) throw new Error("Informe Client ID e Client Secret do Bling.");
    res.json({ integration: await saveBlingAccountIntegration(workspaceUserId(req), account, { clientId, clientSecret, accessToken: "", refreshToken: "", tokenExpiresAt: null }) });
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/integrations/bling/accounts/:account", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const account = normalizeBlingAccount(req.params.account);
    if (account === BLING_PRIMARY_ACCOUNT) return res.json(await revokeAndDeleteUserBlingIntegration(userId));
    const integration = await getBlingAccountCredentials(userId, account);
    let revoked = false;
    if (integration?.accessToken || integration?.refreshToken) {
      const blingApp = await getBlingAccountAppCredentials(userId, account);
      await revokeBlingIntegrationTokens({ ...integration, clientId: blingApp.clientId, clientSecret: blingApp.clientSecret }).then(() => { revoked = true; }).catch(() => {});
    }
    await deleteBlingAccountIntegration(userId, account);
    res.json({ ok: true, revoked });
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/integrations/bling", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await revokeAndDeleteUserBlingIntegration(workspaceUserId(req)));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/unified", requireAuth, requireAccountManager, upload.single("file"), async (req, res) => {
  try {
    const classMode = req.body.lotMode === "classes";
    const isOwnerSession = (req.session.user?.role || (req.session.user?.parentUserId ? "operator" : "owner")) === "owner";
    if (classMode && !isOwnerSession) return res.status(403).json({ error: "Acesso restrito ao usuario principal." });
    const leilaoOnCreate = !classMode && ["1", "true", "on"].includes(String(req.body.leilao || "").trim().toLowerCase());
    const markAuctionOnCreate = async (lot) => {
      if (!leilaoOnCreate) return lot;
      await updateUserLotAuction(workspaceUserId(req), lot.id, true);
      return { ...lot, leilao: true };
    };
    if (classMode && !req.session.user.privateClassesAccess) return res.status(403).json({ error: "Lote por classe nao liberado para esta conta." });
    if (classMode && req.file) throw new Error("O lote por classe usa etiquetas A/B e deve ser criado sem planilha.");
    const name = String(req.body.name || "").trim() || `Lote de entrada ${new Date().toLocaleDateString("pt-BR")}`;
    const fornecedor = String(req.body.fornecedor || "").trim();
    const skuPrefix = String(req.body.skuPrefix || "").trim().toUpperCase();
    const startSequence = parsePositiveInteger(req.body.startSequence, "Informe o sequencial inicial do SKU sem casas decimais.");
    const costMode = String(req.body.costMode || "variable").trim() === "fixed" ? "fixed" : "variable";
    const averageCost = Number(req.body.averageCost);
    const costPercent = Number(req.body.costPercent);
    const auctionPercent = costMode === "variable" ? costPercent : 0;
    if (!fornecedor) throw new Error("Informe o fornecedor do lote.");
    if (!skuPrefix) throw new Error("Informe o prefixo do SKU.");

    if (costMode === "variable") {
      if (!Number.isFinite(costPercent) || costPercent <= 0) throw new Error("Informe o percentual do valor de mercado.");
    } else if (!Number.isFinite(averageCost) || averageCost <= 0) {
      throw new Error("Informe o custo fixo unitario.");
    }

    if (leilaoOnCreate) await assertAuctionSkuPrefixFree(workspaceUserId(req), skuPrefix);
    if (!req.file) {
      const lot = await createDiverseLot({
        userId: workspaceUserId(req),
        name,
        fornecedor,
        skuPrefix,
        startSequence,
        averageCost,
        costMode,
        costPercent
      });
      if (classMode) {
        await withClassState(workspaceUserId(req), (state) => registerPrivateClassLot(state, lot, { id: req.session.user.id, name: req.session.user.name }));
        lot.classMode = true;
        const supplierSync = await syncPrivateClassLotSupplier(workspaceUserId(req), lot);
        lot.supplierSync = supplierSync;
        return res.json({ lot, mode: "classes", supplierSync });
      }
      return res.json({ lot: await markAuctionOnCreate(lot), mode: "empty" });
    }

    const imported = await importUnifiedLotWorkbook(req.file.buffer, {
      auctionPercent,
      averageCost,
      costMode,
      costPercent,
      fornecedor,
      skuPrefix,
      startSequence
    });
    if (!imported.products.length && !imported.suggestions.length) {
      throw new Error("Nenhum item valido foi encontrado. Use pelo menos Descricao e Preco de venda.");
    }
    if (imported.products.some((product) => !Number.isFinite(Number(product.precoCusto)) || Number(product.precoCusto) <= 0)) {
      throw new Error("Informe o % do valor de mercado, custo fixo ou preencha Preco de custo nos produtos com quantidade.");
    }

    if (!imported.products.length) {
      const lot = await createDiverseLot({
        userId: workspaceUserId(req),
        name,
        fornecedor,
        skuPrefix,
        startSequence,
        averageCost,
        costMode,
        costPercent,
        suggestions: imported.suggestions
      });
      return res.json({ lot: await markAuctionOnCreate(lot), mode: "suggestions" });
    }

    applyNcmByCategory(imported, await getUserConferenceSettings(workspaceUserId(req)));
    const lot = await createLotFromImport({
      userId: workspaceUserId(req),
      originalName: name || req.file.originalname,
      auctionPercent,
      fornecedor,
      skuPrefix,
      imported,
      averageCost,
      costMode,
      costPercent
    });
    res.json({ lot: await markAuctionOnCreate(lot), mode: imported.suggestions.length ? "mixed" : "planned" });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots", requireAuth, requireOwner, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) throw new Error("Envie uma planilha .xlsx com as colunas obrigatórias.");
    const auctionPercent = Number(req.body.auctionPercent);
    const fornecedor = String(req.body.fornecedor || "").trim();
    const skuPrefix = String(req.body.skuPrefix || "").trim().toUpperCase();
    if (!Number.isFinite(auctionPercent) || auctionPercent <= 0) throw new Error("Informe um percentual de arremate válido.");
    if (!fornecedor) throw new Error("Informe o fornecedor do lote.");
    if (!skuPrefix) throw new Error("Informe o prefixo do SKU.");

    const imported = await importSpecialistWorkbook(req.file.buffer, { auctionPercent, fornecedor, skuPrefix });
    applyNcmByCategory(imported, await getUserConferenceSettings(workspaceUserId(req)));
    const lot = await createLotFromImport({
      userId: workspaceUserId(req),
      originalName: req.file.originalname,
      auctionPercent,
      fornecedor,
      skuPrefix,
      imported
    });
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

// Chave restrita: um agente externo so lanca lote, sempre oculto dos operadores.
registrarRotasChaveLote(app, {
  store: { getLotKeyStatus, saveLotKey, revokeLotKey, recordLotKeyUse, findOwnerIdByLotKeyHash, createLotFromImport },
  requireAuth,
  requireOwner,
  workspaceUserId,
  sendError,
  importarPlanilha: importSpecialistWorkbook,
  aplicarNcm: async (userId, imported) => applyNcmByCategory(imported, await getUserConferenceSettings(userId))
});

app.use("/api/private-classes", privateClassRoutes({ requireAuth, requireTriageAccess, requireOwner, workspaceUserId, getUserLotDetail, syncLotSupplier: syncPrivateClassLotSupplier }));

app.get("/api/lots/:lotId", requireAuth, async (req, res) => {
  try {
    await recordOperatorActivity(req.session.user, "view_lot", { lotId: req.params.lotId });
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote não encontrado." });
    await attachPrivateClassPallets(workspaceUserId(req), lot, { allowed: Boolean(req.session.user.privateClassesAccess) });
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rzs/import", requireAuth, requireOwner, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) throw new Error("Envie uma planilha .xlsx com os novos Pallets.");
    const userId = workspaceUserId(req);
    const currentLot = await getUserLotDetail(userId, req.params.lotId);
    if (!currentLot) return res.status(404).json({ error: "Lote nao encontrado." });

    const fixedCost = Number(currentLot.custoMedioUnitario || 0);
    const variablePercent = Number(currentLot.percentualCusto || currentLot.percentualArremate || 0);
    const costMode = currentLot.tipoCusto === "fixed" && fixedCost > 0 ? "fixed" : "variable";
    const imported = await importUnifiedLotWorkbook(req.file.buffer, {
      auctionPercent: variablePercent,
      averageCost: fixedCost,
      costMode,
      costPercent: variablePercent,
      fornecedor: currentLot.fornecedor,
      skuPrefix: currentLot.prefixoSku,
      startSequence: currentLot.proximoSequencialSku || 1
    });

    if (!imported.products.length) {
      throw new Error("Nenhum item com Codigo ML, Pallet e quantidade foi encontrado na planilha.");
    }

    applyNcmByCategory(imported, await getUserConferenceSettings(userId));
    const lot = await addImportedRzsToLot({
      userId,
      lotId: req.params.lotId,
      imported
    });
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/lots/:lotId", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const result = await updateUserLotDetails(userId, req.params.lotId, req.body || {});
    const changedProducts = result.changedProducts || [];
    let lot = result.lot;
    let bling = { ok: true, skipped: true, updated: 0, missing: 0, alerted: 0, results: [] };

    if (changedProducts.length) {
      try {
        const integration = await getRequiredBlingCredentials(userId);
        bling = await updateExistingBlingProducts({
          integration,
          products: withLotSupplier(changedProducts, lot),
          saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
        });
        const alertLot = await updateLotProductBlingAlerts({ userId, lotId: req.params.lotId, syncResult: bling });
        if (alertLot) lot = alertLot;
      } catch (blingError) {
        await enqueueProductSyncs({ userId, lot, products: changedProducts, errorMessage: blingError.message });
        lot = await getUserLotDetail(userId, req.params.lotId);
        bling = { ok: false, queued: changedProducts.length, error: blingError.message, updated: 0, missing: 0, alerted: 0, results: [] };
      }
    }

    res.json({ lot, changedProducts: changedProducts.length, bling });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/lots/:lotId/operator-visibility", requireAuth, requireOwner, async (req, res) => {
  try {
    const lot = await updateUserLotOperatorVisibility(workspaceUserId(req), req.params.lotId, req.body?.ocultoOperadores === true);
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/lots/:lotId/auto-pallet", requireAuth, requireOwner, async (req, res) => {
  try {
    const lot = await updateUserLotAutoPallet(workspaceUserId(req), req.params.lotId, req.body?.baixaAutomaticaPallet === true);
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/lots/:lotId/auction", requireAuth, requireAccountManager, async (req, res) => {
  try {
    const lot = await updateUserLotAuction(workspaceUserId(req), req.params.lotId, req.body?.leilao === true);
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

// Relatorio do lote de leilao (xlsx e pdf): mesmas linhas, links publicos dos laudos.
async function loadAuctionReport(req) {
  const userId = workspaceUserId(req);
  const lot = await getUserLotDetail(userId, req.params.lotId);
  if (!lot) throw Object.assign(new Error("Lote nao encontrado."), { status: 404 });
  if (!lot.leilao) throw Object.assign(new Error("Este lote nao esta marcado como leilao."), { status: 400 });
  if (!isPublicHost(hostOfUrl(publicBaseUrl(req)))) throw Object.assign(new Error(AUCTION_HOST_MESSAGE), { status: 400 });
  const items = await listLotAuctionTriageItems(userId, lot.id);
  const settings = await getUserTriageTransferSettings(userId);
  const rows = buildAuctionReportRows(items, {
    publicUrlFor: (token) => publicLaudoUrl(req, token),
    diagnosisLabelFor: (item) => findTriageDiagnosisOption(settings, item.diagnosisCondition)?.label || item.diagnosisCondition || ""
  });
  return { lot, items, rows };
}

app.get("/api/lots/:lotId/leilao.xlsx", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const { lot, rows } = await loadAuctionReport(req);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(lot.nomeArquivo)}-leilao.xlsx"`);
    res.send(buildAuctionReportXlsx(lot.nomeArquivo, rows));
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/leilao.pdf", requireAuth, requireTriageAccess, async (req, res) => {
  try {
    const { lot, rows, items } = await loadAuctionReport(req);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(lot.nomeArquivo)}-leilao.pdf"`);
    res.send(await buildAuctionReportPdf(lot.nomeArquivo, rows, items));
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/lots/:lotId", requireAuth, requireOwner, async (req, res) => {
  try {
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    await attachPrivateClassPallets(workspaceUserId(req), lot, { allowed: Boolean(req.session.user.privateClassesAccess) });
    if (lot?.classCounts?.pallets.length) throw new Error("Este lote possui historico de composicao por classe e nao pode ser excluido.");
    res.json(await deleteUserLot(workspaceUserId(req), req.params.lotId));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/diverse-lots", requireAuth, requireOwner, upload.single("suggestionsFile"), async (req, res) => {
  try {
    const name = String(req.body.name || "").trim() || `Lote sem planilha ${new Date().toLocaleDateString("pt-BR")}`;
    const fornecedor = String(req.body.fornecedor || "").trim();
    const skuPrefix = String(req.body.skuPrefix || "").trim().toUpperCase();
    const startSequence = parsePositiveInteger(req.body.startSequence, "Informe o sequencial inicial do SKU sem casas decimais.");
    const costMode = String(req.body.costMode || "fixed").trim();
    const averageCost = Number(req.body.averageCost);
    const costPercent = Number(req.body.costPercent);
    const suggestions = req.file ? parseNoSheetSuggestionFile(req.file) : parseNoSheetSuggestions(req.body.suggestions || req.body.suggestionList || "");
    if (!fornecedor) throw new Error("Informe o fornecedor do lote.");
    if (!skuPrefix) throw new Error("Informe o prefixo do SKU.");
    if (req.file && !suggestions.length) throw new Error("Nenhuma sugestao valida encontrada. Use uma planilha com as colunas Produto e Preco.");
    if (req.file && !suggestions.some((suggestion) => Number(suggestion.valorUnit || 0) > 0)) {
      throw new Error("A planilha foi lida, mas nenhum preco foi encontrado. Use a coluna Preco.");
    }
    if (costMode === "variable") {
      if (!Number.isFinite(costPercent) || costPercent <= 0) throw new Error("Informe o percentual do custo variavel.");
    } else if (!Number.isFinite(averageCost) || averageCost <= 0) {
      throw new Error("Informe o custo medio por unidade.");
    }

    const lot = await createDiverseLot({
      userId: workspaceUserId(req),
      name,
      fornecedor,
      skuPrefix,
      startSequence,
      averageCost,
      costMode,
      costPercent,
      suggestions
    });
    res.json({ lot });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/no-sheet-suggestions", requireAuth, upload.single("file"), async (req, res) => {
  try {
    const suggestions = req.file ? parseNoSheetSuggestionFile(req.file) : parseNoSheetSuggestions(req.body.suggestions || req.body.suggestionList || "");
    if (!suggestions.length) throw new Error("Nenhuma sugestao valida encontrada. Use uma planilha com as colunas Produto e Preco.");
    if (req.file && !suggestions.some((suggestion) => Number(suggestion.valorUnit || 0) > 0)) {
      throw new Error("A planilha foi lida, mas nenhum preco foi encontrado. Use a coluna Preco.");
    }
    res.json(await updateNoSheetSuggestions({ userId: workspaceUserId(req), lotId: req.params.lotId, suggestions }));
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/no-sheet-suggestions", requireAuth, async (req, res) => {
  try {
    res.json(await suggestNoSheetProducts({ userId: workspaceUserId(req), lotId: req.params.lotId, query: req.query.q }));
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/bling/:kind", requireAuth, requireOwner, async (req, res) => {
  try {
    const data = await getLotBlingData(workspaceUserId(req), req.params.lotId, req.params.kind);
    if (!data) return res.status(404).json({ error: "Lote não encontrado." });

    const csv = buildBlingCsv(data.products, data.lot);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${blingFileName(data.lot, req.params.kind)}"`);
    res.send(`\uFEFF${csv}`);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/bling/:kind/save", requireAuth, requireOwner, async (req, res) => {
  try {
    const data = await getLotBlingData(workspaceUserId(req), req.params.lotId, req.params.kind);
    if (!data) return res.status(404).json({ error: "Lote não encontrado." });

    const csv = buildBlingCsv(data.products, data.lot);
    const downloadsDir = path.join(os.homedir(), "Downloads");
    await fs.mkdir(downloadsDir, { recursive: true });
    const fileName = await uniqueDownloadName(downloadsDir, blingFileName(data.lot, req.params.kind));
    const filePath = path.join(downloadsDir, fileName);
    await fs.writeFile(filePath, `\uFEFF${csv}`, "utf8");
    revealFile(filePath);
    res.json({ fileName, path: filePath, count: data.products.length });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/prices/template", requireAuth, requireOwner, async (req, res) => {
  try {
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nao encontrado." });

    const workbook = buildLotPriceWorkbook(lot);
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName(lot.prefixoSku || lot.nomeArquivo)}-precos.xlsx"`);
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/prices/import", requireAuth, requireOwner, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) throw new Error("Envie a planilha de precos do lote.");
    const userId = workspaceUserId(req);
    const lot = await getUserLotDetail(userId, req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nao encontrado." });

    const updates = parseLotPriceWorkbook(req.file, lot);
    if (!updates.length) throw new Error("Nenhuma alteracao de preco foi encontrada na planilha.");

    const updatedProducts = [];
    let updatedLot = lot;
    for (const update of updates) {
      const result = await updateLotProduct({
        userId,
        lotId: lot.id,
        productId: update.product.id,
        payload: { ...update.product, valorUnit: update.valorUnit, precoCusto: update.precoCusto }
      });
      updatedProducts.push(result.product);
      updatedLot = result.lot;
    }

    let bling = { ok: false, error: "Integracao Bling nao executada.", updated: 0, missing: 0, alerted: 0, results: [] };
    try {
      const integration = await getRequiredBlingCredentials(userId);
      bling = await updateExistingBlingProducts({
        integration,
        products: withLotSupplier(updatedProducts, updatedLot),
        saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
      });
      const alertLot = await updateLotProductBlingAlerts({ userId, lotId: lot.id, syncResult: bling });
      if (alertLot) updatedLot = alertLot;
    } catch (blingError) {
      await enqueueProductSyncs({ userId, lot: updatedLot, products: updatedProducts, errorMessage: blingError.message });
      updatedLot = await getUserLotDetail(userId, lot.id);
      bling = { ok: false, error: blingError.message, updated: 0, missing: 0, alerted: 0, results: [] };
    }

    res.json({
      ok: true,
      lot: updatedLot,
      changed: updates.length,
      bling
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/bling/:kind/sync-products", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const data = await getLotBlingData(userId, req.params.lotId, req.params.kind);
    if (!data) return res.status(404).json({ error: "Lote nÃ£o encontrado." });
    if (!data.products.length) throw new Error("Nenhum produto encontrado para enviar ao Bling.");

    const integration = await getRequiredBlingCredentials(userId);
    const result = await syncBlingProducts({
      integration,
      products: withLotSupplier(data.products, data.lot),
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    });
    await enqueueFailedProductSyncs({ userId, lot: data.lot, products: data.products, syncResult: result });
    const updatedLot = await updateLotProductBlingAlerts({ userId, lotId: req.params.lotId, syncResult: result });
    res.json(updatedLot ? { ...result, lot: updatedLot } : result);
  } catch (error) {
    try {
      const userId = workspaceUserId(req);
      const data = await getLotBlingData(userId, req.params.lotId, req.params.kind);
      if (data?.products?.length) {
        await enqueueProductSyncs({ userId, lot: data.lot, products: data.products, errorMessage: error.message });
        const lot = await getUserLotDetail(userId, req.params.lotId);
        return res.status(202).json({
          ok: false,
          queued: data.products.length,
          error: `Bling indisponivel. Produtos ficaram na fila para envio automatico: ${error.message}`,
          lot
        });
      }
    } catch (queueError) {
      console.error("Falha ao enfileirar produtos Bling:", queueError);
    }
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/products/:productId/bling/sync", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const lot = await getUserLotDetail(userId, req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nao encontrado." });

    const product = (lot.products || []).find((item) => item.id === req.params.productId);
    if (!product) return res.status(404).json({ error: "Produto nao encontrado neste lote." });

    const result = await syncSingleLotProductToBling(userId, lot, product);
    const updatedLot = await updateLotProductBlingAlerts({ userId, lotId: req.params.lotId, syncResult: result });
    res.json(updatedLot ? { ...result, lot: updatedLot } : result);
  } catch (error) {
    try {
      const userId = workspaceUserId(req);
      const lot = await getUserLotDetail(userId, req.params.lotId);
      const product = (lot?.products || []).find((item) => item.id === req.params.productId);
      if (lot && product) {
        await enqueueProductSyncs({ userId, lot, products: [product], errorMessage: error.message });
        const updatedLot = await getUserLotDetail(userId, req.params.lotId);
        return res.status(202).json({
          ok: false,
          queued: true,
          error: `Produto ficou na fila para envio automatico ao Bling: ${error.message}`,
          lot: updatedLot
        });
      }
    } catch (queueError) {
      console.error("Falha ao enfileirar produto Bling:", queueError);
    }
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/products/:productId/bling-alert/dismiss", requireAuth, async (req, res) => {
  try {
    const result = await dismissLotProductBlingAlert({
      userId: workspaceUserId(req),
      lotId: req.params.lotId,
      productId: req.params.productId
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.patch("/api/lots/:lotId/products/:productId", requireAuth, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const found = await getUserProductWithLot(userId, req.params.productId);
    if (!found || found.lot.id !== req.params.lotId) return res.status(404).json({ error: "Produto nao encontrado neste lote." });
    const payload = req.session.user?.viewCostPriceAccess === false
      ? { ...found.product, ...req.body, precoCusto: found.product.precoCusto }
      : { ...found.product, ...req.body };
    const result = await updateLotProduct({
      userId,
      lotId: req.params.lotId,
      productId: req.params.productId,
      payload
    });
    await enqueueProductSyncs({ userId, lot: result.lot, products: [result.product], errorMessage: "Produto atualizado aguardando envio ao Bling." });
    result.bling = { ok: false, queued: true, status: "queued", sku: result.product.sku };
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/products/:productId/category-suggestion", requireAuth, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const found = await getUserProductWithLot(userId, req.params.productId);
    if (!found || found.lot.id !== req.params.lotId) return res.status(404).json({ error: "Produto nao encontrado neste lote." });
    const suggestion = await findKnownProductCategory(userId, {
      productId: found.product.id,
      codigoMl: found.product.codigoMl,
      descricao: found.product.descricao
    });
    res.json({ suggestion });
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/lots/:lotId/products/:productId", requireAuth, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const found = await getUserProductWithLot(userId, req.params.productId);
    if (!found || found.lot.id !== req.params.lotId) return res.status(404).json({ error: "Produto nao encontrado neste lote." });

    const product = found.product;
    const lot = found.lot;
    const result = await deleteLotProductRegistration({ userId, lotId: req.params.lotId, productId: req.params.productId });
    let bling = { ok: true, status: "skipped", sku: product.sku };
    try {
      const integration = await getRequiredBlingCredentials(userId);
      bling = await deleteBlingProductBySku({
        integration,
        sku: product.sku,
        saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
      });
      if (bling.status === "delete_failed") throw new Error(bling.error || "Bling nao permitiu remover o cadastro.");
    } catch (blingError) {
      await enqueueProductDeleteSync({ userId, lot, product, errorMessage: blingError.message });
      bling = { ok: false, queued: true, status: "queued", sku: product.sku, error: blingError.message };
    }
    await recordOperatorActivity(req.session.user, "delete_lot_product", {
      lotId: req.params.lotId,
      productId: req.params.productId,
      codigoMl: product.codigoMl || "",
      sku: product.sku || "",
      blingStatus: bling.status
    });
    res.json({ ...result, bling });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/products/:productId/split", requireAuth, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const result = await splitLotProduct({
      userId,
      operatorUserId: operatorUserId(req),
      lotId: req.params.lotId,
      productId: req.params.productId,
      codigoRz: req.body.codigoRz,
      payload: req.body
    });
    const labelQuantity = Math.max(1, Math.round(Number(req.body.sellableQuantity || 1)));
    await enqueueProductSyncs({ userId, lot: result.lot, products: [result.product], errorMessage: "Produto desmembrado aguardando envio ao Bling." });
    const balanceItems = [stockMovementItemFromProduct(result.lot, result.product, labelQuantity)];
    if (result.originalProduct?.sku && result.originalProduct.sku !== result.product.sku) {
      balanceItems.unshift(stockMovementItemFromProduct(result.lot, result.originalProduct, result.originalProduct.qtdTotal));
    }
    await enqueueStockBalanceSync({
      userId,
      lot: result.lot,
      items: balanceItems,
      observacao: `Desmembramento de produto ${result.product.sku || ""}`.trim(),
      errorMessage: "Saldo de desmembramento aguardando envio ao Bling."
    });
    result.lot = await getUserLotDetail(userId, req.params.lotId);
    result.bling = { ok: false, queued: true, status: "queued", sku: result.product.sku };
    scheduleBlingSyncQueue();
    const labelResult = await createLabel(userId, result.product.id, labelQuantity);
    result.label = labelResult?.label || null;
    result.labels = labelResult?.labels || [];
    result.labelQuantity = labelQuantity;
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/bling/stock-balance/sync", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const data = await getLotStockBalanceData(userId, req.params.lotId);
    if (!data) return res.status(404).json({ error: "Lote nao encontrado." });
    if (!data.items.length) throw new Error("Nenhum item bipado/cadastrado neste lote para corrigir saldo.");

    const integration = await getRequiredBlingCredentials(userId);
    const result = await syncBlingStockBalances({
      integration,
      items: data.items,
      depositoName: BLING_STOCK_DEPOSIT,
      observacao: `Correcao de saldo por bipagem ${data.lot.nomeArquivo}`,
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    });
    const updatedLot = await updateLotProductBlingAlerts({ userId, lotId: req.params.lotId, syncResult: result });
    res.json({ ...result, lot: updatedLot || { id: data.lot.id, nomeArquivo: data.lot.nomeArquivo } });
  } catch (error) {
    try {
      const userId = workspaceUserId(req);
      const data = await getLotStockBalanceData(userId, req.params.lotId);
      if (data?.items?.length) {
        await enqueueStockBalanceSync({
          userId,
          lot: data.lot,
          items: data.items,
          observacao: `Correcao de saldo por bipagem ${data.lot.nomeArquivo}`,
          errorMessage: error.message
        });
        const lot = await getUserLotDetail(userId, req.params.lotId);
        return res.status(202).json({
          ok: false,
          queued: data.items.length,
          error: `Correcao de saldo no Bling ficou na fila para tentar novamente: ${error.message}`,
          lot
        });
      }
    } catch (queueError) {
      console.error("Falha ao enfileirar saldo Bling:", queueError);
    }
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/rz/:codigoRz/bling", requireAuth, requireOwner, async (req, res) => {
  try {
    const data = await getRzBlingData(workspaceUserId(req), req.params.lotId, req.params.codigoRz);
    if (!data) return res.status(404).json({ error: "Remessa nÃ£o encontrada neste lote." });

    const csv = buildBlingCsv(data.products, data.lot);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${rzBlingFileName(data.lot, data.codigoRz)}"`);
    res.send(`\uFEFF${csv}`);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/bling/save", requireAuth, requireOwner, async (req, res) => {
  try {
    const data = await getRzBlingData(workspaceUserId(req), req.params.lotId, req.params.codigoRz);
    if (!data) return res.status(404).json({ error: "Remessa nÃ£o encontrada neste lote." });

    const csv = buildBlingCsv(data.products, data.lot);
    const downloadsDir = path.join(os.homedir(), "Downloads");
    await fs.mkdir(downloadsDir, { recursive: true });
    const fileName = await uniqueDownloadName(downloadsDir, rzBlingFileName(data.lot, data.codigoRz));
    const filePath = path.join(downloadsDir, fileName);
    await fs.writeFile(filePath, `\uFEFF${csv}`, "utf8");
    revealFile(filePath);
    res.json({ fileName, path: filePath, count: data.products.length });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/rz/:codigoRz/stock-entry", requireAuth, requireOwner, async (req, res) => {
  try {
    const data = await getRzStockEntryData(workspaceUserId(req), req.params.lotId, req.params.codigoRz);
    if (!data) return res.status(404).json({ error: "Remessa nao encontrada neste lote." });
    if (!data.items.length) return res.status(404).json({ error: "Nenhum item conferido nesta remessa." });

    const csv = buildStockEntryCsvForRz(data);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${rzStockEntryFileName(data.lot, data.codigoRz)}"`);
    res.send(`\uFEFF${csv}`);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/stock-entry/save", requireAuth, requireOwner, async (req, res) => {
  try {
    const data = await getRzStockEntryData(workspaceUserId(req), req.params.lotId, req.params.codigoRz);
    if (!data) return res.status(404).json({ error: "Remessa nao encontrada neste lote." });
    if (!data.items.length) return res.status(404).json({ error: "Nenhum item conferido nesta remessa." });

    const csv = buildStockEntryCsvForRz(data);
    const downloadsDir = path.join(os.homedir(), "Downloads");
    await fs.mkdir(downloadsDir, { recursive: true });
    const fileName = await uniqueDownloadName(downloadsDir, rzStockEntryFileName(data.lot, data.codigoRz));
    const filePath = path.join(downloadsDir, fileName);
    await fs.writeFile(filePath, `\uFEFF${csv}`, "utf8");
    revealFile(filePath);
    res.json({ fileName, path: filePath, count: data.items.length });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/stock-entry/sync", requireAuth, requireOwner, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const data = await getRzStockEntryData(userId, req.params.lotId, req.params.codigoRz);
    if (!data) return res.status(404).json({ error: "Remessa nao encontrada neste lote." });
    if (!data.items.length) return res.status(404).json({ error: "Nenhum item conferido nesta remessa." });

    const integration = await getRequiredBlingCredentials(userId);
    const result = await syncBlingStockEntries({
      integration,
      items: data.items,
      depositoName: BLING_STOCK_DEPOSIT,
      observacao: `Entrada por conferencia RZ ${data.codigoRz}`,
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    });
    const updatedLot = await updateLotProductBlingAlerts({ userId, lotId: req.params.lotId, syncResult: result });
    res.json(updatedLot ? { ...result, lot: updatedLot } : result);
  } catch (error) {
    try {
      const userId = workspaceUserId(req);
      const data = await getRzStockEntryData(userId, req.params.lotId, req.params.codigoRz);
      if (data?.items?.length) {
        await Promise.all(
          data.items.map((item) =>
            enqueueStockMovementSync({
              userId,
              lotId: req.params.lotId,
              codigoRz: req.params.codigoRz,
              item,
              operation: "entry",
              errorMessage: error.message
            })
          )
        );
        const lot = await getUserLotDetail(userId, req.params.lotId);
        return res.status(202).json({
          ok: false,
          queued: data.items.length,
          error: `Entradas no Bling ficaram na fila para tentar novamente: ${error.message}`,
          lot
        });
      }
    } catch (queueError) {
      console.error("Falha ao enfileirar entradas Bling:", queueError);
    }
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/stock-entry/sync-one", requireAuth, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    if (!codigoMl) throw new Error("Informe o SKU da etiqueta ou Codigo ML.");

    const item = await getRzStockMovementItem(userId, req.params.lotId, req.params.codigoRz, codigoMl);
    if (!item) return res.status(404).json({ error: "Produto conferido nao encontrado nesta RZ." });

    const integration = await getRequiredBlingCredentials(userId);
    const result = await syncBlingStockMovement({
      integration,
      item,
      depositoName: BLING_STOCK_DEPOSIT,
      operation: "entry",
      observacao: `Entrada automatica por bipagem RZ ${req.params.codigoRz}`,
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    });
    const updatedLot = await updateLotProductBlingAlerts({ userId, lotId: req.params.lotId, syncResult: result });
    res.json(updatedLot ? { ...result, lot: updatedLot } : result);
  } catch (error) {
    try {
      const userId = workspaceUserId(req);
      const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
      const item = await getRzStockMovementItem(userId, req.params.lotId, req.params.codigoRz, codigoMl);
      if (item) {
        await enqueueStockMovementSync({
          userId,
          lotId: req.params.lotId,
          codigoRz: req.params.codigoRz,
          item,
          operation: "entry",
          errorMessage: error.message
        });
        const lot = await getUserLotDetail(userId, req.params.lotId);
        return res.status(202).json({
          ok: false,
          queued: true,
          error: `Entrada no Bling ficou na fila para tentar novamente: ${error.message}`,
          lot
        });
      }
    } catch (queueError) {
      console.error("Falha ao enfileirar entrada Bling:", queueError);
    }
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/stock-exit/sync-one", requireAuth, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    if (!codigoMl) throw new Error("Informe o SKU da etiqueta ou Codigo ML.");
    const justificativa = normalizeRequiredJustification(req.body.justificativa);
    const operator = operatorAuditLabel(req.session.user);

    const item = await getRzStockMovementItem(userId, req.params.lotId, req.params.codigoRz, codigoMl);
    if (!item) return res.status(404).json({ error: "Produto nao encontrado nesta RZ." });

    const integration = await getRequiredBlingCredentials(userId);
    const result = await syncBlingStockMovement({
      integration,
      item,
      depositoName: BLING_STOCK_DEPOSIT,
      operation: "exit",
      observacao: `Saida automatica por diminuicao RZ ${req.params.codigoRz}. Operador: ${operator}. Justificativa: ${justificativa}`,
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    });
    res.json(result);
  } catch (error) {
    try {
      const userId = workspaceUserId(req);
      const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
      const item = await getRzStockMovementItem(userId, req.params.lotId, req.params.codigoRz, codigoMl);
      if (item) {
        await enqueueStockMovementSync({
          userId,
          lotId: req.params.lotId,
          codigoRz: req.params.codigoRz,
          item,
          operation: "exit",
          errorMessage: error.message
        });
        const lot = await getUserLotDetail(userId, req.params.lotId);
        return res.status(202).json({
          ok: false,
          queued: true,
          error: `Saida no Bling ficou na fila para tentar novamente: ${error.message}`,
          lot
        });
      }
    } catch (queueError) {
      console.error("Falha ao enfileirar saida Bling:", queueError);
    }
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/scan", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    if (!codigoMl) throw new Error("Informe o SKU da etiqueta ou Codigo ML.");
    const result = await scanLotRz({
      userId,
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      codigoMl,
      palletAutomatico: req.body?.palletAutomatico === true,
      confirmarExcedente: req.body?.confirmarExcedente === true
    });
    // Nada foi contado: a tela pergunta ao operador e manda a bipagem de novo.
    if (result.scan?.status === "confirmar_excedente") return res.json(result);
    // Na baixa automatica a peca pode contar em outro pallet: atividade e entrada no Bling seguem esse pallet.
    const codigoRz = result.scan?.codigoRz || req.params.codigoRz;
    // Com o status, a bipagem que falhou (desconhecido, historico, outro_rz) nao conta como peca nos paineis.
    await recordOperatorActivity(req.session.user, "scan_ml", {
      lotId: req.params.lotId,
      codigoRz,
      codigoMl,
      status: result.scan?.status || "",
      ...(result.scan?.palletAberto ? { palletAberto: result.scan.palletAberto } : {})
    });
    if (req.body?.autoStockEntry === true && ["ok", "excedente"].includes(result.scan?.status)) {
      const item = await getRzStockMovementItem(userId, req.params.lotId, codigoRz, codigoMl, result.lot);
      result.bling = await queueScanStockEntry({ userId, lotId: req.params.lotId, codigoRz, item });
    }
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/items/:itemId/increment", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const result = await incrementLotRzItemScan({
      userId,
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      itemId: req.params.itemId
    });
    const codigoMl = result.product?.codigoMl || result.product?.sku || "";
    await recordOperatorActivity(req.session.user, "scan_ml", {
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      codigoMl,
      itemId: req.params.itemId,
      productId: result.product?.id || "",
      source: "plus_button",
      status: result.scan?.status || "ok"
    });

    if (req.body?.autoStockEntry === true && ["ok", "excedente"].includes(result.scan?.status) && result.product?.id) {
      const lot = result.lot?.id ? result.lot : await getUserLotDetail(userId, req.params.lotId);
      const product = (lot?.products || []).find((item) => item.id === result.product.id) || result.product;
      const item = stockMovementItemFromProduct(lot || {}, product, 1);
      result.bling = await queueScanStockEntry({ userId, lotId: req.params.lotId, codigoRz: req.params.codigoRz, item });
    }

    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

// Codigo bipado que nao existe no lote: o operador escolhe a linha da lista e o codigo vira o
// Codigo ML dela. A peca e contada depois pela bipagem normal, feita pela tela.
app.post("/api/lots/:lotId/rz/:codigoRz/items/:itemId/link-code", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const result = await linkLotRzItemCode({
      userId: workspaceUserId(req),
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      itemId: req.params.itemId,
      codigoMl: req.body?.codigoMl
    });
    await recordOperatorActivity(req.session.user, "link_scan_code", {
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      itemId: req.params.itemId,
      productId: result.product?.id || "",
      codigoMl: result.product?.codigoMl || "",
      previousCodigoMl: result.previousCodigoMl
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/scan/decrement", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    if (!codigoMl) throw new Error("Informe o SKU da etiqueta ou Codigo ML para diminuir.");
    const justificativa = normalizeRequiredJustification(req.body.justificativa);
    await recordOperatorActivity(req.session.user, "decrement_scan", { lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl, justificativa });
    res.json(await decrementLotRzScan({ userId: workspaceUserId(req), lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl }));
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/items/decrement-quantity", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    if (!codigoMl) throw new Error("Informe o SKU da etiqueta ou Codigo ML para diminuir.");
    const justificativa = normalizeRequiredJustification(req.body.justificativa);
    await recordOperatorActivity(req.session.user, "decrement_item_quantity", { lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl, justificativa });
    res.json(await decrementDiverseLotItemQuantity({ userId: workspaceUserId(req), lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl }));
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/lots/:lotId/rz/:codigoRz/items/:itemId", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const result = await deleteLotRzItem({
      userId: workspaceUserId(req),
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      itemId: req.params.itemId
    });
    await recordOperatorActivity(req.session.user, "delete_rz_item", {
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      itemId: req.params.itemId,
      codigoMl: result.item?.product?.codigoMl || "",
      sku: result.item?.product?.sku || ""
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/external-excess", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    await recordOperatorActivity(req.session.user, "create_external_excess", { lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl, status: "criado" });
    const result = await createExternalExcess({
      userId,
      createdByUserId: req.session.user?.id,
      operatorUserId: operatorUserId(req),
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      codigoMl
    });
    result.lot = await getUserLotDetail(userId, req.params.lotId);
    await enqueueProductSyncs({ userId, lot: result.lot, products: [result.product], errorMessage: "Produto aguardando envio ao Bling." });
    await enqueueStockMovementSync({
      userId,
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      item: stockMovementItemFromProduct(result.lot, result.product),
      operation: "entry",
      errorMessage: "Entrada de estoque aguardando envio ao Bling."
    });
    result.bling = { ok: false, queued: true, status: "queued", sku: result.product.sku };
    scheduleBlingSyncQueue();
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/external-excess/manual", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    await recordOperatorActivity(req.session.user, "create_manual_product", { lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl, status: "criado" });
    const result = await createManualExternalExcess({
      userId,
      createdByUserId: req.session.user?.id,
      operatorUserId: operatorUserId(req),
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      codigoMl,
      manualProduct: req.body.manualProduct
    });
    await enqueueProductSyncs({ userId, lot: result.lot, products: [result.product], errorMessage: "Produto aguardando envio ao Bling." });
    await enqueueStockMovementSync({
      userId,
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      item: stockMovementItemFromProduct(result.lot, result.product),
      operation: "entry",
      errorMessage: "Entrada de estoque aguardando envio ao Bling."
    });
    result.lot = await getUserLotDetail(userId, req.params.lotId);
    result.bling = { ok: false, queued: true, status: "queued", sku: result.product.sku };
    scheduleBlingSyncQueue();
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/lots/:lotId/rz/:codigoRz/external-excess", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    if (!codigoMl) throw new Error("Informe o Codigo ML.");

    const product = await getExternalExcessProduct({ userId, lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl });
    const lot = await getUserLotDetail(userId, req.params.lotId);
    const result = await deleteExternalExcess({ userId, lotId: req.params.lotId, codigoRz: req.params.codigoRz, codigoMl });
    let bling = { ok: true, status: "skipped", sku: product.sku };
    try {
      const integration = await getRequiredBlingCredentials(userId);
      bling = await deleteBlingProductBySku({
        integration,
        sku: product.sku,
        saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
      });
      if (bling.status === "delete_failed") throw new Error(bling.error || "Bling nao permitiu remover o cadastro.");
    } catch (blingError) {
      await enqueueProductDeleteSync({ userId, lot, product, errorMessage: blingError.message });
      bling = { ok: false, queued: true, status: "queued", sku: product.sku, error: blingError.message };
    }
    await recordOperatorActivity(req.session.user, "delete_external_excess", {
      lotId: req.params.lotId,
      codigoRz: req.params.codigoRz,
      codigoMl,
      sku: product.sku,
      blingStatus: bling.status
    });
    res.json({ ...result, bling });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/sku-reservations/ensure-active", requireAuth, async (req, res) => {
  try {
    const reservation = await ensureActiveSkuReservation({
      userId: workspaceUserId(req),
      lotId: req.params.lotId,
      operatorUserId: operatorUserId(req)
    });
    res.json({ ok: true, reservation: { id: reservation.id, expiresAt: reservation.expiresAt } });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/diverse-items", requireAuth, requireOpenPallet, async (req, res) => {
  try {
    const userId = workspaceUserId(req);
    const codigoMl = String(req.body.codigoMl || "").trim().toUpperCase();
    const codigoRz = String(req.body.codigoRz || "").trim();
    const preview = Boolean(req.body.preview);
    const result = await addDiverseLotItem({
      userId,
      createdByUserId: req.session.user?.id,
      operatorUserId: operatorUserId(req),
      lotId: req.params.lotId,
      codigoMl,
      codigoRz,
      manualProduct: req.body.manualProduct,
      valorUnitOverride: req.body.valorUnitOverride,
      quantidade: req.body.quantidade ?? req.body.manualProduct?.quantidade,
      preview,
      allowDuplicate: Boolean(req.body.allowDuplicate)
    });

    if (!preview && result?.product?.id) {
      await recordOperatorActivity(req.session.user, "scan_ml", {
        lotId: req.params.lotId,
        codigoRz,
        codigoMl,
        productId: result.product.id,
        source: "diverse_lot",
        status: result.status
      });
      if (result.status === "cadastro_manual") {
        await recordOperatorActivity(req.session.user, "create_manual_product", {
          lotId: req.params.lotId,
          codigoRz,
          codigoMl,
          productId: result.product.id,
          source: "diverse_lot"
        });
      }
      result.lot = await getUserLotDetail(userId, req.params.lotId);
      if (result.stockEntryRequired === false || Number(result.quantityApplied || 0) <= 0) {
        result.bling = { ok: true, skipped: true, status: "not_needed", sku: result.product.sku };
      } else {
        await enqueueProductSyncs({ userId, lot: result.lot, products: [result.product], errorMessage: "Produto aguardando envio ao Bling." });
        await enqueueStockMovementSync({
          userId,
          lotId: req.params.lotId,
          codigoRz,
          item: stockMovementItemFromProduct(result.lot, result.product, result.quantityApplied || 1),
          operation: "entry",
          errorMessage: "Entrada de estoque aguardando envio ao Bling."
        });
        result.bling = { ok: false, queued: true, status: "queued", sku: result.product.sku };
        scheduleBlingSyncQueue();
      }
    }

    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/products/:productId/catalog-suggestion", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(
      await suggestCatalogUpdate({
        userId: workspaceUserId(req),
        createdByUserId: req.session.user?.id,
        operatorUserId: operatorUserId(req),
        lotId: req.params.lotId,
        productId: req.params.productId,
        payload: req.body
      })
    );
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/rz/:codigoRz/pallet/:format", requireAuth, requireOwner, async (req, res) => {
  try {
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nÃ£o encontrado." });

    const pallet = buildPalletReport(lot, req.params.codigoRz);
    if (!pallet) return res.status(404).json({ error: "RZ nÃ£o encontrado neste lote." });

    const format = String(req.params.format || "").toLowerCase();
    const fileBase = `${safeFileName(lot.prefixoSku)}-${safeFileName(pallet.rz.codigoRz)}-pallet`;
    if (format === "xlsx") {
      const workbook = buildPalletWorkbook(pallet);
      const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${fileBase}.xlsx"`);
      return res.send(buffer);
    }

    if (format === "pdf") {
      const buffer = await buildPalletPdf(pallet);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${fileBase}.pdf"`);
      return res.send(buffer);
    }

    res.status(400).json({ error: "Formato invÃ¡lido." });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/lots/:lotId/pallet-closures", requireAuth, async (req, res) => {
  try {
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nao encontrado." });
    res.json({ closures: await listPalletClosures(lot.id), canReopen: canReopenPallet(req) });
  } catch (error) {
    sendError(res, error);
  }
});

// Fechar e idempotente: fechar de novo devolve o fechamento original.
app.post("/api/lots/:lotId/rz/:codigoRz/close", requireAuth, async (req, res) => {
  try {
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nao encontrado." });
    if (!buildPalletClosingReport(lot, req.params.codigoRz)) return res.status(404).json({ error: "Pallet nao encontrado neste lote." });
    const closure = await closePallet({
      lotId: lot.id,
      codigoRz: req.params.codigoRz,
      userId: req.session.user?.id || null,
      userName: req.session.user?.name || ""
    });
    await recordOperatorActivity(req.session.user, "close_pallet", { lotId: lot.id, codigoRz: closure.codigoRz });
    res.json({ closure });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/lots/:lotId/rz/:codigoRz/reopen", requireAuth, async (req, res) => {
  try {
    if (!canReopenPallet(req)) return res.status(403).json({ error: "Somente o usuario principal ou um administrador da conta pode reabrir o Pallet." });
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nao encontrado." });
    const reopened = await reopenPallet({ lotId: lot.id, codigoRz: req.params.codigoRz });
    await recordOperatorActivity(req.session.user, "reopen_pallet", { lotId: lot.id, codigoRz: String(req.params.codigoRz || "").trim().toUpperCase() });
    res.json({ reopened });
  } catch (error) {
    sendError(res, error);
  }
});

// Relatorio de fechamento do pallet (bipagem sem planilha): produtos, quantidade bipada, custo, venda e totais.
// Aberto a qualquer usuario do workspace: e a impressao final de quem fecha o pallet para o stretch.
app.get("/api/lots/:lotId/rz/:codigoRz/closing-report.pdf", requireAuth, async (req, res) => {
  try {
    const lot = await getUserLotDetail(workspaceUserId(req), req.params.lotId);
    if (!lot) return res.status(404).json({ error: "Lote nao encontrado." });

    const report = buildPalletClosingReport(lot, req.params.codigoRz);
    if (!report) return res.status(404).json({ error: "Pallet nao encontrado neste lote." });

    // Pallet fechado: quem e quando vem do fechamento gravado (reimprimir sai igual). Aberto: previa com a hora atual.
    const closure = await getPalletClosure(lot.id, report.codigoRz);
    await recordOperatorActivity(req.session.user, "pallet_closing_report", { lotId: lot.id, codigoRz: report.codigoRz });
    const buffer = await buildPalletClosingPdf(report, {
      closedBy: closure ? closure.closedByName : req.session.user?.name || "",
      closedAt: closure ? new Date(closure.closedAt) : null,
      generatedAt: new Date()
    });
    const fileBase = `${safeFileName(lot.prefixoSku)}-${safeFileName(report.codigoRz)}-fechamento`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${fileBase}.pdf"`);
    res.send(buffer);
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/search", requireAuth, async (req, res) => {
  const search = String(req.query.q || req.query.codigoMl || "").trim();
  if (search) await recordOperatorActivity(req.session.user, "search_ml", { codigoMl: search.toUpperCase(), query: search });
  res.json({ results: await searchProducts(workspaceUserId(req), search) });
});

app.post("/api/operator-activity", requireAuth, async (req, res) => {
  try {
    await recordOperatorActivity(req.session.user, String(req.body.action || ""), req.body.metadata || {});
    res.json({ ok: true });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/labels", requireAuth, async (req, res) => {
  const userId = workspaceUserId(req);
  const productContext = await getUserProductWithLot(userId, req.body.productId);
  if (!productContext) return res.status(404).json({ error: "Produto nao encontrado." });
  const settings = await getUserConferenceSettings(userId);
  const categorySettings = settings.fields?.category || {};
  const shouldReviewProduct = Boolean(settings.reviewBeforePrint);
  const missingRequiredCategory = categorySettings.enabled && categorySettings.required && !String(productContext.product.categoria || "").trim();
  if ((shouldReviewProduct || missingRequiredCategory) && !req.body.reviewed) {
    return res.status(409).json({
      error: "Confira os dados do produto antes de imprimir esta etiqueta.",
      code: shouldReviewProduct ? "review_required_before_print" : "category_required_before_print",
      product: productContext.product,
      lotId: productContext.lot.id
    });
  }
  const result = await createLabel(userId, req.body.productId, req.body.quantity);
  if (!result) return res.status(404).json({ error: "Produto não encontrado." });
  res.json(result);
});

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Rota da API nao encontrada." });
});

app.use((error, req, res, next) => {
  if (!req.path.startsWith("/api")) return next(error);
  sendError(res, error);
});

app.get(["/", "/entradas", "/lotes", "/lotes/*", "/busca", "/transferencias", "/expedicao", "/estoque", "/triagem", "/triagem/*", "/laudo", "/laudo/*", "/perfil", "/operadores/cadastro/*"], (req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "index.html"));
});

async function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: "Faça login para continuar." });
  try {
    const user = await refreshSessionUser(req);
    if (!user) return res.status(401).json({ error: "Faça login para continuar." });
    if (isLaudoViewer(user)) return res.status(403).json({ error: "Este login so visualiza laudos." });
    next();
  } catch (error) {
    sendError(res, error);
  }
}

async function refreshSessionUser(req) {
  const sessionUser = req.session.user;
  if (!sessionUser) return null;
  if (sessionUser.id === ADMIN_USER.id && sessionUser.role === "admin") return sessionUser;

  const freshUser = await getPublicUserById(sessionUser.id);
  if (!freshUser) {
    req.session.user = null;
    return null;
  }
  const user = await userWithLargeQrLabelAccess(freshUser);
  req.session.user = user;
  return user;
}

async function userWithLargeQrLabelAccess(user) {
  if (!user || user.role === "admin") return user;
  const ownerUserId = user.workspaceUserId || user.parentUserId || user.id;
  const owner = ownerUserId === user.id ? user : await getPublicUserById(ownerUserId).catch(() => null);
  const ownerEmail = String(owner?.email || "").trim().toLowerCase();
  const isAllowedOwner = ownerEmail === LARGE_QR_LABEL_EMAIL;
  const isOwner = !user.parentUserId && (user.role || "owner") === "owner";
  return { ...user, privateClassesAccess: hasPrivateClassAccess(owner), largeQrLabelAccess: Boolean(isAllowedOwner && (isOwner || user.largeQrLabelAccess)) };
}

async function requireLargeQrLabelOwnerAccess(req, res, next) {
  try {
    const user = await userWithLargeQrLabelAccess(await refreshSessionUser(req));
    const role = user?.role || (user?.parentUserId ? "operator" : "owner");
    if (role === "owner" && user?.largeQrLabelAccess) return next();
    return res.status(403).json({ error: "Etiqueta 100x150 QR nao liberada para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requireAdmin(req, res, next) {
  try {
    const user = await refreshSessionUser(req);
    if (user?.role !== "admin") return res.status(403).json({ error: "Acesso restrito ao back office." });
    next();
  } catch (error) {
    sendError(res, error);
  }
}

// Usuario principal ou administrador da conta: so para criar lote e marcar leilao.
function requireAccountManager(req, res, next) {
  const role = req.session.user?.role || (req.session.user?.parentUserId ? "operator" : "owner");
  if (role !== "owner" && role !== "account_admin") return res.status(403).json({ error: "Acesso restrito ao usuario principal ou administrador da conta." });
  next();
}

function requireOwner(req, res, next) {
  const role = req.session.user?.role || (req.session.user?.parentUserId ? "operator" : "owner");
  if (role !== "owner" && !(role === "account_admin" && req.path.startsWith("/api/operators"))) return res.status(403).json({ error: "Acesso restrito ao usuario principal." });
  next();
}

// Pallet fechado nao aceita bipagem, ajuste de quantidade nem exclusao de item ate ser reaberto.
// O Pallet vem da URL (:codigoRz) ou do corpo (bipagem sem planilha).
// Erro ao consultar o fechamento deixa passar: a trava nova nunca pode parar a bipagem de todos os lotes.
async function requireOpenPallet(req, res, next) {
  let closure = null;
  try {
    const codigoRz = req.params.codigoRz || req.body?.codigoRz;
    closure = codigoRz ? await getPalletClosure(req.params.lotId, codigoRz) : null;
  } catch (error) {
    console.error("Falha ao consultar pallet fechado (bipagem segue liberada):", error);
    return next();
  }
  if (!closure) return next();
  res.status(409).json({
    code: "PALLET_CLOSED",
    closure,
    error: `Pallet ${closure.codigoRz} foi fechado${closure.closedByName ? ` por ${closure.closedByName}` : ""}. Peca para o responsavel reabrir antes de bipar.`
  });
}

function canReopenPallet(req) {
  const role = req.session.user?.role || (req.session.user?.parentUserId ? "operator" : "owner");
  return ["owner", "account_admin"].includes(role);
}

function requireOwnerFeature(featureKey, message) {
  return async (req, res, next) => {
    try {
      const freshUser = await refreshSessionUser(req);
      const role = freshUser?.role || (freshUser?.parentUserId ? "operator" : "owner");
      if ((role === "owner" || (role === "account_admin" && req.path.startsWith("/api/operators"))) && freshUser?.[featureKey]) return next();
      return res.status(403).json({ error: message });
    } catch (error) {
      sendError(res, error);
    }
  };
}

async function userHasWorkspaceFeature(user, featureKey) {
  if (!user) return false;
  const role = user.role || (user.parentUserId ? "operator" : "owner");
  if (role === "owner") return Boolean(user[featureKey]);
  if (!user[featureKey]) return false;

  const ownerUserId = user.workspaceUserId || user.parentUserId;
  if (!ownerUserId) return false;
  const owner = await getPublicUserById(ownerUserId).catch(() => null);
  return Boolean(owner?.[featureKey]);
}

async function requireOperatorStatsAccess(req, res, next) {
  try {
    if (req.session.user?.role === "admin") return next();
    const freshUser = await refreshSessionUser(req);
    const role = freshUser?.role || (freshUser?.parentUserId ? "operator" : "owner");
    if (["owner", "account_admin"].includes(role) || await userHasWorkspaceFeature(freshUser, "operatorStatsAccess")) return next();
    return res.status(403).json({ error: "Estatisticas de operadores nao liberadas para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requireTriageAccess(req, res, next) {
  try {
    if (req.session.user?.role === "admin") return next();
    const freshUser = await refreshSessionUser(req);
    if (await userHasWorkspaceFeature(freshUser, "triageAccess")) return next();
    return res.status(403).json({ error: "Modulo de triagem nao liberado para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requireTriageViewOrStockTransferAcceptanceAccess(req, res, next) {
  try {
    if (req.session.user?.role === "admin") return next();
    const freshUser = await refreshSessionUser(req);
    if (await userHasWorkspaceFeature(freshUser, "triageAccess") || await userHasWorkspaceFeature(freshUser, "stockTransferAcceptanceAccess")) return next();
    return res.status(403).json({ error: "Visualizacao de laudo ou entrada WMS nao liberada para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requireTransferAccess(req, res, next) {
  try {
    if (req.session.user?.role === "admin") return next();
    const freshUser = await refreshSessionUser(req);
    if (await userHasWorkspaceFeature(freshUser, "transferAccess")) return next();
    return res.status(403).json({ error: "Modulo de transferencia nao liberado para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requireStockTransferAcceptanceAccess(req, res, next) {
  try {
    if (req.session.user?.role === "admin") return next();
    const freshUser = await refreshSessionUser(req);
    if (await userHasWorkspaceFeature(freshUser, "stockTransferAcceptanceAccess")) return next();
    return res.status(403).json({ error: "Entrada WMS nao liberada para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requireTransferLotAcceptanceDeposit(req, res, lot = null) {
  const currentLot = lot || await getTransferLotDetail(workspaceUserId(req), req.params.transferLotId);
  if (!currentLot) return null;
  if (req.session.user?.role === "admin") return currentLot;
  const freshUser = await refreshSessionUser(req);
  if (await userHasWorkspaceFeature(freshUser, "stockTransferAcceptanceAccess") && userCanAcceptDeposit(freshUser, currentLot.depositoDestino)) return currentLot;
  const error = new Error(`Operador nao autorizado a aceitar entradas no deposito ${currentLot.depositoDestino || "destino"}.`);
  error.status = 403;
  throw error;
}

async function requireTransferViewOrAcceptanceAccess(req, res, next) {
  try {
    if (req.session.user?.role === "admin") return next();
    const freshUser = await refreshSessionUser(req);
    if (await userHasWorkspaceFeature(freshUser, "transferAccess") || await userHasWorkspaceFeature(freshUser, "stockTransferAcceptanceAccess")) return next();
    return res.status(403).json({ error: "Transferencia ou entrada WMS nao liberada para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requireTransferOrTriageAccess(req, res, next) {
  try {
    if (req.session.user?.role === "admin") return next();
    const freshUser = await refreshSessionUser(req);
    if (await userHasWorkspaceFeature(freshUser, "transferAccess") || await userHasWorkspaceFeature(freshUser, "triageAccess")) return next();
    return res.status(403).json({ error: "Modulo de transferencia ou triagem nao liberado para este usuario." });
  } catch (error) {
    sendError(res, error);
  }
}

async function requirePublicTransferReceiveAllowed(req, res, next) {
  try {
    const lot = await getPublicTransferLotDetail(req.params.transferLotId);
    if (!lot) return res.status(404).json({ error: "Estrutura de transferencia nao encontrada." });
    if (lot.source === "triage") {
      return res.status(403).json({ error: "Estrutura gerada pela triagem exige operador autorizado." });
    }
    return next();
  } catch (error) {
    sendError(res, error);
  }
}

function workspaceUserId(req) {
  return req.session?.user?.workspaceUserId || req.session?.user?.id;
}

function operatorUserId(req) {
  const user = req.session?.user;
  const role = user?.role || (user?.parentUserId ? "operator" : "owner");
  return ["operator", "account_admin"].includes(role) ? user.id : null;
}

function isOwnerSession(req) {
  const user = req.session?.user;
  const role = user?.role || (user?.parentUserId ? "operator" : "owner");
  return role === "owner";
}

function isOperatorSession(req) {
  const user = req.session?.user;
  const role = user?.role || (user?.parentUserId ? "operator" : "owner");
  return ["operator", "account_admin", "laudo_viewer"].includes(role);
}

function sanitizeOperatorCostPayload(req, payload) {
  if (!isOperatorSession(req) || payload == null) return payload;
  return stripCostFields(payload, { allowUnitCost: Boolean(req.session.user?.viewCostPriceAccess) });
}

function stripCostFields(value, options = {}) {
  if (Array.isArray(value)) return value.map((item) => stripCostFields(item, options));
  if (!value || typeof value !== "object") return value;

  const result = {};
  for (const [key, childValue] of Object.entries(value)) {
    if (isOperatorHiddenCostField(key, options)) continue;
    result[key] = stripCostFields(childValue, options);
  }
  return result;
}

function isOperatorHiddenCostField(key, { allowUnitCost = false } = {}) {
  if (allowUnitCost && OPERATOR_ALLOWED_UNIT_COST_FIELDS.has(key)) return false;
  const normalized = String(key || "").toLowerCase();
  return normalized.includes("cost") || normalized.includes("custo") || OPERATOR_HIDDEN_COST_FIELDS.has(key);
}

const OPERATOR_ALLOWED_UNIT_COST_FIELDS = new Set([
  "precoCusto",
  "preco_custo",
  "costPrice"
]);

const OPERATOR_HIDDEN_COST_FIELDS = new Set([
  "precoCusto",
  "preco_custo",
  "costPrice",
  "custo",
  "custoMedioUnitario",
  "custo_medio_unitario",
  "tipoCusto",
  "tipo_custo",
  "percentualCusto",
  "percentual_custo",
  "percentualArremate",
  "percentual_arremate"
]);

async function laudoLabel(item) {
  const settings = await getUserTriageTransferSettings(item.userId);
  return findTriageDiagnosisOption(settings, item.diagnosisCondition)?.label || "";
}

// Login "So laudos": agrupamento da conta pelo id (QR da etiqueta) ou pelo nome exato digitado (ex.: REB-211226-11).
async function findGroupingForLaudoViewer(userId, value) {
  const text = String(value || "").trim();
  if (!text || text.length > 100) return null;
  const byId = await getTransferLotDetail(userId, text, { photos: false });
  if (byId) return byId;
  const wanted = text.toUpperCase();
  const found = (await listTransferLots(userId, { query: text, limit: 20 })).find((lot) => String(lot.name || "").trim().toUpperCase() === wanted);
  return found || null;
}

function triageStatusUrl(req, code) {
  return `${req.protocol}://${req.get("host")}/laudo/${encodeURIComponent(code)}`;
}

let warnedInvalidPublicBaseUrl = false;

// Base dos links impressos (QR de leilao). PUBLIC_BASE_URL invalida e ignorada, com um aviso so.
function publicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || "").trim();
  if (configured && !isValidPublicBaseUrl(configured) && !warnedInvalidPublicBaseUrl) {
    warnedInvalidPublicBaseUrl = true;
    console.warn("PUBLIC_BASE_URL invalida, ignorada.");
  }
  return resolvePublicBaseUrl({ configured, host: req.get("host") || "", protocol: req.protocol });
}

function publicLaudoUrl(req, token) {
  return `${publicBaseUrl(req)}/p/${token}`;
}

async function publicUserForId(userId) {
  if (!userId) return null;
  try {
    return await getPublicUserById(userId);
  } catch (error) {
    if (error.status && error.status !== 404) throw error;
    return null;
  }
}

// Versao leve para a fila: sem foto e sem QR (o detalhe busca a etiqueta completa), usuarios e
// permissao de exclusao resolvidos uma vez por carregamento em vez de consultas por etiqueta.

async function withTriageListData(req, items = []) {
  const users = new Map();
  const userFor = (id) => {
    if (!id) return null;
    if (!users.has(id)) users.set(id, publicUserForId(id));
    return users.get(id);
  };
  const canDelete = await getTriageDeletePolicy({
    userId: workspaceUserId(req),
    requesterUserId: req.session.user?.id,
    isOwner: isOwnerSession(req)
  });
  return Promise.all(items.map(async (item) => {
    const [operatorUser, createdByUser] = await Promise.all([userFor(item.operatorUserId), userFor(item.createdByUserId)]);
    return {
      ...item,
      diagnosisPhoto: "",
      hasDiagnosisPhoto: item.hasDiagnosisPhoto ?? Boolean(item.diagnosisPhoto),
      operatorUser,
      createdByUser,
      diagnosedByUser: item.diagnosedAt ? operatorUser : null,
      canDelete: canDelete(item),
      statusUrl: triageStatusUrl(req, item.code)
    };
  }));
}

const AUCTION_PHOTO_MESSAGE = "Item de leilao precisa da foto do teste.";
const AUCTION_HOST_MESSAGE = "Abra o Etiquefacil pelo endereco publico para imprimir a etiqueta de leilao.";

async function withTriageQrData(req, value, { includeHistory = false, includeTransfer = false, promote = true } = {}) {
  if (Array.isArray(value)) return Promise.all(value.map((item) => withTriageQrData(req, item, { includeHistory, includeTransfer, promote: false })));
  // Promocao a leilao so para um item (detalhe, criacao, laudo, impressao); nunca na lista da fila.
  if (promote !== false && value && !value.leilao) {
    const promoted = await ensureTriageItemAuction(workspaceUserId(req), value.code);
    if (promoted?.leilao === true) value = promoted;
  }
  const statusUrl = triageStatusUrl(req, value.code);
  const [operatorUser, createdByUser, diagnosedByUser] = await Promise.all([
    publicUserForId(value.operatorUserId),
    publicUserForId(value.createdByUserId),
    value.diagnosedAt ? publicUserForId(value.operatorUserId) : null
  ]);
  const canDelete = await canDeleteTriageItem({
    userId: workspaceUserId(req),
    code: value.code,
    requesterUserId: req.session.user?.id,
    isOwner: isOwnerSession(req)
  });
  const diagnosisHistory = includeHistory
    ? await Promise.all(
        (await listTriageDiagnosisHistory({ userId: workspaceUserId(req), code: value.code })).map(async (event) => ({
          ...event,
          operatorUser: await publicUserForId(event.operatorUserId)
        }))
      )
    : undefined;
  const triageTransfer = includeTransfer ? await getTriageTransferLot(workspaceUserId(req), value.id) : undefined;
  let auctionFields = {};
  if (value.leilao === true && value.publicToken) {
    const publicUrl = publicLaudoUrl(req, value.publicToken);
    let auctionPrintBlock = "";
    if (!isPublicHost(hostOfUrl(publicBaseUrl(req)))) auctionPrintBlock = AUCTION_HOST_MESSAGE;
    else if (value.status === "diagnosticado" && !value.hasDiagnosisPhoto && !value.diagnosisPhoto) auctionPrintBlock = AUCTION_PHOTO_MESSAGE;
    auctionFields = {
      publicUrl,
      publicQrDataUrl: await QRCode.toDataURL(publicUrl, { margin: 1, width: 220 }),
      auctionPrintBlock
    };
  }
  return {
    ...value,
    ...auctionFields,
    operatorUser,
    createdByUser,
    diagnosedByUser,
    canDelete,
    ...(includeHistory ? { diagnosisHistory } : {}),
    ...(includeTransfer ? { triageTransfer } : {}),
    statusUrl,
    qrDataUrl: await QRCode.toDataURL(statusUrl, { margin: 1, width: 220 })
  };
}

async function syncTriageItemToBling(userId, item) {
  if (!item?.sku && !item?.productCode && !item?.codigoBling2) return { ok: false, skipped: true, error: "Produto sem SKU/codigo para atualizar no Bling." };
  if (!item?.ean && !item?.asin && !item?.alturaCaixa && !item?.larguraCaixa && !item?.comprimentoCaixa && !item?.pesoCaixa) return { ok: true, skipped: true };
  try {
    const integration = await getUserBlingCredentials(userId);
    if (!integration?.accessToken || !integration?.refreshToken) return { ok: false, skipped: true, error: "Bling nao autorizado para este usuario." };
    const blingApp = await getBlingAppCredentials(userId);
    return await updateBlingProductFromTriage({
      integration: { ...integration, clientId: blingApp.clientId, clientSecret: blingApp.clientSecret },
      item,
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    });
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function expeditionDocumentForOrder(userId, order) {
  const settings = await getUserTriageTransferSettings(userId);
  const storeName = String(order.lojaNome || "").trim().toLowerCase();
  for (const deposit of settings.wmsDeposits || []) {
    const store = (deposit.stores || []).find((candidate) => storeName && String(candidate.name || "").trim().toLowerCase() === storeName);
    if (store) return normalizeExpeditionDocument(store.expeditionDocument);
  }
  return "shipping_label";
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Tempo esgotado")), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

async function findWmsExpeditionOrder(userId, orderId) {
  const expedition = await listWmsExpedition(userId);
  const order = (expedition.orders || []).find((candidate) => candidate.id === orderId);
  if (!order) throw Object.assign(new Error("Pedido de expedicao nao encontrado."), { status: 404 });
  return order;
}

// Etiqueta montada fica em memoria por um tempo: a tela de impressao busca o PDF logo depois
// do preparo, e a reimpressao nao precisa ir ao Bling de novo.
async function getExpeditionShippingLabel(userId, order) {
  const key = `${userId}:${order.id}`;
  const cached = expeditionLabelCache.get(key);
  if (cached && Date.now() - cached.createdAt < EXPEDITION_LABEL_CACHE_MS) return cached.promise;

  const promise = (async () => {
    const account = await blingAccountForWmsDeposit(userId, order.wmsDepositName);
    const pdf = await getBlingShippingLabelPdf({
      integration: await getRequiredBlingAccountCredentials(userId, account),
      blingPedidoId: order.blingPedidoId,
      saveIntegration: blingAccountSaver(userId, account)
    });
    return buildShippingLabelWithDanfeKey(pdf);
  })();
  expeditionLabelCache.set(key, { promise, createdAt: Date.now() });
  promise.catch(() => expeditionLabelCache.delete(key));
  for (const [cacheKey, entry] of expeditionLabelCache) {
    if (Date.now() - entry.createdAt >= EXPEDITION_LABEL_CACHE_MS) expeditionLabelCache.delete(cacheKey);
  }
  return promise;
}

async function scanTransferLotWithBlingFallback({ userId, transferLotId, code }) {
  try {
    return await scanTransferLot({ userId, transferLotId, code });
  } catch (error) {
    if (error.status !== 404 || !String(error.message || "").includes("Produto nao encontrado")) throw error;
  }

  const integration = await getUserBlingCredentials(userId);
  if (!integration?.accessToken || !integration?.refreshToken) {
    const error = new Error("Produto nao encontrado nos lotes deste usuario e o Bling nao esta autorizado.");
    error.status = 404;
    throw error;
  }

  const blingApp = await getBlingAppCredentials(userId);
  const product = await lookupBlingProductForTriage({
    integration: { ...integration, clientId: blingApp.clientId, clientSecret: blingApp.clientSecret },
    code,
    saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
  });
  if (!product) {
    const error = new Error("Produto nao encontrado nos lotes deste usuario nem no Bling.");
    error.status = 404;
    throw error;
  }

  return scanTransferLot({ userId, transferLotId, code, externalProduct: product });
}

async function isAdminLogin(email, password) {
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD_HASH) return false;
  if (String(email || "").trim().toLowerCase() !== ADMIN_EMAIL) return false;
  return bcrypt.compare(String(password || ""), ADMIN_PASSWORD_HASH);
}

function loginAttemptKey(req) {
  return `${req.ip}|${String(req.body?.email || "").trim().toLowerCase()}`;
}

function loginLockRemainingMs(key) {
  const entry = loginFailures.get(key);
  if (!entry?.lockedUntil) return 0;
  const remaining = entry.lockedUntil - Date.now();
  if (remaining > 0) return remaining;
  loginFailures.delete(key);
  return 0;
}

function registerLoginFailure(key) {
  const now = Date.now();
  const entry = loginFailures.get(key);
  const withinWindow = entry && now - entry.firstFailureAt < LOGIN_LOCK_MS;
  const failures = withinWindow ? entry.failures + 1 : 1;
  loginFailures.set(key, {
    failures,
    firstFailureAt: withinWindow ? entry.firstFailureAt : now,
    lockedUntil: failures >= LOGIN_MAX_FAILURES ? now + LOGIN_LOCK_MS : 0
  });
  if (loginFailures.size > 5000) {
    for (const [storedKey, stored] of loginFailures) {
      if (!stored.lockedUntil && now - stored.firstFailureAt > LOGIN_LOCK_MS) loginFailures.delete(storedKey);
    }
  }
}

function parsePositiveInteger(value, message) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1 || !Number.isInteger(number)) throw new Error(message);
  return number;
}

function hashInviteToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

function sendError(res, error) {
  noteApiError(error, res);
  const { status, message } = publicErrorDetails(error);
  if (status >= 500 || isDatabaseOperationalError(error)) {
    console.error("Erro interno da API:", error);
  }
  res.status(status).json({ error: message, code: error.code });
}

function publicErrorDetails(error) {
  if (isDatabaseOperationalError(error)) {
    return {
      status: 503,
      message: "Banco de dados ocupado no momento. Tente novamente em alguns segundos."
    };
  }

  const status = Number(error.status || 400);
  if (status >= 500) {
    return { status, message: "Erro interno do servidor. Tente novamente em alguns instantes." };
  }

  return { status, message: error.message || "Erro inesperado." };
}

function isDatabaseOperationalError(error) {
  const message = String(error?.message || "").toLowerCase();
  return (
    error?.code === "55P03" ||
    error?.code === "57014" ||
    message.includes("lock timeout") ||
    message.includes("canceling statement due to lock timeout") ||
    message.includes("query read timeout") ||
    message.includes("statement timeout") ||
    message.includes("timeout exceeded when trying to connect") ||
    message.includes("connection terminated") ||
    message.includes("terminating connection") ||
    message.includes("enetunreach") ||
    message.includes("etimedout") ||
    message.includes("econnreset")
  );
}

function hasBlingAppConfig() {
  return Boolean(config.blingClientId && config.blingClientSecret);
}

async function getBlingAppCredentials(userId) {
  if (hasBlingAppConfig()) {
    return { clientId: config.blingClientId, clientSecret: config.blingClientSecret };
  }
  const appConfig = await getBlingAppConfig();
  if (appConfig?.clientId && appConfig?.clientSecret) {
    return { clientId: appConfig.clientId, clientSecret: appConfig.clientSecret };
  }
  throw new Error("Configure Client ID e Client Secret do Bling antes de autorizar.");
}

async function revokeAndDeleteUserBlingIntegration(userId) {
  const integration = await getUserBlingCredentials(userId);
  if (!integration) {
    await deleteUserBlingIntegration(userId);
    return { ok: true, revoked: false };
  }

  const blingApp = await getBlingAppCredentials(userId);
  const revocationCredentials = {
    ...integration,
    clientSecret: integration.clientSecret || (integration.clientId === blingApp.clientId ? blingApp.clientSecret : "")
  };

  if (!revocationCredentials.clientSecret) {
    throw new Error("Nao foi possivel revogar no Bling porque o Client Secret desta integracao nao esta salvo. Desinstale o aplicativo em Central de Extensoes > Minhas instalacoes no Bling.");
  }

  const revocation = await revokeBlingIntegrationTokens(revocationCredentials);
  await deleteUserBlingIntegration(userId);
  return { ok: true, revoked: true, revokedTokens: revocation.revoked };
}

async function validateUserBlingIntegration(userId, { validate = false } = {}) {
  const storedStatus = await getUserBlingIntegration(userId);
  if (!validate || storedStatus.reconnectRequired) return storedStatus;

  const integration = await getUserBlingCredentials(userId);
  if (!integration?.accessToken || !integration?.refreshToken) return getUserBlingIntegration(userId);

  // Antes renovava o token a cada abertura do Perfil: duas renovacoes ao mesmo tempo (outra aba,
  // recarregar, fila do Bling) invalidavam o token uma da outra e a conexao era apagada.
  // Confere com uma consulta leve e preserva as credenciais, inclusive quando precisam de reconexao.
  try {
    const blingApp = await getBlingAppCredentials(userId);
    await checkBlingConnection({
      integration: { ...integration, clientId: blingApp.clientId, clientSecret: integration.clientSecret || blingApp.clientSecret },
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    });
    return getUserBlingIntegration(userId);
  } catch (error) {
    if (error.name === "BlingApiError" && [400, 401].includes(Number(error.status)) && isBlingAuthorizationFailure(error.message)) {
      const current = await getUserBlingCredentials(userId);
      const renewedElsewhere = current?.refreshToken && current.refreshToken !== integration.refreshToken;
      if (!renewedElsewhere) {
        return withBlingAuthorizationFailure(await getUserBlingIntegration(userId), error.message);
      }
      return getUserBlingIntegration(userId);
    }
    console.warn("Falha ao validar a autorizacao Bling (mantida):", { userId, status: error.status, message: error.message });
    return { ...await getUserBlingIntegration(userId), validationPending: true };
  }
}

// Aplicativo usado por uma conta: o proprio (se configurado) ou o mesmo da principal.
async function getBlingAccountAppCredentials(userId, account) {
  if (normalizeBlingAccount(account) === BLING_PRIMARY_ACCOUNT) return getBlingAppCredentials(userId);
  const integration = await getBlingAccountCredentials(userId, account);
  if (integration?.clientId && integration?.clientSecret) return { clientId: integration.clientId, clientSecret: integration.clientSecret };
  return getBlingAppCredentials(userId);
}

// O codigo diz a tela que falta mesmo autorizar; um limite ou queda do Bling nao leva esse codigo.
function blingAuthorizationRequired(message) {
  return Object.assign(new Error(message), { code: BLING_AUTHORIZATION_REQUIRED });
}

async function getRequiredBlingAccountCredentials(userId, account) {
  const normalized = normalizeBlingAccount(account);
  if (normalized === BLING_PRIMARY_ACCOUNT) return getRequiredBlingCredentials(userId);
  const integration = await getBlingAccountCredentials(userId, normalized);
  if (!integration?.accessToken || !integration?.refreshToken) {
    throw blingAuthorizationRequired(`Autorize a conta Bling ${normalized === "ecommerce" ? "Ecommerce" : normalized} na aba Perfil antes de continuar.`);
  }
  const blingApp = await getBlingAccountAppCredentials(userId, normalized);
  return {
    ...integration,
    clientId: blingApp.clientId,
    clientSecret: blingApp.clientSecret,
    getCategoryMappings: () => getBlingCategoryMappings(userId, normalized)
  };
}

// Conta Bling do deposito WMS (configurada no deposito; padrao: principal).
async function blingAccountForWmsDeposit(userId, depositName) {
  const settings = await getUserTriageTransferSettings(userId);
  const expected = String(depositName || "").trim().toLowerCase();
  const deposit = (settings.wmsDeposits || []).find((candidate) => String(candidate.depositName || "").trim().toLowerCase() === expected);
  return normalizeBlingAccount(deposit?.blingAccount);
}

function blingAccountSaver(userId, account) {
  return (payload) => saveBlingAccountIntegration(userId, account, payload);
}

// A conta extra precisa ser outra empresa: autorizar a principal por engano misturaria os estoques.
async function assertDistinctBlingCompany(userId, credentials) {
  const company = await getBlingCompany({ integration: credentials }).catch(() => null);
  const primary = await getUserBlingCredentials(userId);
  if (company?.id && primary?.accessToken) {
    const blingApp = await getBlingAppCredentials(userId).catch(() => null);
    const primaryCompany = await getBlingCompany({
      integration: { ...primary, ...(blingApp || {}) },
      saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
    }).catch(() => null);
    if (primaryCompany?.id && primaryCompany.id === company.id) {
      throw new Error(`A empresa autorizada (${company.name}) e a mesma da conta principal. Entre no Bling com a conta do Ecommerce e autorize novamente.`);
    }
  }
  return company;
}

async function getRequiredBlingCredentials(userId) {
  const integration = await getUserBlingCredentials(userId);
  if (!integration?.accessToken || !integration?.refreshToken) {
    throw blingAuthorizationRequired("Autorize a integracao Bling na aba Perfil antes de enviar dados.");
  }
  const blingApp = await getBlingAppCredentials(userId);
  return {
    ...integration,
    clientId: blingApp.clientId,
    clientSecret: blingApp.clientSecret,
    getCategoryMappings: () => getBlingCategoryMappings(userId, BLING_PRIMARY_ACCOUNT)
  };
}

function getBlingRedirectUri(req) {
  const host = req.get("host");
  if (host === "etiquefacil.com.br" || host === "www.etiquefacil.com.br") {
    return "https://etiquefacil.com.br/api/integrations/bling/callback";
  }
  if (config.blingRedirectUri) return config.blingRedirectUri;
  return `${req.protocol}://${req.get("host")}/api/integrations/bling/callback`;
}

function getBlingRootRedirectUri(req) {
  const host = req.get("host");
  if (host === "etiquefacil.com.br" || host === "www.etiquefacil.com.br") {
    return "https://etiquefacil.com.br/";
  }
  return `${req.protocol}://${req.get("host")}/`;
}

function getBlingRedirectUriCandidates(req, primaryRedirectUri) {
  return [
    primaryRedirectUri,
    primaryRedirectUri.endsWith("/") ? primaryRedirectUri.slice(0, -1) : "",
    getBlingRedirectUri(req)
  ].filter((uri, index, items) => uri && items.indexOf(uri) === index);
}

async function exchangeBlingAuthorizationCodeWithFallback(blingApp, code, redirectUris) {
  let lastError;
  for (const redirectUri of redirectUris) {
    try {
      return await exchangeBlingAuthorizationCode(blingApp, code, redirectUri);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function exchangeBlingAuthorizationCode(blingApp, code, redirectUri) {
  const attempts = [
    {
      headers: {
        Authorization: `Basic ${Buffer.from(`${blingApp.clientId}:${blingApp.clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "enable-jwt": "1"
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }).toString()
    },
    {
      headers: {
        "Content-Type": "application/json",
        "enable-jwt": "1"
      },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: blingApp.clientId,
        client_secret: blingApp.clientSecret
      })
    },
    {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "enable-jwt": "1"
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: blingApp.clientId,
        client_secret: blingApp.clientSecret
      }).toString()
    }
  ];

  let payload = {};
  let response = null;
  for (const attempt of attempts) {
    const tokenLimiter = getBlingTokenRateLimiter();
    await tokenLimiter.acquire();
    response = await fetch("https://api.bling.com.br/Api/v3/oauth/token", {
      method: "POST",
      headers: attempt.headers,
      body: attempt.body
    });
    payload = await response.json().catch(() => ({}));
    if (response.status === 429) {
      tokenLimiter.onRateLimit({ headers: { get: () => response.headers.get("retry-after") || "60" } }, payload, 3);
    }
    if (response.ok) return payload;
    if ((payload?.error?.message || payload?.error_description || payload?.error) !== "invalid_client") break;
  }
  const message = payload?.error?.message || payload?.error_description || payload?.error || "Nao foi possivel autorizar no Bling.";
  throw new Error(message);
}

function safeFileName(value) {
  return String(value || "etiquefacil").replace(/[^\w.-]+/g, "_");
}

function buildTriageStatsExportWorkbook(rows = [], photos = null) {
  const data = rows.map((row, index) => {
    const item = row.item || {};
    const product = row.product || {};
    const lot = row.lot || {};
    const diagnosis = String(item.diagnosis || "").trim();
    const condition = formatTriageDiagnosisCondition(item.diagnosisCondition);
    return {
      LOTE: lot.nomeArquivo || "",
      SKU: product.sku || item.sku || "",
      GRADE: item.gradeAvaliada || "",
      "NUMERO DE SERIE": item.serial || "",
      EAN: item.ean || product.ean || "",
      QTD: 1,
      "PRECO DE VENDA VAREJO": roundMoney(row.salePrice || 0),
      "RESULTADO DO LAUDO": diagnosis || condition,
      "CONDICAO DO LAUDO": condition,
      DESTINO: formatTriageDestination(item.destination),
      STATUS: item.status === "diagnosticado" ? "Diagnosticado" : "Aguardando teste",
      "CODIGO TRIAGEM": item.code || "",
      DESCRICAO: item.descricao || product.descricao || "",
      OPERADOR: row.user?.name || row.user?.email || "",
      "DATA TRIAGEM": item.createdAt ? new Date(item.createdAt) : "",
      "DATA LAUDO": item.diagnosedAt ? new Date(item.diagnosedAt) : "",
      ...(photos ? { "ARQUIVO DA FOTO": photos[index].file, "SITUACAO DA FOTO": photos[index].status } : {})
    };
  });
  const worksheet = XLSX.utils.json_to_sheet(data, {
    header: [
      "LOTE",
      "SKU",
      "GRADE",
      "NUMERO DE SERIE",
      "EAN",
      "QTD",
      "PRECO DE VENDA VAREJO",
      "RESULTADO DO LAUDO",
      "CONDICAO DO LAUDO",
      "DESTINO",
      "STATUS",
      "CODIGO TRIAGEM",
      "DESCRICAO",
      "OPERADOR",
      "DATA TRIAGEM",
      "DATA LAUDO",
      ...(photos ? ["ARQUIVO DA FOTO", "SITUACAO DA FOTO"] : [])
    ]
  });
  worksheet["!cols"] = [
    { wch: 28 },
    { wch: 18 },
    { wch: 10 },
    { wch: 22 },
    { wch: 18 },
    { wch: 8 },
    { wch: 22 },
    { wch: 42 },
    { wch: 24 },
    { wch: 18 },
    { wch: 18 },
    { wch: 20 },
    { wch: 38 },
    { wch: 24 },
    { wch: 18 },
    { wch: 18 }
  ];
  if (photos) {
    worksheet["!cols"].push({ wch: 70 }, { wch: 34 });
    photos.forEach((photo, index) => {
      if (photo.file) worksheet[`Q${index + 2}`].l = { Target: photo.file, Tooltip: "Abrir arquivo da foto (extraia o ZIP primeiro)" };
    });
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Triagem");
  const lotSheet = XLSX.utils.json_to_sheet(buildTriageStatsLotSummary(rows));
  lotSheet["!cols"] = [{ wch: 32 }, { wch: 8 }, { wch: 14 }, { wch: 10 }, { wch: 8 }, { wch: 16 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(workbook, lotSheet, "Por lote");
  return workbook;
}

// Uma linha por lote e uma linha final com a media geral do grupo.
function buildTriageStatsLotSummary(rows = []) {
  const byLot = new Map();
  for (const row of rows) {
    const name = row.lot?.nomeArquivo || "Sem lote";
    const current = byLot.get(name) || { name, total: 0, diagnosed: 0, rma: 0, totalValue: 0 };
    current.total += 1;
    if (row.item?.status === "diagnosticado" || row.item?.triageTransferred) current.diagnosed += 1;
    if (String(row.item?.destination || "").trim().toUpperCase() === "RMA") current.rma += 1;
    current.totalValue += Number(row.salePrice || 0);
    byLot.set(name, current);
  }
  const summaryRow = (name, stats, lotCount = null) => ({
    LOTE: name,
    ITENS: stats.total,
    DIAGNOSTICADOS: stats.diagnosed,
    RMA: stats.rma,
    "% RMA": stats.diagnosed ? Math.round((stats.rma / stats.diagnosed) * 1000) / 10 : 0,
    "VENDA TOTAL": roundMoney(stats.totalValue),
    "TICKET MEDIO": stats.total ? roundMoney(stats.totalValue / stats.total) : 0,
    ...(lotCount === null ? {} : { "LOTES NO GRUPO": lotCount, "MEDIA ITENS/LOTE": lotCount ? Math.round((stats.total / lotCount) * 10) / 10 : 0 })
  });
  const lots = [...byLot.values()].sort((a, b) => b.total - a.total);
  const overall = lots.reduce((sum, lot) => ({
    total: sum.total + lot.total,
    diagnosed: sum.diagnosed + lot.diagnosed,
    rma: sum.rma + lot.rma,
    totalValue: sum.totalValue + lot.totalValue
  }), { total: 0, diagnosed: 0, rma: 0, totalValue: 0 });
  return [...lots.map((lot) => summaryRow(lot.name, lot)), summaryRow("MEDIA GERAL", overall, lots.length)];
}

function formatTriageDiagnosisCondition(value) {
  const normalized = String(value || "").trim().toUpperCase();
  const labels = {
    OK_FUNCIONANDO: "OK funcionando",
    FUNCIONANDO_COM_DETALHES: "Funcionando com detalhes",
    NAO_LIGA: "Nao liga",
    SEM_TESTE: "Sem teste",
    INCOMPLETO: "Incompleto",
    AVARIADO: "Avariado"
  };
  return labels[normalized] || normalized.replace(/_/g, " ");
}

function formatTriageDestination(value) {
  const normalized = String(value || "").trim().toUpperCase();
  const labels = {
    LOJA: "Loja",
    VENDA_DIRETA: "Venda direta",
    ASSISTENCIA: "Assistencia",
    DESCARTE: "Descarte",
    DEVOLUCAO: "Devolucao"
  };
  return labels[normalized] || normalized.replace(/_/g, " ");
}

function blingFileName(lot, kind) {
  return `${safeFileName(lot.prefixoSku)}-${kind}-bling.csv`;
}

function rzBlingFileName(lot, codigoRz) {
  return `${safeFileName(lot.prefixoSku)}-${safeFileName(codigoRz)}-bling.csv`;
}

function rzStockEntryFileName(lot, codigoRz) {
  return `${safeFileName(lot.prefixoSku)}-${safeFileName(codigoRz)}-entrada-estoque-bling.csv`;
}

function transferFileName(lot) {
  return `${safeFileName(lot.name)}-transferencia-bling.xlsx`;
}

async function getRzBlingData(userId, lotId, codigoRz) {
  const lot = await getUserLotDetail(userId, lotId);
  if (!lot) return null;

  const productsById = new Map();
  for (const item of lot.items || []) {
    if (item.codigoRz !== codigoRz || !item.product) continue;
    if (!["planilha", "entrada_diversos", "lote_sem_planilha", "lote_sem_planilha_manual"].includes(item.product.origem)) continue;
    const existing = productsById.get(item.product.id);
    const qtdTotal = Number(item.qtdEsperada || 0);
    if (existing) {
      existing.qtdTotal += qtdTotal;
    } else {
      productsById.set(item.product.id, { ...item.product, qtdTotal });
    }
  }

  if (!productsById.size) return null;
  return { lot, codigoRz, products: [...productsById.values()] };
}

async function getRzStockEntryData(userId, lotId, codigoRz) {
  const lot = await getUserLotDetail(userId, lotId);
  if (!lot) return null;
  if (!(lot.rzs || []).some((item) => item.codigoRz === codigoRz)) return null;

  const productsById = new Map();
  for (const item of lot.items || []) {
    if (item.codigoRz !== codigoRz || !item.product) continue;
    const qtdConferida = Number(item.qtdConferida || 0);
    if (qtdConferida <= 0) continue;

    const existing = productsById.get(item.product.id);
    if (existing) {
      existing.qtdConferida += qtdConferida;
    } else {
      productsById.set(item.product.id, {
        sku: item.product.sku || "",
        codigoMl: item.product.codigoMl || "",
        ean: item.product.ean || "",
        categoria: item.product.categoria || "",
        subcategoria: item.product.subcategoria || "",
        ncm: item.product.ncm || "",
        descricao: item.product.descricao || "",
        valorUnit: Number(item.product.valorUnit || 0),
        precoCusto: Number(item.product.precoCusto || 0),
        fornecedor: lot.fornecedor || "",
        link: item.product.link || "",
        foto: item.product.foto || "",
        qtdConferida
      });
    }
  }

  if (!productsById.size) return { lot, codigoRz, items: [] };
  return { lot, codigoRz, items: [...productsById.values()].sort((a, b) => a.sku.localeCompare(b.sku)) };
}

async function getLotStockBalanceData(userId, lotId) {
  const lot = await getUserLotDetail(userId, lotId);
  if (!lot) return null;

  const productsById = new Map();
  for (const item of lot.items || []) {
    if (!item.product) continue;
    const qtdConferida = Number(item.qtdConferida || 0);
    if (qtdConferida <= 0) continue;

    const existing = productsById.get(item.product.id);
    if (existing) {
      existing.qtdConferida += qtdConferida;
      existing.quantidade += qtdConferida;
    } else {
      productsById.set(item.product.id, {
        sku: item.product.sku || "",
        codigoMl: item.product.codigoMl || "",
        ean: item.product.ean || "",
        categoria: item.product.categoria || "",
        subcategoria: item.product.subcategoria || "",
        ncm: item.product.ncm || "",
        descricao: item.product.descricao || "",
        valorUnit: Number(item.product.valorUnit || 0),
        precoCusto: Number(item.product.precoCusto || 0),
        fornecedor: lot.fornecedor || "",
        link: item.product.link || "",
        foto: item.product.foto || "",
        qtdConferida,
        quantidade: qtdConferida
      });
    }
  }

  return { lot, items: [...productsById.values()].sort((a, b) => a.sku.localeCompare(b.sku)) };
}

async function getRzStockMovementItem(userId, lotId, codigoRz, codigoMl, knownLot = null) {
  const lot = knownLot?.id === lotId && Array.isArray(knownLot.items) ? knownLot : await getUserLotDetail(userId, lotId);
  if (!lot) return null;

  const normalizedMl = String(codigoMl || "").trim().toUpperCase();
  const matches = (lot.items || []).filter((candidate) => {
    const product = candidate.product || {};
    return (
      candidate.codigoRz === codigoRz &&
      (normalizeServerCode(product.codigoMl) === normalizedMl ||
        normalizeServerCode(product.sku) === normalizedMl ||
        code39BarcodeValue(product.sku) === normalizedMl)
    );
  });
  const productIds = new Set(matches.map((candidate) => candidate.product?.id).filter(Boolean));
  if (productIds.size > 1) {
    throw new Error("Codigo bipado corresponde a mais de um produto nesta RZ. Confira se a etiqueta e o Codigo ML nao estao duplicados.");
  }
  const item = matches[0];
  if (!item?.product) return null;

  return {
    productId: item.product.id || "",
    lotId: lot.id,
    sku: item.product.sku || "",
    codigoMl: item.product.codigoMl || "",
    ean: item.product.ean || "",
    categoria: item.product.categoria || "",
    subcategoria: item.product.subcategoria || "",
    ncm: item.product.ncm || "",
    descricao: item.product.descricao || "",
    valorUnit: Number(item.product.valorUnit || 0),
    precoCusto: Number(item.product.precoCusto || 0),
    fornecedor: lot.fornecedor || "",
    link: item.product.link || "",
    foto: item.product.foto || "",
    origem: item.product.origem || "",
    tipoItem: item.tipoItem || "",
    quantidade: 1,
    qtdConferida: 1
  };
}

// A bipagem ja esta gravada no Etiquefacil; a entrada vai para a fila persistente do Bling
// para a resposta (e a impressao da etiqueta) nao esperar a API. Se o Bling cair, a fila tenta de novo.
async function queueScanStockEntry({ userId, lotId, codigoRz, item }) {
  if (!item) return { ok: true, skipped: true, status: "not_needed" };
  try {
    await enqueueStockMovementSync({ userId, lotId, codigoRz, item, operation: "entry", errorMessage: "" });
    scheduleBlingSyncQueue();
    return { ok: true, queued: true, status: "queued", operation: "entry", sku: item.sku };
  } catch (error) {
    console.error(`Falha ao enfileirar entrada Bling do SKU ${item.sku}:`, error);
    return { ok: false, queued: false, status: "error", sku: item.sku, error: `Entrada no Bling nao foi enfileirada: ${error.message}` };
  }
}

function isNoSheetStockEntryItem(item = {}) {
  return ["lote_sem_planilha", "lote_sem_planilha_manual", "entrada_diversos"].includes(item.origem)
    || ["lote_sem_planilha", "lote_sem_planilha_manual", "entrada_diversos"].includes(item.tipoItem);
}

function buildStockEntryCsvForRz(data) {
  return buildBlingStockEntryCsv(data.items, {
    deposito: BLING_STOCK_DEPOSIT,
    observacao: `Entrada por conferência RZ ${data.codigoRz}`
  });
}

function withLotSupplier(items, lot) {
  return (items || []).map((item) => ({ ...item, fornecedor: item.fornecedor || lot?.fornecedor || "" }));
}

async function enqueueProductSyncs({ userId, lot, products, errorMessage }) {
  await Promise.all(
    (products || []).map((product) =>
      enqueueBlingSyncJob({
        userId,
        lotId: lot.id,
        productId: product.id,
        sku: product.sku,
        type: "product",
        payload: { product: withLotSupplier([product], lot)[0] },
        errorMessage
      })
    )
  );
}

async function enqueueFailedProductSyncs({ userId, lot, products, syncResult }) {
  const productsBySku = new Map((products || []).map((product) => [normalizeServerCode(product.sku), product]));
  const failed = (syncResult?.results || []).filter((item) => item.status === "error");
  await Promise.all(
    failed.map((item) => {
      const product = productsBySku.get(normalizeServerCode(item.sku));
      if (!product) return null;
      return enqueueBlingSyncJob({
        userId,
        lotId: lot.id,
        productId: product.id,
        sku: product.sku,
        type: "product",
        payload: { product: withLotSupplier([product], lot)[0] },
        errorMessage: item.error || "Falha ao enviar produto ao Bling."
      });
    })
  );
}

async function enqueueStockMovementSync({ userId, lotId, codigoRz, item, operation, errorMessage }) {
  return enqueueBlingSyncJob({
    userId,
    lotId,
    productId: item.productId,
    sku: item.sku,
    type: operation === "exit" ? "stock_exit" : "stock_entry",
    payload: {
      item,
      depositoName: BLING_STOCK_DEPOSIT,
      operation,
      observacao: operation === "exit"
        ? `Saida automatica pendente RZ ${codigoRz}`
        : `Entrada automatica pendente por bipagem RZ ${codigoRz}`
    },
    errorMessage
  });
}

async function enqueueStockBalanceSync({ userId, lot, items, observacao, errorMessage }) {
  const key = items.map((item) => item.productId || item.sku).filter(Boolean).join("-") || "lot";
  const singleItem = items.length === 1 ? items[0] : null;
  return enqueueBlingSyncJob({
    userId,
    lotId: lot.id,
    productId: singleItem?.productId || `stock-balance:${lot.id}:${key}`,
    sku: singleItem?.sku || `STOCK-BALANCE-${lot.id}`,
    type: "stock_balance",
    payload: {
      items,
      depositoName: BLING_STOCK_DEPOSIT,
      observacao
    },
    errorMessage
  });
}

async function enqueueStockTransferSync({ userId, lot, items, observacao, errorMessage, markLotSynced = false, actorUserId = null, progresso = null }) {
  const transferKey = items.length === 1 && items[0]?.id ? items[0].id : "all";
  return enqueueBlingSyncJob({
    userId,
    lotId: null,
    productId: `transfer:${lot.id}:${transferKey}`,
    sku: `TRANSFER-${lot.id}-${transferKey}`,
    type: "stock_transfer",
    payload: {
      transferLotId: lot.id,
      items,
      depositoOrigemName: lot.depositoOrigem,
      depositoDestinoName: lot.depositoDestino,
      observacao,
      markLotSynced,
      ...(actorUserId ? { actorUserId } : {}),
      ...(progresso ? { progresso } : {})
    },
    errorMessage
  });
}

async function enqueueProductDeleteSync({ userId, lot, product, errorMessage }) {
  return enqueueBlingSyncJob({
    userId,
    lotId: lot.id,
    productId: product.id,
    sku: product.sku,
    type: "product_delete",
    payload: { sku: product.sku },
    errorMessage
  });
}

function stockMovementItemFromProduct(lot, product, quantity = 1) {
  return {
    productId: product.id || "",
    lotId: lot.id || product.lotId || "",
    sku: product.sku || "",
    codigoMl: product.codigoMl || "",
    ean: product.ean || "",
    categoria: product.categoria || "",
    subcategoria: product.subcategoria || "",
    ncm: product.ncm || "",
    descricao: product.descricao || "",
    valorUnit: Number(product.valorUnit || 0),
    precoCusto: Number(product.precoCusto || 0),
    fornecedor: lot.fornecedor || "",
    link: product.link || "",
    foto: product.foto || "",
    quantidade: Number(quantity ?? 1),
    qtdConferida: Number(quantity ?? 1)
  };
}

function normalizeServerCode(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeRequiredJustification(value) {
  const justification = String(value || "").trim();
  if (!justification) throw new Error("Informe a justificativa para diminuir a quantidade.");
  return justification.slice(0, 500);
}

function operatorAuditLabel(user = {}) {
  const name = String(user.name || "").trim();
  const email = String(user.email || "").trim();
  const code = user.operatorCode ? ` #${user.operatorCode}` : "";
  return `${name || email || "Sem operador"}${code}`;
}

function code39BarcodeValue(value) {
  return normalizeServerCode(value).replace(/[^0-9A-Z .$/+%-]/g, "-");
}

async function syncPrivateClassLotSupplier(userId, lot) {
  return syncClassLotSupplier({ userId, lot, getCredentials: getRequiredBlingCredentials, saveIntegration: (payload) => saveUserBlingIntegration(userId, payload) });
}

async function syncSingleLotProductToBling(userId, lot, product) {
  const integration = await getRequiredBlingCredentials(userId);
  return syncBlingProducts({
    integration,
    products: withLotSupplier([product], lot),
    saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
  });
}

async function syncSplitProductToBling(userId, lot, originalProduct, product, quantity) {
  const integration = await getRequiredBlingCredentials(userId);
  const splitItem = (source, targetQuantity) => ({
    sku: source.sku || "",
    codigoMl: source.codigoMl || "",
    ean: source.ean || "",
    categoria: source.categoria || "",
    subcategoria: source.subcategoria || "",
    ncm: source.ncm || "",
    descricao: source.descricao || "",
    valorUnit: Number(source.valorUnit || 0),
    precoCusto: Number(source.precoCusto || 0),
    fornecedor: lot.fornecedor || "",
    link: source.link || "",
    foto: source.foto || "",
    quantidade: Number(targetQuantity || 0),
    qtdConferida: Number(targetQuantity || 0)
  });
  const items = [splitItem(product, quantity)];
  if (originalProduct?.sku && originalProduct.sku !== product.sku) items.unshift(splitItem(originalProduct, Number(originalProduct.qtdTotal || 0)));
  return syncBlingStockBalances({
    integration,
    items,
    depositoName: BLING_STOCK_DEPOSIT,
    observacao: `Desmembramento de produto ${product.sku || ""}`.trim(),
    saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
  });
}

async function syncSingleNoSheetProductStockEntry(userId, lot, product, codigoRz) {
  const integration = await getRequiredBlingCredentials(userId);
  return syncBlingStockMovement({
    integration,
    item: stockMovementItemFromProduct(lot, product),
    depositoName: BLING_STOCK_DEPOSIT,
    operation: "entry",
    observacao: `Entrada automatica lote sem planilha RZ ${codigoRz}`,
    saveIntegration: (payload) => saveUserBlingIntegration(userId, payload)
  });
}

function buildPalletReport(lot, codigoRz) {
  const rz = lot.rzs.find((item) => item.codigoRz === codigoRz);
  if (!rz) return null;

  const items = lot.items
    .filter((item) => item.codigoRz === codigoRz)
    .map((item) => {
      const product = item.product || {};
      const missing = Math.max(0, item.qtdEsperada - item.qtdConferida);
      const excess = item.tipoItem === "excedente_externo" ? item.qtdConferida : Math.max(0, item.qtdConferida - item.qtdEsperada);
      return {
        sku: product.sku || "",
        codigoMl: product.codigoMl || "",
        ean: product.ean || "",
        descricao: product.descricao || "",
        categoria: product.categoria || "",
        subcategoria: product.subcategoria || "",
        origem: product.origem || "",
        enderecoWms: item.enderecoWms || "",
        tipoItem: item.tipoItem || "",
        condicaoGrade: item.condicaoGrade || "",
        qtdEsperada: item.qtdEsperada || 0,
        qtdConferida: item.qtdConferida || 0,
        qtdTotal: product.qtdTotal || 0,
        faltante: missing,
        excedente: excess,
        valorUnit: Number(product.valorUnit || 0),
        precoCusto: Number(product.precoCusto || 0),
        valorTotalItem: Number(item.valorTotal || 0),
        valorEsperado: Number(item.qtdEsperada || 0) * Number(product.valorUnit || 0),
        valorConferido: Number(item.qtdConferida || 0) * Number(product.valorUnit || 0)
      };
    });

  const status = rz.missing === 0 && rz.excess === 0 ? "Concluido" : rz.checked > 0 ? "Em andamento" : "Pendente";
  return { lot, rz, status, items };
}

function buildPalletWorkbook(pallet) {
  const summaryRows = [
    ["Lote", pallet.lot.nomeArquivo],
    ["RZ", pallet.rz.codigoRz],
    ["Status", pallet.status],
    ["Itens esperados", pallet.rz.expected],
    ["Conferido", pallet.rz.checked],
    ["Faltante", pallet.rz.missing],
    ["Excedente", pallet.rz.excess],
    ["Venda total", pallet.rz.expectedValue],
    ["Venda conferida", pallet.rz.checkedValue],
    ["Valor faltante", pallet.rz.missingValue],
    ["Valor excedente", pallet.rz.excessValue]
  ];
  const itemRows = pallet.items.map((item) => ({
    SKU: item.sku,
    "Codigo ML": item.codigoMl,
    EAN: item.ean,
    Descricao: item.descricao,
    "Endereco WMS": item.enderecoWms,
    Tipo: item.tipoItem,
    Grade: item.condicaoGrade,
    Categoria: item.categoria,
    Subcategoria: item.subcategoria,
    Origem: item.origem,
    "Estoque total": item.qtdTotal,
    Esperado: item.qtdEsperada,
    Conferido: item.qtdConferida,
    Faltante: item.faltante,
    Excedente: item.excedente,
    "Valor unitario": item.valorUnit,
    "Preco custo": item.precoCusto,
    "Valor total item": item.valorTotalItem,
    "Venda esperada": item.valorEsperado,
    "Venda conferida": item.valorConferido
  }));

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(summaryRows), "Resumo");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(itemRows), "Itens");
  return workbook;
}

function buildLotPriceWorkbook(lot) {
  const products = [...(lot.products || [])].sort((a, b) => String(a.sku || "").localeCompare(String(b.sku || "")));
  const rows = [
    ["SKU", "Codigo ML", "Descricao", "Preco atual", "Novo preco", "Custo atual", "Novo custo"],
    ...products.map((product) => [
      product.sku || "",
      product.codigoMl || "",
      product.descricao || "",
      Number(product.valorUnit || 0),
      "",
      Number(product.precoCusto || 0),
      ""
    ])
  ];
  const instructions = [
    ["Como usar"],
    ["Altere apenas as colunas Novo preco e Novo custo. Linhas sem novo valor serao ignoradas."],
    ["O SKU e usado para localizar o produto no lote. Nao altere a coluna SKU."],
    ["Ao subir a planilha, o sistema atualiza o lote e tenta atualizar no Bling somente os SKUs que ja existem la."]
  ];
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!cols"] = [{ wch: 18 }, { wch: 18 }, { wch: 64 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
  sheet["!autofilter"] = { ref: `A1:G${Math.max(1, rows.length)}` };
  XLSX.utils.book_append_sheet(workbook, sheet, "Precos");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(instructions), "Instrucoes");
  return workbook;
}

function parseLotPriceWorkbook(file, lot) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (ext !== ".xlsx" && ext !== ".xls") throw new Error("Envie uma planilha .xlsx ou .xls.");
  const workbook = XLSX.read(file.buffer, { type: "buffer", cellDates: false });
  const sheet = workbook.Sheets[workbook.SheetNames.find((name) => normalizeHeader(name).includes("preco"))] || workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error("A planilha esta vazia.");

  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
  const usefulRows = (rows || []).filter((row) => Array.isArray(row) && row.some((cell) => String(cell ?? "").trim()));
  const headerIndex = usefulRows.findIndex((row, index) => index < 10 && lotPriceHeaderIndex(row).sku >= 0);
  if (headerIndex === -1) throw new Error("Nao encontrei a coluna SKU na planilha de precos.");

  const indexes = lotPriceHeaderIndex(usefulRows[headerIndex]);
  if (indexes.price < 0 && indexes.cost < 0) throw new Error("Inclua a coluna Novo preco ou Novo custo na planilha.");

  const productsBySku = new Map((lot.products || []).map((product) => [normalizeServerCode(product.sku), product]));
  const updates = [];
  const seen = new Set();
  const errors = [];

  for (const [offset, row] of usefulRows.slice(headerIndex + 1).entries()) {
    const rowNumber = headerIndex + offset + 2;
    const sku = normalizeServerCode(row[indexes.sku]);
    if (!sku) continue;
    if (seen.has(sku)) {
      errors.push(`Linha ${rowNumber}: SKU duplicado (${sku}).`);
      continue;
    }
    seen.add(sku);

    const product = productsBySku.get(sku);
    if (!product) {
      errors.push(`Linha ${rowNumber}: SKU nao encontrado neste lote (${sku}).`);
      continue;
    }

    const hasPrice = indexes.price >= 0 && String(row[indexes.price] ?? "").trim() !== "";
    const hasCost = indexes.cost >= 0 && String(row[indexes.cost] ?? "").trim() !== "";
    if (!hasPrice && !hasCost) continue;

    const valorUnit = hasPrice ? roundMoney(parseNumber(row[indexes.price])) : Number(product.valorUnit || 0);
    const precoCusto = hasCost ? roundMoney(parseNumber(row[indexes.cost])) : Number(product.precoCusto || 0);
    const rowErrors = [];
    if (!Number.isFinite(valorUnit) || valorUnit <= 0) rowErrors.push(`Linha ${rowNumber}: Novo preco invalido.`);
    if (!Number.isFinite(precoCusto) || precoCusto < 0) rowErrors.push(`Linha ${rowNumber}: Novo custo invalido.`);
    if (rowErrors.length) {
      errors.push(...rowErrors);
      continue;
    }

    if (valorUnit !== Number(product.valorUnit || 0) || precoCusto !== Number(product.precoCusto || 0)) {
      updates.push({ product, valorUnit, precoCusto });
    }
  }

  if (errors.length) throw new Error(errors.slice(0, 8).join(" "));
  return updates;
}

function lotPriceHeaderIndex(row) {
  const headers = row.map((cell) => normalizeHeader(cell));
  const index = (candidates) => headers.findIndex((name) => candidates.some((candidate) => name === candidate || name.includes(candidate)));
  return {
    sku: index(["sku", "codigo sku"]),
    price: index(["novo preco", "novo valor", "preco novo", "valor novo"]),
    cost: index(["novo custo", "custo novo", "novo preco custo", "preco custo novo"])
  };
}

function buildLotImportTemplateWorkbook() {
  const headers = [
    "Descricao",
    "Preco de venda",
    "Qtd",
    "Codigo ML",
    "Codigo RZ",
    "Valor Total",
    "Preco de custo",
    "Categoria",
    "Subcategoria",
    "NCM",
    "EAN",
    "Endereco WMS",
    "Condicao (Grade)",
    "URL da imagem",
    "Link do produto"
  ];
  const rows = [
    headers,
    ["Produto apenas sugerido", 49.9, "", "", "", "", "", "Eletronicos", "Acessorios", "", "", "", "", "", ""],
    ["Produto para conferencia sem RZ", 89.9, 2, "ML123456", "", 179.8, "", "Casa", "Decoracao", "", "", "A1-02", "Usado", "", ""],
    ["Produto para conferencia com RZ", 149.9, 1, "ML987654", "RZ-001", 149.9, 45.5, "Eletronicos", "Acessorios", "85171231", "7891234567890", "A1-01", "Novo", "https://exemplo.com/foto.jpg", "https://exemplo.com/produto"]
  ];
  const instructions = [
    ["Coluna", "Obrigatoria?", "Como preencher"],
    ["Descricao", "Sim", "Nome do produto que sera usado no lote, etiqueta e Bling."],
    ["Preco de venda", "Sim", "Preco de venda unitario do produto. Com apenas Descricao + Preco de venda, a linha vira sugestao."],
    ["Qtd", "Nao", "Se preencher, a linha vira item previsto para conferencia. Se deixar vazio, vira sugestao."],
    ["Codigo ML", "Nao", "Codigo usado para identificar/bipar o produto. Se deixar vazio em linha com Qtd, o sistema gera a partir do SKU."],
    ["Codigo RZ", "Nao", "RZ/pallet onde o item deve ser conferido. Se deixar vazio em linha com Qtd, o sistema usa RZ-001."],
    ["Valor Total", "Nao", "Valor total da linha. Se deixar vazio, o sistema calcula Qtd x Preco de venda."],
    ["Preco de custo", "Nao", "Se preencher, o sistema usa este custo direto no produto. Se deixar vazio, calcula pelo percentual de arremate informado na tela."],
    ["Categoria", "Nao", "Categoria do produto."],
    ["Subcategoria", "Nao", "Subcategoria do produto."],
    ["NCM", "Nao", "Codigo fiscal com ate 8 digitos, quando souber."],
    ["EAN", "Nao", "Codigo de barras/GTIN."],
    ["Endereco WMS", "Nao", "Endereco fisico ou posicao de estoque."],
    ["Condicao (Grade)", "Nao", "Condicao, grade ou observacao curta do item."],
    ["URL da imagem", "Nao", "Link publico da foto do produto."],
    ["Link do produto", "Nao", "Link publico da pagina do produto."]
  ];

  const workbook = XLSX.utils.book_new();
  const productsSheet = XLSX.utils.aoa_to_sheet(rows);
  const instructionsSheet = XLSX.utils.aoa_to_sheet(instructions);

  productsSheet["!cols"] = [
    { wch: 16 },
    { wch: 14 },
    { wch: 8 },
    { wch: 34 },
    { wch: 13 },
    { wch: 13 },
    { wch: 15 },
    { wch: 18 },
    { wch: 18 },
    { wch: 11 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
    { wch: 28 },
    { wch: 28 }
  ];
  instructionsSheet["!cols"] = [{ wch: 20 }, { wch: 14 }, { wch: 90 }];
  productsSheet["!autofilter"] = { ref: "A1:O1" };
  instructionsSheet["!autofilter"] = { ref: "A1:C1" };

  XLSX.utils.book_append_sheet(workbook, productsSheet, "Produtos");
  XLSX.utils.book_append_sheet(workbook, instructionsSheet, "Instrucoes");
  return workbook;
}

function buildNoSheetSuggestionTemplateWorkbook() {
  const rows = [
    ["Produto", "Preco", "Qtd"],
    ["Produto exemplo", 129.9, 2],
    ["Outro produto exemplo", 89.5, 1]
  ];
  const instructions = [
    ["Como usar"],
    ["Preencha uma sugestao por linha na aba Sugestoes."],
    ["A coluna Produto deve conter o nome/descricao do produto."],
    ["A coluna Preco deve conter o preco de venda sugerido, usando numero ou formato brasileiro como 129,90."],
    ["A coluna Qtd e opcional; quando preenchida, sera usada como quantidade esperada ao aplicar a sugestao."],
    ["Mantenha os nomes das colunas Produto, Preco e Qtd na primeira linha."]
  ];
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const instructionsSheet = XLSX.utils.aoa_to_sheet(instructions);
  sheet["!cols"] = [{ wch: 56 }, { wch: 14 }, { wch: 10 }];
  sheet["!autofilter"] = { ref: "A1:C1" };
  instructionsSheet["!cols"] = [{ wch: 90 }];
  XLSX.utils.book_append_sheet(workbook, sheet, "Sugestoes");
  XLSX.utils.book_append_sheet(workbook, instructionsSheet, "Instrucoes");
  return workbook;
}

function buildNcmCategoryWorkbook(rows = DEFAULT_NCM_BY_CATEGORY) {
  const header = ["Categoria", "NCM", "Observacao"];
  const data = normalizeNcmCategoryRows(rows).map((row) => [row.category, row.ncm, row.note || ""]);
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["Base Categoria x NCM"],
    ["O usuario pode alterar esta tabela e enviar novamente. O NCM sera aplicado automaticamente quando a categoria bater."],
    [],
    header,
    ...data
  ]);
  sheet["!cols"] = [{ wch: 36 }, { wch: 12 }, { wch: 64 }];
  sheet["!autofilter"] = { ref: `A4:C${Math.max(4, data.length + 4)}` };
  XLSX.utils.book_append_sheet(workbook, sheet, "Categoria NCM");
  return workbook;
}

function parseNcmCategoryFile(file) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (ext !== ".xlsx" && ext !== ".xls") throw new Error("Envie uma planilha .xlsx ou .xls com as colunas Categoria e NCM.");
  const workbook = XLSX.read(file.buffer, { type: "buffer", cellDates: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error("A planilha esta vazia.");
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
  const parsed = normalizeNcmCategoryRows(readNcmCategoryRows(rows));
  if (!parsed.length) throw new Error("Nenhuma categoria com NCM valido foi encontrada. Use as colunas Categoria e NCM.");
  return parsed;
}

function readNcmCategoryRows(rows) {
  const usefulRows = (rows || []).filter((row) => Array.isArray(row) && row.some((cell) => String(cell ?? "").trim()));
  const headerIndex = usefulRows.findIndex((row, index) => index < 10 && hasNcmCategoryHeader(row));
  if (headerIndex === -1) throw new Error("Nao encontrei as colunas Categoria e NCM na planilha.");
  const header = usefulRows[headerIndex].map((cell) => normalizeHeader(cell));
  const categoryIndex = header.findIndex((name) => ["categoria", "category"].includes(name) || name.includes("categoria"));
  const ncmIndex = header.findIndex((name) => name === "ncm" || name.includes("ncm"));
  const noteIndex = header.findIndex((name) => ["observacao", "observacoes", "obs", "nota"].includes(name) || name.includes("observ"));
  return usefulRows.slice(headerIndex + 1).map((row) => ({
    category: row[categoryIndex],
    ncm: row[ncmIndex],
    note: noteIndex >= 0 ? row[noteIndex] : ""
  }));
}

function hasNcmCategoryHeader(row) {
  const header = row.map((cell) => normalizeHeader(cell));
  const categoryIndex = header.findIndex((name) => ["categoria", "category"].includes(name) || name.includes("categoria"));
  const ncmIndex = header.findIndex((name) => name === "ncm" || name.includes("ncm"));
  return categoryIndex >= 0 && ncmIndex >= 0 && categoryIndex !== ncmIndex;
}

function normalizeNcmCategoryRows(rows = []) {
  const byCategory = new Map();
  for (const row of rows || []) {
    const category = String(row.category || row.categoria || "").trim();
    const ncm = normalizeNcmText(row.ncm);
    if (!category || !ncm) continue;
    byCategory.set(normalizeHeader(category), {
      category,
      ncm,
      note: String(row.note || row.observacao || row.observacaoFiscal || "").trim()
    });
  }
  return [...byCategory.values()];
}

function normalizeNcmText(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 8);
}

function applyNcmByCategory(imported, settings = {}) {
  const map = new Map(normalizeNcmCategoryRows(settings.ncmByCategory || DEFAULT_NCM_BY_CATEGORY).map((row) => [normalizeHeader(row.category), row.ncm]));
  for (const product of imported?.products || []) {
    if (normalizeNcmText(product.ncm)) continue;
    const ncm = map.get(normalizeHeader(product.categoria));
    if (ncm) product.ncm = ncm;
  }
  return imported;
}

function buildPalletPdf(pallet) {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ margin: 36, size: "A4" });
    const chunks = [];
    document.on("data", (chunk) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    document.fontSize(18).text(`Relatorio do pallet ${pallet.rz.codigoRz}`, { underline: true });
    document.moveDown(0.5);
    document.fontSize(10).text(`Lote: ${pallet.lot.nomeArquivo}`);
    document.text(`Status: ${pallet.status}`);
    document.text(`Itens: ${pallet.rz.expected} | Conferido: ${pallet.rz.checked} | Faltante: ${pallet.rz.missing} | Excedente: ${pallet.rz.excess}`);
    document.text(`Venda total: ${formatCurrency(pallet.rz.expectedValue)} | Venda conferida: ${formatCurrency(pallet.rz.checkedValue)}`);
    document.text(`Valor faltante: ${formatCurrency(pallet.rz.missingValue)} | Valor excedente: ${formatCurrency(pallet.rz.excessValue)}`);
    document.moveDown();

    document.fontSize(12).text("Itens do pallet");
    document.moveDown(0.4);
    for (const item of pallet.items) {
      if (document.y > 735) document.addPage();
      document
        .fontSize(9)
        .text(`${item.sku} | ML ${item.codigoMl} | ${item.descricao}`, { continued: false })
        .fontSize(8)
        .fillColor("#555")
        .text(`End: ${item.enderecoWms || "-"} | Esp: ${item.qtdEsperada} | Conf: ${item.qtdConferida} | Falt: ${item.faltante} | Exc: ${item.excedente} | Venda: ${formatCurrency(item.valorEsperado)}`)
        .text(`Tipo: ${item.tipoItem || "-"} | Grade: ${item.condicaoGrade || "-"} | Origem: ${item.origem || "-"} | Categoria: ${item.categoria || "-"} / ${item.subcategoria || "-"} | Custo: ${formatCurrency(item.precoCusto)} | Estoque: ${item.qtdTotal}`)
        .fillColor("#111");
      document.moveDown(0.35);
    }

    document.end();
  });
}

// Itens do pallet com quantidade bipada (qtdConferida), custo e venda unitarios e totais da linha.
// Custo ou venda zerados contam como "sem valor" e ficam fora do total correspondente.
function buildPalletClosingReport(lot, codigoRz) {
  const code = String(codigoRz || "").trim().toUpperCase();
  if (!code) return null;
  const rzItems = (lot.items || []).filter((item) => String(item.codigoRz || "").trim().toUpperCase() === code);
  const knownRz = rzItems.length > 0 || (lot.rzs || []).some((rz) => String(rz.codigoRz || "").trim().toUpperCase() === code);
  if (!knownRz) return null;

  const rows = rzItems
    .filter((item) => Number(item.qtdConferida || 0) > 0)
    .map((item) => {
      const product = item.product || {};
      const qty = Number(item.qtdConferida || 0);
      const unitCost = Number(product.precoCusto || 0) > 0 ? Number(product.precoCusto) : null;
      const unitSale = Number(product.valorUnit || 0) > 0 ? Number(product.valorUnit) : null;
      return {
        sku: product.sku || "",
        codigoMl: product.codigoMl || "",
        descricao: product.descricao || "",
        qty,
        unitCost,
        unitSale,
        totalCost: unitCost === null ? null : roundCents(unitCost * qty),
        totalSale: unitSale === null ? null : roundCents(unitSale * qty)
      };
    })
    .sort((a, b) => a.sku.localeCompare(b.sku, "pt-BR", { numeric: true }));

  const totals = {
    itemCount: rows.length,
    unitCount: rows.reduce((sum, row) => sum + row.qty, 0),
    itemsWithCost: rows.filter((row) => row.unitCost !== null).length,
    itemsWithSale: rows.filter((row) => row.unitSale !== null).length,
    totalCost: roundCents(rows.reduce((sum, row) => sum + (row.totalCost || 0), 0)),
    totalSale: roundCents(rows.reduce((sum, row) => sum + (row.totalSale || 0), 0))
  };
  return { lot, codigoRz: rzItems[0]?.codigoRz || code, rows, totals };
}

function roundCents(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function formatDateTimeBrasilia(date) {
  return new Date(date).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function buildPalletClosingPdf(report, { closedBy = "", closedAt = null, generatedAt = new Date() } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 36, info: { Title: `Fechamento ${report.codigoRz}` } });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const clip = (value, max) => (value.length <= max ? value : `${value.slice(0, max - 3)}...`);
    const money = (value) => (value === null ? "-" : formatCurrency(value));
    const left = 36;
    const right = doc.page.width - 36;
    const pageBottom = () => doc.page.height - doc.page.margins.bottom;
    let y = doc.page.margins.top;
    const ensureSpace = (height, redrawHeader) => {
      if (y + height <= pageBottom()) return;
      doc.addPage();
      y = doc.page.margins.top;
      redrawHeader?.();
    };

    doc.font("Helvetica-Bold").fontSize(18).fillColor("#14532d").text("Relatorio de fechamento do pallet", left, y);
    y += 28;
    doc.font("Helvetica-Bold").fontSize(13).fillColor("#111827").text(`Pallet ${report.codigoRz}`, left, y);
    y += 18;
    const meta = closedAt
      ? [
        ["Lote", report.lot.nomeArquivo || "-"],
        ["Fechado por", closedBy || "-"],
        ["Fechado em", formatDateTimeBrasilia(closedAt)]
      ]
      : [
        ["Lote", report.lot.nomeArquivo || "-"],
        ["Situacao", "Pallet ainda aberto (previa)"],
        ["Gerado por", closedBy || "-"]
      ];
    for (const [label, value] of meta) {
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#374151").text(`${label}: `, left, y, { continued: true });
      doc.font("Helvetica").text(clip(String(value), 140), { width: right - left - 10 });
      y = doc.y + 2;
    }
    y += 10;

    const col = {
      sku: { x: 36, w: 60 },
      ml: { x: 98, w: 62 },
      desc: { x: 162, w: 150 },
      qty: { x: 314, w: 26 },
      cost: { x: 342, w: 52 },
      sale: { x: 396, w: 52 },
      totalCost: { x: 450, w: 54 },
      totalSale: { x: 506, w: 53 }
    };
    const drawHeader = () => {
      doc.font("Helvetica-Bold").fontSize(7).fillColor("#374151");
      doc.text("SKU", col.sku.x, y, { width: col.sku.w });
      doc.text("Codigo ML", col.ml.x, y, { width: col.ml.w });
      doc.text("Descricao", col.desc.x, y, { width: col.desc.w });
      doc.text("Qtd", col.qty.x, y, { width: col.qty.w, align: "right" });
      doc.text("Custo unit.", col.cost.x, y, { width: col.cost.w, align: "right" });
      doc.text("Venda unit.", col.sale.x, y, { width: col.sale.w, align: "right" });
      doc.text("Total custo", col.totalCost.x, y, { width: col.totalCost.w, align: "right" });
      doc.text("Total venda", col.totalSale.x, y, { width: col.totalSale.w, align: "right" });
      y += 12;
      doc.moveTo(left, y - 2).lineTo(right, y - 2).lineWidth(0.5).strokeColor("#9ca3af").stroke();
    };

    drawHeader();
    if (!report.rows.length) {
      doc.font("Helvetica-Oblique").fontSize(8).fillColor("#6b7280").text("Nenhum produto bipado neste pallet.", left, y);
      y += 18;
    }
    for (const row of report.rows) {
      doc.font("Helvetica").fontSize(8);
      const desc = clip(row.descricao, 110);
      const rowHeight = Math.max(16, doc.heightOfString(desc, { width: col.desc.w }) + 6);
      ensureSpace(rowHeight + 4, drawHeader);
      doc.font("Helvetica").fontSize(8).fillColor("#111827");
      doc.text(clip(row.sku, 16), col.sku.x, y, { width: col.sku.w });
      doc.text(clip(row.codigoMl, 16), col.ml.x, y, { width: col.ml.w });
      doc.text(desc, col.desc.x, y, { width: col.desc.w });
      doc.text(String(row.qty), col.qty.x, y, { width: col.qty.w, align: "right" });
      doc.text(money(row.unitCost), col.cost.x, y, { width: col.cost.w, align: "right" });
      doc.text(money(row.unitSale), col.sale.x, y, { width: col.sale.w, align: "right" });
      doc.text(money(row.totalCost), col.totalCost.x, y, { width: col.totalCost.w, align: "right" });
      doc.text(money(row.totalSale), col.totalSale.x, y, { width: col.totalSale.w, align: "right" });
      y += rowHeight;
    }

    const { totals } = report;
    ensureSpace(100);
    y += 6;
    doc.moveTo(left, y).lineTo(right, y).lineWidth(1).strokeColor("#14532d").stroke();
    y += 8;
    const totalLine = (label, value, bold = false) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9).fillColor("#111827");
      doc.text(label, left, y, { width: 330 });
      doc.text(value, 370, y, { width: right - 370, align: "right" });
      y += 14;
    };
    totalLine("Itens (linhas) / Unidades", `${totals.itemCount} / ${totals.unitCount}`);
    const withoutCost = totals.itemCount - totals.itemsWithCost;
    const withoutSale = totals.itemCount - totals.itemsWithSale;
    if (withoutCost > 0) totalLine(`${withoutCost} ${withoutCost === 1 ? "item sem custo" : "itens sem custo"} (fora do custo total)`, "-");
    if (withoutSale > 0) totalLine(`${withoutSale} ${withoutSale === 1 ? "item sem preco de venda" : "itens sem preco de venda"} (fora da venda total)`, "-");
    totalLine("Custo total", formatCurrency(totals.totalCost), true);
    totalLine("Venda total", formatCurrency(totals.totalSale), true);
    y += 4;
    doc.font("Helvetica").fontSize(7).fillColor("#6b7280").text(`Documento interno. Gerado em ${formatDateTimeBrasilia(generatedAt)}`, left, y);

    doc.end();
  });
}

function parseNoSheetSuggestionFile(file) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (ext === ".xlsx" || ext === ".xls") {
    const workbook = XLSX.read(file.buffer, { type: "buffer", cellDates: false });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) return [];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
    return parseNoSheetSuggestionRows(rows);
  }
  return parseNoSheetSuggestions(file.buffer.toString("utf8"));
}

function parseNoSheetSuggestionRows(rows) {
  const usefulRows = (rows || []).filter((row) => Array.isArray(row) && row.some((cell) => String(cell ?? "").trim()));
  if (!usefulRows.length) return [];
  const headerIndex = usefulRows.findIndex((row, index) => index < 10 && findNoSheetNameColumn(row.map((cell) => normalizeHeader(cell))) >= 0);
  const header = headerIndex >= 0 ? usefulRows[headerIndex].map((cell) => normalizeHeader(cell)) : usefulRows[0].map((cell) => normalizeHeader(cell));
  const priceColumn = header.findIndex(isNoSheetPriceColumn);
  const quantityColumn = header.findIndex(isNoSheetQuantityColumn);
  const nameColumn = findNoSheetNameColumn(header);
  const start = headerIndex >= 0 ? headerIndex + 1 : 0;
  const column = nameColumn >= 0 ? nameColumn : 0;
  return usefulRows.slice(start)
    .map((row) => {
      const priceIndex = noSheetSuggestionPriceIndex(row, column, priceColumn);
      return buildNoSheetSuggestion(row[column], priceIndex >= 0 ? row[priceIndex] : "", noSheetSuggestionQuantityCell(row, priceIndex, quantityColumn));
    })
    .filter((suggestion) => suggestion.descricao);
}

function noSheetSuggestionPriceIndex(row, nameColumn, priceColumn) {
  if (priceColumn >= 0) return priceColumn;
  const offset = row.slice(nameColumn + 1).findIndex((cell) => looksLikeMoney(cell));
  return offset >= 0 ? nameColumn + 1 + offset : -1;
}

function noSheetSuggestionQuantityCell(row, priceIndex, quantityColumn) {
  if (quantityColumn >= 0) return row[quantityColumn];
  const candidate = priceIndex >= 0 ? row[priceIndex + 1] : "";
  return looksLikeQuantity(candidate) ? candidate : "";
}

function findNoSheetNameColumn(header) {
  return header.findIndex((name) => ["produto", "nome", "descricao", "descrição", "item"].includes(name) || name.includes("produto") || name.includes("descricao"));
}

function isNoSheetPriceColumn(name) {
  const compact = String(name || "").replace(/[^a-z0-9]/g, "");
  if (["preco", "valor", "venda", "valorunitario", "valorunit", "precodevenda", "precovenda", "precosugerido", "valorsugerido", "maiorpreco"].includes(compact)) return true;
  return compact.includes("preco") || compact.includes("valor") || compact.includes("venda");
}

function isNoSheetQuantityColumn(name) {
  const compact = String(name || "").replace(/[^a-z0-9]/g, "");
  return ["qtd", "qtde", "quantidade", "qty", "quantity", "qtdesperada", "quantidadeesperada"].includes(compact);
}

function looksLikeMoney(value) {
  const text = String(value ?? "").trim();
  if (!text) return false;
  if (typeof value === "number") return value > 0;
  if (!/\d/.test(text)) return false;
  if (/^\d{8,}$/.test(text.replace(/\D/g, ""))) return false;
  const parsed = parseNumber(text);
  return Number.isFinite(parsed) && parsed > 0;
}

function parseNoSheetSuggestions(value) {
  if (Array.isArray(value)) return value;
  const text = String(value || "").trim();
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map(parseNoSheetSuggestionLine)
    .filter((suggestion) => normalizeHeader(suggestion.descricao) !== "descricao")
    .filter((suggestion) => suggestion.descricao);
}

function parseNoSheetSuggestionLine(line) {
  const text = String(line || "").trim();
  if (!text) return {};
  const delimiter = text.includes(";") ? ";" : text.includes("\t") ? "\t" : text.includes(",") ? "," : "";
  if (!delimiter) return buildNoSheetSuggestion(text);
  const parts = text.split(delimiter);
  if (delimiter !== ",") return buildNoSheetSuggestion(parts[0], parts[1], parts[2]);
  const valueParts = parts.slice(1).map((part) => part.trim());
  const last = valueParts[valueParts.length - 1];
  const previous = valueParts[valueParts.length - 2];
  const lastLooksLikeQuantity = /^\d+$/.test(last) && (
    valueParts.length >= 3 && !(/^\d+$/.test(previous) && previous.length <= 2) ||
    valueParts.length === 2 && /[.$]/.test(previous)
  );
  const quantity = lastLooksLikeQuantity ? valueParts.pop() : "";
  return buildNoSheetSuggestion(parts[0], valueParts.join(","), quantity);
}

function looksLikeQuantity(value) {
  const text = String(value ?? "").trim();
  if (!text) return false;
  if (typeof value === "number") return Number.isInteger(value) && value > 0;
  return /^\d+$/.test(text);
}

function buildNoSheetSuggestion(descricao, valorUnit = "", quantidade = "") {
  const suggestion = { descricao: String(descricao ?? "").trim() };
  const price = roundMoney(parseNumber(valorUnit));
  if (Number.isFinite(price) && price > 0) suggestion.valorUnit = price;
  const quantity = parseNumber(quantidade);
  if (Number.isInteger(quantity) && quantity > 0) suggestion.quantidade = quantity;
  return suggestion;
}

function normalizeHeader(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function formatCurrency(value) {
  return Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

async function uniqueDownloadName(directory, fileName) {
  const parsed = path.parse(fileName);
  let candidate = fileName;
  let counter = 2;
  while (await exists(path.join(directory, candidate))) {
    candidate = `${parsed.name}-${counter}${parsed.ext}`;
    counter += 1;
  }
  return candidate;
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function revealFile(filePath) {
  if (process.platform === "win32") {
    spawn("explorer.exe", [`/select,${filePath}`], {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    }).unref();
  }
}

async function seedBlingAppConfigFromEnv() {
  if (!hasBlingAppConfig()) return;
  try {
    await saveBlingAppConfig({
      clientId: config.blingClientId,
      clientSecret: config.blingClientSecret
    });
  } catch (error) {
    console.error("Falha ao configurar app Bling pelo ambiente:", error);
  }
}

let blingSyncQueueRunning = false;
let blingSyncQueueScheduled = false;
// Jobs enfileirados enquanto a fila roda (ex.: bipagens) disparam nova rodada ao terminar.
let blingSyncQueueRerun = false;

function scheduleBlingSyncQueue() {
  if (blingSyncQueueRunning) {
    blingSyncQueueRerun = true;
    return;
  }
  if (blingSyncQueueScheduled) return;
  blingSyncQueueScheduled = true;
  const handle = setImmediate(() => {
    blingSyncQueueScheduled = false;
    processBlingSyncQueue();
  });
  handle.unref?.();
}

async function processBlingSyncQueue() {
  if (blingSyncQueueRunning) return;
  blingSyncQueueRunning = true;
  try {
    const jobs = await listDueBlingSyncJobs({ limit: 10 });
    if (jobs.length === 10) blingSyncQueueRerun = true;
    for (const job of jobs) {
      if (job.type === WMS_BLING_ENTRY_JOB) {
        await processWmsInventoryBlingEntry(job);
        continue;
      }
      try {
        const integration = await getRequiredBlingCredentials(job.userId);

        if (job.type === "product") {
          const found = await getUserProductWithLot(job.userId, job.productId);
          if (!found?.product || !found?.lot) {
            await markBlingSyncJobSucceeded(job.id);
            continue;
          }
          const result = await syncBlingProducts({
            integration,
            products: withLotSupplier([found.product], found.lot),
            saveIntegration: (payload) => saveUserBlingIntegration(job.userId, payload)
          });
          if (result.failed) throw new Error(result.results.find((item) => item.status === "error")?.error || "Falha ao enviar produto ao Bling.");
          await updateLotProductBlingAlerts({ userId: job.userId, lotId: job.lotId, syncResult: result });
          await markBlingSyncJobSucceeded(job.id);
          continue;
        }

        if (job.type === "product_delete") {
          const result = await deleteBlingProductBySku({
            integration,
            sku: job.payload?.sku || job.sku,
            saveIntegration: (payload) => saveUserBlingIntegration(job.userId, payload)
          });
          if (result.status === "delete_failed") throw new Error(result.error || "Bling nao permitiu remover o cadastro.");
          await markBlingSyncJobSucceeded(job.id);
          continue;
        }

        if (job.type === "stock_transfer") {
          await runStockTransferJob({ job, integration }, blingTransferDeps);
          await markBlingSyncJobSucceeded(job.id);
          continue;
        }

        if (job.type === "stock_balance") {
          await syncBlingStockBalances({
            integration,
            items: job.payload?.items || [],
            depositoName: job.payload?.depositoName || BLING_STOCK_DEPOSIT,
            observacao: job.payload?.observacao || "Correcao de saldo pendente da fila Etiquefacil",
            saveIntegration: (payload) => saveUserBlingIntegration(job.userId, payload)
          });
          await markBlingSyncJobSucceeded(job.id);
          continue;
        }

        if (job.type === "stock_entry") {
          const result = await syncBlingStockMovement({
            integration,
            item: job.payload?.item,
            depositoName: job.payload?.depositoName || BLING_STOCK_DEPOSIT,
            operation: "entry",
            observacao: job.payload?.observacao || "Entrada pendente da fila Etiquefacil",
            saveIntegration: (payload) => saveUserBlingIntegration(job.userId, payload)
          });
          const done = await markBlingSyncJobSucceeded(job.id, { processedPayload: job.payload });
          if (job.lotId && !done.remaining) await updateLotProductBlingAlerts({ userId: job.userId, lotId: job.lotId, syncResult: result });
          if (done.remaining) blingSyncQueueRerun = true;
          continue;
        }

        if (job.type === "stock_exit") {
          await syncBlingStockMovement({
            integration,
            item: job.payload?.item,
            depositoName: job.payload?.depositoName || BLING_STOCK_DEPOSIT,
            operation: job.payload?.operation || "exit",
            observacao: job.payload?.observacao || "Movimento pendente da fila Etiquefacil",
            saveIntegration: (payload) => saveUserBlingIntegration(job.userId, payload)
          });
          const done = await markBlingSyncJobSucceeded(job.id, { processedPayload: job.payload });
          if (done.remaining) blingSyncQueueRerun = true;
          continue;
        }

        await markBlingSyncJobSucceeded(job.id);
      } catch (error) {
        await markBlingSyncJobFailed(job.id, error.message, { stop: error instanceof BlingTransferUnconfirmedError });
      }
    }
  } catch (error) {
    console.error("Falha ao processar fila Bling:", error);
  } finally {
    blingSyncQueueRunning = false;
    if (blingSyncQueueRerun) {
      blingSyncQueueRerun = false;
      scheduleBlingSyncQueue();
    }
  }
}

async function processWmsInventoryBlingEntry(job) {
  let claimed;
  try {
    const account = normalizeBlingAccount(job.payload.account);
    const integration = await getRequiredBlingAccountCredentials(job.userId, account);
    const send = await prepareBlingWmsInventoryEntry({
      integration,
      sku: job.sku,
      depositName: job.payload.depositName,
      observation: job.payload.observation,
      saveIntegration: blingAccountSaver(job.userId, account)
    });
    claimed = await transitionWmsBlingEntry(job, "sending");
    if (!claimed) return;
    await send();
  } catch (error) {
    // Uma resposta perdida pode esconder uma entrada já registrada no Bling.
    const status = claimed && !isRejectedBlingStockEntry(error) ? "needs_review" : "failed";
    await transitionWmsBlingEntry(claimed || job, status, error.message);
    return;
  }
  await transitionWmsBlingEntry(claimed, "sent");
}

ensureStore()
  .then(seedBlingAppConfigFromEnv)
  .then(processBlingSyncQueue)
  .catch((error) => {
    console.error("Falha ao inicializar o banco:", error);
  });

app.get(["/transferencias/*", "/lotes/*", "/perfil", "/entradas", "/busca", "/bling", "/triagem", "/triagem/*", "/laudo", "/laudo/*", "/operadores/cadastro/*"], (req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "index.html"));
});

app.listen(config.port, () => {
  console.log(`Etiquefácil rodando em http://localhost:${config.port}`);
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD_HASH) {
    console.warn("Back office desativado: defina ADMIN_EMAIL e ADMIN_PASSWORD_HASH (gere o hash com: npm run admin:hash -- <senha>).");
  }
});

setInterval(processBlingSyncQueue, 60_000).unref();

// Videos do laudo: apaga os com mais de 60 dias no boot (sem travar o start) e a cada 6 h.
function limparVideosAntigos() {
  purgeOldTriageVideos({ days: DIAS_RETENCAO_VIDEO }).then(
    (apagados) => { if (apagados) console.log(`Videos de laudo antigos apagados: ${apagados}`); },
    (error) => console.error("Falha ao apagar videos antigos do laudo:", error.message)
  );
}
limparVideosAntigos();
setInterval(limparVideosAntigos, 6 * 60 * 60_000).unref();
