import { wmsPositionLabel } from "./wms-position-label.js";
import { mountClassGeneration, mountClassPanel, isPrivateClassCode, recordPrivateClass } from "./private-class-labels.js";

const state = {
  user: null,
  celular: null,
  adminUsers: [],
  adminBlingIntegrations: [],
  adminLots: [],
  adminCatalogRequests: [],
  adminCatalogRejectedRequests: [],
  adminCatalogProducts: [],
  adminLoaded: {},
  adminFetched: new Set(),
  adminUserSearch: "",
  adminOpenOperatorLists: new Set(),
  adminCatalogRequestFilters: {
    q: "",
    scope: "",
    date: "",
    status: ""
  },
  adminCatalogView: "pending",
  adminCatalogLimit: 30,
  adminCatalogRejectedLimit: 30,
  adminCatalogSelected: new Set(),
  adminCatalogProductsStale: false,
  adminCatalogProductTotal: null,
  adminCatalogProductMatching: 0,
  adminCatalogFilterTimer: null,
  blingIntegration: null,
  blingIntegrationLoaded: false,
  operators: [],
  operatorDateFilter: null,
  transferLots: [],
  selectedTransferLotId: null,
  transferSearchQuery: "",
  expedition: { orders: [], stock: [], totalStock: 0 },
  selectedExpeditionOrderId: null,
  triageItems: [],
  triageCandidates: [],
  triageFilters: {
    operator: "",
    status: "",
    diagnosisCondition: "",
    destination: "",
    lotId: "",
    date: ""
  },
  selectedTriageCode: null,
  triageStats: null,
  triageStatsFilter: null,
  triageStatsDrill: null,
  operationalDateFilter: null,
  operationalStats: null,
  operationalOperatorSort: { key: "lotCheckedQty", direction: "desc" },
  blingDeposits: [],
  blingDepositsLoaded: false,
  blingDepositsError: "",
  blingDepositsNeedAuthorization: false,
  profileSection: "entries",
  lots: [],
  selectedLotId: null,
  previewLotId: null,
  selectedDiverseLotId: null,
  selectedDiverseLot: null,
  selectedDiverseRz: null,
  skuReservationLots: new Set(),
  searchResults: [],
  lotSelectionToken: 0,
  noSheetSuggestionTimer: null,
  selectedRz: null,
  palletListOptions: {
    sort: localStorage.getItem("etiquefacil.palletSort") || "default",
    filter: localStorage.getItem("etiquefacil.palletFilter") || "all"
  },
  blingAlertRefreshTimer: null,
  blingAlertRefreshInFlight: false,
  scanOnly: false,
  transferReceiveOnly: false,
  transferReceivePublic: true,
  transferCameraStream: null,
  transferCameraTimer: null,
  lastCameraCode: "",
  lastCameraScanAt: 0,
  pendingTransferReceive: false,
  pendingTransferConfirmation: null,
  transferWmsLaudo: null,
  pendingExpeditionPick: false,
  operatorInviteToken: null,
  pendingScan: false,
  scanQueue: [],
  autoPalletLotId: "",
  countedScans: new Map(),
  pendingDecrement: false,
  labelProduct: null,
  labelMeta: null,
  labelPrintMarkup: "",
  labelQuantity: 1,
  labelLargeQr: false,
  labelReturnFocusSelectors: null,
  config: { downloadMode: "local" },
  conferenceSettings: defaultConferenceSettings(),
  priceDisplaySettings: defaultPriceDisplaySettings(),
  triageTransferSettings: defaultTriageTransferSettings(),
  triageDiagnosisLabels: [],
  labelOptions: {
    autoPrint: localStorage.getItem("etiquefacil.autoPrint") !== "false",
    includePrice: localStorage.getItem("etiquefacil.includePrice") !== "false",
    includeClubPrice: localStorage.getItem("etiquefacil.includeClubPrice") === "true",
    suggestPrice: localStorage.getItem("etiquefacil.suggestPrice") === "true",
    includeText: localStorage.getItem("etiquefacil.includeText") === "true",
    customText: localStorage.getItem("etiquefacil.customText") || "",
    largeQrLabel: localStorage.getItem("etiquefacil.largeQrLabel") !== "false",
    autoCategory: localStorage.getItem("etiquefacil.autoCategory") !== "false"
  }
};

const BLING_QUEUE_ALERT_PATTERN = /pendente no Bling|pendente de envio ao Bling/i;
const BLING_QUEUE_ALERT_REFRESH_MS = 15000;
const $ = (selector) => document.querySelector(selector);
const toggleClass = (selector, className, force) => {
  const element = $(selector);
  if (!element) return null;
  element.classList.toggle(className, force);
  return element;
};
const addClass = (selector, className) => toggleClass(selector, className, true);
const removeClass = (selector, className) => toggleClass(selector, className, false);
const LABEL_PRINT_FALLBACK_MS = 15000;
const LABEL_MARKUP_CACHE_LIMIT = 180;
const LABEL_NAME_FONT_MIN = 8;
const LABEL_NAME_FONT_MAX = 72;
const LABEL_NAME_FONT_STEP = 2;
let labelPrintFallbackTimer = null;
let triageLabelPrintFallbackTimer = null;
const labelMarkupCache = new Map();
const CONFERENCE_FIELDS = [
  { key: "ean", label: "EAN", formNames: ["ean"] },
  { key: "link", label: "Link do produto", formNames: ["link"] },
  { key: "photo", label: "Foto do produto", formNames: ["foto"] },
  { key: "expirationDate", label: "Validade", formNames: ["dataValidade"] },
  { key: "boxDimensions", label: "Dimensao da caixa", formNames: ["alturaCaixa", "larguraCaixa", "comprimentoCaixa"] },
  { key: "weight", label: "Peso", formNames: ["pesoCaixa"] },
  { key: "stockLocation", label: "Localizacao no estoque", formNames: ["localizacaoEstoque"], printOption: true },
  { key: "category", label: "Categoria", formNames: ["categoria"] },
  { key: "subcategory", label: "Subcategoria", formNames: ["subcategoria"] },
  { key: "ncm", label: "NCM", formNames: ["ncm"] }
];
const money = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const formatDate = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "--" : date.toLocaleDateString("pt-BR");
};
const formatDateTime = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "--"
    : date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
};
const formatInputDate = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};
const addDays = (date, days) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};
const routePath = (path) => `${window.location.origin}${path}`;
const normalizeCodigoMl = (value) => String(value || "").trim().toUpperCase();
const normalizeSearchText = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
const isAccountManager = () => isOwnerUser() || state.user?.role === "account_admin";
const isOwnerUser = () => state.user?.role === "owner";
const canViewSalePrice = () => state.user?.viewSalePriceAccess ?? !["operator", "account_admin"].includes(state.user?.role);
const canViewCost = () => state.user?.viewCostPriceAccess ?? !["operator", "account_admin"].includes(state.user?.role);
const canViewLotValues = () => !["operator", "account_admin"].includes(state.user?.role);
const canUseLargeQrLabel = () => Boolean(state.user?.largeQrLabelAccess);
const labelUsesLargeQr = () => Boolean(canUseLargeQrLabel() && state.labelOptions.largeQrLabel);

async function refreshCurrentUser() {
  if (!state.user) return null;
  const response = await api("/api/me");
  state.user = response.user || null;
  return state.user;
}

function defaultConferenceSettings() {
  return {
    fields: {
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
    },
    reviewBeforePrint: false,
    ncmByCategory: []
  };
}

function defaultPriceDisplaySettings() {
  return {
    enabled: false,
    discountPercent: 30,
    discountLabel: "CLIENTE CLUBE PAGA",
    regularLabel: "DEMAIS CLIENTES",
    labelNameMaxFontSize: 72
  };
}

function defaultTriageTransferSettings() {
  return {
    enabled: true,
    defaultOriginDeposit: "Geral",
    destinations: [
      { code: "ECOMMERCE", label: "Ecommerce", depositName: "Ecommerce" },
      { code: "LOJA", label: "Loja", depositName: "Loja" },
      { code: "VENDA_DIRETA", label: "Venda direta", depositName: "Venda Direta" },
      { code: "RMA", label: "RMA", depositName: "RMA" }
    ],
    wmsDeposits: [],
    diagnosisOptions: [
      { code: "OK_VENDA_INTERNET", label: "OK venda internet", destination: "ECOMMERCE", depositOrigin: "Triagem", depositDestination: "Ecommerce", transferEnabled: true, requireAcceptance: true },
      { code: "OK_VENDA_DIRETA", label: "OK venda direta", destination: "VENDA_DIRETA", depositOrigin: "Triagem", depositDestination: "Venda Direta", transferEnabled: true, requireAcceptance: true },
      { code: "OK_COM_DETALHES", label: "OK com detalhes", destination: "LOJA", depositOrigin: "Triagem", depositDestination: "Loja", transferEnabled: true, requireAcceptance: true },
      { code: "RMA", label: "RMA", destination: "RMA", depositOrigin: "Triagem", depositDestination: "RMA", transferEnabled: true, requireAcceptance: true }
    ]
  };
}

function normalizeConferenceSettings(settings = {}) {
  const defaults = defaultConferenceSettings();
  const incomingFields = settings.fields || {};
  for (const field of CONFERENCE_FIELDS) {
    const incoming = incomingFields[field.key] || {};
    const current = defaults.fields[field.key];
    current.enabled = incoming.enabled === undefined ? current.enabled : Boolean(incoming.enabled);
    current.required = current.enabled ? Boolean(incoming.required) : false;
    if (field.printOption) current.printOnLabel = current.enabled ? Boolean(incoming.printOnLabel) : false;
    if (field.key === "category") current.askBeforePrint = current.enabled ? Boolean(incoming.askBeforePrint) : false;
  }
  defaults.reviewBeforePrint = Boolean(settings.reviewBeforePrint ?? settings.review_before_print);
  defaults.ncmByCategory = normalizeNcmByCategory(settings.ncmByCategory || settings.ncm_by_category || []);
  return defaults;
}

function normalizeNcmText(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 8);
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

function ncmForCategory(category) {
  const key = normalizeSearchText(category);
  if (!key) return "";
  const row = normalizeConferenceSettings(state.conferenceSettings).ncmByCategory.find((item) => normalizeSearchText(item.category) === key);
  return row?.ncm || "";
}

function renderNcmCategorySelectOptions(currentCategory = "") {
  const current = String(currentCategory || "").trim();
  const rows = normalizeConferenceSettings(state.conferenceSettings).ncmByCategory;
  const seen = new Set();
  let hasCurrentOption = false;
  const options = ['<option value=""></option>'];
  for (const row of rows) {
    const key = normalizeSearchText(row.category);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (row.category === current) hasCurrentOption = true;
    options.push(`<option value="${escapeHtml(row.category)}">${escapeHtml(row.category)} - ${escapeHtml(row.ncm)}</option>`);
  }
  if (current && !hasCurrentOption) {
    options.push(`<option value="${escapeHtml(current)}">${escapeHtml(current)}</option>`);
  }
  return options.join("");
}

function conferenceField(key) {
  return normalizeConferenceSettings(state.conferenceSettings).fields[key] || {};
}

function isConferenceFieldEnabled(key) {
  return Boolean(conferenceField(key).enabled);
}

function isConferenceFieldRequired(key) {
  const field = conferenceField(key);
  return Boolean(field.enabled && field.required);
}

function shouldReviewProductBeforePrint() {
  return Boolean(normalizeConferenceSettings(state.conferenceSettings).reviewBeforePrint);
}

function shouldRequireCategoryBeforePrint() {
  return isConferenceFieldRequired("category");
}

function shouldAutoReviewProductBeforePrint(product) {
  return Boolean(product?.id);
}

function shouldPrintConferenceField(key) {
  const field = conferenceField(key);
  return Boolean(field.enabled && field.printOnLabel);
}

function requireTextField(input, message, error) {
  if (!input || input.value.trim()) return false;
  error.textContent = message;
  input.focus();
  return true;
}

await bootstrap();

async function bootstrap() {
  bindEvents();
  state.config = await api("/api/config");
  const operatorInviteRequest = getOperatorInviteRequest();
  if (operatorInviteRequest) {
    await showOperatorInviteAuth(operatorInviteRequest);
    return;
  }
  const transferReceiveRequest = getTransferReceiveRequest();
  if (transferReceiveRequest) {
    await showTransferReceiveOnly({ ...transferReceiveRequest, publicAccess: true });
    return;
  }
  const scanRequest = getScanRequest();
  const me = await api("/api/me");
  if (me.user) showApp(me.user);
  else if (scanRequest) showScanSessionExpired(scanRequest);
  else showAuth();
}

function bindEvents() {
  $("#loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await submitAuth("/api/login", event.currentTarget);
  });

  $("#registerForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await submitAuth("/api/register", event.currentTarget);
  });

  document.addEventListener("click", handlePasswordToggleClick);

  $("#operatorInviteForm").addEventListener("submit", acceptOperatorInvite);

  $("#logoutButton").addEventListener("click", async () => {
    await logout();
  });

  $("#celularLeitorButton")?.addEventListener("click", handleCelularLeitorButtonClick);

  $("#adminLogoutButton").addEventListener("click", async () => {
    await logout();
  });

  $("#adminCreateUserForm").addEventListener("submit", createAdminUser);
  $("#adminNewUserButton").addEventListener("click", () => toggleAdminCreateForm(true));
  $("#adminCreateUserForm [data-admin-cancel-create]").addEventListener("click", () => toggleAdminCreateForm(false));
  $("#adminUserSearch").addEventListener("input", (event) => {
    state.adminUserSearch = event.target.value;
    renderAdminUsers();
  });
  $("#adminOverview").addEventListener("click", (event) => {
    const card = event.target.closest("[data-admin-overview-tab]");
    if (!card) return;
    setAdminTab(card.dataset.adminOverviewTab);
    if (card.dataset.adminOverviewView) setAdminCatalogView(card.dataset.adminOverviewView);
  });
  $("#adminUsers").addEventListener("toggle", (event) => {
    const list = event.target.closest?.("[data-admin-operators-of]");
    if (!list || list !== event.target) return;
    if (list.open) state.adminOpenOperatorLists.add(list.dataset.adminOperatorsOf);
    else state.adminOpenOperatorLists.delete(list.dataset.adminOperatorsOf);
  }, true);
  document.addEventListener("click", (event) => {
    document.querySelectorAll(".admin-user-menu[open]").forEach((menu) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });

  $("#adminRefreshButton").addEventListener("click", loadAdminUsers);
  $("#adminBlingRefreshButton").addEventListener("click", loadAdminBlingIntegrations);
  $("#adminLotsRefreshButton").addEventListener("click", loadAdminLots);
  $("#adminCatalogRefreshButton").addEventListener("click", loadAdminCatalogReviewLists);
  $("#adminCatalogSearchForm").addEventListener("submit", loadAdminCatalogProducts);

  $("#adminUsers").addEventListener("click", handleAdminUsersClick);
  $("#adminBlingIntegrations").addEventListener("click", handleAdminBlingIntegrationsClick);
  $("#adminCatalogRequests").addEventListener("click", handleAdminCatalogRequestsClick);
  $("#adminCatalogRequests").addEventListener("submit", handleAdminCatalogRequestsFilter);
  $("#adminCatalogRequests").addEventListener("change", handleAdminCatalogRequestsChange);
  $("#adminCatalogRequests").addEventListener("input", handleAdminCatalogRequestsInput);
  $("#adminCatalogRejectedRequests").addEventListener("click", (event) => {
    if (!event.target.closest("[data-catalog-rejected-load-more]")) return;
    state.adminCatalogRejectedLimit += adminCatalogPageSize();
    renderAdminCatalogRejectedRequests();
  });
  document.querySelectorAll("[data-catalog-view]").forEach((button) => {
    button.addEventListener("click", () => setAdminCatalogView(button.dataset.catalogView));
  });
  $("#adminCatalogProducts").addEventListener("click", handleAdminCatalogProductsClick);

  document.querySelectorAll("[data-admin-tab]").forEach((button) => {
    button.addEventListener("click", () => setAdminTab(button.dataset.adminTab));
  });

  $("#adminUsers").addEventListener("submit", handleAdminPasswordSubmit);

  $("#adminUsers").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches('input[name="password"]')) {
      event.preventDefault();
      event.target.closest("form")?.requestSubmit();
    }
  });

  $("#uploadForm").addEventListener("submit", uploadLot);

  window.addEventListener("popstate", () => {
    if (state.transferReceiveOnly) {
      const route = parseRoute(window.location.pathname);
      if (route.view === "transferAccept") {
        showTransferReceiveOnly({ transferLotId: route.transferLotId, publicAccess: false });
        return;
      }
      const transferReceiveRequest = getTransferReceiveRequest();
      if (transferReceiveRequest) showTransferReceiveOnly({ ...transferReceiveRequest, publicAccess: state.transferReceivePublic });
      else window.location.href = "/";
      return;
    }
    if (state.user && !state.scanOnly) applyRouteFromLocation();
  });

  document.querySelectorAll("#app [data-tab]").forEach((button) => {
    button.addEventListener("click", () => setMainTab(button.dataset.tab, { resetSelection: true }));
  });

  $("#diverseLotForm")?.addEventListener("submit", createDiverseLot);
  $("#diverseRzForm").addEventListener("submit", createDiverseRz);
  $("#diverseRzList").addEventListener("click", handleDiverseRzClick);
  $("#finishDiversePalletButton")?.addEventListener("click", finishDiversePallet);
  $("#reopenDiversePalletButton")?.addEventListener("click", reopenDiversePallet);
  $("#reprintDiversePalletLabelButton")?.addEventListener("click", reprintDiversePalletLabel);
  $("#diverseScanForm").addEventListener("submit", addDiverseItem);
  bindNoSheetSuggestionUploadForms();
  $("#generateCodigoMlButton").addEventListener("click", generateRandomCodigoMlForNoSheet);
  $("#diverseItems").addEventListener("click", handleDiverseItemsClick);
  $("#searchForm").addEventListener("submit", searchMl);
  $("#transferLotForm").addEventListener("submit", createTransferLot);
  $("#transferLotForm select[name='type']")?.addEventListener("change", handleTransferTypeChange);
  $("#transferProductSearch")?.addEventListener("input", handleTransferProductSearchInput);
  $("#transferProductSearchResults")?.addEventListener("click", handleTransferProductSearchClick);
  $("#transferLots").addEventListener("click", handleTransferLotsClick);
  $("#transferDetail").addEventListener("submit", handleTransferDetailSubmit);
  $("#transferDetail").addEventListener("click", handleTransferDetailClick);
  $("#transferDetail").addEventListener("change", handleTransferPhotoChange);
  $("#expeditionOrderForm")?.addEventListener("submit", createExpeditionOrder);
  $("#expeditionOrderForm select[name='storeKey']")?.addEventListener("change", handleExpeditionStoreChange);
  $("#expeditionOrders")?.addEventListener("click", handleExpeditionOrdersClick);
  $("#expeditionDetail")?.addEventListener("submit", handleExpeditionDetailSubmit);
  $("#stockTab")?.addEventListener("submit", handleWmsStockSubmit);
  $("#blingEcommerceDelete")?.addEventListener("click", deleteBlingEcommerceAccount);
  $("#blingEcommerceAppForm")?.addEventListener("submit", saveBlingEcommerceApp);
  $("#blingCategorySettings")?.addEventListener("toggle", (event) => {
    if (event.currentTarget.open) loadBlingCategorySettings();
  });
  $("#blingCategoryAccount")?.addEventListener("change", loadBlingCategorySettings);
  $("#blingCategoryForm")?.addEventListener("submit", saveBlingCategorySettings);
  $("#blingCategoryAdd")?.addEventListener("click", () => {
    const rows = $("#blingCategoryRows");
    rows.insertAdjacentHTML("beforeend", renderBlingCategoryRow());
    rows.lastElementChild.querySelector("input").focus();
  });
  $("#blingCategoryRows")?.addEventListener("click", (event) => {
    if (event.target.matches("[data-remove-bling-category]")) {
      event.target.closest("fieldset").remove();
    }
  });
  $("#stockTab")?.addEventListener("click", handleWmsStockClick);
  $("#stockTab")?.addEventListener("change", (event) => {
    const select = event.target.closest("[data-wms-map-deposit]");
    if (!select) return;
    state.wmsMap = { ...(state.wmsMap || {}), depositName: select.value, row: "" };
    $("#wmsStockFilterForm").elements.deposit.value = select.value;
    loadWmsMap();
  });
  $("#expeditionDetail")?.addEventListener("click", handleExpeditionDetailClick);
  $("#triageCreateForm").addEventListener("submit", createTriageItem);
  $("#securitySealsForm").addEventListener("submit", generateSecuritySealsPdf);
  $("#triageCreateForm input[name='lookupCode']").addEventListener("change", lookupTriageCode);
  $("#triageCreateForm input[name='lookupCode']").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    lookupTriageCode();
  });
  $("#triageCreateForm input[name='sku']").addEventListener("change", lookupTriageSku);
  $("#triageCreateForm input[name='sku']").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  });
  $("#triageLookupPreview")?.addEventListener("click", handleTriageCandidateClick);
  $("#triageItems").addEventListener("click", handleTriageItemsClick);
  $("#triageFilterForm").addEventListener("change", handleTriageFilterChange);
  $("#triageFilterForm").addEventListener("click", handleTriageFilterClick);
  $("#triageDetail").addEventListener("submit", handleTriageDetailSubmit);
  $("#triageDetail").addEventListener("change", handleTriageDetailChange);
  $("#triageDetail").addEventListener("click", handleTriageDetailClick);
  $("#lotDetail").addEventListener("submit", handleLotDetailSubmit);
  $("#blingIntegrationDelete").addEventListener("click", deleteBlingIntegration);
  $("#blingGlobalAlertSyncButton").addEventListener("click", () => {
    setMainTab("profile");
    setProfileSection("sync");
  });
  $("#conferenceSettingsForm").addEventListener("submit", saveConferenceSettings);
  $("#priceDisplaySettingsForm").addEventListener("submit", savePriceDisplaySettings);
  $("#lotKeyGenerate").addEventListener("click", generateLotKey);
  $("#lotKeyRevoke").addEventListener("click", revokeLotKey);
  $("#lotKeyCopy").addEventListener("click", copyLotKey);
  $("#triageTransferSettingsForm").addEventListener("submit", saveTriageTransferSettings);
  $("#operatorForm").addEventListener("submit", createOperator);
  $("#operatorInviteButton").addEventListener("click", generateOperatorInvite);
  $("#operatorManualToggle").addEventListener("click", toggleOperatorManualForm);
  $("#operatorInviteCopyButton").addEventListener("click", copyOperatorInviteLink);
  $("#operatorList").addEventListener("submit", handleOperatorFilterSubmit);
  $("#operatorList").addEventListener("submit", handleOperatorPasswordSubmit);
  $("#operatorList").addEventListener("change", handleOperatorFilterChange);
  $("#operatorList").addEventListener("click", handleOperatorFilterClick);
  $("#profileTriageStatsPanel").addEventListener("submit", handleTriageStatsFilterSubmit);
  $("#profileTriageStatsPanel").addEventListener("change", handleTriageStatsFilterChange);
  $("#profileTriageStatsPanel").addEventListener("click", handleTriageStatsFilterClick);
  $("#profileTriageStatsPanel").addEventListener("input", handleTriageStatsLotSearch);
  $("#profileTriageRules").addEventListener("click", handleTriageRulesClick);
  $("#profileTriageRules").addEventListener("input", handleTriageRulesInput);
  $("#profileOperationalDashboardPanel").addEventListener("submit", handleOperationalDashboardSubmit);
  $("#profileOperationalDashboardPanel").addEventListener("change", handleOperationalDashboardChange);
  $("#profileOperationalDashboardPanel").addEventListener("click", handleOperationalDashboardClick);
  document.querySelectorAll("[data-profile-section]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.classList.contains("sync-shortcut")) setMainTab("profile");
      setProfileSection(button.dataset.profileSection);
    });
  });
  document.addEventListener("input", handleCodigoMlInput);
  document.addEventListener("change", handleNoSheetCostModeChange);
  document.addEventListener("click", handleLabelNameFontControlClick);

  $("#labelPrintButton").addEventListener("click", printCurrentLabel);
  $("#labelCloseButton").addEventListener("click", () => hideLabelPreview());
  $("#labelFontDecreaseButton")?.addEventListener("click", () => adjustLabelNameFontSize(-LABEL_NAME_FONT_STEP));
  $("#labelFontIncreaseButton")?.addEventListener("click", () => adjustLabelNameFontSize(LABEL_NAME_FONT_STEP));
  $("#labelModal").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      if (event.target.closest?.("#labelFontControls")) return;
      event.preventDefault();
      printCurrentLabel();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      hideLabelPreview();
    }
  });
  window.addEventListener("afterprint", finishLabelPrint);
  window.addEventListener("afterprint", finishTriageLabelPrint);
  bindPrintCloseFallback();
}

function handleCodigoMlInput(event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  if (input.name !== "codigoMl" && input.id !== "scanInput") return;

  const start = input.selectionStart;
  const end = input.selectionEnd;
  const upper = input.value.toUpperCase();
  if (input.value === upper) return;
  input.value = upper;
  if (start !== null && end !== null) input.setSelectionRange(start, end);
}

async function submitAuth(url, form) {
  try {
    $("#authMessage").textContent = "";
    const payload = Object.fromEntries(new FormData(form));
    const response = await api(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    showApp(response.user);
  } catch (error) {
    $("#authMessage").textContent = error.message;
  }
}

function handlePasswordToggleClick(event) {
  const button = event.target.closest("[data-toggle-password]");
  if (!button) return;
  event.preventDefault();
  togglePasswordVisibility(button);
}

function togglePasswordVisibility(button) {
  const input = button.closest(".password-input")?.querySelector("input");
  if (!input) return;
  const shouldShow = input.type === "password";
  input.type = shouldShow ? "text" : "password";
  button.setAttribute("aria-label", shouldShow ? "Ocultar senha" : "Mostrar senha");
  button.setAttribute("title", shouldShow ? "Ocultar senha" : "Mostrar senha");
  button.setAttribute("aria-pressed", String(shouldShow));
}

function getOperatorInviteRequest() {
  const match = window.location.pathname.match(/^\/operadores\/cadastro\/([^/]+)$/);
  return match ? { token: decodeURIComponent(match[1]) } : null;
}

async function showOperatorInviteAuth({ token }) {
  state.operatorInviteToken = token;
  $("#auth").classList.add("hidden");
  $("#app").classList.add("hidden");
  $("#adminApp").classList.add("hidden");
  $("#operatorInviteAuth").classList.remove("hidden");
  $("#operatorInviteMessage").textContent = "";
  $("#operatorInviteForm").classList.add("hidden");

  try {
    const response = await api(`/api/operator-invites/${encodeURIComponent(token)}`);
    $("#operatorInviteDetails").textContent = `${response.invite.ownerName} enviou um convite. O link expira em ${formatDateTime(response.invite.expiresAt)}.`;
    $("#operatorInviteForm").classList.remove("hidden");
    schedulePrimaryInputFocus(["#operatorInviteForm input[name='name']"]);
  } catch (error) {
    $("#operatorInviteDetails").textContent = "";
    $("#operatorInviteMessage").textContent = error.message;
  }
}

async function acceptOperatorInvite(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  $("#operatorInviteMessage").textContent = "";
  button.disabled = true;
  try {
    const response = await api(`/api/operator-invites/${encodeURIComponent(state.operatorInviteToken)}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    history.replaceState(null, "", "/lotes");
    await showApp(response.user);
  } catch (error) {
    $("#operatorInviteMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function uploadLot(event) {
  event.preventDefault();
  updateUnifiedCostFields(event.currentTarget);
  $("#uploadMessage").textContent = "";
  const form = event.currentTarget;
  const button = event.submitter || form.querySelector("button");
  const classMode = event.submitter?.value === "classes";
  button.disabled = true;
  try {
    const data = new FormData(form);
    if (classMode) data.set("lotMode", "classes");
    const response = await api("/api/lots/unified", {
      method: "POST",
      body: data
    });
    form.reset();
    updateUnifiedCostFields(form);
    $("#uploadMessage").textContent = unifiedLotSuccessMessage(response);
    await loadLots(response.lot.id);
  } catch (error) {
    $("#uploadMessage").textContent = error.message;
  } finally {
    button.disabled = false;
    schedulePrimaryInputFocus(["#uploadForm input[name='file']"]);
  }
}

function unifiedLotSuccessMessage(response) {
  if (response.mode === "classes") {
    const supplier = response.supplierSync;
    return `Agrupamento por origem criado: ${response.lot.nomeArquivo}. ${supplier?.ok ? "Fornecedor confirmado no Bling." : `Fornecedor pendente no Bling: ${supplier?.error || "sincronize dentro do lote"}`}`;
  }
  if (response.mode === "empty") return `Lote vazio criado: ${response.lot.nomeArquivo}`;
  if (response.mode === "suggestions") return `Lote criado com lista de sugestao: ${response.lot.nomeArquivo}`;
  if (response.mode === "mixed") return `Lote criado com previsao e sugestoes: ${response.lot.nomeArquivo}`;
  return `Lote criado para conferencia: ${response.lot.nomeArquivo}`;
}

function updateUnifiedCostFields(form) {
  updateLotCostFields(form, "variable");
}

function unifiedLotFormData(form) {
  const data = new FormData(form);
  const suggestionsFile = data.get("suggestionsFile");
  if (suggestionsFile instanceof File && suggestionsFile.size > 0 && !data.get("file")) {
    data.set("file", suggestionsFile);
  }
  data.delete("suggestionsFile");
  return data;
}

async function createDiverseLot(event) {
  event.preventDefault();
  const form = event.currentTarget;
  await createNoSheetLotFromForm(form, {
    messageSelector: "#diverseLotMessage",
    successMessage: "Lote criado. Pode comecar a bipar."
  });
}

async function handleLotDetailSubmit(event) {
  if (event.target.id === "lotDescriptionForm") {
    await updateLotDescription(event);
    return;
  }
  if (event.target.id !== "noSheetLotForm") return;
  event.preventDefault();
  await createNoSheetLotFromForm(event.target, {
    messageSelector: "#noSheetLotMessage",
    successMessage: "Lote sem planilha criado. Pode comecar a bipar."
  });
}

async function updateLotDescription(event) {
  event.preventDefault();
  const form = event.target;
  updateLotCostFields(form, "fixed");
  const lotId = form.dataset.lotId || state.selectedLotId || state.previewLotId;
  const button = form.querySelector("button[type='submit']");
  const message = $("#lotDescriptionMessage");
  if (message) {
    message.textContent = "";
    message.style.color = "";
  }
  if (button) button.disabled = true;
  try {
    const payload = Object.fromEntries(new FormData(form));
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    state.lots = state.lots.map((lot) => lot.id === response.lot.id ? response.lot : lot);
    renderLots();
    if (state.previewLotId === response.lot.id) renderLotPreview(response.lot);
    else renderLotDetail(response.lot);
    const targetMessage = $("#lotDescriptionMessage");
    const bling = response.bling || {};
    const changed = Number(response.changedProducts || 0);
    if (targetMessage) {
      targetMessage.style.color = bling.ok === false ? "" : "#0f766e";
      targetMessage.textContent = changed
        ? `Lote salvo. Custos recalculados: ${changed}. Bling: ${bling.updated || 0} atualizado(s), ${bling.missing || 0} nao encontrado(s).${bling.queued ? ` ${bling.queued} produto(s) na fila.` : ""}${bling.error ? ` ${bling.error}` : ""}`
        : "Lote salvo.";
    }
  } catch (error) {
    if (message) message.textContent = error.message;
  } finally {
    if (button) button.disabled = false;
  }
}

async function createNoSheetLotFromForm(form, { messageSelector, successMessage }) {
  updateUnifiedCostFields(form);
  const button = form.querySelector("button[type='submit']");
  const message = $(messageSelector);
  const legacyMessage = $("#diverseLotMessage");
  if (legacyMessage) legacyMessage.textContent = "";
  if (message) {
    message.textContent = "";
    message.style.color = "";
  }
  button.disabled = true;
  try {
    const response = await api("/api/lots/unified", {
      method: "POST",
      body: unifiedLotFormData(form)
    });
    state.selectedDiverseLotId = response.lot.id;
    if (message) {
      message.style.color = "#0f766e";
      message.textContent = successMessage;
    }
    form.reset();
    updateUnifiedCostFields(form);
    await loadLots(response.lot.id);
    updateRoute(lotPath(response.lot.id));
    $("#rzSearchInput")?.focus();
  } catch (error) {
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    }
  } finally {
    button.disabled = false;
  }
}

function handleNoSheetCostModeChange(event) {
  if (event.target?.name !== "costMode") return;
  const form = event.target.closest("form");
  if (form) updateNoSheetCostFields(form);
}

function updateNoSheetCostFields(form) {
  updateLotCostFields(form, "fixed");
}

function updateLotCostFields(form, defaultMode) {
  if (!form) return;
  const mode = form?.querySelector('[name="costMode"]')?.value === "variable" ? "variable" : "fixed";
  const activeMode = form?.querySelector('[name="costMode"]') ? mode : defaultMode;
  const fixed = form.querySelector('[data-cost-field="fixed"]');
  const variable = form.querySelector('[data-cost-field="variable"]');
  const averageCost = form.querySelector('[name="averageCost"]');
  const costPercent = form.querySelector('[name="costPercent"]');
  fixed?.classList.toggle("hidden", activeMode !== "fixed");
  variable?.classList.toggle("hidden", activeMode !== "variable");
  if (averageCost) averageCost.required = activeMode === "fixed";
  if (costPercent) costPercent.required = activeMode === "variable";
}

async function addDiverseItem(event) {
  event.preventDefault();
  if (!state.selectedDiverseLotId) return;
  const form = event.currentTarget;
  const input = form.querySelector("input[name='codigoMl']");
  const button = form.querySelector("button");
  if (button.disabled) return;
  const codigoMl = normalizeCodigoMl(input.value);
  input.value = codigoMl;
  const codigoRz = state.selectedDiverseRz;
  if (!codigoMl || !codigoRz) return;

  $("#diverseScanMessage").textContent = "";
  button.disabled = true;
  try {
    if (state.selectedDiverseLot?.classMode && isPrivateClassCode(codigoMl)) {
      await recordPrivateClass(state.selectedDiverseLotId, codigoRz, codigoMl);
      input.value = "";
      refreshPrivateClasses($("#diverseScanPanel"), state.selectedDiverseLot, codigoRz);
      $("#diverseScanMessage").textContent = "Etiqueta registrada na composicao por origem do pallet.";
      playScanFeedback("success");
      return;
    }
    let valorUnitOverride;
    let quantidade = 1;
    const preview = await previewDiverseItem(codigoMl, codigoRz);
    const suggestedLotItem = await findNoSheetSuggestionForProduct(preview.product || {}).catch(() => null);
    quantidade = manualSuggestionQuantityValue(suggestedLotItem);
    if (preview.status === "preview_existing" && diverseProductBelongsToRz(preview.lot, preview.product, codigoRz)) {
      input.value = "";
      await addDiverseQuantity(state.selectedDiverseLotId, codigoRz, codigoMl);
      await refreshLotsList(state.selectedDiverseLotId);
      schedulePrimaryInputFocus(["#diverseScanForm input[name='codigoMl']"]);
      return;
    }
    if (state.labelOptions.suggestPrice && !shouldReviewProductBeforePrint()) {
      if (preview.status === "preview") {
        const product = preview.product || {};
        const suggestedPrice = suggestionPriceValue(suggestedLotItem) || await findNoSheetSuggestedPriceForProduct(product);
        valorUnitOverride = await askPriceSuggestion({ codigoMl, product, suggestedPrice });
        if (valorUnitOverride === null) return;
      }
    }

    const response = await createDiverseItem({ codigoMl, codigoRz, valorUnitOverride, quantidade, allowDuplicate: preview.status === "preview_existing" });
    input.value = "";
    renderDiverseLot(response.lot);
    const parent = response.parent?.lot?.nomeArquivo ? ` Pai: ${response.parent.lot.nomeArquivo}.` : "";
    await refreshLotsList(response.lot.id);
    await showDiverseBlingSyncStatus(response, diverseScanStatusMessage(response, codigoRz, parent));
    if (state.labelOptions.autoPrint) await printProductLabel(response.product, { lotId: response.lot.id, autoPrint: true, meta: labelMeta() });
    schedulePrimaryInputFocus(["#diverseScanForm input[name='codigoMl']"]);
  } catch (error) {
    if (error.code === "manual_required" || error.status === 404) {
      try {
        const manualProduct = await promptManualProduct(codigoMl, undefined, await findManualProductInitialValues(codigoMl));
        if (!manualProduct) {
          input.select();
          return;
        }
        let targetCodigoMl = codigoMl;
        let targetManualProduct = manualProduct;
        const existingByDescription = findExistingDiverseProductByDescription(manualProduct.descricao);
        if (existingByDescription) {
          const action = await askProductAlreadyRegistered(existingByDescription, { sameCode: false, quantidade: manualProduct.quantidade });
          if (!action) {
            input.select();
            return;
          }
          if (action === "use_existing") {
            if (diverseProductBelongsToRz(state.selectedDiverseLot, existingByDescription, codigoRz)) {
              input.value = "";
              await addDiverseQuantity(state.selectedDiverseLotId, codigoRz, existingByDescription.codigoMl);
              await refreshLotsList(state.selectedDiverseLotId);
              schedulePrimaryInputFocus(["#diverseScanForm input[name='codigoMl']"]);
              return;
            }
            targetCodigoMl = existingByDescription.codigoMl;
            targetManualProduct = null;
          }
        }
        const response = await createDiverseItem({ codigoMl: targetCodigoMl, codigoRz, manualProduct: targetManualProduct, quantidade: manualProduct.quantidade, allowDuplicate: !targetManualProduct });
        input.value = "";
        renderDiverseLot(response.lot);
        await refreshLotsList(response.lot.id);
        await showDiverseBlingSyncStatus(response, `SKU ${response.product.sku} gerado e enviado para sugestao do banco historico.`);
        if (state.labelOptions.autoPrint) await printProductLabel(response.product, { lotId: response.lot.id, autoPrint: true, meta: labelMeta(), skipReview: true });
        schedulePrimaryInputFocus(["#diverseScanForm input[name='codigoMl']"]);
        return;
      } catch (manualError) {
        $("#diverseScanMessage").style.color = "";
        $("#diverseScanMessage").textContent = manualError.message;
        input.select();
        return;
      }
    }
    $("#diverseScanMessage").style.color = "";
    $("#diverseScanMessage").textContent = error.message;
    input.select();
  } finally {
    button.disabled = false;
  }
}

async function loadNoSheetSuggestionMatches(query, lotId = state.selectedDiverseLotId) {
  if (!lotId) return [];
  const response = await api(`/api/lots/${encodeURIComponent(lotId)}/no-sheet-suggestions?q=${encodeURIComponent(query)}`);
  return response.suggestions || [];
}

function renderManualDescriptionSuggestions(suggestions) {
  const menu = $("#manualProductDescriptionSuggestions");
  if (Date.now() < Number(state.manualSuggestionSuppressUntil || 0)) {
    hideManualDescriptionSuggestions();
    return;
  }
  if (!menu || !suggestions.length) {
    hideManualDescriptionSuggestions();
    return;
  }
  menu.innerHTML = `
    <div class="suggestion-menu-header">
      <strong>Sugestoes da lista</strong>
      <button type="button" data-manual-description-suggestion-close aria-label="Fechar sugestoes">X</button>
    </div>
    ${suggestions.map((suggestion, index) => `
      <div role="button" tabindex="0" data-manual-description-suggestion="${index}" data-suggested-price="${escapeHtml(manualSuggestionPriceText(suggestion))}" data-suggested-quantity="${escapeHtml(manualSuggestionQuantityText(suggestion))}">
        <strong>${escapeHtml(suggestion.descricao)}</strong>
        <span>${suggestion.source === "lista_lote" ? "Lista do lote" : `Historico ${suggestion.codigoMl || ""}`}${suggestionPriceValue(suggestion) > 0 ? ` · Preco sugerido ${money(suggestionPriceValue(suggestion))}` : " · Sem preco sugerido"}${manualSuggestionQuantityValue(suggestion) > 1 ? ` · Qtd ${manualSuggestionQuantityValue(suggestion)}` : ""}</span>
      </div>
    `).join("")}
  `;
  menu._suggestions = suggestions;
  menu.style.display = "";
  menu.classList.remove("hidden");
}

function hideManualDescriptionSuggestions() {
  const menu = $("#manualProductDescriptionSuggestions");
  if (!menu) return;
  menu.classList.add("hidden");
  menu.style.display = "none";
  menu.innerHTML = "";
  menu._suggestions = [];
}

function suggestionPriceValue(suggestion) {
  return parseMoneyInput(manualSuggestionPriceText(suggestion));
}

function normalizePriceDisplaySettings(settings = {}) {
  const defaults = defaultPriceDisplaySettings();
  const discountPercent = Number(settings.discountPercent ?? settings.discount_percent ?? defaults.discountPercent);
  const labelNameMaxFontSize = Number(settings.labelNameMaxFontSize ?? settings.label_name_max_font_size ?? defaults.labelNameMaxFontSize);
  return {
    enabled: Boolean(settings.enabled),
    discountPercent: Number.isFinite(discountPercent) ? Math.min(95, Math.max(0, discountPercent)) : defaults.discountPercent,
    discountLabel: String(settings.discountLabel || defaults.discountLabel).trim() || defaults.discountLabel,
    regularLabel: String(settings.regularLabel || defaults.regularLabel).trim() || defaults.regularLabel,
    labelNameMaxFontSize: Number.isFinite(labelNameMaxFontSize)
      ? Math.min(72, Math.max(8, Math.round(labelNameMaxFontSize * 10) / 10))
      : defaults.labelNameMaxFontSize
  };
}

function manualSuggestionPriceText(suggestion) {
  return suggestion?.valorUnit ?? suggestion?.valor_unit ?? suggestion?.preco ?? suggestion?.precoSugerido ?? suggestion?.preco_sugerido ?? suggestion?.valorSugerido ?? suggestion?.valor_sugerido ?? suggestion?.price ?? suggestion?.valor ?? "";
}

function manualSuggestionQuantityText(suggestion) {
  return suggestion?.quantidade ?? suggestion?.qtd ?? suggestion?.qty ?? suggestion?.quantity ?? suggestion?.qtdEsperada ?? suggestion?.qtd_esperada ?? suggestion?.qtdTotal ?? suggestion?.qtd_total ?? "";
}

function manualSuggestionQuantityValue(suggestion) {
  const raw = manualSuggestionQuantityText(suggestion);
  if (raw === undefined || raw === null || raw === "") return 1;
  const quantity = Number.parseInt(String(raw).replace(/\D/g, ""), 10);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
}

function diverseProductBelongsToRz(lot, product, codigoRz) {
  return Boolean(product?.id && (lot?.items || []).some((item) =>
    (item.productId || item.product?.id) === product.id && normalizeCode(item.codigoRz) === normalizeCode(codigoRz)
  ));
}

function findExistingDiverseProductByDescription(description) {
  const key = normalizeSearchText(description);
  if (!key) return null;
  return (state.selectedDiverseLot?.products || []).find((product) => normalizeSearchText(product.descricao) === key) || null;
}

function askProductAlreadyRegistered(product = {}, { sameCode = false } = {}) {
  return openDecisionModal({
    title: "SKU ja cadastrado",
    rows: [
      ["Produto vigente", product.descricao || "-"],
      ["SKU vigente", product.sku || "-"],
      ["Codigo ML vigente", product.codigoMl || "-"]
    ],
    actions: [
      { id: "use", label: sameCode ? "Conferir unidade" : "Usar SKU existente", primary: true, value: "use_existing" },
      sameCode
        ? { id: "cancel", label: "Cancelar", value: null }
        : { id: "new", label: "Novo cadastro", value: "new_registration" }
    ],
    onSubmit: (action) => action
  });
}

async function findNoSheetSuggestedPriceForProduct(product = {}) {
  const matchedSuggestion = await findNoSheetSuggestionForProduct(product);
  const price = suggestionPriceValue(matchedSuggestion);
  return Number.isFinite(price) && price > 0 ? price : null;
}

async function findNoSheetSuggestionForProduct(product = {}) {
  const descricao = String(product.descricao || "").trim();
  if (!descricao) return null;
  const localSuggestion = findNoSheetSuggestionByDescription(descricao);
  if (localSuggestion) return localSuggestion;

  const matches = await loadNoSheetSuggestionMatches(descricao).catch(() => []);
  const key = normalizeSearchText(descricao);
  const matchedSuggestion = matches.find((suggestion) => normalizeSearchText(suggestion.descricao) === key)
    || matches.find((suggestion) => suggestion.source === "lista_lote" && suggestionPriceValue(suggestion) > 0)
    || matches.find((suggestion) => suggestionPriceValue(suggestion) > 0);
  return matchedSuggestion || null;
}

function findNoSheetSuggestionByDescription(description, lotId = state.selectedDiverseLotId) {
  const key = normalizeSearchText(description);
  if (!key || state.selectedDiverseLot?.id !== lotId) return null;
  return (state.selectedDiverseLot?.noSheetSuggestions || []).find((suggestion) => normalizeSearchText(suggestion.descricao) === key) || null;
}

async function uploadNoSheetSuggestions(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const lotId = form.dataset.lotId || state.selectedDiverseLotId;
  if (!lotId) return;
  const status = form.closest(".no-sheet-suggestion-panel")?.querySelector("[data-no-sheet-suggestion-status]") || $("#noSheetSuggestionUploadStatus");
  if (status) status.style.color = "";
  const response = await uploadNoSheetSuggestionsFromForm(form, status, lotId);
  if (!response?.lot) return;
  if (state.previewLotId === lotId) renderLotPreview(response.lot);
  else if (state.selectedLotId === lotId && state.selectedDiverseLotId !== lotId) renderLotDetail(response.lot);
  bindNoSheetSuggestionUploadForms();
}

async function uploadNoSheetSuggestionsFromForm(form, status, lotId) {
  const file = form.querySelector("input[type='file']")?.files?.[0];
  if (!file) {
    if (status) status.textContent = "Selecione um arquivo.";
    return;
  }
  if (status) status.textContent = "Enviando...";
  try {
    const body = new FormData();
    body.append("file", file);
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/no-sheet-suggestions`, {
      method: "POST",
      body
    });
    state.selectedDiverseLot = response.lot;
    form.reset();
    if (!response.suggestions.length) {
      if (status) {
        status.style.color = "#b42318";
        status.textContent = "Nenhuma sugestao valida encontrada. Use uma planilha com as colunas Produto e Preco.";
      }
      return null;
    }
    if (status) {
      status.style.color = "#0f766e";
      const pricedCount = response.suggestions.filter((suggestion) => suggestionPriceValue(suggestion) > 0).length;
      status.textContent = `Lista ativa: ${response.suggestions.length} sugestao${response.suggestions.length === 1 ? "" : "es"} carregada${response.suggestions.length === 1 ? "" : "s"} (${pricedCount} com preco).`;
    }
    if (state.selectedDiverseLotId === lotId) renderDiverseLot(response.lot);
    await refreshLotsList(lotId);
    return response;
  } catch (error) {
    if (status) {
      status.style.color = "#b42318";
      status.textContent = error.message;
    }
  }
}

function bindNoSheetSuggestionUploadForms(root = document) {
  if (!root) return;
  root.querySelectorAll(".no-sheet-suggestion-upload-form").forEach((form) => {
    if (form.dataset.bound === "true") return;
    form.dataset.bound = "true";
    form.addEventListener("submit", uploadNoSheetSuggestions);
  });
}

async function showDiverseBlingSyncStatus(response, baseMessage) {
  const message = $("#diverseScanMessage");
  try {
    if (response.bling?.queued) {
      message.style.color = "#0f766e";
      message.textContent = `${baseMessage} Bling sincronizando em segundo plano.`;
      return;
    }
    if (response.bling?.ok === false) throw new Error(response.bling.error || "Erro ao sincronizar produto.");
    const bling = response.bling || await syncDiverseProductToBling(response.lot.id, response.product.id);
    if (bling.lot) {
      state.selectedDiverseLot = bling.lot;
      renderDiverseLot(bling.lot);
    }
    message.style.color = "#0f766e";
    message.textContent = `${baseMessage} ${blingProductSyncMessage(bling)}`;
  } catch (error) {
    message.style.color = "";
    message.textContent = `${baseMessage} Produto nao criado no Bling: ${error.message}`;
  }
}

function syncDiverseProductToBling(lotId, productId) {
  return api(`/api/lots/${encodeURIComponent(lotId)}/products/${encodeURIComponent(productId)}/bling/sync`, {
    method: "POST"
  });
}

function blingProductSyncMessage(result) {
  const item = (result.results || [])[0];
  if (item?.status === "entered") return `Produto sincronizado e saldo lancado no deposito ${result.deposito?.descricao || "Geral"}.`;
  if (item?.status === "created") return "Produto criado no Bling.";
  if (item?.status === "updated") return "Produto atualizado no Bling.";
  return "Produto sincronizado no Bling.";
}

async function dismissBlingProductAlert(productId, { lotId = state.selectedLotId, render = null } = {}) {
  if (!productId || !lotId) return;
  const response = await api(`/api/lots/${encodeURIComponent(lotId)}/products/${encodeURIComponent(productId)}/bling-alert/dismiss`, {
    method: "POST"
  });
  if (!response.lot) return;
  if (state.selectedLotId === lotId) state.selectedLot = response.lot;
  if (state.selectedDiverseLotId === lotId) state.selectedDiverseLot = response.lot;
  if (render) render(response.lot);
  else if (state.selectedRz) renderPallet(response.lot, state.selectedRz);
  else renderLotDetail(response.lot);
}

async function previewDiverseItem(codigoMl, codigoRz) {
  return api(`/api/lots/${encodeURIComponent(state.selectedDiverseLotId)}/diverse-items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ codigoMl, codigoRz, preview: true })
  });
}

async function createDiverseItem({ codigoMl, codigoRz, manualProduct, valorUnitOverride, quantidade, allowDuplicate = false }) {
  return api(`/api/lots/${encodeURIComponent(state.selectedDiverseLotId)}/diverse-items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ codigoMl, codigoRz, manualProduct, valorUnitOverride, quantidade, allowDuplicate })
  });
}

function promptManualProduct(codigoMl, focusSelector, initialValues = {}, options = {}) {
  return askManualProduct(codigoMl, focusSelector, initialValues, options);
}

async function findManualProductInitialValues(codigoMl) {
  const normalized = normalizeCodigoMl(codigoMl);
  if (!normalized) return {};
  try {
    const response = await api(`/api/search?q=${encodeURIComponent(normalized)}`);
    const results = response.results || [];
    const exact = results.find((product) => normalizeCodigoMl(product.codigoMl) === normalized)
      || results.find((product) => normalizeCodigoMl(product.ean) === normalized)
      || results.find((product) => normalizeCodigoMl(product.sku) === normalized)
      || results[0];
    return exact ? manualProductFromSearchResult(exact) : {};
  } catch {
    return {};
  }
}

function parseMoneyInput(value) {
  return Number(normalizeMoneyText(value));
}

function normalizeMoneyText(value) {
  const clean = String(value || "").trim().replace(/[^\d,.-]/g, "");
  if (clean.includes(",") && clean.includes(".")) {
    return clean.lastIndexOf(",") > clean.lastIndexOf(".")
      ? clean.replace(/\./g, "").replace(",", ".")
      : clean.replace(/,/g, "");
  }
  if (clean.includes(",")) return clean.replace(",", ".");
  if (!clean.includes(".")) return clean;
  const parts = clean.split(".");
  if (parts.length === 2 && parts[1].length === 3 && parts[0].length > 3) return clean;
  if (parts.length > 1 && parts.slice(1).every((part) => part.length === 3)) return clean.replace(/\./g, "");
  return clean;
}

function askPriceSuggestion({ codigoMl, product, suggestedPrice = null }) {
  const defaultPrice = Number.isFinite(Number(suggestedPrice)) && Number(suggestedPrice) > 0
    ? Number(suggestedPrice)
    : Number(product.valorUnit || 0);
  const rows = [
    ["Codigo ML", codigoMl],
    ["Produto", product.descricao || "Descricao nao encontrada"],
    ["Preco atual do banco", money(product.valorUnit)]
  ];
  if (Number.isFinite(Number(suggestedPrice)) && Number(suggestedPrice) > 0) {
    rows.push(["Preco sugerido da lista", money(suggestedPrice)]);
  }
  return openDecisionModal({
    title: "Conferir preco",
    rows,
    fields: [{ name: "valorUnit", label: "Novo preco para este lote/usuario", value: String(defaultPrice || "").replace(".", ","), hidden: true }],
    actions: [
      { id: "no", label: "Nao alterar", primary: true, value: { changed: false } },
      { id: "yes", label: "Alterar preco", value: { changed: true }, showFields: ["valorUnit"] },
      { id: "cancel", label: "Cancelar", value: null }
    ],
    onSubmit: (action, values) => {
      if (action === null) return null;
      if (!action.changed) return undefined;
      const price = parseMoneyInput(values.valorUnit);
      if (!Number.isFinite(price) || price <= 0) throw new Error("Preco informado invalido.");
      return price;
    }
  });
}

function askManualProduct(codigoMl, focusSelector, initialValues = {}, options = {}) {
  return openManualProductModal(codigoMl, focusSelector, initialValues, options);
}

// Cadastro manual de TV: o operador digita o preco da internet e marca para somar 10%.
const TV_MARKUP_PERCENT = 10;
const TV_MARKUP_STORAGE_KEY = "etiquefacil.tvMarkup10";

function applyTvMarkup(price, enabled) {
  if (!enabled || !Number.isFinite(price) || price <= 0) return price;
  return Math.round(price * (100 + TV_MARKUP_PERCENT)) / 100;
}

function openManualProductModal(codigoMl, focusSelector = "#diverseScanForm input[name='codigoMl']", initialValues = {}, options = {}) {
  return new Promise((resolve) => {
    const lotId = options.lotId ?? state.selectedDiverseLotId;
    const includeLogisticsFields = options.includeLogisticsFields === true;
    const modal = $("#manualProductModal");
    const form = $("#manualProductForm");
    const code = $("#manualProductCode");
    const description = $("#manualProductDescription");
    const price = $("#manualProductPrice");
    const tvMarkup = $("#manualProductTvMarkup");
    const tvMarkupPreview = $("#manualProductTvMarkupPreview");
    const ean = $("#manualProductEan");
    const logisticsFieldsWrap = $("#manualProductLogisticsFields");
    const link = $("#manualProductLink");
    const photo = $("#manualProductPhoto");
    const descriptionSuggestions = $("#manualProductDescriptionSuggestions");
    const error = $("#manualProductError");
    const cancel = $("#manualProductCancel");
    const ncmOptions = normalizeConferenceSettings(state.conferenceSettings).ncmByCategory;
    const ncmListId = `manualProductNcmList-${Date.now()}`;
    let selectedSuggestedQuantity = manualSuggestionQuantityValue(initialValues);

    const showBoxDimensions = includeLogisticsFields || isConferenceFieldEnabled("boxDimensions");
    const showWeight = includeLogisticsFields || isConferenceFieldEnabled("weight");
    logisticsFieldsWrap.innerHTML = `
          ${isConferenceFieldEnabled("category") ? `<label>Categoria
            <input id="manualProductCategoria" name="categoria" list="${escapeHtml(ncmListId)}Categories" placeholder="${isConferenceFieldRequired("category") ? "Obrigatorio" : "Opcional"}" />
            <datalist id="${escapeHtml(ncmListId)}Categories">
              ${ncmOptions.map((row) => `<option value="${escapeHtml(row.category)}">${escapeHtml(row.ncm)}</option>`).join("")}
            </datalist>
          </label>` : ""}
          ${isConferenceFieldEnabled("subcategory") ? `<label>Subcategoria
            <input id="manualProductSubcategoria" name="subcategoria" placeholder="${isConferenceFieldRequired("subcategory") ? "Obrigatorio" : "Opcional"}" />
          </label>` : ""}
          ${isConferenceFieldEnabled("ncm") ? `<label>NCM
            <input id="manualProductNcm" name="ncm" inputmode="numeric" maxlength="8" list="${escapeHtml(ncmListId)}" placeholder="${isConferenceFieldRequired("ncm") ? "Obrigatorio" : "Opcional"}" />
            <datalist id="${escapeHtml(ncmListId)}">
              ${ncmOptions.map((row) => `<option value="${escapeHtml(row.ncm)}">${escapeHtml(row.category)}</option>`).join("")}
            </datalist>
          </label>` : ""}
          ${isConferenceFieldEnabled("expirationDate") ? `<label>Validade
            <input id="manualProductDataValidade" name="dataValidade" type="date" placeholder="${isConferenceFieldRequired("expirationDate") ? "Obrigatorio" : "Opcional"}" />
          </label>` : ""}
          ${showBoxDimensions
      ? `
          <label>Altura caixa (cm)
            <input id="manualProductAlturaCaixa" name="alturaCaixa" inputmode="decimal" placeholder="${isConferenceFieldRequired("boxDimensions") ? "Obrigatorio" : "Opcional"}" />
          </label>
          <label>Largura caixa (cm)
            <input id="manualProductLarguraCaixa" name="larguraCaixa" inputmode="decimal" placeholder="${isConferenceFieldRequired("boxDimensions") ? "Obrigatorio" : "Opcional"}" />
          </label>
          <label>Comprimento caixa (cm)
            <input id="manualProductComprimentoCaixa" name="comprimentoCaixa" inputmode="decimal" placeholder="${isConferenceFieldRequired("boxDimensions") ? "Obrigatorio" : "Opcional"}" />
          </label>
        `
      : ""}
          ${showWeight
      ? `
          <label>Peso caixa (kg)
            <input id="manualProductPesoCaixa" name="pesoCaixa" inputmode="decimal" placeholder="${isConferenceFieldRequired("weight") ? "Obrigatorio" : "Opcional"}" />
          </label>
        `
      : ""}
          ${isConferenceFieldEnabled("stockLocation") ? `<label>Localizacao no estoque
            <input id="manualProductLocalizacaoEstoque" name="localizacaoEstoque" placeholder="${isConferenceFieldRequired("stockLocation") ? "Obrigatorio" : "Opcional"}" />
          </label>
          ` : ""}
        `;
    const alturaCaixa = $("#manualProductAlturaCaixa");
    const larguraCaixa = $("#manualProductLarguraCaixa");
    const comprimentoCaixa = $("#manualProductComprimentoCaixa");
    const pesoCaixa = $("#manualProductPesoCaixa");
    const localizacaoEstoque = $("#manualProductLocalizacaoEstoque");
    const categoria = $("#manualProductCategoria");
    const subcategoria = $("#manualProductSubcategoria");
    const ncm = $("#manualProductNcm");
    const dataValidade = $("#manualProductDataValidade");
    ean.closest("label")?.classList.toggle("hidden", !isConferenceFieldEnabled("ean"));
    link.closest("label")?.classList.toggle("hidden", !isConferenceFieldEnabled("link"));
    photo.closest("label")?.classList.toggle("hidden", !isConferenceFieldEnabled("photo"));

    const cleanup = () => {
      modal.classList.add("hidden");
      logisticsFieldsWrap.innerHTML = "";
      form.onsubmit = null;
      description.oninput = null;
      descriptionSuggestions.onmousedown = null;
      descriptionSuggestions.onpointerdown = null;
      descriptionSuggestions.onclick = null;
      descriptionSuggestions.onkeydown = null;
      ean.onkeydown = null;
      price.oninput = null;
      tvMarkup.onchange = null;
      tvMarkupPreview.classList.add("hidden");
      tvMarkupPreview.textContent = "";
      cancel.onclick = null;
      modal.onkeydown = null;
      hideManualDescriptionSuggestions();
      form.reset();
      error.textContent = "";
      setTimeout(() => $(focusSelector)?.focus(), 0);
    };

    code.textContent = codigoMl;
    form.reset();
    description.value = initialValues.descricao || "";
    price.value = initialValues.valorUnit ? String(initialValues.valorUnit).replace(".", ",") : "";
    ean.value = initialValues.ean || "";
    if (categoria) categoria.value = initialValues.categoria || "";
    if (subcategoria) subcategoria.value = initialValues.subcategoria || "";
    if (ncm) ncm.value = initialValues.ncm || ncmForCategory(initialValues.categoria);
    if (dataValidade) dataValidade.value = initialValues.dataValidade || "";
    if (alturaCaixa) alturaCaixa.value = initialValues.alturaCaixa || "";
    if (larguraCaixa) larguraCaixa.value = initialValues.larguraCaixa || "";
    if (comprimentoCaixa) comprimentoCaixa.value = initialValues.comprimentoCaixa || "";
    if (pesoCaixa) pesoCaixa.value = initialValues.pesoCaixa || "";
    if (localizacaoEstoque) localizacaoEstoque.value = initialValues.localizacaoEstoque || "";
    link.value = initialValues.link || "";
    photo.value = initialValues.foto || "";
    error.style.color = "";
    error.textContent = "";

    // Fica marcado neste computador de um cadastro para o outro; a previa mostra o preco que vai para o Bling/etiqueta.
    // Os 10% valem so para o preco digitado: preco sugerido (historico/lista) pode ja ter os 10% e entra como esta.
    let priceTyped = false;
    const updateTvMarkupPreview = () => {
      tvMarkupPreview.classList.toggle("hidden", !tvMarkup.checked);
      if (!tvMarkup.checked) return;
      const base = parseMoneyInput(price.value);
      if (!Number.isFinite(base) || base <= 0) {
        tvMarkupPreview.textContent = "Digite o preco da internet: o sistema soma 10% ao cadastrar.";
      } else if (priceTyped) {
        tvMarkupPreview.textContent = `Vai cadastrar ${money(applyTvMarkup(base, true))} (preco digitado + 10%).`;
      } else {
        tvMarkupPreview.textContent = `Preco sugerido entra sem os 10%: ${money(base)}. Para somar 10%, digite o preco da internet.`;
      }
    };
    tvMarkup.checked = localStorage.getItem(TV_MARKUP_STORAGE_KEY) === "true";
    tvMarkup.onchange = () => {
      localStorage.setItem(TV_MARKUP_STORAGE_KEY, String(tvMarkup.checked));
      updateTvMarkupPreview();
    };
    price.oninput = () => {
      priceTyped = true;
      updateTvMarkupPreview();
    };
    updateTvMarkupPreview();
    modal.classList.remove("hidden");

    description.oninput = () => {
      const query = description.value.trim();
      window.clearTimeout(state.noSheetSuggestionTimer);
      if (Date.now() < Number(state.manualSuggestionSuppressUntil || 0)) {
        hideManualDescriptionSuggestions();
        return;
      }
      if (query.length < 2) {
        hideManualDescriptionSuggestions();
        return;
      }
      state.noSheetSuggestionTimer = window.setTimeout(async () => {
        try {
          const suggestions = await loadNoSheetSuggestionMatches(query, lotId);
          if (Date.now() < Number(state.manualSuggestionSuppressUntil || 0)) return;
          if (description.value.trim() !== query) return;
          renderManualDescriptionSuggestions(suggestions);
        } catch {
          hideManualDescriptionSuggestions();
        }
      }, 220);
    };

    const fillSuggestedPriceFromDescription = async ({ showMessage = false } = {}) => {
      const descricao = description.value.trim();
      if (!descricao) return false;
      let matchedSuggestion = findNoSheetSuggestionByDescription(descricao, lotId);
      if (!matchedSuggestion) {
        const matches = await loadNoSheetSuggestionMatches(descricao, lotId).catch(() => []);
        const key = normalizeSearchText(descricao);
        matchedSuggestion = matches.find((suggestion) => normalizeSearchText(suggestion.descricao) === key) || null;
      }
      const matchedPrice = suggestionPriceValue(matchedSuggestion);
      if (!Number.isFinite(matchedPrice) || matchedPrice <= 0) return false;
      price.value = String(matchedPrice).replace(".", ",");
      priceTyped = false;
      updateTvMarkupPreview();
      if (showMessage) {
        error.style.color = "#0f766e";
        error.textContent = `Preco sugerido aplicado: ${money(matchedPrice)}.`;
      }
      return true;
    };

    const applySelectedDescriptionSuggestion = (button) => {
      if (!button) return;
      const suggestion = descriptionSuggestions._suggestions?.[Number(button.dataset.manualDescriptionSuggestion)];
      if (!suggestion) return;
      window.clearTimeout(state.noSheetSuggestionTimer);
      state.manualSuggestionSuppressUntil = Date.now() + 1200;
      description.value = suggestion.descricao || "";
      selectedSuggestedQuantity = manualSuggestionQuantityValue(suggestion);
      const lotSuggestion = findNoSheetSuggestionByDescription(description.value, lotId);
      const suggestedPrice = parseMoneyInput(button.dataset.suggestedPrice || manualSuggestionPriceText(suggestion) || manualSuggestionPriceText(lotSuggestion));
      if (Number.isFinite(suggestedPrice) && suggestedPrice > 0) {
        price.value = String(suggestedPrice).replace(".", ",");
        priceTyped = false;
        updateTvMarkupPreview();
        error.style.color = "#0f766e";
        error.textContent = `Preco sugerido aplicado: ${money(suggestedPrice)}.`;
      } else {
        error.style.color = "";
        error.textContent = "Esta sugestao nao tem preco salvo. Suba novamente a lista com a coluna de preco.";
        fillSuggestedPriceFromDescription({ showMessage: true });
      }
      if (suggestion.source !== "lista_lote") {
        if (suggestion.ean) ean.value = suggestion.ean;
        if (categoria && suggestion.categoria) categoria.value = suggestion.categoria;
        if (subcategoria && suggestion.subcategoria) subcategoria.value = suggestion.subcategoria;
        if (ncm && !ncm.value && suggestion.categoria) ncm.value = ncmForCategory(suggestion.categoria);
        if (dataValidade && suggestion.dataValidade) dataValidade.value = suggestion.dataValidade;
        if (alturaCaixa && suggestion.alturaCaixa) alturaCaixa.value = suggestion.alturaCaixa;
        if (larguraCaixa && suggestion.larguraCaixa) larguraCaixa.value = suggestion.larguraCaixa;
        if (comprimentoCaixa && suggestion.comprimentoCaixa) comprimentoCaixa.value = suggestion.comprimentoCaixa;
        if (pesoCaixa && suggestion.pesoCaixa) pesoCaixa.value = suggestion.pesoCaixa;
        if (localizacaoEstoque && suggestion.localizacaoEstoque) localizacaoEstoque.value = suggestion.localizacaoEstoque;
        if (suggestion.link) link.value = suggestion.link;
        if (suggestion.foto) photo.value = suggestion.foto;
      }
      hideManualDescriptionSuggestions();
      if (price.value) price.focus();
    };

    const handleDescriptionSuggestionPick = (event) => {
      if (event.target.closest("[data-manual-description-suggestion-close]")) {
        event.preventDefault();
        event.stopPropagation();
        window.clearTimeout(state.noSheetSuggestionTimer);
        state.manualSuggestionSuppressUntil = Date.now() + 1200;
        hideManualDescriptionSuggestions();
        description.focus();
        return;
      }
      const button = event.target.closest("[data-manual-description-suggestion]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      applySelectedDescriptionSuggestion(button);
    };

    descriptionSuggestions.onmousedown = handleDescriptionSuggestionPick;
    descriptionSuggestions.onpointerdown = (event) => {
      if (event.pointerType === "mouse") return;
      handleDescriptionSuggestionPick(event);
    };
    descriptionSuggestions.onclick = handleDescriptionSuggestionPick;
    descriptionSuggestions.onkeydown = (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const button = event.target.closest("[data-manual-description-suggestion]");
      if (!button) return;
      event.preventDefault();
      applySelectedDescriptionSuggestion(button);
    };

    form.onsubmit = async (event) => {
      event.preventDefault();
      error.style.color = "";
      const descricao = description.value.trim();
      if (!price.value.trim()) await fillSuggestedPriceFromDescription();
      const basePrice = parseMoneyInput(price.value);
      const valorUnit = applyTvMarkup(basePrice, tvMarkup.checked && priceTyped);
      if (!descricao) {
        error.textContent = "Informe o nome/descricao do produto.";
        description.focus();
        return;
      }
      if (!Number.isFinite(basePrice) || basePrice <= 0) {
        error.textContent = "Informe um preco valido.";
        price.focus();
        return;
      }
      if (isConferenceFieldRequired("link") && requireTextField(link, "Informe o link do produto.", error)) return;
      if (isConferenceFieldRequired("photo") && requireTextField(photo, "Informe a URL/foto do produto.", error)) return;
      if (isConferenceFieldRequired("category") && requireTextField(categoria, "Informe a categoria.", error)) return;
      if (isConferenceFieldRequired("subcategory") && requireTextField(subcategoria, "Informe a subcategoria.", error)) return;
      if (isConferenceFieldRequired("ncm") && requireTextField(ncm, "Informe o NCM.", error)) return;
      if (isConferenceFieldRequired("expirationDate") && requireTextField(dataValidade, "Informe a validade.", error)) return;
      if (isConferenceFieldRequired("boxDimensions")) {
        if (requireTextField(alturaCaixa, "Informe a altura da caixa.", error)) return;
        if (requireTextField(larguraCaixa, "Informe a largura da caixa.", error)) return;
        if (requireTextField(comprimentoCaixa, "Informe o comprimento da caixa.", error)) return;
      }
      if (isConferenceFieldRequired("weight") && requireTextField(pesoCaixa, "Informe o peso da caixa.", error)) return;
      if (isConferenceFieldRequired("stockLocation") && requireTextField(localizacaoEstoque, "Informe a localizacao no estoque.", error)) return;
      if (isConferenceFieldRequired("ean") && requireTextField(ean, "Informe o EAN.", error)) return;
      if (selectedSuggestedQuantity <= 1) {
        selectedSuggestedQuantity = manualSuggestionQuantityValue(findNoSheetSuggestionByDescription(descricao, lotId));
      }
      const result = {
        descricao,
        valorUnit,
        quantidade: selectedSuggestedQuantity,
        categoria: categoria ? categoria.value.trim() : "",
        subcategoria: subcategoria ? subcategoria.value.trim() : "",
        ncm: ncm ? normalizeNcmText(ncm.value) : ncmForCategory(categoria?.value),
        dataValidade: dataValidade ? dataValidade.value.trim() : "",
        ean: isConferenceFieldEnabled("ean") ? ean.value.trim() : "",
        alturaCaixa: alturaCaixa ? alturaCaixa.value.trim() : "",
        larguraCaixa: larguraCaixa ? larguraCaixa.value.trim() : "",
        comprimentoCaixa: comprimentoCaixa ? comprimentoCaixa.value.trim() : "",
        pesoCaixa: pesoCaixa ? pesoCaixa.value.trim() : "",
        localizacaoEstoque: localizacaoEstoque ? localizacaoEstoque.value.trim() : "",
        link: isConferenceFieldEnabled("link") ? link.value.trim() : "",
        foto: isConferenceFieldEnabled("photo") ? photo.value.trim() : ""
      };
      cleanup();
      resolve(result);
    };

    cancel.onclick = () => {
      cleanup();
      resolve(null);
    };

    ean.onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        form.requestSubmit();
      }
    };

    categoria?.addEventListener("change", () => {
      if (!ncm) return;
      const mappedNcm = ncmForCategory(categoria.value);
      if (mappedNcm) ncm.value = mappedNcm;
    });
    categoria?.addEventListener("blur", () => {
      if (!ncm) return;
      const mappedNcm = ncmForCategory(categoria.value);
      if (mappedNcm) ncm.value = mappedNcm;
    });
    ncm?.addEventListener("input", () => {
      ncm.value = normalizeNcmText(ncm.value);
    });

    modal.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cleanup();
        resolve(null);
      }
    };

    setTimeout(() => description.focus(), 0);
  });
}

function openDecisionModal({ title, rows = [], fields = [], actions = [], onSubmit }) {
  return new Promise((resolve) => {
    const modal = $("#decisionModal");
    const titleEl = $("#decisionTitle");
    const bodyEl = $("#decisionBody");
    const fieldsEl = $("#decisionFields");
    const actionsEl = $("#decisionActions");
    let activeAction = actions.find((action) => action.primary) || actions[0];

    const cleanup = () => {
      modal.classList.add("hidden");
      modal.onkeydown = null;
      actionsEl.onclick = null;
      fieldsEl.oninput = null;
      titleEl.textContent = "";
      bodyEl.innerHTML = "";
      fieldsEl.innerHTML = "";
      actionsEl.innerHTML = "";
      setTimeout(() => $("#diverseScanForm input[name='codigoMl']")?.focus(), 0);
    };

    const submit = (action) => {
      try {
        const values = Object.fromEntries([...fieldsEl.querySelectorAll("input")].map((input) => [input.name, input.value]));
        const result = onSubmit ? onSubmit(action.value, values) : action.value;
        cleanup();
        resolve(result);
      } catch (error) {
        const message = fieldsEl.querySelector(".message") || document.createElement("p");
        message.className = "message";
        message.textContent = error.message;
        fieldsEl.appendChild(message);
      }
    };

    titleEl.textContent = title;
    bodyEl.innerHTML = rows
      .map(([label, value]) => `
        <div class="decision-body-row">
          <span>${escapeHtml(label)}</span>
          <strong>${escapeHtml(value)}</strong>
        </div>
      `)
      .join("");
    fieldsEl.innerHTML = fields
      .map((field) => `
        <label class="${field.hidden ? "hidden" : ""}" data-field-name="${escapeHtml(field.name)}">
          ${escapeHtml(field.label)}
          <input name="${escapeHtml(field.name)}" value="${escapeHtml(field.value || "")}" placeholder="${escapeHtml(field.placeholder || "")}" ${field.required ? "required" : ""} />
        </label>
      `)
      .join("");
    actionsEl.innerHTML = actions
      .map((action) => `<button type="button" class="${action.primary ? "" : "ghost"}" data-decision-action="${escapeHtml(action.id)}">${escapeHtml(action.label)}</button>`)
      .join("");

    const updateVisibleFields = () => {
      const visible = new Set(activeAction?.showFields || []);
      fields.forEach((field) => {
        const wrapper = [...fieldsEl.querySelectorAll("[data-field-name]")].find((item) => item.dataset.fieldName === field.name);
        wrapper?.classList.toggle("hidden", !visible.has(field.name) && field.hidden);
      });
    };

    actionsEl.onclick = (event) => {
      const button = event.target.closest("[data-decision-action]");
      if (!button) return;
      const action = actions.find((item) => item.id === button.dataset.decisionAction);
      if (!action) return;
      if (action.showFields && activeAction?.id !== action.id) {
        activeAction = action;
        updateVisibleFields();
        fieldsEl.querySelector(`[name="${action.showFields[0]}"]`)?.focus();
        return;
      }
      submit(action);
    };

    modal.onkeydown = (event) => {
      if (event.key === "Enter") {
        const target = event.target;
        if (target?.tagName === "INPUT") {
          const visibleRequired = [...fieldsEl.querySelectorAll("label:not(.hidden) input[required]")];
          const hasEmptyRequired = visibleRequired.some((input) => !String(input.value || "").trim());
          if (hasEmptyRequired) return;
        }
        event.preventDefault();
        submit(activeAction);
      }
      if (event.key === "Escape") {
        event.preventDefault();
        submit({ value: null });
      }
    };

    updateVisibleFields();
    modal.classList.remove("hidden");
    modal.focus();
    const firstVisibleInput = fieldsEl.querySelector("label:not(.hidden) input");
    const primaryButton = actionsEl.querySelector("[data-decision-action]");
    (firstVisibleInput || primaryButton)?.focus();
  });
}

async function createDiverseRz(event) {
  event.preventDefault();
  const codigoRz = await askPalletCode(state.selectedDiverseLot);
  if (!codigoRz) return;
  saveRzDisplayName(state.selectedDiverseLot?.id, codigoRz, codigoRz);
  setDiverseRz(codigoRz);
  await showRzQrLabel(state.selectedDiverseLot, codigoRz, codigoRz, { autoPrint: true });
  $("#diverseScanMessage").style.color = "#0f766e";
  $("#diverseScanMessage").textContent = `Pallet ${codigoRz} ativo e etiqueta enviada para impressao.`;
  $("#diverseScanForm input[name='codigoMl']").focus();
}

async function askPalletCode(lot) {
  if (lot?.sequentialPallets) {
    try {
      const { pallet } = await api(`/api/private-classes/lots/${encodeURIComponent(lot.id)}/pallets`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
      });
      lot.rzs ||= [];
      lot.rzs.push({ codigoRz: pallet.codigoRz, expected: 0, checked: 0 });
      return pallet.codigoRz;
    } catch (error) {
      alert(error.message);
      return null;
    }
  }
  return new Promise((resolve) => {
    const modal = $("#decisionModal");
    const titleEl = $("#decisionTitle");
    const bodyEl = $("#decisionBody");
    const fieldsEl = $("#decisionFields");
    const actionsEl = $("#decisionActions");

    const cleanup = () => {
      modal.classList.add("hidden");
      modal.onkeydown = null;
      titleEl.textContent = "";
      bodyEl.innerHTML = "";
      fieldsEl.innerHTML = "";
      actionsEl.innerHTML = "";
    };

    const submit = () => {
      const input = $("#palletCodeInput");
      const message = $("#palletCodeMessage");
      const code = normalizeCode(input?.value);
      if (!code) {
        message.textContent = "Bipe ou digite o codigo fisico da BAG.";
        input?.focus();
        return;
      }
      if ((lot?.rzs || []).some((rz) => normalizeCode(rz.codigoRz) === code)) {
        message.textContent = "Este Pallet ja existe neste lote.";
        input?.select();
        return;
      }
      cleanup();
      resolve(code);
    };

    titleEl.textContent = "Gerar Pallet";
    bodyEl.innerHTML = `
      <div class="decision-body-row">
        <span>Lote</span>
        <strong>${escapeHtml(lot?.nomeArquivo || "-")}</strong>
      </div>
      <form id="palletCodeForm" class="pallet-code-form">
        <label for="palletCodeInput">
          Campo para bipar ou digitar
          <input id="palletCodeInput" name="code" placeholder="Bipe/digite aqui o codigo fisico da BAG" autocomplete="off" required />
        </label>
        <p id="palletCodeMessage" class="message"></p>
        <div class="label-controls">
          <button type="submit">Gerar Pallet</button>
          <button type="button" class="ghost" id="palletCodeCancel">Cancelar</button>
        </div>
      </form>
    `;
    fieldsEl.innerHTML = "";
    actionsEl.innerHTML = "";
    $("#palletCodeForm").addEventListener("submit", (event) => {
      event.preventDefault();
      submit();
    });
    $("#palletCodeCancel").addEventListener("click", () => {
      cleanup();
      resolve(null);
    });
    modal.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cleanup();
        resolve(null);
      }
    };
    modal.classList.remove("hidden");
    modal.focus();
    setTimeout(() => $("#palletCodeInput")?.focus(), 0);
  });
}

function rzDisplayNameStorageKey(lotId, codigoRz) {
  return `etiquefacil.rzName.${lotId || ""}.${normalizeCode(codigoRz)}`;
}

function saveRzDisplayName(lotId, codigoRz, name) {
  if (!lotId || !codigoRz) return;
  localStorage.setItem(rzDisplayNameStorageKey(lotId, codigoRz), name || codigoRz);
}

function rzDisplayName(lotId, codigoRz) {
  return localStorage.getItem(rzDisplayNameStorageKey(lotId, codigoRz)) || codigoRz;
}

async function showRzQrLabel(lot, codigoRz, name = codigoRz, { autoPrint = false } = {}) {
  const value = `${window.location.origin}${lotRzPath(lot.id, codigoRz)}`;
  const qrSrc = await labelQrDataUrl(value);
  state.labelProduct = null;
  state.labelMeta = null;
  state.labelQuantity = 1;
  state.labelLargeQr = false;
  state.labelReturnFocusSelectors = currentLabelReturnFocusSelectors();
  state.labelPrintMarkup = `
    <section class="rz-qr-label">
      <img src="${qrSrc}" alt="QR Code do Pallet" />
      <strong>${escapeHtml(name || codigoRz)}</strong>
      <span>${escapeHtml(codigoRz)}</span>
    </section>
  `;
  $("#labelPreview").innerHTML = state.labelPrintMarkup;
  updateLabelFontControls();
  $("#labelPrintButton").textContent = "Imprimir Pallet";
  $("#labelModal").classList.remove("hidden");
  $("#labelModal").focus();
  if (autoPrint) setTimeout(printCurrentLabel, 180);
}

// ---- Pallet fechado (bipagem sem planilha) ----
// O servidor grava o fechamento e recusa bipagem no pallet fechado (409 PALLET_CLOSED). A tela guarda os
// fechamentos do lote so para mostrar o estado; quem manda e a trava do servidor.
function palletClosureKey(lotId, codigoRz) {
  return `${lotId}|${normalizeCode(codigoRz)}`;
}

function palletClosureFor(lotId, codigoRz) {
  if (!lotId || !codigoRz) return null;
  return (state.palletClosures || {})[palletClosureKey(lotId, codigoRz)] || null;
}

function setPalletClosure(lotId, codigoRz, closure) {
  state.palletClosures ||= {};
  const key = palletClosureKey(lotId, codigoRz);
  if (closure) state.palletClosures[key] = closure;
  else delete state.palletClosures[key];
}

async function loadPalletClosures(lotId) {
  try {
    const { closures = [], canReopen = false } = await api(`/api/lots/${encodeURIComponent(lotId)}/pallet-closures`);
    state.palletClosures = Object.fromEntries(Object.entries(state.palletClosures || {}).filter(([key]) => !key.startsWith(`${lotId}|`)));
    for (const closure of closures) setPalletClosure(lotId, closure.codigoRz, closure);
    state.canReopenPallet = Boolean(canReopen);
  } catch {
    // Sem a lista a tela so nao mostra o estado; a trava do servidor continua valendo.
    return;
  }
  if (state.selectedDiverseLotId === lotId) renderDiverseRzControls(state.selectedDiverseLot);
}

function notePalletClosed(closure) {
  if (!closure?.lotId || !closure?.codigoRz) return;
  setPalletClosure(closure.lotId, closure.codigoRz, closure);
  if (state.selectedDiverseLotId === closure.lotId) renderDiverseRzControls(state.selectedDiverseLot);
}

function palletClosureText(closure) {
  const when = closure?.closedAt
    ? new Date(closure.closedAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })
    : "";
  return `Fechado${when ? ` em ${when}` : ""}${closure?.closedByName ? ` por ${closure.closedByName}` : ""}`;
}

function palletReportUrl(lotId, codigoRz) {
  return `/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/closing-report.pdf?t=${Date.now()}`;
}

// Fecha o pallet ativo (grava no servidor) e abre o relatorio final para imprimir. Pallet ja fechado: so reimprime.
// A janela abre em branco no clique, antes do POST, para o navegador nao bloquear o pop-up.
async function finishDiversePallet() {
  const lot = state.selectedDiverseLot;
  const codigoRz = state.selectedDiverseRz;
  if (!lot || !codigoRz) return;
  const name = rzDisplayName(lot.id, codigoRz);
  const message = $("#diverseScanMessage");
  const alreadyClosed = Boolean(palletClosureFor(lot.id, codigoRz));
  if (!alreadyClosed && !confirm(`Finalizar o Pallet ${name}? Depois de fechado ele nao aceita mais bipagem.`)) return;

  const reportWindow = window.open("about:blank", "_blank");
  if (reportWindow) {
    reportWindow.document.write('<p style="font-family: Arial, sans-serif; padding: 16px;">Preparando relatorio...</p>');
    reportWindow.document.close();
  }
  const button = $("#finishDiversePalletButton");
  if (button) button.disabled = true;
  if (!alreadyClosed) {
    try {
      const { closure } = await api(`/api/lots/${encodeURIComponent(lot.id)}/rz/${encodeURIComponent(codigoRz)}/close`, { method: "POST" });
      setPalletClosure(lot.id, codigoRz, closure);
    } catch (error) {
      reportWindow?.close();
      message.style.color = "";
      message.textContent = error.message;
      renderDiverseRzControls(lot);
      return;
    }
  }

  const url = palletReportUrl(lot.id, codigoRz);
  let opened = false;
  if (reportWindow && !reportWindow.closed) {
    reportWindow.location.href = url;
    reportWindow.focus?.();
    opened = true;
  }
  renderDiverseRzControls(lot);
  const next = isNoSheetScanPanelMounted() ? "Pode fechar esta aba e gerar o proximo Pallet no lote." : "Bipe a proxima BAG em Gerar Pallet.";
  // Pop-up bloqueado: o link abre o mesmo relatorio com um clique direto.
  const reportLink = `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">Abrir relatorio do Pallet ${escapeHtml(name)}</a>`;
  const done = alreadyClosed ? "" : `Pallet ${escapeHtml(name)} fechado. `;
  message.style.color = "#0f766e";
  message.innerHTML = opened
    ? `${done}Relatorio aberto para impressao. ${alreadyClosed ? "" : next} ${reportLink}`
    : `${done}${reportLink} para imprimir. ${alreadyClosed ? "" : next}`;
}

// Mesma etiqueta com QR que sai ao gerar o Pallet (aberto ou fechado).
async function reprintDiversePalletLabel() {
  const lot = state.selectedDiverseLot;
  const codigoRz = state.selectedDiverseRz;
  if (!lot || !codigoRz) return;
  await showRzQrLabel(lot, codigoRz, rzDisplayName(lot.id, codigoRz), { autoPrint: true });
}

async function reopenDiversePallet() {
  const lot = state.selectedDiverseLot;
  const codigoRz = state.selectedDiverseRz;
  if (!lot || !codigoRz || !palletClosureFor(lot.id, codigoRz)) return;
  const name = rzDisplayName(lot.id, codigoRz);
  if (!confirm(`Reabrir o Pallet ${name}? Ele volta a aceitar bipagem.`)) return;
  const message = $("#diverseScanMessage");
  try {
    await api(`/api/lots/${encodeURIComponent(lot.id)}/rz/${encodeURIComponent(codigoRz)}/reopen`, { method: "POST" });
    setPalletClosure(lot.id, codigoRz, null);
    renderDiverseRzControls(lot);
    message.style.color = "#0f766e";
    message.textContent = `Pallet ${name} reaberto. Bipagem liberada.`;
    $("#diverseScanForm input[name='codigoMl']")?.focus();
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  }
}

function handleDiverseRzClick(event) {
  const button = event.target.closest("[data-diverse-rz]");
  if (!button) return;
  setDiverseRz(button.dataset.diverseRz);
  $("#diverseScanMessage").style.color = "#0f766e";
  $("#diverseScanMessage").textContent = `Pallet ${button.dataset.diverseRz} ativo.`;
  $("#diverseScanForm input[name='codigoMl']").focus();
}

function setDiverseRz(codigoRz) {
  state.selectedDiverseRz = normalizeCode(codigoRz);
  renderDiverseRzControls(state.selectedDiverseLot);
}

function renderDiverseLot(lot) {
  const previousDiverseLotId = state.selectedDiverseLotId;
  state.selectedDiverseLotId = lot.id;
  state.selectedDiverseLot = lot;
  ensureActiveDiverseSkuReservation(lot.id);
  const rzs = diverseRzs(lot);
  const activeBelongsToThisLot = previousDiverseLotId === lot.id || !previousDiverseLotId;
  if (state.selectedDiverseRz && !activeBelongsToThisLot && !rzs.some((rz) => rz.codigoRz === state.selectedDiverseRz)) state.selectedDiverseRz = null;
  if (!state.selectedDiverseRz) state.selectedDiverseRz = (rzs.find((rz) => !palletClosureFor(lot.id, rz.codigoRz)) || rzs[0])?.codigoRz || null;
  if (state.palletClosuresLotId !== lot.id) {
    state.palletClosuresLotId = lot.id;
    loadPalletClosures(lot.id);
  }
  mountDiversePanelForCurrentView();
  $("#diverseScanPanel").classList.remove("hidden");
  $("#diverseScanPanel").classList.toggle("class-lot-mode", Boolean(lot.classMode && state.user?.privateClassesAccess));
  $("#diverseLotTitle").textContent = `${lot.nomeArquivo} · proximo ${lot.prefixoSku}${String(lot.proximoSequencialSku).padStart(4, "0")}`;
  renderDiverseRzControls(lot);
  $("#diverseLabelOptions").innerHTML = diverseLabelOptionsMarkup();
  bindDiverseLabelOptions();
  $("#diverseItems").innerHTML = diverseItemsTable(lot);
  const suggestionUploadStatus = $("#diverseScanPanel [data-no-sheet-suggestion-status]") || $("#noSheetSuggestionUploadStatus");
  if (suggestionUploadStatus) {
    suggestionUploadStatus.textContent = noSheetSuggestionStatusText(lot);
    suggestionUploadStatus.classList.toggle("success", Number(lot.noSheetSuggestions?.length || 0) > 0);
  }
  bindNoSheetSuggestionUploadForms($("#diverseScanPanel"));
  bindDiverseQuantityControls(lot);
  schedulePrimaryInputFocus();
}

async function ensureActiveDiverseSkuReservation(lotId) {
  if (!lotId || state.skuReservationLots.has(lotId)) return;
  state.skuReservationLots.add(lotId);
  try {
    await api(`/api/lots/${encodeURIComponent(lotId)}/sku-reservations/ensure-active`, { method: "POST" });
  } catch (error) {
    state.skuReservationLots.delete(lotId);
    const message = $("#diverseScanMessage");
    if (message) message.textContent = `Nao foi possivel pre-reservar o proximo SKU: ${error.message}`;
  }
}

function bindDiverseQuantityControls(lot) {
  const panel = $("#diverseScanPanel");
  panel?.querySelectorAll("[data-diverse-add-ml]").forEach((button) => {
    button.addEventListener("click", () => addDiverseQuantity(lot.id, button.dataset.diverseRz, button.dataset.diverseAddMl, button));
  });
  panel?.querySelectorAll("[data-diverse-decrement-ml]").forEach((button) => {
    button.addEventListener("click", () => decrementDiverseQuantity(lot.id, button.dataset.diverseRz, button.dataset.diverseDecrementMl, button));
  });
}

async function addDiverseQuantity(lotId, codigoRz, codigoMl, button) {
  if (!lotId || !codigoRz || !codigoMl) return;
  try {
    if (button) button.disabled = true;
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl, autoStockEntry: true })
    });
    if (response.scan?.status && !["ok", "excedente"].includes(response.scan.status)) {
      const otherRz = response.scan.suggestedRzs?.[0]?.codigoRz;
      throw new Error(response.scan.status === "outro_rz"
        ? (otherRz ? `Este Codigo ML é do pallet ${otherRz}.` : "Este Codigo ML pertence a outro pallet.")
        : "Produto nao encontrado neste pallet.");
    }
    const refreshed = await api(`/api/lots/${encodeURIComponent(lotId)}`);
    const lot = refreshed.lot || response.lot;
    renderDiverseLot(lot);
    $("#diverseScanMessage").style.color = "#0f766e";
    $("#diverseScanMessage").textContent = response.bling?.queued
      ? "Bipagem registrada. Entrada no Bling sincronizando em segundo plano."
      : "Bipagem registrada e entrada lancada no Bling.";
    const item = (lot.items || []).find((candidate) => {
      const product = candidate.product || {};
      return candidate.codigoRz === codigoRz && (
        normalizeCodigoMl(product.codigoMl) === normalizeCodigoMl(codigoMl) ||
        normalizeCodigoMl(product.sku) === normalizeCodigoMl(codigoMl)
      );
    });
    if (item?.product) await printProductLabel(item.product, { lotId: lot.id, autoPrint: true, meta: labelMeta() });
  } catch (error) {
    if (button) button.disabled = false;
    $("#diverseScanMessage").style.color = "";
    $("#diverseScanMessage").textContent = error.message;
  }
}

async function decrementDiverseQuantity(lotId, codigoRz, codigoMl, button) {
  if (!lotId || !codigoRz || !codigoMl) return;
  const justificativa = requestDecrementJustification();
  if (!justificativa) return;

  try {
    if (button) button.disabled = true;
    const bling = await syncDiverseDecrementStockExit(lotId, codigoRz, codigoMl, justificativa);
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/scan/decrement`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl, justificativa })
    });
    renderDiverseLot(response.lot);
    $("#diverseScanMessage").style.color = "#0f766e";
    $("#diverseScanMessage").textContent = `Quantidade diminuida e saida lancada no Bling (${bling.deposito?.descricao || "Geral"}).`;
  } catch (error) {
    if (button) button.disabled = false;
    $("#diverseScanMessage").style.color = "";
    $("#diverseScanMessage").textContent = error.message;
  }
}

async function syncDiverseDecrementStockExit(lotId, codigoRz, codigoMl, justificativa) {
  return api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/stock-exit/sync-one`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ codigoMl, justificativa })
  });
}

function hideNoSheetPanel() {
  state.selectedDiverseLotId = null;
  state.selectedDiverseLot = null;
  state.selectedDiverseRz = null;
  $("#diverseScanPanel")?.classList.add("hidden");
  moveDiversePanelToHome();
  const message = $("#diverseLotMessage");
  if (message) message.textContent = "";
}

function mountDiversePanelForCurrentView() {
  const panel = $("#diverseScanPanel");
  const mount = $("#diversePanelMount");
  if (panel && mount && panel.parentElement !== mount) {
    mount.appendChild(panel);
  }
}

function moveDiversePanelToHome() {
  const panel = $("#diverseScanPanel");
  const message = $("#diverseLotMessage");
  if (panel && message && panel.parentElement !== message.parentElement) {
    message.insertAdjacentElement("afterend", panel);
  }
}

function isNoSheetLot(lot) {
  if (!lot) return false;
  if (Number(lot.custoMedioUnitario || 0) > 0 && Number(lot.percentualArremate || 0) === 0) return true;
  if ((lot.tipoCusto === "variable" || Number(lot.percentualCusto || 0) > 0) && Number(lot.percentualArremate || 0) === 0) return true;
  return Number(lot.percentualArremate || 0) === 0 && (lot.products || []).some((product) => product.origem === "lote_sem_planilha" || product.origem === "lote_sem_planilha_manual" || product.origem === "entrada_diversos");
}

function usesPalletProductionPage(lot, codigoRz) {
  const normalizedRz = normalizeCode(codigoRz);
  if (!normalizedRz) return isNoSheetLot(lot);
  const items = (lot?.items || []).filter((item) => normalizeCode(item.codigoRz) === normalizedRz);
  const hasImportedItems = items.some((item) =>
    item.tipoItem === "esperado" ||
    (item.tipoItem === "excedente_outro_rz" && Number(item.qtdEsperada) > 0)
  );
  if (hasImportedItems) return false;
  if (isNoSheetLot(lot)) return true;
  if (!items.length) return true;
  return items.some((item) => isNoSheetItem(item));
}

function renderDiverseRzControls(lot) {
  const active = state.selectedDiverseRz;
  const scanView = isNoSheetScanPanelMounted();
  $("#diverseRzForm")?.classList.toggle("hidden", scanView);
  $("#diverseRzList")?.classList.toggle("hidden", scanView);
  $("#diverseNextRz").textContent = "Bipe o codigo fisico da BAG";
  const closure = active ? palletClosureFor(lot?.id, active) : null;
  const canScan = Boolean(active) && !closure;
  $("#diverseActiveRz").textContent = active ? `${closure ? "Pallet fechado" : "Pallet ativo"}: ${active}` : "Nenhum Pallet ativo";
  $("#diverseScanForm input[name='codigoMl']").disabled = !canScan;
  $("#diverseScanForm button[type='submit']").disabled = !canScan;
  $("#generateCodigoMlButton").disabled = !canScan;
  const finishButton = $("#finishDiversePalletButton");
  if (finishButton) {
    finishButton.disabled = !active;
    finishButton.textContent = closure ? "Reimprimir relatorio" : "Finalizar pallet e imprimir relatorio";
  }
  $("#reopenDiversePalletButton")?.classList.toggle("hidden", !(closure && state.canReopenPallet));
  const reprintLabelButton = $("#reprintDiversePalletLabelButton");
  if (reprintLabelButton) reprintLabelButton.disabled = !active;
  const status = $("#diversePalletStatus");
  if (status) {
    status.innerHTML = !active
      ? `<span>Pallet em producao</span><strong>Nenhum Pallet ativo</strong>`
      : closure
        ? `<span>Pallet fechado · ${escapeHtml(palletClosureText(closure))}</span><strong>${escapeHtml(active)}</strong>`
        : `<span>Pallet em producao</span><strong>${escapeHtml(active)}</strong>`;
    status.classList.toggle("closed", Boolean(closure));
    status.classList.toggle("hidden", !scanView);
  }
  $("#diverseRzList").innerHTML = diverseRzsWithActive(lot)
    .map((rz) => `
      <button type="button" class="${rz.codigoRz === active ? "active" : ""}" data-diverse-rz="${escapeHtml(rz.codigoRz)}">
        ${escapeHtml(rzDisplayName(lot.id, rz.codigoRz))} <span>${rz.items}</span>${palletClosureFor(lot?.id, rz.codigoRz) ? " <small>fechado</small>" : ""}
      </button>
    `)
    .join("");
  refreshPrivateClasses($("#diverseScanPanel"), lot, active);
}

function isNoSheetScanPanelMounted() {
  const panel = $("#diverseScanPanel");
  const mount = $("#diversePanelMount");
  return Boolean(panel && mount && mount.contains(panel));
}

function diverseRzsWithActive(lot) {
  const rzs = diverseRzs(lot);
  const active = state.selectedDiverseRz;
  if (active && !rzs.some((rz) => rz.codigoRz === active)) {
    return [{ codigoRz: active, items: 0 }, ...rzs];
  }
  return rzs;
}

function diverseRzs(lot) {
  const byRz = new Map();
  for (const item of lot?.items || []) {
    if (!isDiversePanelItem(item)) continue;
    const current = byRz.get(item.codigoRz) || { codigoRz: item.codigoRz, items: 0 };
    current.items += Math.max(Number(item.qtdEsperada || 0), Number(item.qtdConferida || 0));
    byRz.set(item.codigoRz, current);
  }
  for (const pallet of lot?.classCounts?.pallets || []) {
    if (!byRz.has(pallet.codigoRz)) byRz.set(pallet.codigoRz, { codigoRz: pallet.codigoRz, items: 0 });
  }
  return [...byRz.values()].sort((a, b) => a.codigoRz.localeCompare(b.codigoRz, "pt-BR", { numeric: true }));
}

function defaultDiverseRz(lot) {
  const base = normalizeCode(lot?.nomeArquivo || lot?.prefixoSku || "RZ1").replace(/[^A-Z0-9]+/g, "");
  return base.slice(0, 24) || "RZ1";
}

function nextNoSheetRzCode(lot) {
  const lotCode = noSheetLotRzPrefix(lot);
  const operatorCode = noSheetOperatorRzCode();
  const base = `${lotCode}-${operatorCode}`;
  const usedSequences = new Set();

  for (const rz of diverseRzsWithActive(lot)) {
    const code = normalizeCode(rz.codigoRz);
    if (!code.startsWith(`${base}-`)) continue;
    const match = code.slice(base.length + 1).match(/^(\d+)$/);
    if (match) usedSequences.add(Number(match[1]));
  }

  let sequence = 1;
  while (usedSequences.has(sequence)) sequence += 1;
  return `${base}-${String(sequence).padStart(3, "0")}`;
}

function noSheetLotRzPrefix(lot) {
  const raw = normalizeCode(lot?.prefixoSku || lot?.nomeArquivo || "LOTE").replace(/[^A-Z0-9]+/g, "");
  return (raw || "LOTE").slice(0, 12);
}

function noSheetOperatorRzCode() {
  if (state.user?.operatorCode) return String(state.user.operatorCode).replace(/[^0-9A-Z]+/gi, "").toUpperCase();
  if (["operator", "account_admin"].includes(state.user?.role)) {
    const fallback = normalizeCode(state.user.email || state.user.name || state.user.id || "OP").replace(/[^A-Z0-9]+/g, "");
    return (fallback || "OP").slice(0, 8);
  }
  return "OWNER";
}

function generateRandomCodigoMlForNoSheet() {
  const input = $("#diverseScanForm input[name='codigoMl']");
  if (!input || !state.selectedDiverseLot || !state.selectedDiverseRz) return;
  input.value = randomNoSheetCodigoMl(state.selectedDiverseLot);
  input.focus();
  input.select();
  $("#diverseScanMessage").style.color = "#0f766e";
  $("#diverseScanMessage").textContent = "Codigo ML aleatorio gerado com referencia do lote e operadora.";
}

function randomNoSheetCodigoMl(lot) {
  const lotRef = noSheetLotRzPrefix(lot).slice(0, 4);
  const operatorRef = noSheetOperatorRzCode().slice(-4);
  const usedCodes = new Set((lot.items || []).map((item) => normalizeCodigoMl(item.product?.codigoMl)));
  let candidate = "";
  do {
    candidate = `ML${lotRef}${operatorRef}${randomCodeChunk(3)}`;
  } while (usedCodes.has(candidate));
  return candidate;
}

function randomCodeChunk(length) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return [...bytes].map((value) => alphabet[value % alphabet.length]).join("");
}

async function downloadDiverseRzBling(lotId, codigoRz) {
  const message = $("#diverseScanMessage");
  message.textContent = "";
  try {
    if (state.config.downloadMode === "browser") {
      window.location.href = `/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/bling`;
      message.style.color = "#0f766e";
      message.textContent = "Download do Pallet enviado para o navegador.";
      return;
    }

    const response = await sessionFetch(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/bling/save`, { method: "POST" });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || "Nao foi possivel gerar o arquivo Bling do Pallet.");
    }
    const payload = await response.json();
    message.style.color = "#0f766e";
    message.innerHTML = `Arquivo do Pallet salvo: <strong>${escapeHtml(payload.path)}</strong>`;
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  }
}

function diverseScanStatusMessage(response, codigoRz, parent) {
  if (response.movedFromRz) return `SKU ${response.product.sku} saiu da ${response.movedFromRz} da planilha e entrou no Pallet ${codigoRz}.`;
  if (response.status === "conferido_rz") return `Bipagem registrada no Pallet ${codigoRz}.`;
  if (response.status === "duplicado_rz") return `Quantidade somada no Pallet ${codigoRz}.`;
  if (response.status === "mesmo_sku_novo_rz") return `SKU ${response.product.sku} reutilizado no Pallet ${codigoRz}.`;
  if (response.status === "cadastro_manual") return `SKU ${response.product.sku} gerado e enviado para sugestao do banco historico.`;
  return `SKU ${response.product.sku} gerado no Pallet ${codigoRz}.${parent}`;
}

function diverseLabelOptionsMarkup() {
  return `
    <div class="diverse-label-options">
      <label class="check-option"><input id="diverseAutoPrintToggle" type="checkbox" ${state.labelOptions.autoPrint ? "checked" : ""} /> Imprimir ao bipar</label>
      <label class="check-option"><input id="diverseIncludePriceToggle" type="checkbox" ${state.labelOptions.includePrice ? "checked" : ""} /> Etiqueta com preco</label>
      ${labelClubPriceOptionMarkup("diverseIncludeClubPriceToggle")}
      ${autoCategoryOptionMarkup("diverseAutoCategoryToggle")}
      ${largeQrLabelOptionMarkup("diverseLargeQrLabelToggle")}
      <label class="check-option"><input id="diverseSuggestPriceToggle" type="checkbox" ${state.labelOptions.suggestPrice ? "checked" : ""} /> Sugerir preco antes de imprimir</label>
      <label class="check-option"><input id="diverseIncludeTextToggle" type="checkbox" ${state.labelOptions.includeText ? "checked" : ""} /> Texto na etiqueta</label>
      ${labelNameFontControlsMarkup()}
      <div id="diverseCustomTextRow" class="custom-text-row ${state.labelOptions.includeText ? "" : "hidden"}">
        <label>Texto que sera impresso abaixo do preco
          <input id="diverseCustomTextInput" maxlength="48" value="${escapeHtml(state.labelOptions.customText)}" placeholder="Ex: CONFERIDO - SEM TROCA" />
        </label>
        <strong>Ativo para as proximas etiquetas</strong>
      </div>
    </div>
  `;
}

function bindDiverseLabelOptions() {
  $("#diverseAutoPrintToggle").addEventListener("change", (event) => {
    state.labelOptions.autoPrint = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.autoPrint", String(state.labelOptions.autoPrint));
  });
  $("#diverseIncludePriceToggle")?.addEventListener("change", (event) => {
    state.labelOptions.includePrice = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.includePrice", String(state.labelOptions.includePrice));
  });
  bindClubPriceToggle("#diverseIncludeClubPriceToggle");
  bindAutoCategoryToggle("#diverseAutoCategoryToggle");
  bindLargeQrLabelToggle("#diverseLargeQrLabelToggle");
  $("#diverseSuggestPriceToggle")?.addEventListener("change", (event) => {
    state.labelOptions.suggestPrice = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.suggestPrice", String(state.labelOptions.suggestPrice));
  });
  $("#diverseIncludeTextToggle").addEventListener("change", (event) => {
    state.labelOptions.includeText = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.includeText", String(state.labelOptions.includeText));
    $("#diverseCustomTextRow").classList.toggle("hidden", !state.labelOptions.includeText);
    if (state.labelOptions.includeText) $("#diverseCustomTextInput").focus();
  });
  $("#diverseCustomTextInput").addEventListener("input", (event) => {
    state.labelOptions.customText = event.currentTarget.value;
    localStorage.setItem("etiquefacil.customText", state.labelOptions.customText);
  });
}

function labelClubPriceOptionMarkup(id = "includeClubPriceToggle") {
  const settings = normalizePriceDisplaySettings(state.priceDisplaySettings);
  if (!settings.enabled) return "";
  return `<label class="check-option"><input id="${escapeHtml(id)}" type="checkbox" ${state.labelOptions.includeClubPrice ? "checked" : ""} /> Etiqueta com preco clube</label>`;
}

function autoCategoryOptionMarkup(id = "autoCategoryToggle") {
  if (!isConferenceFieldEnabled("category")) return "";
  return `<label class="check-option" title="Preenche a categoria com a de outro lote da conta que tenha o mesmo Codigo ML ou a mesma descricao"><input id="${escapeHtml(id)}" type="checkbox" ${state.labelOptions.autoCategory ? "checked" : ""} /> Categoria automatica</label>`;
}

function bindAutoCategoryToggle(selector) {
  const toggle = $(selector);
  if (!toggle) return;
  toggle.addEventListener("change", (event) => {
    state.labelOptions.autoCategory = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.autoCategory", String(state.labelOptions.autoCategory));
  });
}

function largeQrLabelOptionMarkup(id = "largeQrLabelToggle") {
  if (!canUseLargeQrLabel()) return "";
  return `<label class="check-option"><input id="${escapeHtml(id)}" type="checkbox" ${state.labelOptions.largeQrLabel ? "checked" : ""} /> Etiqueta 100x150 QR</label>`;
}

function bindLargeQrLabelToggle(selector) {
  const toggle = $(selector);
  if (!toggle) return;
  toggle.addEventListener("change", (event) => {
    state.labelOptions.largeQrLabel = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.largeQrLabel", String(state.labelOptions.largeQrLabel));
  });
}

function bindClubPriceToggle(selector) {
  const toggle = $(selector);
  if (!toggle) return;
  toggle.addEventListener("change", (event) => {
    state.labelOptions.includeClubPrice = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.includeClubPrice", String(state.labelOptions.includeClubPrice));
  });
}

async function handleDiverseItemsClick(event) {
  const dismissAlertButton = event.target.closest("[data-dismiss-bling-alert]");
  if (dismissAlertButton) {
    await dismissBlingProductAlert(dismissAlertButton.dataset.dismissBlingAlert, {
      lotId: state.selectedDiverseLotId,
      render: renderDiverseLot
    });
    return;
  }

  const labelButton = event.target.closest("[data-diverse-label]");
  if (labelButton) {
    const product = findDiverseProduct(labelButton.dataset.diverseLabel);
    if (product) await printProductLabel(product, { lotId: state.selectedDiverseLotId, autoPrint: true, meta: labelMeta() });
    return;
  }

  const splitButton = event.target.closest("[data-diverse-split]");
  if (splitButton) {
    const item = findDiverseItem(splitButton.dataset.diverseSplit);
    if (item?.product) await splitLotProduct(item.product, item.codigoRz, { lotId: state.selectedDiverseLotId, messageSelector: "#diverseScanMessage", render: renderDiverseLot });
    return;
  }

  const editButton = event.target.closest("[data-diverse-edit]");
  if (editButton) {
    const product = findDiverseProduct(editButton.dataset.diverseEdit);
    if (product) await editDiverseProduct(product);
    return;
  }

  const deleteButton = event.target.closest("[data-diverse-delete]");
  if (deleteButton) {
    const item = findDiverseItem(deleteButton.dataset.diverseDelete);
    if (item?.product) await deleteDiverseProduct(item, deleteButton);
  }
}

function findDiverseItem(productId) {
  const lot = state.selectedDiverseLot;
  if (!lot?.items) return null;
  return lot.items.find((item) => item.product?.id === productId) || null;
}

function findDiverseProduct(productId) {
  return findDiverseItem(productId)?.product || null;
}

async function editDiverseProduct(product) {
  const edited = await openProductEditModal(product, { includeLogisticsFields: false });
  if (!edited) return;

  const message = $("#diverseScanMessage");
  message.textContent = "";
  try {
    const response = await api(`/api/lots/${encodeURIComponent(state.selectedDiverseLotId)}/products/${encodeURIComponent(product.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(edited)
    });
    renderDiverseLot(response.lot);
    await refreshLotsList(response.lot.id);
    if (response.product?.id) await printLabel(response.product.id, { reviewed: true });
    if (response.bling?.queued) {
      message.style.color = "#0f766e";
      message.textContent = "Produto atualizado no sistema. Bling sincronizando em segundo plano.";
    } else if (response.bling?.ok === false) {
      message.style.color = "";
      message.textContent = `Produto atualizado no sistema, mas nao foi atualizado no Bling: ${response.bling.error}`;
    } else {
      if (response.lot) {
        state.selectedDiverseLot = response.lot;
        renderDiverseLot(response.lot);
      }
      message.style.color = "#0f766e";
      message.textContent = `Produto atualizado no sistema e no Bling. ${blingProductSyncMessage(response.bling || {})}`;
    }
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  }
}

async function deleteDiverseProduct(item, button) {
  const product = item.product || {};
  const label = product.sku || product.codigoMl || product.descricao || "produto";
  if (!confirm(`Excluir definitivamente ${label} do Etiquefacil e do Bling?`)) return;

  const message = $("#diverseScanMessage");
  message.textContent = "";
  try {
    if (button) button.disabled = true;
    const response = await api(`/api/lots/${encodeURIComponent(state.selectedDiverseLotId)}/products/${encodeURIComponent(product.id)}`, {
      method: "DELETE"
    });
    renderDiverseLot(response.lot);
    await refreshLotsList(response.lot.id);
    $("#diverseScanMessage").style.color = "#0f766e";
    $("#diverseScanMessage").textContent = `Cadastro excluido do Etiquefacil. ${blingDeleteMessage(response.bling)}.`;
  } catch (error) {
    if (button) button.disabled = false;
    message.style.color = "";
    message.textContent = error.message;
  }
}

function openProductEditModal(product, options = {}) {
  return new Promise((resolve) => {
    const includeLogisticsFields = options.includeLogisticsFields !== false;
    const canEditSalePrice = canViewSalePrice();
    const canEditCost = canViewCost();
    const modal = $("#productEditModal");
    const form = $("#productEditForm");
    const code = $("#productEditCode");
    const sku = $("#productEditSku");
    const description = $("#productEditDescription");
    const price = $("#productEditPrice");
    const cost = $("#productEditCost");
    const ean = $("#productEditEan");
    const categoria = $("#productEditCategoria");
    const subcategoria = $("#productEditSubcategoria");
    const ncm = $("#productEditNcm");
    const dataValidade = $("#productEditDataValidade");
    const alturaCaixa = $("#productEditAlturaCaixa");
    const larguraCaixa = $("#productEditLarguraCaixa");
    const comprimentoCaixa = $("#productEditComprimentoCaixa");
    const pesoCaixa = $("#productEditPesoCaixa");
    const localizacaoEstoque = $("#productEditLocalizacaoEstoque");
    const link = $("#productEditLink");
    const photo = $("#productEditPhoto");
    const error = $("#productEditError");
    const cancel = $("#productEditCancel");
    const fieldVisibility = [
      [price, canEditSalePrice],
      [cost, canEditCost],
      [ean, isConferenceFieldEnabled("ean")],
      [categoria, isConferenceFieldEnabled("category")],
      [subcategoria, isConferenceFieldEnabled("subcategory")],
      [ncm, isConferenceFieldEnabled("ncm")],
      [dataValidade, isConferenceFieldEnabled("expirationDate")],
      [link, isConferenceFieldEnabled("link")],
      [photo, isConferenceFieldEnabled("photo")],
      [alturaCaixa, includeLogisticsFields && isConferenceFieldEnabled("boxDimensions")],
      [larguraCaixa, includeLogisticsFields && isConferenceFieldEnabled("boxDimensions")],
      [comprimentoCaixa, includeLogisticsFields && isConferenceFieldEnabled("boxDimensions")],
      [pesoCaixa, includeLogisticsFields && isConferenceFieldEnabled("weight")],
      [localizacaoEstoque, includeLogisticsFields && isConferenceFieldEnabled("stockLocation")]
    ];

    fieldVisibility.forEach(([input, visible]) => {
      input.closest("label")?.classList.toggle("hidden", !visible);
      input.disabled = !visible;
      if (input === cost) input.required = Boolean(visible);
      if (input === price) input.required = Boolean(visible);
    });

    const cleanup = () => {
      modal.classList.add("hidden");
      fieldVisibility.forEach(([input]) => {
        input.closest("label")?.classList.remove("hidden");
        input.disabled = false;
      });
      cost.required = true;
      price.required = true;
      form.onsubmit = null;
      cancel.onclick = null;
      modal.onkeydown = null;
      categoria.oninput = null;
      categoria.onchange = null;
      categoria.onblur = null;
      ncm.oninput = null;
      form.reset();
      error.textContent = "";
      setTimeout(() => $("#diverseScanForm input[name='codigoMl']")?.focus(), 0);
    };

    code.value = product.codigoMl || "";
    sku.textContent = product.sku || "";
    description.value = product.descricao || "";
    price.value = String(product.valorUnit || "").replace(".", ",");
    cost.value = String(product.precoCusto || "").replace(".", ",");
    ean.value = product.ean || "";
    categoria.innerHTML = renderNcmCategorySelectOptions(product.categoria);
    categoria.value = product.categoria || "";
    subcategoria.value = product.subcategoria || "";
    ncm.value = product.ncm || ncmForCategory(product.categoria);
    dataValidade.value = product.dataValidade || "";
    alturaCaixa.value = product.alturaCaixa || "";
    larguraCaixa.value = product.larguraCaixa || "";
    comprimentoCaixa.value = product.comprimentoCaixa || "";
    pesoCaixa.value = product.pesoCaixa || "";
    localizacaoEstoque.value = product.localizacaoEstoque || "";
    link.value = product.link || "";
    photo.value = product.foto || "";
    error.textContent = "";
    modal.classList.remove("hidden");

    form.onsubmit = (event) => {
      event.preventDefault();
      const valorUnit = canEditSalePrice ? parseMoneyInput(price.value) : Number(product.valorUnit || 0);
      const precoCusto = canEditCost ? parseMoneyInput(cost.value) : Number(product.precoCusto || 0);
      const codigoMl = normalizeCodigoMl(code.value);
      code.value = codigoMl;
      if (!codigoMl) {
        error.textContent = "Informe o Codigo ML do produto.";
        code.focus();
        return;
      }
      if (!description.value.trim()) {
        error.textContent = "Informe o nome/descricao do produto.";
        description.focus();
        return;
      }
      if (canEditSalePrice && (!Number.isFinite(valorUnit) || valorUnit <= 0)) {
        error.textContent = "Informe um preco valido.";
        price.focus();
        return;
      }
      if (canEditCost && (!Number.isFinite(precoCusto) || precoCusto < 0)) {
        error.textContent = "Informe um custo valido.";
        cost.focus();
        return;
      }
      if (isConferenceFieldRequired("category") && requireTextField(categoria, "Informe a categoria.", error)) return;
      if (isConferenceFieldRequired("subcategory") && requireTextField(subcategoria, "Informe a subcategoria.", error)) return;
      if (isConferenceFieldRequired("ncm") && requireTextField(ncm, "Informe o NCM.", error)) return;
      if (isConferenceFieldRequired("expirationDate") && requireTextField(dataValidade, "Informe a validade.", error)) return;
      if (isConferenceFieldRequired("link") && requireTextField(link, "Informe o link do produto.", error)) return;
      if (isConferenceFieldRequired("photo") && requireTextField(photo, "Informe a URL/foto do produto.", error)) return;
      if (includeLogisticsFields && isConferenceFieldRequired("boxDimensions")) {
        if (requireTextField(alturaCaixa, "Informe a altura da caixa.", error)) return;
        if (requireTextField(larguraCaixa, "Informe a largura da caixa.", error)) return;
        if (requireTextField(comprimentoCaixa, "Informe o comprimento da caixa.", error)) return;
      }
      if (includeLogisticsFields && isConferenceFieldRequired("weight") && requireTextField(pesoCaixa, "Informe o peso da caixa.", error)) return;
      if (includeLogisticsFields && isConferenceFieldRequired("stockLocation") && requireTextField(localizacaoEstoque, "Informe a localizacao no estoque.", error)) return;
      if (isConferenceFieldRequired("ean") && requireTextField(ean, "Informe o EAN.", error)) return;
      const selectedCategory = categoria.value.trim();
      const mappedNcm = ncmForCategory(selectedCategory);
      const categoryChanged = normalizeSearchText(selectedCategory) !== normalizeSearchText(product.categoria);
      const ncmValue = mappedNcm && categoryChanged ? mappedNcm : ncm.value || mappedNcm;
      const result = {
        codigoMl,
        descricao: description.value.trim(),
        valorUnit,
        ean: isConferenceFieldEnabled("ean") ? ean.value.trim() : product.ean || "",
        categoria: isConferenceFieldEnabled("category") ? selectedCategory : product.categoria || "",
        subcategoria: isConferenceFieldEnabled("subcategory") ? subcategoria.value.trim() : product.subcategoria || "",
        ncm: isConferenceFieldEnabled("ncm") ? normalizeNcmText(ncmValue) : product.ncm || mappedNcm || "",
        dataValidade: isConferenceFieldEnabled("expirationDate") ? dataValidade.value.trim() : product.dataValidade || "",
        alturaCaixa: includeLogisticsFields && isConferenceFieldEnabled("boxDimensions") ? alturaCaixa.value.trim() : product.alturaCaixa || "",
        larguraCaixa: includeLogisticsFields && isConferenceFieldEnabled("boxDimensions") ? larguraCaixa.value.trim() : product.larguraCaixa || "",
        comprimentoCaixa: includeLogisticsFields && isConferenceFieldEnabled("boxDimensions") ? comprimentoCaixa.value.trim() : product.comprimentoCaixa || "",
        pesoCaixa: includeLogisticsFields && isConferenceFieldEnabled("weight") ? pesoCaixa.value.trim() : product.pesoCaixa || "",
        localizacaoEstoque: includeLogisticsFields && isConferenceFieldEnabled("stockLocation") ? localizacaoEstoque.value.trim() : product.localizacaoEstoque || "",
        link: isConferenceFieldEnabled("link") ? link.value.trim() : product.link || "",
        foto: isConferenceFieldEnabled("photo") ? photo.value.trim() : product.foto || ""
      };
      if (canEditCost) result.precoCusto = precoCusto;
      cleanup();
      resolve(result);
    };

    const applyCategoryNcm = () => {
      const mappedNcm = ncmForCategory(categoria.value);
      if (mappedNcm) ncm.value = mappedNcm;
    };
    categoria.oninput = applyCategoryNcm;
    categoria.onchange = applyCategoryNcm;
    categoria.onblur = applyCategoryNcm;
    ncm.oninput = () => {
      ncm.value = normalizeNcmText(ncm.value);
    };

    cancel.onclick = () => {
      cleanup();
      resolve(null);
    };

    modal.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cleanup();
        resolve(null);
      }
    };

    const focusTarget = options.focusField === "category" && !categoria.closest("label")?.classList.contains("hidden")
      ? categoria
      : description;
    setTimeout(() => focusTarget.focus(), 0);
  });
}

async function splitLotProduct(product, codigoRz, { lotId = state.selectedLotId, messageSelector = "#scanMessage", render = null } = {}) {
  const split = await openProductSplitModal(product);
  if (!split) return;

  const message = $(messageSelector);
  if (message) {
    message.style.color = "";
    message.textContent = "";
  }

  try {
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/products/${encodeURIComponent(product.id)}/split`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...split, codigoRz })
    });
    await printProductLabel(response.product, {
      lotId,
      autoPrint: true,
      meta: labelMeta(response.label?.createdAt),
      quantity: response.labelQuantity || split.sellableQuantity
    });
    const splitScanCode = response.product?.codigoMl || response.product?.sku || product.codigoMl || product.sku || "";
    if (typeof render === "function") render(response.lot, splitScanCode);
    else renderScanPage(response.lot, codigoRz, { lastCodigoMl: splitScanCode });
    await refreshLotsList(response.lot.id);
    if (message) {
      const printed = response.labelQuantity || split.sellableQuantity;
      if (response.bling?.queued) {
        message.style.color = "#0f766e";
        message.textContent = `Produto desmembrado e ${printed} etiqueta(s) enviada(s) para impressao. Bling sincronizando em segundo plano.`;
      } else if (response.bling?.ok === false) {
        message.style.color = "";
        message.textContent = `Produto desmembrado e ${printed} etiqueta(s) enviada(s) para impressao, mas o Bling nao atualizou: ${response.bling.error}`;
      } else {
        message.style.color = "#0f766e";
        message.textContent = `Produto desmembrado, Bling atualizado e ${printed} etiqueta(s) enviada(s) para impressao.`;
      }
    }
  } catch (error) {
    if (message) message.textContent = error.message;
  }
}

function openProductSplitModal(product) {
  return new Promise((resolve) => {
    const modal = $("#productSplitModal");
    const form = $("#productSplitForm");
    const name = $("#productSplitName");
    const kitQuantity = $("#productSplitKitQuantity");
    const sellableQuantity = $("#productSplitSellableQuantity");
    const description = $("#productSplitDescription");
    const preview = $("#productSplitPreview");
    const error = $("#productSplitError");
    const cancel = $("#productSplitCancel");

    const updatePreview = () => {
      const kit = Math.round(Number(kitQuantity.value || 0));
      const sellable = Math.round(Number(sellableQuantity.value || 0));
      if (kit < 2 || sellable < 1 || sellable > kit) {
        preview.textContent = "";
        return;
      }
      const priceText = `Venda: ${money(Number(product.valorUnit || 0) / kit)}`;
      const costText = canViewCost() ? ` | Custo: ${money(Number(product.precoCusto || 0) / kit)}` : "";
      preview.textContent = `${priceText}${costText} | Quantidade: ${sellable}`;
    };

    const cleanup = () => {
      modal.classList.add("hidden");
      form.onsubmit = null;
      cancel.onclick = null;
      modal.onkeydown = null;
      kitQuantity.oninput = null;
      sellableQuantity.oninput = null;
      form.reset();
      preview.textContent = "";
      error.textContent = "";
    };

    name.textContent = `${product.sku || ""} ${product.descricao || ""}`.trim();
    kitQuantity.value = "6";
    sellableQuantity.value = "5";
    description.value = unitTitleSuggestion(product.descricao || "");
    error.textContent = "";
    updatePreview();
    modal.classList.remove("hidden");

    kitQuantity.oninput = updatePreview;
    sellableQuantity.oninput = updatePreview;

    form.onsubmit = (event) => {
      event.preventDefault();
      const kit = Math.round(Number(kitQuantity.value || 0));
      const sellable = Math.round(Number(sellableQuantity.value || 0));
      const descricao = description.value.trim();
      if (!Number.isFinite(kit) || kit < 2) {
        error.textContent = "Informe a quantidade original do kit.";
        kitQuantity.focus();
        return;
      }
      if (!Number.isFinite(sellable) || sellable < 1 || sellable > kit) {
        error.textContent = "Informe uma quantidade vendavel valida.";
        sellableQuantity.focus();
        return;
      }
      if (!descricao) {
        error.textContent = "Informe o titulo do produto unitario.";
        description.focus();
        return;
      }
      cleanup();
      resolve({ kitQuantity: kit, sellableQuantity: sellable, descricao });
    };

    cancel.onclick = () => {
      cleanup();
      resolve(null);
    };

    modal.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cleanup();
        resolve(null);
      }
    };

    setTimeout(() => description.focus(), 0);
  });
}

function unitTitleSuggestion(description) {
  return String(description || "")
    .replace(/\bkit\b/gi, "")
    .replace(/\bconjunto\b/gi, "")
    .replace(/\bjogo\b/gi, "")
    .replace(/\bcom\s+\d+\b/gi, "")
    .replace(/\b\d+\s*(pecas|peças|unidades|unid|unds|und|pcs|pçs|pç)\b/gi, "")
    .replace(/\b\d+\s*x\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/^[-,.;:\s]+|[-,.;:\s]+$/g, "")
    .trim();
}

async function showApp(user) {
  // Login "So laudos" nao usa este app: recarrega e o servidor entrega a pagina do laudo.
  if (user.role === "laudo_viewer") return window.location.reload();
  state.user = user;
  $("#auth").classList.add("hidden");
  $("#operatorInviteAuth").classList.add("hidden");
  if (user.role === "admin") {
    $("#app").classList.add("hidden");
    $("#adminApp").classList.remove("hidden");
    $("#adminName").textContent = `${user.name} (${user.email})`;
    state.adminLoaded = {};
    state.adminFetched = new Set();
    renderAdminOverview();
    setAdminTab("users");
    loadAdminOverviewInBackground();
    return;
  }

  $("#adminApp").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#app .app-nav")?.classList.remove("hidden");
  $("#userName").textContent = `${user.name} (${user.email})`;
  state.blingIntegration = null;
  state.blingIntegrationLoaded = false;
  applyUserPermissions(user);
  // O app.js e carregado com top-level await (bootstrap): adia ate o modulo terminar, senao as
  // constantes do leitor (declaradas no fim do arquivo) ainda nao existem.
  setTimeout(initCelularLeitor, 0);
  // Celular da foto/video do laudo: volta conectado depois de recarregar a pagina.
  setTimeout(() => { if (!state.celular) restaurarCelularPareamento(); refreshCelularButtons(); }, 0);
  await loadTriageDiagnosisLabels();
  const route = parseRoute(window.location.pathname);
  if (route.view === "transferAccept") {
    if (!state.user?.stockTransferAcceptanceAccess) {
      setMainTab(["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile", { push: false, resetSelection: true });
      schedulePrimaryInputFocus();
      return;
    }
    await showTransferReceiveOnly({ transferLotId: route.transferLotId, publicAccess: false });
    schedulePrimaryInputFocus();
    return;
  }
  await loadConferenceSettings();
  await loadPriceDisplaySettings();
  if (user.triageAccess) await loadTriageTransferSettings();
  if (isOwnerUser()) await loadBlingIntegration({ validate: true });
  const scanRequest = getScanRequest();
  if (scanRequest) {
    await showScanOnly(scanRequest);
    return;
  }
  const transferReceiveRequest = getTransferReceiveRequest();
  if (transferReceiveRequest) {
    await showTransferReceiveOnly(transferReceiveRequest);
    return;
  }
  const directTriageRoute = route.view === "triageView" || (route.view === "triage" && route.triageCode);
  const canOpenDirectTriage = state.user?.triageAccess || (route.view === "triageView" && state.user?.stockTransferAcceptanceAccess);
  if (directTriageRoute && canOpenDirectTriage) {
    await applyRouteFromLocation({ replace: true });
    schedulePrimaryInputFocus();
    return;
  }
  await loadLots();
  if (user.transferAccess) await loadTransferLots();
  if (user.triageAccess) await loadTriageItems();
  await applyRouteFromLocation({ replace: true });
  schedulePrimaryInputFocus();
}

function applyUserPermissions(user) {
  const operator = ["operator", "account_admin"].includes(user.role);
  document.querySelector("[data-create-class-lot]")?.classList.toggle("hidden", operator || !user.privateClassesAccess);
  if (!user.privateClassesAccess) document.querySelectorAll("[data-class-generation], [data-class-panel]").forEach((panel) => panel.remove());
  document.querySelector('#app [data-tab="profile"]')?.classList.remove("hidden");
  document.querySelector('#app [data-tab="transfers"]')?.classList.toggle("hidden", !user.transferAccess);
  document.querySelector('#app [data-tab="expedition"]')?.classList.toggle("hidden", !user.transferAccess);
  document.querySelector('#app [data-tab="stock"]')?.classList.toggle("hidden", !(user.transferAccess || user.stockTransferAcceptanceAccess));
  document.querySelector('#app [data-tab="triage"]')?.classList.toggle("hidden", !user.triageAccess);
  document.querySelectorAll(".sync-shortcut").forEach((button) => button.classList.toggle("hidden", operator));
  document.querySelector('[data-profile-section="help"]')?.classList.remove("hidden");
  document.querySelector('[data-profile-section="dashboard"]')?.classList.toggle("hidden", user.role !== "owner");
  document.querySelector('[data-profile-section="entries"]')?.classList.toggle("hidden", user.role !== "owner" && user.role !== "account_admin");
  document.querySelector('[data-profile-section="sync"]')?.classList.toggle("hidden", operator);
  document.querySelector('[data-profile-section="conferenceSettings"]')?.classList.toggle("hidden", operator);
  document.querySelector('[data-profile-section="triageRules"]')?.classList.toggle("hidden", operator || !user.triageAccess);
  document.querySelector('[data-profile-section="operators"]')?.classList.toggle("hidden", !canViewOperatorStats());
  document.querySelector('[data-profile-section="triageStats"]')?.classList.toggle("hidden", !canViewTriageStats());
  if (!canViewTriageStats()) {
    document.querySelector("#profileTriageStats")?.classList.add("hidden");
  }
  if (!canViewOperatorStats()) {
    document.querySelector("#profileOperators")?.classList.add("hidden");
  }
  if (operator || !user.triageAccess) document.querySelector("#profileTriageRules")?.classList.add("hidden");
  document.querySelector(".operator-header-actions")?.classList.toggle("hidden", !isAccountManager());
  if (!isAccountManager()) document.querySelector("#operatorForm")?.classList.add("hidden");
  document.querySelector(".transfer-create-panel")?.classList.toggle("hidden", !user.transferAccess);
  document.querySelector(".transfer-search-panel")?.classList.toggle("hidden", !user.transferAccess);
  document.body.classList.toggle("operator-view", operator);
  updateBlingShortcutLabel();
  updateBlingGlobalAlert();
}

function canViewOperatorStats() {
  return Boolean(isAccountManager() || state.user?.operatorStatsAccess);
}

function canViewTriageStats() {
  return Boolean(state.user?.triageAccess && canViewOperatorStats());
}

function showAuth() {
  document.body.classList.remove("scan-only");
  document.body.classList.remove("triage-qr-only");
  document.body.classList.remove("lot-focus");
  stopTransferCamera();
  $("#auth").classList.remove("hidden");
  $("#operatorInviteAuth").classList.add("hidden");
  $("#app").classList.add("hidden");
  $("#adminApp").classList.add("hidden");
  schedulePrimaryInputFocus(["#loginForm input[name='email']"]);
}

function showScanSessionExpired({ lotId, codigoRz }) {
  document.body.classList.add("scan-only");
  document.body.classList.remove("lot-focus");
  stopTransferCamera();
  $("#auth").classList.add("hidden");
  $("#operatorInviteAuth").classList.add("hidden");
  $("#adminApp").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#app .topbar h1").textContent = "Bipagem";
  $("#app .app-nav")?.classList.add("hidden");
  $("#uploadForm").closest(".upload-band")?.classList.add("hidden");
  $(".tabs")?.classList.add("hidden");
  $("#lotsTab").classList.remove("hidden");
  $("#searchTab").classList.add("hidden");
  $("#profileTab").classList.add("hidden");
  $("#lotDetail").classList.add("empty");
  $("#lotDetail").innerHTML = `
    <section class="scan-page">
      <div class="scan-heading">
        <div>
          <span class="muted">${escapeHtml(lotId)}</span>
          <h2>${escapeHtml(codigoRz)}</h2>
        </div>
      </div>
      <p class="message">Sessao expirada ou nao encontrada. Volte para a janela principal, entre com o operador correto e reabra a bipagem.</p>
      <div class="actions">
        <button type="button" id="scanBackToLoginButton">Ir para login</button>
      </div>
    </section>
  `;
  $("#scanBackToLoginButton").addEventListener("click", () => {
    window.location.href = "/";
  });
}

async function loadBlingIntegration({ validate = false } = {}) {
  state.blingIntegrationLoaded = false;
  updateBlingGlobalAlert();
  loadBlingAccounts();
  try {
    const response = await api(`/api/integrations/bling${validate ? "?validate=1" : ""}`);
    state.blingIntegration = response.integration;
    state.blingIntegrationLoaded = true;
    renderBlingIntegration(response.integration);
  } catch (error) {
    state.blingIntegrationLoaded = false;
    $("#blingIntegrationStatus").textContent = error.message;
    updateBlingGlobalAlert();
  }
}

function renderBlingIntegration(integration) {
  const connected = Boolean(integration?.connected && integration?.hasAccessToken);
  const reconnectRequired = Boolean(integration?.reconnectRequired);
  const validationPending = Boolean(integration?.validationPending);
  const appConfigured = Boolean(integration?.appConfigured);
  $("#blingIntegrationTitle").textContent = reconnectRequired ? "Reconecte sua conta Bling" : validationPending ? "Nao foi possivel verificar a conexao agora" : connected ? "Bling conectado" : "Bling ainda nao autorizado";
  $("#blingIntegrationDetails").textContent = reconnectRequired
    ? integration.connectionError
    : validationPending
      ? "O Bling esta temporariamente indisponivel para verificacao. A conexao e os envios pendentes foram preservados. Tente novamente em alguns instantes."
    : connected
    ? "Sua conta Bling esta conectada. Os envios pendentes sao processados automaticamente."
    : appConfigured
      ? "Clique em Autorizar no Bling, entre na conta Bling deste usuario e aprove o acesso."
      : "A integracao Bling ainda precisa ser configurada no sistema.";
  $("#blingAuthorizeLink").classList.toggle("hidden", !appConfigured);
  $("#blingAuthorizeLink").textContent = reconnectRequired ? "Reconectar no Bling" : "Autorizar no Bling";
  $("#blingIntegrationDelete").disabled = !integration?.hasAccessToken;
  $("#blingIntegrationStatus").style.color = connected && !validationPending ? "#0f766e" : "";
  $("#blingIntegrationStatus").textContent = reconnectRequired ? "Os produtos aguardam esta reconexao para serem enviados." : getBlingCallbackMessage() || "";
  updateBlingShortcutLabel();
  updateBlingGlobalAlert();
}

function updateBlingShortcutLabel() {
  const connected = Boolean(state.blingIntegration?.connected && state.blingIntegration?.hasAccessToken);
  document.querySelectorAll('.sync-shortcut[data-profile-section="sync"]').forEach((button) => {
    const pending = Boolean(state.blingIntegration?.validationPending);
    const reconnect = Boolean(state.blingIntegration?.reconnectRequired);
    button.textContent = reconnect ? "RECONECTAR BLING" : pending ? "VERIFICAR BLING" : connected ? "BLING INTEGRADO" : "Integre ao Bling";
    button.classList.toggle("connection-warning", reconnect || pending);
  });
}

function updateBlingGlobalAlert() {
  const alert = $("#blingGlobalAlert");
  if (!alert) return;
  const connected = Boolean(state.blingIntegration?.connected && state.blingIntegration?.hasAccessToken);
  const shouldShow = isOwnerUser() && state.blingIntegrationLoaded && !connected;
  alert.classList.toggle("hidden", !shouldShow);
}

// Segunda conta Bling (Ecommerce): status, empresa conectada, autorizar/remover e app proprio.
// So aparece para contas que usam estoque/WMS (transferencia ou Entrada WMS liberadas).
function canUseBlingEcommerceAccount() {
  return isOwnerUser() && Boolean(state.user?.transferAccess || state.user?.stockTransferAcceptanceAccess);
}

async function loadBlingAccounts() {
  $("#blingEcommercePanel")?.classList.toggle("hidden", !canUseBlingEcommerceAccount());
  if (!$("#blingEcommerceTitle") || !canUseBlingEcommerceAccount()) return;
  try {
    const { accounts = [] } = await api("/api/integrations/bling/accounts");
    state.blingAccounts = accounts;
    renderBlingEcommerceAccount(accounts.find((account) => account.account === "ecommerce"));
  } catch (error) {
    $("#blingEcommerceStatus").textContent = error.message;
  }
}

let blingCategoryOptions = [];

async function loadBlingCategorySettings() {
  const account = $("#blingCategoryAccount");
  if (account.disabled) return;
  const form = $("#blingCategoryForm");
  const status = $("#blingCategoryStatus");
  const ecommerce = canUseBlingEcommerceAccount();
  account.querySelector('[value="ecommerce"]').hidden = !ecommerce;
  if (!ecommerce) account.value = "principal";
  account.disabled = true;
  form.classList.add("hidden");
  status.textContent = "Carregando categorias do Bling…";
  try {
    const { categories, mappings } = await api("/api/integrations/bling/accounts/" + account.value + "/categories");
    const byId = new Map(categories.map((category) => [category.id, category]));
    blingCategoryOptions = categories.map(({ id, name, parentId }) => {
      const parts = [name];
      const visited = new Set([id]);
      while (byId.has(parentId) && !visited.has(parentId)) {
        const parent = byId.get(parentId);
        parts.unshift(parent.name);
        visited.add(parentId);
        parentId = parent.parentId;
      }
      return { id, label: parts.join(" / ") };
    }).sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
    $("#blingCategoryRows").innerHTML = mappings.map(renderBlingCategoryRow).join("");
    $("#blingCategoryAdd").disabled = !categories.length;
    form.classList.toggle("hidden", !categories.length && !mappings.length);
    status.textContent = categories.length ? "" : "Cadastre as categorias de produtos nesta conta do Bling.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    account.disabled = false;
  }
}

function renderBlingCategoryRow({ category = "", subcategory = "", blingCategoryId = null } = {}) {
  const options = blingCategoryOptions.map(({ id, label }) =>
    `<option value="${id}" ${id === blingCategoryId ? "selected" : ""}>${escapeHtml(label)}</option>`
  ).join("");
  const unavailable = blingCategoryId && !blingCategoryOptions.some(({ id }) => id === blingCategoryId);
  return `
    <fieldset class="settings-form">
      <label>Categoria EtiqueFácil<input name="category" value="${escapeHtml(category)}" required /></label>
      <label>Subcategoria EtiqueFácil<input name="subcategory" value="${escapeHtml(subcategory)}" /></label>
      <label>Categoria Bling
        <select name="blingCategoryId" required>
          <option value="">Selecione</option>
          ${unavailable ? '<option value="" selected>Categoria indisponível</option>' : ""}
          ${options}
        </select>
      </label>
      <div><button type="button" class="ghost" data-remove-bling-category>Remover vínculo</button></div>
    </fieldset>
  `;
}

async function saveBlingCategorySettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const account = $("#blingCategoryAccount");
  const status = $("#blingCategoryStatus");
  const mappings = [...form.querySelectorAll("fieldset")].map((row) => ({
    category: row.querySelector('[name="category"]').value,
    subcategory: row.querySelector('[name="subcategory"]').value,
    blingCategoryId: Number(row.querySelector('[name="blingCategoryId"]').value)
  }));
  account.disabled = true;
  form.inert = true;
  status.textContent = "Salvando vínculos…";
  try {
    await api("/api/integrations/bling/accounts/" + account.value + "/categories", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mappings })
    });
    status.textContent = "Vínculos salvos. Serão usados nos próximos envios de cadastro ao Bling.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    form.inert = false;
    account.disabled = false;
  }
}

function renderBlingEcommerceAccount(account) {
  const connected = Boolean(account?.connected && account?.hasAccessToken);
  $("#blingEcommerceTitle").textContent = connected ? `Conectado: ${account.companyName || "conta Ecommerce"}` : "Bling Ecommerce ainda nao autorizado";
  $("#blingEcommerceDetails").textContent = connected
    ? `${account.hasOwnApp ? "Aplicativo proprio" : "Mesmo aplicativo da conta principal"}. ${account.tokenExpiresAt ? `Token expira em ${formatDate(account.tokenExpiresAt)}.` : ""}`
    : account?.hasOwnApp ? "Aplicativo proprio salvo. Clique em Autorizar." : "";
  $("#blingEcommerceDelete").disabled = !connected && !account?.hasOwnApp;
  const params = new URLSearchParams(window.location.search);
  if (params.get("account") === "ecommerce") {
    const ok = params.get("bling") === "connected";
    $("#blingEcommerceStatus").style.color = ok ? "#0f766e" : "";
    $("#blingEcommerceStatus").textContent = ok ? "Conta Bling Ecommerce autorizada." : (params.get("message") || "");
  }
}

async function deleteBlingEcommerceAccount() {
  if (!confirm("Remover a autorizacao do Bling Ecommerce?")) return;
  try {
    await api("/api/integrations/bling/accounts/ecommerce", { method: "DELETE" });
    $("#blingEcommerceStatus").textContent = "Autorizacao removida.";
    await loadBlingAccounts();
  } catch (error) {
    $("#blingEcommerceStatus").textContent = error.message;
  }
}

async function saveBlingEcommerceApp(event) {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await api("/api/integrations/bling/accounts/ecommerce/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
    });
    form.reset();
    $("#blingEcommerceStatus").style.color = "#0f766e";
    $("#blingEcommerceStatus").textContent = "Aplicativo salvo. Agora clique em Autorizar Bling Ecommerce.";
    await loadBlingAccounts();
  } catch (error) {
    $("#blingEcommerceStatus").style.color = "";
    $("#blingEcommerceStatus").textContent = error.message;
  }
}

async function deleteBlingIntegration() {
  if (!confirm("Remover a integracao Bling deste usuario?")) return;
  $("#blingIntegrationDelete").disabled = true;
  try {
    await api("/api/integrations/bling", { method: "DELETE" });
    state.blingIntegration = null;
    state.blingIntegrationLoaded = true;
    renderBlingIntegration(null);
  } catch (error) {
    $("#blingIntegrationStatus").style.color = "";
    $("#blingIntegrationStatus").textContent = error.message;
  } finally {
    $("#blingIntegrationDelete").disabled = false;
  }
}

async function loadConferenceSettings() {
  try {
    const response = await api("/api/profile/conference-settings");
    state.conferenceSettings = normalizeConferenceSettings(response.settings);
  } catch {
    state.conferenceSettings = defaultConferenceSettings();
  }
}

async function loadPriceDisplaySettings() {
  try {
    const response = await api("/api/profile/price-display-settings");
    state.priceDisplaySettings = normalizePriceDisplaySettings(response.settings);
  } catch {
    state.priceDisplaySettings = defaultPriceDisplaySettings();
  }
}

// Nomes configurados dos laudos, para todo usuario logado (inclusive sem triagem: loja e recebimento).
async function loadTriageDiagnosisLabels() {
  try {
    const response = await api("/api/triage/diagnosis-labels");
    state.triageDiagnosisLabels = Array.isArray(response.labels) ? response.labels : [];
  } catch {
    state.triageDiagnosisLabels = [];
  }
}

function syncTriageDiagnosisLabelsFromSettings() {
  state.triageDiagnosisLabels = (state.triageTransferSettings?.diagnosisOptions || []).map(({ code, label }) => ({ code, label }));
}

async function loadTriageTransferSettings() {
  try {
    const response = await api("/api/profile/triage-transfer-settings");
    state.triageTransferSettings = normalizeTriageTransferSettings(response.settings);
    syncTriageDiagnosisLabelsFromSettings();
  } catch {
    state.triageTransferSettings = defaultTriageTransferSettings();
  }
}

function normalizeTriageTransferSettings(settings = {}) {
  const defaults = defaultTriageTransferSettings();
  return {
    enabled: settings.enabled === undefined ? defaults.enabled : Boolean(settings.enabled),
    defaultOriginDeposit: String(settings.defaultOriginDeposit || defaults.defaultOriginDeposit || "").trim(),
    destinations: Array.isArray(settings.destinations) && settings.destinations.length ? settings.destinations : defaults.destinations,
    wmsDeposits: Array.isArray(settings.wmsDeposits || settings.wms_deposits) ? (settings.wmsDeposits || settings.wms_deposits) : defaults.wmsDeposits,
    diagnosisOptions: Array.isArray(settings.diagnosisOptions) && settings.diagnosisOptions.length ? settings.diagnosisOptions : defaults.diagnosisOptions
  };
}

function renderTriageTransferSettings() {
  const form = $("#triageTransferSettingsForm");
  if (!form) return;
  const settings = state.triageTransferSettings || defaultTriageTransferSettings();
  form.elements.enabled.checked = Boolean(settings.enabled);
  renderTriageOriginDepositSelect(form, settings);
  renderTriageDepositChoices(settings);
  renderTriageWmsDepositList(settings);
  renderTriageDiagnosisRuleList(settings);
}

async function saveTriageTransferSettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button[type='submit']");
  const message = $("#triageTransferSettingsMessage");
  button.disabled = true;
  message.textContent = "";
  try {
    const payload = {
      enabled: form.elements.enabled.checked,
      defaultOriginDeposit: form.elements.defaultOriginDeposit.value,
      ...profileTriageRulesPayload(form)
    };
    const response = await api("/api/profile/triage-transfer-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    state.triageTransferSettings = normalizeTriageTransferSettings(response.settings);
    syncTriageDiagnosisLabelsFromSettings();
    renderTriageTransferSettings();
    renderTriageItems();
    message.style.color = "#0f766e";
    message.textContent = "Configuracao de laudos salva.";
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderTriageOriginDepositSelect(form, settings) {
  const select = form.elements.defaultOriginDeposit;
  const deposits = triageAvailableDepositNames(settings);
  const current = settings.defaultOriginDeposit || deposits[0] || "";
  select.innerHTML = deposits.length
    ? deposits.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")
    : `<option value="">${state.blingDepositsNeedAuthorization ? "Autorize o Bling para carregar depositos" : "Depositos indisponiveis"}</option>`;
  select.disabled = !deposits.length;
  select.value = deposits.includes(current) ? current : deposits[0] || "";
}

function renderTriageDepositChoices(settings) {
  const wrapper = $("#triageDepositChoices");
  if (!wrapper) return;
  const deposits = triageAvailableDepositNames(settings);
  if (state.blingDepositsError && !deposits.length) {
    wrapper.innerHTML = `<p class="message">${escapeHtml(state.blingDepositsError)}</p>`;
    return;
  }
  if (!state.blingDepositsLoaded && !deposits.length) {
    wrapper.innerHTML = '<p class="muted">Carregando depositos do Bling...</p>';
    return;
  }
  if (!deposits.length) {
    wrapper.innerHTML = '<p class="message">Nenhum deposito ativo foi encontrado no Bling.</p>';
    return;
  }
  const used = new Set((settings.diagnosisOptions || []).map((option) => String(option.depositDestination || "").trim()).filter(Boolean));
  wrapper.innerHTML = deposits.map((name) => `
    <button type="button" class="triage-deposit-chip ${used.has(name) ? "selected" : ""}" data-set-default-triage-origin="${escapeHtml(name)}">
      <span>${escapeHtml(name)}</span>
      ${used.has(name) ? "<small>em uso</small>" : "<small>selecionar origem</small>"}
    </button>
  `).join("");
}

function renderTriageDiagnosisRuleList(settings) {
  const wrapper = $("#triageDiagnosisRuleList");
  if (!wrapper) return;
  const deposits = triageAvailableDepositNames(settings);
  const rules = settings.diagnosisOptions?.length ? settings.diagnosisOptions : defaultTriageTransferSettings().diagnosisOptions;
  wrapper.innerHTML = rules.map((rule) => triageDiagnosisRuleCard({
    ...rule,
    destinationExit: Boolean((settings.destinations || []).find((item) => item.code === (rule.destination || normalizeRuleCode(rule.depositDestination)))?.exit)
  }, deposits, settings.defaultOriginDeposit)).join("");
}

function renderTriageWmsDepositList(settings) {
  const wrapper = $("#triageWmsDepositList");
  if (!wrapper) return;
  const deposits = triageAvailableDepositNames(settings);
  const wmsDeposits = Array.isArray(settings.wmsDeposits) ? settings.wmsDeposits : [];
  wrapper.innerHTML = wmsDeposits.length
    ? wmsDeposits.map((wms) => triageWmsDepositCard(wms, deposits)).join("")
    : '<p class="muted transfer-empty">Nenhum destino usando WMS. Destinos sem WMS continuam no aceite/conferencia normal.</p>';
  if (!wrapper.dataset.channelsBound) {
    wrapper.dataset.channelsBound = "1";
    wrapper.addEventListener("change", handleWmsStoreChannelChange);
    wrapper.addEventListener("change", handleWmsAccountChange);
  }
  const accounts = new Set(["principal", ...wmsDeposits.map((wms) => wms.blingAccount || "principal")]);
  accounts.forEach((account) => {
    if (!(state.blingSalesChannelsByAccount || {})[account]) loadBlingSalesChannels(account);
    if (account !== "principal" && !(state.blingDepositsByAccount || {})[account]) loadBlingAccountDeposits(account);
  });
}

// Depositos de uma conta Bling extra (a principal usa state.blingDeposits).
async function loadBlingAccountDeposits(account) {
  state.blingDepositsByAccount = state.blingDepositsByAccount || {};
  try {
    const response = await api(`/api/bling/deposits?account=${encodeURIComponent(account)}`);
    state.blingDepositsByAccount[account] = (response.deposits || []).map((deposit) => deposit.descricao).filter(Boolean);
    state.blingDepositsAccountError = state.blingDepositsByAccount[account].length ? "" : "Nenhum deposito ativo no Bling";
  } catch (error) {
    state.blingDepositsByAccount[account] = [];
    state.blingDepositsAccountError = isBlingAuthorizationRequired(error) ? "Autorize o Bling desta conta em Perfil" : "Depositos indisponiveis no momento";
  }
  document.querySelectorAll("[data-wms-deposit-card]").forEach((card) => {
    if (card.querySelector('[name="wmsBlingAccount"]')?.value === account) refreshWmsCardDepositOptions(card);
  });
}

function wmsDepositNamesForAccount(account) {
  if (!account || account === "principal") return triageAvailableDepositNames(state.triageTransferSettings || {});
  return (state.blingDepositsByAccount || {})[account] || [];
}

function refreshWmsCardDepositOptions(card) {
  const account = card.querySelector('[name="wmsBlingAccount"]')?.value || "principal";
  const select = card.querySelector('[name="wmsDepositName"]');
  if (!select) return;
  const current = select.value;
  const names = wmsDepositNamesForAccount(account);
  const options = names.includes(current) || !current ? names : [current, ...names];
  select.disabled = !options.length;
  select.innerHTML = options.length
    ? options.map((name) => `<option value="${escapeHtml(name)}" ${name === current ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")
    : `<option value="">${escapeHtml(account === "principal" ? "Depositos indisponiveis" : state.blingDepositsAccountError || "Carregando depositos...")}</option>`;
}

function handleWmsAccountChange(event) {
  const select = event.target.closest('[name="wmsBlingAccount"]');
  if (!select) return;
  const card = select.closest("[data-wms-deposit-card]");
  const account = select.value;
  if (account !== "principal" && !(state.blingDepositsByAccount || {})[account]) loadBlingAccountDeposits(account);
  if (!(state.blingSalesChannelsByAccount || {})[account]) loadBlingSalesChannels(account);
  refreshWmsCardDepositOptions(card);
}

// Carrega do Bling os canais que vendem pelo deposito escolhido (cada canal tem deposito fixo no Bling).
async function loadWmsDepositChannels(card) {
  const account = card.querySelector('[name="wmsBlingAccount"]')?.value || "principal";
  const depositName = card.querySelector('[name="wmsDepositName"]')?.value || "";
  const list = card.querySelector("[data-wms-store-list]");
  const button = card.querySelector("[data-load-wms-channels]");
  if (!depositName || !list) return;
  button.disabled = true;
  button.textContent = "Buscando canais...";
  try {
    const response = await api(`/api/bling/sales-channels?account=${encodeURIComponent(account)}&deposit=${encodeURIComponent(depositName)}`);
    const current = new Map(readWmsStores(card).map((store) => [store.blingStoreId, store]));
    const channels = response.channels || [];
    list.querySelectorAll("[data-wms-store], .transfer-empty").forEach((element) => element.remove());
    list.insertAdjacentHTML("beforeend", channels.length
      ? channels.map((channel) => triageWmsStoreRow({
        name: channel.name,
        blingStoreId: channel.id,
        expeditionDocument: current.get(channel.id)?.expeditionDocument || "shipping_label"
      }, account)).join("")
      : '<p class="muted transfer-empty">Nenhum canal de venda usa este deposito no Bling.</p>');
  } catch (error) {
    list.insertAdjacentHTML("afterbegin", `<p class="message transfer-empty">${escapeHtml(error.message)}</p>`);
  } finally {
    button.disabled = false;
    button.textContent = "Carregar canais do Bling";
  }
}

// Lojas da conta Bling para o usuario escolher quais expedem por cada deposito WMS.
async function loadBlingSalesChannels(account = "principal") {
  state.loadingBlingSalesChannels = state.loadingBlingSalesChannels || {};
  state.blingSalesChannelsByAccount = state.blingSalesChannelsByAccount || {};
  state.blingSalesChannelsErrors = state.blingSalesChannelsErrors || {};
  if (state.loadingBlingSalesChannels[account]) return;
  state.loadingBlingSalesChannels[account] = true;
  try {
    const response = await api(`/api/bling/sales-channels?account=${encodeURIComponent(account)}`);
    state.blingSalesChannelsByAccount[account] = response.channels || [];
    state.blingSalesChannelsErrors[account] = "";
  } catch (error) {
    state.blingSalesChannelsByAccount[account] = [];
    state.blingSalesChannelsErrors[account] = error.message;
  } finally {
    state.loadingBlingSalesChannels[account] = false;
  }
  document.querySelectorAll("[data-wms-store]").forEach((row) => {
    const select = row.querySelector("[data-wms-store-channel]");
    const rowAccount = row.closest("[data-wms-deposit-card]")?.querySelector('[name="wmsBlingAccount"]')?.value || "principal";
    if (select && rowAccount === account) select.innerHTML = wmsStoreChannelOptions(row.querySelector('[name="wmsStoreId"]')?.value || "", account);
  });
}

function wmsStoreChannelOptions(selectedId = "", account = "principal") {
  const channels = (state.blingSalesChannelsByAccount || {})[account];
  if (!channels) return '<option value="">Carregando lojas do Bling...</option>';
  if (!channels.length) {
    return `<option value="">${escapeHtml((state.blingSalesChannelsErrors || {})[account] ? "Lojas do Bling indisponiveis - preencha abaixo" : "Nenhuma loja no Bling")}</option>`;
  }
  const known = channels.some((channel) => channel.id === String(selectedId));
  return [
    `<option value="">${known || !selectedId ? "Escolha a loja do Bling" : "Loja digitada manualmente"}</option>`,
    ...channels.map((channel) => `
      <option value="${escapeHtml(channel.id)}" ${channel.id === String(selectedId) ? "selected" : ""}>
        ${escapeHtml(channel.name)}${channel.type ? ` (${escapeHtml(channel.type)})` : ""}${channel.active ? "" : " - inativa"}
      </option>
    `)
  ].join("");
}

function handleWmsStoreChannelChange(event) {
  const select = event.target.closest("[data-wms-store-channel]");
  if (!select) return;
  const row = select.closest("[data-wms-store]");
  const account = row?.closest("[data-wms-deposit-card]")?.querySelector('[name="wmsBlingAccount"]')?.value || "principal";
  const channel = ((state.blingSalesChannelsByAccount || {})[account] || []).find((candidate) => candidate.id === select.value);
  if (!row || !channel) return;
  row.querySelector('[name="wmsStoreName"]').value = channel.name;
  row.querySelector('[name="wmsStoreId"]').value = channel.id;
}

function triageWmsDepositCard(wms = {}, deposits = []) {
  const depositName = String(wms.depositName || "").trim();
  const prefix = String(wms.prefix || depositName || "WMS").trim().toUpperCase();
  const rowsConfig = normalizeWmsRowsConfig(wms.rowsConfig || wms.rows_config, wms);
  const stores = normalizeWmsStores(wms.stores || wms.lojas || wms.blingStores || wms.bling_stores);
  const total = wmsTotalLabels(rowsConfig);
  const preview = wmsPositionPreview(prefix, rowsConfig);
  const account = wms.blingAccount || "principal";
  const accountDeposits = account === "principal" ? deposits : wmsDepositNamesForAccount(account);
  const depositNames = accountDeposits.includes(depositName) || !depositName ? accountDeposits : [depositName, ...accountDeposits];
  const depositOptions = depositNames.length
    ? depositNames.map((name) => `<option value="${escapeHtml(name)}" ${name === depositName ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")
    : `<option value="${escapeHtml(depositName)}">${escapeHtml(depositName || "Depositos indisponiveis")}</option>`;
  return `
    <article class="triage-wms-card" data-wms-deposit-card>
      <label>Conta Bling
        <select name="wmsBlingAccount">
          <option value="principal" ${account === "principal" ? "selected" : ""}>Principal</option>
          <option value="ecommerce" ${account === "ecommerce" ? "selected" : ""}>Ecommerce (segunda conta)</option>
        </select>
      </label>
      <label>Deposito destino
        <select name="wmsDepositName" ${depositNames.length ? "" : "disabled"} required>${depositOptions}</select>
      </label>
      <label>Prefixo da posicao
        <input name="wmsPrefix" value="${escapeHtml(prefix)}" placeholder="Ex: ECOM" required />
      </label>
      <div class="triage-wms-rows" data-wms-row-list>
        ${rowsConfig.map((row) => triageWmsRow(row)).join("")}
      </div>
      <div class="triage-wms-stores" data-wms-store-list>
        <div class="triage-wms-subheading">
          <strong>Lojas que expedem por este deposito</strong>
          <button type="button" class="ghost" data-load-wms-channels>Carregar canais do Bling</button>
          <button type="button" class="ghost" data-add-wms-store>Adicionar loja</button>
        </div>
        ${stores.length ? stores.map((store) => triageWmsStoreRow(store, account)).join("") : '<p class="muted transfer-empty">Nenhuma loja configurada. Use "Carregar canais do Bling".</p>'}
      </div>
      <div class="triage-wms-preview">
        <span>Ruas ${escapeHtml(preview.rowsLabel)}</span>
        <strong>${escapeHtml(preview.firstCode)} ate ${escapeHtml(preview.lastCode)}</strong>
      </div>
      <div class="triage-wms-card-actions">
        <span>${total} etiquetas</span>
        <button type="button" class="ghost" data-add-wms-row>Adicionar rua</button>
        <button type="button" class="ghost" data-print-wms-labels>Imprimir QR 100x150</button>
        <button type="button" class="ghost danger" data-remove-wms-deposit>Remover</button>
      </div>
    </article>
  `;
}

function triageWmsStoreRow(store = {}, account = "principal") {
  return `
    <div class="triage-wms-store-row" data-wms-store>
      <label>Loja do Bling
        <select data-wms-store-channel>${wmsStoreChannelOptions(store.blingStoreId, account)}</select>
      </label>
      <label>Nome da loja
        <input name="wmsStoreName" value="${escapeHtml(store.name || "")}" placeholder="Ex: Mercado Livre" />
      </label>
      <label>ID da loja no Bling
        <input name="wmsStoreId" value="${escapeHtml(store.blingStoreId || "")}" placeholder="Opcional" />
      </label>
      <label>Documento da expedicao
        <select name="wmsStoreDocument">
          <option value="shipping_label" ${store.expeditionDocument === "picking_report" ? "" : "selected"}>Etiqueta de envio + DANFE key (marketplace)</option>
          <option value="picking_report" ${store.expeditionDocument === "picking_report" ? "selected" : ""}>Relatorio de produtos coletados (venda direta)</option>
        </select>
      </label>
      <button type="button" class="ghost danger" data-remove-wms-store>Remover loja</button>
    </div>
  `;
}

function triageWmsRow(row = {}) {
  return `
    <div class="triage-wms-row" data-wms-row>
      <label>Rua
        <input name="wmsRowLabel" maxlength="6" value="${escapeHtml(row.label || "A")}" required />
      </label>
      <label>Colunas nesta rua
        <input name="wmsRowColumns" type="number" min="1" max="200" step="1" value="${positiveInteger(row.columns, 1)}" required />
      </label>
      <label>Posicoes por coluna
        <input name="wmsRowPositions" type="number" min="1" max="200" step="1" value="${positiveInteger(row.positions, 1)}" required />
      </label>
      <button type="button" class="ghost danger" data-remove-wms-row>Remover rua</button>
    </div>
  `;
}

function normalizeWmsStores(input = []) {
  const rows = Array.isArray(input) ? input : [];
  return rows.map((store) => ({
    name: String(store.name || store.nome || store.lojaNome || "").trim(),
    blingStoreId: String(store.blingStoreId || store.idLoja || store.id || "").trim(),
    expeditionDocument: store.expeditionDocument === "picking_report" ? "picking_report" : "shipping_label"
  })).filter((store) => store.name || store.blingStoreId);
}

function positiveInteger(value, fallback = 1) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function wmsPositionPreview(prefix, rowsConfig) {
  const rows = rowsConfig.length ? rowsConfig : [{ label: "A", columns: 1, positions: 1 }];
  const first = rows[0];
  const last = rows[rows.length - 1];
  return {
    rowsLabel: rows.length > 1 ? `${first.label} ate ${last.label}` : first.label,
    firstCode: `${prefix}-${first.label}-1-1`,
    lastCode: `${prefix}-${last.label}-${last.columns}-${last.positions}`
  };
}

function rowNumberToLetters(value) {
  let number = positiveInteger(value, 1);
  let text = "";
  while (number > 0) {
    number -= 1;
    text = String.fromCharCode(65 + (number % 26)) + text;
    number = Math.floor(number / 26);
  }
  return text;
}

function normalizeWmsRowsConfig(input, fallback = {}) {
  const rows = Array.isArray(input) ? input : [];
  if (rows.length) {
    return rows.map((row, index) => ({
      label: normalizeWmsRowLabel(row.label || row.rua || rowNumberToLetters(index + 1)),
      columns: positiveInteger(row.columns ?? row.colunas, 1),
      positions: positiveInteger(row.positions ?? row.posicoes, 1)
    })).filter((row) => row.label);
  }
  const count = positiveInteger(fallback.rows, 1);
  const columns = positiveInteger(fallback.columns, 1);
  const positions = positiveInteger(fallback.positions, 1);
  return Array.from({ length: count }, (_, index) => ({
    label: rowNumberToLetters(index + 1),
    columns,
    positions
  }));
}

function readWmsRowsConfig(card) {
  return [...card.querySelectorAll("[data-wms-row]")].map((row, index) => ({
    label: normalizeWmsRowLabel(row.querySelector('[name="wmsRowLabel"]')?.value || rowNumberToLetters(index + 1)),
    columns: positiveInteger(row.querySelector('[name="wmsRowColumns"]')?.value, 1),
    positions: positiveInteger(row.querySelector('[name="wmsRowPositions"]')?.value, 1)
  })).filter((row) => row.label);
}

function readWmsStores(card) {
  return [...card.querySelectorAll("[data-wms-store]")].map((row) => ({
    name: String(row.querySelector('[name="wmsStoreName"]')?.value || "").trim(),
    blingStoreId: String(row.querySelector('[name="wmsStoreId"]')?.value || "").trim(),
    expeditionDocument: row.querySelector('[name="wmsStoreDocument"]')?.value || "shipping_label"
  })).filter((store) => store.name || store.blingStoreId);
}

function normalizeWmsRowLabel(value) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]+/g, "")
    .slice(0, 6) || "A";
}

function wmsTotalLabels(rowsConfig) {
  return rowsConfig.reduce((sum, row) => sum + positiveInteger(row.columns, 1) * positiveInteger(row.positions, 1), 0);
}

function triageDiagnosisRuleCard(rule = {}, deposits = [], defaultOriginDeposit = "") {
  const label = String(rule.label || rule.code || "").trim();
  const code = normalizeRuleCode(rule.code || label);
  const destinationDeposit = String(rule.depositDestination || "").trim();
  const originDeposit = String(rule.depositOrigin || defaultOriginDeposit || "").trim();
  const depositOptions = deposits.length
    ? deposits.map((name) => `<option value="${escapeHtml(name)}" ${name === destinationDeposit ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")
    : `<option value="${escapeHtml(destinationDeposit)}">${escapeHtml(destinationDeposit || "Depositos indisponiveis")}</option>`;
  const originOptions = deposits.length
    ? deposits.map((name) => `<option value="${escapeHtml(name)}" ${name === originDeposit ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")
    : `<option value="${escapeHtml(originDeposit)}">${escapeHtml(originDeposit || "Depositos indisponiveis")}</option>`;
  return `
    <article class="triage-rule-card" data-triage-rule-card data-rule-code="${escapeHtml(code)}">
      <label>Tipo de laudo
        <input name="diagnosisLabel" value="${escapeHtml(label)}" placeholder="Ex: OK venda internet" required />
      </label>
      <label>Deposito origem
        <select name="depositOrigin" ${deposits.length ? "" : "disabled"}>${originOptions}</select>
      </label>
      <label>Deposito destino no Bling
        <select name="depositDestination" ${deposits.length ? "" : "disabled"} required>${depositOptions}</select>
      </label>
      <label class="check-option">
        <input name="destinationExit" type="checkbox" ${rule.destinationExit ? "checked" : ""} />
        Saida (nao e recebida no destino)
      </label>
      <label class="check-option">
        <input name="transferEnabled" type="checkbox" ${rule.transferEnabled === false ? "" : "checked"} />
        Gerar transferencia
      </label>
      <button type="button" class="ghost danger" data-remove-triage-diagnosis>Remover</button>
    </article>
  `;
}

function triageAvailableDepositNames(settings = state.triageTransferSettings || defaultTriageTransferSettings()) {
  return [...new Set([
    ...(state.blingDeposits || []).map((deposit) => deposit.descricao),
    settings.defaultOriginDeposit,
    ...(settings.destinations || []).map((destination) => destination.depositName),
    ...(settings.diagnosisOptions || []).flatMap((option) => [option.depositOrigin, option.depositDestination])
  ].map((name) => String(name || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

function profileTriageRulesPayload(form) {
  const defaultOriginDeposit = String(form.elements.defaultOriginDeposit.value || "").trim();
  const cards = [...form.querySelectorAll("[data-triage-rule-card]")];
  const diagnosisOptions = cards.map((card) => {
    const label = String(card.querySelector('[name="diagnosisLabel"]')?.value || "").trim();
    const code = normalizeRuleCode(card.dataset.ruleCode || label);
    const depositOrigin = String(card.querySelector('[name="depositOrigin"]')?.value || defaultOriginDeposit).trim();
    const depositDestination = String(card.querySelector('[name="depositDestination"]')?.value || "").trim();
    const destination = normalizeRuleCode(depositDestination);
    return {
      code,
      label,
      destination,
      depositOrigin,
      depositDestination,
      transferEnabled: Boolean(card.querySelector('[name="transferEnabled"]')?.checked)
    };
  });
  const exitByDestination = new Set();
  cards.forEach((card, index) => {
    if (card.querySelector('[name="destinationExit"]')?.checked) exitByDestination.add(diagnosisOptions[index].destination);
  });
  const destinations = [...new Map(diagnosisOptions.map((rule) => [
    rule.destination,
    { code: rule.destination, label: rule.depositDestination, depositName: rule.depositDestination, exit: exitByDestination.has(rule.destination) }
  ])).values()];
  const wmsDeposits = [...form.querySelectorAll("[data-wms-deposit-card]")].map((card) => ({
    depositName: String(card.querySelector('[name="wmsDepositName"]')?.value || "").trim(),
    blingAccount: card.querySelector('[name="wmsBlingAccount"]')?.value || "principal",
    prefix: normalizeWmsPrefix(card.querySelector('[name="wmsPrefix"]')?.value),
    stores: readWmsStores(card),
    rowsConfig: readWmsRowsConfig(card)
  })).filter((item) => item.depositName);
  return { destinations, diagnosisOptions, wmsDeposits };
}

function normalizeWmsPrefix(value) {
  const normalized = String(value || "WMS")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || "WMS";
}

function normalizeRuleCode(value) {
  const normalized = normalizeCodigoMl(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized || "LAUDO";
}

function handleTriageRulesClick(event) {
  const defaultButton = event.target.closest("[data-set-default-triage-origin]");
  if (defaultButton) {
    const select = $("#triageTransferSettingsForm")?.elements?.defaultOriginDeposit;
    if (select) select.value = defaultButton.dataset.setDefaultTriageOrigin || "";
    return;
  }
  if (event.target.closest("[data-refresh-triage-deposits]")) {
    loadBlingDeposits({ force: true, quiet: true }).then(renderTriageTransferSettings);
    return;
  }
  if (event.target.closest("[data-add-triage-diagnosis]")) {
    addTriageDiagnosisRuleCard();
    return;
  }
  if (event.target.closest("[data-add-wms-deposit]")) {
    addTriageWmsDepositCard();
    return;
  }
  if (event.target.closest("[data-add-wms-row]")) {
    addTriageWmsRow(event.target.closest("[data-wms-deposit-card]"));
    return;
  }
  if (event.target.closest("[data-load-wms-channels]")) {
    loadWmsDepositChannels(event.target.closest("[data-wms-deposit-card]"));
    return;
  }
  if (event.target.closest("[data-add-wms-store]")) {
    addTriageWmsStore(event.target.closest("[data-wms-deposit-card]"));
    return;
  }
  const removeWmsStoreButton = event.target.closest("[data-remove-wms-store]");
  if (removeWmsStoreButton) {
    const list = removeWmsStoreButton.closest("[data-wms-store-list]");
    removeWmsStoreButton.closest("[data-wms-store]")?.remove();
    if (list && !list.querySelector("[data-wms-store]")) {
      list.insertAdjacentHTML("beforeend", '<p class="muted transfer-empty">Nenhuma loja configurada para este deposito.</p>');
    }
    return;
  }
  const removeWmsRowButton = event.target.closest("[data-remove-wms-row]");
  if (removeWmsRowButton) {
    const card = removeWmsRowButton.closest("[data-wms-deposit-card]");
    if (card.querySelectorAll("[data-wms-row]").length > 1) removeWmsRowButton.closest("[data-wms-row]")?.remove();
    updateWmsCardPreview(card);
    return;
  }
  if (event.target.closest("[data-print-wms-labels]")) {
    openWmsLabelsPdf(event.target.closest("[data-wms-deposit-card]"));
    return;
  }
  const removeWmsButton = event.target.closest("[data-remove-wms-deposit]");
  if (removeWmsButton) {
    removeWmsButton.closest("[data-wms-deposit-card]")?.remove();
    return;
  }
  const removeButton = event.target.closest("[data-remove-triage-diagnosis]");
  if (removeButton) {
    removeButton.closest("[data-triage-rule-card]")?.remove();
  }
}

function handleTriageRulesInput(event) {
  const card = event.target.closest("[data-wms-deposit-card]");
  if (!card) return;
  if (event.target.name === "wmsRowLabel") event.target.value = normalizeWmsRowLabel(event.target.value);
  updateWmsCardPreview(card);
}

function updateWmsCardPreview(card) {
  if (!card) return;
  const rowsConfig = readWmsRowsConfig(card);
  const total = wmsTotalLabels(rowsConfig);
  const label = card.querySelector(".triage-wms-card-actions span");
  if (label) label.textContent = `${total} etiquetas`;
  const preview = wmsPositionPreview(
    normalizeWmsPrefix(card.querySelector('[name="wmsPrefix"]')?.value),
    rowsConfig
  );
  const previewLabel = card.querySelector(".triage-wms-preview span");
  const previewCodes = card.querySelector(".triage-wms-preview strong");
  if (previewLabel) previewLabel.textContent = `Ruas ${preview.rowsLabel}`;
  if (previewCodes) previewCodes.textContent = `${preview.firstCode} ate ${preview.lastCode}`;
}

function addTriageDiagnosisRuleCard() {
  const wrapper = $("#triageDiagnosisRuleList");
  const form = $("#triageTransferSettingsForm");
  if (!wrapper || !form) return;
  const deposits = triageAvailableDepositNames();
  const deposit = deposits[0] || "";
  wrapper.insertAdjacentHTML("beforeend", triageDiagnosisRuleCard({
    code: `NOVO_LAUDO_${Date.now()}`,
    label: "Novo laudo",
    depositOrigin: form.elements.defaultOriginDeposit.value || deposit,
    depositDestination: deposit,
    transferEnabled: true
  }, deposits, form.elements.defaultOriginDeposit.value));
  wrapper.querySelector("[data-triage-rule-card]:last-child input")?.select();
}

function addTriageWmsDepositCard() {
  const wrapper = $("#triageWmsDepositList");
  if (!wrapper) return;
  const deposits = triageAvailableDepositNames();
  const existing = new Set([...wrapper.querySelectorAll('[name="wmsDepositName"]')].map((input) => input.value));
  const depositName = deposits.find((deposit) => !existing.has(deposit)) || deposits[0] || "";
  if (!depositName) {
    $("#triageTransferSettingsMessage").textContent = "Carregue os depositos do Bling antes de gerar um deposito WMS.";
    return;
  }
  const empty = wrapper.querySelector(".transfer-empty");
  if (empty) empty.remove();
  wrapper.insertAdjacentHTML("beforeend", triageWmsDepositCard({
    depositName,
    prefix: normalizeWmsPrefix(depositName),
    rowsConfig: [{ label: "A", columns: 1, positions: 1 }]
  }, deposits));
  wrapper.querySelector("[data-wms-deposit-card]:last-child input")?.select();
}

function addTriageWmsRow(card) {
  const list = card?.querySelector("[data-wms-row-list]");
  if (!list) return;
  const rowsConfig = readWmsRowsConfig(card);
  const label = nextWmsRowLabel(rowsConfig);
  const previous = rowsConfig[rowsConfig.length - 1] || { columns: 1, positions: 1 };
  list.insertAdjacentHTML("beforeend", triageWmsRow({ label, columns: previous.columns, positions: previous.positions }));
  updateWmsCardPreview(card);
  list.querySelector("[data-wms-row]:last-child input")?.select();
}

function addTriageWmsStore(card) {
  const list = card?.querySelector("[data-wms-store-list]");
  if (!list) return;
  list.querySelector(".transfer-empty")?.remove();
  list.insertAdjacentHTML("beforeend", triageWmsStoreRow({ name: "", blingStoreId: "" }, card.querySelector('[name="wmsBlingAccount"]')?.value || "principal"));
  list.querySelector("[data-wms-store]:last-child select")?.focus();
}

function nextWmsRowLabel(rowsConfig) {
  const used = new Set(rowsConfig.map((row) => normalizeWmsRowLabel(row.label)));
  for (let index = 1; index <= 200; index += 1) {
    const label = rowNumberToLetters(index);
    if (!used.has(label)) return label;
  }
  return "A";
}

function openWmsLabelsPdf(card) {
  if (!card) return;
  const params = new URLSearchParams({
    depositName: String(card.querySelector('[name="wmsDepositName"]')?.value || "").trim(),
    prefix: normalizeWmsPrefix(card.querySelector('[name="wmsPrefix"]')?.value),
    rowsConfig: readWmsRowsConfig(card).map((row) => `${row.label}|${row.columns}|${row.positions}`).join("\n")
  });
  window.open(`/api/triage/wms-labels.pdf?${params.toString()}`, "_blank", "noopener");
}

async function refreshPriceDisplaySettingsForm() {
  const message = $("#priceDisplaySettingsMessage");
  try {
    const response = await api("/api/profile/price-display-settings");
    state.priceDisplaySettings = normalizePriceDisplaySettings(response.settings);
    renderPriceDisplaySettings();
  } catch (error) {
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    }
  }
}

function noSheetSuggestionUploadMarkup(lot, { includeHelp = true } = {}) {
  const count = Number(lot?.noSheetSuggestions?.length || 0);
  return `
    <section class="no-sheet-suggestion-panel">
      <div>
        <span class="muted">Lista de sugestao</span>
        <h3>Adicionar sugestoes ao lote</h3>
        ${includeHelp ? '<p class="muted">Suba uma planilha com as colunas Produto e Preco.</p>' : ""}
      </div>
      <a class="button-link ghost-link" href="/api/diverse-lots/suggestions-template">Baixar modelo XLSX</a>
      <form class="no-sheet-suggestion-upload-form" data-lot-id="${escapeHtml(lot?.id || "")}">
        <label>Planilha XLSX
          <input name="file" type="file" accept=".xlsx,.xls" required />
        </label>
        <button type="submit">Subir lista</button>
      </form>
      <p class="message ${count ? "success" : ""}" data-no-sheet-suggestion-status>${noSheetSuggestionStatusText(lot)}</p>
    </section>
  `;
}

function noSheetSuggestionStatusText(lot) {
  const count = Number(lot?.noSheetSuggestions?.length || 0);
  if (!count) return "Lista inativa: nenhuma sugestao carregada ainda.";
  const pricedCount = (lot?.noSheetSuggestions || []).filter((suggestion) => suggestionPriceValue(suggestion) > 0).length;
  return `Lista ativa: ${count} sugestao${count === 1 ? "" : "es"} carregada${count === 1 ? "" : "s"} (${pricedCount} com preco).`;
}

function renderConferenceSettings() {
  const fields = $("#conferenceSettingsFields");
  if (!fields) return;
  const settings = normalizeConferenceSettings(state.conferenceSettings);
  state.conferenceSettings = settings;
  fields.innerHTML = CONFERENCE_FIELDS.map((field) => {
    const value = settings.fields[field.key] || {};
    return `
      <fieldset class="conference-settings-row" data-conference-field="${escapeHtml(field.key)}">
        <label class="check-option"><input name="${escapeHtml(field.key)}Enabled" type="checkbox" ${value.enabled ? "checked" : ""} /> ${escapeHtml(field.label)}</label>
        <label class="check-option"><input name="${escapeHtml(field.key)}Required" type="checkbox" ${value.required ? "checked" : ""} ${value.enabled ? "" : "disabled"} /> Obrigatorio</label>
        ${field.printOption ? `<label class="check-option"><input name="${escapeHtml(field.key)}PrintOnLabel" type="checkbox" ${value.printOnLabel ? "checked" : ""} ${value.enabled ? "" : "disabled"} /> Imprimir na etiqueta</label>` : ""}
      </fieldset>
    `;
  }).join("") + `
    <fieldset class="conference-settings-row">
      <label class="check-option"><input name="reviewBeforePrint" type="checkbox" ${settings.reviewBeforePrint ? "checked" : ""} /> Conferir dados antes de imprimir</label>
    </fieldset>
    <details class="ncm-category-settings">
      <summary class="ncm-category-summary">
        <span>
          <span class="muted">Tabela opcional</span>
          <strong>NCM por categoria</strong>
        </span>
        <span class="muted">${settings.ncmByCategory.length} categoria${settings.ncmByCategory.length === 1 ? "" : "s"}</span>
      </summary>
      <div class="ncm-category-list" data-ncm-category-list>
        ${renderNcmCategoryRows(settings.ncmByCategory)}
      </div>
      <button class="ghost" type="button" data-add-ncm-category>Adicionar categoria</button>
      <div class="ncm-upload-panel" data-ncm-upload-panel>
        <div>
          <strong>Planilha Categoria x NCM</strong>
          <span class="muted">Baixe a base, ajuste os NCMs e envie novamente para esta conta.</span>
        </div>
        <div class="settings-actions">
          <a class="button-link" href="/api/profile/ncm-categories/template">Baixar base</a>
          <label>Nova base
            <input id="ncmCategoryUploadFile" name="file" type="file" accept=".xlsx,.xls" />
          </label>
          <button type="button" data-upload-ncm-category>Enviar base</button>
        </div>
        <p id="ncmCategoryUploadMessage" class="message"></p>
      </div>
    </details>
  `;
  fields.querySelectorAll('input[type="checkbox"]').forEach((input) => {
    input.addEventListener("change", updateConferenceSettingsControlState);
  });
  fields.querySelector("[data-add-ncm-category]")?.addEventListener("click", () => addNcmCategoryRow());
  fields.querySelector("[data-upload-ncm-category]")?.addEventListener("click", uploadNcmCategories);
  fields.querySelector("[data-ncm-category-list]")?.addEventListener("click", (event) => {
    const removeButton = event.target.closest("[data-remove-ncm-category]");
    if (!removeButton) return;
    removeButton.closest("[data-ncm-category-row]")?.remove();
  });
  fields.querySelector("[data-ncm-category-list]")?.addEventListener("input", (event) => {
    if (!event.target.matches('[name="ncmCategoryNcm"]')) return;
    event.target.value = normalizeNcmText(event.target.value);
  });
  updateConferenceSettingsControlState();
}

function renderNcmCategoryRows(rows = []) {
  const normalized = normalizeNcmByCategory(rows);
  const list = normalized.length ? normalized : [{ category: "", ncm: "" }];
  return list.map((row) => `
    <div class="ncm-category-row" data-ncm-category-row>
      <label>Categoria<input name="ncmCategoryName" value="${escapeHtml(row.category)}" placeholder="Ex: Camisetas" /></label>
      <label>NCM<input name="ncmCategoryNcm" value="${escapeHtml(row.ncm)}" inputmode="numeric" maxlength="8" placeholder="8 digitos" /></label>
      <label>Observacao<input name="ncmCategoryNote" value="${escapeHtml(row.note || "")}" placeholder="Opcional" /></label>
      <button class="ghost icon-action" type="button" data-remove-ncm-category aria-label="Remover categoria">x</button>
    </div>
  `).join("");
}

function addNcmCategoryRow() {
  const list = document.querySelector("[data-ncm-category-list]");
  if (!list) return;
  list.insertAdjacentHTML("beforeend", renderNcmCategoryRows([{ category: "", ncm: "" }]));
  list.querySelector("[data-ncm-category-row]:last-child input")?.focus();
}

function updateConferenceSettingsControlState() {
  document.querySelectorAll("[data-conference-field]").forEach((row) => {
    const key = row.dataset.conferenceField;
    const enabled = row.querySelector(`[name="${key}Enabled"]`)?.checked;
    row.querySelectorAll("input").forEach((input) => {
      if (input.name === `${key}Enabled`) return;
      input.disabled = !enabled;
      if (!enabled) input.checked = false;
    });
  });
}

async function saveConferenceSettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $("#conferenceSettingsMessage");
  const submitButton = form.querySelector('button[type="submit"]');
  const fields = {};
  for (const field of CONFERENCE_FIELDS) {
    const enabled = Boolean(form.elements[`${field.key}Enabled`]?.checked);
    fields[field.key] = {
      enabled,
      required: enabled ? Boolean(form.elements[`${field.key}Required`]?.checked) : false
    };
    if (field.printOption) fields[field.key].printOnLabel = enabled ? Boolean(form.elements[`${field.key}PrintOnLabel`]?.checked) : false;
  }
  const reviewBeforePrint = Boolean(form.elements.reviewBeforePrint?.checked);
  const ncmByCategory = [...form.querySelectorAll("[data-ncm-category-row]")]
    .map((row) => ({
      category: row.querySelector('[name="ncmCategoryName"]')?.value || "",
      ncm: row.querySelector('[name="ncmCategoryNcm"]')?.value || "",
      note: row.querySelector('[name="ncmCategoryNote"]')?.value || ""
    }))
    .filter((row) => row.category.trim() || row.ncm.trim());
  try {
    if (submitButton) submitButton.disabled = true;
    message.style.color = "";
    message.textContent = "Salvando configuracao...";
    const response = await api("/api/profile/conference-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields, ncmByCategory, reviewBeforePrint })
    });
    state.conferenceSettings = normalizeConferenceSettings(response.settings);
    message.style.color = "#0f766e";
    message.textContent = "Configuracao salva.";
    renderConferenceSettings();
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

async function uploadNcmCategories(event) {
  event.preventDefault();
  const panel = event.currentTarget.closest("[data-ncm-upload-panel]");
  const fileInput = panel?.querySelector('input[name="file"]');
  const message = $("#ncmCategoryUploadMessage");
  const button = event.currentTarget;
  message.textContent = "";
  if (!fileInput?.files?.length) {
    message.style.color = "";
    message.textContent = "Escolha uma planilha para enviar.";
    return;
  }
  button.disabled = true;
  try {
    const body = new FormData();
    body.append("file", fileInput.files[0]);
    const response = await api("/api/profile/ncm-categories", {
      method: "POST",
      body
    });
    state.conferenceSettings = normalizeConferenceSettings(response.settings);
    renderConferenceSettings();
    const ncmSettings = document.querySelector(".ncm-category-settings");
    if (ncmSettings) ncmSettings.open = true;
    const updatedMessage = $("#ncmCategoryUploadMessage");
    if (updatedMessage) {
      updatedMessage.style.color = "#0f766e";
      updatedMessage.textContent = `Base importada com ${response.count || state.conferenceSettings.ncmByCategory.length} categorias.`;
    }
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderPriceDisplaySettings() {
  const form = $("#priceDisplaySettingsForm");
  if (!form) return;
  const settings = normalizePriceDisplaySettings(state.priceDisplaySettings);
  state.priceDisplaySettings = settings;
  form.elements.enabled.checked = settings.enabled;
  form.elements.discountPercent.value = String(settings.discountPercent);
  form.elements.discountLabel.value = settings.discountLabel;
  form.elements.regularLabel.value = settings.regularLabel;
}

async function savePriceDisplaySettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $("#priceDisplaySettingsMessage");
  const discountPercent = parseMoneyInput(form.elements.discountPercent.value);
  if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 95) {
    message.style.color = "";
    message.textContent = "Informe um desconto entre 0 e 95%.";
    form.elements.discountPercent.focus();
    return;
  }
  try {
    const response = await api("/api/profile/price-display-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: Boolean(form.elements.enabled.checked),
        discountPercent,
        discountLabel: form.elements.discountLabel.value,
        regularLabel: form.elements.regularLabel.value
      })
    });
    state.priceDisplaySettings = normalizePriceDisplaySettings(response.settings);
    await refreshPriceDisplaySettingsForm();
    message.style.color = "#0f766e";
    message.textContent = "Configuracao de preco clube salva.";
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  }
}

// Chave de lancamento de lote: o texto so existe na resposta de "gerar" e some ao sair da tela.
function renderLotKey(chave, texto = "") {
  state.lotKey = chave || null;
  const uso = chave?.ultimoUso;
  $("#lotKeyStatus").textContent = !chave
    ? "Nenhuma chave ativa."
    : `Chave ativa, final ${chave.final}, criada em ${formatDateTime(chave.criadaEm)}. ${uso ? `Último lote: ${uso.lote}, em ${formatDateTime(uso.em)}.` : "Ainda não foi usada."}`;
  $("#lotKeyGenerate").textContent = chave ? "Trocar chave" : "Gerar chave";
  $("#lotKeyRevoke").classList.toggle("hidden", !chave);
  $("#lotKeyNew").classList.toggle("hidden", !texto);
  $("#lotKeyCopy").classList.toggle("hidden", !texto);
  $("#lotKeyValue").value = texto;
}

function showLotKeyMessage(text, ok = false) {
  const message = $("#lotKeyMessage");
  message.style.color = ok ? "#0f766e" : "";
  message.textContent = text;
}

async function runLotKeyAction(action) {
  const buttons = [$("#lotKeyGenerate"), $("#lotKeyRevoke")];
  buttons.forEach((button) => { button.disabled = true; });
  showLotKeyMessage("");
  try {
    await action();
  } catch (error) {
    showLotKeyMessage(error.message);
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

function loadLotKey() {
  return runLotKeyAction(async () => {
    renderLotKey(state.lotKey);
    renderLotKey((await api("/api/profile/chave-lote")).chave);
  });
}

function generateLotKey() {
  if (state.lotKey && !confirm("Trocar a chave? A atual para de funcionar na hora.")) return;
  return runLotKeyAction(async () => {
    const response = await api("/api/profile/chave-lote", { method: "POST" });
    renderLotKey(response.chave, response.texto);
    showLotKeyMessage("Chave gerada. Copie e guarde no cofre do agente.", true);
  });
}

function revokeLotKey() {
  if (!confirm("Revogar a chave? O agente deixa de lançar lotes na hora.")) return;
  return runLotKeyAction(async () => {
    renderLotKey((await api("/api/profile/chave-lote", { method: "DELETE" })).chave);
    showLotKeyMessage("Chave revogada.", true);
  });
}

async function copyLotKey() {
  const input = $("#lotKeyValue");
  try {
    await navigator.clipboard.writeText(input.value);
    showLotKeyMessage("Chave copiada.", true);
  } catch {
    input.select();
    showLotKeyMessage("Não foi possível copiar sozinho. Use Ctrl+C no texto selecionado.");
  }
}

function getBlingCallbackMessage() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("bling") === "connected") return "Integracao Bling autorizada com sucesso.";
  if (params.get("bling") === "error") return params.get("message") || "Nao foi possivel autorizar no Bling.";
  return "";
}

function setProfileSection(section = "entries") {
  const adminEntries = state.user?.role === "account_admin" && section === "entries";
  if (["operator", "account_admin"].includes(state.user?.role) && !canViewOperatorStats() && !adminEntries) section = "help";
  if (section === "operators" && !canViewOperatorStats()) section = isOwnerUser() ? "entries" : "";
  if (section === "triageStats" && !canViewTriageStats()) section = canViewOperatorStats() ? "operators" : "";
  if (section === "triageRules" && (!isOwnerUser() || !state.user?.triageAccess)) section = "entries";
  if (["operator", "account_admin"].includes(state.user?.role) && !["help", "operators", "triageStats"].includes(section) && !adminEntries) {
    section = canViewOperatorStats() ? "operators" : "help";
  }
  if (!section) return;
  state.profileSection = section;
  document.querySelectorAll("[data-profile-section]").forEach((button) => {
    button.classList.toggle("active", button.dataset.profileSection === section);
  });
  $("#profileHelp").classList.toggle("hidden", section !== "help");
  $("#profileDashboard").classList.toggle("hidden", section !== "dashboard");
  $("#profileEntries").classList.toggle("hidden", section !== "entries");
  $("#profileSync").classList.toggle("hidden", section !== "sync");
  $("#profileConferenceSettings").classList.toggle("hidden", section !== "conferenceSettings");
  $("#profileTriageRules").classList.toggle("hidden", section !== "triageRules");
  $("#profileOperators").classList.toggle("hidden", section !== "operators");
  $("#profileTriageStats").classList.toggle("hidden", section !== "triageStats");
  $("#profileTab").scrollTop = 0;
  if (section === "dashboard") loadOperationalDashboard();
  if (section === "sync") loadBlingIntegration({ validate: true });
  if (section === "conferenceSettings") {
    renderConferenceSettings();
    refreshPriceDisplaySettingsForm();
    loadLotKey();
  }
  if (section === "triageRules") {
    renderTriageTransferSettings();
    loadBlingDeposits({ quiet: true }).then(renderTriageTransferSettings);
  }
  if (section === "operators") loadOperators();
  if (section === "triageStats") loadTriageStats();
}

async function loadOperationalDashboard() {
  const panel = $("#profileOperationalDashboardPanel");
  if (!panel) return;
  panel.innerHTML = '<p class="muted">Carregando dashboard...</p>';
  try {
    const filter = normalizeOperationalDateFilter(state.operationalDateFilter || defaultOperationalDateFilter());
    const params = new URLSearchParams();
    if (filter.startDate) params.set("startDate", filter.startDate);
    if (filter.endDate) params.set("endDate", filter.endDate);
    const [response, tvLink] = await Promise.all([
      api(`/api/dashboard/operations?${params.toString()}`),
      api("/api/dashboard/tv-link").catch(() => ({ token: null }))
    ]);
    state.operationalStats = response.stats || null;
    state.tvDashboardToken = tvLink.token || null;
    renderOperationalDashboard();
  } catch (error) {
    panel.innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
  }
}

function renderOperationalDashboard() {
  const panel = $("#profileOperationalDashboardPanel");
  const stats = state.operationalStats;
  if (!panel || !stats) return;
  const lots = stats.lots || {};
  const transfers = stats.transfers || {};
  const commercialStore = transfers.commercialStore || {};
  const triage = stats.triage || {};
  const period = stats.period || {};
  const filter = normalizeOperationalDateFilter(state.operationalDateFilter || defaultOperationalDateFilter());
  panel.innerHTML = `
    ${dashboardOverviewMarkup(stats, filter)}
    <details class="dash2-details">
      <summary>Detalhamento completo (números por setor, lotes e operadores)</summary>
      <div class="dash2-details-body">
    <div class="operational-dashboard-summary">
      <div class="metric"><span>Conferencia</span><strong>${lots.skus || 0}/${lots.checkedQuantity || 0}</strong><small>cadastrados/bipados${operationalAverageText(lots.checkedQuantity || 0, period, "bipados/dia")}</small></div>
      <div class="metric"><span>Venda conferencia</span><strong>${money(lots.checkedValue || 0)}</strong><small>Custo ${money(lots.checkedCost || 0)}${operationalAverageMoneyPairText(lots.checkedValue || 0, lots.checkedCost || 0, period)}</small></div>
      <div class="metric"><span>Lotes</span><strong>${lots.total || 0}</strong><small>${lots.remessas || 0} Pallets/remessas</small></div>
      <div class="metric"><span>Agrupamentos</span><strong>${transfers.total || 0}</strong><small>${transfers.received || 0}/${transfers.quantity || 0} unidades aceitas</small></div>
      <div class="metric"><span>Valor dos agrupamentos</span><strong>${money(transfers.value || 0)}</strong><small>${transfers.pending || 0} unidades pendentes</small></div>
      <div class="metric"><span>Remessas loja/vendas</span><strong>${money(commercialStore.value || 0)}</strong><small>${commercialStore.total || 0} remessas - ${commercialStore.quantity || 0} unidades</small></div>
      <div class="metric"><span>Custo dos agrupamentos</span><strong>${money(transfers.cost || 0)}</strong><small>${money(transfers.receivedCost || 0)} ja aceito</small></div>
      <div class="metric"><span>Triagem</span><strong>${triage.diagnosed || 0}</strong><small>itens triados${operationalAverageText(triage.diagnosed || 0, period, "triados/dia")}</small></div>
      <div class="metric"><span>Venda triagem</span><strong>${money(triage.diagnosedValue || 0)}</strong><small>Custo ${money(triage.diagnosedCost || 0)}${operationalAverageMoneyPairText(triage.diagnosedValue || 0, triage.diagnosedCost || 0, period)}</small></div>
      <div class="metric"><span>Divergencias</span><strong>${transfers.divergenceReports || 0}</strong><small>relatos de divergencia no periodo</small></div>
    </div>
    <div class="operational-dashboard-grid">
      <section class="operational-dashboard-block">
        <div>
          <strong>Venda e custo por setor</strong>
          <span class="muted">Conferencia, transferencias e triagem.</span>
        </div>
        ${operationalSectorsMarkup(stats.sectors || [])}
      </section>
      <section class="operational-dashboard-block">
        <div>
          <strong>Destino do material</strong>
          <span class="muted">Remessas mais triagens ainda sem agrupamento.</span>
        </div>
        ${operationalMaterialDestinationsMarkup(stats.materialDestinations || [])}
      </section>
      <section class="operational-dashboard-block">
        <div>
          <strong>Destinos dos agrupamentos</strong>
          <span class="muted">Para onde foi o material movimentado.</span>
        </div>
        ${operationalTransferDestinationsMarkup(transfers.destinations || [])}
      </section>
      <section class="operational-dashboard-block">
        <div>
          <strong>Destinos da triagem</strong>
          <span class="muted">Volume e valor por destino final.</span>
        </div>
        ${operationalTriageDestinationsMarkup(triage.destinations || [])}
      </section>
      <section class="operational-dashboard-block">
        <div>
          <strong>Diagnosticos da triagem</strong>
          <span class="muted">Volume e valor por condicao do produto.</span>
        </div>
        ${operationalTriageDiagnosisConditionsMarkup(triage.diagnosisConditions || [])}
      </section>
      <section class="operational-dashboard-block">
        <div>
          <strong>Venda e custo por operador</strong>
          <span class="muted">Somente itens bipados/conferidos na producao.</span>
        </div>
        ${operationalOperatorsMarkup(stats.operators || [])}
      </section>
      <section class="operational-dashboard-block">
        <div>
          <strong>Agrupamentos aceitos</strong>
          <span class="muted">Entradas loja com quantidade, venda e custo conferidos.</span>
        </div>
        ${operationalTransfersMarkup(stats.recentTransfers || [])}
      </section>
      <section class="operational-dashboard-block operational-dashboard-wide">
        <div>
          <strong>Lotes recentes</strong>
          <span class="muted">SKUs, quantidades, venda e custo por lote.</span>
        </div>
        ${operationalLotsMarkup(stats.recentLots || [])}
      </section>
    </div>
      </div>
    </details>
  `;
}

const DASH2_INT = new Intl.NumberFormat("pt-BR");

function dash2Int(value) {
  return DASH2_INT.format(Math.round(Number(value || 0)));
}

function dash2Rate(value) {
  if (value === null || value === undefined) return "--";
  const number = Number(value || 0);
  return number.toLocaleString("pt-BR", { maximumFractionDigits: number < 100 ? 1 : 0 });
}

function dash2Money(value) {
  const number = Number(value || 0);
  if (Math.abs(number) >= 1000000) return `R$ ${(number / 1000000).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi`;
  if (Math.abs(number) >= 10000) return `R$ ${Math.round(number / 1000).toLocaleString("pt-BR")} mil`;
  return money(number);
}

function dash2Label(value) {
  return String(value || "").replace(/_/g, " ");
}

function dash2DayLabel(day) {
  return day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : "";
}

function dash2MonthName(month) {
  const names = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  return names[Number(String(month || "").slice(5, 7)) - 1] || "este mês";
}

function dashboardOverviewMarkup(stats, filter) {
  const overview = stats.overview;
  if (!overview) return operationalDateFilterMarkup(filter);
  return `
    <div class="dash2">
      <div class="dash2-header">
        <div>
          <span class="dash2-kicker">Etiquefácil · visão do administrador</span>
          <h3 class="dash2-title">Painel da operação</h3>
        <span class="dash2-updated">Atualizado em ${formatDateTime(stats.generatedAt)}</span>
          <button type="button" class="tv-open-button" data-tv-link="open">Abrir painel ao vivo</button>
        </div>
        ${operationalDateFilterMarkup(filter)}
      </div>
      ${dash2StagesMarkup(overview)}
      <div class="dash2-row">
        ${dash2FlowMarkup(overview)}
        ${dash2AlertsMarkup(overview)}
      </div>
      ${dash2ShipmentsMarkup(overview)}
      <div class="dash2-row">
        ${dash2DestinationsMarkup(overview)}
        ${dash2TeamMarkup(overview)}
      </div>
    </div>
  `;
}

function dash2StageFuture(stage, overview) {
  if (stage.perDay === null) return "Escolha um período para ver o ritmo.";
  if (stage.queueDays) return `Fila zera em cerca de ${dash2Int(stage.queueDays)} dias úteis no ritmo atual.`;
  if (stage.monthProjection !== null) return `No ritmo atual: cerca de ${dash2Int(stage.monthProjection)} ${stage.unit} em ${dash2MonthName(overview.month?.month)}.`;
  return "";
}

function dash2StagesMarkup(overview) {
  return `
    <section class="dash2-section">
      <h4 class="dash2-h">Ritmo da produção</h4>
      <div class="dash2-stages">
        ${(overview.stages || []).map((stage) => `
          <article class="dash2-stage">
            <div class="dash2-stage-top"><strong>${escapeHtml(stage.name)}</strong><span>${escapeHtml(stage.unit)}</span></div>
            <div class="dash2-stage-rate"><b>${dash2Rate(stage.perDay)}</b><span>por dia útil</span></div>
            <div class="dash2-goal">
              <div class="dash2-goal-track"><span style="width: 0%"></span></div>
              <small>Meta diária: em breve</small>
            </div>
            <div class="dash2-stage-figures">
              <div><span>No período</span><strong>${dash2Int(stage.total)} ${stage.key === "triage" ? "itens" : "un"}</strong></div>
              <div><span>${escapeHtml(stage.queueLabel)}</span><strong>${stage.queue ? `${dash2Int(stage.queue)} ${escapeHtml(stage.queueUnit || (stage.key === "triage" ? "itens" : "un"))}` : "em dia"}</strong></div>
            </div>
            <p class="dash2-future">${escapeHtml(dash2StageFuture(stage, overview))}</p>
          </article>
        `).join("")}
      </div>
    </section>
  `;
}

function dash2FlowMarkup(overview) {
  const flow = overview.flow || {};
  const destinations = flow.destinations || [];
  const max = Math.max(1, ...destinations.map((row) => Number(row.total || 0)));
  return `
    <section class="dash2-card dash2-flow">
      <div class="dash2-card-head">
        <h4 class="dash2-h">Para onde a mercadoria foi</h4>
        <p>Cada caminho tem sua contagem; os números não se somam entre etapas.</p>
      </div>
      <div class="dash2-flow-body">
        <div class="dash2-flow-origin">
          <span>Conferido</span>
          <b>${dash2Int(flow.conferred)}</b>
          <span>unidades · ${dash2Money(flow.conferredValue)} em venda</span>
        </div>
        <div class="dash2-flow-paths">
          <div class="dash2-path">
            <div><strong>Loja direto · ${escapeHtml(overview.storeDeposit || "Loja")}</strong><span>Sem passar pela triagem</span></div>
            <b>${dash2Int(flow.storeDirect)} un</b>
          </div>
          <div class="dash2-path dash2-path-triage">
            <div class="dash2-path-line">
              <div><strong>Triagem · laboratório</strong><span>${dash2Int(flow.triageDiagnosed)} diagnosticados, ${dash2Int(flow.triageQueue)} na fila</span></div>
              <b>${dash2Int(flow.triageTotal)} itens</b>
            </div>
            ${destinations.length ? `<div class="dash2-bars">${destinations.map((row) => `
              <div class="dash2-bar-row">
                <span>${escapeHtml(dash2Label(row.destination))}</span>
                <div class="dash2-bar-track"><i class="${row.saleable ? "" : "is-neutral"}" style="width: ${Math.round((Number(row.total || 0) / max) * 100)}%"></i></div>
                <strong>${dash2Int(row.total)}</strong>
              </div>
            `).join("")}</div>` : '<p class="dash2-empty">Nenhum item triado no período.</p>'}
          </div>
        </div>
      </div>
    </section>
  `;
}

function dash2AlertsMarkup(overview) {
  const alerts = overview.alerts || [];
  return `
    <section class="dash2-card dash2-alerts">
      <div class="dash2-card-head">
        <h4 class="dash2-h">Precisa de decisão</h4>
        <p>Ordenado pelo valor em risco. Some quando resolvido.</p>
      </div>
      ${alerts.length ? `<ol class="dash2-alert-list">${alerts.map((alert, index) => `
        <li class="${alert.severity === "high" ? "is-high" : ""}">
          <span class="dash2-alert-rank">${index + 1}</span>
          <div><strong>${escapeHtml(alert.title)}</strong><span>${escapeHtml(alert.detail)}</span></div>
        </li>
      `).join("")}</ol>` : '<p class="dash2-empty">Nada pendente de decisão agora.</p>'}
    </section>
  `;
}

const DASH2_SHIP_METRICS = [
  { key: "quantity", label: "Unidades" },
  { key: "value", label: "Venda" },
  { key: "cost", label: "Custo" }
];

function dash2ShipState() {
  state.dash2Ship = state.dash2Ship || { lot: "all", destination: "all", metric: "quantity" };
  return state.dash2Ship;
}

function dash2ShipMetricText(metric, value) {
  return metric === "quantity" ? `${dash2Int(value)} un` : dash2Money(value);
}

function dash2DestinationLabel(destination, overview) {
  const label = dash2Label(destination);
  return String(destination || "").trim().toUpperCase() === String(overview.storeDeposit || "").trim().toUpperCase() ? `${label} (loja)` : label;
}

function dash2SumShipments(rows) {
  return rows.reduce((sum, row) => {
    sum.quantity += Number(row.quantity || 0);
    sum.value += Number(row.value || 0);
    sum.cost += Number(row.cost || 0);
    sum.received += Number(row.received || 0);
    return sum;
  }, { quantity: 0, value: 0, cost: 0, received: 0 });
}

function dash2ShipmentTransferCount(shipments, lot, destination) {
  const ids = new Set();
  for (const row of shipments.transfers || []) {
    if (lot !== "all" && row.lot !== lot) continue;
    if (destination !== "all" && row.destination !== destination) continue;
    for (const id of row.ids || []) ids.add(id);
  }
  return ids.size;
}

function dash2ShipmentsMarkup(overview) {
  const shipments = overview.shipments || { lots: [], rows: [], transfers: [], days: [] };
  const ship = dash2ShipState();
  if (ship.lot !== "all" && !(shipments.lots || []).some((lot) => lot.id === ship.lot)) ship.lot = "all";
  const lotRows = (shipments.rows || []).filter((row) => ship.lot === "all" || row.lot === ship.lot);
  const destinationNames = [...new Set(lotRows.map((row) => row.destination))];
  if (ship.destination !== "all" && !destinationNames.includes(ship.destination)) ship.destination = "all";
  const selectedRows = lotRows.filter((row) => ship.destination === "all" || row.destination === ship.destination);
  const totals = dash2SumShipments(selectedRows);
  const lotTotals = dash2SumShipments(lotRows);
  const byDestination = destinationNames
    .map((destination) => ({ destination, ...dash2SumShipments(lotRows.filter((row) => row.destination === destination)), transfers: dash2ShipmentTransferCount(shipments, ship.lot, destination) }))
    .sort((a, b) => b.value - a.value || b.quantity - a.quantity);
  const selectedLot = (shipments.lots || []).find((lot) => lot.id === ship.lot);
  const scopeLabel = `${ship.lot === "all" ? "todos os lotes" : `lote ${selectedLot?.name || ""}`} · ${ship.destination === "all" ? "todos os destinos" : dash2DestinationLabel(ship.destination, overview)}`;
  return `
    <section class="dash2-card dash2-ship">
      <div class="dash2-store-head">
        <div class="dash2-card-head">
          <h4 class="dash2-h">Envios por destino</h4>
          <p>Quanto saiu de cada lote e para onde, no período. Venda = preço de varejo; custo = preço de custo.</p>
        </div>
        <label class="dash2-select">Lote
          <select data-dash2-lot aria-label="Filtrar envios por lote">
            <option value="all"${ship.lot === "all" ? " selected" : ""}>Todos os lotes</option>
            ${(shipments.lots || []).map((lot) => `<option value="${escapeHtml(lot.id)}"${ship.lot === lot.id ? " selected" : ""}>${escapeHtml(lot.name)}${lot.fornecedor ? ` · ${escapeHtml(lot.fornecedor)}` : ""}</option>`).join("")}
          </select>
        </label>
      </div>
      ${lotRows.length ? `
        <div class="dash2-store-figures dash2-ship-figures" aria-live="polite">
          <div><span>Enviado</span><b>${dash2Int(totals.quantity)} un</b></div>
          <div><span>Valor de venda</span><b>${dash2Money(totals.value)}</b></div>
          <div><span>Valor de custo</span><b>${dash2Money(totals.cost)}</b></div>
          <div><span>Recebido no destino</span><b>${dash2Int(totals.received)} un</b></div>
          <div><span>Pendente</span><b class="${totals.quantity - totals.received > 0 ? "is-alert" : ""}">${dash2Int(Math.max(0, totals.quantity - totals.received))} un</b></div>
        </div>
        <p class="dash2-scope">Mostrando: ${escapeHtml(scopeLabel)}</p>
        <div class="dash2-table-scroll">
          <table class="dash2-table dash2-ship-table">
            <thead><tr><th>Destino</th><th>Agrup.</th><th>Unidades</th><th>Venda</th><th>Custo</th><th>Recebido</th><th>Pendente</th></tr></thead>
            <tbody>
              ${byDestination.map((row) => `
                <tr class="${ship.destination === row.destination ? "is-selected" : ""}">
                  <td><button type="button" class="dash2-link" data-dash2-dest="${escapeHtml(row.destination)}" aria-pressed="${ship.destination === row.destination}">${escapeHtml(dash2DestinationLabel(row.destination, overview))}</button></td>
                  <td>${dash2Int(row.transfers)}</td>
                  <td>${dash2Int(row.quantity)}</td>
                  <td><strong>${money(row.value)}</strong></td>
                  <td class="dash2-muted">${money(row.cost)}</td>
                  <td>${dash2Int(row.received)}</td>
                  <td class="${row.quantity - row.received > 0 ? "dash2-alert-text" : ""}">${dash2Int(Math.max(0, row.quantity - row.received))}</td>
                </tr>
              `).join("")}
            </tbody>
            <tfoot>
              <tr class="${ship.destination === "all" ? "is-selected" : ""}">
                <td><button type="button" class="dash2-link" data-dash2-dest="all" aria-pressed="${ship.destination === "all"}">Todos os destinos</button></td>
                <td>${dash2Int(dash2ShipmentTransferCount(shipments, ship.lot, "all"))}</td>
                <td>${dash2Int(lotTotals.quantity)}</td>
                <td><strong>${money(lotTotals.value)}</strong></td>
                <td class="dash2-muted">${money(lotTotals.cost)}</td>
                <td>${dash2Int(lotTotals.received)}</td>
                <td>${dash2Int(Math.max(0, lotTotals.quantity - lotTotals.received))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        ${dash2ShipmentsChartMarkup(shipments, selectedRows, ship)}
        ${ship.lot === "all" ? dash2ShipmentsByLotMarkup(shipments, overview, ship) : ""}
      ` : '<p class="dash2-empty">Nenhum envio no período.</p>'}
    </section>
  `;
}

function dash2ShipmentsChartMarkup(shipments, rows, ship) {
  const days = shipments.days || [];
  if (!days.length) return "";
  const metric = ship.metric || "quantity";
  const byDay = new Map();
  for (const row of rows) byDay.set(row.day, Number(byDay.get(row.day) || 0) + Number(row[metric] || 0));
  const series = days.map((day) => ({ day, value: Number(byDay.get(day) || 0) }));
  const max = Math.max(1, ...series.map((row) => row.value));
  const total = rows.reduce((sum, row) => sum + Number(row[metric] || 0), 0);
  const average = shipments.businessDays ? total / shipments.businessDays : 0;
  const averageBottom = Math.round((Math.min(average, max) / max) * 150);
  const short = (value) => {
    if (metric === "quantity") return dash2Int(value);
    if (!Number(value || 0)) return "";
    return dash2Money(value).replace(/^R\$\s?/, "");
  };
  return `
    <div class="dash2-chart-head">
      <strong>Por dia</strong>
      <div class="dash2-seg" role="group" aria-label="Medida do gráfico">
        ${DASH2_SHIP_METRICS.map((item) => `<button type="button" data-dash2-metric="${item.key}" aria-pressed="${metric === item.key}">${item.label}</button>`).join("")}
      </div>
    </div>
    <div class="dash2-chart-scroll">
      <div class="dash2-chart" style="--dash2-cols: ${series.length}">
        ${average ? `<div class="dash2-chart-avg" style="bottom: ${averageBottom + 24}px"><span>média ${escapeHtml(dash2ShipMetricText(metric, average))}/dia</span></div>` : ""}
        <div class="dash2-chart-bars">
          ${series.map((row) => `
            <div class="dash2-chart-col" title="${escapeHtml(dash2DayLabel(row.day))}: ${escapeHtml(dash2ShipMetricText(metric, row.value))}">
              <small>${escapeHtml(short(row.value))}</small>
              <i style="height: ${Math.max(2, Math.round((row.value / max) * 150))}px"></i>
            </div>
          `).join("")}
        </div>
        <div class="dash2-chart-days">${series.map((row) => `<span>${escapeHtml(dash2DayLabel(row.day))}</span>`).join("")}</div>
      </div>
    </div>
  `;
}

function dash2ShipmentsByLotMarkup(shipments, overview, ship) {
  const rows = (shipments.rows || []).filter((row) => ship.destination === "all" || row.destination === ship.destination);
  const lots = (shipments.lots || [])
    .map((lot) => {
      const lotRows = rows.filter((row) => row.lot === lot.id);
      const totals = dash2SumShipments(lotRows);
      const destinations = [...new Set(lotRows.map((row) => row.destination))]
        .map((destination) => ({ destination, quantity: dash2SumShipments(lotRows.filter((row) => row.destination === destination)).quantity }))
        .sort((a, b) => b.quantity - a.quantity);
      return { ...lot, ...totals, destinations };
    })
    .filter((lot) => lot.quantity > 0)
    .sort((a, b) => b.value - a.value);
  if (!lots.length) return "";
  return `
    <div class="dash2-chart-head"><strong>Por lote</strong><span class="dash2-muted">Clique no lote para ver só ele.</span></div>
    <div class="dash2-table-scroll">
      <table class="dash2-table dash2-lot-table">
        <thead><tr><th>Lote</th><th>Unidades</th><th>Venda</th><th>Custo</th><th class="dash2-left">Para onde foi (unidades)</th></tr></thead>
        <tbody>${lots.map((lot) => `
          <tr>
            <td><button type="button" class="dash2-link" data-dash2-lot-pick="${escapeHtml(lot.id)}">${escapeHtml(lot.name)}</button>${lot.fornecedor ? `<small class="dash2-sub">${escapeHtml(lot.fornecedor)}</small>` : ""}</td>
            <td>${dash2Int(lot.quantity)}</td>
            <td><strong>${money(lot.value)}</strong></td>
            <td class="dash2-muted">${money(lot.cost)}</td>
            <td class="dash2-left"><div class="dash2-chips">${lot.destinations.map((row) => `<span>${escapeHtml(dash2DestinationLabel(row.destination, overview))} <b>${dash2Int(row.quantity)}</b></span>`).join("")}</div></td>
          </tr>
        `).join("")}</tbody>
      </table>
    </div>
  `;
}

function dash2DestinationsMarkup(overview) {
  const rows = overview.destinations || [];
  const totals = overview.destinationTotals || {};
  return `
    <section class="dash2-card">
      <div class="dash2-card-head">
        <h4 class="dash2-h">Valor da triagem por destino</h4>
        <p>Canais normais separados do RMA, que segue em bag para venda direta em lote.</p>
      </div>
      <div class="dash2-split">
        <div class="is-good"><span>Canais normais</span><b>${dash2Money(totals.saleableValue)}</b></div>
        <div class="is-neutral"><span>RMA · venda direta em lote</span><b>${dash2Money(totals.rmaValue)}</b></div>
      </div>
      ${rows.length ? `
        <div class="dash2-table-scroll">
          <table class="dash2-table">
            <thead><tr><th>Destino</th><th>Itens</th><th>Venda</th><th>Custo</th></tr></thead>
            <tbody>${rows.map((row) => `
              <tr><td>${escapeHtml(dash2Label(row.destination))}</td><td>${dash2Int(row.total)}</td><td><strong>${money(row.value)}</strong></td><td class="dash2-muted">${money(row.cost)}</td></tr>
            `).join("")}</tbody>
          </table>
        </div>
      ` : '<p class="dash2-empty">Nenhum item triado no período.</p>'}
    </section>
  `;
}

function dash2TeamMarkup(overview) {
  const rows = overview.team || [];
  return `
    <section class="dash2-card">
      <div class="dash2-card-head">
        <h4 class="dash2-h">Equipe</h4>
        <p>Cada pessoa medida na etapa em que trabalhou. A conta principal não entra.</p>
      </div>
      ${rows.length ? `
        <div class="dash2-table-scroll">
          <table class="dash2-table">
            <thead><tr><th>Operador</th><th class="dash2-left">Etapa</th><th>Itens</th><th>Dias</th><th>Itens/dia</th></tr></thead>
            <tbody>${rows.map((row) => `
              <tr><td><strong>${escapeHtml(row.name)}</strong></td><td class="dash2-muted dash2-left">${escapeHtml(row.stageLabel)}</td><td>${dash2Int(row.items)}</td><td>${dash2Int(row.days)}</td><td><strong>${dash2Rate(row.perDay)}</strong></td></tr>
            `).join("")}</tbody>
          </table>
        </div>
      ` : '<p class="dash2-empty">Nenhuma atividade de operador no período.</p>'}
    </section>
  `;
}

function operationalPercent(done, total) {
  const totalNumber = Number(total || 0);
  if (!totalNumber) return 0;
  return Math.max(0, Math.min(100, Math.round((Number(done || 0) / totalNumber) * 100)));
}

function defaultOperationalDateFilter() {
  const today = new Date();
  return {
    startDate: formatInputDate(today),
    endDate: formatInputDate(today)
  };
}

function normalizeOperationalDateFilter(filter = {}) {
  let startDate = filter.startDate || "";
  let endDate = filter.endDate || "";
  if (startDate && endDate && startDate > endDate) [startDate, endDate] = [endDate, startDate];
  state.operationalDateFilter = { startDate, endDate };
  return state.operationalDateFilter;
}

function operationalDateFilterMarkup(filter) {
  return `
    <form class="operational-date-filter" id="operationalDateFilter">
      <div class="operational-date-filter-title">
        <strong>Filtro do dashboard</strong>
        <span class="muted">${escapeHtml(operationalDateFilterLabel(filter))}</span>
      </div>
      <div class="operational-date-filter-fields">
        <button type="button" class="ghost" data-operational-period="today">Hoje</button>
        <button type="button" class="ghost" data-operational-period="7">7 dias</button>
        <button type="button" class="ghost" data-operational-period="30">30 dias</button>
        <label>Inicio<input type="date" name="startDate" value="${escapeHtml(filter.startDate)}" /></label>
        <label>Fim<input type="date" name="endDate" value="${escapeHtml(filter.endDate)}" /></label>
        <button type="submit">Aplicar</button>
      </div>
    </form>
  `;
}

function operationalDateFilterLabel(filter) {
  if (!filter.startDate && !filter.endDate) return "Todo o historico";
  if (filter.startDate === filter.endDate) return formatShortDate(filter.startDate);
  return `${formatShortDate(filter.startDate)} ate ${formatShortDate(filter.endDate)}`;
}

function handleOperationalDashboardSubmit(event) {
  if (!event.target.matches("#operationalDateFilter")) return;
  event.preventDefault();
  applyOperationalDateFilterFromForm(event.target);
}

function handleOperationalDashboardChange(event) {
  const lotSelect = event.target.closest("[data-dash2-lot]");
  if (lotSelect) {
    dash2ShipState().lot = lotSelect.value || "all";
    dash2ShipState().destination = "all";
    renderOperationalDashboard();
    return;
  }
  if (!event.target.closest("#operationalDateFilter") || !event.target.matches('input[type="date"]')) return;
  applyOperationalDateFilterFromForm(event.target.form);
}

function applyOperationalDateFilterFromForm(form) {
  const data = new FormData(form);
  state.operationalDateFilter = normalizeOperationalDateFilter({
    startDate: data.get("startDate") || "",
    endDate: data.get("endDate") || ""
  });
  loadOperationalDashboard();
}

function operationalAverageText(total, period = {}, label = "por dia") {
  const days = Number(period.days || 0);
  if (!period.isPeriod || days <= 1) return "";
  const average = Number(total || 0) / days;
  const formatted = label.includes("venda") ? money(average) : formatDecimal(average);
  return ` - media ${formatted} ${label}`;
}

function operationalAverageMoneyPairText(value, cost, period = {}) {
  const days = Number(period.days || 0);
  if (!period.isPeriod || days <= 1) return "";
  return ` - media ${money(Number(value || 0) / days)} venda/dia, ${money(Number(cost || 0) / days)} custo/dia`;
}

function operationalSectorsMarkup(sectors = []) {
  if (!sectors.length) return '<p class="muted">Sem setores com movimentacao.</p>';
  const maxValue = Math.max(...sectors.map((sector) => Number(sector.value || 0)), 1);
  return `
    <div class="operational-sector-chart">
      ${sectors.map((sector) => {
        const valuePercent = Math.max(3, Math.round((Number(sector.value || 0) / maxValue) * 100));
        const progress = operationalPercent(sector.completed || 0, sector.quantity || 0);
        return `
          <article>
            <div>
              <strong>${escapeHtml(sector.name || "")}</strong>
              <span>${money(sector.value || 0)}</span>
            </div>
            <div class="operational-bar"><span style="width: ${valuePercent}%"></span></div>
            <small>Custo ${money(sector.cost || 0)} - ${sector.completed || 0}/${sector.quantity || 0} concluidos - ${sector.pending || 0} pendentes - ${progress}%${operationalAverageText(sector.completed || 0, state.operationalStats?.period || {}, "itens/dia")}${operationalAverageMoneyPairText(sector.value || 0, sector.cost || 0, state.operationalStats?.period || {})}</small>
          </article>
        `;
      }).join("")}
    </div>
  `;
}

function operationalTriageDestinationsMarkup(destinations = []) {
  if (!destinations.length) return '<p class="muted">Nenhuma triagem registrada.</p>';
  const maxTotal = Math.max(...destinations.map((destination) => Number(destination.total || 0)), 1);
  return `
    <div class="operational-sector-chart operational-destination-chart">
      ${destinations.map((destination) => {
        const percent = Math.max(4, Math.round((Number(destination.total || 0) / maxTotal) * 100));
        return `
          <article>
            <div>
              <strong>${escapeHtml(destinationLabel(destination.destination || ""))}</strong>
              <span>${destination.total || 0} itens</span>
            </div>
            <div class="operational-bar operational-bar-alt"><span style="width: ${percent}%"></span></div>
            <small>Venda ${money(destination.totalValue || 0)} - Custo ${money(destination.totalCost || 0)}${operationalAverageText(destination.total || 0, state.operationalStats?.period || {}, "itens/dia")}${operationalAverageMoneyPairText(destination.totalValue || 0, destination.totalCost || 0, state.operationalStats?.period || {})}</small>
          </article>
        `;
      }).join("")}
    </div>
  `;
}

function operationalTransferDestinationsMarkup(destinations = []) {
  if (!destinations.length) return '<p class="muted">Nenhum agrupamento registrado.</p>';
  const maxValue = Math.max(...destinations.map((destination) => Number(destination.value || 0)), 1);
  return `
    <div class="operational-sector-chart operational-destination-chart">
      ${destinations.map((destination) => {
        const percent = Math.max(4, Math.round((Number(destination.value || 0) / maxValue) * 100));
        return `
          <article>
            <div>
              <strong>${escapeHtml(destination.destination || "Sem destino")}</strong>
              <span>${money(destination.value || 0)}</span>
            </div>
            <div class="operational-bar operational-bar-alt"><span style="width: ${percent}%"></span></div>
            <small>${destination.total || 0} remessas - ${destination.quantity || 0} unidades - ${destination.pending || 0} pendentes - Custo ${money(destination.cost || 0)}</small>
          </article>
        `;
      }).join("")}
    </div>
  `;
}

function operationalMaterialDestinationsMarkup(destinations = []) {
  if (!destinations.length) return '<p class="muted">Nenhum material destinado no periodo.</p>';
  const maxValue = Math.max(...destinations.map((destination) => Number(destination.value || 0)), 1);
  return `
    <div class="operational-sector-chart operational-destination-chart">
      ${destinations.map((destination) => {
        const percent = Math.max(4, Math.round((Number(destination.value || 0) / maxValue) * 100));
        const transferText = `${destination.transfers || 0} remessas`;
        const triageText = `${destination.triageOnly || 0} itens so na triagem`;
        return `
          <article>
            <div>
              <strong>${escapeHtml(destination.destination || "Sem destino")}</strong>
              <span>${money(destination.value || 0)}</span>
            </div>
            <div class="operational-bar operational-bar-alt"><span style="width: ${percent}%"></span></div>
            <small>${transferText} - ${triageText} - ${destination.quantity || 0} unidades - Custo ${money(destination.cost || 0)}</small>
          </article>
        `;
      }).join("")}
    </div>
  `;
}

function operationalTriageDiagnosisConditionsMarkup(conditions = []) {
  if (!conditions.length) return '<p class="muted">Nenhum diagnostico registrado.</p>';
  const maxTotal = Math.max(...conditions.map((condition) => Number(condition.total || 0)), 1);
  return `
    <div class="operational-sector-chart operational-destination-chart">
      ${conditions.map((condition) => {
        const percent = Math.max(4, Math.round((Number(condition.total || 0) / maxTotal) * 100));
        return `
          <article>
            <div>
              <strong>${escapeHtml(triageDiagnosisConditionLabel(condition.condition || ""))}</strong>
              <span>${condition.total || 0} itens</span>
            </div>
            <div class="operational-bar operational-bar-alt"><span style="width: ${percent}%"></span></div>
            <small>Venda ${money(condition.totalValue || 0)} - Custo ${money(condition.totalCost || 0)}</small>
          </article>
        `;
      }).join("")}
    </div>
  `;
}

function tvDashboardUrl() {
  return state.tvDashboardToken ? `${location.origin}/tv/${state.tvDashboardToken}` : "";
}

// Abre o painel da TV; cria o link na primeira vez.
async function openTvDashboard() {
  // Abre a janela antes do await para o navegador nao bloquear como pop-up.
  const tvWindow = window.open("about:blank", "_blank");
  try {
    if (!state.tvDashboardToken) {
      const response = await api("/api/dashboard/tv-link", { method: "POST" });
      state.tvDashboardToken = response.token || null;
    }
    if (tvWindow) tvWindow.location.href = tvDashboardUrl();
    else location.href = tvDashboardUrl();
  } catch (error) {
    tvWindow?.close();
    alert(error.message || "Não foi possível abrir o painel.");
  }
}

function handleOperationalDashboardClick(event) {
  if (event.target.closest("[data-tv-link]")) {
    openTvDashboard();
    return;
  }
  const periodButton = event.target.closest("[data-operational-period]");
  if (periodButton) {
    const days = periodButton.dataset.operationalPeriod;
    const today = new Date();
    state.operationalDateFilter = {
      startDate: days === "today" ? formatInputDate(today) : formatInputDate(addDays(today, -(Number(days) - 1))),
      endDate: formatInputDate(today)
    };
    loadOperationalDashboard();
    return;
  }

  const shipDestination = event.target.closest("[data-dash2-dest]");
  if (shipDestination) {
    const value = shipDestination.dataset.dash2Dest || "all";
    dash2ShipState().destination = dash2ShipState().destination === value ? "all" : value;
    renderOperationalDashboard();
    return;
  }
  const shipMetric = event.target.closest("[data-dash2-metric]");
  if (shipMetric) {
    dash2ShipState().metric = shipMetric.dataset.dash2Metric || "quantity";
    renderOperationalDashboard();
    return;
  }
  const shipLot = event.target.closest("[data-dash2-lot-pick]");
  if (shipLot) {
    dash2ShipState().lot = shipLot.dataset.dash2LotPick || "all";
    dash2ShipState().destination = "all";
    renderOperationalDashboard();
    return;
  }

  const button = event.target.closest("[data-operational-operator-sort]");
  if (!button) return;
  const key = button.dataset.operationalOperatorSort;
  const current = state.operationalOperatorSort || { key: "lotCheckedQty", direction: "desc" };
  state.operationalOperatorSort = {
    key,
    direction: current.key === key && current.direction === "desc" ? "asc" : "desc"
  };
  renderOperationalDashboard();
}

function sortedOperationalOperators(operators = []) {
  const sort = state.operationalOperatorSort || { key: "lotCheckedQty", direction: "desc" };
  const direction = sort.direction === "asc" ? 1 : -1;
  return [...operators].sort((a, b) => {
    const left = operationalOperatorSortValue(a, sort.key);
    const right = operationalOperatorSortValue(b, sort.key);
    if (typeof left === "string" || typeof right === "string") {
      return String(left).localeCompare(String(right), "pt-BR") * direction;
    }
    return ((Number(left || 0) - Number(right || 0)) * direction) || operatorLabel(a).localeCompare(operatorLabel(b), "pt-BR");
  });
}

function operationalOperatorSortValue(operator, key) {
  if (key === "operator") return operatorLabel(operator);
  return Number(operator?.[key] || 0);
}

function operationalOperatorSortButton(key, label) {
  const sort = state.operationalOperatorSort || { key: "lotCheckedQty", direction: "desc" };
  const active = sort.key === key;
  const arrow = active ? (sort.direction === "desc" ? "↓" : "↑") : "↕";
  return `<button type="button" class="operational-sort-button ${active ? "active" : ""}" data-operational-operator-sort="${escapeHtml(key)}">${escapeHtml(label)} <span>${arrow}</span></button>`;
}

function operationalAwaitingAcceptanceText(awaiting = {}) {
  if (!Number(awaiting.total || 0)) return "Nenhum agrupamento parado. Todos os destinos confirmaram o recebimento.";
  const parts = [`${awaiting.quantity || 0} unidades`, `venda ${money(awaiting.value || 0)}`];
  if (Number(awaiting.stale || 0)) parts.push(`${awaiting.stale} ha mais de ${awaiting.staleDays || 7} dias`);
  if (awaiting.oldestCreatedAt) parts.push(`mais antigo de ${formatDateTime(awaiting.oldestCreatedAt)}`);
  const destinations = (awaiting.destinations || []).slice(0, 4).map((row) => `${row.destination}: ${row.total}`);
  return `${parts.join(" - ")}.${destinations.length ? ` ${destinations.join(" · ")}` : ""}`;
}

function operationalTransferStatusSummary(statusCounts = {}) {
  const labels = Object.entries(statusCounts)
    .filter(([, total]) => Number(total || 0) > 0)
    .map(([status, total]) => `${transferStatusLabel(status)}: ${total}`);
  return labels.length ? labels.join(" · ") : "Sem estruturas";
}

function operationalOperatorsMarkup(operators = []) {
  if (!operators.length) return '<p class="muted">Nenhum operador com movimentacao.</p>';
  const sortedOperators = sortedOperationalOperators(operators);
  return `
    <div class="operational-dashboard-table operational-operator-table">
      <div class="operational-dashboard-row operational-dashboard-head">
        <span>${operationalOperatorSortButton("operator", "Operador")}</span>
        <span>${operationalOperatorSortButton("todayLotSkus", "SKUs hoje")}</span>
        <span>${operationalOperatorSortButton("todayLotValue", "Venda hoje")}</span>
        <span>${operationalOperatorSortButton("lotCheckedQty", "Qtd bipada")}</span>
        <span>${operationalOperatorSortButton("lotCheckedValue", "Venda bipada")}</span>
        <span>${operationalOperatorSortButton("lotCheckedCost", "Custo bipado")}</span>
        <span>${operationalOperatorSortButton("transferReceived", "Qtd conferida")}</span>
        <span>${operationalOperatorSortButton("transferReceivedValue", "Venda conf.")}</span>
        <span>${operationalOperatorSortButton("transferReceivedCost", "Custo conf.")}</span>
        <span>${operationalOperatorSortButton("triageValue", "Triagem")}</span>
        <span>${operationalOperatorSortButton("triageCost", "Custo triagem")}</span>
      </div>
      ${sortedOperators.map((operator) => `
        <div class="operational-dashboard-row">
          <strong>${escapeHtml(operatorLabel(operator))}</strong>
          <span>${operator.todayLotSkus || 0}<small>${operator.todayLotQty || 0} un.</small></span>
          <span>${money(operator.todayLotValue || 0)}<small>Custo ${money(operator.todayLotCost || 0)}</small></span>
          <span>${operator.lotCheckedQty || 0}</span>
          <span>${money(operator.lotCheckedValue || 0)}</span>
          <span>${money(operator.lotCheckedCost || 0)}</span>
          <span>${operator.transferReceived || 0}</span>
          <span>${money(operator.transferReceivedValue || 0)}</span>
          <span>${money(operator.transferReceivedCost || 0)}</span>
          <span>${operator.triageCount || 0}<small>Venda ${money(operator.triageValue || 0)}</small></span>
          <span>${money(operator.triageCost || 0)}</span>
        </div>
      `).join("")}
    </div>
  `;
}

function operationalTransfersMarkup(transfers = []) {
  if (!transfers.length) return '<p class="muted">Nenhuma entrada de loja conferida.</p>';
  return `
    <div class="operational-dashboard-table operational-transfer-table">
      <div class="operational-dashboard-row operational-dashboard-head">
        <span>Estrutura</span>
        <span>Status</span>
        <span>Qtd conferida</span>
        <span>Venda conferida</span>
        <span>Custo conferido</span>
        <span>Operador</span>
      </div>
      ${transfers.map((transfer) => `
        <div class="operational-dashboard-row">
          <strong>${escapeHtml(transfer.name || "")}<small>${escapeHtml(transfer.depositoOrigem || "")} -> ${escapeHtml(transfer.depositoDestino || "")}</small></strong>
          <span>${escapeHtml(transferStatusLabel(transfer.status, transfer))}<small>${formatDate(transfer.createdAt)}</small></span>
          <span>${transfer.received || 0}<small>de ${transfer.planned || 0} planejadas</small></span>
          <span>${money(transfer.receivedValue || 0)}</span>
          <span>${money(transfer.receivedCost || 0)}</span>
          <span>${escapeHtml(operatorLabel(transfer.operator || {}))}</span>
        </div>
      `).join("")}
    </div>
  `;
}

function operationalLotsMarkup(lots = []) {
  if (!lots.length) return '<p class="muted">Nenhum lote criado.</p>';
  return `
    <div class="operational-dashboard-table operational-lot-table">
      <div class="operational-dashboard-row operational-dashboard-head">
        <span>Lote</span>
        <span>Fornecedor</span>
        <span>SKUs</span>
        <span>Qtd</span>
        <span>Venda</span>
        <span>Custo</span>
        <span>Criado</span>
      </div>
      ${lots.map((lot) => `
        <div class="operational-dashboard-row">
          <strong>${escapeHtml(lot.name || "")}</strong>
          <span>${escapeHtml(lot.fornecedor || "")}</span>
          <span>${lot.skus || 0}</span>
          <span>${lot.expected || 0}</span>
          <span>${money(lot.value || 0)}</span>
          <span>${money(lot.cost || 0)}</span>
          <span>${formatDate(lot.createdAt)}</span>
        </div>
      `).join("")}
    </div>
  `;
}

async function loadOperators() {
  try {
    if (!state.operatorDateFilter) state.operatorDateFilter = defaultOperatorDateFilter();
    const params = new URLSearchParams();
    if (state.operatorDateFilter.startDate) params.set("startDate", state.operatorDateFilter.startDate);
    if (state.operatorDateFilter.endDate) params.set("endDate", state.operatorDateFilter.endDate);
    const response = await api(`/api/operators?${params.toString()}`);
    state.operators = response.operators || [];
    renderOperators();
  } catch (error) {
    $("#operatorMessage").textContent = error.message;
  }
}

function renderOperators() {
  const wrapper = $("#operatorList");
  const filter = normalizeOperatorDateFilter(state.operatorDateFilter);
  if (!state.operators.length) {
    wrapper.innerHTML = `
      <section class="operator-dashboard">
        ${operatorDateFilterMarkup(filter)}
        <p class="empty">Nenhum operador cadastrado.</p>
      </section>
    `;
    return;
  }
  // Login "So laudos" aparece no fim da lista (senha, excluir), mas nao conta no desempenho da equipe.
  const todos = state.operators.map(operatorViewModel);
  const operators = todos.filter((operator) => operator.role !== "laudo_viewer");
  const soLaudos = todos.filter((operator) => operator.role === "laudo_viewer");
  const totals = operators.reduce((acc, operator) => {
    acc.activity += operator.activity;
    acc.logins += operator.logins;
    acc.searches += operator.searches;
    acc.bippedItems += operator.bippedItems;
    acc.scans += operator.scans;
    acc.registrationScans += operator.registrationScans;
    acc.transferScans += operator.transferScans;
    acc.creates += operator.creates;
    acc.lotViews += operator.lotViews;
    acc.palletViews += operator.palletViews;
    acc.productionErrors += operator.productionErrors;
    acc.activeOperators += operator.activity > 0 ? 1 : 0;
    if (!acc.lastActivityAt || (operator.lastActivityAt && operator.lastActivityAt > acc.lastActivityAt)) {
      acc.lastActivityAt = operator.lastActivityAt;
    }
    if (!acc.bestDay || operator.bestDayTotal > acc.bestDay.total) {
      acc.bestDay = {
        total: operator.bestDayTotal,
        date: operator.bestDayDate,
        operatorName: operator.name
      };
    }
    return acc;
  }, { activity: 0, logins: 0, searches: 0, bippedItems: 0, scans: 0, registrationScans: 0, transferScans: 0, creates: 0, lotViews: 0, palletViews: 0, productionErrors: 0, activeOperators: 0, bestDay: null, lastActivityAt: null });
  const topOperators = [...operators]
    .sort(compareOperatorPerformance)
    .slice(0, 3);
  const leader = topOperators[0];
  const periodDays = operatorPeriodDays(filter);
  const lineEntryPerDay = periodDays ? totals.bippedItems / periodDays : 0;
  const lineCreatesPerDay = periodDays ? totals.creates / periodDays : 0;
  const entryPerActiveOperatorDay = totals.activeOperators && periodDays ? totals.bippedItems / totals.activeOperators / periodDays : 0;
  const createsPerActiveOperatorDay = totals.activeOperators && periodDays ? totals.creates / totals.activeOperators / periodDays : 0;

  wrapper.innerHTML = `
    <section class="operator-dashboard">
      ${operatorDateFilterMarkup(filter)}

      <div class="operator-metrics">
        <article class="operator-metric">
          <span>Entrada total</span>
          <strong>${totals.bippedItems}</strong>
          <small>${totals.registrationScans} bipados encontrados + ${totals.creates} cadastros</small>
        </article>
        <article class="operator-metric">
          <span>Cadastros feitos</span>
          <strong>${totals.creates}</strong>
          <small>${formatDecimal(lineCreatesPerDay)} cadastros/dia na linha</small>
        </article>
        <article class="operator-metric">
          <span>Bipados encontrados</span>
          <strong>${totals.registrationScans}</strong>
          <small>Itens de entrada ja existentes no cadastro</small>
        </article>
        <article class="operator-metric">
          <span>Itens transferidos</span>
          <strong>${totals.transferScans}</strong>
          <small>Fluxo separado, nao entra na capacidade de entrada</small>
        </article>
        <article class="operator-metric">
          <span>Capacidade da linha</span>
          <strong>${formatDecimal(lineEntryPerDay)}</strong>
          <small>entradas/dia no periodo selecionado</small>
        </article>
        <article class="operator-metric">
          <span>Capacidade por operador</span>
          <strong>${formatDecimal(entryPerActiveOperatorDay)}</strong>
          <small>entradas por operador ativo/dia</small>
        </article>
        <article class="operator-metric">
          <span>Melhor dia de um operador</span>
          <strong>${totals.bestDay?.total || 0}</strong>
          <small>${totals.bestDay?.operatorName ? `${escapeHtml(totals.bestDay.operatorName)}${totals.bestDay.date ? ` - ${formatShortDate(totals.bestDay.date)}` : ""}` : "Sem atividade"}</small>
        </article>
        <article class="operator-metric">
          <span>Erros producao</span>
          <strong>${totals.productionErrors}</strong>
          <small>divergencias reportadas</small>
        </article>
      </div>

      <div class="operator-capacity">
        <div>
          <span>Linha de producao</span>
          <strong>${formatDecimal(lineEntryPerDay)} entradas/dia</strong>
          <small>${totals.bippedItems} entradas em ${periodDays || 0} dias do calendario</small>
        </div>
        <div>
          <span>Cadastro manual</span>
          <strong>${formatDecimal(lineCreatesPerDay)} cadastros/dia</strong>
          <small>${formatDecimal(createsPerActiveOperatorDay)} por operador ativo/dia</small>
        </div>
        <div>
          <span>Operadores ativos</span>
          <strong>${totals.activeOperators}/${operators.length}</strong>
          <small>com atividade no periodo filtrado</small>
        </div>
        <div>
          <span>Melhor capacidade individual</span>
          <strong>${leader ? formatDecimal(leader.averagePerDay) : "0"}</strong>
          <small>${leader ? `${escapeHtml(leader.name)} em entradas/dia ativo` : "Sem atividade"}</small>
        </div>
      </div>

      <div class="operator-podium">
        ${topOperators.map(operatorPodiumCard).join("")}
      </div>

      <div class="operator-table">
        <div class="operator-row operator-row-head">
          <span>#</span>
          <span>Operador</span>
          <span>Cod.</span>
          <span>Logins</span>
          <span>Buscas</span>
          <span>Entrada total</span>
          <span>Bipados</span>
          <span>Bip. transf.</span>
          <span>Cadastros</span>
          <span>Lotes</span>
          <span>Pallets</span>
          <span>Erros</span>
          <span>Dias trab.</span>
          <span>Entrada/dia</span>
          <span>Ultima ativ.</span>
          <span>Ações</span>
          <span>Senha</span>
        </div>
        ${[...operators.sort(compareOperatorPerformance), ...soLaudos]
          .map(operatorTableRow)
          .join("")}
      </div>
    </section>
  `;
}

function compareOperatorPerformance(a, b) {
  return b.bippedItems - a.bippedItems
    || b.registrationScans - a.registrationScans
    || b.creates - a.creates
    || b.activity - a.activity
    || b.scans - a.scans
    || b.lotViews - a.lotViews
    || a.name.localeCompare(b.name, "pt-BR");
}

function defaultOperatorDateFilter() {
  const today = new Date();
  return {
    startDate: formatInputDate(addDays(today, -6)),
    endDate: formatInputDate(today)
  };
}

function operatorPeriodDays(filter) {
  if (!filter.startDate || !filter.endDate) return 0;
  const start = new Date(`${filter.startDate}T00:00:00`);
  const end = new Date(`${filter.endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  return Math.max(1, Math.round((end - start) / 86400000) + 1);
}

function formatDecimal(value) {
  return Number(value || 0).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
}

function operatorDailyAverage(total, activeDays) {
  return activeDays ? Number(total || 0) / activeDays : 0;
}

function formatShortDate(value) {
  if (!value) return "--";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? "--" : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function normalizeOperatorDateFilter(filter = {}) {
  let startDate = filter.startDate || "";
  let endDate = filter.endDate || "";
  if (startDate && endDate && startDate > endDate) [startDate, endDate] = [endDate, startDate];
  state.operatorDateFilter = { startDate, endDate };
  return state.operatorDateFilter;
}

function operatorDateFilterMarkup(filter) {
  return `
    <form class="operator-filter" id="operatorDateFilter">
      <div class="operator-filter-title">
        <span aria-hidden="true">!</span>
        <strong>Desempenho da Equipe</strong>
      </div>
      <div class="operator-filter-fields">
        <label>
          Data inicial
          <input type="date" name="startDate" value="${escapeHtml(filter.startDate)}" />
        </label>
        <label>
          Data final
          <input type="date" name="endDate" value="${escapeHtml(filter.endDate)}" />
        </label>
        <button type="button" class="ghost" data-operator-period="today">Hoje</button>
        <button type="button" class="ghost" data-operator-period="7">7 dias</button>
        <button type="button" class="ghost" data-operator-period="30">30 dias</button>
        <button type="submit" class="ghost operator-refresh" aria-label="Atualizar desempenho">Atualizar</button>
      </div>
    </form>
  `;
}

function handleOperatorFilterSubmit(event) {
  if (!event.target.matches("#operatorDateFilter")) return;
  event.preventDefault();
  applyOperatorFilterFromForm(event.target);
}

function handleOperatorFilterChange(event) {
  if (!event.target.closest("#operatorDateFilter") || !event.target.matches('input[type="date"]')) return;
  applyOperatorFilterFromForm(event.target.form);
}

function handleOperatorFilterClick(event) {
  const editButton = event.target.closest("[data-edit-operator]");
  if (editButton) {
    const operator = state.operators.map(operatorViewModel).find((item) => item.id === editButton.dataset.editOperator);
    if (operator) openOperatorEditModal(operator);
    return;
  }

  const deleteButton = event.target.closest("[data-delete-operator]");
  if (deleteButton) {
    const operator = state.operators.map(operatorViewModel).find((item) => item.id === deleteButton.dataset.deleteOperator);
    if (operator) deleteOperator(operator, deleteButton);
    return;
  }

  const permissionsButton = event.target.closest("[data-open-operator-permissions]");
  if (permissionsButton) {
    const operator = state.operators.map(operatorViewModel).find((item) => item.id === permissionsButton.dataset.openOperatorPermissions);
    if (operator) openOperatorPermissionsModal(operator);
    return;
  }

  const transferButton = event.target.closest("[data-toggle-operator-transfer]");
  if (transferButton) {
    transferButton.disabled = true;
    $("#operatorMessage").textContent = "";
    try {
      api(`/api/operators/${encodeURIComponent(transferButton.dataset.toggleOperatorTransfer)}/transfer-access`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transferAccess: transferButton.dataset.transferAccess === "true" })
      })
        .then(async () => {
          $("#operatorMessage").style.color = "#0f766e";
          $("#operatorMessage").textContent = "Permissao de transferencia do operador atualizada.";
          await loadOperators();
        })
        .catch((error) => {
          $("#operatorMessage").style.color = "";
          $("#operatorMessage").textContent = error.message;
        })
        .finally(() => {
          transferButton.disabled = false;
        });
    } catch {
      transferButton.disabled = false;
    }
    return;
  }

  const triageButton = event.target.closest("[data-toggle-operator-triage]");
  if (triageButton) {
    triageButton.disabled = true;
    $("#operatorMessage").textContent = "";
    try {
      api(`/api/operators/${encodeURIComponent(triageButton.dataset.toggleOperatorTriage)}/triage-access`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ triageAccess: triageButton.dataset.triageAccess === "true" })
      })
        .then(async () => {
          $("#operatorMessage").style.color = "#0f766e";
          $("#operatorMessage").textContent = "Permissao de triagem do operador atualizada.";
          await loadOperators();
        })
        .catch((error) => {
          $("#operatorMessage").style.color = "";
          $("#operatorMessage").textContent = error.message;
        })
        .finally(() => {
          triageButton.disabled = false;
        });
    } catch {
      triageButton.disabled = false;
    }
    return;
  }

  const operatorStatsButton = event.target.closest("[data-toggle-operator-stats]");
  if (operatorStatsButton) {
    operatorStatsButton.disabled = true;
    $("#operatorMessage").textContent = "";
    try {
      api(`/api/operators/${encodeURIComponent(operatorStatsButton.dataset.toggleOperatorStats)}/operator-stats-access`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operatorStatsAccess: operatorStatsButton.dataset.operatorStatsAccess === "true" })
      })
        .then(async () => {
          $("#operatorMessage").style.color = "#0f766e";
          $("#operatorMessage").textContent = "Permissao de operadores e estatisticas atualizada.";
          await loadOperators();
        })
        .catch((error) => {
          $("#operatorMessage").style.color = "";
          $("#operatorMessage").textContent = error.message;
        })
        .finally(() => {
          operatorStatsButton.disabled = false;
        });
    } catch {
      operatorStatsButton.disabled = false;
    }
    return;
  }

  const button = event.target.closest("[data-operator-period]");
  if (!button) return;
  const days = button.dataset.operatorPeriod;
  const today = new Date();
  state.operatorDateFilter = {
    startDate: days === "today" ? formatInputDate(today) : formatInputDate(addDays(today, -(Number(days) - 1))),
    endDate: formatInputDate(today)
  };
  loadOperators();
}

function applyOperatorFilterFromForm(form) {
  const data = new FormData(form);
  state.operatorDateFilter = normalizeOperatorDateFilter({
    startDate: data.get("startDate") || "",
    endDate: data.get("endDate") || ""
  });
  loadOperators();
}

function operatorViewModel(operator) {
  const stats = operator.stats || {};
  const logins = stats.logins || 0;
  const searches = stats.searches || 0;
  const scans = stats.scans || 0;
  const registrationScans = stats.registrationScans ?? scans;
  const transferScans = stats.transferScans || 0;
  const creates = stats.creates || 0;
  const entryItems = stats.entryItems ?? (registrationScans + creates);
  const lotViews = stats.lotViews || 0;
  const palletViews = stats.palletViews || 0;
  const productionErrors = stats.productionErrors || 0;
  const dailyTotals = stats.dailyTotals || {};
  const entryDailyTotals = stats.entryDailyTotals && Object.keys(stats.entryDailyTotals).length ? stats.entryDailyTotals : dailyTotals;
  const createDailyTotals = stats.createDailyTotals || {};
  const activeDays = Object.values(entryDailyTotals).filter((total) => Number(total || 0) > 0).length;
  const createActiveDays = Object.values(createDailyTotals).filter((total) => Number(total || 0) > 0).length;
  const bestDay = Object.entries(entryDailyTotals).reduce((best, [date, total]) => {
    const normalizedTotal = Number(total || 0);
    if (!best || normalizedTotal > best.total) return { date, total: normalizedTotal };
    return best;
  }, null);
  const activity = logins + searches + scans + creates + lotViews + palletViews + productionErrors;
  return {
    id: operator.id || "",
    role: operator.role,
    name: operator.name || "Operador",
    email: operator.email || "",
    operatorCode: operator.operatorCode || "",
    acceptedDeposits: normalizeAcceptedDeposits(operator.acceptedDeposits || []),
    triageAccess: Boolean(operator.triageAccess),
    transferAccess: Boolean(operator.transferAccess),
    stockTransferAcceptanceAccess: Boolean(operator.stockTransferAcceptanceAccess),
    operatorStatsAccess: Boolean(operator.operatorStatsAccess),
    largeQrLabelAccess: Boolean(operator.largeQrLabelAccess),
    viewSalePriceAccess: Boolean(operator.viewSalePriceAccess),
    viewCostPriceAccess: Boolean(operator.viewCostPriceAccess),
    logins,
    searches,
    scans,
    registrationScans,
    transferScans,
    creates,
    lotViews,
    palletViews,
    productionErrors,
    activeDays,
    averagePerDay: operatorDailyAverage(entryItems, activeDays),
    manualAveragePerDay: operatorDailyAverage(creates, createActiveDays || activeDays),
    bestDayDate: bestDay?.date || "",
    bestDayTotal: bestDay?.total || 0,
    bippedItems: entryItems,
    activity,
    lastActivityAt: stats.lastActivityAt || null
  };
}

function operatorPodiumCard(operator, index) {
  const rank = index + 1;
  const rankClass = rank === 1 ? "gold" : rank === 2 ? "silver" : "bronze";
  return `
    <article class="operator-podium-card ${rankClass}">
      <div class="operator-medal">${rank}</div>
      <strong>${escapeHtml(operator.name)}</strong>
      <span>${escapeHtml(operator.operatorCode || operator.email)}</span>
      <b>${operator.bippedItems}</b>
      <small>${operator.registrationScans} bipados + ${operator.creates} cadastros</small>
      <em>${formatDecimal(operator.averagePerDay)} itens/dia</em>
      <small>${operator.bippedItems} entradas / ${operator.activeDays || 0} dias · ${formatDecimal(operator.manualAveragePerDay)} cadastros/dia</small>
    </article>
  `;
}

function operatorTableRow(operator, index) {
  return `
    <div class="operator-row" data-operator-id="${escapeHtml(operator.id)}">
      <span>${index + 1}</span>
      <span>
        <strong>${escapeHtml(operator.name)}</strong>
        <small>${escapeHtml(operator.email)}${operator.role === "laudo_viewer" ? " · Só laudos" : ""}</small>
      </span>
      <strong>${escapeHtml(operator.operatorCode || "--")}</strong>
      <span>${operator.logins}</span>
      <span>${operator.searches}</span>
      <strong>${operator.bippedItems}</strong>
      <span>${operator.registrationScans}</span>
      <span>${operator.transferScans}</span>
      <strong>${operator.creates}</strong>
      <span>${operator.lotViews}</span>
      <span>${operator.palletViews}</span>
      <strong>${operator.productionErrors}</strong>
      <strong>${operator.activeDays}</strong>
      <strong>${formatDecimal(operator.averagePerDay)}</strong>
      <span>${operator.lastActivityAt ? formatDateTime(operator.lastActivityAt) : "Sem atividade"}</span>
      <div class="operator-actions">
        ${isAccountManager() ? `<button type="button" class="ghost" data-edit-operator="${escapeHtml(operator.id)}">Editar</button>` : ""}
        ${operator.role === "laudo_viewer" ? "" : `<button type="button" class="ghost" data-open-operator-permissions="${escapeHtml(operator.id)}">Permissoes</button>`}
        ${isAccountManager() ? `<button type="button" class="ghost danger" data-delete-operator="${escapeHtml(operator.id)}">Excluir</button>` : ""}
      </div>
      ${isAccountManager() ? `<form class="operator-password-form">
        <input name="password" type="password" minlength="4" placeholder="Nova senha" aria-label="Nova senha para ${escapeHtml(operator.email)}" required />
        <button type="submit" class="ghost">Salvar</button>
      </form>` : "<span>Somente leitura</span>"}
    </div>
  `;
}

function operatorPermissionConfig(kind, operator) {
  const configs = {
    triage: {
      enabled: operator.triageAccess,
      available: Boolean(state.user?.triageAccess),
      canToggle: isAccountManager() && state.user?.triageAccess,
      label: "Triagem",
      route: "triage-access",
      bodyKey: "triageAccess"
    },
    transfer: {
      enabled: operator.transferAccess,
      available: Boolean(state.user?.transferAccess),
      canToggle: isAccountManager() && state.user?.transferAccess,
      label: "Estrutura de transferencia",
      route: "transfer-access",
      bodyKey: "transferAccess"
    },
    stockTransferAcceptance: {
      enabled: operator.stockTransferAcceptanceAccess,
      available: Boolean(state.user?.stockTransferAcceptanceAccess),
      canToggle: isAccountManager() && state.user?.stockTransferAcceptanceAccess,
      label: "Aceitar estrutura de estoque",
      route: "stock-transfer-acceptance-access",
      bodyKey: "stockTransferAcceptanceAccess"
    },
    operatorStats: {
      enabled: operator.operatorStatsAccess,
      available: Boolean(state.user?.operatorStatsAccess),
      canToggle: isAccountManager() && state.user?.operatorStatsAccess,
      label: "Operadores e estatisticas",
      route: "operator-stats-access",
      bodyKey: "operatorStatsAccess"
    },
    largeQrLabel: {
      enabled: operator.largeQrLabelAccess,
      available: Boolean(state.user?.largeQrLabelAccess),
      canToggle: isAccountManager() && state.user?.largeQrLabelAccess,
      label: "Etiqueta 100x150 QR",
      route: "large-qr-label-access",
      bodyKey: "largeQrLabelAccess"
    },
    viewSalePrice: {
      enabled: operator.viewSalePriceAccess,
      available: state.user?.viewSalePriceAccess !== false,
      canToggle: isAccountManager() && state.user?.viewSalePriceAccess !== false,
      label: "Visualizar preço de venda",
      route: "view-sale-price-access",
      bodyKey: "viewSalePriceAccess"
    },
    viewCostPrice: {
      enabled: operator.viewCostPriceAccess,
      available: state.user?.viewCostPriceAccess !== false,
      canToggle: isAccountManager() && state.user?.viewCostPriceAccess !== false,
      label: "Visualizar preço de custo",
      route: "view-cost-price-access",
      bodyKey: "viewCostPriceAccess"
    }
  };
  configs.accountAdmin = { enabled: operator.role === "account_admin", available: isAccountManager(), canToggle: isAccountManager() && operator.id !== state.user?.id, label: "Administrador da conta (gerenciar operadores)", route: "account-admin-access", bodyKey: "accountAdminAccess" };
  return configs[kind];
}

function openOperatorPermissionsModal(operator) {
  const modal = $("#decisionModal");
  const titleEl = $("#decisionTitle");
  const bodyEl = $("#decisionBody");
  const fieldsEl = $("#decisionFields");
  const actionsEl = $("#decisionActions");
  const permissions = ["accountAdmin", "triage", "transfer", "stockTransferAcceptance", "operatorStats", "largeQrLabel", "viewSalePrice", "viewCostPrice"]
    .map((kind) => ({ kind, ...operatorPermissionConfig(kind, operator) }))
    .filter((permission) => permission.available);
  const knownDeposits = [...new Set([
    ...triageAvailableDepositNames(),
    ...(operator.acceptedDeposits || [])
  ].map((name) => String(name || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const acceptedDepositKeys = new Set(normalizeAcceptedDeposits(operator.acceptedDeposits || []).map(normalizeLooseText));

  const cleanup = () => {
    modal.classList.add("hidden");
    modal.onkeydown = null;
    fieldsEl.onclick = null;
    fieldsEl.onsubmit = null;
    actionsEl.onclick = null;
    titleEl.textContent = "";
    bodyEl.innerHTML = "";
    fieldsEl.innerHTML = "";
    actionsEl.innerHTML = "";
  };

  titleEl.textContent = "Permissoes";
  bodyEl.innerHTML = `
    <div class="decision-body-row">
      <span>Operador</span>
      <strong>${escapeHtml(operator.name)}</strong>
    </div>
    <div class="decision-body-row">
      <span>Codigo</span>
      <strong>${escapeHtml(operator.operatorCode || operator.email)}</strong>
    </div>
  `;
  fieldsEl.innerHTML = `
    <div class="operator-permissions-list">
      ${permissions.map((permission) => `
        <div class="operator-permission-row">
          <div>
            <strong>${escapeHtml(permission.label)}</strong>
            <span>${permission.enabled ? "Liberada" : "Bloqueada"}</span>
          </div>
          ${permission.canToggle ? `<button type="button" class="ghost access-toggle ${permission.enabled ? "is-enabled" : "is-disabled"}" data-modal-operator-permission="${escapeHtml(permission.kind)}" data-permission-value="${permission.enabled ? "false" : "true"}">${permission.enabled ? "Bloquear" : "Liberar"}</button>` : `<span class="permission-status ${permission.enabled ? "is-enabled" : "is-disabled"}">${permission.enabled ? "Liberada" : "Bloqueada"}</span>`}
        </div>
      `).join("")}
    </div>
    ${state.user?.stockTransferAcceptanceAccess ? `
      <form class="operator-permissions-list" data-operator-deposits-form>
        <div class="operator-permission-row">
          <div>
            <strong>Depositos de aceite</strong>
            <span>${operator.acceptedDeposits?.length ? operator.acceptedDeposits.join(", ") : "Nenhum deposito liberado"}</span>
          </div>
          <button type="submit" class="ghost access-toggle">Salvar depositos</button>
        </div>
        ${knownDeposits.length ? `
          <div class="triage-deposit-choices">
            ${knownDeposits.map((deposit) => `
              <label class="triage-deposit-chip ${acceptedDepositKeys.has(normalizeLooseText(deposit)) ? "selected" : ""}">
                <input type="checkbox" name="acceptedDeposits" value="${escapeHtml(deposit)}" ${acceptedDepositKeys.has(normalizeLooseText(deposit)) ? "checked" : ""} />
                ${escapeHtml(deposit)}
              </label>
            `).join("")}
          </div>
        ` : ""}
        <label>Outros depositos
          <textarea name="extraAcceptedDeposits" rows="3" placeholder="Um deposito por linha">${escapeHtml((operator.acceptedDeposits || []).filter((deposit) => !knownDeposits.some((known) => normalizeLooseText(known) === normalizeLooseText(deposit))).join("\n"))}</textarea>
        </label>
      </form>
    ` : ""}
    <p class="message" data-permission-message></p>
  `;
  actionsEl.innerHTML = '<button type="button" class="ghost" data-close-operator-permissions>Fechar</button>';

  fieldsEl.onclick = async (event) => {
    const button = event.target.closest("[data-modal-operator-permission]");
    if (!button) return;
    const permission = permissions.find((item) => item.kind === button.dataset.modalOperatorPermission);
    if (!permission) return;
    button.disabled = true;
    const message = fieldsEl.querySelector("[data-permission-message]");
    message.textContent = "";
    try {
      await updateOperatorPermission(operator.id, permission, button.dataset.permissionValue === "true");
      message.style.color = "#0f766e";
      message.textContent = "Permissao atualizada.";
      await loadOperators();
      const updated = state.operators.map(operatorViewModel).find((item) => item.id === operator.id);
      if (updated) openOperatorPermissionsModal(updated);
    } catch (error) {
      message.style.color = "";
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  fieldsEl.onsubmit = async (event) => {
    const form = event.target.closest("[data-operator-deposits-form]");
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector("button[type='submit']");
    const message = fieldsEl.querySelector("[data-permission-message]");
    const formData = new FormData(form);
    const checked = formData.getAll("acceptedDeposits");
    const extra = String(formData.get("extraAcceptedDeposits") || "").split(/\n|,|;/);
    const acceptedDeposits = normalizeAcceptedDeposits([...checked, ...extra]);
    button.disabled = true;
    message.textContent = "";
    try {
      await api(`/api/operators/${encodeURIComponent(operator.id)}/accepted-deposits`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acceptedDeposits })
      });
      message.style.color = "#0f766e";
      message.textContent = "Depositos de aceite atualizados.";
      await loadOperators();
      const updated = state.operators.map(operatorViewModel).find((item) => item.id === operator.id);
      if (updated) openOperatorPermissionsModal(updated);
    } catch (error) {
      message.style.color = "";
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  actionsEl.onclick = (event) => {
    if (event.target.closest("[data-close-operator-permissions]")) cleanup();
  };
  modal.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cleanup();
    }
  };
  modal.classList.remove("hidden");
  modal.focus();
  fieldsEl.querySelector("button:not(:disabled)")?.focus();
}

async function openOperatorEditModal(operator) {
  const values = await openDecisionModal({
    title: "Editar operador",
    rows: [
      ["Operador", operator.name],
      ["Codigo atual", String(operator.operatorCode || "-")]
    ],
    fields: [
      { name: "name", label: "Nome", value: operator.name, required: true },
      { name: "email", label: "E-mail", value: operator.email, required: true },
      { name: "operatorCode", label: "Codigo", value: String(operator.operatorCode || ""), required: true }
    ],
    actions: [
      { id: "cancel", label: "Cancelar", value: null },
      { id: "save", label: "Salvar", value: "save", primary: true }
    ],
    onSubmit: (action, formValues) => (action === "save" ? formValues : null)
  });
  if (!values) return;

  $("#operatorMessage").textContent = "";
  $("#operatorMessage").style.color = "";
  try {
    await api(`/api/operators/${encodeURIComponent(operator.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values)
    });
    await loadOperators();
    $("#operatorMessage").style.color = "#0f766e";
    $("#operatorMessage").textContent = "Operador atualizado.";
  } catch (error) {
    $("#operatorMessage").textContent = error.message;
  }
}

async function deleteOperator(operator, button) {
  const confirmed = confirm(`Excluir o operador ${operator.name}? Esta acao remove o acesso dele ao sistema.`);
  if (!confirmed) return;

  $("#operatorMessage").textContent = "";
  $("#operatorMessage").style.color = "";
  button.disabled = true;
  try {
    await api(`/api/operators/${encodeURIComponent(operator.id)}`, { method: "DELETE" });
    await loadOperators();
    $("#operatorMessage").style.color = "#0f766e";
    $("#operatorMessage").textContent = "Operador excluido.";
  } catch (error) {
    $("#operatorMessage").textContent = error.message;
    button.disabled = false;
  }
}

async function updateOperatorPermission(operatorId, permission, enabled) {
  await api(`/api/operators/${encodeURIComponent(operatorId)}/${permission.route}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ [permission.bodyKey]: enabled })
  });
}

async function handleOperatorPasswordSubmit(event) {
  if (!event.target.matches(".operator-password-form")) return;
  event.preventDefault();
  const form = event.target;
  const row = form.closest("[data-operator-id]");
  const password = new FormData(form).get("password");
  const button = form.querySelector("button");
  $("#operatorMessage").textContent = "";
  $("#operatorMessage").style.color = "";
  button.disabled = true;
  try {
    await api(`/api/operators/${encodeURIComponent(row.dataset.operatorId)}/password`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password })
    });
    form.reset();
    $("#operatorMessage").style.color = "#0f766e";
    $("#operatorMessage").textContent = "Senha do operador atualizada.";
  } catch (error) {
    $("#operatorMessage").style.color = "";
    $("#operatorMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function toggleOperatorManualForm(forceOpen) {
  const form = $("#operatorForm");
  const button = $("#operatorManualToggle");
  const open = typeof forceOpen === "boolean" ? forceOpen : form.classList.contains("hidden");
  form.classList.toggle("hidden", !open);
  button.setAttribute("aria-expanded", String(open));
  button.textContent = open ? "Fechar cadastro" : "Criar manualmente";
  if (open) schedulePrimaryInputFocus(["#operatorForm input[name='name']"]);
}

async function createOperator(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  $("#operatorMessage").textContent = "";
  button.disabled = true;
  try {
    await api("/api/operators", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    form.reset();
    toggleOperatorManualForm(false);
    $("#operatorMessage").style.color = "#0f766e";
    $("#operatorMessage").textContent = "Operador criado.";
    await loadOperators();
  } catch (error) {
    $("#operatorMessage").style.color = "";
    $("#operatorMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function generateOperatorInvite() {
  const button = $("#operatorInviteButton");
  $("#operatorMessage").textContent = "";
  button.disabled = true;
  try {
    const response = await api("/api/operator-invites", { method: "POST" });
    $("#operatorInviteResult").classList.remove("hidden");
    $("#operatorInviteUrl").value = response.url;
    $("#operatorInviteExpires").textContent = `Expira em ${formatDateTime(response.invite.expiresAt)}`;
    $("#operatorMessage").style.color = "#0f766e";
    $("#operatorMessage").textContent = "Link gerado. Envie para o operador concluir o cadastro.";
    await copyText(response.url).catch(() => null);
  } catch (error) {
    $("#operatorMessage").style.color = "";
    $("#operatorMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function copyOperatorInviteLink() {
  const url = $("#operatorInviteUrl").value;
  if (!url) return;
  try {
    await copyText(url);
    $("#operatorMessage").style.color = "#0f766e";
    $("#operatorMessage").textContent = "Link copiado.";
  } catch {
    $("#operatorInviteUrl").select();
    $("#operatorMessage").style.color = "";
    $("#operatorMessage").textContent = "Selecione e copie o link manualmente.";
  }
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const input = document.createElement("textarea");
  input.value = value;
  input.style.position = "fixed";
  input.style.left = "-9999px";
  document.body.appendChild(input);
  input.select();
  const copied = document.execCommand("copy");
  input.remove();
  if (!copied) throw new Error("Nao foi possivel copiar.");
}

async function recordOperatorActivity(action, metadata = {}) {
  if (!["operator", "account_admin"].includes(state.user?.role)) return;
  try {
    await api("/api/operator-activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, metadata })
    });
  } catch {
    // Activity tracking must not interrupt the read-only workflow.
  }
}

async function applyRouteFromLocation({ replace = false } = {}) {
  const route = parseRoute(window.location.pathname);

  if (route.view === "lotRz") {
    const lot = await selectLot(route.lotId, { push: false });
    if (lot) {
      renderUnifiedRzWorkPage(lot, route.codigoRz, { push: false });
    }
    if (replace) updateRoute(lot ? lotRzPath(route.lotId, route.codigoRz) : "/lotes", { replace: true });
    return;
  }

  if (route.view === "lot") {
    const lot = await selectLot(route.lotId, { push: false });
    if (replace) updateRoute(lot ? lotPath(route.lotId) : "/lotes", { replace: true });
    return;
  }

  if (route.view === "transfers" && !state.user?.transferAccess) {
    setMainTab(["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile", { push: false, resetSelection: true });
    if (replace) updateRoute(["operator", "account_admin"].includes(state.user?.role) ? "/lotes" : "/perfil", { replace: true });
    return;
  }

  if (route.view === "triage" && !state.user?.triageAccess) {
    setMainTab(["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile", { push: false, resetSelection: true });
    if (replace) updateRoute(["operator", "account_admin"].includes(state.user?.role) ? "/lotes" : "/perfil", { replace: true });
    return;
  }

  if (route.view === "triageView" && !state.user?.triageAccess && !state.user?.stockTransferAcceptanceAccess) {
    setMainTab(["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile", { push: false, resetSelection: true });
    if (replace) updateRoute(["operator", "account_admin"].includes(state.user?.role) ? "/lotes" : "/perfil", { replace: true });
    return;
  }

  if (route.view === "triageView") {
    setMainTab("triage", { push: false, triageViewOnly: true });
    await showTriageItemView(route.triageCode);
    if (replace) updateRoute(`/laudo/${encodeURIComponent(route.triageCode)}`, { replace: true });
    return;
  }

  if (route.view === "expedition" && !state.user?.transferAccess) {
    setMainTab(["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile", { push: false, resetSelection: true });
    if (replace) updateRoute(["operator", "account_admin"].includes(state.user?.role) ? "/lotes" : "/perfil", { replace: true });
    return;
  }

  if (route.view === "transferAccept") {
    if (!state.user?.stockTransferAcceptanceAccess) {
      setMainTab(["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile", { push: false, resetSelection: true });
      if (replace) updateRoute(["operator", "account_admin"].includes(state.user?.role) ? "/lotes" : "/perfil", { replace: true });
      return;
    }
    await showTransferReceiveOnly({ transferLotId: route.transferLotId, publicAccess: false });
    if (replace) updateRoute(`/transferencias/${encodeURIComponent(route.transferLotId)}/${route.transferMode || "aceite"}${window.location.search}`, { replace: true });
    return;
  }

  if (route.view === "triage") applyTriageFiltersFromQuery();
  if (route.view === "transfers" && route.transferLotId) state.selectedTransferLotId = route.transferLotId;
  setMainTab(route.view, {
    push: false,
    resetSelection: route.view === "lots",
    skipTriageLoad: route.view === "triage" && Boolean(route.triageCode)
  });
  if (route.view === "triage" && route.triageCode) {
    await selectTriageItem(route.triageCode, { push: false, showLoading: true });
  }
  if (replace) {
    const canonicalPath = route.view === "triage" && route.triageCode
      ? `/triagem/${encodeURIComponent(route.triageCode)}`
      : routePathForView(route.view);
    updateRoute(canonicalPath, { replace: true });
  }
}

function parseRoute(pathname) {
  const parts = String(pathname || "/").split("/").filter(Boolean).map(decodeURIComponent);
  if (!parts.length || parts[0] === "entradas" || parts[0] === "perfil" || parts[0] === "bling") return { view: "profile" };
  if (parts[0] === "busca") return { view: "search" };
  if (parts[0] === "transferencias" && parts[1] && (parts[2] === "aceite" || parts[2] === "wms")) return { view: "transferAccept", transferLotId: parts[1], transferMode: parts[2] };
  if (parts[0] === "transferencias" && parts[1] && parts[2] === "loja") return { view: "transferReceive", transferLotId: parts[1] };
  if (parts[0] === "transferencias") return parts[1] ? { view: "transfers", transferLotId: parts[1] } : { view: "transfers" };
  if (parts[0] === "expedicao") return { view: "expedition" };
  if (parts[0] === "estoque") return { view: "stock" };
  if (parts[0] === "laudo" && parts[1]) return { view: "triageView", triageCode: parts[1] };
  if (parts[0] === "triagem" && parts[1] === "visualizar" && parts[2]) return { view: "triageView", triageCode: parts[2] };
  if (parts[0] === "triagem" && parts[1]) return { view: "triage", triageCode: parts[1] };
  if (parts[0] === "triagem") return { view: "triage" };
  if (parts[0] === "lotes" && parts[1] && parts[2] === "rz" && parts[3]) return { view: "lotRz", lotId: parts[1], codigoRz: parts[3] };
  if (parts[0] === "lotes" && parts[1]) return { view: "lot", lotId: parts[1] };
  if (parts[0] === "lotes") return { view: "lots" };
  return { view: "profile" };
}

function routePathForView(view) {
  if (view === "lots") return "/lotes";
  if (view === "search") return "/busca";
  if (view === "transfers") return "/transferencias";
  if (view === "expedition") return "/expedicao";
  if (view === "stock") return "/estoque";
  if (view === "triage") return "/triagem";
  if (view === "profile") return "/perfil";
  return "/perfil";
}

function lotPath(lotId) {
  return `/lotes/${encodeURIComponent(lotId)}`;
}

function lotRzPath(lotId, codigoRz) {
  return `${lotPath(lotId)}/rz/${encodeURIComponent(codigoRz)}`;
}

function updateRoute(path, { replace = false } = {}) {
  const next = routePath(path);
  if (window.location.href === next) return;
  window.history[replace ? "replaceState" : "pushState"]({}, "", next);
}

function setMainTab(tab, { push = true, resetSelection = false, triageViewOnly = false, skipTriageLoad = false } = {}) {
  let target = tab || "profile";
  if (target === "transfers" && !state.user?.transferAccess) target = ["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile";
  if (target === "expedition" && !state.user?.transferAccess) target = ["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile";
  if (target === "stock" && !canUseWmsStock()) target = ["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile";
  if (target === "triage" && !state.user?.triageAccess && !(triageViewOnly && state.user?.stockTransferAcceptanceAccess)) target = ["operator", "account_admin"].includes(state.user?.role) ? "lots" : "profile";
  if (resetSelection) {
    state.selectedLotId = null;
    state.previewLotId = null;
    state.selectedRz = null;
    state.selectedTransferLotId = null;
    state.selectedExpeditionOrderId = null;
    state.selectedTriageCode = null;
    renderLots();
    renderTransferLots();
    renderExpeditionOrders();
    renderTriageItems();
    clearLotDetail();
    clearTransferDetail();
    clearTriageDetail();
  }
  document.querySelectorAll("#app [data-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === target);
  });
  toggleClass(".upload-band", "hidden", target !== "profile");
  toggleClass("#lotsTab", "hidden", target !== "lots");
  toggleClass("#searchTab", "hidden", target !== "search");
  toggleClass("#transfersTab", "hidden", target !== "transfers");
  toggleClass("#app", "transfer-view", target === "transfers");
  toggleClass("#expeditionTab", "hidden", target !== "expedition");
  toggleClass("#stockTab", "hidden", target !== "stock");
  toggleClass("#triageTab", "hidden", target !== "triage");
  toggleClass("#triageTab", "triage-view-only", target === "triage" && triageViewOnly);
  toggleClass("#profileTab", "hidden", target !== "profile");
  document.body.classList.toggle("triage-qr-only", target === "triage" && triageViewOnly);
  document.body.classList.remove("lot-focus");
  if (push) updateRoute(routePathForView(target));
  if (target === "profile") setProfileSection(state.profileSection || "entries");
  if (target === "transfers") {
    loadBlingDeposits();
    loadBagDestinations();
    loadTransferLots(state.selectedTransferLotId);
  }
  if (target === "expedition") loadExpedition(state.selectedExpeditionOrderId);
  if (target === "stock") loadWmsStock();
  if (target === "triage" && !triageViewOnly && !skipTriageLoad) loadTriageItems(state.selectedTriageCode);
  if (target === "triage" && !triageViewOnly && state.user?.privateClassesAccess) mountClassGeneration($("#triageTab"));
  schedulePrimaryInputFocus();
}

function getScanRequest() {
  const params = new URLSearchParams(window.location.search);
  const lotId = params.get("scanLot");
  const codigoRz = params.get("scanRz");
  if (lotId && codigoRz) return { lotId, codigoRz };

  const route = parseRoute(window.location.pathname);
  if (route.view === "lotRz") return { lotId: route.lotId, codigoRz: route.codigoRz };
  return null;
}

function getTransferReceiveRequest() {
  const params = new URLSearchParams(window.location.search);
  const transferLotId = params.get("receiveTransfer");
  if (transferLotId) return { transferLotId };

  const route = parseRoute(window.location.pathname);
  if (route.view === "transferReceive") return { transferLotId: route.transferLotId };
  return null;
}

async function showScanOnly({ lotId, codigoRz }) {
  state.scanOnly = true;
  state.selectedLotId = lotId;
  state.selectedRz = codigoRz;
  document.body.classList.add("scan-only");
  document.body.classList.remove("lot-focus");
  $("#app .topbar h1").textContent = "Bipagem";
  $("#app .app-nav")?.classList.add("hidden");
  $("#uploadForm").closest(".upload-band").classList.add("hidden");
  $(".tabs").classList.add("hidden");
  $("#lotsTab").classList.remove("hidden");
  $("#searchTab").classList.add("hidden");
  $("#profileTab").classList.add("hidden");
  $("#lotDetail").classList.remove("empty");
  $("#lotDetail").innerHTML = '<p class="muted">Carregando bipagem...</p>';

  try {
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}`);
    if (usesPalletProductionPage(response.lot, codigoRz)) renderNoSheetScanPage(response.lot, codigoRz);
    else renderScanPage(response.lot, codigoRz);
  } catch (error) {
    $("#lotDetail").classList.add("empty");
    $("#lotDetail").textContent = error.message;
  }
}

async function logout() {
  clearCelularLeitor();
  await api("/api/logout", { method: "POST" });
  location.reload();
}

async function loadAdminUsers() {
  const response = await api("/api/admin/users");
  state.adminUsers = response.users;
  state.adminFetched.add("users");
  renderAdminUsers();
  renderAdminOverview();
}

async function loadAdminBlingIntegrations() {
  const response = await api("/api/admin/bling-integrations");
  state.adminBlingIntegrations = response.integrations || [];
  state.adminFetched.add("bling");
  renderAdminBlingIntegrations();
  renderAdminOverview();
}

async function loadAdminLots() {
  const response = await api("/api/admin/lots");
  state.adminLots = response.lots;
  state.adminFetched.add("lots");
  renderAdminLots();
  renderAdminOverview();
}

async function loadAdminCatalogRequests() {
  const response = await api("/api/admin/catalog-requests");
  state.adminCatalogRequests = response.requests;
  state.adminFetched.add("catalogRequests");
  renderAdminCatalogRequests();
  renderAdminOverview();
}

async function loadAdminCatalogRejectedRequests() {
  const response = await api("/api/admin/catalog-rejected-requests");
  state.adminCatalogRejectedRequests = response.requests;
  renderAdminCatalogRejectedRequests();
}

async function loadAdminCatalogReviewLists() {
  await Promise.all([
    loadAdminCatalogRequests(),
    loadAdminCatalogRejectedRequests()
  ]);
}

async function loadAdminCatalogProducts(event) {
  if (event) event.preventDefault();
  const query = $("#adminCatalogSearchForm") ? new FormData($("#adminCatalogSearchForm")).get("q") : "";
  const response = await api(`/api/admin/catalog-products?q=${encodeURIComponent(query || "")}`);
  state.adminCatalogProducts = response.products;
  state.adminCatalogProductMatching = Number(response.matching) || response.products.length;
  if (!query) setAdminCatalogProductTotal(state.adminCatalogProductMatching);
  renderAdminCatalogProducts();
}

async function loadAdminCatalogProductCount() {
  const response = await api("/api/admin/catalog-products/count");
  setAdminCatalogProductTotal(Number(response.total) || 0);
}

function setAdminCatalogProductTotal(total) {
  state.adminCatalogProductTotal = total;
  state.adminFetched.add("catalogProducts");
  renderAdminOverview();
  renderAdminCatalogCounts();
}

function adminTabLoaders() {
  return {
    users: () => loadAdminUsers(),
    bling: () => loadAdminBlingIntegrations(),
    lots: () => loadAdminLots(),
    catalog: () => Promise.all([loadAdminCatalogReviewLists(), loadAdminCatalogProducts()])
  };
}

function adminTabErrorTarget(tab) {
  return {
    users: "#adminUsers",
    bling: "#adminBlingIntegrations",
    lots: "#adminLots",
    catalog: "#adminCatalogPendingList"
  }[tab];
}

function ensureAdminTabLoaded(tab) {
  if (state.adminLoaded[tab]) return state.adminLoaded[tab];
  const loader = adminTabLoaders()[tab];
  if (!loader) return Promise.resolve();
  state.adminLoaded[tab] = loader().catch((error) => {
    state.adminLoaded[tab] = null;
    showAdminLoadError(tab, error);
  });
  return state.adminLoaded[tab];
}

function showAdminLoadError(tab, error) {
  const target = $(adminTabErrorTarget(tab));
  if (!target) return;
  target.innerHTML = `
    <div class="admin-empty-state is-error">
      <strong>Não foi possível carregar esta aba.</strong>
      <span>${escapeHtml(error.message || "Erro desconhecido.")} Use "Atualizar" para tentar de novo.</span>
    </div>
  `;
}

function loadAdminOverviewInBackground() {
  ensureAdminTabLoaded("bling");
  ensureAdminTabLoaded("lots");
  loadAdminCatalogRequests().catch((error) => console.warn("Sugestoes pendentes:", error.message));
  loadAdminCatalogProductCount().catch((error) => console.warn("Banco historico:", error.message));
}

function setAdminTab(tab) {
  document.querySelectorAll("[data-admin-tab]").forEach((button) => button.classList.toggle("active", button.dataset.adminTab === tab));
  $("#adminUsersTab").classList.toggle("hidden", tab !== "users");
  $("#adminBlingTab").classList.toggle("hidden", tab !== "bling");
  $("#adminLotsTab").classList.toggle("hidden", tab !== "lots");
  $("#adminCatalogTab").classList.toggle("hidden", tab !== "catalog");
  ensureAdminTabLoaded(tab);
  schedulePrimaryInputFocus();
}

function adminOverviewStats() {
  const fetched = state.adminFetched;
  const owners = (state.adminUsers || []).filter((user) => !["operator", "account_admin", "laudo_viewer"].includes(user.role));
  const operatorCount = owners.reduce((total, user) => total + (user.operators || []).length, 0);
  const blingConnected = (state.adminBlingIntegrations || []).filter((entry) => entry.integration?.connected && entry.integration?.hasAccessToken).length;
  const blingTotal = (state.adminBlingIntegrations || []).length;
  const pending = (state.adminCatalogRequests || []).length;
  const lots = state.adminLots || [];
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const lotsThisMonth = lots.filter((lot) => new Date(lot.createdAt) >= monthStart).length;
  return {
    users: fetched.has("users") ? { value: owners.length, detail: `${operatorCount} ${operatorCount === 1 ? "operador" : "operadores"}` } : null,
    bling: fetched.has("bling") ? { value: blingConnected, detail: adminBlingDetail(blingConnected, blingTotal), warn: blingTotal > blingConnected } : null,
    catalog: fetched.has("catalogRequests") ? { value: pending, detail: pending ? "aguardando revisão" : "nada pendente", warn: pending > 0 } : null,
    catalogProducts: fetched.has("catalogProducts") ? { value: state.adminCatalogProductTotal, detail: "produtos aprovados" } : null,
    lots: fetched.has("lots") ? { value: lots.length, detail: `${lotsThisMonth} neste mês` } : null
  };
}

function adminBlingDetail(connected, total) {
  if (!total) return "nenhuma conta autorizada";
  if (total > connected) return `${total - connected} sem token válido`;
  return total === 1 ? "token válido" : `todas as ${total} com token válido`;
}

function renderAdminOverview() {
  const wrapper = $("#adminOverview");
  if (!wrapper) return;
  const stats = adminOverviewStats();
  const cards = [
    { tab: "users", label: "Contas principais", stat: stats.users },
    { tab: "bling", label: "Bling conectado", stat: stats.bling },
    { tab: "catalog", view: "pending", label: "Sugestões pendentes", stat: stats.catalog },
    { tab: "catalog", view: "official", label: "Banco histórico", stat: stats.catalogProducts },
    { tab: "lots", label: "Lotes", stat: stats.lots }
  ];
  wrapper.innerHTML = cards.map(({ tab, view, label, stat }) => `
    <button type="button" class="admin-stat${stat?.warn ? " is-warn" : ""}" data-admin-overview-tab="${tab}"${view ? ` data-admin-overview-view="${view}"` : ""}>
      <span class="admin-stat-label">${label}</span>
      <strong class="admin-stat-value">${stat ? stat.value : '<span class="admin-skeleton"></span>'}</strong>
      <span class="admin-stat-detail">${stat ? escapeHtml(stat.detail) : "carregando..."}</span>
    </button>
  `).join("");

  const counts = {
    users: stats.users?.value,
    bling: stats.bling?.value,
    lots: stats.lots?.value,
    catalog: stats.catalog?.value || ""
  };
  document.querySelectorAll("[data-admin-tab-count]").forEach((badge) => {
    const value = counts[badge.dataset.adminTabCount];
    badge.textContent = value === undefined || value === "" ? "" : String(value);
    badge.classList.toggle("hidden", badge.textContent === "");
  });
}

async function createAdminUser(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  $("#adminMessage").textContent = "";
  button.disabled = true;
  try {
    const payload = Object.fromEntries(new FormData(form));
    await api("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    toggleAdminCreateForm(false);
    setAdminMessage(`Usuário ${payload.name} criado.`);
    await loadAdminUsers();
  } catch (error) {
    setAdminMessage(error.message, false);
  } finally {
    button.disabled = false;
  }
}

function toggleAdminCreateForm(show) {
  const form = $("#adminCreateUserForm");
  form.classList.toggle("hidden", !show);
  $("#adminNewUserButton").classList.toggle("hidden", show);
  if (show) {
    $("#adminMessage").textContent = "";
    form.elements.name.focus();
  } else {
    form.reset();
  }
}

function adminPermissions() {
  return [
    { key: "triageAccess", label: "Triagem", path: "triage-access" },
    { key: "transferAccess", label: "Transferência", path: "transfer-access" },
    { key: "stockTransferAcceptanceAccess", label: "Entrada WMS", path: "stock-transfer-acceptance-access" },
    { key: "operatorStatsAccess", label: "Operadores/estat.", path: "operator-stats-access" },
    { key: "viewSalePriceAccess", label: "Preço venda", path: "view-sale-price-access" },
    { key: "viewCostPriceAccess", label: "Preço custo", path: "view-cost-price-access" }
  ];
}

function adminUserMatches(user, query) {
  return [user.name, user.email, user.tenantName, user.operatorCode]
    .some((value) => String(value || "").toLowerCase().includes(query));
}

function filteredAdminUsers() {
  const query = state.adminUserSearch.trim().toLowerCase();
  if (!query) return state.adminUsers.map((user) => ({ user, operators: user.operators || [], forceOpen: false }));
  return state.adminUsers.flatMap((user) => {
    const operators = user.operators || [];
    if (adminUserMatches(user, query)) return [{ user, operators, forceOpen: false }];
    const matchedOperators = operators.filter((operator) => adminUserMatches(operator, query));
    return matchedOperators.length ? [{ user, operators: matchedOperators, forceOpen: true }] : [];
  });
}

function renderAdminUsers() {
  const wrapper = $("#adminUsers");
  if (!state.adminUsers.length) {
    wrapper.innerHTML = `
      <div class="admin-empty-state">
        <strong>Nenhum usuário cadastrado ainda.</strong>
        <span>Use "+ Novo usuário" para criar a primeira conta principal.</span>
      </div>
    `;
    return;
  }

  const entries = filteredAdminUsers();
  if (!entries.length) {
    wrapper.innerHTML = `
      <div class="admin-empty-state">
        <strong>Nenhum usuário encontrado.</strong>
        <span>Nada corresponde a "${escapeHtml(state.adminUserSearch)}".</span>
      </div>
    `;
    return;
  }

  wrapper.innerHTML = `<div class="admin-user-list">${entries.map(adminUserRow).join("")}</div>`;
}

function adminInitials(name) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function adminPermissionChips(user) {
  if (user.role === "admin") return '<span class="admin-perm is-on">Administrador — acesso ao back office</span>';
  return adminPermissions().map(({ key, label }) => {
    const enabled = Boolean(user[key]);
    return `
      <button type="button" class="admin-perm${enabled ? " is-on" : ""}" role="switch" aria-checked="${enabled}"
        data-admin-permission="${key}" data-admin-permission-user="${escapeHtml(user.id)}"
        title="${enabled ? "Clique para bloquear" : "Clique para liberar"} ${escapeHtml(label)}">
        <span class="admin-perm-dot" aria-hidden="true"></span>${escapeHtml(label)}
      </button>
    `;
  }).join("") + `
    <button type="button" class="admin-perm" data-promote-admin="${escapeHtml(user.id)}">Permitir novo ADM</button>
  `;
}

function adminUserMenu(user, isOperator) {
  return `
    <details class="admin-user-menu">
      <summary aria-label="Mais ações para ${escapeHtml(user.email)}" title="Mais ações">&#8943;</summary>
      <div class="admin-user-menu-panel">
        <form class="password-form">
          <label>Nova senha
            <input name="password" type="password" autocomplete="new-password" aria-label="Nova senha para ${escapeHtml(user.email)}" required />
          </label>
          <button type="submit">Salvar senha</button>
        </form>
        <button class="danger admin-menu-delete" type="button" data-delete-user="${escapeHtml(user.id)}">${isOperator ? "Excluir operador" : "Excluir conta e lotes"}</button>
      </div>
    </details>
  `;
}

function renderAdminBlingIntegrations() {
  const wrapper = $("#adminBlingIntegrations");
  if (!state.adminBlingIntegrations.length) {
    wrapper.innerHTML = `
      <div class="admin-empty-state">
        <strong>Nenhuma conta com Bling autorizado.</strong>
        <span>Quando um usuario principal autorizar o Bling, ele aparece aqui para acompanhamento e desativacao.</span>
      </div>
    `;
    return;
  }

  wrapper.innerHTML = `
    <div class="admin-table">
      <div class="admin-row admin-bling-row admin-row-head">
        <span>Usuário</span>
        <span>Status</span>
        <span>Token</span>
        <span>Atualizado em</span>
        <span>Ações</span>
      </div>
      ${state.adminBlingIntegrations.map(adminBlingIntegrationRow).join("")}
    </div>
  `;
}

function renderAdminLots() {
  const wrapper = $("#adminLots");
  if (!state.adminLots.length) {
    wrapper.innerHTML = '<p class="muted">Nenhum lote encontrado.</p>';
    return;
  }

  wrapper.innerHTML = `
    <div class="admin-table">
      <div class="admin-row admin-lot-row admin-row-head">
        <span>Lote</span>
        <span>Usuário</span>
        <span>SKUs</span>
        <span>Pallets</span>
        <span>Conferência</span>
        <span>Criado em</span>
      </div>
      ${state.adminLots.map(adminLotRow).join("")}
    </div>
  `;
}

function adminProgressPercent(done, total) {
  const expected = Number(total) || 0;
  if (!expected) return 0;
  return Math.min(100, Math.round(((Number(done) || 0) / expected) * 100));
}

function adminLotRow(lot) {
  const user = lot.user || {};
  const qty = lot.progress || {};
  return `
    <article class="admin-row admin-lot-row" data-admin-lot-id="${escapeHtml(lot.id)}">
      <div>
        <strong>${escapeHtml(lot.nomeArquivo)}</strong>
        <span class="muted">${escapeHtml(lot.prefixoSku || "")} - ${escapeHtml(lot.fornecedor || "")}</span>
      </div>
      <div>
        <strong>${escapeHtml(user.tenantName || user.name || "Usuario removido")}</strong>
        <span class="muted">${escapeHtml(user.email || "")}</span>
      </div>
      <span>${lot.totalProducts || 0}</span>
      <span>${(lot.rzs || []).length}</span>
      <div class="admin-progress-cell">
        <span>${qty.checkedQty || 0}/${qty.expectedQty || 0}</span>
        <span class="admin-progress" aria-hidden="true"><span style="width: ${adminProgressPercent(qty.checkedQty, qty.expectedQty)}%"></span></span>
        <small class="muted">${money(qty.checkedValue || 0)} / ${money(qty.expectedValue || 0)}</small>
      </div>
      <span>${formatDate(lot.createdAt)}</span>
    </article>
  `;
}

function adminBlingIntegrationRow(entry) {
  const user = entry.user || {};
  const integration = entry.integration || {};
  const connected = Boolean(integration.connected && integration.hasAccessToken);
  return `
    <article class="admin-row admin-bling-row" data-admin-bling-user-id="${escapeHtml(user.id || integration.userId || "")}">
      <div>
        <strong>${escapeHtml(user.tenantName || user.name || "Usuario")}</strong>
        <span class="muted">${escapeHtml(user.email || "")}</span>
      </div>
      <div>
        <span class="admin-pill ${connected ? "is-ok" : "is-warn"}">${connected ? "Autorizado" : "Sem access token"}</span>
        <span class="muted">${escapeHtml(integration.clientId || "--")}</span>
      </div>
      <div>
        <strong>${integration.hasRefreshToken ? "Refresh token salvo" : "Sem refresh token"}</strong>
        <span class="muted">${integration.tokenExpiresAt ? `Expira em ${formatDateTime(integration.tokenExpiresAt)}` : "Sem expiracao registrada"}</span>
      </div>
      <span>${formatDateTime(integration.updatedAt)}</span>
      <div class="admin-actions">
        <button class="danger" type="button" data-disable-bling-user="${escapeHtml(user.id || integration.userId || "")}">Desativar Bling</button>
      </div>
    </article>
  `;
}

function adminCatalogPageSize() {
  return 30;
}

function setAdminCatalogView(view) {
  state.adminCatalogView = view;
  document.querySelectorAll("[data-catalog-view]").forEach((button) => button.classList.toggle("active", button.dataset.catalogView === view));
  document.querySelectorAll("[data-catalog-pane]").forEach((pane) => pane.classList.toggle("hidden", pane.dataset.catalogPane !== view));
  if (view === "official" && state.adminCatalogProductsStale) {
    state.adminCatalogProductsStale = false;
    loadAdminCatalogProducts().catch((error) => setAdminCatalogMessage(error.message, false));
  }
}

function setAdminCatalogMessage(text, ok = true) {
  const message = $("#adminCatalogMessage");
  message.style.color = ok ? "#0f766e" : "";
  message.textContent = text;
}

function renderAdminCatalogCounts() {
  const counts = {
    pending: state.adminCatalogRequests.length,
    rejected: state.adminCatalogRejectedRequests.length >= 200 ? "200+" : state.adminCatalogRejectedRequests.length,
    official: state.adminCatalogProductTotal
  };
  document.querySelectorAll("[data-catalog-count]").forEach((badge) => {
    const value = counts[badge.dataset.catalogCount];
    badge.textContent = value ? (typeof value === "number" ? value.toLocaleString("pt-BR") : String(value)) : "";
    badge.classList.toggle("hidden", !value);
  });
}

function renderAdminCatalogRequests() {
  renderAdminCatalogCounts();
  const list = $("#adminCatalogPendingList");
  const bulkBar = $("#adminCatalogBulkBar");
  const filtersForm = $("[data-catalog-request-filters]");
  const pendingIds = new Set(state.adminCatalogRequests.map((request) => request.id));
  state.adminCatalogSelected.forEach((id) => { if (!pendingIds.has(id)) state.adminCatalogSelected.delete(id); });

  renderAdminCatalogSummary();
  if (!state.adminCatalogRequests.length) {
    filtersForm.classList.add("hidden");
    bulkBar.innerHTML = "";
    list.innerHTML = `
      <div class="admin-empty-state catalog-all-clear">
        <strong>Tudo revisado. Nenhuma sugestão pendente.</strong>
        <span>Quando alguém cadastrar ou confirmar um produto novo, ele aparece aqui para aprovar ou rejeitar.</span>
      </div>
    `;
    return;
  }

  filtersForm.classList.remove("hidden");
  const filtered = filteredAdminCatalogRequests();
  const visible = filtered.slice(0, state.adminCatalogLimit);
  bulkBar.innerHTML = adminCatalogBulkBarHtml(filtered, visible);

  if (!filtered.length) {
    list.innerHTML = `
      <div class="admin-empty-state">
        <strong>Nenhuma sugestão com esses filtros.</strong>
        <span>Ajuste a busca ou clique em "Limpar".</span>
      </div>
    `;
    return;
  }

  const remaining = filtered.length - visible.length;
  list.innerHTML = `
    <div class="catalog-card-list">${visible.map(adminCatalogRequestRow).join("")}</div>
    ${remaining > 0 ? `<button type="button" class="ghost catalog-load-more" data-catalog-load-more>Mostrar mais ${Math.min(remaining, adminCatalogPageSize())} (${remaining} restantes)</button>` : ""}
  `;
}

function adminCatalogBulkBarHtml(filtered, visible) {
  const selected = state.adminCatalogSelected.size;
  const allVisibleSelected = visible.length > 0 && visible.every((request) => state.adminCatalogSelected.has(request.id));
  const total = state.adminCatalogRequests.length;
  const countLabel = filtered.length === total
    ? `${total} ${total === 1 ? "sugestão" : "sugestões"}`
    : `${filtered.length} de ${total} ${total === 1 ? "sugestão" : "sugestões"}`;
  return `
    <label class="catalog-select-all">
      <input type="checkbox" data-select-catalog-visible ${allVisibleSelected ? "checked" : ""} ${visible.length ? "" : "disabled"} />
      Selecionar as ${visible.length} da tela
    </label>
    ${filtered.length > visible.length ? `<button type="button" class="link-button" data-select-catalog-filtered>Selecionar todas as ${filtered.length} filtradas</button>` : ""}
    <span class="catalog-filter-count">${countLabel}</span>
    <div class="catalog-bulk-actions${selected ? " has-selection" : ""}">
      <strong>${selected ? `${selected} ${selected === 1 ? "selecionada" : "selecionadas"}` : "Nenhuma selecionada"}</strong>
      ${selected ? '<button type="button" class="link-button" data-clear-catalog-selection>Limpar seleção</button>' : ""}
      <button type="button" data-review-catalog-bulk="approve" ${selected ? "" : "disabled"}>Aprovar</button>
      <button type="button" class="catalog-reject-button" data-review-catalog-bulk="reject" ${selected ? "" : "disabled"}>Rejeitar</button>
    </div>
  `;
}

function catalogReviewStatus(request) {
  return request.reviewSignals?.status || (catalogApprovalOptions(request).length > 1 ? "revisar" : "unico");
}

function catalogRequestMatchesStatus(request, status) {
  const current = catalogReviewStatus(request);
  if (status === "doublecheck") return current !== "unico";
  return current === status;
}

function catalogReviewStatusInfo(status) {
  return {
    concordante: { label: "Concordante", tone: "is-ok", hint: "cadastros batem entre si" },
    revisar: { label: "Revisar", tone: "is-warn", hint: "parecidos, com alguma dúvida" },
    divergente: { label: "Divergência forte", tone: "is-danger", hint: "provável Código ML errado" },
    unico: { label: "Sem double check", tone: "is-muted", hint: "só um cadastro" }
  }[status] || { label: status, tone: "is-muted", hint: "" };
}

function renderAdminCatalogSummary() {
  const wrapper = $("#adminCatalogSummary");
  if (!state.adminCatalogRequests.length) {
    wrapper.innerHTML = "";
    return;
  }
  const counts = { concordante: 0, revisar: 0, divergente: 0, unico: 0 };
  state.adminCatalogRequests.forEach((request) => { counts[catalogReviewStatus(request)] = (counts[catalogReviewStatus(request)] || 0) + 1; });
  const active = state.adminCatalogRequestFilters.status;
  wrapper.innerHTML = ["divergente", "revisar", "concordante", "unico"].map((status) => {
    const info = catalogReviewStatusInfo(status);
    return `
      <button type="button" class="catalog-summary-item ${info.tone}${active === status ? " active" : ""}" data-catalog-status-filter="${status}" aria-pressed="${active === status}">
        <strong>${counts[status]}</strong>
        <span>${info.label}</span>
        <small>${info.hint}</small>
      </button>
    `;
  }).join("");
}

function filteredAdminCatalogRequests() {
  const filters = state.adminCatalogRequestFilters;
  const query = normalizeFilterText(filters.q);
  const date = String(filters.date || "").trim();
  return state.adminCatalogRequests.filter((request) => {
    if (query) {
      const haystack = normalizeFilterText([request.codigoMl, request.descricao, request.ean, catalogActorSearchText(request)].join(" "));
      if (!haystack.includes(query)) return false;
    }
    if (filters.scope === "lot" && request.scope !== "lot") return false;
    if (filters.scope === "single" && request.scope === "lot") return false;
    if (date && !isSameInputDate(request.createdAt, date)) return false;
    if (filters.status && !catalogRequestMatchesStatus(request, filters.status)) return false;
    return true;
  });
}

function renderAdminCatalogRejectedRequests() {
  renderAdminCatalogCounts();
  const wrapper = $("#adminCatalogRejectedRequests");
  if (!state.adminCatalogRejectedRequests.length) {
    wrapper.innerHTML = `
      <div class="admin-empty-state">
        <strong>Nenhuma sugestão rejeitada ainda.</strong>
        <span>As sugestões rejeitadas ficam listadas aqui para consulta.</span>
      </div>
    `;
    return;
  }

  const visible = state.adminCatalogRejectedRequests.slice(0, state.adminCatalogRejectedLimit);
  const remaining = state.adminCatalogRejectedRequests.length - visible.length;
  wrapper.innerHTML = `
    <p class="admin-subtitle catalog-pane-note">Últimas ${state.adminCatalogRejectedRequests.length} sugestões rejeitadas, das mais recentes para as mais antigas.</p>
    <div class="catalog-card-list">${visible.map(adminCatalogRejectedRequestRow).join("")}</div>
    ${remaining > 0 ? `<button type="button" class="ghost catalog-load-more" data-catalog-rejected-load-more>Mostrar mais ${Math.min(remaining, adminCatalogPageSize())} (${remaining} restantes)</button>` : ""}
  `;
}

function renderAdminCatalogProducts() {
  const wrapper = $("#adminCatalogProducts");
  if (!state.adminCatalogProducts.length) {
    wrapper.innerHTML = `
      <div class="admin-empty-state">
        <strong>Nenhum produto encontrado no banco histórico oficial.</strong>
        <span>Se você buscou por código ML, EAN ou descrição, tente limpar a busca. Produtos aprovados aparecem aqui.</span>
      </div>
    `;
    return;
  }

  wrapper.innerHTML = `
    <p class="admin-subtitle catalog-pane-note">${adminCatalogProductsNote()}</p>
    <div class="admin-table">
      <div class="admin-row catalog-product-row admin-row-head">
        <span>Produto</span>
        <span>Código ML</span>
        <span>EAN</span>
        <span>Preço</span>
        <span>Custo</span>
        <span>Atualizado</span>
        <span></span>
      </div>
      ${state.adminCatalogProducts.map(adminCatalogProductRow).join("")}
    </div>
  `;
}

function adminCatalogProductsNote() {
  const shown = state.adminCatalogProducts.length;
  const matching = Math.max(state.adminCatalogProductMatching, shown);
  const total = state.adminCatalogProductTotal;
  const totalLabel = total !== null && total !== matching ? ` (${total.toLocaleString("pt-BR")} no banco)` : "";
  if (matching > shown) return `Mostrando os ${shown} atualizados mais recentemente de ${matching.toLocaleString("pt-BR")} encontrados${totalLabel}. Use a busca para achar outros.`;
  return `${matching.toLocaleString("pt-BR")} ${matching === 1 ? "produto" : "produtos"}${totalLabel}.`;
}

function adminCatalogRejectedRequestRow(request) {
  const actor = catalogActorLabel(request);
  return `
    <article class="catalog-card is-rejected" data-catalog-rejected-request-id="${escapeHtml(request.id)}">
      ${catalogPhotoFrame(request.foto, "catalog-photo-main")}
      <div class="catalog-card-body">
        <div class="catalog-card-tags">
          <span class="catalog-tag">${request.type === "update" ? "Alteração" : "Cadastro"}</span>
          <span class="catalog-tag is-muted">Rejeitada em ${formatDate(request.rejectedAt)}</span>
        </div>
        <strong class="catalog-card-title">${escapeHtml(request.descricao || "Sem descrição")}</strong>
        <div class="catalog-card-meta">
          <span class="catalog-code">${escapeHtml(request.codigoMl)}</span>
          <span>${escapeHtml(actor)}</span>
          <span>sugerida em ${formatDate(request.createdAt)}</span>
        </div>
      </div>
      <div class="catalog-card-side">
        <strong class="catalog-card-price">${money(request.valorUnit)}</strong>
      </div>
    </article>
  `;
}

function adminCatalogProductRow(product) {
  return `
    <article class="admin-row catalog-product-row" data-catalog-product-id="${escapeHtml(product.id)}">
      <div>
        <strong>${escapeHtml(product.descricao)}</strong>
        <span class="muted">${escapeHtml(product.categoria || "-")} ${escapeHtml(product.subcategoria || "")}</span>
      </div>
      <span class="catalog-code">${escapeHtml(product.codigoMl)}</span>
      <span>${escapeHtml(product.ean || "-")}</span>
      <span>${money(product.valorUnit)}</span>
      <span>${money(product.precoCusto)}</span>
      <span>${formatDate(product.updatedAt || product.createdAt)}</span>
      <div class="admin-actions">
        <button type="button" class="catalog-reject-button is-small" data-delete-catalog-product="${escapeHtml(product.id)}">Excluir</button>
      </div>
    </article>
  `;
}

function adminCatalogRequestRow(request) {
  const actor = catalogActorLabel(request);
  const options = catalogApprovalOptions(request);
  const selected = state.adminCatalogSelected.has(request.id);
  const status = catalogReviewStatus(request);
  const info = catalogReviewStatusInfo(status);
  const reasons = request.reviewSignals?.reasons || [];
  const hasChoices = options.length > 1;
  const showChoices = hasChoices && status !== "concordante";
  const choiceHtml = showChoices
    ? `
      <div class="catalog-choices">
        <span class="catalog-choices-title">Escolha qual cadastro vai para o banco oficial · <mark>palavras diferentes</mark> em destaque</span>
        <div class="double-check-list">
          ${options.map((option, index) => catalogApprovalOptionRow(request.id, option, index, request.descricao)).join("")}
        </div>
      </div>
    `
    : "";
  return `
    <article class="catalog-card is-${status}${selected ? " is-selected" : ""}" data-catalog-request-id="${escapeHtml(request.id)}">
      <label class="catalog-select-row" title="Selecionar sugestão">
        <input type="checkbox" data-select-catalog-request ${selected ? "checked" : ""} />
      </label>
      ${catalogPhotoFrame(request.foto, "catalog-photo-main")}
      <div class="catalog-card-body">
        <div class="catalog-card-tags">
          <span class="catalog-tag catalog-status-tag ${info.tone}">${escapeHtml(info.label)}</span>
          <span class="catalog-tag is-muted">${request.type === "update" ? "Alteração" : "Cadastro"}</span>
          <span class="catalog-tag is-muted">${request.scope === "lot" ? "De lote" : "Individual"}</span>
          ${hasChoices ? `<span class="catalog-tag is-muted">${options.length} cadastros</span>` : ""}
        </div>
        <strong class="catalog-card-title">${escapeHtml(request.descricao || "Sem descrição")}</strong>
        <div class="catalog-card-meta">
          <span class="catalog-code">${escapeHtml(request.codigoMl)}</span>
          ${request.ean ? `<span>EAN ${escapeHtml(request.ean)}</span>` : ""}
          ${hasChoices ? "" : `<span>${escapeHtml(actor)}</span>`}
          <span>${formatDate(request.createdAt)}</span>
        </div>
        ${hasChoices ? catalogRequestActorsHtml(options) : ""}
        ${reasons.length ? `<ul class="catalog-reasons ${info.tone}">${reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>` : ""}
        ${request.alertMessage ? `<span class="catalog-alert">${escapeHtml(request.alertMessage)}</span>` : ""}
      </div>
      <div class="catalog-card-side">
        <strong class="catalog-card-price">${money(request.valorUnit)}</strong>
        <div class="catalog-card-actions">
          <button type="button" data-review-catalog="approve">Aprovar</button>
          <button type="button" class="catalog-reject-button" data-review-catalog="reject">Rejeitar</button>
        </div>
      </div>
      ${choiceHtml}
    </article>
  `;
}

// Quem fez cada cadastro do grupo (cadastro inicial + double checks), visivel mesmo sem abrir a comparacao.
function catalogRequestActorsHtml(options) {
  return `
    <div class="catalog-actors">
      ${options.map((option, index) => `
        <span class="catalog-actor">
          <b>${index === 0 ? "Cadastro" : `Double check ${index}`}</b>
          ${escapeHtml(catalogActorLabel(option))}
          <small>${formatDate(option.createdAt)}</small>
        </span>
      `).join("")}
    </div>
  `;
}

// Destaca as palavras de uma descricao que nao aparecem na descricao de referencia.
function highlightCatalogDifferences(text, reference) {
  const normalizeWord = (word) => String(word || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const referenceWords = new Set(String(reference || "").split(/\s+/).map(normalizeWord).filter(Boolean));
  return String(text || "").split(/(\s+)/).map((part) => {
    const word = normalizeWord(part);
    if (!word || referenceWords.has(word)) return escapeHtml(part);
    return `<mark>${escapeHtml(part)}</mark>`;
  }).join("");
}

function catalogApprovalOptions(request) {
  return [
    { id: "base", label: "Cadastro inicial", user: request.user, createdByUser: request.createdByUser, operatorUser: request.operatorUser, createdAt: request.createdAt, descricao: request.descricao, valorUnit: request.valorUnit, ean: request.ean, link: request.link, foto: request.foto, alturaCaixa: request.alturaCaixa, larguraCaixa: request.larguraCaixa, comprimentoCaixa: request.comprimentoCaixa, pesoCaixa: request.pesoCaixa },
    ...(Array.isArray(request.doubleChecks) ? request.doubleChecks : []).map((check, index) => ({ ...check, label: `Double check ${index + 1}` }))
  ];
}

function catalogApprovalOptionRow(requestId, option, index, referenceText = "") {
  const optionId = option.id || "base";
  const actor = catalogActorLabel(option);
  const link = String(option.link || "").trim();
  const photo = String(option.foto || "").trim();
  const ean = String(option.ean || "").trim();
  const dimensions = boxDimensionsLabel(option);
  const weight = boxWeightLabel(option);
  return `
    <label class="double-check-item">
      <input type="radio" name="catalog-choice-${escapeHtml(requestId)}" value="${escapeHtml(optionId)}" ${index === 0 ? "checked" : ""} />
      ${catalogPhotoFrame(photo, "catalog-photo-option")}
      <div>
        <strong>${escapeHtml(option.label || "Cadastro")} <em>${money(option.valorUnit)}</em></strong>
        <span class="double-check-desc">${index === 0 ? escapeHtml(option.descricao || "") : highlightCatalogDifferences(option.descricao, referenceText)}</span>
        <span>${escapeHtml(actor)} · ${formatDate(option.createdAt)}</span>
        <span>Caixa ${escapeHtml(dimensions)} · ${escapeHtml(weight)}</span>
        <span>EAN ${escapeHtml(ean || "-")}${link ? ` · <a class="catalog-link" href="${escapeHtml(link)}" target="_blank" rel="noopener">Abrir link</a>` : ""}</span>
      </div>
    </label>
  `;
}

function catalogActorLabel(item) {
  const owner = item.user?.email || item.user?.name || "usuario";
  const createdBy = item.createdByUser?.email || item.createdByUser?.name || "";
  const operator = item.operatorUser?.email || item.operatorUser?.name || "";
  const actor = operator || createdBy;
  if (actor && actor !== owner) return `${owner} / operador ${actor}`;
  return actor || owner;
}

function catalogActorSearchText(item) {
  return [
    item.user?.email,
    item.user?.name,
    item.createdByUser?.email,
    item.createdByUser?.name,
    item.operatorUser?.email,
    item.operatorUser?.name,
    catalogActorLabel(item)
  ].filter(Boolean).join(" ");
}

function catalogPhotoFrame(photo, className = "") {
  const src = String(photo || "").trim();
  if (!src) return `<span class="catalog-photo-frame ${className} is-empty">Sem foto</span>`;
  return `
    <span class="catalog-photo-frame ${className}">
      <img src="${escapeHtml(src)}" alt="Foto do produto" loading="lazy" onerror="this.closest('.catalog-photo-frame').classList.add('is-missing');" />
      <span class="photo-missing">Foto indisponivel</span>
    </span>
  `;
}

function catalogRequestStatus(status) {
  if (status === "approved") return "Aprovada";
  if (status === "rejected") return "Rejeitada";
  return "Pendente";
}

function adminUserRow({ user, operators, forceOpen }) {
  const createdAt = user.createdAt ? `desde ${formatDate(user.createdAt)}` : "";
  return `
    <article class="admin-user-card" data-user-id="${escapeHtml(user.id)}">
      <div class="admin-user-head">
        <span class="admin-avatar" aria-hidden="true">${escapeHtml(adminInitials(user.name || user.email))}</span>
        <div class="admin-user-identity">
          <strong>${escapeHtml(user.name)}</strong>
          <span class="muted">${escapeHtml(user.email)}</span>
        </div>
        <div class="admin-user-stats">
          <span><b>${user.totalLots || 0}</b> ${user.totalLots === 1 ? "lote" : "lotes"}</span>
          <span><b>${user.totalProducts || 0}</b> produtos</span>
          ${createdAt ? `<span>${escapeHtml(createdAt)}</span>` : ""}
        </div>
        ${adminUserMenu(user, false)}
      </div>
      <div class="admin-perms" aria-label="Acessos de ${escapeHtml(user.name)}">${adminPermissionChips(user)}</div>
      ${adminOperatorList(user, operators, forceOpen)}
    </article>
  `;
}

function adminOperatorList(user, operators, forceOpen) {
  if (!operators.length) return "";
  const total = (user.operators || []).length;
  const operatorLabel = operators.length === total
    ? (total === 1 ? "1 operador" : `${total} operadores`)
    : `${operators.length} de ${total} operadores`;
  const open = forceOpen || state.adminOpenOperatorLists.has(user.id);
  return `
    <details class="admin-operators" data-admin-operators-of="${escapeHtml(user.id)}"${open ? " open" : ""}>
      <summary>
        <strong>Operadores</strong>
        <span>${operatorLabel}</span>
      </summary>
      <div class="admin-operator-list">
        ${operators.map(adminOperatorRow).join("")}
      </div>
    </details>
  `;
}

function adminOperatorRow(operator) {
  return `
    <div class="admin-operator-item" data-user-id="${escapeHtml(operator.id)}">
      <div class="admin-user-head">
        <span class="admin-avatar is-small" aria-hidden="true">${escapeHtml(adminInitials(operator.name || operator.email))}</span>
        <div class="admin-user-identity">
          <strong>${escapeHtml(operator.name)}</strong>
          <span class="muted">${escapeHtml(operator.email)}</span>
        </div>
        <span class="admin-operator-code" title="Código do operador">${escapeHtml(operator.operatorCode || "--")}</span>
        ${adminUserMenu(operator, true)}
      </div>
      <div class="admin-perms">${adminPermissionChips(operator)}</div>
    </div>
  `;
}

function findAdminUser(userId) {
  for (const user of state.adminUsers) {
    if (user.id === userId) return user;
    const operator = (user.operators || []).find((item) => item.id === userId);
    if (operator) return operator;
  }
  return null;
}

function findAdminBlingIntegration(userId) {
  return state.adminBlingIntegrations.find((entry) => entry.user?.id === userId || entry.integration?.userId === userId) || null;
}

async function handleAdminPasswordSubmit(event) {
  event.preventDefault();
  const form = event.target;
  if (!form.matches(".password-form")) return;
  const row = form.closest("[data-user-id]");
  const password = new FormData(form).get("password");
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    await api(`/api/admin/users/${encodeURIComponent(row.dataset.userId)}/password`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password })
    });
    form.reset();
    const menu = form.closest("details");
    if (menu) menu.open = false;
    const user = findAdminUser(row.dataset.userId);
    setAdminMessage(`Senha de ${user?.name || "usuário"} atualizada.`);
  } catch (error) {
    setAdminMessage(error.message, false);
  } finally {
    button.disabled = false;
  }
}

async function handleAdminBlingIntegrationsClick(event) {
  const button = event.target.closest("[data-disable-bling-user]");
  if (!button) return;
  const entry = findAdminBlingIntegration(button.dataset.disableBlingUser);
  const user = entry?.user || {};
  const label = [user.tenantName || user.name || "Usuario", user.email].filter(Boolean).join(" - ");
  if (!confirm(`Desativar a integracao Bling de ${label || "esta conta"}? A conta permanece cadastrada no Etiquefacil.`)) return;

  button.disabled = true;
  $("#adminBlingMessage").textContent = "";
  try {
    await api(`/api/admin/bling-integrations/${encodeURIComponent(button.dataset.disableBlingUser)}`, { method: "DELETE" });
    $("#adminBlingMessage").style.color = "#0f766e";
    $("#adminBlingMessage").textContent = "Integracao Bling desativada.";
    await loadAdminBlingIntegrations();
  } catch (error) {
    $("#adminBlingMessage").style.color = "";
    $("#adminBlingMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function setAdminMessage(text, ok = true) {
  const message = $("#adminMessage");
  message.style.color = ok ? "#0f766e" : "";
  message.textContent = text;
}

async function toggleAdminPermission(button) {
  const permission = adminPermissions().find((item) => item.key === button.dataset.adminPermission);
  const user = findAdminUser(button.dataset.adminPermissionUser);
  if (!permission || !user) return;
  const nextValue = !user[permission.key];
  button.disabled = true;
  button.classList.toggle("is-on", nextValue);
  button.setAttribute("aria-checked", String(nextValue));
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.id)}/${permission.path}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [permission.key]: nextValue })
    });
    setAdminMessage(`Acesso "${permission.label}" ${nextValue ? "liberado" : "bloqueado"} para ${user.name}.`);
    await loadAdminUsers();
  } catch (error) {
    button.classList.toggle("is-on", !nextValue);
    button.setAttribute("aria-checked", String(!nextValue));
    setAdminMessage(error.message, false);
  } finally {
    button.disabled = false;
  }
}

async function handleAdminUsersClick(event) {
  const promoteButton = event.target.closest("[data-promote-admin]");
  if (promoteButton) {
    const user = findAdminUser(promoteButton.dataset.promoteAdmin);
    if (!user || !confirm(`Transformar ${user.name} (${user.email}) em administrador? Ele terá acesso completo ao back office e poderá gerenciar usuários e permissões.`)) return;
    promoteButton.disabled = true;
    try {
      await api(`/api/admin/users/${encodeURIComponent(user.id)}/admin-access`, { method: "PATCH" });
      setAdminMessage(`${user.name} agora é administrador. Ao entrar novamente, terá acesso ao painel administrativo.`);
      await loadAdminUsers();
    } catch (error) {
      setAdminMessage(error.message, false);
    } finally {
      promoteButton.disabled = false;
    }
    return;
  }
  const permissionButton = event.target.closest("[data-admin-permission]");
  if (permissionButton) {
    await toggleAdminPermission(permissionButton);
    return;
  }

  const button = event.target.closest("[data-delete-user]");
  if (!button) return;
  const user = findAdminUser(button.dataset.deleteUser);
  if (!user) return;
  const deleteMessage = ["operator", "account_admin", "laudo_viewer"].includes(user.role)
    ? `Excluir operador ${user.name}?`
    : `Excluir ${user.name}? Esta acao apaga tambem os lotes deste usuario.`;
  if (!confirm(deleteMessage)) return;

  button.disabled = true;
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: "DELETE" });
    $("#adminMessage").style.color = "#0f766e";
    $("#adminMessage").textContent = "Usuario excluido.";
    await loadAdminUsers();
  } catch (error) {
    $("#adminMessage").style.color = "";
    $("#adminMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function handleAdminCatalogRequestsClick(event) {
  if (event.target.closest("[data-clear-catalog-filters]")) {
    const form = $("[data-catalog-request-filters]");
    form.reset();
    updateAdminCatalogRequestFilters(form);
    return;
  }

  const statusFilter = event.target.closest("[data-catalog-status-filter]");
  if (statusFilter) {
    const form = $("[data-catalog-request-filters]");
    const next = statusFilter.dataset.catalogStatusFilter;
    form.elements.status.value = state.adminCatalogRequestFilters.status === next ? "" : next;
    updateAdminCatalogRequestFilters(form);
    return;
  }

  if (event.target.closest("[data-catalog-load-more]")) {
    state.adminCatalogLimit += adminCatalogPageSize();
    renderAdminCatalogRequests();
    return;
  }

  if (event.target.closest("[data-select-catalog-filtered]")) {
    filteredAdminCatalogRequests().forEach((request) => state.adminCatalogSelected.add(request.id));
    renderAdminCatalogRequests();
    return;
  }

  if (event.target.closest("[data-clear-catalog-selection]")) {
    state.adminCatalogSelected.clear();
    renderAdminCatalogRequests();
    return;
  }

  const bulkButton = event.target.closest("[data-review-catalog-bulk]");
  if (bulkButton) {
    await reviewSelectedCatalogRequests(bulkButton.dataset.reviewCatalogBulk);
    return;
  }

  const button = event.target.closest("[data-review-catalog]");
  if (!button) return;
  const row = button.closest("[data-catalog-request-id]");
  const request = state.adminCatalogRequests.find((item) => item.id === row.dataset.catalogRequestId);
  if (!request) return;
  const action = button.dataset.reviewCatalog;
  if (action === "reject" && !confirm(`Rejeitar a sugestão ${request.codigoMl}?`)) return;
  const selectedCheckId = row.querySelector('input[type="radio"][name^="catalog-choice-"]:checked')?.value || "base";
  row.querySelectorAll("button").forEach((control) => { control.disabled = true; });
  row.classList.add("is-busy");
  try {
    await reviewCatalogRequestById(request.id, action, selectedCheckId);
    removeReviewedCatalogRequests([request.id], action);
    setAdminCatalogMessage(`${request.codigoMl} ${action === "approve" ? "aprovada e enviada ao banco oficial" : "rejeitada"}.`);
  } catch (error) {
    row.classList.remove("is-busy");
    row.querySelectorAll("button").forEach((control) => { control.disabled = false; });
    setAdminCatalogMessage(error.message, false);
  }
}

function handleAdminCatalogRequestsFilter(event) {
  const form = event.target.closest("[data-catalog-request-filters]");
  if (!form) return;
  event.preventDefault();
  updateAdminCatalogRequestFilters(form);
}

function handleAdminCatalogRequestsInput(event) {
  const form = event.target.closest("[data-catalog-request-filters]");
  if (!form) return;
  clearTimeout(state.adminCatalogFilterTimer);
  state.adminCatalogFilterTimer = setTimeout(() => updateAdminCatalogRequestFilters(form), 180);
}

function handleAdminCatalogRequestsChange(event) {
  const selectVisible = event.target.closest("[data-select-catalog-visible]");
  if (selectVisible) {
    const visible = filteredAdminCatalogRequests().slice(0, state.adminCatalogLimit);
    visible.forEach((request) => {
      if (selectVisible.checked) state.adminCatalogSelected.add(request.id);
      else state.adminCatalogSelected.delete(request.id);
    });
    renderAdminCatalogRequests();
    return;
  }

  const rowCheckbox = event.target.closest("[data-select-catalog-request]");
  if (rowCheckbox) {
    const row = rowCheckbox.closest("[data-catalog-request-id]");
    if (rowCheckbox.checked) state.adminCatalogSelected.add(row.dataset.catalogRequestId);
    else state.adminCatalogSelected.delete(row.dataset.catalogRequestId);
    row.classList.toggle("is-selected", rowCheckbox.checked);
    const filtered = filteredAdminCatalogRequests();
    $("#adminCatalogBulkBar").innerHTML = adminCatalogBulkBarHtml(filtered, filtered.slice(0, state.adminCatalogLimit));
    return;
  }

  const filterField = event.target.closest("[data-catalog-request-filters] select, [data-catalog-request-filters] input:not([type='search'])");
  if (filterField) updateAdminCatalogRequestFilters(filterField.form);
}

function updateAdminCatalogRequestFilters(form) {
  const data = new FormData(form);
  state.adminCatalogRequestFilters = {
    q: String(data.get("q") || ""),
    scope: String(data.get("scope") || ""),
    date: String(data.get("date") || ""),
    status: String(data.get("status") || "")
  };
  state.adminCatalogLimit = adminCatalogPageSize();
  renderAdminCatalogRequests();
}

function removeReviewedCatalogRequests(ids, action) {
  const reviewed = new Set(ids);
  state.adminCatalogRequests = state.adminCatalogRequests.filter((request) => !reviewed.has(request.id));
  ids.forEach((id) => state.adminCatalogSelected.delete(id));
  renderAdminCatalogRequests();
  renderAdminOverview();
  if (action === "reject") {
    loadAdminCatalogRejectedRequests().catch((error) => console.warn("Sugestoes rejeitadas:", error.message));
  } else {
    state.adminCatalogProductsStale = true;
    loadAdminCatalogProductCount().catch((error) => console.warn("Banco historico:", error.message));
  }
}

async function reviewSelectedCatalogRequests(action) {
  const requests = state.adminCatalogRequests.filter((request) => state.adminCatalogSelected.has(request.id));
  if (!requests.length) {
    setAdminCatalogMessage("Selecione pelo menos uma sugestão.", false);
    return;
  }

  const actionLabel = action === "approve" ? "aprovar" : "rejeitar";
  const plural = requests.length === 1 ? "sugestão" : "sugestões";
  const risky = action === "approve" ? requests.filter((request) => catalogReviewStatus(request) === "divergente").length : 0;
  const warning = risky ? `\n\nAtenção: ${risky} ${risky === 1 ? "tem" : "têm"} divergência forte (provável Código ML errado).` : "";
  if (!confirm(`Deseja ${actionLabel} ${requests.length} ${plural}?${warning}`)) return;

  const pane = $("#adminCatalogRequests");
  pane.classList.add("is-busy");
  pane.querySelectorAll("button, input, select").forEach((control) => { control.disabled = true; });
  const items = requests.map((request) => {
    const row = pane.querySelector(`[data-catalog-request-id="${CSS.escape(request.id)}"]`);
    return { id: request.id, selectedCheckId: row?.querySelector('input[type="radio"][name^="catalog-choice-"]:checked')?.value || "base" };
  });
  const done = [];
  const failed = [];
  try {
    for (let start = 0; start < items.length; start += 100) {
      setAdminCatalogMessage(`${action === "approve" ? "Aprovando" : "Rejeitando"} ${Math.min(start + 100, items.length)} de ${items.length}...`);
      const result = await api("/api/admin/catalog-requests/bulk-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, items: items.slice(start, start + 100) })
      });
      done.push(...(result.done || []));
      failed.push(...(result.failed || []));
    }
    const doneLabel = `${done.length} ${done.length === 1 ? "sugestão" : "sugestões"} ${action === "approve" ? (done.length === 1 ? "aprovada" : "aprovadas") : (done.length === 1 ? "rejeitada" : "rejeitadas")}`;
    if (failed.length) setAdminCatalogMessage(`${doneLabel}. ${failed.length} com erro: ${failed[0].error}`, false);
    else setAdminCatalogMessage(`${doneLabel}.`);
  } catch (error) {
    setAdminCatalogMessage(`Parou em ${done.length} de ${items.length}: ${error.message}`, false);
  } finally {
    pane.classList.remove("is-busy");
    pane.querySelectorAll("[data-catalog-request-filters] input, [data-catalog-request-filters] select, [data-catalog-request-filters] button").forEach((control) => { control.disabled = false; });
    removeReviewedCatalogRequests(done, action);
  }
}

async function reviewCatalogRequestById(requestId, action, selectedCheckId = "base") {
  return api(`/api/admin/catalog-requests/${encodeURIComponent(requestId)}/${encodeURIComponent(action)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action === "approve" ? { selectedCheckId } : {})
  });
}

async function handleAdminCatalogProductsClick(event) {
  const button = event.target.closest("[data-delete-catalog-product]");
  if (!button) return;
  const product = state.adminCatalogProducts.find((item) => item.id === button.dataset.deleteCatalogProduct);
  if (!product || !confirm(`Excluir ${product.codigoMl} do banco histórico oficial?`)) return;

  button.disabled = true;
  try {
    await api(`/api/admin/catalog-products/${encodeURIComponent(product.id)}`, { method: "DELETE" });
    setAdminCatalogMessage(`${product.codigoMl} removido do banco histórico.`);
    await loadAdminCatalogProducts();
  } catch (error) {
    setAdminCatalogMessage(error.message, false);
  } finally {
    button.disabled = false;
  }
}

async function showTransferReceiveOnly({ transferLotId, publicAccess = true }) {
  state.transferReceiveOnly = true;
  state.transferReceivePublic = Boolean(publicAccess);
  // Conferencia da loja abre sem o app completo: o celular leitor so vale com alguem logado neste PC.
  api("/api/me").then((me) => {
    if (me?.user) setTimeout(initCelularLeitor, 0);
    else $("#celularLeitorButton")?.classList.add("hidden");
  }).catch(() => $("#celularLeitorButton")?.classList.add("hidden"));
  state.selectedTransferLotId = transferLotId;
  document.body.classList.add("scan-only");
  $("#auth").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#app").classList.add("transfer-view");
  $("#adminApp").classList.add("hidden");
  $("#app .app-nav")?.classList.add("hidden");
  $(".upload-band").classList.add("hidden");
  $("#lotsTab").classList.add("hidden");
  $("#searchTab").classList.add("hidden");
  $("#profileTab").classList.add("hidden");
  $("#transfersTab").classList.remove("hidden");
  document.querySelector(".transfer-create-panel")?.classList.add("hidden");
  $("#transferLots").innerHTML = "";
  $("#transferDetail").classList.remove("empty");
  $("#transferDetail").innerHTML = '<p class="muted">Carregando agrupamento...</p>';
  try {
    const response = await api(`${transferReceiveApiBase(transferLotId)}`);
    if (Array.isArray(response.diagnosisLabels) && response.diagnosisLabels.length) state.triageDiagnosisLabels = response.diagnosisLabels;
    const laudo = new URLSearchParams(window.location.search).get("laudo") || "";
    state.pendingTransferConfirmation = null;
    state.transferWmsLaudo = response.lot.wmsEnabled && /^LAB-\d{8}-\d{6}$/.test(laudo)
      ? { transferLotId, code: laudo }
      : null;
    renderTransferReceivePage(response.lot);
  } catch (error) {
    $("#transferDetail").innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
  }
}

function transferReceiveApiBase(transferLotId) {
  const prefix = state.transferReceiveOnly && state.transferReceivePublic ? "/api/public/transfer-lots" : "/api/transfer-lots";
  return `${prefix}/${encodeURIComponent(transferLotId)}`;
}

function bagMissingCount(lot) {
  return (lot?.items || []).reduce((sum, item) => sum + Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeConferida || 0)), 0);
}

// Lista de pecas da bag na loja: Recebidas / Faltam, uma linha por laudo.
function bagReceiveListMarkup(lot) {
  if (!lot?.bagDestination) return "";
  const row = (item) => `<li><strong>${escapeHtml(item.triageCode || item.codigoMl || "")}</strong> <span>${escapeHtml(item.sku)}</span> <span class="muted">${escapeHtml(item.descricao || "")}</span></li>`;
  const received = (lot.items || []).filter((item) => Number(item.quantidadeConferida || 0) >= Number(item.quantidade || 0));
  const missing = (lot.items || []).filter((item) => Number(item.quantidadeConferida || 0) < Number(item.quantidade || 0));
  return `<div class="bag-receive-lists">
    <section class="bag-receive-list"><h3>Recebidas (${received.length})</h3><ul>${received.map(row).join("") || '<li class="muted">Nenhuma ainda.</li>'}</ul></section>
    <section class="bag-receive-list"><h3>Faltam (${missing.length})</h3><ul>${missing.map(row).join("") || '<li class="muted">Nada falta.</li>'}</ul></section>
  </div>`;
}

function bagReceiveScanMarkup(lot) {
  return `<form id="bagReceiveScanForm" class="search-bar bag-receive-scan">
    <input id="bagReceiveScanInput" name="code" placeholder="Bipe o laudo" aria-label="Bipe o laudo" autocomplete="off" required />
    <button type="submit">Bipe o laudo</button>
  </form>
  ${bagReceiveListMarkup(lot)}`;
}

// Fechar bag: so bag de entrada, ja liberada e ainda nao sincronizada. Com pecas faltando devolve as que nao
// chegaram; sem faltantes so marca a bag como sincronizada (tudo ja foi movido ou esta na fila).
function bagCloseMissingMarkup(lot) {
  if (!lot?.bagDestination || lot.bagExit || lot.status === "synced" || lot.status === "open") return "";
  const missing = bagMissingCount(lot);
  return `<button type="button" class="ghost danger" data-close-bag-missing="${escapeHtml(lot.id)}" data-missing-count="${missing}">${missing ? "Fechar bag com faltantes" : "Fechar bag"}</button>`;
}

async function submitBagReceiveScan(event, transferLotId) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = form.querySelector("input[name=code]");
  const code = normalizeCode(input.value);
  if (!code) return;
  const message = $("#transferReceiveMessage");
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    const response = await api(`${transferReceiveApiBase(transferLotId)}/receive-scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code })
    });
    renderTransferReceivePage(response.lot);
    const updated = $("#transferReceiveMessage");
    if (updated) {
      updated.style.color = "#0f766e";
      updated.textContent = `Laudo ${code} recebido.`;
    }
    $("#bagReceiveScanInput")?.focus();
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
    input.value = "";
    input.focus();
  } finally {
    button.disabled = false;
  }
}

async function closeBagMissing(transferLotId, button) {
  const count = Number(button.dataset.missingCount || 0);
  if (!confirm(count ? `${count} pecas nao chegaram e voltam para pendente. Fechar a bag?` : "Fechar a bag?")) return;
  button.disabled = true;
  try {
    await api(`/api/transfer-lots/${encodeURIComponent(transferLotId)}/close-missing`, { method: "POST" });
    if (state.transferReceiveOnly) {
      const response = await api(transferReceiveApiBase(transferLotId));
      renderTransferReceivePage(response.lot);
    } else {
      await loadTransferLots(transferLotId);
    }
  } catch (error) {
    const message = $("#transferReceiveMessage") || $("#transferScanMessage");
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    }
    button.disabled = false;
  }
}

function renderTransferReceivePage(lot, { suppressInputFocus = false } = {}) {
  const detail = $("#transferDetail");
  if (isTransferReceiveComplete(lot)) {
    stopTransferCamera();
    renderTransferReceiveCompletePage(lot);
    return;
  }
  if (lot.wmsEnabled) {
    renderTransferWmsEntryPage(lot, { suppressInputFocus });
    return;
  }
  const expected = Number(lot.totalPlanned ?? lot.totalQty ?? 0);
  const finishLabel = lot.source === "triage" ? "Aceitar entrada fisica" : "Finalizar conferencia";
  const secondaryColumnLabel = lot.source === "triage" ? "Laudo" : "Codigo";
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="scan-page transfer-receive-page">
      <div class="scan-heading">
        <div>
          <span class="muted">${escapeHtml(lot.depositoOrigem)} para ${escapeHtml(lot.depositoDestino)}</span>
          <h2>${escapeHtml(lot.name)}</h2>
          ${lot.bagDestination ? `<span class="badge bag-badge">${escapeHtml(lot.bagLabel || lot.bagDestination)}</span>` : ""}
          ${transferDispatchInfoMarkup(lot)}
          ${lot.status === "bagged" ? bagLinkMarkup(lot) : ""}
          ${lot.descricao ? `<p class="muted transfer-description">${escapeHtml(lot.descricao)}</p>` : ""}
        </div>
        <div class="transfer-status-group">
          ${transferReleasedIconMarkup(lot)}
          <span class="badge ${transferStatusClass(lot.status)}">${transferStatusLabel(lot.status, lot)}</span>
        </div>
      </div>
      <div class="summary-grid">
        ${metric("Planejado", lot.totalPlanned ?? lot.totalQty)}
        ${metric("Recebido", lot.totalReceived || 0)}
        ${metric("Diferenca", transferTotalDifferenceLabel(lot))}
      </div>
      <form id="transferTotalReceiveForm" class="transfer-total-form">
        <label>Total recebido
          <input id="transferTotalReceivedInput" name="receivedTotal" type="number" min="0" step="1" inputmode="numeric" value="${lot.bagDestination ? "" : expected}" autocomplete="off" ${suppressInputFocus || lot.bagDestination ? "" : "autofocus"} required />
        </label>
        <label>Operador
          <input name="reporterName" maxlength="120" autocomplete="name" placeholder="Nome de quem recebeu" />
        </label>
        <button type="submit">${finishLabel}</button>
      </form>
      <div id="transferReceiveMessage" class="message"></div>
      ${lot.bagDestination ? bagReceiveScanMarkup(lot) : ""}
      ${lot.bagDestination && !state.transferReceivePublic ? `<div class="actions">${bagCloseMissingMarkup(lot)}</div>` : ""}
      ${transferDivergenceReportPanel(lot)}
      <details class="transfer-items-panel" open>
        <summary>
          <span>Itens da estrutura</span>
          <strong>${lot.totalSkus || 0} SKUs - ${lot.totalPlanned ?? lot.totalQty} unidades</strong>
        </summary>
        <div class="diverse-table transfer-table transfer-receive-table">
          <div class="diverse-row transfer-row diverse-row-head">
            <span>SKU</span>
            <span>${secondaryColumnLabel}</span>
            <span>Produto</span>
            <span>Qtd</span>
          </div>
          ${transferReceiveAllRows(lot)}
        </div>
      </details>
    </section>
  `;
  $("#transferTotalReceiveForm").addEventListener("submit", (event) => submitTransferTotalReceive(event, lot.id));
  detail.querySelector("#transferDivergenceForm")?.addEventListener("submit", (event) => submitTransferDivergenceReport(event, lot.id));
  detail.querySelector("#bagReceiveScanForm")?.addEventListener("submit", (event) => submitBagReceiveScan(event, lot.id));
  if (!suppressInputFocus) schedulePrimaryInputFocus([lot.bagDestination ? "#bagReceiveScanInput" : "#transferTotalReceivedInput"]);
}

function renderTransferWmsEntryPage(lot, { suppressInputFocus = false } = {}) {
  const detail = $("#transferDetail");
  const secondaryColumnLabel = lot.source === "triage" ? "Laudo" : "Codigo";
  const acceptedCode = state.transferWmsLaudo?.transferLotId === lot.id ? state.transferWmsLaudo.code : "";
  const acceptedItem = acceptedCode ? findTransferReceiveItem(lot, acceptedCode) : null;
  const positionOnly = Boolean(acceptedItem && Number(acceptedItem.falta ?? Number(acceptedItem.quantidade || 0) - Number(acceptedItem.quantidadeConferida || 0)) > 0);
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="scan-page transfer-receive-page">
      <div class="scan-heading">
        <div>
          <span class="muted">${escapeHtml(lot.depositoOrigem)} para ${escapeHtml(lot.depositoDestino)}</span>
          <h2>Entrada WMS</h2>
          ${lot.descricao ? `<p class="muted transfer-description">${escapeHtml(lot.descricao)}</p>` : ""}
        </div>
        <div class="transfer-status-group">
          ${transferReleasedIconMarkup(lot)}
          <span class="badge ${transferStatusClass(lot.status)}">${transferStatusLabel(lot.status, lot)}</span>
        </div>
      </div>
      <div class="summary-grid">
        ${metric("A alocar", lot.totalPlanned ?? lot.totalQty)}
        ${metric("Alocado", lot.totalReceived || 0)}
        ${metric("Falta", lot.totalPending ?? 0)}
      </div>
      <form id="transferReceiveForm" class="transfer-total-form wms-entry-form">
        ${positionOnly ? `
        <div class="transfer-confirm-panel">
          <strong>${escapeHtml(acceptedItem.descricao)}</strong>
          <span>${escapeHtml(acceptedItem.sku)} · ${escapeHtml(acceptedCode)}</span>
          <span>Leia a posicao e toque em OK para concluir a transferencia.</span>
        </div>
        <input id="transferReceiveInput" name="code" type="hidden" value="${escapeHtml(acceptedCode)}" />
        ` : `
        <label>Etiqueta da triagem
          <input id="transferReceiveInput" name="code" inputmode="none" placeholder="Bipe LAB, SKU, Codigo ML ou EAN" autocomplete="off" ${suppressInputFocus ? "" : "autofocus"} required />
        </label>
        `}
        <label>Posicao WMS
          <input id="transferWmsLocationInput" name="wmsLocation" inputmode="none" placeholder="${escapeHtml(wmsLocationPlaceholder(lot))}" autocomplete="off" required />
        </label>
        <button type="submit">${positionOnly ? "OK" : "Alocar produto"}</button>
      </form>
      <p id="transferWmsSuggestion" class="wms-suggestion"></p>
      ${state.pendingTransferConfirmation ? transferPendingConfirmation(state.pendingTransferConfirmation) : ""}
      <div id="transferReceiveMessage" class="message"></div>
      ${lot.bagDestination && !state.transferReceivePublic ? `<div class="actions">${bagCloseMissingMarkup(lot)}</div>` : ""}
      ${transferDivergenceReportPanel(lot)}
      <details class="transfer-items-panel" open>
        <summary>
          <span>Itens para alocar</span>
          <strong>${lot.totalSkus || 0} SKUs - ${lot.totalPlanned ?? lot.totalQty} unidades</strong>
        </summary>
        <div class="diverse-table transfer-table transfer-receive-table">
          <div class="diverse-row transfer-row diverse-row-head">
            <span>SKU</span>
            <span>${secondaryColumnLabel}</span>
            <span>Produto</span>
            <span>Qtd</span>
          </div>
          ${transferReceiveAllRows(lot)}
        </div>
      </details>
    </section>
  `;
  $("#transferReceiveForm").addEventListener("submit", (event) => {
    event.preventDefault();
    prepareTransferReceiveConfirmation(lot, { confirmImmediately: positionOnly });
  });
  detail.querySelector("#transferDivergenceForm")?.addEventListener("submit", (event) => submitTransferDivergenceReport(event, lot.id));
  detail.querySelector("[data-confirm-transfer-entry]")?.addEventListener("click", () => confirmTransferReceiveCurrent(lot.id));
  detail.querySelector("[data-cancel-transfer-entry]")?.addEventListener("click", () => cancelTransferReceiveConfirmation(lot));
  if (acceptedCode && !positionOnly) {
    $("#transferReceiveMessage").textContent = "Este laudo nao esta pendente nesta remessa. Confira a transferencia antes de continuar.";
  }
  if (!suppressInputFocus) schedulePrimaryInputFocus([positionOnly ? "#transferWmsLocationInput" : "#transferReceiveInput"]);
}

function wmsLocationPlaceholder(lot) {
  const prefix = String(lot?.wmsPrefix || lot?.depositoDestino || "DESTINO")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `Ex: ${prefix || "DESTINO"}-A01`;
}

function isTransferReceiveComplete(lot) {
  if (lot.status === "synced") return true;
  const planned = Number(lot.totalPlanned ?? lot.totalQty ?? 0);
  const pending = Number(lot.totalPending ?? planned - Number(lot.totalReceived || 0));
  return planned > 0 && pending <= 0;
}

function renderTransferReceiveCompletePage(lot) {
  const detail = $("#transferDetail");
  const secondaryColumnLabel = lot.source === "triage" ? "Laudo" : "Codigo";
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="scan-page transfer-receive-page transfer-complete-page">
      <div class="transfer-complete-hero">
        <span class="transfer-complete-icon" aria-hidden="true">OK</span>
        <div>
          <span class="muted">${escapeHtml(lot.depositoOrigem)} para ${escapeHtml(lot.depositoDestino)}</span>
          <h2>Conferencia encerrada</h2>
          <p>${lot.wmsEnabled ? "Todos os produtos foram alocados no WMS." : "Todas as quantidades desta estrutura foram conferidas."}</p>
        </div>
        <div class="transfer-status-group">
          ${transferReleasedIconMarkup(lot)}
          <span class="badge ${transferStatusClass(lot.status)}">${transferStatusLabel(lot.status, lot)}</span>
        </div>
      </div>
      <div class="summary-grid">
        ${metric("Planejado", lot.totalPlanned ?? lot.totalQty)}
        ${metric(lot.wmsEnabled ? "Alocado" : "Recebido", lot.totalReceived || 0)}
        ${metric("Diferenca", transferTotalDifferenceLabel(lot))}
      </div>
      <div id="transferReceiveMessage" class="message transfer-complete-message">Pode fechar esta tela.</div>
      ${lot.bagDestination && !state.transferReceivePublic ? `<div class="actions">${bagCloseMissingMarkup(lot)}</div>` : ""}
      <details class="transfer-items-panel" open>
        <summary>
          <span>Material ${lot.wmsEnabled ? "alocado" : "conferido"}</span>
          <strong>${lot.totalSkus || 0} SKUs - ${lot.totalReceived || 0} unidades</strong>
        </summary>
        <div class="diverse-table transfer-table transfer-receive-table">
          <div class="diverse-row transfer-row diverse-row-head">
            <span>SKU</span>
            <span>${secondaryColumnLabel}</span>
            <span>Produto</span>
            <span>${lot.wmsEnabled ? "Alocado" : "Recebido"}</span>
          </div>
          ${transferReceiveAllRows(lot, { quantity: "received" })}
        </div>
      </details>
      ${nextTriageLabelScanMarkup(lot)}
      ${transferDivergenceReportPanel(lot)}
    </section>
  `;
  detail.querySelector("#nextTriageLabelForm")?.addEventListener("submit", handleNextTriageLabelSubmit);
  detail.querySelector("#transferDivergenceForm")?.addEventListener("submit", (event) => submitTransferDivergenceReport(event, lot.id));
  schedulePrimaryInputFocus(["#nextTriageLabelInput"]);
}

function nextTriageLabelScanMarkup(lot = {}) {
  if (lot.source !== "triage" || lot.wmsEnabled) return "";
  return `
    <form id="nextTriageLabelForm" class="transfer-total-form next-triage-label-form">
      <label>Proximo laudo
        <input id="nextTriageLabelInput" name="triageCode" placeholder="Bipe a proxima etiqueta LAB" autocomplete="off" required />
      </label>
      <button type="submit">Abrir laudo</button>
    </form>
  `;
}

function handleNextTriageLabelSubmit(event) {
  event.preventDefault();
  const input = event.currentTarget.elements?.triageCode;
  const code = triageCodeFromScan(input?.value || "");
  if (!code) {
    input?.select();
    const message = $("#transferReceiveMessage");
    if (message) {
      message.style.color = "";
      message.textContent = "Bipe uma etiqueta LAB valida para abrir o proximo laudo.";
    }
    return;
  }
  window.location.href = `/laudo/${encodeURIComponent(code)}`;
}

function triageCodeFromScan(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const parts = url.pathname.split("/").filter(Boolean).map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
    const reportIndex = parts.findIndex((part) => normalizeCode(part) === "LAUDO");
    if (reportIndex >= 0 && parts[reportIndex + 1]) return normalizeCode(parts[reportIndex + 1]);
    const triageIndex = parts.findIndex((part) => normalizeCode(part) === "TRIAGEM");
    if (triageIndex >= 0) {
      const codeIndex = normalizeCode(parts[triageIndex + 1]) === "VISUALIZAR" ? triageIndex + 2 : triageIndex + 1;
      if (parts[codeIndex]) return normalizeCode(parts[codeIndex]);
    }
  } catch {
    // Leitores podem enviar apenas o codigo, sem formato de URL.
  }
  const match = raw.match(/LAB-\d{8}-\d{6}/i);
  return normalizeCode(match?.[0] || raw);
}

function transferDivergenceReportPanel(lot) {
  const disabled = false;
  const triageTransfer = lot?.source === "triage";
  return `
    <details class="transfer-divergence-panel">
      <summary>
        <span>${triageTransfer ? "Rejeitar estrutura" : "Reportar divergencia"}</span>
        <strong>${lot.divergenceCount || 0} reportes</strong>
      </summary>
      <form id="transferDivergenceForm" class="transfer-divergence-form">
        <label>Tipo
          <select name="type" ${disabled ? "disabled" : ""} required>
            <option value="falta">Falta de item</option>
            <option value="sobra">Sobra de item</option>
            <option value="avaria">Avaria</option>
            <option value="produto_trocado">Produto trocado</option>
            <option value="outro">Outro</option>
          </select>
        </label>
        <label>Codigo do item
          <input name="code" placeholder="Opcional: Codigo ML, SKU ou EAN" autocomplete="off" ${disabled ? "disabled" : ""} />
        </label>
        <label>Operador
          <input name="reporterName" placeholder="Nome de quem esta conferindo" maxlength="120" autocomplete="name" ${disabled ? "disabled" : ""} />
        </label>
        <label class="transfer-divergence-description">Descricao
          <textarea name="description" rows="4" maxlength="1000" placeholder="${triageTransfer ? "Justifique por que a estrutura esta sendo rejeitada" : "Descreva o que foi encontrado na estrutura"}" ${disabled ? "disabled" : ""} required></textarea>
        </label>
        <button type="submit" ${disabled ? "disabled" : ""}>${triageTransfer ? "Enviar rejeicao" : "Enviar reporte"}</button>
      </form>
    </details>
  `;
}

function transferTotalDifferenceLabel(lot) {
  const difference = Number(lot.totalDifference ?? (Number(lot.totalReceived || 0) - Number(lot.totalPlanned ?? lot.totalQty ?? 0)));
  if (!difference) return "0";
  return difference > 0 ? `+${difference}` : String(difference);
}

async function submitTransferTotalReceive(event, transferLotId) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const message = $("#transferReceiveMessage");
  const payload = Object.fromEntries(new FormData(form).entries());
  const receivedTotal = Number(payload.receivedTotal);
  if (!Number.isInteger(receivedTotal) || receivedTotal < 0) {
    message.style.color = "";
    message.textContent = "Informe o total recebido sem casas decimais.";
    return;
  }
  button.disabled = true;
  message.style.color = "";
  message.textContent = "Finalizando conferencia da estrutura...";
  try {
    const response = await api(`${transferReceiveApiBase(transferLotId)}/confirm-total`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        receivedTotal,
        reporterName: payload.reporterName
      })
    });
    renderTransferReceiveCompletePage(response.lot);
    const updatedMessage = $("#transferReceiveMessage");
    updatedMessage.style.color = "#0f766e";
    if (response.transfer?.queued) {
      updatedMessage.textContent = "Estrutura aceita fisicamente. Transferencia enviada para a fila do Bling.";
    } else {
      updatedMessage.textContent = Number(response.lot.totalDifference || 0)
        ? "Estrutura aceita fisicamente. Divergencia de quantidade registrada; confira a sincronizacao com o Bling."
        : "Estrutura aceita fisicamente. Estoque oficial depende da sincronizacao com o Bling.";
    }
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function submitTransferDivergenceReport(event, transferLotId) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const message = $("#transferReceiveMessage") || $("#transferScanMessage");
  const payload = Object.fromEntries(new FormData(form).entries());
  payload.code = normalizeCode(payload.code || "");
  if (String(payload.description || "").trim().length < 5) {
    if (message) {
      message.style.color = "";
      message.textContent = "Descreva a divergencia com pelo menos 5 caracteres.";
    }
    return;
  }
  button.disabled = true;
  try {
    const response = await api(`${transferReceiveApiBase(transferLotId)}/divergence-reports`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    form.reset();
    state.pendingTransferConfirmation = null;
    renderTransferReceivePage(response.lot);
    const updatedMessage = $("#transferReceiveMessage");
    if (updatedMessage) {
      updatedMessage.style.color = "#0f766e";
      updatedMessage.textContent = "Divergencia reportada na estrutura.";
    }
  } catch (error) {
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    }
  } finally {
    button.disabled = false;
  }
}

function transferPendingConfirmation(pending) {
  const item = pending.item;
  const title = item ? escapeHtml(item.descricao) : "Produto nao identificado na estrutura";
  const force = pending.force === true;
  const subtitle = item ? `${escapeHtml(item.sku)} · ${escapeHtml(item.codigoMl)}` : escapeHtml(pending.code);
  const wmsLocation = String(pending.wmsLocation || "").trim();
  return `
    <section class="transfer-confirm-panel ${force ? "force-transfer-panel" : ""}">
      <span class="muted">${force ? "Codigo fora da estrutura" : "Etiqueta lida"}</span>
      <strong>${title}</strong>
      <span>${subtitle}</span>
      ${wmsLocation ? `<p>Posicao WMS: <strong>${escapeHtml(wmsLocation)}</strong></p>` : ""}
      ${force ? `
        <p>${pending.wmsLocation ? "Deseja forcar a alocacao deste item no WMS?" : "Deseja forcar a entrada fisica deste item e sincronizar com o Bling?"}</p>
        <label>Descreva o ocorrido antes de finalizar
          <textarea id="forceTransferReason" rows="4" maxlength="1000" placeholder="Ex.: item fisico veio junto na caixa, mas nao estava previsto na estrutura."></textarea>
        </label>
      ` : ""}
      <div class="transfer-confirm-actions">
        <button type="button" data-confirm-transfer-entry>${force ? pending.wmsLocation ? "Forcar alocacao" : "Forcar entrada fisica" : pending.wmsLocation ? "Confirmar alocacao" : "Confirmar entrada fisica"}</button>
        <button type="button" class="ghost" data-cancel-transfer-entry>Cancelar leitura</button>
      </div>
    </section>
  `;
}

function transferReceiveRows(lot) {
  const pendingItems = (lot.items || []).filter((item) => Number(item.falta ?? Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeConferida || 0))) > 0);
  return pendingItems.length
    ? pendingItems.map((item) => transferReceiveItemRow(item, { lot })).join("")
    : '<p class="muted transfer-empty">Todos os itens desta estrutura foram conferidos.</p>';
}

function transferReceiveAllRows(lot, options = {}) {
  return (lot.items || []).length
    ? lot.items.map((item) => transferReceiveItemRow(item, { ...options, lot })).join("")
    : '<p class="muted transfer-empty">Nenhum item encontrado nesta estrutura.</p>';
}

function transferReceiveItemRow(item, options = {}) {
  const wmsLocation = String(item.wmsLocation || "").trim();
  const quantity = options.quantity === "received" ? item.quantidadeConferida : item.quantidade;
  const triageItem = options.lot?.source === "triage" || item.triageItemId || item.triageCode;
  const secondaryCode = triageItem ? item.triageCode || item.codigoMl : item.codigoMl;
  return `
    <article class="diverse-row transfer-row">
      <strong>${escapeHtml(item.sku)}</strong>
      <span>${escapeHtml(secondaryCode)}</span>
      <span>${escapeHtml(item.descricao)}${wmsLocation ? `<small>WMS ${escapeHtml(wmsLocation)}</small>` : ""}</span>
      <span>${Number(quantity || 0)}</span>
    </article>
  `;
}

function receiveStatusLabel(status) {
  return ({ pendente: "Pendente", parcial: "Parcial", ok: "OK", sobra: "Sobra" })[status] || "";
}

function findTransferReceiveItem(lot, code) {
  const normalized = normalizeCode(code);
  const matches = (lot.items || []).filter((item) => {
    return (
      normalizeCode(item.codigoMl) === normalized ||
      normalizeCode(item.sku) === normalized ||
      normalizeCode(code39BarcodeValue(item.sku)) === normalized ||
      normalizeCode(item.ean) === normalized ||
      normalizeCode(item.triageCode) === normalized ||
      normalizeCode(item.securitySealCode) === normalized
    );
  });
  return matches.find((item) => Number(item.falta ?? Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeConferida || 0))) > 0) || matches[0] || null;
}

function prepareTransferReceiveConfirmation(lot, { confirmImmediately = false } = {}) {
  if (state.pendingTransferReceive || state.pendingTransferConfirmation) return;
  const input = $("#transferReceiveInput");
  const wmsInput = $("#transferWmsLocationInput");
  if (!input) return;
  const scannedLaudo = String(input.value || "").toUpperCase().match(/LAB-\d{8}-\d{6}/)?.[0] || "";
  const code = normalizeCode(scannedLaudo || input.value);
  const wmsLocation = String(wmsInput?.value || "").trim().toUpperCase();
  input.value = code;
  if (!code) return;
  if (lot.wmsEnabled && !wmsLocation) {
    $("#transferReceiveMessage").style.color = "";
    $("#transferReceiveMessage").textContent = "Informe a posicao WMS para alocar o produto.";
    showWmsPlacementSuggestion(lot, code);
    schedulePrimaryInputFocus(["#transferWmsLocationInput"]);
    return;
  }
  const item = findTransferReceiveItem(lot, code);
  const forcedExcess = item && Number(item.quantidade || 0) === 0;
  const missing = item ? Number(item.falta ?? Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeConferida || 0))) : 0;
  playTransferReadSound();
  if (!item || forcedExcess) {
    state.pendingTransferConfirmation = { transferLotId: lot.id, code, item, force: true, wmsLocation };
    input.value = "";
    if (wmsInput) wmsInput.value = "";
    if (state.transferCameraStream) {
      mountTransferCameraConfirmation(lot);
    } else {
      renderTransferReceivePage(lot);
    }
    const message = $("#transferReceiveMessage");
    message.style.color = "";
    message.textContent = "Codigo lido, mas nao previsto nesta estrutura. Confirme se deseja forcar a entrada fisica e sincronizar com o Bling.";
    schedulePrimaryInputFocus(["#forceTransferReason"]);
    return;
  }
  if (missing <= 0) {
    $("#transferReceiveMessage").style.color = "";
    $("#transferReceiveMessage").textContent = "Este produto ja foi totalmente conferido.";
    input.select();
    return;
  }
  state.pendingTransferConfirmation = { transferLotId: lot.id, code, item, wmsLocation, positionOnly: confirmImmediately };
  if (confirmImmediately) {
    confirmTransferReceiveCurrent(lot.id);
    return;
  }
  input.value = "";
  if (wmsInput) wmsInput.value = "";
  if (state.transferCameraStream) {
    mountTransferCameraConfirmation(lot);
  } else {
    renderTransferReceivePage(lot);
  }
  const message = $("#transferReceiveMessage");
  message.style.color = "#0f766e";
  message.textContent = lot.wmsEnabled ? "Confira o produto e confirme a alocacao no WMS." : "Confira o produto em maos e confirme a entrada fisica. Vendavel so depois do Bling confirmar.";
}

function cancelTransferReceiveConfirmation(lot) {
  state.pendingTransferConfirmation = null;
  if (state.transferCameraStream) {
    clearTransferCameraConfirmation();
    const input = $("#transferReceiveInput");
    const button = $("#transferReceiveForm button");
    if (input) input.disabled = false;
    if (button) button.disabled = false;
  } else {
    renderTransferReceivePage(lot);
  }
  $("#transferReceiveMessage").textContent = "Leitura cancelada.";
}

function mountTransferCameraConfirmation(lot) {
  const cameraPanel = $(".camera-panel");
  const input = $("#transferReceiveInput");
  const button = $("#transferReceiveForm button");
  if (input) input.disabled = true;
  const wmsInput = $("#transferWmsLocationInput");
  if (wmsInput) wmsInput.disabled = true;
  if (button) button.disabled = true;
  if (!cameraPanel || !state.pendingTransferConfirmation) return;
  clearTransferCameraConfirmation();
  cameraPanel.classList.add("has-confirmation");
  cameraPanel.insertAdjacentHTML("beforeend", `<div class="camera-confirmation">${transferPendingConfirmation(state.pendingTransferConfirmation)}</div>`);
  cameraPanel.querySelector("[data-confirm-transfer-entry]")?.addEventListener("click", () => confirmTransferReceiveCurrent(lot.id));
  cameraPanel.querySelector("[data-cancel-transfer-entry]")?.addEventListener("click", () => cancelTransferReceiveConfirmation(lot));
}

function clearTransferCameraConfirmation() {
  $(".camera-panel")?.classList.remove("has-confirmation");
  $(".camera-confirmation")?.remove();
}

async function confirmTransferReceiveCurrent(transferLotId) {
  if (state.pendingTransferReceive) return;
  const pending = state.pendingTransferConfirmation;
  if (!pending || pending.transferLotId !== transferLotId) return;
  const button = $("#transferReceiveForm button");
  const confirmButton = $("[data-confirm-transfer-entry]");
  const input = $("#transferReceiveInput");
  const wmsInput = $("#transferWmsLocationInput");
  const code = pending.code;
  const reason = pending.force ? String($("#forceTransferReason")?.value || "").trim() : "";
  if (pending.force && reason.length < 5) {
    $("#transferReceiveMessage").style.color = "";
    $("#transferReceiveMessage").textContent = "Descreva o ocorrido antes de forcar a transferencia.";
    schedulePrimaryInputFocus(["#forceTransferReason"]);
    return;
  }
  state.pendingTransferReceive = true;
  if (input) input.disabled = true;
  if (wmsInput) wmsInput.disabled = true;
  if (button) button.disabled = true;
  if (confirmButton) confirmButton.disabled = true;
  const shouldResumeCamera = Boolean(state.transferCameraStream);
  try {
    const endpoint = pending.force ? "force-receive-scan" : "receive-scan";
    const response = await api(`${transferReceiveApiBase(transferLotId)}/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pending.force ? { code, reason, wmsLocation: pending.wmsLocation || "" } : { code, wmsLocation: pending.wmsLocation || "" })
    });
    state.pendingTransferConfirmation = null;
    if (pending.positionOnly) {
      state.transferWmsLaudo = null;
      const url = new URL(window.location.href);
      url.searchParams.delete("laudo");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
    if (shouldResumeCamera) stopTransferCamera();
    renderTransferReceivePage(response.lot, { suppressInputFocus: shouldResumeCamera });
    playTransferSuccessSound();
    const message = $("#transferReceiveMessage");
    message.style.color = "#0f766e";
    message.textContent = pending.force
      ? pending.wmsLocation
        ? `${response.item?.sku || code} alocado em ${pending.wmsLocation} com ocorrencia registrada.`
        : `${response.item?.sku || code} aceito fisicamente com ocorrencia registrada. Confira a sincronizacao com o Bling.`
      : pending.wmsLocation
        ? `${response.item?.sku || code} alocado em ${pending.wmsLocation}.`
        : `${response.item?.sku || code} aceito fisicamente. Vendavel so depois do Bling confirmar.`;
    if (shouldResumeCamera && !isTransferReceiveComplete(response.lot)) await startTransferCamera(transferLotId, response.lot);
  } catch (error) {
    playTransferErrorSound();
    if (pending.positionOnly) state.pendingTransferConfirmation = null;
    $("#transferReceiveMessage").style.color = "";
    $("#transferReceiveMessage").textContent = error.message;
  } finally {
    state.pendingTransferReceive = false;
    const currentInput = $("#transferReceiveInput");
    const currentWmsInput = $("#transferWmsLocationInput");
    const currentButton = $("#transferReceiveForm button");
    const currentConfirmButton = $("[data-confirm-transfer-entry]");
    if (currentInput) currentInput.disabled = Boolean(state.pendingTransferConfirmation);
    if (currentWmsInput) currentWmsInput.disabled = Boolean(state.pendingTransferConfirmation);
    if (currentButton) currentButton.disabled = Boolean(state.pendingTransferConfirmation);
    if (currentConfirmButton) currentConfirmButton.disabled = false;
    if (!state.pendingTransferConfirmation && !state.transferCameraStream) {
      schedulePrimaryInputFocus([state.transferWmsLaudo ? "#transferWmsLocationInput" : "#transferReceiveInput"]);
    }
  }
}

function playTransferSuccessSound() {
  playToneSequence([880, 1175], 0.09, 0.04);
}

function playTransferReadSound() {
  playToneSequence([660], 0.08, 0);
}

function playTransferErrorSound() {
  playToneSequence([220, 180], 0.12, 0.03);
}

function playToneSequence(frequencies, duration = 0.1, gap = 0.04) {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return;
  const context = new AudioContext();
  let start = context.currentTime;
  frequencies.forEach((frequency) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.18, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + duration);
    start += duration + gap;
  });
  setTimeout(() => context.close().catch(() => {}), (start - context.currentTime + 0.1) * 1000);
}

async function startTransferCamera(transferLotId, lot) {
  if (!("BarcodeDetector" in window)) {
    $("#transferReceiveMessage").textContent = "Este navegador nao possui leitor de codigo nativo. Use o campo de bipagem.";
    return;
  }
  stopTransferCamera();
  try {
    const detector = new BarcodeDetector({ formats: ["qr_code", "ean_13", "ean_8", "code_128", "code_39", "upc_a", "upc_e"] });
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    state.transferCameraStream = stream;
    const video = $("#transferCameraVideo");
    video.srcObject = stream;
    await video.play();
    state.transferCameraTimer = window.setInterval(async () => {
      if (state.pendingTransferReceive || state.pendingTransferConfirmation) return;
      if (!video.videoWidth) return;
      const codes = await detector.detect(video).catch(() => []);
      const code = chooseTransferCameraCode(codes, lot);
      const now = Date.now();
      if (!code || (code === state.lastCameraCode && now - state.lastCameraScanAt < 10000)) return;
      state.lastCameraCode = code;
      state.lastCameraScanAt = now;
      $("#transferReceiveInput").value = code;
      prepareTransferReceiveConfirmation(lot);
    }, 700);
    $("#transferReceiveMessage").style.color = "#0f766e";
    $("#transferReceiveMessage").textContent = "Camera ativa. Aponte para o codigo de barras.";
  } catch (error) {
    $("#transferReceiveMessage").style.color = "";
    $("#transferReceiveMessage").textContent = `Nao foi possivel abrir a camera: ${error.message}`;
  }
}

function chooseTransferCameraCode(codes, lot) {
  const normalizedCodes = (codes || [])
    .map((item) => ({ value: normalizeCode(item.rawValue), format: String(item.format || "").toLowerCase() }))
    .filter((item) => item.value);
  const matchingCodes = normalizedCodes.filter((item) => findTransferReceiveItem(lot, item.value));
  return (
    matchingCodes.find((item) => item.format === "code_39")?.value ||
    matchingCodes.find((item) => item.format === "code_128")?.value ||
    matchingCodes[0]?.value ||
    ""
  );
}

function stopTransferCamera() {
  if (state.transferCameraTimer) window.clearInterval(state.transferCameraTimer);
  state.transferCameraTimer = null;
  if (state.transferCameraStream) state.transferCameraStream.getTracks().forEach((track) => track.stop());
  state.transferCameraStream = null;
  state.lastCameraCode = "";
  state.lastCameraScanAt = 0;
}

async function loadExpedition(selectId = state.selectedExpeditionOrderId) {
  try {
    const response = await api("/api/wms/expedition");
    state.triageTransferSettings.wmsDeposits = response.wmsDeposits || [];
    state.expedition = {
      orders: response.orders || [],
      stock: response.stock || [],
      totalStock: response.totalStock || 0
    };
    renderExpeditionDepositSelect();
    renderExpeditionOrders();
    if (selectId && state.expedition.orders.some((order) => order.id === selectId)) {
      state.selectedExpeditionOrderId = selectId;
      renderExpeditionDetail(state.expedition.orders.find((order) => order.id === selectId));
    } else {
      clearExpeditionDetail();
    }
  } catch (error) {
    $("#expeditionMessage").textContent = error.message;
  }
}

function renderExpeditionDepositSelect() {
  const select = $("#expeditionOrderForm select[name='storeKey']");
  const depositInput = $("#expeditionOrderForm input[name='wmsDepositName']");
  if (!select) return;
  const current = select.value;
  const stores = expeditionWmsStores();
  select.innerHTML = '<option value="">Escolha uma loja</option>' + stores.map((store) => `
    <option value="${escapeHtml(store.key)}" ${store.key === current ? "selected" : ""}>
      ${escapeHtml(store.name || store.blingStoreId)} - ${escapeHtml(store.wmsDepositName)}
    </option>
  `).join("");
  if (depositInput) {
    const selected = stores.find((store) => store.key === select.value);
    depositInput.value = selected?.wmsDepositName || "";
  }
}

function expeditionWmsStores() {
  const stores = [];
  for (const deposit of state.triageTransferSettings?.wmsDeposits || []) {
    const wmsDepositName = String(deposit.depositName || "").trim();
    for (const store of normalizeWmsStores(deposit.stores || deposit.lojas || deposit.blingStores || deposit.bling_stores)) {
      const name = String(store.name || "").trim();
      const blingStoreId = String(store.blingStoreId || "").trim();
      const key = [wmsDepositName, blingStoreId || name].join("|");
      stores.push({ key, name, blingStoreId, wmsDepositName, expeditionDocument: store.expeditionDocument });
    }
  }
  return stores.sort((a, b) => (a.name || a.blingStoreId).localeCompare(b.name || b.blingStoreId, "pt-BR"));
}

function selectedExpeditionWmsStore(form) {
  return expeditionWmsStores().find((store) => store.key === form.elements.storeKey?.value) || null;
}

function handleExpeditionStoreChange(event) {
  const form = event.currentTarget.closest("form");
  const store = form ? selectedExpeditionWmsStore(form) : null;
  const depositInput = form?.elements?.wmsDepositName;
  if (depositInput) depositInput.value = store?.wmsDepositName || "";
}

async function createExpeditionOrder(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const message = $("#expeditionMessage");
  const store = selectedExpeditionWmsStore(form);
  if (!store) {
    message.textContent = "Escolha uma loja vinculada a um deposito WMS.";
    return;
  }
  button.disabled = true;
  message.style.color = "";
  message.textContent = "Buscando pedidos no Bling...";
  try {
    const response = await api("/api/wms/expedition/bling-orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lojaNome: store.name,
        blingStoreId: store.blingStoreId,
        wmsDepositName: store.wmsDepositName
      })
    });
    state.expedition = response.expedition;
    renderExpeditionOrders();
    renderExpeditionDepositSelect();
    message.style.color = "#0f766e";
    message.textContent = expeditionBlingSyncMessage(response);
    const firstImported = response.imported?.[0]?.id;
    await loadExpedition(firstImported || state.selectedExpeditionOrderId);
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function expeditionBlingSyncMessage(response = {}) {
  const imported = Number(response.imported?.length || 0);
  const pending = Number(response.pending?.length || 0);
  const skipped = Number(response.skipped?.length || 0);
  const parts = [];
  if (imported) parts.push(`${imported} pedido(s) puxado(s) para expedicao`);
  if (pending) parts.push(`${pending} sem saldo WMS`);
  if (skipped) parts.push(`${skipped} ja estava(m) na lista`);
  return parts.length ? `${parts.join(". ")}.` : "Nenhum pedido novo encontrado no Bling para esta loja.";
}

function renderExpeditionOrders() {
  const wrapper = $("#expeditionOrders");
  if (!wrapper) return;
  const orders = state.expedition?.orders || [];
  if (!orders.length) {
    wrapper.innerHTML = '<p class="muted">Nenhum pedido em expedicao.</p>';
    return;
  }
  wrapper.innerHTML = orders.map((order) => `
    <article class="lot-card ${order.id === state.selectedExpeditionOrderId ? "active" : ""}" data-expedition-order="${escapeHtml(order.id)}">
      <div class="transfer-card-title">
        <strong>Pedido ${escapeHtml(order.pedidoNumero)}</strong>
      </div>
      ${order.lojaNome ? `<span class="muted">${escapeHtml(order.lojaNome)}</span>` : ""}
      ${order.wmsDepositName ? `<span class="muted">Deposito WMS: ${escapeHtml(order.wmsDepositName)}</span>` : ""}
      <span class="muted">${order.totalPicked || 0}/${order.totalQty || 0} produto(s) separado(s)</span>
      <span class="badge ${expeditionStatusClass(order.status)}">${expeditionStatusLabel(order.status)}</span>
    </article>
  `).join("");
}

function handleExpeditionOrdersClick(event) {
  const card = event.target.closest("[data-expedition-order]");
  if (!card) return;
  state.selectedExpeditionOrderId = card.dataset.expeditionOrder;
  renderExpeditionOrders();
  renderExpeditionDetail((state.expedition.orders || []).find((order) => order.id === state.selectedExpeditionOrderId));
}

function clearExpeditionDetail() {
  const detail = $("#expeditionDetail");
  if (!detail) return;
  detail.classList.add("empty");
  detail.textContent = "Selecione um pedido para separar.";
}

function renderExpeditionDetail(order) {
  const detail = $("#expeditionDetail");
  if (!detail) return;
  if (!order) {
    clearExpeditionDetail();
    return;
  }
  const completed = order.status === "completed";
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="transfer-panel expedition-panel">
      <div class="work-heading">
        <div>
          <span class="muted">${escapeHtml(order.lojaNome || "Pedido WMS")}</span>
          <h2>Pedido ${escapeHtml(order.pedidoNumero)}</h2>
          ${order.wmsDepositName ? `<p class="muted transfer-description">Deposito WMS: ${escapeHtml(order.wmsDepositName)}</p>` : ""}
        </div>
        <span class="badge ${expeditionStatusClass(order.status)}">${expeditionStatusLabel(order.status)}</span>
      </div>
      <div class="summary-grid">
        ${metric("Itens", order.totalQty || 0)}
        ${metric("Separado", order.totalPicked || 0)}
        ${metric("Falta", order.totalPending || 0)}
        ${metric("Saldo WMS", order.depositStock ?? state.expedition?.totalStock ?? 0)}
      </div>
      <form id="expeditionPickForm" class="transfer-total-form wms-entry-form">
        <label>Posicao WMS
          <input name="positionCode" placeholder="Bipe a posicao" autocomplete="off" ${completed ? "disabled" : "autofocus"} required />
        </label>
        <label>Laudo/produto
          <input name="productCode" placeholder="Bipe o laudo (SKU so se a unidade nao tiver laudo)" autocomplete="off" ${completed ? "disabled" : ""} required />
        </label>
        <button type="submit" ${completed ? "disabled" : ""}>Coletar produto</button>
      </form>
      <p id="expeditionPickMessage" class="message"></p>
      <div class="actions">
        <button type="button" data-print-expedition-label="${escapeHtml(order.id)}" ${Number(order.totalPending || 0) > 0 ? "disabled" : ""}>${expeditionDocumentForOrder(order) === "picking_report" ? "Imprimir relatorio de coleta" : "Imprimir etiqueta ML"}</button>
        <button type="button" data-complete-expedition="${escapeHtml(order.id)}" ${completed || Number(order.totalPending || 0) > 0 ? "disabled" : ""}>Marcar como Atendido</button>
        <button type="button" class="ghost" data-refresh-expedition>Atualizar rota</button>
      </div>
      <section class="expedition-route">
        <div class="transfer-divergence-list-heading">
          <strong>Rota de coleta</strong>
          <span>${(order.route || []).length} posicao(oes)</span>
        </div>
        ${expeditionRouteMarkup(order)}
      </section>
      <section class="expedition-route">
        <div class="transfer-divergence-list-heading">
          <strong>Itens do pedido</strong>
          <span>${(order.items || []).length}</span>
        </div>
        ${expeditionItemsMarkup(order)}
      </section>
    </section>
  `;
  schedulePrimaryInputFocus(["#expeditionPickForm input[name='positionCode']"]);
}

function expeditionRouteMarkup(order) {
  const route = order.route || [];
  if (!route.length) return '<p class="muted transfer-empty">Sem rota disponivel para os itens pendentes.</p>';
  return route.map((step) => `
    <article class="diverse-row transfer-row expedition-row">
      <strong>${escapeHtml(step.wmsLocation)}</strong>
      <span>${escapeHtml(step.sku || step.codigoMl || "")}</span>
      <span>${escapeHtml(step.descricao || "")}${(step.laudos || []).length ? `<br><strong>Laudo: ${step.laudos.map(escapeHtml).join(", ")}</strong>` : '<br><span class="muted">Sem laudo: bipe o SKU</span>'}</span>
      <span>Qtd ${Number(step.quantidade || 0)}</span>
    </article>
  `).join("");
}

function expeditionItemsMarkup(order) {
  return (order.items || []).map((item) => `
    <article class="diverse-row transfer-row expedition-row">
      <strong>${escapeHtml(item.sku || item.codigoMl || "")}</strong>
      <span>${escapeHtml(item.codigoMl || "")}</span>
      <span>${escapeHtml(item.descricao || "")}</span>
      <span>${Number(item.quantidadeSeparada || 0)}/${Number(item.quantidade || 0)}</span>
    </article>
  `).join("");
}

async function handleExpeditionDetailSubmit(event) {
  if (event.target.id !== "expeditionPickForm") return;
  event.preventDefault();
  if (!state.selectedExpeditionOrderId || state.pendingExpeditionPick) return;
  const form = event.target;
  const button = form.querySelector("button");
  const message = $("#expeditionPickMessage");
  const payload = Object.fromEntries(new FormData(form).entries());
  const orderId = state.selectedExpeditionOrderId;
  const before = (state.expedition?.orders || []).find((candidate) => candidate.id === orderId);
  // Como no JZ Transfer: a ultima unidade do pedido ja sai com etiqueta + DANFE key.
  // A janela abre aqui, ainda no gesto da bipagem, para o navegador nao bloquear.
  const labelWindow = Number(before?.totalPending || 0) === 1 ? openPendingLabelWindow() : null;
  state.pendingExpeditionPick = true;
  button.disabled = true;
  try {
    const response = await api(`/api/wms/expedition/orders/${encodeURIComponent(orderId)}/pick`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    state.expedition = response.expedition;
    const order = (state.expedition.orders || []).find((candidate) => candidate.id === orderId);
    renderExpeditionOrders();
    renderExpeditionDetail(order);
    const pickedText = `${response.pick?.code || "Produto"} coletado em ${response.pick?.wmsLocation || ""}.`;
    if (Number(order?.totalPending || 0) > 0) {
      labelWindow?.close();
      playTransferReadSound();
      showExpeditionMessage(pickedText, true);
      return;
    }
    await printAndFinishExpeditionOrder(order, labelWindow, pickedText);
  } catch (error) {
    labelWindow?.close();
    playTransferErrorSound();
    showExpeditionMessage(error.message, false);
    $("#expeditionPickForm input[name='positionCode']")?.select();
  } finally {
    state.pendingExpeditionPick = false;
    if (button.isConnected) button.disabled = false;
  }
}

async function printAndFinishExpeditionOrder(order, labelWindow, pickedText = "") {
  const prefix = pickedText ? `${pickedText} ` : "";
  try {
    await printExpeditionShippingLabel(order.id, labelWindow);
  } catch (error) {
    labelWindow?.close();
    playTransferErrorSound();
    showExpeditionMessage(`${prefix}Pedido completo, mas o(a) ${expeditionDocumentName(order)} nao saiu: ${error.message}`, false);
    return;
  }
  try {
    await finishExpeditionOrder(order.id);
    playToneSequence([880, 1175]);
    showExpeditionMessage(`${prefix}Pedido ${order.pedidoNumero} completo, ${expeditionDocumentName(order)} aberto(a) e marcado como Atendido.`, true);
  } catch (error) {
    playTransferErrorSound();
    showExpeditionMessage(`${prefix}${expeditionDocumentName(order)} aberto(a), mas o pedido nao finalizou: ${error.message}`, false);
  }
}

function openPendingLabelWindow() {
  const labelWindow = window.open("about:blank", "_blank");
  if (!labelWindow) return null;
  labelWindow.document.write('<p style="font-family: Arial, sans-serif; padding: 16px;">Preparando etiqueta...</p>');
  labelWindow.document.close();
  return labelWindow;
}

function expeditionDocumentForOrder(order = {}) {
  const storeName = normalizeSearchText(order.lojaNome);
  const store = expeditionWmsStores().find((candidate) => storeName && normalizeSearchText(candidate.name) === storeName);
  return store?.expeditionDocument === "picking_report" ? "picking_report" : "shipping_label";
}

function expeditionDocumentName(order) {
  return expeditionDocumentForOrder(order) === "picking_report" ? "relatorio de coleta" : "etiqueta";
}

async function printExpeditionShippingLabel(orderId, labelWindow) {
  const response = await api(`/api/wms/expedition/orders/${encodeURIComponent(orderId)}/document`, { method: "POST" });
  const printUrl = `${response.printUrl}?t=${Date.now()}`;
  if (labelWindow && !labelWindow.closed) {
    labelWindow.location.href = printUrl;
    labelWindow.focus();
    return;
  }
  if (!window.open(printUrl, "_blank")) throw new Error("Permita pop-ups para este site e tente novamente.");
}

async function finishExpeditionOrder(orderId) {
  const response = await api(`/api/wms/expedition/orders/${encodeURIComponent(orderId)}/complete`, { method: "POST" });
  state.expedition = response.expedition;
  renderExpeditionOrders();
  renderExpeditionDetail((state.expedition.orders || []).find((candidate) => candidate.id === orderId));
  return response;
}

function showExpeditionMessage(text, ok) {
  const message = $("#expeditionPickMessage");
  if (!message) return;
  message.style.color = ok ? "#0f766e" : "";
  message.textContent = text;
}

async function handleExpeditionDetailClick(event) {
  const refresh = event.target.closest("[data-refresh-expedition]");
  if (refresh) {
    await loadExpedition(state.selectedExpeditionOrderId);
    return;
  }
  const printLabel = event.target.closest("[data-print-expedition-label]");
  if (printLabel) {
    const labelWindow = openPendingLabelWindow();
    printLabel.disabled = true;
    showExpeditionMessage("Preparando impressao...", true);
    try {
      await printExpeditionShippingLabel(printLabel.dataset.printExpeditionLabel, labelWindow);
      showExpeditionMessage("Documento aberto para impressao.", true);
    } catch (error) {
      labelWindow?.close();
      showExpeditionMessage(error.message, false);
    } finally {
      printLabel.disabled = false;
    }
    return;
  }
  const complete = event.target.closest("[data-complete-expedition]");
  if (!complete) return;
  complete.disabled = true;
  try {
    await finishExpeditionOrder(complete.dataset.completeExpedition);
    showExpeditionMessage("Pedido marcado como Atendido.", true);
  } catch (error) {
    showExpeditionMessage(error.message, false);
  } finally {
    if (complete.isConnected) complete.disabled = false;
  }
}

// ---- Estoque WMS: gestao de saldos por posicao/laudo, inventario, reenderecamento ----

function canUseWmsStock() {
  return Boolean(state.user?.transferAccess || state.user?.stockTransferAcceptanceAccess || state.user?.role === "admin");
}

function wmsStockDeposits() {
  return state.wmsStock?.deposits || [];
}

async function loadWmsStock() {
  const form = $("#wmsStockFilterForm");
  if (!form) return;
  renderWmsStockDepositSelect();
  const params = new URLSearchParams();
  if (form.elements.deposit.value) params.set("deposit", form.elements.deposit.value);
  if (form.elements.q.value.trim()) params.set("q", form.elements.q.value.trim());
  try {
    state.wmsStock = await api(`/api/wms/stock?${params}`);
    state.wmsCompare = null;
    renderWmsStockDepositSelect();
    renderWmsStock();
    if (state.wmsStockPanel === "map") loadWmsMap();
  } catch (error) {
    showWmsStockMessage(error.message, false);
  }
}

function renderWmsStockDepositSelect() {
  const deposits = wmsStockDeposits();
  document.querySelectorAll("[data-wms-deposit-select]").forEach((select) => {
    const current = select.value;
    const allowAll = select.dataset.wmsDepositSelect === "filter";
    select.innerHTML = (allowAll ? '<option value="">Todos os depositos</option>' : "") + deposits
      .map((name) => `<option value="${escapeHtml(name)}" ${name === current ? "selected" : ""}>${escapeHtml(name)}</option>`)
      .join("");
    if (!allowAll && !select.value && deposits[0]) select.value = deposits[0];
  });
}

function renderWmsStock() {
  const data = state.wmsStock || { rows: [], units: [], totals: {} };
  const totals = data.totals || {};
  const blingEntryByLaudo = new Map(data.units.filter((unit) => unit.blingEntry).map((unit) => [unit.triageCode, unit.blingEntry]));
  $("#wmsStockTotals").innerHTML = [
    metric("Unidades", totals.units || 0),
    metric("Livres", totals.stored || 0),
    metric("Reservadas", (totals.reserved || 0) + (totals.picked || 0)),
    metric("Posicoes", totals.positions || 0),
    metric("Sem laudo", totals.withoutLaudo || 0, "inventario inicial"),
    metric("Pendentes no Bling", totals.notValidated || 0, "sem cadastro ou sem validacao")
  ].join("");
  const rows = data.rows || [];
  $("#wmsStockRows").innerHTML = rows.length ? `
    <div class="wms-stock-table-wrap">
      <table class="wms-stock-table">
        <thead>
          <tr><th>Posicao</th><th>SKU</th><th>Cod ML / ASIN</th><th>Descricao</th><th class="num">Livre</th><th class="num">Reservado</th><th>Laudos (FIFO)</th><th>Alertas</th></tr>
        </thead>
        <tbody>
          ${rows.map((row) => `
            <tr>
              <td><strong>${escapeHtml(wmsPositionLabel(row.location, row.depositName))}</strong><br><span class="muted">${escapeHtml(row.depositName)}</span></td>
              <td>${escapeHtml(row.sku)}</td>
              <td>${escapeHtml(row.codigoMl || "")}</td>
              <td>${escapeHtml(row.descricao || "")}</td>
              <td class="num">${Number(row.stored || 0)}</td>
              <td class="num">${Number(row.reserved || 0) + Number(row.picked || 0)}</td>
              <td class="wms-stock-laudos">${row.laudos.length ? row.laudos.map((code) => {
                const entry = blingEntryByLaudo.get(code);
                return `<span>${escapeHtml(code)}${entry ? ` <small title="${escapeHtml(entry.error || "")}">${escapeHtml(wmsBlingEntryLabel(entry.status, entry))}</small>` : ""}</span>`;
              }).join("") : '<span class="muted">-</span>'}</td>
              <td>${[
                row.withoutLaudo ? `<span class="badge excess">${row.withoutLaudo} sem laudo</span>` : "",
                row.notValidated ? `<span class="badge danger" title="Cadastre o SKU no Bling e use Revalidar pendentes">${row.notValidated} pendente(s) no Bling</span>` : ""
              ].join(" ")}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  ` : '<p class="muted transfer-empty">Nenhuma unidade no WMS com este filtro. Use o Inventario para guardar o estoque que ja existe.</p>';
  if (state.wmsCompare) renderWmsCompare();
}

function wmsBlingEntryLabel(status, entry = {}) {
  if (status === "stopped") return `Envio ao Bling parado · ${stoppedWmsEntryReason(entry)}`;
  return {
    pending: "Bling na fila",
    sending: "Bling enviando",
    sent: "Entrada no Bling confirmada",
    failed: "Falha no Bling · nova tentativa na fila",
    needs_review: "Conferir entrada no Bling"
  }[status] || "";
}

function stoppedWmsEntryReason({ error = "", needsAuthorization = false }) {
  if (needsAuthorization) return "autorize o Bling de novo em Perfil";
  const reason = String(error || "").trim().replace(/\.$/, "");
  const fix = /sem cadastro ativo no Bling/i.test(reason) ? "Cadastre o SKU no Bling" : "Corrija o motivo";
  return `${reason ? `${reason}. ` : ""}${fix} e clique em Revalidar pendentes no Bling`;
}

function openWmsStockPanel(panel) {
  state.wmsStockPanel = state.wmsStockPanel === panel ? "" : panel;
  document.querySelectorAll("[data-wms-panel]").forEach((button) => button.classList.toggle("ghost", button.dataset.wmsPanel !== state.wmsStockPanel));
  const target = $("#wmsStockPanel");
  if (state.wmsStockPanel === "inventory") {
    target.innerHTML = `
      <form id="wmsInventoryForm" class="wms-stock-form">
        <p class="muted">No Venda B2B, cada laudo guardado agenda a entrada de uma unidade no Bling. Para guardar sem laudo, bipe o SKU e informe a quantidade.</p>
        <label>Deposito<select name="depositName" data-wms-deposit-select="form" required></select></label>
        <label>Posicao<input name="location" placeholder="Bipe a posicao" autocomplete="off" required /></label>
        <label>Laudo ou SKU<input name="code" placeholder="Bipe o laudo ou o SKU" autocomplete="off" required /></label>
        <label>Quantidade<input name="quantity" type="number" min="1" max="500" value="1" required /></label>
        <button type="submit">Guardar no WMS</button>
      </form>
      <div id="wmsInventoryLog" class="wms-stock-log"></div>
    `;
  } else if (state.wmsStockPanel === "relocate") {
    target.innerHTML = `
      <form id="wmsRelocateForm" class="wms-stock-form">
        <p class="muted">Move unidades livres de uma posicao para outra. Unidades reservadas para pedidos nao podem ser movidas.</p>
        <label>Posicao de origem<input name="fromLocation" placeholder="Bipe a posicao atual" autocomplete="off" required /></label>
        <label>Laudo ou SKU<input name="code" placeholder="Bipe o laudo ou o SKU" autocomplete="off" required /></label>
        <label>Quantidade<input name="quantity" type="number" min="1" value="1" required /></label>
        <label>Posicao de destino<input name="toLocation" placeholder="Bipe a nova posicao" autocomplete="off" required /></label>
        <label>Motivo<input name="reason" placeholder="Ex: organizacao, posicao cheia" required /></label>
        <button type="submit">Reenderecar</button>
      </form>
    `;
  } else if (state.wmsStockPanel === "map") {
    target.innerHTML = '<p class="muted">Carregando mapa...</p>';
    loadWmsMap();
  } else if (state.wmsStockPanel === "movements") {
    target.innerHTML = '<p class="muted">Carregando movimentacoes...</p>';
    loadWmsMovements();
  } else {
    target.innerHTML = "";
  }
  renderWmsStockDepositSelect();
  target.querySelector("input[name='location'], input[name='fromLocation']")?.focus();
}

async function loadWmsMovements() {
  const search = $("#wmsStockFilterForm")?.elements.q.value.trim() || "";
  try {
    const response = await api(`/api/wms/movements?limit=200${search ? `&q=${encodeURIComponent(search)}` : ""}`);
    const labels = { entrada: "Entrada", inventario: "Inventario", reenderecamento: "Reenderecamento", coleta: "Coleta", expedicao: "Expedido", estorno_entrada: "Entrada desfeita", migracao: "Saldo anterior" };
    const movements = response.movements || [];
    $("#wmsStockPanel").innerHTML = movements.length ? `
      <div class="wms-stock-table-wrap">
        <table class="wms-stock-table">
          <thead><tr><th>Data</th><th>Tipo</th><th>SKU</th><th>Laudo</th><th>De</th><th>Para</th><th>Motivo</th><th>Operador</th></tr></thead>
          <tbody>
            ${movements.map((movement) => `
              <tr>
                <td>${escapeHtml(new Date(movement.createdAt).toLocaleString("pt-BR"))}</td>
                <td>${escapeHtml(labels[movement.type] || movement.type)}</td>
                <td>${escapeHtml(movement.sku)}</td>
                <td>${escapeHtml(movement.triageCode || "-")}</td>
                <td>${escapeHtml(movement.fromLocation || "-")}</td>
                <td>${escapeHtml(movement.toLocation || "-")}</td>
                <td>${escapeHtml(movement.reason || "")}</td>
                <td>${escapeHtml(movement.operatorName || "")}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    ` : '<p class="muted">Nenhuma movimentacao encontrada.</p>';
  } catch (error) {
    $("#wmsStockPanel").innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
  }
}

async function handleWmsStockSubmit(event) {
  const form = event.target;
  if (form.id === "wmsStockFilterForm") {
    event.preventDefault();
    await loadWmsStock();
    if (state.wmsStockPanel === "movements") loadWmsMovements();
    return;
  }
  if (form.id !== "wmsInventoryForm" && form.id !== "wmsRelocateForm") return;
  event.preventDefault();
  const isInventory = form.id === "wmsInventoryForm";
  const button = form.querySelector("button[type='submit']");
  if (button.disabled) return;
  const payload = Object.fromEntries(new FormData(form).entries());
  button.disabled = true;
  form.querySelector("[data-wms-form-error]")?.remove();
  try {
    if (isInventory) {
      const result = await api("/api/wms/inventory", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const first = result.units?.[0] || {};
      const notice = result.blingEntryQueued ? wmsBlingEntryLabel("pending") : result.warning || (result.blingValidated === false ? "Bling nao respondeu - marcado como pendente" : "");
      const note = notice ? ` (${notice})` : "";
      const pendingClass = result.blingValidated === false ? ' class="wms-log-pending"' : "";
      $("#wmsInventoryLog").insertAdjacentHTML("afterbegin", `<p${pendingClass}>${escapeHtml(`${result.units.length}x ${first.sku}${first.triageCode ? ` (${first.triageCode})` : ""} guardado em ${first.location}${note}`)}</p>`);
      playTransferReadSound();
      // Guardou: limpa tudo e volta para a posicao, pronto para o proximo item.
      form.elements.location.value = "";
      form.elements.code.value = "";
      form.elements.quantity.value = "1";
      form.elements.location.focus({ preventScroll: true });
    } else {
      const result = await api("/api/wms/relocate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      showWmsStockMessage(`${result.moved} unidade(s) movida(s) de ${result.from} para ${result.to}.`, true);
      playTransferReadSound();
      form.reset();
      form.elements.fromLocation.focus();
    }
    await loadWmsStock();
  } catch (error) {
    playTransferErrorSound();
    showWmsStockMessage(error.message, false);
    // No coletor a mensagem do topo fica fora da tela: repete o erro logo abaixo do botao.
    let inline = form.querySelector("[data-wms-form-error]");
    if (!inline) {
      form.insertAdjacentHTML("beforeend", '<p class="message wms-form-error" data-wms-form-error></p>');
      inline = form.querySelector("[data-wms-form-error]");
    }
    inline.textContent = error.message;
    inline.scrollIntoView({ block: "nearest" });
    if (isInventory) {
      // Erro: mantem a posicao e pede para bipar o item de novo.
      form.elements.code.value = "";
      form.elements.quantity.value = "1";
      form.elements.code.focus({ preventScroll: true });
    }
  } finally {
    button.disabled = false;
  }
}

// Mapa por rua: cada coluna mostra os niveis de cima (maior) para baixo, coloridos pela ocupacao.
// Busca o deposito inteiro, sem o filtro de busca, para o mapa mostrar todas as posicoes.
async function loadWmsMap() {
  const layouts = state.wmsStock?.layouts || [];
  const filterDeposit = $("#wmsStockFilterForm")?.elements.deposit.value || "";
  const current = state.wmsMap?.depositName || "";
  const depositName = [filterDeposit, current].find((name) => name && layouts.some((layout) => layout.depositName === name))
    || layouts[0]?.depositName || "";
  if (!depositName) {
    $("#wmsStockPanel").innerHTML = '<p class="muted">Nenhum deposito WMS configurado. Monte as ruas em Perfil &gt; Depositos WMS.</p>';
    return;
  }
  try {
    const stock = await api(`/api/wms/stock?deposit=${encodeURIComponent(depositName)}`);
    const layout = (stock.layouts || layouts).find((item) => item.depositName === depositName) || layouts[0];
    const rowLabels = (layout.rowsConfig || []).map((row) => row.label);
    state.wmsMap = {
      depositName,
      layout,
      units: stock.units || [],
      row: rowLabels.includes(state.wmsMap?.row) && current === depositName ? state.wmsMap.row : rowLabels[0] || ""
    };
    renderWmsMap();
  } catch (error) {
    $("#wmsStockPanel").innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
  }
}

function wmsMapOccupancy(units) {
  const byLocation = new Map();
  for (const unit of units) {
    if (unit.status === "shipped") continue;
    const entry = byLocation.get(unit.location) || { stored: 0, reserved: 0, skus: new Set() };
    if (unit.status === "stored") entry.stored += 1;
    else entry.reserved += 1;
    if (unit.sku) entry.skus.add(unit.sku);
    byLocation.set(unit.location, entry);
  }
  return byLocation;
}

function renderWmsMap() {
  const map = state.wmsMap;
  const target = $("#wmsStockPanel");
  if (!map || !target || state.wmsStockPanel !== "map") return;
  const layouts = state.wmsStock?.layouts || [];
  const rows = map.layout.rowsConfig || [];
  const row = rows.find((item) => item.label === map.row) || rows[0];
  const occupancy = wmsMapOccupancy(map.units);
  const prefix = map.layout.prefix;
  const rowCodes = (label) => {
    const config = rows.find((item) => item.label === label);
    const codes = [];
    for (let column = 1; column <= (config?.columns || 0); column += 1) {
      for (let level = 1; level <= (config?.positions || 0); level += 1) codes.push(`${prefix}-${label}-${column}-${level}`);
    }
    return codes;
  };
  const used = (codes) => codes.filter((code) => occupancy.has(code)).length;
  const columns = [];
  for (let column = 1; column <= (row?.columns || 0); column += 1) {
    const levels = [];
    for (let level = row.positions; level >= 1; level -= 1) {
      const code = `${prefix}-${row.label}-${column}-${level}`;
      const entry = occupancy.get(code);
      const kind = !entry ? "empty" : entry.stored ? "stored" : "reserved";
      const skus = entry ? [...entry.skus] : [];
      const title = entry
        ? `${code}: ${entry.stored} livre(s), ${entry.reserved} reservada(s) - ${skus.join(", ")}`
        : `${code}: vazia`;
      levels.push(`
        <button type="button" class="wms-map-cell ${kind}" data-wms-map-location="${escapeHtml(code)}" title="${escapeHtml(title)}">
          <strong>N${level}</strong>
          <span>${entry ? `${entry.stored + entry.reserved} un` : "vazia"}</span>
          ${skus.length ? `<small>${escapeHtml(skus[0])}${skus.length > 1 ? ` +${skus.length - 1}` : ""}</small>` : ""}
        </button>
      `);
    }
    columns.push(`
      <div class="wms-map-column">
        <span class="wms-map-column-label">C${String(column).padStart(2, "0")}</span>
        ${levels.join("")}
      </div>
    `);
  }
  const allCodes = rows.flatMap((item) => rowCodes(item.label));
  const currentCodes = row ? rowCodes(row.label) : [];
  target.innerHTML = `
    <div class="wms-map">
      <div class="wms-map-heading">
        <label>Deposito
          <select data-wms-map-deposit>
            ${layouts.map((layout) => `<option value="${escapeHtml(layout.depositName)}" ${layout.depositName === map.depositName ? "selected" : ""}>${escapeHtml(layout.depositName)}</option>`).join("")}
          </select>
        </label>
        <span class="muted">${used(allCodes)} de ${allCodes.length} posicoes ocupadas no deposito</span>
      </div>
      <div class="wms-map-rows">
        ${rows.map((item) => {
          const codes = rowCodes(item.label);
          return `<button type="button" class="${item.label === row?.label ? "" : "ghost"}" data-wms-map-row="${escapeHtml(item.label)}">Rua ${escapeHtml(item.label)} <small>${used(codes)}/${codes.length}</small></button>`;
        }).join("")}
      </div>
      ${row ? `<p class="muted">Rua ${escapeHtml(row.label)}: ${row.columns} coluna(s), ${row.positions} nivel(is), ${used(currentCodes)} de ${currentCodes.length} ocupadas. Toque numa posicao para ver o saldo dela.</p>` : ""}
      <div class="wms-map-grid">${columns.join("")}</div>
      <div class="wms-map-legend">
        <span><i class="empty"></i>Vazia</span>
        <span><i class="stored"></i>Com saldo livre</span>
        <span><i class="reserved"></i>So reservada para pedido</span>
      </div>
    </div>
  `;
}

async function handleWmsStockClick(event) {
  const mapRow = event.target.closest("[data-wms-map-row]");
  if (mapRow && state.wmsMap) {
    state.wmsMap.row = mapRow.dataset.wmsMapRow;
    renderWmsMap();
    return;
  }
  const mapCell = event.target.closest("[data-wms-map-location]");
  if (mapCell) {
    const form = $("#wmsStockFilterForm");
    form.elements.deposit.value = state.wmsMap?.depositName || "";
    form.elements.q.value = mapCell.dataset.wmsMapLocation;
    await loadWmsStock();
    $("#wmsStockRows")?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const panel = event.target.closest("[data-wms-panel]");
  if (panel) {
    openWmsStockPanel(panel.dataset.wmsPanel);
    return;
  }
  if (event.target.closest("[data-wms-export]")) {
    exportWmsStock();
    return;
  }
  if (event.target.closest("[data-wms-compare]")) {
    await compareWmsStockWithBling();
    return;
  }
  const revalidate = event.target.closest("[data-wms-revalidate]");
  if (revalidate) await revalidateWmsPendingSkus(revalidate);
}

// Depois de cadastrar no Bling os SKUs guardados como pendentes, reconsulta e tira a marca.
async function revalidateWmsPendingSkus(button) {
  if (button.disabled) return;
  const depositName = $("#wmsStockFilterForm").elements.deposit.value || "";
  button.disabled = true;
  showWmsStockMessage("Consultando os SKUs pendentes no Bling...", true);
  try {
    const result = await api("/api/wms/revalidate-bling", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ depositName }) });
    const parts = [`${result.registered.length} SKU(s) ja cadastrado(s) no Bling`];
    if (result.entriesResumed) parts.push(`${result.entriesResumed} entrada(s) parada(s) de volta na fila do Bling`);
    if (result.stillPending.length) parts.push(`ainda sem cadastro: ${result.stillPending.join(", ")}`);
    if (result.failed.length) parts.push(`sem resposta do Bling: ${result.failed.join(", ")}`);
    showWmsStockMessage(result.checked ? `${parts.join(" · ")}.${result.truncated ? " Rode de novo para conferir o restante." : ""}` : "Nenhum SKU pendente no Bling.", true);
    await loadWmsStock();
  } catch (error) {
    showWmsStockMessage(error.message, false);
  } finally {
    button.disabled = false;
  }
}

async function compareWmsStockWithBling() {
  const deposit = $("#wmsStockFilterForm").elements.deposit.value || wmsStockDeposits()[0] || "";
  if (!deposit) {
    showWmsStockMessage("Configure um deposito WMS para comparar.", false);
    return;
  }
  showWmsStockMessage(`Comparando ${deposit} com o Bling...`, true);
  try {
    state.wmsCompare = await api(`/api/wms/bling-compare?deposit=${encodeURIComponent(deposit)}`);
    renderWmsCompare();
    showWmsStockMessage("", true);
  } catch (error) {
    showWmsStockMessage(error.message, false);
  }
}

function renderWmsCompare() {
  const compare = state.wmsCompare;
  if (!compare) return;
  const divergent = compare.rows.filter((row) => row.diff !== 0);
  $("#wmsStockPanel").innerHTML = `
    <div class="wms-stock-compare-heading">
      <strong>WMS x Bling - ${escapeHtml(compare.depositName)}</strong>
      <span>${divergent.length} SKU(s) com diferenca de ${compare.rows.length}</span>
    </div>
    <div class="wms-stock-table-wrap">
      <table class="wms-stock-table">
        <thead><tr><th>SKU</th><th>Descricao</th><th class="num">WMS</th><th class="num">Bling</th><th class="num">Diferenca</th></tr></thead>
        <tbody>
          ${compare.rows.map((row) => `
            <tr class="${row.diff ? "wms-stock-divergent" : ""}">
              <td>${escapeHtml(row.sku)}</td>
              <td>${escapeHtml(row.descricao || (row.blingStatus === "not_found" ? "Nao encontrado no Bling" : ""))}</td>
              <td class="num">${row.wms}</td>
              <td class="num">${row.bling === null ? "-" : row.bling}</td>
              <td class="num">${row.diff > 0 ? `+${row.diff}` : row.diff}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function exportWmsStock() {
  const units = state.wmsStock?.units || [];
  const statusLabel = { stored: "Livre", reserved: "Reservada", picked: "Coletada" };
  const header = ["Deposito", "Posicao", "SKU", "Cod ML/ASIN", "EAN", "Descricao", "Laudo", "Situacao", "Origem", "Data FIFO", "Validado no Bling"];
  const lines = units.map((unit) => [
    unit.depositName, unit.location, unit.sku, unit.codigoMl, unit.ean, unit.descricao, unit.triageCode,
    statusLabel[unit.status] || unit.status, unit.source === "inventory" ? "Inventario" : "Transferencia",
    unit.source === "inventory" && !unit.triageCode ? "" : String(unit.fifoAt || "").slice(0, 10),
    unit.blingValidated === false ? "Pendente" : "Sim"
  ]);
  const csv = [header, ...lines].map((line) => line.map((value) => `"${String(value ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `estoque-wms-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function showWmsStockMessage(text, ok) {
  const message = $("#wmsStockMessage");
  if (!message) return;
  message.style.color = ok ? "#0f766e" : "";
  message.textContent = text;
}

// Sugestao de posicao na entrada WMS: onde o mesmo produto ja esta guardado.
async function showWmsPlacementSuggestion(lot, code) {
  const target = $("#transferWmsSuggestion");
  if (!target || !lot?.wmsEnabled || !code) return;
  target.textContent = "";
  try {
    const url = state.transferReceiveOnly && state.transferReceivePublic
      ? `/api/public/transfer-lots/${encodeURIComponent(lot.id)}/wms-suggestion?code=${encodeURIComponent(code)}`
      : `/api/wms/suggestion?code=${encodeURIComponent(code)}&deposit=${encodeURIComponent(lot.depositoDestino || "")}`;
    const { suggestions = [] } = await api(url);
    target.textContent = suggestions.length
      ? `Sugestao: guardar junto em ${suggestions.map((item) => `${item.location} (${item.quantity} un.)`).join(", ")}`
      : "Produto novo neste deposito: escolha uma posicao livre.";
  } catch {
    target.textContent = "";
  }
}

function expeditionStatusLabel(status) {
  return ({
    open: "Aberto",
    picking: "Separando",
    ready_print: "Pronto para etiqueta",
    completed: "Atendido"
  })[status] || "Aberto";
}

function expeditionStatusClass(status) {
  if (status === "completed" || status === "ready_print") return "";
  return "excess";
}

async function loadTransferLots(selectId = state.selectedTransferLotId) {
  try {
    const response = await api("/api/transfer-lots");
    const lots = response.lots || [];
    // A lista traz só os recentes; um agrupamento antigo aberto pela busca continua nela.
    const selectedOld = selectId && !lots.some((lot) => lot.id === selectId)
      ? (state.transferLots || []).find((lot) => lot.id === selectId)
      : null;
    state.transferLots = selectedOld ? [selectedOld, ...lots] : lots;
    renderTransferLots();
    renderTransferProductSearchResults();
    if (selectId && state.transferLots.some((lot) => lot.id === selectId)) {
      await selectTransferLot(selectId);
    } else if (!selectId) {
      clearTransferDetail();
    }
  } catch (error) {
    $("#transferMessage").textContent = error.message;
  }
}

function isBlingAuthorizationRequired(error) {
  return error.code === "BLING_AUTHORIZATION_REQUIRED";
}

function blingDepositsErrorText(error) {
  if (isBlingAuthorizationRequired(error)) return `${error.message} Autorize o Bling em Perfil > Integre ao Bling para selecionar os depositos.`;
  if (error.status === 429) return "O Bling atingiu o limite de consultas desta conta. Os depositos voltam a carregar em alguns minutos; voce nao precisa autorizar de novo.";
  return error.message;
}

async function loadBlingDeposits({ force = false, quiet = false } = {}) {
  const form = $("#transferLotForm");
  if (state.blingDepositsLoaded && !force) return;
  renderDepositSelects({ loading: true });
  try {
    const response = await api(`/api/bling/deposits${force ? "?refresh=1" : ""}`);
    state.blingDeposits = response.deposits || [];
    state.blingDepositsLoaded = true;
    state.blingDepositsError = "";
    state.blingDepositsNeedAuthorization = false;
    renderDepositSelects();
    if (!quiet && form && !state.blingDeposits.length) {
      $("#transferMessage").style.color = "";
      $("#transferMessage").textContent = "Nenhum deposito ativo foi encontrado no Bling.";
    }
  } catch (error) {
    state.blingDeposits = [];
    state.blingDepositsLoaded = false;
    state.blingDepositsError = blingDepositsErrorText(error);
    state.blingDepositsNeedAuthorization = isBlingAuthorizationRequired(error);
    renderDepositSelects({ error: error.message });
    if (!quiet && form) {
      $("#transferMessage").style.color = "";
      $("#transferMessage").textContent = state.blingDepositsError;
    }
  }
}

function renderDepositSelects({ loading = false, error = "" } = {}) {
  const selects = [...document.querySelectorAll("#transferLotForm select[name='depositoOrigem'], #transferLotForm select[name='depositoDestino']")];
  if (!selects.length) return;
  const options = loading
    ? '<option value="">Carregando depositos...</option>'
    : error
      ? '<option value="">Depositos indisponiveis</option>'
      : '<option value="">Selecione</option>' + state.blingDeposits.map((deposit) => `<option value="${escapeHtml(deposit.descricao)}">${escapeHtml(deposit.descricao)}</option>`).join("");

  selects.forEach((select) => {
    const previous = select.value;
    select.innerHTML = options;
    select.disabled = loading || Boolean(error) || !state.blingDeposits.length;
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  });
  updateTransferTypeFields();
}

function handleTransferTypeChange() {
  updateTransferTypeFields();
}

// Tipos "bag:<CODIGO>" escolhem um destino da triagem; o servidor define os depositos.
function transferTypeUsesDeposits(type) {
  const value = String(type || "transferencia");
  return value !== "leilao" && !value.startsWith("bag:");
}

function transferLotPayload(values = {}) {
  const type = String(values.type || "transferencia");
  if (type.startsWith("bag:")) {
    return { descricao: values.descricao, type: "transferencia", bagDestination: type.slice(4) };
  }
  return { ...values };
}

function transferBagTypeOptionsMarkup(destinations = []) {
  return [
    '<option value="transferencia">Transferencia comum</option>',
    ...destinations.map((destination) => `<option value="bag:${escapeHtml(destination.code)}">Bag: ${escapeHtml(destination.label || destination.code)}${destination.exit ? " (saida)" : ""}</option>`),
    '<option value="leilao">Leilao (kit)</option>'
  ].join("");
}

function renderTransferTypeOptions() {
  const select = $("#transferLotForm select[name='type']");
  if (!select) return;
  const previous = select.value;
  select.innerHTML = transferBagTypeOptionsMarkup(state.bagDestinations || []);
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  updateTransferTypeFields();
}

async function loadBagDestinations() {
  try {
    const response = await api("/api/triage/settings");
    state.bagDestinations = response.settings?.destinations || [];
  } catch {
    state.bagDestinations = state.triageTransferSettings?.destinations || [];
  }
  renderTransferTypeOptions();
}

function updateTransferTypeFields() {
  const form = $("#transferLotForm");
  if (!form) return;
  const type = form.elements.namedItem("type")?.value || "transferencia";
  const usesDeposits = transferTypeUsesDeposits(type);
  form.querySelectorAll("[data-transfer-deposit-field]").forEach((field) => {
    field.classList.toggle("hidden", !usesDeposits);
    const select = field.querySelector("select");
    if (!select) return;
    select.required = usesDeposits;
    if (!usesDeposits) select.value = "";
  });
}

async function createTransferLot(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  $("#transferMessage").textContent = "";
  button.disabled = true;
  try {
    const payload = transferLotPayload(Object.fromEntries(new FormData(form)));
    if (!payload.bagDestination && payload.type !== "leilao" && normalizeCode(payload.depositoOrigem) === normalizeCode(payload.depositoDestino)) {
      throw new Error("Escolha depositos diferentes para origem e destino.");
    }
    const response = await api("/api/transfer-lots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    form.reset();
    updateTransferTypeFields();
    $("#transferMessage").style.color = "#0f766e";
    const createdName = response.lot?.name ? ` ${response.lot.name}` : "";
    $("#transferMessage").textContent = payload.type === "leilao"
      ? `Agrupamento de leilao${createdName} criado. Bipe etiquetas de triagem ou SKUs.`
      : payload.bagDestination
        ? `Bag${createdName} criada. Pode comecar a bipar.`
        : `Agrupamento${createdName} criado. Pode comecar a bipar.`;
    // A criacao ja retorna o detalhe completo: abra a bipagem sem depender
    // de outras duas consultas, que podem falhar depois de o lote ser salvo.
    state.selectedTransferLotId = response.lot.id;
    state.transferLots = [response.lot, ...state.transferLots.filter((lot) => lot.id !== response.lot.id)];
    renderTransferLots();
    renderTransferDetail(response.lot);
    $("#transferScanInput")?.focus();
  } catch (error) {
    $("#transferMessage").style.color = "";
    $("#transferMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderTransferLots() {
  const wrapper = $("#transferLots");
  if (!wrapper) return;
  if (!state.transferLots.length) {
    wrapper.innerHTML = '<p class="muted">Nenhum agrupamento criado.</p>';
    return;
  }
  const matches = new Set(transferProductSearchMatches().map((match) => match.lot.id));
  wrapper.innerHTML = state.transferLots.map((lot) => `
    <article class="lot-card ${lot.id === state.selectedTransferLotId ? "active" : ""} ${isTransferReleasedForStore(lot.status) ? "transfer-released" : ""} ${matches.has(lot.id) ? "transfer-search-match" : ""}" data-transfer-lot="${escapeHtml(lot.id)}">
      <div class="transfer-card-title">
        <strong>${escapeHtml(lot.name)}</strong>
        ${transferReleasedIconMarkup(lot)}
      </div>
      ${lot.descricao ? `<span class="muted">${escapeHtml(lot.descricao)}</span>` : ""}
      <span class="muted">Tipo: ${transferLotType(lot) === "leilao" ? "Leilao" : "Transferencia"}</span>
      <span class="muted">${lot.totalSkus} SKUs · ${lot.totalQty} unidades</span>
      <span class="muted">${escapeHtml(lot.depositoOrigem)} → ${escapeHtml(lot.depositoDestino)}</span>
      ${lot.source === "triage" ? `<span class="muted">Origem: Triagem${lot.diagnosisCondition ? ` - ${escapeHtml(triageDiagnosisConditionLabel(lot.diagnosisCondition))}` : ""}</span>` : ""}
      ${lot.divergenceCount ? `<span class="transfer-error-count">${lot.divergenceCount} erro${lot.divergenceCount === 1 ? "" : "s"} producao</span>` : ""}
      ${lot.bagDestination ? `<span class="badge bag-badge">${escapeHtml(lot.bagLabel || lot.bagDestination)}</span>` : ""}
      ${lot.status === "bagged" ? bagLinkMarkup(lot) : ""}
      <span class="badge ${transferStatusClass(lot.status)}">${transferStatusLabel(lot.status, lot)}</span>
    </article>
  `).join("");
}

let transferSearchTimer = null;
let transferSearchSeq = 0;

// A lista da tela traz só os agrupamentos recentes e em andamento; a busca vai ao servidor
// e procura em todas as datas (nome, descrição, SKU, código, EAN).
function handleTransferProductSearchInput(event) {
  state.transferSearchQuery = String(event.currentTarget.value || "");
  clearTimeout(transferSearchTimer);
  const query = state.transferSearchQuery.trim();
  if (query.length < 2) {
    transferSearchSeq++;
    state.transferSearchLots = null;
    state.transferSearchLoading = false;
    renderTransferLots();
    renderTransferProductSearchResults();
    return;
  }
  state.transferSearchLoading = true;
  renderTransferProductSearchResults();
  transferSearchTimer = setTimeout(() => searchTransferLots(query), 300);
}

async function searchTransferLots(query) {
  const seq = ++transferSearchSeq;
  try {
    const response = await api(`/api/transfer-lots?q=${encodeURIComponent(query)}`);
    if (seq !== transferSearchSeq) return;
    state.transferSearchLots = response.lots || [];
  } catch (error) {
    if (seq !== transferSearchSeq) return;
    state.transferSearchLots = [];
    $("#transferMessage").textContent = error.message;
  }
  state.transferSearchLoading = false;
  renderTransferLots();
  renderTransferProductSearchResults();
}

async function handleTransferProductSearchClick(event) {
  const button = event.target.closest("[data-open-transfer-match]");
  if (!button) return;
  await selectTransferLot(button.dataset.openTransferMatch);
}

function renderTransferProductSearchResults() {
  const wrapper = $("#transferProductSearchResults");
  if (!wrapper) return;
  const query = String(state.transferSearchQuery || "").trim();
  if (!query) {
    wrapper.innerHTML = '<p class="muted">Digite um produto ou o nome do agrupamento. A lista mostra os ultimos 30 dias e os em andamento; a busca procura em todas as datas.</p>';
    return;
  }
  if (state.transferSearchLoading) {
    wrapper.innerHTML = '<p class="muted">Buscando...</p>';
    return;
  }
  const matches = transferProductSearchMatches();
  if (!matches.length) {
    wrapper.innerHTML = `<p class="muted">Nenhum agrupamento encontrado para "${escapeHtml(query)}".</p>`;
    return;
  }
  wrapper.innerHTML = `
    <div class="transfer-search-summary">${matches.length} agrupamento${matches.length === 1 ? "" : "s"} encontrado${matches.length === 1 ? "" : "s"}</div>
    ${matches.map(transferProductSearchResult).join("")}
  `;
}

function transferProductSearchMatches() {
  const normalized = normalizeSearchText(state.transferSearchQuery);
  if (!normalized) return [];
  // Resultado do servidor quando houver; senão, a lista carregada (recentes e em andamento).
  const source = state.transferSearchLots || state.transferLots || [];
  return source
    .map((lot) => {
      const items = (lot.items || []).filter((item) => transferSearchItemMatches(item, normalized));
      const lotMatches = [lot.name, lot.descricao].some((value) => normalizeSearchText(value).includes(normalized));
      return items.length || lotMatches ? { lot, items } : null;
    })
    .filter(Boolean);
}

function transferSearchItemMatches(item, normalizedQuery) {
  return [item.sku, item.codigoMl, item.ean, item.descricao]
    .some((value) => normalizeSearchText(value).includes(normalizedQuery));
}

function transferProductSearchResult(match) {
  const lot = match.lot;
  const items = match.items;
  return `
    <article class="transfer-search-result">
      <div>
        <strong>${escapeHtml(lot.name)}</strong>
        <span>${escapeHtml(lot.depositoOrigem)} -> ${escapeHtml(lot.depositoDestino)} - ${transferStatusLabel(lot.status, lot)}</span>
      </div>
      <button type="button" class="ghost" data-open-transfer-match="${escapeHtml(lot.id)}">Abrir</button>
      <div class="transfer-search-items">
        ${items.slice(0, 4).map((item) => `
          <span>
            <strong>${escapeHtml(item.sku || item.codigoMl || "")}</strong>
            ${escapeHtml(item.descricao || "")}
            <small>Qtd ${Number(item.quantidade || 0)} - Loja ${Number(item.quantidadeConferida || 0)} - Falta ${Number(item.falta ?? Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeConferida || 0)))}</small>
          </span>
        `).join("")}
        ${items.length > 4 ? `<em>+${items.length - 4} item(ns)</em>` : ""}
      </div>
    </article>
  `;
}

function transferLotsForProduct(product = {}) {
  const productId = String(product.id || "");
  const codigoMl = normalizeCode(product.codigoMl);
  const sku = normalizeCode(product.sku);
  const ean = normalizeCode(product.ean);
  return (state.transferLots || []).filter((lot) => (lot.items || []).some((item) => {
    if (productId && String(item.productId || "") === productId) return true;
    return (
      (codigoMl && normalizeCode(item.codigoMl) === codigoMl) ||
      (sku && normalizeCode(item.sku) === sku) ||
      (sku && normalizeCode(code39BarcodeValue(item.sku)) === sku) ||
      (ean && normalizeCode(item.ean) === ean)
    );
  }));
}

function transferLotsForProductMarkup(product = {}) {
  const lots = transferLotsForProduct(product);
  if (!lots.length) return "";
  return `<small class="product-transfer-refs">Agrupamentos: ${lots.map((lot) => escapeHtml(lot.name)).join(", ")}</small>`;
}

function clearTransferDetail() {
  const detail = $("#transferDetail");
  if (!detail) return;
  detail.classList.add("empty");
  detail.textContent = "Crie ou selecione um agrupamento.";
}

async function handleTransferLotsClick(event) {
  const card = event.target.closest("[data-transfer-lot]");
  if (!card) return;
  await selectTransferLot(card.dataset.transferLot);
}

async function selectTransferLot(transferLotId) {
  state.selectedTransferLotId = transferLotId;
  const response = await api(`/api/transfer-lots/${encodeURIComponent(transferLotId)}`);
  // Outro agrupamento foi escolhido enquanto este carregava: nao troca a tela por um que ja nao e o selecionado.
  if (state.selectedTransferLotId !== transferLotId) return;
  // Agrupamento antigo aberto pela busca: entra na lista para liberar, etiqueta QR etc. acharem os dados.
  if (response.lot && !state.transferLots.some((lot) => lot.id === response.lot.id)) {
    state.transferLots = [response.lot, ...state.transferLots];
  }
  renderTransferLots();
  renderTransferDetail(response.lot);
}

// Envio manual ao Bling pela tela do agrupamento. Bag nunca: recebimento peca a peca, total ou Registrar saida.
function transferBlingActions(lot, canSync) {
  const bag = Boolean(lot?.bagDestination);
  const auction = transferLotType(lot) === "leilao";
  return { kit: Boolean(canSync) && !bag, sync: Boolean(canSync) && !auction && !bag };
}

function withShownTransferPhotos(lot) {
  const shown = state.shownTransferPhotos;
  if (!lot || !Array.isArray(lot.items) || shown?.lotId !== lot.id) return lot;
  return {
    ...lot,
    items: lot.items.map((item) => (item.diagnosisPhoto || item.productPhoto || !shown.photos[item.id]
      ? item
      : { ...item, ...shown.photos[item.id] }))
  };
}

function rememberShownTransferPhotos(lot) {
  const photos = {};
  for (const item of lot?.items || []) {
    if (item.diagnosisPhoto || item.productPhoto) photos[item.id] = { diagnosisPhoto: item.diagnosisPhoto || "", productPhoto: item.productPhoto || "" };
  }
  state.shownTransferPhotos = { lotId: lot?.id, photos };
}

function renderTransferDetail(lot, { lastCode = "" } = {}) {
  rememberShownTransferPhotos(lot);
  const canSync = !["operator", "account_admin"].includes(state.user?.role);
  const blingActions = transferBlingActions(lot, canSync);
  const synced = lot.status === "synced";
  const cdLocked = lot.status !== "open";
  const auction = transferLotType(lot) === "leilao";
  const receivedMetricLabel = auction ? "Itens" : lot.wmsEnabled ? "Alocado WMS" : lot.source === "triage" ? "Aceite estoque" : "Conferido loja";
  const displayItems = prioritizeTransferItems(lot.items || [], lastCode);
  const detail = $("#transferDetail");
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="transfer-panel">
      <div class="work-heading">
        <div>
          <span class="muted">${auction ? "Agrupamento: Leilao" : `${escapeHtml(lot.depositoOrigem)} → ${escapeHtml(lot.depositoDestino)}`}</span>
          <h2>${escapeHtml(lot.name)}</h2>
          ${lot.descricao ? `<p class="muted transfer-description">${escapeHtml(lot.descricao)}</p>` : ""}
        </div>
        <div class="transfer-status-group">
          ${transferReleasedIconMarkup(lot)}
          <span class="badge ${transferStatusClass(lot.status)}">${transferStatusLabel(lot.status, lot)}</span>
        </div>
      </div>
      <form id="transferScanForm" class="search-bar" data-transfer-lot-id="${escapeHtml(lot.id)}">
        <input id="transferScanInput" name="code" placeholder="${auction ? "Bipe a etiqueta de triagem ou SKU" : "CD: bipe Codigo ML ou SKU para montar a estrutura"}" autocomplete="off" ${synced || cdLocked ? "disabled" : ""} required />
        <button type="submit" ${synced || cdLocked ? "disabled" : ""}>Adicionar</button>
        ${synced || cdLocked ? "" : `<button type="button" class="ghost" data-agrupamento-celular="${escapeHtml(lot.id)}">📱 Bipar pelo celular</button>`}
        ${synced || cdLocked ? "" : celularLeitorAgrupamentoButtonMarkup()}
      </form>
      <p id="transferScanMessage" class="message"></p>
      <div class="summary-grid">
        ${metric("SKUs", lot.totalSkus)}
        ${metric(auction ? "Etiquetas" : "Planejado CD", lot.totalPlanned ?? lot.totalQty)}
        ${metric(receivedMetricLabel, lot.totalReceived || 0)}
        ${auction ? metric("Fotos", (lot.items || []).filter((item) => item.diagnosisPhoto).length) : metric("Falta", lot.totalPending ?? 0)}
      </div>
      <div class="summary-grid ${auction ? "hidden" : ""}">
        ${metric("Origem", lot.depositoOrigem)}
        ${metric("Destino", lot.depositoDestino)}
      </div>
      ${transferDivergenceReportsList(lot)}
      ${transferMissingPhotosMarkup(lot)}
      <div class="actions">
        ${lot.items.length ? `<a class="button-link" href="/api/transfer-lots/${encodeURIComponent(lot.id)}/files">Baixar arquivos do lote (Excel + fotos)</a>` : ""}
        <button type="button" data-print-transfer-qr="${escapeHtml(lot.id)}" ${!lot.items.length ? "disabled" : ""}>Imprimir QR do agrupamento</button>
        ${lot.bagExit
          ? `<button type="button" data-dispatch-transfer="${escapeHtml(lot.id)}" ${lot.dispatchedAt || cdLocked || !lot.items.length ? "disabled" : ""}>Registrar saida</button>`
          : `<button type="button" data-release-transfer="${escapeHtml(lot.id)}" ${synced || cdLocked || !lot.items.length || transferItemsMissingPhoto(lot).length ? "disabled" : ""}>${auction ? "Fechar agrupamento" : lot.wmsEnabled ? "Liberar para WMS" : lot.source === "triage" ? "Liberar para aceite" : "Liberar agrupamento"}</button>`}
        ${bagCloseMissingMarkup(lot)}
        ${lot.bagDestination && lot.status === "open" ? `<button type="button" class="ghost danger" data-delete-bag="${escapeHtml(lot.id)}">Excluir bag</button>` : ""}
        ${auction || lot.bagExit ? "" : `<a class="button-link" href="${escapeHtml(transferReceivePath(lot))}">${lot.wmsEnabled ? "Alocar produto" : lot.source === "triage" ? "Aceitar entrada fisica" : "Abrir conferencia da loja"}</a>`}
      </div>
      ${blingActions.kit ? `<div class="actions"><label>Preco de venda do lote (R$) <input id="transferKitSalePrice" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0,00" /></label><button type="button" data-create-auction-kit="${escapeHtml(lot.id)}" ${!lot.items.length || transferItemsMissingPhoto(lot).length || (auction && lot.status !== "ready_sync") ? "disabled" : ""}>${auction ? synced ? "Lote criado no Bling" : "Criar lote no Bling" : "Transformar em produto no Bling"}</button><small>Kit com estoque virtual e baixa nos componentes. ${auction ? "Feche o agrupamento antes de criar." : "Usa todos os SKUs e quantidades bipadas. Ao criar, a montagem do agrupamento sera encerrada."}</small></div>` : ""}
      <div class="actions ${blingActions.sync ? "" : "hidden"}">
        <button type="button" data-sync-transfer="${escapeHtml(lot.id)}" ${synced || !lot.items.length || !(lot.totalReceived || 0) ? "disabled" : ""}>Enviar transferencia ao Bling</button>
      </div>
      <div class="diverse-table transfer-table">
          <div class="diverse-row transfer-row diverse-row-head">
            <span>SKU</span>
            <span>${auction ? "Etiqueta / SKU" : "Codigo"}</span>
            <span>Produto</span>
            <span>${auction ? "Qtd" : "CD"}</span>
            <span>${auction ? "Foto" : "Loja"}</span>
            <span>${auction ? "Laudo" : "Falta"}</span>
            <span>Ações</span>
          </div>
        ${displayItems.length ? displayItems.map((item) => transferItemRow(item, synced || cdLocked)).join("") : '<p class="muted transfer-empty">Nenhum produto bipado.</p>'}
      </div>
    </section>
  `;
  schedulePrimaryInputFocus(["#transferScanInput"]);
  syncAgrupamentoCelularRefresh();
}

// Bipagem pelo celular no agrupamento: pareamento por QR e recarga do detalhe enquanto o celular bipa.
const AGRUPAMENTO_CELULAR_REFRESH_MS = 5000;
const AGRUPAMENTO_CELULAR_CONECTAR_MS = 10 * 60_000;

function agrupamentoCelularAtivo() {
  const pareamento = state.agrupamentoCelular;
  if (!pareamento || !state.selectedTransferLotId || pareamento.transferLotId !== state.selectedTransferLotId) return false;
  const tab = $("#transfersTab");
  if (!tab || tab.classList.contains("hidden")) return false;
  return $("#transferScanForm")?.dataset.transferLotId === pareamento.transferLotId;
}

function syncAgrupamentoCelularRefresh() {
  const pareamento = state.agrupamentoCelular;
  if (!pareamento) return;
  if (!agrupamentoCelularAtivo()) {
    clearInterval(pareamento.refreshTimer);
    pareamento.refreshTimer = null;
    return;
  }
  if (!pareamento.refreshTimer) pareamento.refreshTimer = setInterval(refreshAgrupamentoCelular, AGRUPAMENTO_CELULAR_REFRESH_MS);
}

function closeAgrupamentoCelularModal() {
  document.querySelector(".celular-modal[data-agrupamento-modal]")?.remove();
}

async function refreshAgrupamentoCelular() {
  const pareamento = state.agrupamentoCelular;
  if (!pareamento) return;
  if (!agrupamentoCelularAtivo()) { syncAgrupamentoCelularRefresh(); return; }
  if (pareamento.busy || state.transferScanBusy) return;
  const active = document.activeElement;
  // Digitando em outro campo do detalhe (ex.: preco do kit): nao re-renderiza por cima.
  if (active && active.id !== "transferScanInput" && (["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) || active.isContentEditable)) return;
  // Algo digitado no campo de bipagem do PC: nao re-renderiza por cima.
  if ($("#transferScanInput")?.value) return;
  const transferLotId = pareamento.transferLotId;
  pareamento.busy = true;
  try {
    const url = `/api/transfer-lots/${encodeURIComponent(transferLotId)}`;
    const desatualizado = (r) => state.agrupamentoCelular !== pareamento || !agrupamentoCelularAtivo() || state.transferScanBusy || !r.lot;
    // A consulta a cada 5s vem sem as fotos; o detalhe com fotos so e buscado quando algo mudou.
    const leve = await api(`${url}?fotos=0`);
    if (desatualizado(leve)) return;
    const assinatura = JSON.stringify(leve.lot);
    if (assinatura === pareamento.assinatura) return;
    const response = await api(url);
    if (desatualizado(response)) return;
    pareamento.assinatura = assinatura;
    const input = $("#transferScanInput");
    const hadFocus = document.activeElement === input;
    const typed = input ? { value: input.value, start: input.selectionStart, end: input.selectionEnd } : null;
    const messageEl = $("#transferScanMessage");
    const message = messageEl ? { text: messageEl.textContent, color: messageEl.style.color } : null;
    state.transferLots = (state.transferLots || []).map((lot) => (lot.id === response.lot.id ? { ...lot, ...response.lot } : lot));
    renderTransferLots();
    renderTransferDetail(response.lot);
    const novo = $("#transferScanInput");
    if (novo && typed) {
      novo.value = typed.value;
      if (hadFocus) {
        novo.focus();
        try { novo.setSelectionRange(typed.start, typed.end); } catch { /* campo sem selecao */ }
      }
    }
    const novaMensagem = $("#transferScanMessage");
    if (novaMensagem && message) { novaMensagem.textContent = message.text; novaMensagem.style.color = message.color; }
  } catch {
    // Falha de rede passageira: tenta de novo no proximo ciclo.
  } finally {
    pareamento.busy = false;
  }
}

async function openAgrupamentoCelular(button) {
  const transferLotId = button.dataset.agrupamentoCelular || state.selectedTransferLotId;
  if (!transferLotId) return;
  const message = $("#transferScanMessage");
  button.disabled = true;
  try {
    let pareamento = state.agrupamentoCelular;
    if (!pareamento || pareamento.transferLotId !== transferLotId || pareamento.expiraEm <= Date.now() + 30_000) {
      clearInterval(pareamento?.refreshTimer);
      const result = await api(`/api/celular/pareamento/agrupamento/${encodeURIComponent(transferLotId)}`, { method: "POST" });
      pareamento = { transferLotId, token: result.token, url: result.url, expiraEm: result.expiraEm || Date.now() + AGRUPAMENTO_CELULAR_CONECTAR_MS, refreshTimer: null, busy: false, assinatura: "" };
      state.agrupamentoCelular = pareamento;
    }
    closeAgrupamentoCelularModal();
    const modal = document.createElement("div");
    modal.className = "celular-modal";
    modal.dataset.agrupamentoModal = "1";
    modal.innerHTML = `<div class="celular-modal-box" role="dialog" aria-modal="true">
      <h3>📱 Bipar pelo celular</h3>
      <img alt="QR code para bipar pelo celular" width="260" height="260" />
      <p>Aponte a camera do celular. O QR vale 10 minutos para conectar; depois o celular continua bipando mesmo com este computador fechado.</p>
      <p>Os itens sem foto aparecem no celular com o botao Tirar foto.</p>
      <button type="button" class="ghost" data-agrupamento-celular-fechar>Fechar</button>
    </div>`;
    modal.querySelector("img").src = `/api/qr.svg?value=${encodeURIComponent(pareamento.url)}`;
    modal.addEventListener("click", (event) => {
      if (event.target === modal || event.target.closest("[data-agrupamento-celular-fechar]")) closeAgrupamentoCelularModal();
    });
    document.body.appendChild(modal);
    syncAgrupamentoCelularRefresh();
  } catch (error) {
    if (message) { message.style.color = ""; message.textContent = error.message; }
  } finally {
    button.disabled = false;
  }
}

function prioritizeTransferItems(items, code) {
  const normalized = normalizeCode(code);
  return [...items].sort((a, b) => {
    if (normalized) {
      const matchOrder = Number(transferItemMatchesCode(b, normalized)) - Number(transferItemMatchesCode(a, normalized));
      if (matchOrder) return matchOrder;
    }
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });
}

function transferItemMatchesCode(item, normalizedCode) {
  return [item.codigoMl, item.sku, code39BarcodeValue(item.sku), item.ean]
    .some((value) => normalizeCode(value) === normalizedCode);
}

function transferDivergenceReportsList(lot) {
  const reports = lot.divergenceReports || [];
  if (!reports.length) return "";
  return `
    <section class="transfer-divergence-list">
      <div class="transfer-divergence-list-heading">
        <strong>Divergencias reportadas</strong>
        <span>${reports.length}</span>
      </div>
      ${reports.map((report) => `
        <article class="transfer-divergence-item">
          <div>
            <strong>${transferDivergenceTypeLabel(report.type)}</strong>
            <span>${formatDateTime(report.createdAt)}${report.reporterName ? ` - ${escapeHtml(report.reporterName)}` : ""}</span>
          </div>
          ${report.code ? `<code>${escapeHtml(report.code)}</code>` : ""}
          <p>${escapeHtml(report.description)}</p>
        </article>
      `).join("")}
    </section>
  `;
}

function transferDivergenceTypeLabel(type) {
  return ({
    falta: "Falta de item",
    sobra: "Sobra de item",
    avaria: "Avaria",
    produto_trocado: "Produto trocado",
    outro: "Outro"
  })[type] || "Divergencia";
}

// Trava de foto: so vale com o agrupamento aberto. Quem decide de verdade e o servidor.
function transferItemsMissingPhoto(lot) {
  return lot?.status === "open" && !lot.bagExit ? (lot.items || []).filter((item) => item.hasPhoto === false) : [];
}

function transferMissingPhotosMarkup(lot) {
  const missing = transferItemsMissingPhoto(lot).length;
  if (!missing) return "";
  return `<div class="transfer-missing-photos" role="status">
    <strong>${missing === 1 ? "Falta foto em 1 item" : `Faltam fotos em ${missing} itens`}. O agrupamento so fecha com todas.</strong>
    <button type="button" data-agrupamento-celular="${escapeHtml(lot.id)}">📱 Tirar fotos pelo celular</button>
  </div>`;
}

function transferItemPhotoActions(item, locked) {
  if (locked || item.hasPhoto === undefined) return "";
  if (item.hasPhoto && (item.triageItemId || !item.diagnosisPhoto)) return "";
  return `<label class="transfer-photo-upload">${item.hasPhoto ? "Trocar foto" : "Adicionar foto"}<input type="file" accept="image/png,image/jpeg,image/webp" data-transfer-photo="${escapeHtml(item.id)}" /></label>`;
}

async function handleTransferPhotoChange(event) {
  const input = event.target.closest("[data-transfer-photo]");
  const file = input?.files?.[0];
  const transferLotId = state.selectedTransferLotId;
  if (!file || !transferLotId) return;
  const show = (text, color = "") => {
    const message = $("#transferScanMessage");
    if (message) { message.style.color = color; message.textContent = text; }
  };
  input.disabled = true;
  show("Enviando foto...");
  try {
    const photo = await imageFileToDataUrl(file);
    const response = await api(`/api/transfer-lots/${encodeURIComponent(transferLotId)}/items/${encodeURIComponent(input.dataset.transferPhoto)}/photo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photo })
    });
    if (state.selectedTransferLotId !== transferLotId) return;
    renderTransferDetail(response.lot);
    show("Foto salva.", "#0f766e");
  } catch (error) {
    input.disabled = false;
    input.value = "";
    show(error.message);
  }
}

function transferItemRow(item, synced) {
  const falta = item.falta ?? Math.max(0, Number(item.quantidade || 0) - Number(item.quantidadeConferida || 0));
  const photoSrc = triagePhotoList(item.diagnosisPhoto)[0] || item.productPhoto || "";
  const photo = photoSrc
    ? `<img class="transfer-row-photo" src="${escapeHtml(photoSrc)}" alt="Foto do item" />`
    : item.hasPhoto === false && !synced ? '<span class="transfer-no-photo">Sem foto</span>' : "";
  const triageGrouped = Boolean(item.triageItemId);
  return `
    <article class="diverse-row transfer-row">
      <strong>${escapeHtml(item.sku)}</strong>
      <span>${escapeHtml(item.codigoMl)}</span>
      <span>${photo}${escapeHtml(item.descricao)}${item.diagnosisCondition ? `<small>${escapeHtml(triageDiagnosisConditionLabel(item.diagnosisCondition))}</small>` : ""}</span>
      <span>${item.quantidade}</span>
      <span>${triageGrouped ? item.diagnosisPhoto ? "Sim" : "Nao" : item.quantidadeConferida || 0}</span>
      <span>${triageGrouped ? escapeHtml(triageDiagnosisConditionLabel(item.diagnosisCondition)) : falta}</span>
      <span class="transfer-row-actions">
        ${transferItemPhotoActions(item, synced)}
        <button type="button" class="danger ghost" data-transfer-decrement="${escapeHtml(item.id)}" ${synced ? "disabled" : ""}>Diminuir</button>
        <button type="button" class="danger ghost" data-transfer-delete="${escapeHtml(item.id)}" ${synced ? "disabled" : ""}>Excluir</button>
      </span>
    </article>
  `;
}

function transferLotType(lot = {}) {
  const type = normalizeCode(lot.type || lot.groupingType || "");
  return type === "LEILAO" || type === "LEILÃO" ? "leilao" : "transferencia";
}

function transferStatusLabel(status, lot = {}) {
  if (status === "bagged") return "Na bag";
  if (transferLotType(lot) === "leilao") {
    return ({
      open: "Em montagem",
      ready_sync: "Fechado",
      divergent: "Divergente",
      synced: "Finalizado"
    })[status] || "Em montagem";
  }
  if (lot?.source === "triage" && lot?.wmsEnabled) {
    return ({
      open: "Aguardando transferencia",
      waiting_store: "Aguardando alocacao WMS",
      checking: "Alocacao em andamento",
      ready_sync: "Alocacao concluida",
      divergent: "Alocacao divergente",
      synced: "Sincronizada no Bling"
    })[status] || "Aberta";
  }
  if (lot?.source === "triage") {
    return ({
      open: "Aguardando transferencia",
      waiting_store: "Aguardando aceite de estoque",
      checking: "Aceite em andamento",
      ready_sync: "Aceite concluido",
      divergent: "Aceite divergente",
      synced: "Sincronizada no Bling"
    })[status] || "Aberta";
  }
  return ({
    open: "CD montando",
    waiting_store: "Agrupamento liberado",
    checking: "Loja conferindo",
    ready_sync: "Conferida",
    divergent: "Divergente",
    synced: "Sincronizada no Bling"
  })[status] || "Aberta";
}

function isTransferReleasedForStore(status) {
  return ["waiting_store", "checking", "ready_sync", "divergent"].includes(status);
}

function transferReleasedIconMarkup(lot = {}) {
  if (!isTransferReleasedForStore(lot.status)) return "";
  const label = lot.wmsEnabled ? "Aguardando alocacao WMS" : lot.source === "triage" ? "Aguardando aceite de estoque" : "Agrupamento liberado";
  return `<span class="transfer-store-check" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">&#10003;</span>`;
}

function transferStatusClass(status) {
  if (status === "synced" || status === "ready_sync") return "";
  if (status === "divergent") return "danger";
  return "excess";
}

async function handleTransferDetailSubmit(event) {
  if (event.target.id !== "transferScanForm") return;
  event.preventDefault();
  // Bipa no agrupamento que esta na tela, nao no ultimo clicado (que ainda pode estar carregando).
  const transferLotId = event.target.dataset.transferLotId || state.selectedTransferLotId;
  if (!transferLotId) return;
  const input = event.target.querySelector("input[name='code']");
  const button = event.target.querySelector("button");
  // O token do QR publico (/p/<token>) diferencia maiusculas: so os demais codigos vao em maiusculas.
  const code = /\/p\//i.test(input.value) ? input.value.trim() : normalizeCode(input.value);
  input.value = code;
  if (!code) return;
  button.disabled = true;
  state.transferScanBusy = true;
  try {
    const response = await api(`/api/transfer-lots/${encodeURIComponent(transferLotId)}/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code })
    });
    input.value = "";
    // A resposta vem sem o conteudo das fotos (leve); reusa as ja mostradas ate o recarregamento abaixo.
    renderTransferDetail(withShownTransferPhotos(response.lot), { lastCode: code });
    await loadTransferLots(response.lot.id);
    $("#transferScanMessage").style.color = "#0f766e";
    $("#transferScanMessage").textContent = `${response.product.sku} adicionado ao agrupamento.`;
  } catch (error) {
    $("#transferScanMessage").style.color = "";
    $("#transferScanMessage").textContent = error.message;
    input.select();
  } finally {
    state.transferScanBusy = false;
    button.disabled = false;
    schedulePrimaryInputFocus(["#transferScanInput"]);
  }
}

async function handleTransferDetailClick(event) {
  if (event.target.closest("[data-celular-leitor-agrupamento]")) {
    handleCelularLeitorButtonClick();
    return;
  }
  const agrupamentoCelular = event.target.closest("[data-agrupamento-celular]");
  if (agrupamentoCelular) {
    await openAgrupamentoCelular(agrupamentoCelular);
    return;
  }
  const deleteButton = event.target.closest("[data-transfer-delete]");
  if (deleteButton && state.selectedTransferLotId) {
    if (!confirm("Excluir este item do agrupamento?")) {
      return;
    }
    deleteButton.disabled = true;
    try {
      const response = await api(`/api/transfer-lots/${encodeURIComponent(state.selectedTransferLotId)}/items/${encodeURIComponent(deleteButton.dataset.transferDelete)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      renderTransferDetail(response.lot);
      await loadTransferLots(state.selectedTransferLotId);
      $("#transferScanMessage").style.color = "#0f766e";
      $("#transferScanMessage").textContent = "Item excluido do agrupamento.";
    } catch (error) {
      $("#transferScanMessage").style.color = "";
      $("#transferScanMessage").textContent = error.message;
    }
    return;
  }

  const decrement = event.target.closest("[data-transfer-decrement]");
  if (decrement && state.selectedTransferLotId) {
    decrement.disabled = true;
    try {
      const response = await api(`/api/transfer-lots/${encodeURIComponent(state.selectedTransferLotId)}/items/${encodeURIComponent(decrement.dataset.transferDecrement)}/decrement`, { method: "POST" });
      renderTransferDetail(response.lot);
      await loadTransferLots(state.selectedTransferLotId);
    } catch (error) {
      $("#transferScanMessage").textContent = error.message;
    }
    return;
  }

  const sync = event.target.closest("[data-sync-transfer]");
  const kit = event.target.closest("[data-create-auction-kit]");
  if (kit) {
    const salePrice = Number($("#transferKitSalePrice")?.value);
    if (!Number.isFinite(salePrice) || salePrice <= 0) {
      $("#transferScanMessage").textContent = "Informe o preco de venda do lote, maior que zero.";
      $("#transferKitSalePrice")?.focus();
      return;
    }
    kit.disabled = true;
    try {
      const result = await api(`/api/transfer-lots/${encodeURIComponent(kit.dataset.createAuctionKit)}/bling/kit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ salePrice }) });
      await loadTransferLots(kit.dataset.createAuctionKit);
      $("#transferScanMessage").textContent = `${result.nome || "Lote"} criado no Bling. SKU: ${result.codigo}`;
    } catch (error) {
      $("#transferScanMessage").textContent = error.message;
      kit.disabled = false;
    }
  }
  if (sync) await syncTransferLot(sync.dataset.syncTransfer, sync);

  const release = event.target.closest("[data-release-transfer]");
  if (release) await releaseTransferLot(release.dataset.releaseTransfer, release);

  const dispatch = event.target.closest("[data-dispatch-transfer]");
  if (dispatch) await dispatchBag(dispatch.dataset.dispatchTransfer, dispatch);

  const closeMissing = event.target.closest("[data-close-bag-missing]");
  if (closeMissing) await closeBagMissing(closeMissing.dataset.closeBagMissing, closeMissing);

  const delBag = event.target.closest("[data-delete-bag]");
  if (delBag) await deleteBag(delBag.dataset.deleteBag, delBag);

  const openLot = event.target.closest("[data-open-transfer-lot]");
  if (openLot) {
    event.preventDefault();
    if (openLot.dataset.openTransferLot) await selectTransferLot(openLot.dataset.openTransferLot);
  }

  const qr = event.target.closest("[data-print-transfer-qr]");
  if (qr) showTransferQrLabel(qr.dataset.printTransferQr);
}

async function releaseTransferLot(transferLotId, button) {
  const lot = state.transferLots.find((item) => item.id === transferLotId);
  const triageTransfer = lot?.source === "triage";
  const auction = transferLotType(lot) === "leilao";
  if (!confirm(auction ? "Fechar este agrupamento de leilao?" : lot?.wmsEnabled ? "Liberar esta estrutura para entrada WMS?" : triageTransfer ? "Liberar esta estrutura para aceite de estoque?" : "Liberar esta estrutura para conferencia na loja?")) return;
  button.disabled = true;
  try {
    const response = await api(`/api/transfer-lots/${encodeURIComponent(transferLotId)}/release`, { method: "POST" });
    renderTransferDetail(response.lot);
    await loadTransferLots(transferLotId);
    $("#transferScanMessage").style.color = "#0f766e";
    $("#transferScanMessage").textContent = auction ? "Agrupamento de leilao fechado." : lot?.wmsEnabled ? "Estrutura liberada para entrada WMS." : triageTransfer ? "Estrutura liberada para aceite de estoque." : "Agrupamento liberado.";
  } catch (error) {
    $("#transferScanMessage").style.color = "";
    $("#transferScanMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function bagLinkMarkup(lot) {
  const bag = (state.transferLots || []).find((item) => item.id === lot.baggedIntoTransferLotId);
  const name = bag?.name || lot.baggedIntoTransferLotId || "";
  if (!name) return "";
  return `<span class="muted">Na bag: <a href="#" data-open-transfer-lot="${escapeHtml(lot.baggedIntoTransferLotId || "")}">${escapeHtml(name)}</a></span>`;
}

function transferDispatchInfoMarkup(lot) {
  if (!lot.dispatchedAt) return "";
  const when = new Date(lot.dispatchedAt);
  const text = Number.isNaN(when.getTime()) ? "" : when.toLocaleString("pt-BR");
  return `<p class="muted transfer-description">Saida registrada: leilao ${escapeHtml(lot.dispatchAuction || "-")} · levado por ${escapeHtml(lot.dispatchCarrier || "-")}${text ? ` · ${escapeHtml(text)}` : ""}</p>`;
}

function bagQrLabelMarkup(lot = {}) {
  const title = lot.bagExit
    ? `LEILAO — ${lot.depositoDestino || ""}`
    : `BAG ${lot.bagLabel || lot.bagDestination || ""}`;
  return `
    <section class="transfer-qr-label bag-qr-label">
      <header class="transfer-label-header bag-label-title">
        <strong>${escapeHtml(lot.bagExit ? title : title.toUpperCase())}</strong>
      </header>
      <img src="/api/transfer-lots/${encodeURIComponent(lot.id)}/qr.svg" alt="QR Code da bag" />
      <div class="transfer-label-info">
        <p><b>${escapeHtml(lot.depositoOrigem || "-")} → ${escapeHtml(lot.depositoDestino || "-")}</b></p>
        <p>${escapeHtml(String(lot.totalQty || 0))} pecas · ${escapeHtml(String(lot.totalSkus || 0))} SKUs</p>
        <small>${escapeHtml(lot.name || lot.id)}</small>
      </div>
    </section>
  `;
}

async function deleteBag(transferLotId, button) {
  if (!confirm("Excluir esta bag? As transferencias absorvidas voltam a ficar abertas.")) return;
  button.disabled = true;
  try {
    await api(`/api/transfer-lots/${encodeURIComponent(transferLotId)}`, { method: "DELETE" });
    state.selectedTransferLotId = "";
    clearTransferDetail();
    await loadTransferLots("");
  } catch (error) {
    $("#transferScanMessage").style.color = "";
    $("#transferScanMessage").textContent = error.message;
    button.disabled = false;
  }
}

async function dispatchBag(transferLotId, button) {
  const auctionName = (prompt("Para qual leilao") || "").trim();
  if (!auctionName) return;
  const carrierName = (prompt("Quem levou") || "").trim();
  if (!carrierName) return;
  button.disabled = true;
  try {
    const response = await api(`/api/transfer-lots/${encodeURIComponent(transferLotId)}/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auctionName, carrierName })
    });
    if (response.lot) renderTransferDetail(response.lot);
    await loadTransferLots(transferLotId);
    $("#transferScanMessage").style.color = "#0f766e";
    $("#transferScanMessage").textContent = "Saida registrada.";
  } catch (error) {
    $("#transferScanMessage").style.color = "";
    $("#transferScanMessage").textContent = error.message;
    button.disabled = false;
  }
}

function showTransferQrLabel(transferLotId) {
  const lot = state.transferLots.find((item) => item.id === transferLotId);
  const receiveUrl = `${window.location.origin}${transferReceivePath(lot || { id: transferLotId })}`;
  state.labelProduct = null;
  state.labelMeta = null;
  state.labelQuantity = 1;
  state.labelReturnFocusSelectors = currentLabelReturnFocusSelectors();
  // agrupamento comum sai em 100x150 (nome grande para achar sem ler o QR); bag segue no formato pequeno
  state.labelLargeQr = !lot?.bagDestination;
  state.labelPrintMarkup = lot?.bagDestination ? bagQrLabelMarkup(lot) : `
    <section class="transfer-qr-label transfer-qr-label-large">
      <header class="transfer-label-header">
        <strong>AGRUPAMENTO</strong>
        <span class="transfer-label-name">${escapeHtml(lot?.name || transferLotId)}</span>
      </header>
      <img src="/api/transfer-lots/${encodeURIComponent(transferLotId)}/qr.svg" alt="QR Code do agrupamento" />
      <div class="transfer-label-info">
        ${lot?.descricao ? `<p>${escapeHtml(lot.descricao)}</p>` : ""}
        <dl>
          <div>
            <dt>ORIGEM</dt>
            <dd>${escapeHtml(lot?.depositoOrigem || "-")}</dd>
          </div>
          <div>
            <dt>DESTINO</dt>
            <dd>${escapeHtml(lot?.depositoDestino || "-")}</dd>
          </div>
          <div>
            <dt>ITENS</dt>
            <dd>${escapeHtml(String(lot?.totalQty || 0))} un. / ${escapeHtml(String(lot?.totalSkus || 0))} SKUs</dd>
          </div>
        </dl>
        <small>${escapeHtml(receiveUrl)}</small>
      </div>
    </section>
  `;
  $("#labelPreview").innerHTML = state.labelPrintMarkup;
  updateLabelFontControls();
  $("#labelPrintButton").textContent = "Imprimir QR";
  $("#labelModal").classList.remove("hidden");
  $("#labelModal").focus();
}

async function syncTransferLot(transferLotId, button) {
  if (!confirm("Sincronizar esta estrutura de transferencia com o Bling agora?")) return;
  button.disabled = true;
  try {
    const response = await sessionFetch(`/api/transfer-lots/${encodeURIComponent(transferLotId)}/bling/sync`, { method: "POST" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Nao foi possivel sincronizar a estrutura com o Bling.");
    await loadTransferLots(transferLotId);
    $("#transferScanMessage").style.color = "#0f766e";
    $("#transferScanMessage").textContent = `Estrutura sincronizada no Bling: ${payload.transferred} item(ns) para ${payload.depositoDestino?.descricao || ""}.`;
  } catch (error) {
    $("#transferScanMessage").style.color = "";
    $("#transferScanMessage").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function loadLots(selectId = state.selectedLotId) {
  try {
    await refreshCurrentUser();
    const response = await api("/api/lots");
    state.lots = response.lots;
    if (!selectId || !state.lots.some((lot) => lot.id === selectId)) {
      selectId = null;
      state.selectedLotId = null;
      state.previewLotId = null;
      state.selectedRz = null;
      clearLotDetail();
    }
    renderLots();
    if (selectId) await selectLot(selectId);
  } catch (error) {
    state.lots = [];
    state.selectedLotId = null;
    state.previewLotId = null;
    state.selectedRz = null;
    renderLots();
    clearLotDetail();
    $("#lots").innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
    $("#uploadMessage").textContent = error.message;
  }
}

async function refreshLotsList(activeLotId = state.selectedLotId) {
  await refreshCurrentUser();
  const response = await api("/api/lots");
  state.lots = response.lots;
  if (activeLotId && state.lots.some((lot) => lot.id === activeLotId)) {
    state.selectedLotId = activeLotId;
    state.previewLotId = null;
  }
  renderLots();
}

function clearLotDetail() {
  document.body.classList.remove("lot-focus");
  state.previewLotId = null;
  clearBlingAlertRefreshTimer();
  const detail = addClass("#lotDetail", "empty");
  if (!detail) return;
  detail.innerHTML = ["operator", "account_admin"].includes(state.user?.role) ? operatorLotDetailMarkup() : emptyLotDetailMarkup();
  $("#openProfileEntriesButton")?.addEventListener("click", () => {
    setMainTab("profile");
    setProfileSection("entries");
    updateRoute("/perfil");
  });
  hideNoSheetPanel();
}

function renderLots() {
  const wrapper = $("#lots");
  wrapper.innerHTML = "";
  if (!state.lots.length) {
    wrapper.innerHTML = '<p class="muted">Nenhum lote criado ainda.</p>';
    return;
  }

  for (const lot of state.lots) {
    const card = document.createElement("article");
    const activeLotId = state.previewLotId || state.selectedLotId;
    const lotProgress = `${Number(lot.progress?.qtyPercent || 0).toLocaleString("pt-BR")}% conferido`;
    const lotMeta = `${escapeHtml(lot.prefixoSku)} · ${lotProgress} · ${escapeHtml(lot.fornecedor)}`;
    card.className = `lot-card ${lot.id === activeLotId ? "active" : ""} ${lot.ocultoOperadores ? "operator-hidden" : ""}`;
    card.innerHTML = `
      <strong>${escapeHtml(lot.nomeArquivo)}</strong>
      <span class="muted">${lot.totalProducts} SKUs · ${lot.rzs.length} Pallets</span>
      <span class="muted">${lotMeta}</span>
      ${lot.totalExcessExternal ? `<span class="badge excess">${lot.totalExcessExternal} excedente(s)</span>` : ""}
      ${lot.ocultoOperadores ? '<span class="badge hidden-lot">Oculto para operadores</span>' : ""}
      ${lot.leilao ? '<span class="badge auction-lot">Lote de leilao</span>' : ""}
    `;
    card.addEventListener("click", () => {
      if (["operator", "account_admin"].includes(state.user?.role)) selectLot(lot.id);
      else previewLot(lot.id);
    });
    wrapper.appendChild(card);
  }
}

async function previewLot(lotId) {
  state.previewLotId = lotId;
  state.selectedLotId = null;
  state.selectedRz = null;
  setMainTab("lots", { push: false });
  renderLots();
  const detail = removeClass("#lotDetail", "empty");
  if (!detail) return;
  detail.innerHTML = '<p class="muted">Carregando status do lote...</p>';

  try {
    await refreshCurrentUser();
    const response = await api(`/api/lots/${lotId}`);
    renderLotPreview(response.lot);
  } catch (error) {
    addClass("#lotDetail", "empty");
    if (detail) detail.textContent = error.message;
  }
}

async function selectLot(lotId, { push = true } = {}) {
  const selectionToken = ++state.lotSelectionToken;
  state.selectedLotId = lotId;
  state.previewLotId = null;
  state.selectedRz = null;
  setMainTab("lots", { push: false });
  renderLots();
  const detail = removeClass("#lotDetail", "empty");
  if (!detail) return null;
  detail.innerHTML = '<p class="muted">Carregando lote...</p>';

  try {
    await refreshCurrentUser();
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}`);
    if (selectionToken !== state.lotSelectionToken) return null;
    renderLots();
    hideNoSheetPanel();
    renderLotDetail(response.lot);
    document.body.classList.add("lot-focus");
    if (push) updateRoute(lotPath(lotId));
    return response.lot;
  } catch (error) {
    if (selectionToken !== state.lotSelectionToken) return null;
    state.selectedLotId = null;
    state.selectedRz = null;
    renderLots();
    addClass("#lotDetail", "empty");
    if (detail) detail.textContent = error.message;
    return null;
  }
}

function renderLotPreview(lot) {
  const noSheetLot = isNoSheetLot(lot);
  const canManage = !["operator", "account_admin"].includes(state.user?.role);
  const missingQty = lot.rzs.reduce((sum, rz) => sum + Number(rz.missing || 0), 0);
  const excessQty = lot.rzs.reduce((sum, rz) => sum + Number(rz.excess || 0), 0);
  const balance = balanceMetric(missingQty, excessQty);
  const values = lotValueSummary(lot);
  const checkedRzs = lot.rzs.filter((rz) => Number(rz.qtyPercent || 0) >= 100 && Number(rz.missing || 0) === 0 && Number(rz.excess || 0) === 0).length;
  const status = missingQty === 0 && excessQty === 0 && lot.totalItems > 0 ? "Conferido" : lot.progress.checkedQty > 0 ? "Em andamento" : "Pendente";
  const detail = $("#lotDetail");
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="lot-preview-panel">
      <div class="work-heading">
        <div>
          <span class="muted">Status do lote</span>
          <h2>${escapeHtml(lot.nomeArquivo)}</h2>
        </div>
        <div class="heading-actions">
          ${canManage ? `<button type="button" class="ghost" id="toggleLotAuctionButton">${lot.leilao ? "Desmarcar leilao" : "Marcar como leilao"}</button>` : ""}
          ${lot.leilao ? `<button type="button" class="ghost" id="auctionReportButton">Relatorio do leilao</button>` : ""}
          ${canManage ? `<button type="button" class="ghost" id="toggleLotOperatorVisibilityButton">${lot.ocultoOperadores ? "Mostrar aos operadores" : "Ocultar dos operadores"}</button>` : ""}
          ${canManage && (lot.products || []).some((product) => (product.origem || "planilha") === "planilha") ? `<button type="button" class="ghost" id="toggleLotAutoPalletButton">${lot.baixaAutomaticaPallet ? "Desligar baixa automatica" : "Ligar baixa automatica"}</button>` : ""}
          <button type="button" id="openLotButton">Abrir lote</button>
        </div>
      </div>
      ${canManage && lot.baixaAutomaticaPallet ? '<p class="message">Baixa automatica ligada: a bipagem conta no pallet da planilha que ainda espera a peca, e o mesmo codigo so conta de novo depois de 10 segundos.</p>' : ""}
      ${canManage && lot.ocultoOperadores ? '<p class="message hidden-lot-note">Lote oculto: operadores nao veem este lote e nao conseguem fazer entradas nele.</p>' : ""}
      ${canManage ? bulkLotEditorMarkup(lot, { includeDescription: true }) : ""}
      <p id="downloadMessage" class="message"></p>
      <div class="summary-grid">
        ${metric("Status", status)}
        ${metric("SKUs", lot.totalProducts)}
        ${metric("Pallets", `${checkedRzs}/${lot.rzs.length}`)}
        ${metric("Excedentes", lot.totalExcessExternal)}
      </div>
      <h3 class="section-title">Andamento geral</h3>
      <div class="summary-grid">
        ${progressMetric("Quantidade", lot.progress.qtyPercent, `${lot.progress.checkedQty}/${lot.progress.expectedQty}`)}
        ${canViewLotValues() ? progressMetric("Venda esperada conferida", lot.progress.valuePercent, `${money(lot.progress.checkedValue)} / ${money(lot.progress.expectedValue)}`) : ""}
        ${canViewLotValues() ? metric("Valor excedente", money(values.excessValue)) : ""}
        ${canViewLotValues() ? metric("Venda conferida + excedente", money(values.checkedPlusExcessValue)) : ""}
        ${metric("Itens faltantes", missingQty)}
        ${metric("Itens excedentes", excessQty)}
        ${metric(balance.label, balance.value, balance.detail)}
      </div>
      <h3 class="section-title">Resumo dos Pallets</h3>
      <div class="preview-rz-list">
        ${lot.rzs.length ? lot.rzs.map(previewRzRow).join("") : '<p class="muted">Nenhum Pallet encontrado neste lote.</p>'}
      </div>
    </section>
  `;
  $("#openLotButton").addEventListener("click", () => selectLot(lot.id));
  $("#toggleLotAuctionButton")?.addEventListener("click", (event) => toggleLotAuction(lot, event.currentTarget));
  $("#auctionReportButton")?.addEventListener("click", (event) => downloadAuctionReport(lot, event.currentTarget));
  $("#toggleLotAutoPalletButton")?.addEventListener("click", (event) => toggleLotAutoPallet(lot, event.currentTarget));
  $("#toggleLotOperatorVisibilityButton")?.addEventListener("click", (event) => toggleLotOperatorVisibility(lot, event.currentTarget));
  bindBulkLotEditor(lot, detail);
  if (lot.classMode) refreshPrivateClasses(detail, lot);
}

// Baixa a planilha e o PDF do lote de leilao. Erro (lote sem marca, host nao publico) aparece na mensagem do detalhe.
async function downloadAuctionReport(lot, button) {
  const message = $("#downloadMessage");
  if (message) message.textContent = "";
  if (button) button.disabled = true;
  try {
    const files = [];
    for (const ext of ["xlsx", "pdf"]) {
      const response = await sessionFetch(`/api/lots/${encodeURIComponent(lot.id)}/leilao.${ext}`);
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || "Nao foi possivel gerar o relatorio do leilao.");
      }
      files.push({ ext, blob: await response.blob() });
    }
    for (const { ext, blob } of files) {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${String(lot.nomeArquivo || "lote").replace(/[^\w.-]+/g, "_")}-leilao.${ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
    if (message) {
      message.style.color = "#0f766e";
      message.textContent = "Relatorio do leilao enviado para o navegador (xlsx e pdf).";
    }
  } catch (error) {
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    } else {
      alert(error.message);
    }
  } finally {
    if (button) button.disabled = false;
  }
}

async function toggleLotAuction(lot, button) {
  if (!lot.leilao && !confirm("Marcar como lote de leilao? Os itens deste lote passam a exigir foto no laudo, nao transferem deposito no Bling e imprimem a etiqueta de leilao. Itens ja promovidos nao voltam atras.")) return;
  if (button) button.disabled = true;
  try {
    const response = await api(`/api/lots/${encodeURIComponent(lot.id)}/auction`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ leilao: !lot.leilao })
    });
    state.lots = state.lots.map((item) => (item.id === lot.id ? { ...item, leilao: response.lot.leilao } : item));
    renderLots();
    if (state.previewLotId === lot.id) renderLotPreview(response.lot);
  } catch (error) {
    const message = $("#downloadMessage");
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    } else {
      alert(error.message);
    }
    if (button) button.disabled = false;
  }
}

async function toggleLotOperatorVisibility(lot, button) {
  if (button) button.disabled = true;
  try {
    const response = await api(`/api/lots/${encodeURIComponent(lot.id)}/operator-visibility`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ocultoOperadores: !lot.ocultoOperadores })
    });
    state.lots = state.lots.map((item) => (item.id === lot.id ? { ...item, ocultoOperadores: response.lot.ocultoOperadores } : item));
    renderLots();
    if (state.previewLotId === lot.id) renderLotPreview(response.lot);
  } catch (error) {
    const message = $("#downloadMessage");
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    } else {
      alert(error.message);
    }
    if (button) button.disabled = false;
  }
}

async function toggleLotAutoPallet(lot, button) {
  if (button) button.disabled = true;
  try {
    const response = await api(`/api/lots/${encodeURIComponent(lot.id)}/auto-pallet`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baixaAutomaticaPallet: !lot.baixaAutomaticaPallet })
    });
    state.lots = state.lots.map((item) => (item.id === lot.id ? { ...item, baixaAutomaticaPallet: response.lot.baixaAutomaticaPallet } : item));
    renderLots();
    if (state.previewLotId === lot.id) renderLotPreview(response.lot);
  } catch (error) {
    const message = $("#downloadMessage");
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    } else {
      alert(error.message);
    }
    if (button) button.disabled = false;
  }
}

function bulkLotEditorMarkup(lot, { includeDescription = false } = {}) {
  const costMode = lot.tipoCusto === "variable" ? "variable" : "fixed";
  const averageCostValue = Number(lot.custoMedioUnitario || 0) > 0 ? String(lot.custoMedioUnitario).replace(".", ",") : "";
  const costPercentValue = Number(lot.percentualCusto || 0) > 0 ? String(lot.percentualCusto).replace(".", ",") : "";
  return `
    <details class="bulk-lot-editor">
      <summary>Editar lote em massa</summary>
      <div class="bulk-lot-editor-panel">
        ${includeDescription ? `
          <form id="lotDescriptionForm" class="inline-upload-form bulk-description-form" data-lot-id="${escapeHtml(lot.id)}">
            <label>Descricao do lote
              <input name="descricao" maxlength="140" value="${escapeHtml(lot.nomeArquivo)}" required />
            </label>
            <label>Tipo de custo
              <select name="costMode">
                <option value="fixed" ${costMode === "fixed" ? "selected" : ""}>Custo fixo</option>
                <option value="variable" ${costMode === "variable" ? "selected" : ""}>Valor de mercado (%)</option>
              </select>
            </label>
            <label data-cost-field="fixed" class="${costMode === "fixed" ? "" : "hidden"}">Custo fixo unitario
              <input name="averageCost" inputmode="decimal" value="${escapeHtml(averageCostValue)}" ${costMode === "fixed" ? "required" : ""} />
            </label>
            <label data-cost-field="variable" class="${costMode === "variable" ? "" : "hidden"}">% do valor de mercado
              <input name="costPercent" inputmode="decimal" value="${escapeHtml(costPercentValue)}" ${costMode === "variable" ? "required" : ""} />
            </label>
            <button type="submit">Salvar lote</button>
            <p id="lotDescriptionMessage" class="message"></p>
          </form>
        ` : ""}
        <div class="bulk-lot-actions">
          <button data-download="complete">Baixar Bling - Lote completo</button>
          <button data-download="excess" ${lot.totalExcessExternal ? "" : "disabled"}>Baixar Bling - Somente excedentes</button>
          <button data-sync-products="complete">Criar produtos no Bling</button>
          <a class="button-link" href="/api/lots/${encodeURIComponent(lot.id)}/prices/template">Baixar precos</a>
          <button class="danger" type="button" id="deleteLotButton">Excluir lote</button>
        </div>
        <form class="inline-upload-form bulk-price-form" id="lotPriceImportForm">
          <label>Atualizar precos em massa
            <input name="file" type="file" accept=".xlsx,.xls" required />
          </label>
          <button type="submit">Subir precos</button>
        </form>
        <form class="inline-upload-form bulk-rz-import-form" id="lotRzImportForm">
          <label>Adicionar Pallets por planilha
            <input name="file" type="file" accept=".xlsx,.xls" required />
          </label>
          <button type="submit">Adicionar Pallets</button>
        </form>
      </div>
    </details>
  `;
}

function bindBulkLotEditor(lot, root = document) {
  root.querySelectorAll("button[data-download]").forEach((button) => {
    button.addEventListener("click", () => downloadBling(lot.id, button.dataset.download));
  });
  root.querySelectorAll("button[data-sync-products]").forEach((button) => {
    button.addEventListener("click", () => syncBlingProducts(lot.id, button.dataset.syncProducts, button));
  });
  root.querySelector("#lotDescriptionForm")?.addEventListener("change", (event) => {
    if (event.target?.name === "costMode") updateLotCostFields(event.currentTarget, "fixed");
  });
  root.querySelector("#lotPriceImportForm")?.addEventListener("submit", (event) => importLotPrices(event, lot.id));
  root.querySelector("#lotRzImportForm")?.addEventListener("submit", (event) => importLotRzs(event, lot.id));
  root.querySelector("#deleteLotButton")?.addEventListener("click", () => deleteLot(lot, root.querySelector("#deleteLotButton")));
}

function renderLotDetail(lot) {
  const detail = $("#lotDetail");
  const noSheetLot = isNoSheetLot(lot);
  const isOperator = ["operator", "account_admin"].includes(state.user?.role);
  const canManage = !isOperator;
  // A abertura do lote deve permitir escolher o pallet antes da bipagem.
  const operatorNoSheetLot = false;
  const canScan = true;
  const missingQty = lot.rzs.reduce((sum, rz) => sum + Number(rz.missing || 0), 0);
  const excessQty = lot.rzs.reduce((sum, rz) => sum + Number(rz.excess || 0), 0);
  const balance = balanceMetric(missingQty, excessQty);
  const values = lotValueSummary(lot);
  moveDiversePanelToHome();
  detail.classList.remove("empty");
  detail.innerHTML = `
    ${operatorNoSheetLot ? "" : `<div class="work-heading">
      <div>
        <span class="muted">Lote em trabalho</span>
        <h2>${escapeHtml(lot.nomeArquivo)}</h2>
      </div>
      <button type="button" class="ghost" id="backToLotsButton">Voltar para lotes</button>
    </div>`}
    <p class="muted">${noSheetLot ? "Lote sem planilha: gere um Pallet com o codigo fisico da BAG e inicie a bipagem." : "Gere um Pallet com o codigo fisico da BAG para produzir itens extras ou manuais neste lote."}</p>
    ${`
      <form id="lotDiverseRzForm" class="diverse-rz-form">
        <span class="muted">Bipe o codigo fisico da BAG</span>
        <button type="submit">Gerar Pallet</button>
        <strong id="lotDiverseActiveRz">Nenhum Pallet ativo</strong>
        <span></span>
      </form>
    `}
    ${operatorNoSheetLot ? "" : noSheetLot ? `
      <div class="summary-grid">
        ${metric(lot.classMode ? "Etiquetas nos pallets" : "Quantidade bipada", lot.classMode ? lot.classCounts?.total || 0 : lot.progress.checkedQty)}
        ${!lot.classMode && canViewLotValues() ? metric("Valor bipado", money(lot.progress.checkedValue)) : ""}
      </div>
    ` : `
      <div class="summary-grid">
        ${metric("SKUs", lot.totalProducts)}
        ${metric("Itens esperados", lot.totalItems)}
        ${metric("Pallets", lot.rzs.length)}
        ${metric("Excedentes externos", lot.totalExcessExternal)}
      </div>
      <h3 class="section-title">Progresso do lote</h3>
      <div class="summary-grid">
        ${progressMetric("Quantidade", lot.progress.qtyPercent, `${lot.progress.checkedQty}/${lot.progress.expectedQty}`)}
        ${canViewLotValues() ? progressMetric("Venda esperada conferida", lot.progress.valuePercent, `${money(lot.progress.checkedValue)} / ${money(lot.progress.expectedValue)}`) : ""}
        ${canViewLotValues() ? metric("Valor faltante", money(values.missingValue)) : ""}
        ${canViewLotValues() ? metric("Valor excedente", money(values.excessValue)) : ""}
        ${canViewLotValues() ? metric("Venda conferida + excedente", money(values.checkedPlusExcessValue)) : ""}
        ${metric(balance.label, balance.value, balance.detail)}
      </div>
    `}
    ${operatorNoSheetLot ? "" : `
    <h3 class="section-title">Pallets</h3>
    <div class="rz-search">
      <input id="rzSearchInput" placeholder="Bipe ou digite o codigo do Pallet" />
      <button id="rzSearchButton">Abrir Pallet</button>
    </div>
    <p id="rzSearchMessage" class="message"></p>
    <div class="rz-grid">
      ${lot.rzs.map((rz) => rzCard(rz, { canScan })).join("")}
    </div>
    `}
    <div id="rzDetail">${operatorNoSheetLot ? '<div id="diversePanelMount"></div>' : ""}</div>
  `;
  $("#backToLotsButton")?.addEventListener("click", () => {
    state.selectedLotId = null;
    state.selectedRz = null;
    document.body.classList.remove("lot-focus");
    renderLots();
    clearLotDetail();
    updateRoute("/lotes");
  });
  $("#rzSearchButton")?.addEventListener("click", () => openRzFromSearch(lot));
  $("#rzSearchInput")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") openRzFromSearch(lot);
  });
  $("#lotDiverseRzForm")?.addEventListener("submit", (event) => createLotDetailNoSheetRz(event, lot));
  detail.querySelectorAll("[data-scan-rz]").forEach((button) => {
    button.addEventListener("click", () => {
      openRzScanInNewTab(lot, button.dataset.scanRz);
    });
  });
  detail.querySelectorAll("[data-pallet-rz]").forEach((button) => {
    button.addEventListener("click", () => renderPallet(lot, button.dataset.palletRz));
  });
  if (operatorNoSheetLot) {
    renderDiverseLot(lot);
  } else {
    schedulePrimaryInputFocus(["#rzSearchInput"]);
  }
  if (lot.classMode) refreshPrivateClasses(detail, lot);
}

function refreshPrivateClasses(container, lot, active = null) {
  if (!state.user?.privateClassesAccess || !lot?.classMode) {
    container?.querySelector(":scope > [data-class-panel]")?.remove();
    return;
  }
  return mountClassPanel(container, lot, {
    active,
    canClose: !["operator", "account_admin"].includes(state.user?.role),
    openPallet: (codigoRz) => openRzScanInNewTab(lot, codigoRz)
  });
}

function emptyLotDetailMarkup() {
  return `
    <section class="empty-lot-start">
      <div>
        <span class="muted">Conferencia</span>
        <h2>Selecione um lote</h2>
      </div>
      <p class="muted">Crie novos lotes em Perfil usando a entrada unica. Depois selecione um lote nesta lista para conferir.</p>
      <button type="button" id="openProfileEntriesButton">Ir para Perfil</button>
    </section>
  `;
}

async function deleteLot(lot, button = $("#deleteLotButton")) {
  if (!confirm(`Excluir o lote ${lot.nomeArquivo}? Esta acao apaga tambem os produtos, Pallets, bipagens e etiquetas deste lote.`)) return;

  if (button) button.disabled = true;
  try {
    await api(`/api/lots/${encodeURIComponent(lot.id)}`, { method: "DELETE" });
    state.selectedLotId = null;
    state.selectedRz = null;
    await loadLots(null);
  } catch (error) {
    const message = $("#downloadMessage");
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    } else {
      alert(error.message);
    }
  } finally {
    if (button) button.disabled = false;
  }
}

function openRzFromSearch(lot) {
  const input = $("#rzSearchInput");
  const message = $("#rzSearchMessage");
  const typed = normalizeCode(input.value);
  const rz = lot.rzs.find((item) => normalizeCode(item.codigoRz) === typed);
  if (!rz && isNoSheetLot(lot) && typed) {
    message.style.color = "";
    message.textContent = "Use Gerar Pallet para cadastrar o codigo fisico da BAG.";
    input.select();
    return;
  }
  if (!rz) {
    message.style.color = "";
    message.textContent = "Pallet nao encontrado neste lote.";
    input.select();
    return;
  }
  message.textContent = "";
  input.value = "";
  openRzScanInNewTab(lot, rz.codigoRz);
}

async function createLotDetailNoSheetRz(event, lot) {
  event.preventDefault();
  const codigoRz = await askPalletCode(lot);
  const normalizedRz = normalizeCode(codigoRz);
  if (!normalizedRz) return;
  state.selectedDiverseRz = normalizedRz;
  state.selectedDiverseLotId = lot.id;
  state.selectedDiverseLot = lot;
  saveRzDisplayName(lot.id, normalizedRz, normalizedRz);
  const activeRz = $("#lotDiverseActiveRz");
  if (activeRz) activeRz.textContent = `Pallet ativo: ${normalizedRz}`;
  await showRzQrLabel(lot, normalizedRz, normalizedRz, { autoPrint: true });
  openRzScanInNewTab(lot, codigoRz);
}

function openNoSheetScanTab(lot, codigoRz) {
  const normalizedRz = normalizeCode(codigoRz);
  if (!normalizedRz) return;
  openRzScanInNewTab(lot, normalizedRz);
}

function openNoSheetRz(lot, codigoRz) {
  const normalizedRz = normalizeCode(codigoRz);
  if (!normalizedRz) return;

  state.selectedDiverseRz = normalizedRz;
  state.selectedDiverseLotId = lot.id;
  state.selectedDiverseLot = lot;
  state.selectedRz = null;
  document.querySelectorAll(".rz-card").forEach((card) => {
    card.classList.toggle("selected", normalizeCode(card.dataset.rz) === normalizedRz);
  });

  const message = $("#rzSearchMessage");
  if (message) {
    message.style.color = "#0f766e";
    message.textContent = `Pallet ${normalizedRz} ativo.`;
  }

  const activeRz = $("#lotDiverseActiveRz");
  if (activeRz) activeRz.textContent = `Pallet ativo: ${normalizedRz}`;

  const input = $("#rzSearchInput");
  if (input) input.value = "";

  const rzDetail = $("#rzDetail");
  if (rzDetail) rzDetail.innerHTML = '<div id="diversePanelMount"></div>';

  renderDiverseLot(lot);

  const scanMessage = $("#diverseScanMessage");
  if (scanMessage) {
    scanMessage.style.color = "#0f766e";
    scanMessage.textContent = `Pallet ${normalizedRz} ativo.`;
  }
  $("#diverseScanForm input[name='codigoMl']")?.focus();
}

function renderUnifiedRzWorkPage(lot, codigoRz, { push = true } = {}) {
  if (usesPalletProductionPage(lot, codigoRz)) {
    renderNoSheetScanPage(lot, codigoRz);
  } else {
    renderScanPage(lot, codigoRz);
  }
  if (push) updateRoute(lotRzPath(lot.id, codigoRz));
}

function openRzScanInNewTab(lot, codigoRz, { push = true } = {}) {
  const normalizedRz = normalizeCode(codigoRz);
  if (!normalizedRz) return false;

  state.selectedRz = normalizedRz;
  document.querySelectorAll(".rz-card").forEach((card) => {
    card.classList.toggle("selected", normalizeCode(card.dataset.rz) === normalizedRz);
  });

  const opened = openScanWindow(lot.id, normalizedRz);
  const rzDetail = $("#rzDetail");
  if (rzDetail) {
    rzDetail.innerHTML = `
      <div class="scan-opened">
        <strong>${opened ? "Bipagem aberta em uma nova aba." : "Abra a bipagem em uma nova aba."}</strong>
        <span class="muted">${opened ? "Use a aba dedicada para bipar e imprimir etiquetas automaticamente." : "O navegador bloqueou a abertura automatica. Use o botao abaixo para abrir a aba dedicada."}</span>
        <button type="button" id="reopenScanButton">Abrir bipagem</button>
      </div>
    `;
    $("#reopenScanButton")?.addEventListener("click", () => openScanWindow(lot.id, normalizedRz));
  }
  if (push) updateRoute(lotPath(lot.id));
  return opened;
}

async function downloadBling(lotId, kind, messageSelector = "#downloadMessage") {
  const message = $(messageSelector);
  message.textContent = "";
  try {
    if (state.config.downloadMode === "browser") {
      window.location.href = `/api/lots/${lotId}/bling/${kind}`;
      message.style.color = "#0f766e";
      message.textContent = "Download enviado para o navegador.";
      return;
    }

    const response = await sessionFetch(`/api/lots/${lotId}/bling/${kind}/save`, { method: "POST" });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || "Não foi possível gerar o arquivo Bling.");
    }
    const payload = await response.json();
    message.style.color = "#0f766e";
    message.innerHTML = `Arquivo salvo: <strong>${escapeHtml(payload.path)}</strong>`;
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  }
}

async function syncBlingProducts(lotId, kind, button, messageSelector = "#downloadMessage") {
  if (!confirm("Criar no Bling os produtos deste lote que ainda nao existem pelo SKU?")) return;
  const message = $(messageSelector);
  message.textContent = "";
  button.disabled = true;
  try {
    const response = await sessionFetch(`/api/lots/${encodeURIComponent(lotId)}/bling/${encodeURIComponent(kind)}/sync-products`, { method: "POST" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Nao foi possivel criar os produtos no Bling.");
    let targetMessage = message;
    if (payload.lot) {
      if (state.selectedLotId === lotId) renderLotDetail(payload.lot);
      if (state.selectedDiverseLotId === lotId) renderDiverseLot(payload.lot);
      targetMessage = $(messageSelector) || message;
    }
    targetMessage.style.color = "#0f766e";
    targetMessage.textContent = payload.queued
      ? `${payload.queued} produto(s) ficaram na fila para envio ao Bling. O sistema tentara novamente automaticamente.`
      : `Produtos no Bling: ${payload.created} criado(s), ${payload.updated || 0} atualizado(s), ${payload.skipped} ja existente(s), ${payload.failed || 0} pendente(s).${payload.alerted ? " Ha produto com alerta de EAN/NCM." : ""}`;
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function importLotPrices(event, lotId, messageSelector = "#downloadMessage") {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $(messageSelector);
  const button = form.querySelector("button[type='submit']");
  const file = form.querySelector("input[type='file']")?.files?.[0];
  if (!file) {
    message.style.color = "";
    message.textContent = "Selecione a planilha de precos.";
    return;
  }
  if (!confirm("Atualizar os precos deste lote e refletir no Bling para os produtos ja cadastrados?")) return;

  message.textContent = "";
  button.disabled = true;
  try {
    const body = new FormData();
    body.append("file", file);
    const response = await sessionFetch(`/api/lots/${encodeURIComponent(lotId)}/prices/import`, {
      method: "POST",
      body
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Nao foi possivel atualizar os precos.");
    form.reset();
    if (payload.lot) {
      if (state.selectedLotId === lotId) renderLotDetail(payload.lot);
      if (state.selectedDiverseLotId === lotId) renderDiverseLot(payload.lot);
    }
    const targetMessage = $(messageSelector) || message;
    const bling = payload.bling || {};
    targetMessage.style.color = bling.ok === false ? "" : "#0f766e";
    targetMessage.textContent = `Precos atualizados: ${payload.changed || 0}. Bling: ${bling.updated || 0} atualizado(s), ${bling.missing || 0} nao encontrado(s).${bling.alerted ? " Ha produto com alerta de EAN/NCM." : ""}${bling.error ? ` ${bling.error}` : ""}`;
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function importLotRzs(event, lotId, messageSelector = "#downloadMessage") {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $(messageSelector);
  const button = form.querySelector("button[type='submit']");
  const file = form.querySelector("input[type='file']")?.files?.[0];
  if (!file) {
    message.style.color = "";
    message.textContent = "Selecione a planilha com os novos Pallets.";
    return;
  }
  if (!confirm("Adicionar os Pallets desta planilha ao lote atual? Os itens ja conferidos serao mantidos.")) return;

  message.textContent = "";
  button.disabled = true;
  try {
    const body = new FormData();
    body.append("file", file);
    const response = await sessionFetch(`/api/lots/${encodeURIComponent(lotId)}/rzs/import`, {
      method: "POST",
      body
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Nao foi possivel adicionar os Pallets.");
    form.reset();
    if (payload.lot) {
      if (state.selectedLotId === lotId) renderLotDetail(payload.lot);
      if (state.selectedDiverseLotId === lotId) renderDiverseLot(payload.lot);
    }
    const targetMessage = $(messageSelector) || message;
    targetMessage.style.color = "#0f766e";
    targetMessage.textContent = "Pallets adicionados ao lote.";
  } catch (error) {
    message.style.color = "";
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderRz(lot, codigoRz, { push = true } = {}) {
  openRzScanInNewTab(lot, codigoRz, { push });
  return;
  const rz = lot.rzs.find((item) => item.codigoRz === codigoRz);
  const items = lot.items.filter((item) => item.codigoRz === codigoRz);
  $("#rzDetail").innerHTML = `
    <div class="scan-box">
      <input id="scanInput" placeholder="Bipe o SKU da etiqueta ou Codigo ML no ${escapeHtml(codigoRz)}" autofocus />
      <button id="scanButton">Bipar</button>
      <label class="check-option"><input id="autoPrintToggle" type="checkbox" ${state.labelOptions.autoPrint ? "checked" : ""} /> Imprimir ao bipar</label>
      <label class="check-option"><input id="includePriceToggle" type="checkbox" ${state.labelOptions.includePrice ? "checked" : ""} /> Etiqueta com preço</label>
      ${labelClubPriceOptionMarkup()}
      ${autoCategoryOptionMarkup()}
      ${largeQrLabelOptionMarkup()}
      <label class="check-option"><input id="includeTextToggle" type="checkbox" ${state.labelOptions.includeText ? "checked" : ""} /> Texto na etiqueta</label>
      ${labelTextControls()}
    </div>
      <div class="summary-grid">
        ${metric("Conferido", rz.checked)}
        ${metric("Faltante", rz.missing)}
        ${metric("Excedente", rz.excess)}
        ${canViewLotValues() ? metric("Impacto", `${money(rz.missingValue)} / ${money(rz.excessValue)}`) : ""}
      </div>
      <h3 class="section-title">Progresso do Pallet</h3>
      <div class="summary-grid">
        ${progressMetric("Quantidade", rz.qtyPercent, `${rz.checked}/${rz.expected}`)}
        ${canViewLotValues() ? progressMetric("Preço de venda", rz.valuePercent, `${money(rz.checkedValue)} / ${money(rz.expectedValue)}`) : ""}
        ${canViewLotValues() ? metric("Valor faltante", money(rz.missingValue)) : ""}
        ${canViewLotValues() ? metric("Valor excedente", money(rz.excessValue)) : ""}
      </div>
    <div id="scanMessage" class="message"></div>
    <div class="items">
      ${items.map(itemRow).join("")}
    </div>
  `;
  bindScanControls(lot.id, codigoRz, items);
  if (push) updateRoute(lotRzPath(lot.id, codigoRz));
}

function renderPallet(lot, codigoRz) {
  const canManage = !["operator", "account_admin"].includes(state.user?.role);
  if (["operator", "account_admin"].includes(state.user?.role)) recordOperatorActivity("view_pallet", { lotId: lot.id, codigoRz });
  state.selectedRz = codigoRz;
  document.querySelectorAll(".rz-card").forEach((card) => card.classList.toggle("selected", card.dataset.rz === codigoRz));
  const rz = lot.rzs.find((item) => item.codigoRz === codigoRz);
  if (!rz) return;
  const rzDetail = $("#rzDetail");
  if (!rzDetail) return;

  const items = lot.items.filter((item) => item.codigoRz === codigoRz);
  const visibleItems = palletVisibleItems(items);
  const status = rz.missing === 0 && rz.excess === 0 ? "Concluido" : rz.checked > 0 ? "Em andamento" : "Pendente";
  const balance = balanceMetric(rz.missing, rz.excess);
  const baseUrl = `/api/lots/${encodeURIComponent(lot.id)}/rz/${encodeURIComponent(codigoRz)}/pallet`;
  rzDetail.innerHTML = `
    <section class="pallet-panel">
      <div class="pallet-heading">
        <div>
          <span class="muted">${escapeHtml(lot.nomeArquivo)}</span>
          <h2>Pallet ${escapeHtml(codigoRz)}</h2>
        </div>
        <div class="pallet-actions">
          <button type="button" data-scan-rz="${escapeHtml(codigoRz)}">Iniciar bipagem</button>
          ${canManage ? `<a class="button-link" href="/api/lots/${encodeURIComponent(lot.id)}/rz/${encodeURIComponent(codigoRz)}/bling">Baixar Bling Pallet</a>` : ""}
          ${canManage ? `<a class="button-link" href="/api/lots/${encodeURIComponent(lot.id)}/rz/${encodeURIComponent(codigoRz)}/stock-entry">Entrada Estoque Bling</a>` : ""}
          ${canManage ? `<a class="button-link" href="${baseUrl}/pdf">Baixar PDF</a>` : ""}
          ${canManage ? `<a class="button-link" href="${baseUrl}/xlsx">Baixar XLSX</a>` : ""}
        </div>
      </div>
      <p id="palletMessage" class="message"></p>
      <div class="summary-grid">
        ${metric("Status", status)}
        ${metric("Itens", rz.expected)}
        ${metric("Conferido", rz.checked)}
        ${metric("Faltante", rz.missing)}
      </div>
      ${canViewLotValues() ? `
        <div class="summary-grid">
          ${metric("Excedente", rz.excess)}
          ${metric(balance.label, balance.value, balance.detail)}
          ${metric("Venda total", money(rz.expectedValue))}
          ${metric("Venda conferida", money(rz.checkedValue))}
          ${metric("Impacto", `${money(rz.missingValue)} / ${money(rz.excessValue)}`)}
        </div>
      ` : `
        <div class="summary-grid">
          ${metric("Excedente", rz.excess)}
          ${metric(balance.label, balance.value, balance.detail)}
        </div>
      `}
      <h3 class="section-title">Progresso do pallet</h3>
      <div class="summary-grid">
        ${progressMetric("Quantidade", rz.qtyPercent, `${rz.checked}/${rz.expected}`)}
        ${canViewLotValues() ? progressMetric("Preco de venda", rz.valuePercent, `${money(rz.checkedValue)} / ${money(rz.expectedValue)}`) : ""}
        ${canViewLotValues() ? metric("Valor faltante", money(rz.missingValue)) : ""}
        ${canViewLotValues() ? metric("Valor excedente", money(rz.excessValue)) : ""}
      </div>
      <div class="pallet-table-toolbar">
        <label>
          Mostrar
          <select id="palletFilterSelect">
            ${palletFilterOptionsMarkup()}
          </select>
        </label>
        <label>
          Ordenar
          <select id="palletSortSelect">
            ${palletSortOptionsMarkup()}
          </select>
        </label>
        <span>${visibleItems.length} de ${items.length} itens</span>
      </div>
      <div class="pallet-table">
        <div class="pallet-row pallet-row-head">
          <span>SKU / ML</span>
          <span>Produto</span>
          <span>Endereco</span>
          <span>Qtd</span>
          ${canViewLotValues() ? "<span>Valores</span>" : ""}
          <span>Status</span>
        </div>
        ${visibleItems.length ? visibleItems.map(palletRow).join("") : '<p class="pallet-empty muted">Nenhum item encontrado com este filtro.</p>'}
      </div>
    </section>
  `;
  $("#palletSortSelect")?.addEventListener("change", (event) => {
    state.palletListOptions.sort = event.currentTarget.value;
    localStorage.setItem("etiquefacil.palletSort", state.palletListOptions.sort);
    renderPallet(lot, codigoRz);
  });
  $("#palletFilterSelect")?.addEventListener("change", (event) => {
    state.palletListOptions.filter = event.currentTarget.value;
    localStorage.setItem("etiquefacil.palletFilter", state.palletListOptions.filter);
    renderPallet(lot, codigoRz);
  });
  $("#rzDetail [data-scan-rz]")?.addEventListener("click", () => {
    openRzScanInNewTab(lot, codigoRz);
  });
  document.querySelectorAll("[data-pallet-split]").forEach((button) => {
    button.addEventListener("click", async () => {
      const item = items.find((candidate) => candidate.product?.id === button.dataset.palletSplit);
      if (item?.product) await splitLotProduct(item.product, codigoRz, { lotId: lot.id, messageSelector: "#palletMessage", render: (updatedLot) => renderPallet(updatedLot, codigoRz) });
    });
  });
  document.querySelectorAll("[data-dismiss-bling-alert]").forEach((button) => {
    button.addEventListener("click", () => dismissBlingProductAlert(button.dataset.dismissBlingAlert, {
      lotId: lot.id,
      render: (updatedLot) => renderPallet(updatedLot, codigoRz)
    }));
  });
  bindProductPrintButtons(rzDetail);
}

function openScanWindow(lotId, codigoRz) {
  const url = lotRzPath(lotId, codigoRz);
  const scanWindow = window.open(url, "_blank");
  if (scanWindow) scanWindow.focus();
  return Boolean(scanWindow);
}

function renderNoSheetScanPage(lot, codigoRz) {
  state.selectedLotId = lot.id;
  state.selectedRz = null;
  document.title = `Bipagem ${codigoRz}`;
  const detail = removeClass("#lotDetail", "empty");
  if (!detail) return;
  detail.innerHTML = '<div id="diversePanelMount"></div>';
  openNoSheetRz(lot, codigoRz);
}

function renderScanPage(lot, codigoRz, { lastCodigoMl = "" } = {}) {
  state.selectedLotId = lot.id;
  state.selectedRz = codigoRz;
  state.autoPalletLotId = lot.baixaAutomaticaPallet ? lot.id : "";
  ensureActiveDiverseSkuReservation(lot.id);
  const rz = lot.rzs.find((item) => item.codigoRz === codigoRz);
  const detail = $("#lotDetail");
  if (!detail) return;
  if (!rz) {
    detail.classList.add("empty");
    detail.textContent = "Pallet nao encontrado neste lote.";
    return;
  }

  const items = lot.items.filter((item) => item.codigoRz === codigoRz);
  const displayItems = prioritizeScannedItems(items, lastCodigoMl);
  document.title = `Bipagem ${codigoRz}`;
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="scan-page unified-rz-work">
      <div class="scan-heading">
        <div>
          <span class="muted">${escapeHtml(lot.nomeArquivo)}</span>
          <h2>Trabalho do Pallet ${escapeHtml(codigoRz)}</h2>
        </div>
      </div>
      <div class="scan-box">
        <input id="scanInput" placeholder="Bipe o SKU da etiqueta ou Codigo ML no ${escapeHtml(codigoRz)}" autofocus />
        <button id="scanButton">Bipar</button>
        <label class="check-option"><input id="autoPrintToggle" type="checkbox" ${state.labelOptions.autoPrint ? "checked" : ""} /> Imprimir ao bipar</label>
        <label class="check-option"><input id="includePriceToggle" type="checkbox" ${state.labelOptions.includePrice ? "checked" : ""} /> Etiqueta com preco</label>
        ${labelClubPriceOptionMarkup()}
        ${autoCategoryOptionMarkup()}
        ${largeQrLabelOptionMarkup()}
        <label class="check-option"><input id="includeTextToggle" type="checkbox" ${state.labelOptions.includeText ? "checked" : ""} /> Texto na etiqueta</label>
        ${labelNameFontControlsMarkup()}
        ${labelTextControls()}
      </div>
      <div class="summary-grid" id="scanSummary">${scanSummaryMarkup(rz)}</div>
      <h3 class="section-title">Progresso do Pallet</h3>
      <div class="summary-grid" id="scanProgress">${scanProgressMarkup(rz)}</div>
      <div id="scanMessage" class="message"></div>
      <div id="scanItems">
        ${scanItemsTable(displayItems)}
      </div>
    </section>
  `;
  bindScanControls(lot.id, codigoRz, items);
  scheduleLabelMarkupWarmup(displayItems);
  scheduleBlingQueueAlertRefresh(lot, codigoRz, { lastCodigoMl });
}

function scanSummaryMarkup(rz) {
  const balance = balanceMetric(rz.missing, rz.excess);
  return `
    ${metric("Conferido", rz.checked)}
    ${metric("Faltante", rz.missing)}
    ${metric("Excedente", rz.excess)}
    ${metric(balance.label, balance.value, balance.detail)}
    ${canViewLotValues() ? metric("Impacto", `${money(rz.missingValue)} / ${money(rz.excessValue)}`) : ""}
  `;
}

function scanProgressMarkup(rz) {
  return `
    ${progressMetric("Quantidade", rz.qtyPercent, `${rz.checked}/${rz.expected}`)}
    ${canViewLotValues() ? progressMetric("Preco de venda", rz.valuePercent, `${money(rz.checkedValue)} / ${money(rz.expectedValue)}`) : ""}
    ${canViewLotValues() ? metric("Valor faltante", money(rz.missingValue)) : ""}
    ${canViewLotValues() ? metric("Valor excedente", money(rz.excessValue)) : ""}
  `;
}

function updateRenderedScanPage(lot, codigoRz, { lastCodigoMl = "" } = {}) {
  const scanPage = $("#lotDetail .scan-page");
  const summary = $("#scanSummary");
  const progress = $("#scanProgress");
  const itemsWrapper = $("#scanItems");
  if (!scanPage || !summary || !progress || !itemsWrapper || state.selectedLotId !== lot.id || state.selectedRz !== codigoRz) return false;

  const rz = lot.rzs.find((item) => item.codigoRz === codigoRz);
  if (!rz) return false;
  const items = lot.items.filter((item) => item.codigoRz === codigoRz);
  const displayItems = prioritizeScannedItems(items, lastCodigoMl);

  summary.innerHTML = scanSummaryMarkup(rz);
  progress.innerHTML = scanProgressMarkup(rz);
  itemsWrapper.innerHTML = scanItemsTable(displayItems);
  bindScanItemControls(lot.id, codigoRz, items, itemsWrapper);
  scheduleLabelMarkupWarmup(displayItems);
  scheduleBlingQueueAlertRefresh(lot, codigoRz, { lastCodigoMl });
  return true;
}

function clearBlingAlertRefreshTimer() {
  if (!state.blingAlertRefreshTimer) return;
  window.clearTimeout(state.blingAlertRefreshTimer);
  state.blingAlertRefreshTimer = null;
}

function hasBlingQueueAlerts(lot, codigoRz) {
  return (lot.items || []).some((item) => item.codigoRz === codigoRz && BLING_QUEUE_ALERT_PATTERN.test(item.product?.blingAlertMessage || ""));
}

function scheduleBlingQueueAlertRefresh(lot, codigoRz, { lastCodigoMl = "" } = {}) {
  clearBlingAlertRefreshTimer();
  if (!hasBlingQueueAlerts(lot, codigoRz)) return;
  state.blingAlertRefreshTimer = window.setTimeout(() => {
    refreshBlingQueueAlerts(lot.id, codigoRz, { lastCodigoMl });
  }, BLING_QUEUE_ALERT_REFRESH_MS);
}

async function refreshBlingQueueAlerts(lotId, codigoRz, { lastCodigoMl = "" } = {}) {
  if (state.blingAlertRefreshInFlight || state.selectedLotId !== lotId || state.selectedRz !== codigoRz) return;
  state.blingAlertRefreshInFlight = true;
  try {
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}`);
    if (state.selectedLotId !== lotId || state.selectedRz !== codigoRz) return;
    const updated = updateRenderedScanPage(response.lot, codigoRz, { lastCodigoMl });
    if (!updated) renderScanPage(response.lot, codigoRz, { lastCodigoMl });
    if (state.lots.some((lot) => lot.id === lotId)) {
      state.lots = state.lots.map((lot) => lot.id === lotId ? response.lot : lot);
      renderLots();
    }
  } catch (error) {
    scheduleBlingQueueAlertRefresh({ id: lotId, items: [{ codigoRz, product: { blingAlertMessage: "pendente no Bling" } }] }, codigoRz, { lastCodigoMl });
  } finally {
    state.blingAlertRefreshInFlight = false;
  }
}

function prioritizeScannedItems(items, codigoMl) {
  const normalized = normalizeCode(codigoMl);
  return [...items].sort((a, b) => {
    if (normalized) {
      const matchOrder = Number(itemMatchesScanCode(b, normalized)) - Number(itemMatchesScanCode(a, normalized));
      if (matchOrder) return matchOrder;
    }
    const scanOrder = String(b.lastScanAt || "").localeCompare(String(a.lastScanAt || ""));
    if (scanOrder) return scanOrder;
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });
}

function itemMatchesScanCode(item, normalizedCode) {
  const product = item.product || {};
  return [product.codigoMl, product.sku, code39BarcodeValue(product.sku), product.ean]
    .some((value) => normalizeCode(value) === normalizedCode);
}

function bindScanControls(lotId, codigoRz, items = []) {
  $("#scanButton").addEventListener("click", () => scanCurrent(lotId, codigoRz));
  bindScanItemControls(lotId, codigoRz, items);
  $("#autoPrintToggle").addEventListener("change", (event) => {
    state.labelOptions.autoPrint = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.autoPrint", String(state.labelOptions.autoPrint));
  });
  $("#includePriceToggle")?.addEventListener("change", (event) => {
    state.labelOptions.includePrice = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.includePrice", String(state.labelOptions.includePrice));
  });
  bindClubPriceToggle("#includeClubPriceToggle");
  bindAutoCategoryToggle("#autoCategoryToggle");
  bindLargeQrLabelToggle("#largeQrLabelToggle");
  bindLabelTextControls();
  $("#scanInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) scanCurrent(lotId, codigoRz);
    }
  });
  schedulePrimaryInputFocus(["#scanInput"]);
}

function bindScanItemControls(lotId, codigoRz, items = [], root = document) {
  root.querySelectorAll("[data-decrement-ml]").forEach((button) => {
    button.addEventListener("click", () => decrementCurrent(lotId, codigoRz, button.dataset.decrementMl));
  });
  root.querySelectorAll("[data-add-ml]").forEach((button) => {
    button.addEventListener("click", () => addScannedItemQuantity(lotId, codigoRz, button.dataset.addItemId, button.dataset.addMl, button));
  });
  root.querySelectorAll("[data-delete-external-excess]").forEach((button) => {
    button.addEventListener("click", () => deleteExternalExcess(lotId, codigoRz, button.dataset.deleteExternalExcess, button));
  });
  root.querySelectorAll("[data-delete-rz-item]").forEach((button) => {
    button.addEventListener("click", () => deleteLotRzItem(lotId, codigoRz, button.dataset.deleteRzItem, button));
  });
  root.querySelectorAll("[data-edit-product]").forEach((button) => {
    button.addEventListener("click", async () => {
      const item = items.find((candidate) => candidate.product?.id === button.dataset.editProduct);
      if (item?.product) await editScannedProduct(item.product, lotId, codigoRz);
    });
  });
  root.querySelectorAll("[data-split-product]").forEach((button) => {
    button.addEventListener("click", async () => {
      const item = items.find((candidate) => candidate.product?.id === button.dataset.splitProduct);
      if (item?.product) await splitLotProduct(item.product, codigoRz, { lotId, render: (updatedLot, splitScanCode) => renderScanPage(updatedLot, codigoRz, { lastCodigoMl: splitScanCode }) });
    });
  });
  root.querySelectorAll("[data-dismiss-bling-alert]").forEach((button) => {
    button.addEventListener("click", () => dismissBlingProductAlert(button.dataset.dismissBlingAlert, {
      lotId,
      render: (updatedLot) => renderScanPage(updatedLot, codigoRz)
    }));
  });
  bindProductPrintButtons(root);
}

async function editScannedProduct(product, lotId, codigoRz) {
  const edited = await openProductEditModal(product, { includeLogisticsFields: true });
  if (!edited) return;

  const message = $("#scanMessage");
  if (message) message.textContent = "";
  try {
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/products/${encodeURIComponent(product.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(edited)
    });
    if (response.lot) {
      renderScanPage(response.lot, codigoRz);
      await refreshLotsList(response.lot.id);
    }
    if (response.product?.id) await printLabel(response.product.id, { reviewed: true });
    const updatedMessage = $("#scanMessage");
    if (updatedMessage) {
      updatedMessage.style.color = response.bling?.ok === false && !response.bling?.queued ? "" : "#0f766e";
      updatedMessage.textContent = response.bling?.queued
        ? "Produto atualizado no sistema. Bling sincronizando em segundo plano."
        : response.bling?.ok === false
          ? `Produto atualizado no sistema, mas nao foi atualizado no Bling: ${response.bling.error}`
          : `Produto atualizado no sistema e no Bling. ${blingProductSyncMessage(response.bling || {})}`;
    }
  } catch (error) {
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    } else {
      alert(error.message);
    }
  }
}

function bindLabelTextControls() {
  const includeTextToggle = $("#includeTextToggle");
  const customTextInput = $("#customTextInput");
  const customTextRow = $("#customTextRow");

  if (!includeTextToggle || !customTextInput || !customTextRow) return;

  includeTextToggle.addEventListener("change", (event) => {
    state.labelOptions.includeText = event.currentTarget.checked;
    localStorage.setItem("etiquefacil.includeText", String(state.labelOptions.includeText));
    customTextRow.classList.toggle("hidden", !state.labelOptions.includeText);
    if (state.labelOptions.includeText) customTextInput.focus();
  });

  customTextInput.addEventListener("input", (event) => {
    state.labelOptions.customText = event.currentTarget.value;
    localStorage.setItem("etiquefacil.customText", state.labelOptions.customText);
  });
}

async function addScannedItemQuantity(lotId, codigoRz, itemId, codigoMl, button) {
  if (!itemId) return scanCurrent(lotId, codigoRz, codigoMl, { triggerButton: button });
  if (state.pendingScan) return;
  try {
    state.pendingScan = true;
    if (button) button.disabled = true;
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/items/${encodeURIComponent(itemId)}/increment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoStockEntry: true })
    });
    const product = response.product || findScannedProduct(response.lot, codigoRz, codigoMl);
    if (!updateRenderedScanPage(response.lot, codigoRz, { lastCodigoMl: codigoMl })) {
      renderScanPage(response.lot, codigoRz, { lastCodigoMl: codigoMl });
    }
    setScanFeedback(response.bling?.queued
      ? "Quantidade registrada. Produto e entrada no Bling sincronizando em segundo plano."
      : response.bling?.ok === false
        ? `Quantidade registrada, mas o Bling falhou: ${response.bling.error || "verifique a integração."}`
        : "Quantidade registrada e saldo lançado no Bling.",
    response.bling?.ok === false && !response.bling?.queued ? "error" : "success", { sound: true });
    if (product && state.labelOptions.autoPrint) await printProductLabel(product, { lotId, autoPrint: true, meta: labelMeta(response.scan?.createdAt) });
  } catch (error) {
    if (!setScanFeedback(error.message, "error", { sound: true })) alert(error.message);
  } finally {
    state.pendingScan = false;
    if (button) button.disabled = false;
    schedulePrimaryInputFocus(["#scanInput"]);
  }
}

// Peca do lote bipada no pallet errado: mostra o pallet da planilha e o botao para bipar la.
function showOtherPalletScanFeedback(lotId, codigoRz, codigoMl, suggestedRzs = []) {
  const target = (suggestedRzs || [])[0];
  if (!target) {
    setScanFeedback("Este ML existe no lote, mas pertence a outro Pallet.", "error", { sound: true });
    return;
  }
  // Pallet ja completo: sem botao, para nao contar a mesma peca duas vezes como excedente.
  if (Number(target.pendente || 0) <= 0) {
    setScanFeedback(`Este ML é do pallet ${target.codigoRz}, que já está completo. Chame o encarregado.`, "error", { sound: true });
    return;
  }
  const text = `Este ML é do pallet ${target.codigoRz} (faltam ${target.pendente}).`;
  const message = setScanFeedback(text, "warning", { sound: true });
  if (!message) return;
  message.innerHTML = `
    ${escapeHtml(text)}
    <button type="button" id="scanOtherRzButton">Bipar no ${escapeHtml(target.codigoRz)}</button>
  `;
  $("#scanOtherRzButton")?.addEventListener("click", (event) =>
    scanCurrent(lotId, target.codigoRz, codigoMl, { triggerButton: event.currentTarget, stayOnRz: codigoRz })
  );
}

async function scanCurrent(lotId, codigoRz, codigoMlFromButton = "", { triggerButton = null, stayOnRz = "", confirmarExcedente = false } = {}) {
  const input = $("#scanInput");
  if (!input && !codigoMlFromButton) return;
  const codigoMl = normalizeCodigoMl(codigoMlFromButton || input?.value);
  if (input && !codigoMlFromButton) input.value = "";
  if (!codigoMl) return;
  if (!codigoMlFromButton) {
    const wait = repeatedScanWaitSeconds(lotId, codigoMl);
    if (wait) {
      setScanFeedback(`Bipagem repetida, não contei. Se for outra peça igual, bipe de novo em ${wait} s.`, "warning", { sound: true });
      return;
    }
  }
  // O leitor pode bipar de novo antes da resposta: enfileira em vez de descartar.
  if (state.pendingScan) {
    state.scanQueue.push({ lotId, codigoRz, codigoMl, stayOnRz, confirmarExcedente });
    return;
  }

  let counted = false;
  try {
    state.pendingScan = true;
    hideScannedProductPopup();
    const scanButton = $("#scanButton");
    if (scanButton) scanButton.disabled = true;
    if (triggerButton) triggerButton.disabled = true;
    const response = await api(`/api/lots/${lotId}/rz/${encodeURIComponent(codigoRz)}/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl, autoStockEntry: true, palletAutomatico: true, ...(confirmarExcedente ? { confirmarExcedente: true } : {}) })
    });
    counted = ["ok", "excedente"].includes(response.scan.status);
    // Baixa automatica ligada ou desligada com a tela aberta: a pausa acompanha.
    if (response.lot) state.autoPalletLotId = response.lot.baixaAutomaticaPallet ? lotId : "";
    const message = $("#scanMessage");
    if (["desconhecido", "historico"].includes(response.scan.status)) {
      const linked = await offerLinkScannedCode(lotId, codigoRz, codigoMl, response.lot);
      if (linked === "linked") {
        // Conta a peca pela bipagem normal (entrada no Bling, etiqueta), agora caindo na linha.
        state.scanQueue.unshift({ lotId, codigoRz, codigoMl, stayOnRz });
        counted = true;
        return;
      }
      if (linked === "cancelled") return;
    }
    if (response.scan.status === "desconhecido") {
      playScanFeedback("error");
      await createManualExternalExcessFromScan(lotId, codigoRz, codigoMl);
      return;
    }
    if (response.scan.status === "historico") {
      const history = response.scan.history[0];
      message.style.color = SCAN_FEEDBACK_COLORS.warning;
      message.innerHTML = `
        ML encontrado no banco histórico: ${escapeHtml(history.descricao)}.
        SKU sugerido no sequencial do lote atual.
        <button id="confirmExternal">Cadastrar excedente externo</button>
      `;
      playScanFeedback("warning");
      $("#confirmExternal").addEventListener("click", () => createExternalExcess(lotId, codigoRz, codigoMl));
    } else if (response.scan.status === "outro_rz") {
      showOtherPalletScanFeedback(lotId, codigoRz, codigoMl, response.scan.suggestedRzs);
    } else if (response.scan.status === "confirmar_excedente") {
      showConfirmExcessScanFeedback(lotId, codigoRz, codigoMl, response.scan.palletFechado);
    } else {
      // Baixa automatica em outro pallet: igual ao "Bipar la", a tela fica no pallet do operador.
      if (response.scan.palletAberto) {
        stayOnRz ||= codigoRz;
        codigoRz = response.scan.codigoRz;
      }
      const scannedProduct = findScannedProduct(response.lot, codigoRz, codigoMl);
      // "Bipar la": a peca conta no pallet da planilha, mas a tela fica no pallet do operador.
      if (!stayOnRz && !updateRenderedScanPage(response.lot, codigoRz, { lastCodigoMl: codigoMl })) {
        renderScanPage(response.lot, codigoRz, { lastCodigoMl: codigoMl });
      }
      const isExcess = response.scan.status === "excedente";
      const registered = stayOnRz ? `Bipagem registrada no pallet ${codigoRz}.` : "Bipagem registrada.";
      const doneText = stayOnRz ? registered.slice(0, -1) : "Bipagem registrada";
      setScanFeedback(isExcess ? (stayOnRz ? `Quantidade excedente registrada no pallet ${codigoRz}.` : "Quantidade excedente registrada.") : registered, isExcess ? "warning" : "success", { sound: true });
      const render = !stayOnRz;
      if (scannedProduct && state.labelOptions.autoPrint) {
        await printProductLabel(scannedProduct, {
          lotId,
          autoPrint: true,
          meta: labelMeta(response.scan.createdAt),
          afterPrint: () => handleScanStockEntrySync(lotId, codigoRz, codigoMl, response, { printed: true, render, doneText })
        });
      } else if (scannedProduct) {
        showScannedProductPopup(scannedProduct, { lot: response.lot, codigoRz, isExcess, creditedRz: stayOnRz ? codigoRz : "" });
        await handleScanStockEntrySync(lotId, codigoRz, codigoMl, response, { render, doneText });
      }
    }
  } catch (error) {
    if (!setScanFeedback(error.message, "error", { sound: true })) alert(error.message);
  } finally {
    if (!counted) releaseRepeatedScan(lotId, codigoMl);
    state.pendingScan = false;
    const scanButton = $("#scanButton");
    if (scanButton) scanButton.disabled = false;
    if (triggerButton) triggerButton.disabled = false;
    schedulePrimaryInputFocus(["#scanInput"]);
    processNextQueuedScan();
  }
}

function processNextQueuedScan() {
  // Descarta bipagens enfileiradas de outro Pallet/lote (o operador saiu da tela).
  state.scanQueue = state.scanQueue.filter((scan) => scan.lotId === state.selectedLotId && (scan.stayOnRz || scan.codigoRz) === state.selectedRz);
  const next = state.scanQueue.shift();
  if (next) scanCurrent(next.lotId, next.codigoRz, next.codigoMl, { stayOnRz: next.stayOnRz || "", confirmarExcedente: Boolean(next.confirmarExcedente) });
}

// Lote com baixa automatica: o leitor (ou o operador) pode mandar a mesma TV duas vezes, e a segunda
// ocuparia a vaga de outro pallet. O mesmo codigo so conta de novo depois da pausa; outro codigo conta na hora.
// Vale a hora do bipe, nao a da resposta: a fila e a janela da etiqueta podem demorar mais que a pausa.
const REPEATED_SCAN_PAUSE_MS = 10000;

function repeatedScanWaitSeconds(lotId, codigoMl, now = Date.now()) {
  if (state.autoPalletLotId !== lotId) return 0;
  const key = `${lotId}|${codigoMl}`;
  const last = state.countedScans.get(key);
  if (last !== undefined && now - last < REPEATED_SCAN_PAUSE_MS) return Math.ceil((REPEATED_SCAN_PAUSE_MS - (now - last)) / 1000);
  state.countedScans.set(key, now);
  return 0;
}

// Bipagem que nao contou (erro, desconhecido, aguardando confirmacao): pode bipar de novo sem esperar.
function releaseRepeatedScan(lotId, codigoMl) {
  state.countedScans?.delete(`${lotId}|${codigoMl}`);
}

// Todas as pecas desse codigo ja foram conferidas no lote: so vira excedente se o operador confirmar.
function showConfirmExcessScanFeedback(lotId, codigoRz, codigoMl, palletFechado = "") {
  if (palletFechado) {
    setScanFeedback(`Esta peça é do pallet ${palletFechado}, que está fechado. Nada foi contado. Chame o encarregado.`, "error", { sound: true });
    return;
  }
  const text = "Todas as peças deste código já foram conferidas no lote. Nada foi contado.";
  const message = setScanFeedback(text, "warning", { sound: true });
  if (!message) return;
  message.innerHTML = `
    ${escapeHtml(text)}
    <button type="button" id="confirmExcessScanButton">É peça a mais: contar excedente</button>
  `;
  $("#confirmExcessScanButton")?.addEventListener("click", (event) =>
    scanCurrent(lotId, codigoRz, codigoMl, { triggerButton: event.currentTarget, confirmarExcedente: true })
  );
}

const SCAN_FEEDBACK_COLORS = { success: "#0f766e", warning: "#a35c00", error: "" };

// Sempre define a cor junto com o texto, para nao herdar a cor da mensagem anterior.
function setScanFeedback(text, tone = "error", { sound = false } = {}) {
  const message = $("#scanMessage");
  if (message) {
    message.style.color = SCAN_FEEDBACK_COLORS[tone] ?? "";
    message.textContent = text;
  }
  // Guarda o ultimo retorno da tela para o celular leitor devolver ao aparelho.
  state.lastScanFeedback = { tone, text: String(text || ""), at: Date.now() };
  if (sound) playScanFeedback(tone);
  return message;
}

function playScanFeedback(tone) {
  const previous = state.lastScanFeedback;
  if (!(previous && previous.tone === tone && Date.now() - previous.at < 100)) {
    state.lastScanFeedback = { tone, text: String($("#scanMessage")?.textContent || "").trim(), at: Date.now() };
  }
  if (tone === "success") playTransferSuccessSound();
  else if (tone === "warning") playTransferReadSound();
  else playTransferErrorSound();
  const page = $("#lotDetail .scan-page");
  if (!page) return;
  page.classList.remove("scan-flash-success", "scan-flash-warning", "scan-flash-error");
  void page.offsetWidth;
  page.classList.add(`scan-flash-${tone}`);
}

// Sem "Imprimir ao bipar" a janela de revisao nao abre e so a borda pisca: o operador nao rola
// a lista para ver o que contou. Mostra o modelo bipado no meio da tela por 2 segundos, sem
// pegar o foco (o leitor continua bipando no campo).
const SCANNED_PRODUCT_POPUP_MS = 2000;

function showScannedProductPopup(product, { lot = null, codigoRz = "", isExcess = false, creditedRz = "" } = {}) {
  if (!product) return null;
  let popup = document.getElementById("scanProductPopup");
  if (!popup) {
    popup = document.createElement("div");
    popup.id = "scanProductPopup";
    popup.className = "scan-product-popup hidden";
    popup.setAttribute("role", "status");
    popup.setAttribute("aria-live", "polite");
    document.body.appendChild(popup);
  }
  const item = (lot?.items || []).find((entry) => entry.codigoRz === codigoRz && entry.product?.id === product.id);
  const esperada = Number(item?.qtdEsperada || 0);
  const conferida = Number(item?.qtdConferida || 0);
  const count = item && esperada > 0 ? `${conferida} de ${esperada}` : item ? `${conferida} conferido(s)` : "";
  const name = String(product.descricao || product.sku || product.codigoMl || "Produto").trim();
  popup.innerHTML = `
    <span class="scan-product-popup-tag">${isExcess ? "Excedente" : "Bipado"}</span>
    <strong class="scan-product-popup-name">${escapeHtml(name)}</strong>
    <span class="scan-product-popup-meta">${escapeHtml([product.sku ? `SKU ${product.sku}` : "", creditedRz ? `Pallet ${creditedRz}` : "", count].filter(Boolean).join(" · "))}</span>
  `;
  popup.classList.toggle("scan-product-popup-excess", Boolean(isExcess));
  popup.classList.remove("hidden");
  clearTimeout(state.scanProductPopupTimer);
  state.scanProductPopupTimer = setTimeout(() => popup.classList.add("hidden"), SCANNED_PRODUCT_POPUP_MS);
  return popup;
}

// Cada bipagem comeca sem o aviso anterior: um erro logo em seguida nao fica com o modelo velho na tela.
function hideScannedProductPopup() {
  clearTimeout(state.scanProductPopupTimer);
  document.getElementById("scanProductPopup")?.classList.add("hidden");
}

async function handleScanStockEntrySync(lotId, codigoRz, codigoMl, scanResponse, { printed = false, render = true, doneText = "Bipagem registrada" } = {}) {
  if (!scanResponse?.bling) return syncPrintedLabelStockEntry(lotId, codigoRz, codigoMl, { printed, render });
  if (render && scanResponse.bling?.lot) renderScanPage(scanResponse.bling.lot, codigoRz, { lastCodigoMl: codigoMl });
  const failed = scanResponse.bling.ok === false && !scanResponse.bling.queued;
  setScanFeedback(scanResponse.bling.queued
    ? `${doneText} e Bling sincronizando em segundo plano.`
    : failed
      ? `${doneText}, mas a entrada no Bling falhou: ${scanResponse.bling.error || "verifique a integração."}`
      : printed
        ? `${doneText}, etiqueta impressa e entrada lançada no Bling (${scanResponse.bling.deposito?.descricao || "Geral"}).`
        : `${doneText} e entrada lançada no Bling (${scanResponse.bling.deposito?.descricao || "Geral"}).`,
  failed ? "error" : "success");
  return scanResponse.bling;
}

// Lista sem o codigo da etiqueta (ex.: eShop do Mercado Livre): antes de cadastrar excedente,
// o operador diz se a caixa e de uma linha da lista. O codigo vira o Codigo ML dessa linha.
function linkableSheetItems(lot, codigoRz) {
  return (lot?.items || [])
    .filter((item) => {
      const product = item.product || {};
      return item.codigoRz === codigoRz
        && (product.origem || "planilha") === "planilha"
        && ["esperado", "excedente_outro_rz"].includes(item.tipoItem);
    })
    .map((item) => ({
      itemId: item.id,
      sku: item.product?.sku || "",
      descricao: item.product?.descricao || item.product?.sku || "",
      pending: Number(item.qtdEsperada || 0) - Number(item.qtdConferida || 0)
    }))
    // Linhas com peca faltando primeiro; as completas ficam no fim (lote que chega com peca a mais).
    .sort((a, b) => (b.pending > 0) - (a.pending > 0) || a.descricao.localeCompare(b.descricao, "pt-BR"));
}

// Resolve "linked", "excess" (nao esta na lista: segue para o cadastro) ou "cancelled".
async function offerLinkScannedCode(lotId, codigoRz, codigoMl, lot) {
  const candidates = linkableSheetItems(lot, codigoRz);
  if (!candidates.length) return "excess";
  playScanFeedback("warning");
  const choice = await askLinkScannedCode(codigoMl, candidates);
  if (choice === "excess") return "excess";
  if (!choice) {
    setScanFeedback("Bipagem cancelada. Nada foi registrado.", "warning");
    return "cancelled";
  }
  try {
    await api(`/api/lots/${lotId}/rz/${encodeURIComponent(codigoRz)}/items/${encodeURIComponent(choice.itemId)}/link-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl })
    });
  } catch (error) {
    setScanFeedback(error.message, "error", { sound: true });
    return "cancelled";
  }
  setScanFeedback(`Código ${codigoMl} ligado ao ${choice.sku}. Registrando a bipagem...`, "success");
  return "linked";
}

function askLinkScannedCode(codigoMl, candidates) {
  return new Promise((resolve) => {
    const modal = $("#decisionModal");
    const titleEl = $("#decisionTitle");
    const bodyEl = $("#decisionBody");
    const fieldsEl = $("#decisionFields");
    const actionsEl = $("#decisionActions");

    const finish = (result) => {
      modal.classList.add("hidden");
      modal.onkeydown = null;
      modal.onclick = null;
      fieldsEl.oninput = null;
      titleEl.textContent = "";
      bodyEl.innerHTML = "";
      fieldsEl.innerHTML = "";
      actionsEl.innerHTML = "";
      resolve(result);
    };

    const renderList = (filter = "") => {
      const terms = normalizeLooseText(filter).split(/\s+/).filter(Boolean);
      const visible = candidates.filter((candidate) => {
        const text = normalizeLooseText(`${candidate.descricao} ${candidate.sku}`);
        return terms.every((term) => text.includes(term));
      });
      bodyEl.innerHTML = `
        <p>O código <strong>${escapeHtml(codigoMl)}</strong> não está no lote. Esta caixa é de qual produto da lista?</p>
        <div class="link-code-list">
          ${visible.map((candidate) => `
            <button type="button" class="ghost link-code-option" data-link-item="${escapeHtml(candidate.itemId)}">
              <strong>${escapeHtml(candidate.descricao)}</strong>
              <span>${escapeHtml(candidate.sku)} · ${candidate.pending > 0 ? `faltam ${candidate.pending}` : "já completo"}</span>
            </button>
          `).join("") || "<p>Nenhum produto da lista com esse nome.</p>"}
        </div>
      `;
    };

    titleEl.textContent = "Código não encontrado";
    fieldsEl.innerHTML = `
      <label data-field-name="filtro">
        Procurar na lista
        <input name="filtro" placeholder="Ex.: L3250, 584, Switch" autocomplete="off" />
      </label>
    `;
    actionsEl.innerHTML = `
      <button type="button" class="ghost" data-link-action="excess">Não está na lista: cadastrar excedente</button>
      <button type="button" class="ghost" data-link-action="cancel">Cancelar</button>
    `;
    renderList();

    fieldsEl.oninput = (event) => renderList(event.target.value);
    modal.onclick = (event) => {
      const option = event.target.closest("[data-link-item]");
      if (option) {
        const candidate = candidates.find((item) => item.itemId === option.dataset.linkItem);
        if (candidate) finish(candidate);
        return;
      }
      const action = event.target.closest("[data-link-action]")?.dataset.linkAction;
      if (action === "excess") finish("excess");
      if (action === "cancel") finish(null);
    };
    modal.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      }
      // Leitor bipando com a janela aberta: Enter nao escolhe nada sozinho.
      if (event.key === "Enter" && event.target?.tagName === "INPUT") event.preventDefault();
    };

    modal.classList.remove("hidden");
    fieldsEl.querySelector("input")?.focus();
  });
}

async function createManualExternalExcessFromScan(lotId, codigoRz, codigoMl) {
  const message = $("#scanMessage");
  const input = $("#scanInput");
  try {
    const manualProduct = await promptManualProduct(codigoMl, "#scanInput", await findManualProductInitialValues(codigoMl), { lotId });
    if (!manualProduct) {
      message.textContent = "ML nao encontrado neste lote nem no historico do usuario.";
      input?.select();
      return;
    }

    const response = await api(`/api/lots/${lotId}/rz/${encodeURIComponent(codigoRz)}/external-excess/manual`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl, manualProduct })
    });

    const blingMessage = response.bling?.queued
      ? " Bling sincronizando em segundo plano."
      : response.bling?.ok === false
        ? ` Bling nao atualizado: ${response.bling.error || "verifique a integracao."}`
        : ` ${response.bling ? blingProductSyncMessage(response.bling) : "Produto sincronizado no Bling."}`;
    const successMessage = `SKU ${response.product.sku} gerado localmente e enviado para sugestao do banco historico.${blingMessage}`;
    renderScanPage(response.lot, codigoRz, { lastCodigoMl: codigoMl });
    $("#scanMessage").textContent = successMessage;
    if (response.product && state.labelOptions.autoPrint) {
      await printProductLabel(response.product, {
        lotId,
        autoPrint: true,
        meta: labelMeta(),
        skipReview: true,
        afterPrint: () => handleScanStockEntrySync(lotId, codigoRz, codigoMl, response, { printed: true })
      });
    }
  } catch (error) {
    message.textContent = error.message;
    input?.select();
  }
}

async function decrementCurrent(lotId, codigoRz, codigoMlFromButton) {
  if (state.pendingDecrement) return;
  const input = $("#scanInput");
  const codigoMl = normalizeCodigoMl(codigoMlFromButton || input?.value);
  if (input && !codigoMlFromButton) input.value = codigoMl;
  if (!codigoMl) return;
  const justificativa = requestDecrementJustification();
  if (!justificativa) return;

  try {
    state.pendingDecrement = true;
    const decrementButton = $("#decrementScanButton");
    if (decrementButton) decrementButton.disabled = true;
    const bling = await syncDecrementStockExit(lotId, codigoRz, codigoMl, justificativa);
    const response = await api(`/api/lots/${lotId}/rz/${encodeURIComponent(codigoRz)}/scan/decrement`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl, justificativa })
    });
    if (input && !codigoMlFromButton) input.value = "";
    renderScanPage(response.lot, codigoRz, { lastCodigoMl: codigoMl });
    $("#scanMessage").style.color = "#0f766e";
    $("#scanMessage").textContent = `Quantidade diminuida e saida lancada no Bling (${bling.deposito?.descricao || "Geral"}).`;
  } catch (error) {
    $("#scanMessage").textContent = error.message;
  } finally {
    state.pendingDecrement = false;
    const decrementButton = $("#decrementScanButton");
    if (decrementButton) decrementButton.disabled = false;
    schedulePrimaryInputFocus(["#scanInput"]);
  }
}

async function syncPrintedLabelStockEntry(lotId, codigoRz, codigoMl, { printed = false, render = true } = {}) {
  const message = $("#scanMessage");
  if (message) {
    message.style.color = "#0f766e";
    message.textContent = printed
      ? "Bipagem registrada, etiqueta enviada para impressao e Bling sincronizando..."
      : "Bipagem registrada e Bling sincronizando...";
  }
  try {
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/stock-entry/sync-one`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl })
    });
    let targetMessage = message;
    if (render && response.lot) {
      renderScanPage(response.lot, codigoRz, { lastCodigoMl: codigoMl });
      targetMessage = $("#scanMessage") || message;
    }
    if (targetMessage) {
      targetMessage.style.color = response.queued ? "" : "#0f766e";
      targetMessage.textContent = response.queued
        ? ""
        : printed
          ? `Bipagem registrada, etiqueta impressa e entrada lancada no Bling (${response.deposito?.descricao || "Geral"}).`
          : `Bipagem registrada e entrada lancada no Bling (${response.deposito?.descricao || "Geral"}).`;
    }
  } catch (error) {
    if (message) {
      message.style.color = "";
      message.textContent = printed
        ? `Bipagem registrada e etiqueta impressa, mas a entrada no Bling falhou: ${error.message}`
        : `Bipagem registrada, mas a entrada no Bling falhou: ${error.message}`;
    }
  }
}

function requestDecrementJustification() {
  const value = prompt("Informe a justificativa para diminuir a quantidade:");
  const justificativa = String(value || "").trim();
  if (!justificativa) {
    alert("A justificativa e obrigatoria para diminuir a quantidade.");
    return "";
  }
  return justificativa;
}

async function syncDecrementStockExit(lotId, codigoRz, codigoMl, justificativa) {
  const message = $("#scanMessage");
  const response = await api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/stock-exit/sync-one`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ codigoMl, justificativa })
  });
  if (message) {
    message.style.color = "#0f766e";
    message.textContent = `Quantidade diminuida e saida lancada no Bling (${response.deposito?.descricao || "Geral"}).`;
  }
  return response;
}

async function createExternalExcess(lotId, codigoRz, codigoMl) {
  try {
    const response = await api(`/api/lots/${lotId}/rz/${encodeURIComponent(codigoRz)}/external-excess`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl })
    });
    renderScanPage(response.lot, codigoRz);
    $("#scanMessage").textContent = "Excedente externo cadastrado.";
    if (response.product && state.labelOptions.autoPrint) {
      await printProductLabel(response.product, {
        lotId,
        autoPrint: true,
        meta: labelMeta(),
        afterPrint: () => handleScanStockEntrySync(lotId, codigoRz, codigoMl, response, { printed: true })
      });
    }
  } catch (error) {
    $("#scanMessage").textContent = error.message;
  }
}

async function deleteExternalExcess(lotId, codigoRz, codigoMlFromButton, button) {
  const codigoMl = normalizeCodigoMl(codigoMlFromButton);
  if (!codigoMl) return;
  if (!confirm(`Excluir o excedente ${codigoMl} do Bling e deste Pallet?`)) return;

  try {
    if (button) button.disabled = true;
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/external-excess`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigoMl })
    });
    renderScanPage(response.lot, codigoRz);
    const blingMessage = blingDeleteMessage(response.bling);
    $("#scanMessage").style.color = "#0f766e";
    $("#scanMessage").textContent = `${blingMessage}; SKU ${response.product?.sku || ""} liberado.`;
  } catch (error) {
    if (button) button.disabled = false;
    const message = $("#scanMessage");
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    }
  } finally {
    schedulePrimaryInputFocus(["#scanInput"]);
  }
}

function blingDeleteMessage(bling = {}) {
  if (bling.status === "deleted") return "Cadastro excluido no Bling";
  if (bling.status === "not_found") return "Cadastro nao existia mais no Bling";
  if (bling.status === "delete_failed") return `Bling nao permitiu excluir o cadastro: ${bling.error || "verifique o cadastro manualmente"}`;
  return "Exclusao no Bling nao confirmada";
}

async function deleteLotRzItem(lotId, codigoRz, itemId, button) {
  if (!itemId) return;
  if (!confirm("Excluir este produto da lista de bipagem?")) return;

  try {
    if (button) button.disabled = true;
    const response = await api(`/api/lots/${encodeURIComponent(lotId)}/rz/${encodeURIComponent(codigoRz)}/items/${encodeURIComponent(itemId)}`, {
      method: "DELETE"
    });
    renderScanPage(response.lot, codigoRz);
    $("#scanMessage").style.color = "#0f766e";
    $("#scanMessage").textContent = "Produto excluido da lista de bipagem.";
  } catch (error) {
    if (button) button.disabled = false;
    const message = $("#scanMessage");
    if (message) {
      message.style.color = "";
      message.textContent = error.message;
    }
  } finally {
    schedulePrimaryInputFocus(["#scanInput"]);
  }
}

async function searchMl(event) {
  event.preventDefault();
  const input = event.currentTarget.querySelector("input[name='codigoMl']");
  const search = String(input?.value || "").trim();
  if (input) input.value = search;
  const response = await api(`/api/search?q=${encodeURIComponent(search)}`);
  const wrapper = $("#searchResults");
  state.searchResults = response.results || [];
  if (!state.searchResults.length) {
    schedulePrimaryInputFocus(["#searchForm input[name='codigoMl']"]);
    wrapper.innerHTML = '<p class="muted">Nenhum produto encontrado para esta busca.</p>';
    return;
  }
  wrapper.innerHTML = state.searchResults.map((product) => `
    <article class="result-card">
      <div class="search-product-summary">
        ${product.foto ? `<span class="search-product-photo"><img src="${escapeHtml(product.foto)}" alt="Foto do produto" loading="lazy" /></span>` : '<span class="search-product-photo is-empty">Sem foto</span>'}
        <div>
          <strong>${escapeHtml(product.descricao || product.codigoMl || product.sku)}</strong>
          <p>${escapeHtml(product.sku || "-")} &middot; ML ${escapeHtml(product.codigoMl || "-")} &middot; EAN ${escapeHtml(product.ean || "-")}</p>
          <span class="muted">${escapeHtml(product.lot?.nomeArquivo || "Lote anterior")} &middot; Pallet ${escapeHtml((product.rzs || []).join(", ") || "-")} &middot; ${money(product.valorUnit)}</span>
        </div>
      </div>
      <div class="result-card-actions">
        <button type="button" data-product="${escapeHtml(product.id)}">Imprimir etiqueta</button>
        <button type="button" class="ghost" data-use-search-product="${escapeHtml(product.id)}" ${canUseSearchProductAsBase() ? "" : "disabled"}>Usar como base</button>
      </div>
    </article>
  `).join("");
  wrapper.querySelectorAll("button[data-product]").forEach((button) => {
    button.addEventListener("click", () => printLabel(button.dataset.product));
  });
  wrapper.querySelectorAll("button[data-use-search-product]").forEach((button) => {
    button.addEventListener("click", () => useSearchProductAsDiverseBase(button.dataset.useSearchProduct, button));
  });
  schedulePrimaryInputFocus(["#searchForm input[name='codigoMl']"]);
}

function canUseSearchProductAsBase() {
  return Boolean(state.selectedDiverseLotId && state.selectedDiverseRz);
}

async function askCodigoMlForSearchProduct(product) {
  return openDecisionModal({
    title: "Usar produto como base",
    rows: [
      ["Produto encontrado", product.descricao || "-"],
      ["Codigo atual", product.codigoMl || "-"],
      ["SKU", product.sku || "-"],
      ["Lote", product.lot?.nomeArquivo || "-"]
    ],
    fields: [{ name: "codigoMl", label: "Bipe ou informe o Codigo ML correto", value: "", required: true }],
    actions: [
      { id: "confirm", label: "Adicionar ao lote", primary: true, value: true },
      { id: "cancel", label: "Cancelar", value: null }
    ],
    onSubmit: (action, values) => {
      if (!action) return null;
      const codigoMl = normalizeCodigoMl(values.codigoMl);
      if (!codigoMl) throw new Error("Informe o Codigo ML correto.");
      return codigoMl;
    }
  });
}

function manualProductFromSearchResult(product = {}) {
  return {
    descricao: product.descricao || "",
    valorUnit: product.valorUnit || "",
    categoria: product.categoria || "",
    subcategoria: product.subcategoria || "",
    ncm: product.ncm || "",
    dataValidade: product.dataValidade || "",
    ean: product.ean || "",
    alturaCaixa: product.alturaCaixa || "",
    larguraCaixa: product.larguraCaixa || "",
    comprimentoCaixa: product.comprimentoCaixa || "",
    pesoCaixa: product.pesoCaixa || "",
    localizacaoEstoque: product.localizacaoEstoque || "",
    link: product.link || "",
    foto: product.foto || ""
  };
}

async function useSearchProductAsDiverseBase(productId, button) {
  const product = state.searchResults.find((item) => item.id === productId);
  if (!product) return;
  if (!canUseSearchProductAsBase()) {
    alert("Abra um lote sem planilha e deixe um Pallet ativo antes de usar como base.");
    return;
  }
  const codigoMl = await askCodigoMlForSearchProduct(product);
  if (!codigoMl) return;
  try {
    if (button) button.disabled = true;
    const response = await createDiverseItem({
      codigoMl,
      codigoRz: state.selectedDiverseRz,
      manualProduct: manualProductFromSearchResult(product)
    });
    const activeRz = state.selectedDiverseRz;
    state.selectedLotId = response.lot.id;
    setMainTab("lots", { push: false });
    renderLotDetail(response.lot);
    openNoSheetRz(response.lot, activeRz);
    await refreshLotsList(response.lot.id);
    updateRoute(lotRzPath(response.lot.id, activeRz));
    await showDiverseBlingSyncStatus(response, `SKU ${response.product.sku} gerado a partir da busca de produtos.`);
    if (state.labelOptions.autoPrint) await printProductLabel(response.product, { lotId: response.lot.id, autoPrint: true, meta: labelMeta() });
  } catch (error) {
    alert(error.message);
  } finally {
    if (button) button.disabled = false;
    schedulePrimaryInputFocus(["#searchForm input[name='codigoMl']"]);
  }
}

async function printLabel(productId, { reviewed = false } = {}) {
  try {
    const response = await api("/api/labels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productId, reviewed })
    });
    await showLabel(response.product, { autoPrint: true, meta: labelMeta(response.label?.createdAt) });
  } catch (error) {
    if ((error.code === "review_required_before_print" || error.code === "category_required_before_print") && error.product && error.lotId) {
      await requestProductReviewBeforePrint(error.product, error.lotId);
      return;
    }
    alert(error.message);
  }
}

async function printProductLabel(product, { lotId = "", afterPrint = null, skipReview = false, ...labelOptions } = {}) {
  const readyProduct = skipReview ? product : await ensureProductDataBeforePrint(product, lotId);
  if (!readyProduct) return false;
  await showLabel(readyProduct, labelOptions);
  if (typeof afterPrint === "function") afterPrint(readyProduct);
  return true;
}

// "Categoria automatica": se o produto esta sem categoria e a conta ja cadastrou o mesmo Codigo ML
// (ou a mesma descricao) com categoria em outro lote, usa essa categoria. Com revisao antes de imprimir,
// so pre-preenche o modal (o operador confirma ou troca); sem revisao, grava direto e segue a impressao.
async function fillKnownCategoryBeforePrint(product, lotId) {
  if (!state.labelOptions.autoCategory || !isConferenceFieldEnabled("category")) return product;
  if (!product?.id || !lotId || String(product.categoria || "").trim()) return product;
  try {
    const productPath = `/api/lots/${encodeURIComponent(lotId)}/products/${encodeURIComponent(product.id)}`;
    const { suggestion } = await api(`${productPath}/category-suggestion`);
    if (!suggestion?.categoria) return product;
    const patch = { categoria: suggestion.categoria };
    if (!String(product.subcategoria || "").trim() && suggestion.subcategoria) patch.subcategoria = suggestion.subcategoria;
    if (!String(product.ncm || "").trim()) {
      const ncm = suggestion.ncm || ncmForCategory(suggestion.categoria);
      if (ncm) patch.ncm = ncm;
    }
    if (shouldReviewProductBeforePrint()) return { ...product, ...patch };
    const response = await api(productPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch)
    });
    return response.product || { ...product, ...patch };
  } catch (error) {
    console.warn("Categoria automatica: nao foi possivel buscar a categoria conhecida.", error);
    return product;
  }
}

async function ensureProductDataBeforePrint(originalProduct, lotId) {
  const product = await fillKnownCategoryBeforePrint(originalProduct, lotId);
  const missingRequiredCategory = shouldRequireCategoryBeforePrint() && !String(product?.categoria || "").trim();
  const shouldReviewProduct = shouldReviewProductBeforePrint() && shouldAutoReviewProductBeforePrint(product);
  if (!shouldReviewProduct && !missingRequiredCategory) return product;
  if (!lotId) {
    alert("Confira os dados do produto antes de imprimir esta etiqueta.");
    return null;
  }
  const edited = await openProductEditModal(product, { includeLogisticsFields: true, focusField: missingRequiredCategory ? "category" : "" });
  if (!edited) return null;
  const response = await api(`/api/lots/${encodeURIComponent(lotId)}/products/${encodeURIComponent(product.id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(edited)
  });
  return response.product || { ...product, ...edited };
}

async function requestProductReviewBeforePrint(originalProduct, lotId) {
  const product = await fillKnownCategoryBeforePrint(originalProduct, lotId);
  if (!shouldReviewProductBeforePrint() && String(product?.categoria || "").trim()) {
    await printLabel(product.id, { reviewed: true });
    return;
  }
  const missingRequiredCategory = shouldRequireCategoryBeforePrint() && !String(product?.categoria || "").trim();
  const edited = await openProductEditModal(product, { includeLogisticsFields: true, focusField: missingRequiredCategory ? "category" : "" });
  if (!edited) return;
  try {
    await api(`/api/lots/${encodeURIComponent(lotId)}/products/${encodeURIComponent(product.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(edited)
    });
    await printLabel(product.id, { reviewed: true });
  } catch (error) {
    alert(error.message);
  }
}

function bindProductPrintButtons(root = document) {
  root.querySelectorAll("[data-print-product]").forEach((button) => {
    button.addEventListener("click", () => printLabel(button.dataset.printProduct));
  });
}

function findScannedProduct(lot, codigoRz, codigoMl) {
  const normalizedMl = normalizeCodigoMl(codigoMl);
  const matches = lot.items.filter((item) => {
    const product = item.product || {};
    return (
      item.codigoRz === codigoRz &&
      (normalizeCodigoMl(product.codigoMl) === normalizedMl ||
        normalizeCodigoMl(product.sku) === normalizedMl ||
        normalizeCodigoMl(code39BarcodeValue(product.sku)) === normalizedMl)
    );
  });
  const productIds = new Set(matches.map((item) => item.product?.id).filter(Boolean));
  if (productIds.size > 1) return null;
  return matches[0]?.product || null;
}

async function showLabel(product, { autoPrint = false, meta = null, quantity = 1, returnFocusSelectors = null } = {}) {
  state.labelProduct = product;
  state.labelMeta = meta;
  state.labelLargeQr = labelUsesLargeQr();
  state.labelPrintMarkup = await cachedLabelMarkup(product, meta);
  state.labelQuantity = Math.max(1, Math.round(Number(quantity || 1)));
  state.labelReturnFocusSelectors = returnFocusSelectors || currentLabelReturnFocusSelectors();
  $("#labelPreview").innerHTML = state.labelPrintMarkup;
  $("#labelPrintButton").textContent = "Imprimir etiqueta";
  updateLabelFontControls();
  $("#labelModal").classList.remove("hidden");
  $("#labelModal").focus();
  scheduleLabelDescriptionFit($("#labelPreview"));
  if (autoPrint) setTimeout(printCurrentLabel, 120);
}

function labelNameFontStorageKey() {
  const userKey = state.user?.id || state.user?.operatorCode || "default";
  return `etiquefacil.labelNameFontSize.${userKey}`;
}

function labelNameFontSize() {
  const saved = Number(localStorage.getItem(labelNameFontStorageKey()));
  if (Number.isFinite(saved)) return clampLabelNameFontSize(saved);
  return defaultPriceDisplaySettings().labelNameMaxFontSize;
}

function clampLabelNameFontSize(value) {
  return Math.min(LABEL_NAME_FONT_MAX, Math.max(LABEL_NAME_FONT_MIN, Math.round(Number(value || 0) * 10) / 10));
}

function adjustLabelNameFontSize(delta) {
  const next = clampLabelNameFontSize(labelNameFontSize() + delta);
  localStorage.setItem(labelNameFontStorageKey(), String(next));
  updateLabelNameFontControls();
  fitLabelDescriptions();
}

function handleLabelNameFontControlClick(event) {
  const button = event.target.closest("[data-label-name-font-delta]");
  if (!button) return;
  event.preventDefault();
  adjustLabelNameFontSize(Number(button.dataset.labelNameFontDelta || 0));
}

function updateLabelNameFontControls() {
  updateLabelFontControls();
  document.querySelectorAll("[data-label-name-font-value]").forEach((element) => {
    element.textContent = `${labelNameFontSize()}px`;
  });
}

function updateLabelFontControls() {
  const controls = $("#labelFontControls");
  if (!controls) return;
  const showControls = Boolean($("#labelPreview .label-print:not(.label-print-large-qr) .label-desc"));
  controls.classList.toggle("hidden", !showControls);
  const value = labelNameFontSize();
  $("#labelFontSizeValue").textContent = `${value}px`;
  $("#labelFontDecreaseButton").disabled = value <= LABEL_NAME_FONT_MIN;
  $("#labelFontIncreaseButton").disabled = value >= LABEL_NAME_FONT_MAX;
}

function scheduleLabelDescriptionFit(root = document) {
  requestAnimationFrame(() => fitLabelDescriptions(root));
}

function fitLabelDescriptions(root = document) {
  root.querySelectorAll(".label-print:not(.label-print-large-qr) .label-desc").forEach(fitLabelDescription);
}

function fitLabelDescription(element) {
  if (!element.textContent.trim()) return;
  const label = element.closest(".label-print");
  if (!label) return;
  const hasClubPrice = label.classList.contains("has-club-price");
  const lineHeight = hasClubPrice ? 1.04 : 1.02;
  element.style.fontSize = `${labelNameFontSize()}px`;
  element.style.lineHeight = String(lineHeight);
}

function code39Svg(value) {
  const patterns = {
    "0": "nnnwwnwnn",
    "1": "wnnwnnnnw",
    "2": "nnwwnnnnw",
    "3": "wnwwnnnnn",
    "4": "nnnwwnnnw",
    "5": "wnnwwnnnn",
    "6": "nnwwwnnnn",
    "7": "nnnwnnwnw",
    "8": "wnnwnnwnn",
    "9": "nnwwnnwnn",
    A: "wnnnnwnnw",
    B: "nnwnnwnnw",
    C: "wnwnnwnnn",
    D: "nnnnwwnnw",
    E: "wnnnwwnnn",
    F: "nnwnwwnnn",
    G: "nnnnnwwnw",
    H: "wnnnnwwnn",
    I: "nnwnnwwnn",
    J: "nnnnwwwnn",
    K: "wnnnnnnww",
    L: "nnwnnnnww",
    M: "wnwnnnnwn",
    N: "nnnnwnnww",
    O: "wnnnwnnwn",
    P: "nnwnwnnwn",
    Q: "nnnnnnwww",
    R: "wnnnnnwwn",
    S: "nnwnnnwwn",
    T: "nnnnwnwwn",
    U: "wwnnnnnnw",
    V: "nwwnnnnnw",
    W: "wwwnnnnnn",
    X: "nwnnwnnnw",
    Y: "wwnnwnnnn",
    Z: "nwwnwnnnn",
    "-": "nwnnnnwnw",
    ".": "wwnnnnwnn",
    " ": "nwwnnnwnn",
    "$": "nwnwnwnnn",
    "/": "nwnwnnnwn",
    "+": "nwnnnwnwn",
    "%": "nnnwnwnwn",
    "*": "nwnnwnwnn"
  };

  const barcodeValue = code39BarcodeValue(value);
  const encoded = `*${barcodeValue}*`;
  const narrow = 2;
  const wide = 5;
  const height = 78;
  const quietZone = 24;
  let x = quietZone;
  let bars = "";

  for (const char of encoded) {
    const pattern = patterns[char] || patterns["-"];
    [...pattern].forEach((part, index) => {
      const width = part === "w" ? wide : narrow;
      if (index % 2 === 0) {
        bars += `<rect x="${x}" y="0" width="${width}" height="${height}" />`;
      }
      x += width;
    });
    x += narrow;
  }

  x += quietZone;
  return `<svg class="label-barcode" viewBox="0 0 ${x} ${height}" preserveAspectRatio="xMidYMid meet" data-barcode-value="${escapeHtml(barcodeValue)}" role="img" aria-label="Codigo de barras">${bars}</svg>`;
}

// Code 128 (B, com trechos de digitos em C): ~metade da largura do Code 39. No SKU de leilao
// (LEI + 10 digitos) cada modulo fica com 0,375 mm, ~3 pontos na Zebra de 203 dpi; o Code 39
// apertado em 54 mm ficava com barras de ~1,8 ponto e o leitor nao lia.
const CODE128_PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112"
];

function code128Values(value) {
  const text = String(value || "").trim().replace(/[^\x20-\x7e]/g, "-");
  const values = [];
  let set = "";
  let i = 0;
  while (i < text.length) {
    let run = 0;
    while (i + run < text.length && /\d/.test(text[i + run])) run += 1;
    const useC = run >= 4 && (run >= 6 || i === 0 || i + run === text.length);
    if (useC) {
      if (run % 2 === 1) {
        // digito sobrando vai em B antes do trecho em C
        if (set !== "B") { values.push(set ? 100 : 104); set = "B"; }
        values.push(text.charCodeAt(i) - 32);
        i += 1;
        run -= 1;
      }
      if (set !== "C") { values.push(set ? 99 : 105); set = "C"; }
      for (let end = i + run; i < end; i += 2) values.push(Number(text.slice(i, i + 2)));
      continue;
    }
    if (set !== "B") { values.push(set ? 100 : 104); set = "B"; }
    values.push(text.charCodeAt(i) - 32);
    i += 1;
  }
  if (!values.length) return [];
  const check = values.reduce((sum, item, index) => sum + item * (index || 1), 0) % 103;
  return [...values, check, 106];
}

function code128Svg(value, { moduleMm = 0.375, maxWidthMm = 56, quietModules = 4 } = {}) {
  const values = code128Values(value);
  if (!values.length) return "";
  const height = 40;
  let x = quietModules;
  let bars = "";
  for (const symbol of values) {
    [...CODE128_PATTERNS[symbol]].forEach((part, index) => {
      const width = Number(part);
      if (index % 2 === 0) bars += `<rect x="${x}" y="0" width="${width}" height="${height}" />`;
      x += width;
    });
  }
  x += quietModules;
  const widthMm = Math.min(maxWidthMm, x * moduleMm);
  return `<svg class="label-barcode label-barcode-code128" viewBox="0 0 ${x} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges" style="width:${widthMm.toFixed(2)}mm" data-barcode-value="${escapeHtml(String(value || "").trim())}" role="img" aria-label="Codigo de barras">${bars}</svg>`;
}

function code39BarcodeValue(value) {
  return String(value || "").trim().toUpperCase().replace(/[^0-9A-Z .$/+%-]/g, "-");
}

function ean13Svg(value) {
  const raw = String(value || "").replace(/\D/g, "");
  if (!/^\d{13}$/.test(raw)) return code39Svg(value);
  const leftOdd = {
    0: "0001101",
    1: "0011001",
    2: "0010011",
    3: "0111101",
    4: "0100011",
    5: "0110001",
    6: "0101111",
    7: "0111011",
    8: "0110111",
    9: "0001011"
  };
  const leftEven = {
    0: "0100111",
    1: "0110011",
    2: "0011011",
    3: "0100001",
    4: "0011101",
    5: "0111001",
    6: "0000101",
    7: "0010001",
    8: "0001001",
    9: "0010111"
  };
  const right = {
    0: "1110010",
    1: "1100110",
    2: "1101100",
    3: "1000010",
    4: "1011100",
    5: "1001110",
    6: "1010000",
    7: "1000100",
    8: "1001000",
    9: "1110100"
  };
  const parity = {
    0: "OOOOOO",
    1: "OOEOEE",
    2: "OOEEOE",
    3: "OOEEEO",
    4: "OEOOEE",
    5: "OEEOOE",
    6: "OEEEOO",
    7: "OEOEOE",
    8: "OEOEEO",
    9: "OEEOEO"
  };
  const first = Number(raw[0]);
  const leftDigits = raw.slice(1, 7);
  const rightDigits = raw.slice(7);
  let bits = "101";
  for (let index = 0; index < leftDigits.length; index += 1) {
    const digit = leftDigits[index];
    bits += parity[first][index] === "E" ? leftEven[digit] : leftOdd[digit];
  }
  bits += "01010";
  for (const digit of rightDigits) bits += right[digit];
  bits += "101";

  const barWidth = 2;
  const height = 78;
  const quietZone = 18;
  let x = quietZone;
  const bars = [...bits].map((bit) => {
    const rect = bit === "1" ? `<rect x="${x}" y="0" width="${barWidth}" height="${height}" />` : "";
    x += barWidth;
    return rect;
  }).join("");
  x += quietZone;
  return `<svg class="label-barcode triage-ean-barcode" viewBox="0 0 ${x} ${height}" preserveAspectRatio="xMidYMid meet" data-barcode-value="${escapeHtml(raw)}" role="img" aria-label="Codigo de barras EAN">${bars}</svg>`;
}

async function labelMarkup(product, meta = null) {
  if (labelUsesLargeQr()) return largeQrLabelMarkup(product, meta);
  const priceMarkup = labelPriceMarkup(product);
  const customText = state.labelOptions.includeText ? state.labelOptions.customText.trim() : "";
  const stockLocation = shouldPrintConferenceField("stockLocation") ? String(product.localizacaoEstoque || "").trim() : "";
  const hasCustomText = Boolean(customText);
  const noteText = [stockLocation ? `LOC ${stockLocation}` : "", customText].filter(Boolean).join(" | ");
  const hasNote = Boolean(noteText);
  const footer = labelFooterText(meta);
  const hasMeta = Boolean(footer);
  const hasClubPrice = labelUsesClubPrice();
  const sku = code39BarcodeValue(product.sku);
  return `
    <section class="label-print ${hasNote ? "has-note" : ""} ${hasMeta ? "has-meta" : ""} ${hasClubPrice ? "has-club-price" : ""}">
      <p class="label-desc" style="font-size: ${labelNameFontSize()}px;">${escapeHtml(product.descricao)}</p>
      ${code39Svg(sku)}
      <strong class="label-sku">${escapeHtml(sku)}</strong>
      ${priceMarkup}
      <strong class="label-note">${escapeHtml(noteText)}</strong>
      <span class="label-footer">${escapeHtml(footer)}</span>
    </section>
  `;
}

async function cachedLabelMarkup(product, meta = null) {
  const key = labelMarkupCacheKey(product, meta);
  const cached = labelMarkupCache.get(key);
  if (cached) return cached;

  const pending = labelMarkup(product, meta)
    .then((markup) => {
      labelMarkupCache.set(key, markup);
      trimLabelMarkupCache();
      return markup;
    })
    .catch((error) => {
      labelMarkupCache.delete(key);
      throw error;
    });
  labelMarkupCache.set(key, pending);
  trimLabelMarkupCache();
  return pending;
}

function labelMarkupCacheKey(product = {}, meta = null) {
  return JSON.stringify({
    product: {
      id: product.id || "",
      sku: product.sku || "",
      codigoMl: product.codigoMl || "",
      ean: product.ean || "",
      descricao: product.descricao || "",
      valorUnit: Number(product.valorUnit || 0),
      localizacaoEstoque: product.localizacaoEstoque || ""
    },
    label: {
      largeQr: labelUsesLargeQr(),
      includePrice: Boolean(state.labelOptions.includePrice),
      includeClubPrice: Boolean(state.labelOptions.includeClubPrice),
      includeText: Boolean(state.labelOptions.includeText),
      customText: state.labelOptions.includeText ? String(state.labelOptions.customText || "").trim() : "",
      stockLocation: shouldPrintConferenceField("stockLocation")
    },
    price: normalizePriceDisplaySettings(state.priceDisplaySettings),
    footer: labelFooterText(meta)
  });
}

function trimLabelMarkupCache() {
  while (labelMarkupCache.size > LABEL_MARKUP_CACHE_LIMIT) {
    labelMarkupCache.delete(labelMarkupCache.keys().next().value);
  }
}

function scheduleLabelMarkupWarmup(items = []) {
  const products = [];
  const seen = new Set();
  for (const item of items) {
    const product = item?.product;
    if (!product?.id || seen.has(product.id)) continue;
    seen.add(product.id);
    products.push(product);
  }
  const limit = labelUsesLargeQr() ? 24 : 120;
  const queue = products.slice(0, limit);
  if (!queue.length) return;

  const warmup = () => {
    const meta = labelMeta();
    queue.reduce(
      (chain, product) => chain.then(() => cachedLabelMarkup(product, meta).catch(() => "")),
      Promise.resolve()
    );
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warmup, { timeout: 1200 });
  } else {
    setTimeout(warmup, 80);
  }
}

function labelPriceMarkup(product) {
  if (!state.labelOptions.includePrice) return '<strong class="label-price"></strong>';
  const regularPrice = Number(product.valorUnit || 0);
  const settings = normalizePriceDisplaySettings(state.priceDisplaySettings);
  if (!labelUsesClubPrice(settings)) {
    return `<strong class="label-price">${escapeHtml(money(regularPrice))}</strong>`;
  }
  const clubPrice = roundMoneyValue(regularPrice * (1 - settings.discountPercent / 100));
  return `
    <div class="label-price-club">
      <span class="label-price-caption">${escapeHtml(settings.discountLabel)}</span>
      <strong class="label-price-discount">${escapeHtml(money(clubPrice))}</strong>
      <span class="label-price-caption label-price-caption-regular">${escapeHtml(settings.regularLabel)}</span>
      <span class="label-price-regular">${escapeHtml(money(regularPrice))}</span>
    </div>
  `;
}

function labelUsesClubPrice(settings = normalizePriceDisplaySettings(state.priceDisplaySettings)) {
  return Boolean(state.labelOptions.includePrice && settings.enabled && state.labelOptions.includeClubPrice);
}

function roundMoneyValue(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function operatorLotDetailMarkup() {
  return `
    <section class="empty-lot-start">
      <div>
        <span class="muted">Conferencia</span>
        <h2>Selecione um lote</h2>
        <p>Use os lotes liberados pelo usuario principal para conferir os Pallets.</p>
      </div>
    </section>
  `;
}

function labelMeta(createdAt = new Date().toISOString()) {
  if (!state.user?.operatorCode) return null;
  return {
    operatorCode: state.user.operatorCode,
    createdAt
  };
}

function labelFooterText(meta) {
  if (!meta?.operatorCode || !meta.createdAt) return "";
  return `${meta.operatorCode} ${formatLabelDateTime(meta.createdAt)}`;
}

function formatLabelDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

async function printCurrentLabel() {
  if (!$("#labelPreview")?.innerHTML || $("#labelModal").classList.contains("hidden")) return;
  const isLargeQrLabel = currentLabelUsesLargeQr();
  cleanupLabelPrintRoot();
  const printRoot = document.createElement("div");
  printRoot.id = "labelPrintRoot";
  printRoot.innerHTML = currentLabelPreviewPrintMarkup();
  document.body.appendChild(printRoot);
  document.body.classList.add("printing-label");
  document.body.classList.toggle("printing-large-qr-label", isLargeQrLabel);
  document.documentElement.classList.toggle("printing-large-qr-label", isLargeQrLabel);
  if (isLargeQrLabel) appendLargeQrPrintStyle();
  measurePrintableLabelRoot(printRoot, () => fitLabelDescriptions(printRoot));
  await waitForPrintableImages(printRoot);
  window.print();
  labelPrintFallbackTimer = setTimeout(finishLabelPrint, LABEL_PRINT_FALLBACK_MS);
}

function measurePrintableLabelRoot(printRoot, callback) {
  const previous = {
    display: printRoot.style.display,
    left: printRoot.style.left,
    position: printRoot.style.position,
    top: printRoot.style.top,
    visibility: printRoot.style.visibility
  };
  printRoot.style.display = "block";
  printRoot.style.left = "-10000px";
  printRoot.style.position = "absolute";
  printRoot.style.top = "0";
  printRoot.style.visibility = "hidden";
  try {
    callback();
  } finally {
    printRoot.style.display = previous.display;
    printRoot.style.left = previous.left;
    printRoot.style.position = previous.position;
    printRoot.style.top = previous.top;
    printRoot.style.visibility = previous.visibility;
  }
}

function waitForPrintableImages(root, timeoutMs = 1500) {
  const images = [...root.querySelectorAll("img")].filter((image) => !image.complete);
  if (!images.length) return Promise.resolve();
  const loaded = Promise.all(images.map((image) => new Promise((resolve) => {
    image.addEventListener("load", resolve, { once: true });
    image.addEventListener("error", resolve, { once: true });
  })));
  const timeout = new Promise((resolve) => setTimeout(resolve, timeoutMs));
  return Promise.race([loaded, timeout]);
}

function currentLabelUsesLargeQr() {
  return Boolean(state.labelLargeQr || $("#labelPreview .label-print-large-qr"));
}

function appendLargeQrPrintStyle() {
  const style = document.createElement("style");
  style.id = "labelPrintPageStyle";
  style.textContent = "@media print { @page { margin: 0; size: 100mm 150mm; } }";
  document.head.appendChild(style);
}

function appendTriageCompletePrintStyle() {
  const style = document.createElement("style");
  style.id = "triageLabelPrintPageStyle";
  style.textContent = "@media print { @page { margin: 0; size: 100mm 150mm; } }";
  document.head.appendChild(style);
}

function currentLabelPreviewPrintMarkup() {
  const printMarkup = $("#labelPreview").innerHTML;
  return Array.from({ length: state.labelQuantity }, () => printMarkup).join("");
}

function bindPrintCloseFallback() {
  const printMedia = window.matchMedia?.("print");
  if (!printMedia) return;

  const handleChange = (event) => {
    if (!event.matches) {
      finishLabelPrint();
      finishTriageLabelPrint();
    }
  };

  if (printMedia.addEventListener) {
    printMedia.addEventListener("change", handleChange);
  } else if (printMedia.addListener) {
    printMedia.addListener(handleChange);
  }
}

function finishLabelPrint() {
  const wasPrintingLabel = Boolean($("#labelPrintRoot")) || document.body.classList.contains("printing-label");
  cleanupLabelPrintRoot();
  if (wasPrintingLabel) hideLabelPreview();
}

function cleanupLabelPrintRoot() {
  if (labelPrintFallbackTimer) {
    clearTimeout(labelPrintFallbackTimer);
    labelPrintFallbackTimer = null;
  }
  document.body.classList.remove("printing-label");
  document.body.classList.remove("printing-large-qr-label");
  document.documentElement.classList.remove("printing-large-qr-label");
  $("#labelPrintPageStyle")?.remove();
  $("#labelPrintRoot")?.remove();
}

function finishTriageLabelPrint() {
  if (triageLabelPrintFallbackTimer) {
    clearTimeout(triageLabelPrintFallbackTimer);
    triageLabelPrintFallbackTimer = null;
  }
  document.body.classList.remove("printing-triage-label", "printing-triage-label-complete");
  document.documentElement.classList.remove("printing-triage-label-complete");
  $("#triageLabelPrintPageStyle")?.remove();
  $("#triageLabelPrintable")?.classList.remove("triage-label-mode-complete");
}

function hideLabelPreview() {
  $("#labelModal").classList.add("hidden");
  $("#labelPreview").innerHTML = "";
  $("#labelFontControls")?.classList.add("hidden");
  state.labelProduct = null;
  state.labelMeta = null;
  state.labelPrintMarkup = "";
  state.labelLargeQr = false;
  state.labelQuantity = 1;
  $("#labelPrintButton").textContent = "Imprimir etiqueta";
  const returnFocusSelectors = state.labelReturnFocusSelectors;
  state.labelReturnFocusSelectors = null;
  scheduleScanInputFocus(returnFocusSelectors);
}

function scheduleScanInputFocus(preferredSelectors = null) {
  schedulePrimaryInputFocus(preferredSelectors || ["#scanInput", "#diverseScanForm input[name='codigoMl']"]);
}

function currentLabelReturnFocusSelectors() {
  const active = document.activeElement;
  if (active?.id === "scanInput") return ["#scanInput"];
  if (active?.matches?.("#diverseScanForm input[name='codigoMl']")) return ["#diverseScanForm input[name='codigoMl']"];
  if (active?.matches?.("#searchForm input[name='codigoMl']")) return ["#searchForm input[name='codigoMl']"];
  return ["#scanInput", "#diverseScanForm input[name='codigoMl']", "#searchForm input[name='codigoMl']"];
}

function schedulePrimaryInputFocus(preferredSelectors) {
  [0, 50, 150, 300, 600].forEach((delay) => {
    setTimeout(() => focusPrimaryInput(preferredSelectors), delay);
  });
}

function focusScanInput() {
  focusPrimaryInput(["#scanInput", "#diverseScanForm input[name='codigoMl']"]);
}

function focusPrimaryInput(preferredSelectors) {
  const selectors = [
    ...(Array.isArray(preferredSelectors) ? preferredSelectors : preferredSelectors ? [preferredSelectors] : []),
    ...primaryInputSelectors()
  ];
  const input = selectors.map((selector) => $(selector)).find(isFocusableInput);
  if (!input) return;

  const visibleModal = [...document.querySelectorAll(".label-modal:not(.hidden)")].find(isElementVisible);
  if (visibleModal && !visibleModal.contains(input)) return;

  window.focus();
  input.focus({ preventScroll: true });
}

function primaryInputSelectors() {
  return [
    "#manualProductModal:not(.hidden) #manualProductDescription",
    "#productEditModal:not(.hidden) #productEditDescription",
    "#productSplitModal:not(.hidden) #productSplitDescription",
    "#decisionModal:not(.hidden) .decision-fields label:not(.hidden) input",
    "#scanInput",
    "[data-class-scan] input[name='code']:not(:disabled)",
    "#diverseScanForm input[name='codigoMl']:not(:disabled)",
    "#rzSearchInput",
    "#searchTab:not(.hidden) #searchForm input[name='codigoMl']",
    "#triageTab:not(.hidden) #triageCreateForm input[name='sku']",
    "#transferScanInput",
    "#transferLotForm input[name='descricao']",
    "#loginForm input[name='email']",
    "#adminUsersTab:not(.hidden) #adminUserSearch",
    "#adminCatalogTab:not(.hidden) [data-catalog-request-filters] input[name='q']",
    "#uploadForm input[name='file']"
  ];
}

function isFocusableInput(element) {
  if (!element || element.disabled || element.readOnly) return false;
  return isElementVisible(element);
}

function isElementVisible(element) {
  return Boolean(element && !element.closest(".hidden") && element.getClientRects().length);
}

function labelTextControls() {
  return `
    <div id="customTextRow" class="custom-text-row ${state.labelOptions.includeText ? "" : "hidden"}">
      <label>Texto que sera impresso abaixo do preco
        <input id="customTextInput" maxlength="48" value="${escapeHtml(state.labelOptions.customText)}" placeholder="Ex: CONFERIDO - SEM TROCA" />
      </label>
      <strong>Ativo para as proximas etiquetas</strong>
    </div>
  `;
}

function metric(label, value, detail = "") {
  return `<div class="metric"><span>${label}</span><strong>${value}</strong>${detail ? `<em>${escapeHtml(detail)}</em>` : ""}</div>`;
}

function balanceMetric(missing, excess) {
  const missingQty = Number(missing || 0);
  const excessQty = Number(excess || 0);
  const balance = missingQty - excessQty;
  const detail = `${missingQty} faltantes - ${excessQty} excedentes`;
  if (balance > 0) return { label: "Saldo a conferir", value: balance, detail };
  if (balance < 0) return { label: "Saldo excedente", value: Math.abs(balance), detail };
  return { label: "Saldo líquido", value: 0, detail };
}

function lotValueSummary(lot) {
  const progress = lot?.progress || {};
  const rzs = Array.isArray(lot?.rzs) ? lot.rzs : [];
  const checkedValue = Number(progress.checkedValue || 0);
  const missingValue = rzs.reduce((sum, rz) => sum + Number(rz.missingValue || 0), 0);
  const progressExcessValue = Number(progress.excessValue);
  const excessValue = Number.isFinite(progressExcessValue)
    ? progressExcessValue
    : rzs.reduce((sum, rz) => sum + Number(rz.excessValue || 0), 0);
  const progressCheckedPlusExcessValue = Number(progress.checkedPlusExcessValue);
  const checkedPlusExcessValue = Number.isFinite(progressCheckedPlusExcessValue)
    ? progressCheckedPlusExcessValue
    : checkedValue + excessValue;
  return {
    missingValue,
    excessValue,
    checkedPlusExcessValue
  };
}

function progressMetric(label, percent, detail) {
  const safePercent = Math.max(0, Math.min(100, Number(percent || 0)));
  return `
    <div class="metric progress-metric">
      <span>${label}</span>
      <strong>${safePercent.toLocaleString("pt-BR")}%</strong>
      <div class="progress-bar"><i style="width: ${safePercent}%"></i></div>
      <em>${escapeHtml(detail)}</em>
    </div>
  `;
}

function previewRzRow(rz) {
  const status = rz.missing === 0 && rz.excess === 0 && rz.checked > 0 ? "OK" : rz.checked > 0 ? "Parcial" : "Pendente";
  const balance = balanceMetric(rz.missing, rz.excess);
  const valueCell = canViewLotValues() ? `<span><small>Venda conf.</small>${money(rz.checkedValue)}</span>` : "";
  return `
    <article class="preview-rz-row">
      <strong>${escapeHtml(rz.codigoRz)}</strong>
      <span><small>Status</small>${escapeHtml(status)}</span>
      <span><small>Conferido</small>${rz.checked}/${rz.expected}</span>
      <span><small>Faltante</small>${rz.missing}</span>
      <span><small>Excedente</small>${rz.excess}</span>
      <span><small>${escapeHtml(balance.label)}</small>${balance.value}</span>
      ${valueCell}
    </article>
  `;
}

function rzCard(rz, { canScan = true } = {}) {
  const balance = balanceMetric(rz.missing, rz.excess);
  const title = canViewLotValues()
    ? `Itens ${rz.expected} · Conferido ${rz.checked} · Venda total ${money(rz.expectedValue)} · Venda conferida ${money(rz.checkedValue)} · Faltante ${rz.missing} · Excedente ${rz.excess}`
    : `Itens ${rz.expected} · Conferido ${rz.checked} · Faltante ${rz.missing} · Excedente ${rz.excess}`;
  const valueCells = canViewLotValues()
    ? `<span>Venda total</span><strong>${money(rz.expectedValue)}</strong><span>Venda conf.</span><strong>${money(rz.checkedValue)}</strong>`
    : "";
  return `
    <article class="rz-card" data-rz="${escapeHtml(rz.codigoRz)}" title="${escapeHtml(title)}">
      <strong>${escapeHtml(rz.codigoRz)}</strong>
      <div class="rz-card-details">
        ${rz.classCounts ? Object.entries(rz.classCounts.bySource || { A: rz.classCounts.A, B: rz.classCounts.B }).map(([source, count]) => `<span>Origem ${escapeHtml(source)}</span><strong>${count}</strong>`).join("") : ""}
        <span>Itens</span><strong>${rz.expected}</strong>
        <span>Conferido</span><strong>${rz.checked}</strong>
        ${valueCells}
        <span>Faltante</span><strong>${rz.missing}</strong>
        <span>Excedente</span><strong>${rz.excess}</strong>
        <span>${escapeHtml(balance.label)}</span><strong>${balance.value}</strong>
      </div>
      <div class="rz-card-actions">
        ${canScan ? `<button type="button" data-scan-rz="${escapeHtml(rz.codigoRz)}">Iniciar bipagem</button>` : ""}
        <button type="button" class="ghost" data-pallet-rz="${escapeHtml(rz.codigoRz)}">Exibir Pallet</button>
      </div>
    </article>
  `;
}

function itemRow(item) {
  const product = item.product || {};
  const badge = item.tipoItem === "excedente_externo" ? '<span class="badge excess">excedente externo</span>' : `<span class="badge">${escapeHtml(item.tipoItem)}</span>`;
  const scanCode = product.codigoMl || product.sku || "";
  const blingAlert = productBlingAlertMarkup(product);
  const transferRefs = transferLotsForProductMarkup(product);
  const deleteButton =
    item.tipoItem === "excedente_externo"
      ? `<button type="button" class="danger ghost icon-button" data-delete-external-excess="${escapeHtml(product.codigoMl || "")}" title="Excluir excedente no Bling" aria-label="Excluir excedente no Bling">${trashIcon()}</button>`
      : `<button type="button" class="danger ghost icon-button" data-delete-rz-item="${escapeHtml(item.id || "")}" title="Excluir da bipagem" aria-label="Excluir da bipagem">${trashIcon()}</button>`;
  return `
    <article class="item-row">
      <strong>${escapeHtml(product.sku || "")}</strong>
      <span class="item-description">${escapeHtml(product.descricao || "")}${blingAlert}${transferRefs}</span>
      <span class="code-cell"><small>Codigo ML</small><strong>${escapeHtml(product.codigoMl || "")}</strong></span>
      <span class="quantity-stepper scan-quantity-stepper">
        <button type="button" class="danger ghost quantity-button" data-decrement-ml="${escapeHtml(scanCode)}" ${item.qtdConferida > 0 ? "" : "disabled"} aria-label="Diminuir quantidade">-</button>
        <span class="scan-quantity-label"><small>Bipado / esperado</small><strong>${item.qtdConferida}/${item.qtdEsperada}</strong></span>
        <button type="button" class="ghost quantity-button" data-add-ml="${escapeHtml(scanCode)}" data-add-item-id="${escapeHtml(item.id || "")}" aria-label="Aumentar quantidade">+</button>
      </span>
      ${badge}
      <span class="item-actions">
        <button type="button" class="ghost icon-button" data-edit-product="${escapeHtml(product.id || "")}" title="Editar" aria-label="Editar">${editIcon()}</button>
        ${deleteButton}
        <button type="button" class="ghost" data-split-product="${escapeHtml(product.id || "")}">Desmembrar</button>
        <button type="button" data-print-product="${escapeHtml(product.id || "")}">Reimprimir</button>
      </span>
    </article>
  `;
}

function scanItemsTable(items) {
  if (!items.length) return '<p class="muted">Nenhum produto neste Pallet.</p>';
  const costHeader = canViewCost() ? '<span class="diverse-cost-cell">Custo</span>' : "";
  const saleHeader = canViewSalePrice() ? '<span class="diverse-sale-cell">Venda</span>' : "";
  return `
    <div class="diverse-table scan-table">
      <div class="diverse-row scan-row diverse-row-head">
        <span class="diverse-remessa-cell">Pallet</span>
        <span class="diverse-sku-cell">SKU</span>
        <span class="diverse-code-cell">Codigo</span>
        <span class="diverse-product-cell">Produto</span>
        <span class="diverse-operator-cell">Status</span>
        <span class="diverse-quantity-cell">Qtd</span>
        ${saleHeader}
        ${costHeader}
        <span class="diverse-actions-cell">Acoes</span>
      </div>
      ${items.map(scanItemTableRow).join("")}
    </div>
  `;
}

function labelNameFontControlsMarkup() {
  return `
    <div class="label-font-controls inline-label-font-controls">
      <span>Fonte nome em uso</span>
      <button type="button" class="ghost" data-label-name-font-delta="${-LABEL_NAME_FONT_STEP}" aria-label="Diminuir fonte do nome">-</button>
      <output data-label-name-font-value>${labelNameFontSize()}px</output>
      <button type="button" class="ghost" data-label-name-font-delta="${LABEL_NAME_FONT_STEP}" aria-label="Aumentar fonte do nome">+</button>
    </div>
  `;
}

function scanItemTableRow(item) {
  const product = item.product || {};
  const scanCode = product.codigoMl || product.sku || "";
  const typeLabel = item.tipoItem === "excedente_externo" ? "excedente externo" : item.tipoItem;
  const blingAlert = productBlingAlertMarkup(product);
  const transferRefs = transferLotsForProductMarkup(product);
  const saleCell = canViewSalePrice() ? `<span class="diverse-sale-cell" data-label="Venda">${money(product.valorUnit)}</span>` : "";
  const deleteButton =
    item.tipoItem === "excedente_externo"
      ? `<button type="button" class="danger ghost icon-button" data-delete-external-excess="${escapeHtml(product.codigoMl || "")}" title="Excluir excedente no Bling" aria-label="Excluir excedente no Bling">${trashIcon()}</button>`
      : `<button type="button" class="danger ghost icon-button" data-delete-rz-item="${escapeHtml(item.id || "")}" title="Excluir da bipagem" aria-label="Excluir da bipagem">${trashIcon()}</button>`;
  return `
    <article class="diverse-row scan-row">
      <span class="diverse-remessa-cell" data-label="Pallet">${escapeHtml(item.codigoRz || "")}</span>
      <strong class="diverse-sku-cell" data-label="SKU">${escapeHtml(product.sku || "")}</strong>
      <span class="diverse-code-cell" data-label="Codigo">${escapeHtml(product.codigoMl || "")}</span>
      <span class="diverse-product-cell" data-label="Produto">${escapeHtml(product.descricao || "")}${blingAlert}${transferRefs}</span>
      <span class="diverse-operator-cell" data-label="Status">${escapeHtml(typeLabel || "")}</span>
      <span class="quantity-stepper diverse-quantity-cell scan-quantity-stepper" data-label="Qtd">
        <button type="button" class="danger ghost quantity-button" data-decrement-ml="${escapeHtml(scanCode)}" ${item.qtdConferida > 0 ? "" : "disabled"} aria-label="Diminuir quantidade">-</button>
        <span class="scan-quantity-label"><strong>${item.qtdConferida}/${item.qtdEsperada}</strong></span>
        <button type="button" class="ghost quantity-button" data-add-ml="${escapeHtml(scanCode)}" data-add-item-id="${escapeHtml(item.id || "")}" aria-label="Aumentar quantidade">+</button>
      </span>
      ${saleCell}
      ${canViewCost() ? `<span class="diverse-cost-cell" data-label="Custo">${money(product.precoCusto)}</span>` : ""}
      <span class="diverse-row-actions diverse-actions-cell" data-label="Acoes">
        <button type="button" class="ghost icon-button" data-edit-product="${escapeHtml(product.id || "")}" title="Editar" aria-label="Editar">${editIcon()}</button>
        <button type="button" class="ghost icon-button" data-split-product="${escapeHtml(product.id || "")}" title="Desmembrar" aria-label="Desmembrar">${splitIcon()}</button>
        <button type="button" class="icon-button" data-print-product="${escapeHtml(product.id || "")}" title="Reimprimir" aria-label="Reimprimir">${printIcon()}</button>
        ${deleteButton}
      </span>
    </article>
  `;
}

function trashIcon() {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 6h18"></path>
      <path d="M8 6V4h8v2"></path>
      <path d="M19 6l-1 14H6L5 6"></path>
      <path d="M10 11v5"></path>
      <path d="M14 11v5"></path>
    </svg>
  `;
}

function editIcon() {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 20h9"></path>
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"></path>
    </svg>
  `;
}

function splitIcon() {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M10 10 10 4a6 6 0 0 0-6 6z"></path>
      <path d="M14 10 20 10a6 6 0 0 0-6-6z"></path>
      <path d="M14 14 14 20a6 6 0 0 0 6-6z"></path>
      <path d="M10 14 4 14a6 6 0 0 0 6 6z"></path>
    </svg>
  `;
}

function printIcon() {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 9V3h12v6"></path>
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
      <path d="M6 14h12v7H6z"></path>
    </svg>
  `;
}

function diverseItemsTable(lot) {
  const activeRz = state.selectedDiverseRz || "";
  const scanView = isNoSheetScanPanelMounted();
  const items = (lot.items || []).filter((item) => {
    if (!isDiversePanelItem(item)) return false;
    return !scanView || !activeRz || item.codigoRz === activeRz;
  });
  if (!items.length) {
    return activeRz
      ? `<p class="muted">Nenhum codigo bipado no Pallet ${escapeHtml(activeRz)} ainda.</p>`
      : '<p class="muted">Nenhum codigo bipado neste lote ainda.</p>';
  }
  const sortedItems = [...items].sort((a, b) => {
    const activeRankA = a.codigoRz === activeRz ? 0 : 1;
    const activeRankB = b.codigoRz === activeRz ? 0 : 1;
    if (activeRankA !== activeRankB) return activeRankA - activeRankB;

    const byRz = String(a.codigoRz || "").localeCompare(String(b.codigoRz || ""));
    if (byRz) return byRz;
    const byCreated = String(itemCreatedAt(b)).localeCompare(String(itemCreatedAt(a)));
    if (byCreated) return byCreated;
    return String(a.product?.sku || "").localeCompare(String(b.product?.sku || ""));
  });
  const costHeader = canViewCost() ? '<span class="diverse-cost-cell">Custo</span>' : "";
  const saleHeader = canViewSalePrice() ? '<span class="diverse-sale-cell">Venda</span>' : "";

  return `
    <div class="diverse-table">
      <div class="diverse-row diverse-row-head">
        <span class="diverse-remessa-cell">Pallet</span>
        <span class="diverse-sku-cell">SKU</span>
        <span class="diverse-code-cell">Codigo</span>
        <span class="diverse-product-cell">Produto</span>
        <span class="diverse-operator-cell">Operador</span>
        <span class="diverse-quantity-cell">Qtd</span>
        ${saleHeader}
        ${costHeader}
        <span class="diverse-actions-cell">Acoes</span>
      </div>
      ${sortedItems.map((item, index) => diverseItemRow(item, sortedItems[index - 1]?.codigoRz !== item.codigoRz)).join("")}
    </div>
  `;
}

function isNoSheetItem(item) {
  return item.tipoItem === "entrada_diversos" || item.tipoItem === "lote_sem_planilha" || item.tipoItem === "lote_sem_planilha_manual";
}

function isDiversePanelItem(item) {
  return isNoSheetItem(item) || item.tipoItem === "excedente_externo";
}

function itemCreatedAt(item) {
  return item?.product?.createdAt || item?.createdAt || "";
}

function diverseItemRow(item, startsRz = false) {
  const product = item.product || {};
  const expectedQuantity = Number(item.qtdEsperada || 0);
  const checkedQuantity = Number(item.qtdConferida || 0);
  const isExternalExcess = item.tipoItem === "excedente_externo";
  const canDecrementQuantity = checkedQuantity > 0;
  const itemTypeLabel = isExternalExcess ? "excedente externo" : item.tipoItem || "";
  const code = product.codigoMl || product.sku || "";
  const blingAlert = productBlingAlertMarkup(product);
  const externalExcessData = isExternalExcess ? ' data-diverse-external-excess="true"' : "";
  const saleCell = canViewSalePrice() ? `<span class="diverse-sale-cell" data-label="Venda">${money(product.valorUnit)}</span>` : "";
  const quantityCell = `
        <button type="button" class="danger ghost quantity-button" data-diverse-decrement-ml="${escapeHtml(code)}" data-diverse-rz="${escapeHtml(item.codigoRz || "")}"${externalExcessData} ${canDecrementQuantity ? "" : "disabled"} aria-label="Diminuir quantidade">-</button>
        <strong>${checkedQuantity}/${expectedQuantity}</strong>
        <button type="button" class="ghost quantity-button" data-diverse-add-ml="${escapeHtml(code)}" data-diverse-rz="${escapeHtml(item.codigoRz || "")}" aria-label="Conferir mais uma unidade">+</button>
      `;
  return `
    ${startsRz ? `<div class="diverse-rz-divider">Pallet ${escapeHtml(item.codigoRz || "")}</div>` : ""}
    <article class="diverse-row">
      <span class="diverse-remessa-cell" data-label="Pallet">${escapeHtml(item.codigoRz || "")}</span>
      <strong class="diverse-sku-cell" data-label="SKU">${escapeHtml(product.sku || "")}</strong>
      <span class="diverse-code-cell" data-label="Codigo">${escapeHtml(product.codigoMl || "")}</span>
      <span class="diverse-product-cell" data-label="Produto">${escapeHtml(product.descricao || "")}${blingAlert}</span>
      <span class="diverse-operator-cell" data-label="Operador">${escapeHtml(productOperatorLabel(product))}</span>
      <span class="quantity-stepper diverse-quantity-cell" data-label="Qtd">
        ${quantityCell}
      </span>
      ${saleCell}
      ${canViewCost() ? `<span class="diverse-cost-cell" data-label="Custo">${money(product.precoCusto)}</span>` : ""}
      <span class="diverse-row-actions diverse-actions-cell" data-label="Acoes">
        ${isExternalExcess ? `<span class="badge excess">${escapeHtml(itemTypeLabel)}</span>` : ""}
        <button type="button" class="ghost icon-button" data-diverse-edit="${escapeHtml(product.id || "")}" title="Editar" aria-label="Editar">${editIcon()}</button>
        <button type="button" class="ghost icon-button" data-diverse-split="${escapeHtml(product.id || "")}" title="Desmembrar" aria-label="Desmembrar">${splitIcon()}</button>
        <button type="button" class="icon-button" data-diverse-label="${escapeHtml(product.id || "")}" title="Reimprimir" aria-label="Reimprimir">${printIcon()}</button>
        <button type="button" class="danger ghost icon-button" data-diverse-delete="${escapeHtml(product.id || "")}" title="Excluir do Etiquefacil e Bling" aria-label="Excluir do Etiquefacil e Bling">${trashIcon()}</button>
      </span>
    </article>
  `;
}

function productBlingAlertMarkup(product = {}) {
  if (!product.blingAlertMessage || product.blingAlertDismissed) return "";
  const isQueueAlert = BLING_QUEUE_ALERT_PATTERN.test(product.blingAlertMessage);
  const title = "Aceitar cadastro sem este dado";
  return `
    <span class="bling-alert-inline">
      <span>${escapeHtml(product.blingAlertMessage)}</span>
      ${isQueueAlert ? "" : `<button type="button" class="ghost icon-button bling-alert-dismiss" data-dismiss-bling-alert="${escapeHtml(product.id || "")}" title="${title}" aria-label="${title}">X</button>`}
    </span>
  `;
}

async function largeQrLabelMarkup(product, meta = null) {
  const customText = state.labelOptions.includeText ? state.labelOptions.customText.trim() : "";
  const stockLocation = shouldPrintConferenceField("stockLocation") ? String(product.localizacaoEstoque || "").trim() : "";
  const qrValue = labelQrValue(product);
  const qrDataUrl = await labelQrDataUrl(qrValue);
  return `
    <section class="label-print label-print-large-qr ${state.labelOptions.includePrice ? "has-price" : ""} ${customText ? "has-note" : ""}">
      <strong class="label-large-brand">ETIQUEFACIL</strong>
      <p class="label-desc-large">${escapeHtml(product.descricao)}</p>
      <img class="label-qr" src="${escapeHtml(qrDataUrl)}" alt="QR Code" />
      <span class="label-large-scan">Escaneie o QR Code</span>
      <strong class="label-sku-large">${escapeHtml(qrValue)}</strong>
      ${largeQrLabelDetails(product, stockLocation, customText)}
    </section>
  `;
}

function largeQrLabelDetails(product, stockLocation, customText) {
  const location = stockLocation ? `<div><span>Localizacao</span><strong>${escapeHtml(stockLocation)}</strong></div>` : "";
  const price = state.labelOptions.includePrice ? `<div class="label-large-price-row"><span>Preco</span><strong>${escapeHtml(money(product.valorUnit || 0))}</strong></div>` : "";
  const note = customText ? `<div><span>Obs.</span><strong>${escapeHtml(customText)}</strong></div>` : "";
  return `
    <div class="label-large-details">
      <div><span>Codigo ML</span><strong>${escapeHtml(product.codigoMl || "-")}</strong></div>
      ${location}
      ${price}
      ${note}
    </div>
  `;
}

function labelQrValue(product) {
  return code39BarcodeValue(product.sku || product.codigoMl || product.ean || "");
}

async function labelQrDataUrl(value) {
  const response = await api("/api/labels/qr", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value })
  });
  return response.dataUrl;
}

function productOperatorLabel(product) {
  const user = product.operatorUser || product.createdByUser || null;
  if (!user) return "-";
  const name = String(user.name || "").trim();
  const email = String(user.email || "").trim();
  if (user.operatorCode) return `${name || email || "Operador"} #${user.operatorCode}`;
  return name || email || "-";
}

function palletItemStats(item) {
  const product = item.product || {};
  const expected = Number(item.qtdEsperada || 0);
  const checked = Number(item.qtdConferida || 0);
  const missing = Math.max(0, expected - checked);
  const excess = item.tipoItem === "excedente_externo" ? checked : Math.max(0, checked - expected);
  const value = Number(product.valorUnit || 0);
  const status = missing === 0 && excess === 0 ? "ok" : checked > 0 ? "partial" : "pending";
  return { checked, excess, expected, missing, status, totalValue: value * expected, unitValue: value };
}

function palletVisibleItems(items) {
  const filter = state.palletListOptions.filter || "all";
  const sort = state.palletListOptions.sort || "default";
  return items
    .filter((item) => {
      const stats = palletItemStats(item);
      if (filter === "divergence") return stats.missing > 0 || stats.excess > 0;
      if (filter === "missing") return stats.missing > 0;
      if (filter === "excess") return stats.excess > 0;
      if (filter === "checked") return stats.status === "ok";
      if (filter === "partial") return stats.status === "partial";
      if (filter === "pending") return stats.status === "pending";
      if (filter === "not_checked") return stats.status !== "ok";
      return true;
    })
    .sort((a, b) => {
      const aStats = palletItemStats(a);
      const bStats = palletItemStats(b);
      if (sort === "unit_value_desc") return bStats.unitValue - aStats.unitValue;
      if (sort === "total_value_desc") return bStats.totalValue - aStats.totalValue;
      if (sort === "expected_desc") return bStats.expected - aStats.expected;
      if (sort === "missing_desc") return bStats.missing - aStats.missing;
      if (sort === "excess_desc") return bStats.excess - aStats.excess;
      if (sort === "status") return palletStatusWeight(aStats.status) - palletStatusWeight(bStats.status);
      return 0;
    });
}

function palletStatusWeight(status) {
  if (status === "pending") return 0;
  if (status === "partial") return 1;
  return 2;
}

function palletSelectOption(value, label, selected) {
  return `<option value="${escapeHtml(value)}" ${selected === value ? "selected" : ""}>${escapeHtml(label)}</option>`;
}

function palletSortOptionsMarkup() {
  const selected = state.palletListOptions.sort || "default";
  return [
    ["default", "Planilha"],
    ["unit_value_desc", "Maior preco"],
    ["total_value_desc", "Maior valor total"],
    ["expected_desc", "Maior quantidade"],
    ["missing_desc", "Mais faltantes"],
    ["excess_desc", "Mais excedentes"],
    ["status", "Pendente > parcial > OK"]
  ].map(([value, label]) => palletSelectOption(value, label, selected)).join("");
}

function palletFilterOptionsMarkup() {
  const selected = state.palletListOptions.filter || "all";
  return [
    ["all", "Todos"],
    ["divergence", "Com divergencia"],
    ["missing", "Faltantes"],
    ["excess", "Excedentes"],
    ["not_checked", "Nao conferidos"],
    ["partial", "Parciais"],
    ["pending", "Pendentes"],
    ["checked", "OK"]
  ].map(([value, label]) => palletSelectOption(value, label, selected)).join("");
}

function palletRow(item) {
  const product = item.product || {};
  const stats = palletItemStats(item);
  const rowStatus = stats.status === "ok" ? "OK" : stats.status === "partial" ? "Parcial" : "Pendente";
  const blingAlert = productBlingAlertMarkup(product);
  const costDetail = canViewCost() ? `<small>Custo ${money(product.precoCusto)} · Estoque ${product.qtdTotal || 0}</small>` : `<small>Estoque ${product.qtdTotal || 0}</small>`;
  const valueCell = canViewSalePrice() ? `<span>${money(stats.unitValue)}${["operator", "account_admin"].includes(state.user?.role) ? "" : `<small>Total ${money(stats.totalValue)}</small>`}${costDetail}</span>` : "";
  return `
    <article class="pallet-row">
      <span><strong>${escapeHtml(product.sku || "")}</strong><small>Codigo ML: ${escapeHtml(product.codigoMl || "")}</small></span>
      <span>${escapeHtml(product.descricao || "")}<small>${escapeHtml(item.tipoItem || "")} ${escapeHtml(item.condicaoGrade || "")}</small><small>${escapeHtml(product.origem || "")} · ${escapeHtml(product.categoria || "")} / ${escapeHtml(product.subcategoria || "")}</small></span>
      <span>${escapeHtml(item.enderecoWms || "-")}</span>
      <span>Esp. ${stats.expected}<small>Conf. ${stats.checked} · Falt. ${stats.missing} · Exc. ${stats.excess}</small></span>
      ${valueCell}
      <span class="pallet-row-actions"><span class="badge">${rowStatus}</span><button type="button" class="ghost" data-pallet-split="${escapeHtml(product.id || "")}">Desmembrar</button><button type="button" data-print-product="${escapeHtml(product.id || "")}">Reimprimir</button></span>
    </article>
  `;
}

async function loadTriageItems(selectCode = null) {
  if (!state.user?.triageAccess) return;
  try {
    const params = new URLSearchParams();
    if (state.triageFilters?.lotId) params.set("lotId", state.triageFilters.lotId);
    const response = await api(`/api/triage/items${params.toString() ? `?${params.toString()}` : ""}`);
    state.triageItems = response.items || [];
    renderTriageItems();
    refreshTriageStatsIfVisible();
    if (selectCode) await selectTriageItem(selectCode, { push: false });
  } catch (error) {
    $("#triageMessage").textContent = error.message;
  }
}

async function loadTriageStats() {
  if (!canViewTriageStats()) return;
  const panel = $("#profileTriageStatsPanel");
  if (!panel) return;
  panel.innerHTML = '<p class="muted">Carregando estatisticas...</p>';
  try {
    if (!state.triageStatsFilter) state.triageStatsFilter = defaultTriageStatsFilter();
    if (!state.lots.length) {
      const lotsResponse = await api("/api/lots");
      state.lots = lotsResponse.lots || [];
    }
    const params = triageStatsQueryParams(normalizeTriageStatsFilter(state.triageStatsFilter));
    const response = await api(`/api/triage/stats?${params.toString()}`);
    state.triageStats = response.stats || null;
    renderTriageStats();
    // Se havia uma lista aberta, recarrega com o filtro novo.
    loadTriageStatsDrill();
  } catch (error) {
    panel.innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
  }
}

function refreshTriageStatsIfVisible() {
  if (state.profileSection === "triageStats") loadTriageStats();
}

function renderTriageStats() {
  const panel = $("#profileTriageStatsPanel");
  const stats = state.triageStats;
  if (!panel || !stats) return;
  const mainDestination = stats.mainDestination
    ? `${escapeHtml(destinationLabel(stats.mainDestination.destination))} (${stats.mainDestination.total})`
    : "Sem destino";
  const filter = normalizeTriageStatsFilter(state.triageStatsFilter || defaultTriageStatsFilter());
  const averageValue = stats.total ? Number(stats.totalValue || 0) / stats.total : 0;
  const averageCost = stats.total ? Number(stats.totalCost || 0) / stats.total : 0;
  const diagnosedPercent = stats.total ? Math.round((Number(stats.diagnosedTotal || 0) / stats.total) * 100) : 0;
  const costSummary = canViewCost() ? `<small>Preco de venda Bling. Custo: ${money(stats.totalCost || 0)}</small>` : '<small>Preco de venda Bling.</small>';
  const averageCostMetric = canViewCost() ? `<button type="button" class="metric triage-stats-link-card" data-open-triage-status=""><span>Custo medio</span><strong>${money(averageCost)}</strong><small>Custo medio por item</small></button>` : "";
  const storeTransfer = stats.storeTransfer || {};
  const storeTransferCost = canViewCost() && Number(storeTransfer.totalCost || 0) ? ` - Custo ${money(storeTransfer.totalCost || 0)}` : "";
  const destinationCostCopy = canViewCost() ? "Quantidade, venda, custo e media por destino." : "Quantidade, venda e media por destino.";
  const operatorCostCopy = canViewCost() ? "Produtividade, venda, custo e tempo por pessoa." : "Produtividade, venda e tempo por pessoa.";
  const previous = stats.previous || null;
  const margin = Number(stats.totalValue || 0) - Number(stats.totalCost || 0);
  const marginPercent = Number(stats.totalValue || 0) ? Math.round((margin / Number(stats.totalValue)) * 100) : 0;
  const previousMargin = previous ? Number(previous.totalValue || 0) - Number(previous.totalCost || 0) : null;
  const marginMetric = canViewCost()
    ? `<button type="button" class="metric triage-stats-link-card" data-open-triage-status=""><span>Margem</span><strong>${money(margin)}</strong><small>${marginPercent}% sobre a venda${triageStatsDelta(margin, previousMargin)}</small></button>`
    : "";
  const diagnosisTime = stats.diagnosisTime || {};
  const diagnosisTimeCopy = diagnosisTime.measured
    ? `Mediana ${formatTriageHours(diagnosisTime.medianHours)} - ${diagnosisTime.measured} laudos${triageStatsDelta(diagnosisTime.averageHours, previous?.averageDiagnosisHours, { lowerIsBetter: true })}`
    : "Sem laudos com data no periodo";
  const previousCopy = previous ? `Comparado com ${triageStatsPeriodLabel(previous)}.` : "Escolha inicio e fim para comparar com o periodo anterior.";
  panel.innerHTML = `
    <div class="triage-stats-hero">
      <div>
        <span class="muted">Perfil</span>
        <h3>Estatisticas de triagem</h3>
        <p>Resumo financeiro e produtividade do laboratorio. <span class="muted">${escapeHtml(previousCopy)}</span></p>
      </div>
      <div class="triage-stats-hero-value">
        <span>Valor agregado</span>
        <strong>${money(stats.totalValue || 0)}</strong>
        ${costSummary}
        <small>${triageStatsDelta(stats.totalValue, previous?.totalValue, { prefix: false })}</small>
      </div>
    </div>
    ${triageStatsFilterMarkup(filter)}
    <div class="triage-stats-summary">
      <button type="button" class="metric triage-stats-link-card" data-open-triage-status=""><span>Itens triados</span><strong>${stats.total || 0}</strong><small>Ver itens${triageStatsDelta(stats.total, previous?.total)}</small></button>
      <button type="button" class="metric triage-stats-link-card" data-open-triage-status="diagnosticado"><span>Diagnosticados</span><strong>${stats.diagnosedTotal || 0}</strong><small>${diagnosedPercent}% concluidos${triageStatsDelta(stats.diagnosedTotal, previous?.diagnosedTotal)}</small></button>
      <button type="button" class="metric triage-stats-link-card" data-open-triage-status="aguardando_teste"><span>Pendentes</span><strong>${stats.pendingTotal || 0}</strong><small>Aguardando teste</small></button>
      <button type="button" class="metric triage-stats-link-card" data-open-triage-status=""><span>Ticket medio</span><strong>${money(averageValue)}</strong><small>Valor medio por item</small></button>
      ${averageCostMetric}
      ${marginMetric}
      <button type="button" class="metric triage-stats-link-card" data-open-triage-status="diagnosticado"><span>Tempo ate o laudo</span><strong>${formatTriageHours(diagnosisTime.averageHours)}</strong><small>${diagnosisTimeCopy}</small></button>
      <button type="button" class="metric triage-stats-link-card" data-open-triage-transfer-destination="Loja"><span>Enviado a Loja</span><strong>${money(storeTransfer.totalValue || 0)}</strong><small>${storeTransfer.total || 0} itens transferidos${storeTransferCost}</small></button>
      <button type="button" class="metric triage-stats-link-card" data-open-triage-destination="${escapeHtml(stats.mainDestination?.destination || "")}"><span>Principal destino</span><strong>${mainDestination}</strong><small>Destino mais frequente</small></button>
    </div>
    <div class="triage-stats-dashboard">
      <section class="triage-stats-block triage-stats-wide triage-stats-drill hidden" id="triageStatsDrill"></section>
      <section class="triage-stats-block triage-stats-wide">
        <div class="triage-stats-block-heading">
          <div>
            <strong>Evolucao por dia</strong>
            <span class="muted">Itens que entraram na triagem e laudos feitos em cada dia.</span>
          </div>
          <span class="triage-stats-legend"><i class="triaged"></i>Triados <i class="diagnosed"></i>Laudos</span>
        </div>
        ${triageStatsDailyMarkup(stats.daily || [])}
      </section>
      <section class="triage-stats-block triage-stats-wide">
        <div class="triage-stats-block-heading">
          <div>
            <strong>Comparativo de lotes</strong>
            <span class="muted">Cada lote lado a lado e a media geral do grupo filtrado.</span>
          </div>
          <span class="muted">Use "Lotes" no filtro para agrupar, ex.: todos os de televisores.</span>
        </div>
        ${triageStatsLotsMarkup(stats.lots || [])}
      </section>
      <section class="triage-stats-block">
        <div class="triage-stats-block-heading">
          <div>
            <strong>${canViewCost() ? "Venda e custo por destino" : "Venda por destino"}</strong>
            <span class="muted">Onde esta indo o valor da bancada.</span>
          </div>
          <span class="muted">${destinationCostCopy}</span>
        </div>
        ${triageStatsDestinationsMarkup(stats.destinations || [])}
      </section>
      <section class="triage-stats-block">
        <div class="triage-stats-block-heading">
          <div>
            <strong>Itens por diagnostico</strong>
            <span class="muted">Condicao registrada no laudo.</span>
          </div>
          <span class="muted">${canViewCost() ? "Quantidade, venda, custo e media por diagnostico." : "Quantidade, venda e media por diagnostico."}</span>
        </div>
        ${triageStatsDiagnosisConditionsMarkup(stats.diagnosisConditions || [])}
      </section>
      <section class="triage-stats-block">
        <div class="triage-stats-block-heading">
          <div>
            <strong>Itens por operador</strong>
            <span class="muted">${operatorCostCopy}</span>
          </div>
        </div>
        ${triageStatsOperatorsMarkup(stats.operators || [])}
      </section>
      <section class="triage-stats-block">
        <div class="triage-stats-block-heading">
          <div>
            <strong>Itens por grade</strong>
            <span class="muted">Grade avaliada na bancada.</span>
          </div>
        </div>
        ${triageStatsGradesMarkup(stats.grades || [])}
      </section>
      <section class="triage-stats-block triage-stats-wide">
        <div class="triage-stats-block-heading">
          <div>
            <strong>Pendentes ha mais tempo</strong>
            <span class="muted">Itens do filtro que ainda aguardam teste, do mais antigo para o mais novo.</span>
          </div>
        </div>
        ${triageStatsOldestPendingMarkup(stats.oldestPending || [])}
      </section>
    </div>
  `;
}

function defaultTriageStatsFilter() {
  const today = new Date();
  return {
    startDate: formatInputDate(addDays(today, -6)),
    endDate: formatInputDate(today),
    lotIds: []
  };
}

function normalizeTriageStatsFilter(filter = {}) {
  let startDate = filter.startDate || "";
  let endDate = filter.endDate || "";
  const lotIds = [...new Set([filter.lotIds, filter.lotId].flat().map((id) => String(id || "").trim()).filter(Boolean))];
  if (startDate && endDate && startDate > endDate) [startDate, endDate] = [endDate, startDate];
  state.triageStatsFilter = { startDate, endDate, lotIds };
  return state.triageStatsFilter;
}

function triageStatsQueryParams(filter) {
  const params = new URLSearchParams();
  if (filter.startDate) params.set("startDate", filter.startDate);
  if (filter.endDate) params.set("endDate", filter.endDate);
  if (filter.lotIds.length) params.set("lotIds", filter.lotIds.join(","));
  return params;
}

const TRIAGE_STATS_LOT_GROUPS_KEY = "etiquefacil.triageStatsLotGroups";

// Grupos de lotes ficam salvos neste navegador (ex.: "Televisores").
function readTriageStatsLotGroups() {
  try {
    const groups = JSON.parse(localStorage.getItem(TRIAGE_STATS_LOT_GROUPS_KEY) || "[]");
    return Array.isArray(groups) ? groups.filter((group) => group?.name && Array.isArray(group.lotIds)) : [];
  } catch {
    return [];
  }
}

function writeTriageStatsLotGroups(groups) {
  try {
    localStorage.setItem(TRIAGE_STATS_LOT_GROUPS_KEY, JSON.stringify(groups));
    return true;
  } catch {
    return false;
  }
}

function triageStatsLotName(lot = {}) {
  return lot.nomeArquivo || lot.prefixoSku || "Lote";
}

function triageStatsFilterMarkup(filter) {
  const selected = new Set(filter.lotIds);
  const lotSummary = !selected.size
    ? "Todos os lotes"
    : selected.size === 1
      ? triageStatsLotName(state.lots.find((lot) => lot.id === filter.lotIds[0]))
      : `${selected.size} lotes agrupados`;
  const lotOptions = state.lots.map((lot) => `
    <label class="triage-stats-lot-option" data-lot-name="${escapeHtml(normalizeLooseText(triageStatsLotName(lot)))}">
      <input type="checkbox" name="lotIds" value="${escapeHtml(lot.id)}" ${selected.has(lot.id) ? "checked" : ""} />
      <span>${escapeHtml(triageStatsLotName(lot))}</span>
    </label>
  `).join("");
  const groups = readTriageStatsLotGroups();
  const groupButtons = groups.map((group, index) => `
    <span class="triage-stats-group-chip">
      <button type="button" class="ghost" data-triage-stats-group="${index}">${escapeHtml(group.name)} (${group.lotIds.length})</button>
      <button type="button" class="ghost" data-triage-stats-group-remove="${index}" aria-label="Remover grupo ${escapeHtml(group.name)}">x</button>
    </span>
  `).join("");
  return `
    <form class="triage-stats-filter" id="triageStatsFilter">
      <div class="triage-stats-filter-title">
        <strong>Filtros</strong>
        <span class="muted">${escapeHtml(triageStatsFilterLabel(filter))}</span>
      </div>
      <div class="triage-stats-filter-fields">
        <button type="button" class="ghost" data-triage-stats-period="today">Hoje</button>
        <button type="button" class="ghost" data-triage-stats-period="7">7 dias</button>
        <button type="button" class="ghost" data-triage-stats-period="30">30 dias</button>
        <button type="button" class="ghost" data-triage-stats-period="all">Tudo</button>
        <div class="triage-stats-lot-field">
        <span class="triage-stats-lot-label">Lotes</span>
        <details class="triage-stats-lot-picker">
          <summary><span>${escapeHtml(lotSummary)}</span></summary>
          <div class="triage-stats-lot-panel">
            <input type="search" name="lotSearch" placeholder="Buscar lote, ex.: televisor" autocomplete="off" />
            <div class="triage-stats-lot-actions">
              <button type="button" class="ghost" data-triage-stats-lots="visible">Marcar os da busca</button>
              <button type="button" class="ghost" data-triage-stats-lots="none">Limpar</button>
            </div>
            <div class="triage-stats-lot-options">${lotOptions || '<p class="muted">Nenhum lote cadastrado.</p>'}</div>
            <div class="triage-stats-lot-actions">
              <input type="text" name="lotGroupName" placeholder="Nome do grupo, ex.: Televisores" maxlength="40" />
              <button type="button" class="secondary" data-triage-stats-group-save>Salvar grupo</button>
            </div>
          </div>
        </details>
        </div>
        <label>Inicio<input type="date" name="startDate" value="${escapeHtml(filter.startDate)}" /></label>
        <label>Fim<input type="date" name="endDate" value="${escapeHtml(filter.endDate)}" /></label>
        <button type="submit">Aplicar</button>
        <button type="button" class="secondary" data-download-triage-stats title="Baixar lista de laudos e resumo por lote">Baixar XLSX</button>
        <button type="button" class="secondary" data-download-triage-stats="photos" title="Baixar um ZIP com a planilha e uma pasta com as fotos dos laudos">XLSX + fotos (ZIP)</button>
      </div>
      ${groups.length ? `<div class="triage-stats-groups"><span class="muted">Grupos salvos:</span>${groupButtons}</div>` : ""}
      <p class="message" id="triageStatsDownloadMessage"></p>
    </form>
  `;
}

function triageStatsFilterLabel(filter) {
  const period = triageStatsPeriodLabel(filter);
  if (!filter.lotIds.length) return period;
  if (filter.lotIds.length > 1) return `${period} - ${filter.lotIds.length} lotes agrupados`;
  const lot = state.lots.find((item) => item.id === filter.lotIds[0]);
  return lot ? `${period} - ${triageStatsLotName(lot)}` : period;
}

function triageStatsPeriodLabel(filter) {
  if (!filter.startDate && !filter.endDate) return "Todo o historico";
  if (filter.startDate === filter.endDate) return formatShortDate(filter.startDate);
  return `${formatShortDate(filter.startDate)} ate ${formatShortDate(filter.endDate)}`;
}

function handleTriageStatsFilterSubmit(event) {
  if (!event.target.matches("#triageStatsFilter")) return;
  event.preventDefault();
  applyTriageStatsFilterFromForm(event.target);
}

function handleTriageStatsFilterChange(event) {
  // Marcar lotes nao recarrega: a pessoa escolhe varios e clica em Aplicar.
  if (!event.target.closest("#triageStatsFilter") || !event.target.matches('input[type="date"]')) return;
  applyTriageStatsFilterFromForm(event.target.form);
}

function handleTriageStatsLotSearch(event) {
  if (!event.target.matches('#triageStatsFilter input[name="lotSearch"]')) return;
  const search = normalizeLooseText(event.target.value);
  event.target.closest(".triage-stats-lot-panel").querySelectorAll(".triage-stats-lot-option").forEach((option) => {
    option.classList.toggle("hidden", Boolean(search) && !option.dataset.lotName.includes(search));
  });
}

function handleTriageStatsLotsClick(event) {
  const form = event.target.closest("#triageStatsFilter");
  if (!form) return false;
  const message = $("#triageStatsDownloadMessage");
  const bulkButton = event.target.closest("[data-triage-stats-lots]");
  if (bulkButton) {
    const onlyVisible = bulkButton.dataset.triageStatsLots === "visible";
    form.querySelectorAll('.triage-stats-lot-option input[name="lotIds"]').forEach((input) => {
      if (!onlyVisible) input.checked = false;
      else if (!input.closest(".triage-stats-lot-option").classList.contains("hidden")) input.checked = true;
    });
    return true;
  }

  if (event.target.closest("[data-triage-stats-group-save]")) {
    const name = String(form.elements.lotGroupName?.value || "").trim();
    const lotIds = new FormData(form).getAll("lotIds").map(String);
    if (!name || !lotIds.length) {
      if (message) {
        message.style.color = "";
        message.textContent = "Marque os lotes e de um nome ao grupo.";
      }
      return true;
    }
    const groups = readTriageStatsLotGroups().filter((group) => normalizeLooseText(group.name) !== normalizeLooseText(name));
    const saved = writeTriageStatsLotGroups([...groups, { name, lotIds }]);
    state.triageStatsFilter = { ...normalizeTriageStatsFilter(state.triageStatsFilter || {}), lotIds };
    loadTriageStats();
    if (!saved) alert("Nao foi possivel salvar o grupo neste navegador.");
    return true;
  }

  const removeButton = event.target.closest("[data-triage-stats-group-remove]");
  if (removeButton) {
    const groups = readTriageStatsLotGroups();
    groups.splice(Number(removeButton.dataset.triageStatsGroupRemove), 1);
    writeTriageStatsLotGroups(groups);
    renderTriageStats();
    return true;
  }

  const groupButton = event.target.closest("[data-triage-stats-group]");
  if (groupButton) {
    const group = readTriageStatsLotGroups()[Number(groupButton.dataset.triageStatsGroup)];
    if (!group) return true;
    // Ignora lotes do grupo que foram apagados.
    const existing = new Set(state.lots.map((lot) => lot.id));
    state.triageStatsFilter = { ...normalizeTriageStatsFilter(state.triageStatsFilter || {}), lotIds: group.lotIds.filter((id) => existing.has(id)) };
    loadTriageStats();
    return true;
  }
  return false;
}

function handleTriageStatsFilterClick(event) {
  if (handleTriageStatsLotsClick(event)) return;

  const lotRow = event.target.closest("[data-triage-stats-only-lot]");
  if (lotRow) {
    state.triageStatsFilter = { ...normalizeTriageStatsFilter(state.triageStatsFilter || {}), lotIds: [lotRow.dataset.triageStatsOnlyLot] };
    loadTriageStats();
    return;
  }

  if (event.target.closest("[data-triage-stats-drill-close]")) {
    state.triageStatsDrill = null;
    $("#triageStatsDrill")?.classList.add("hidden");
    return;
  }

  const queueButton = event.target.closest("[data-triage-stats-drill-queue]");
  if (queueButton && state.triageStatsDrill) {
    openTriageWithFilters(state.triageStatsDrill.filter);
    return;
  }

  const diagnosisConditionCard = event.target.closest("[data-open-triage-diagnosis-condition]");
  if (diagnosisConditionCard) {
    const condition = diagnosisConditionCard.dataset.openTriageDiagnosisCondition || "";
    openTriageStatsDrill(`Diagnostico: ${triageDiagnosisConditionLabel(condition)}`, { diagnosisCondition: condition });
    return;
  }

  const operatorCard = event.target.closest("[data-open-triage-operator]");
  if (operatorCard) {
    openTriageStatsDrill(`Operador: ${operatorCard.dataset.operatorName || "Sem operador"}`, { operatorId: operatorCard.dataset.openTriageOperator });
    return;
  }

  const transferCard = event.target.closest("[data-open-triage-transfer-destination]");
  if (transferCard) {
    openTriageStatsDrill(`Enviado a ${transferCard.dataset.openTriageTransferDestination}`, { transferDestination: transferCard.dataset.openTriageTransferDestination });
    return;
  }

  const destinationCard = event.target.closest("[data-open-triage-destination]");
  if (destinationCard) {
    const destination = destinationCard.dataset.openTriageDestination || "";
    openTriageStatsDrill(`Destino: ${destinationLabel(destination)}`, { destination });
    return;
  }

  const gradeCard = event.target.closest("[data-open-triage-grade]");
  if (gradeCard) {
    const grade = gradeCard.dataset.openTriageGrade || "";
    openTriageStatsDrill(grade ? `Grade ${grade}` : "Sem grade", { grade });
    return;
  }

  const statusCard = event.target.closest("[data-open-triage-status]");
  if (statusCard) {
    const status = statusCard.dataset.openTriageStatus || "";
    const titles = { diagnosticado: "Diagnosticados", aguardando_teste: "Pendentes" };
    openTriageStatsDrill(titles[status] || "Itens triados", { status });
    return;
  }

  const downloadButton = event.target.closest("[data-download-triage-stats]");
  if (downloadButton) {
    const fromCard = downloadButton.hasAttribute("data-triage-stats-drill-download");
    if (fromCard && !state.triageStatsDrill) return;
    downloadTriageStatsList(downloadButton.dataset.downloadTriageStats === "photos", fromCard ? state.triageStatsDrill : null);
    return;
  }

  const button = event.target.closest("[data-triage-stats-period]");
  if (!button) return;
  const days = button.dataset.triageStatsPeriod;
  const today = new Date();
  const lotIds = new FormData(button.form).getAll("lotIds").map(String);
  state.triageStatsFilter = days === "all"
    ? { startDate: "", endDate: "", lotIds }
    : {
      startDate: days === "today" ? formatInputDate(today) : formatInputDate(addDays(today, -(Number(days) - 1))),
      endDate: formatInputDate(today),
      lotIds
    };
  loadTriageStats();
}

// Abre, na propria tela, a lista dos itens por tras do card clicado (mesmo periodo e lotes).
function openTriageStatsDrill(title, filter) {
  state.triageStatsDrill = { title, filter };
  loadTriageStatsDrill({ scroll: true });
}

async function loadTriageStatsDrill({ scroll = false } = {}) {
  const box = $("#triageStatsDrill");
  const drill = state.triageStatsDrill;
  if (!box || !drill) return;
  box.classList.remove("hidden");
  box.innerHTML = `<p class="muted">Carregando ${escapeHtml(drill.title)}...</p>`;
  if (scroll) box.scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    const params = triageStatsQueryParams(normalizeTriageStatsFilter(state.triageStatsFilter || defaultTriageStatsFilter()));
    for (const [key, value] of Object.entries(drill.filter)) params.set(key, value);
    const data = await api(`/api/triage/stats/items?${params.toString()}`);
    if (state.triageStatsDrill !== drill) return;
    box.innerHTML = triageStatsDrillMarkup(drill, data);
  } catch (error) {
    box.innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
  }
}

function triageStatsDrillMarkup(drill, data = {}) {
  const items = data.items || [];
  const showCost = canViewCost();
  const costCopy = showCost ? ` - Custo ${money(data.totalCost || 0)}` : "";
  // A fila da triagem nao filtra por grade.
  const queueButton = drill.filter.grade === undefined && !drill.filter.operatorId && !drill.filter.transferDestination
    ? '<button type="button" class="ghost" data-triage-stats-drill-queue>Abrir na fila da triagem</button>'
    : "";
  const truncated = Number(data.total || 0) > items.length
    ? `<p class="muted">Mostrando os ${items.length} mais recentes. Baixe o XLSX para a lista completa.</p>`
    : "";
  const formatDate = (value) => (value ? new Date(value).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "-");
  return `
    <div class="triage-stats-block-heading">
      <div>
        <strong>${escapeHtml(drill.title)}</strong>
        <span class="muted">${data.total || 0} itens - Venda ${money(data.totalValue || 0)}${costCopy}</span>
      </div>
      <div class="triage-stats-drill-actions">
        <button type="button" class="secondary" data-download-triage-stats data-triage-stats-drill-download>Baixar XLSX deste card</button>
        <button type="button" class="secondary" data-download-triage-stats="photos" data-triage-stats-drill-download>XLSX + fotos deste card (ZIP)</button>
        ${queueButton}
        <button type="button" class="secondary" data-triage-stats-drill-close>Fechar</button>
      </div>
    </div>
    <p class="message" id="triageStatsDrillDownloadMessage"></p>
    ${items.length ? `
      <div class="operational-dashboard-table triage-stats-drill-table">
        <div class="operational-dashboard-row operational-dashboard-head"><span>Codigo</span><span>Produto</span><span>Lote</span><span>Grade</span><span>Diagnostico</span><span>Destino</span><span>Operador</span><span>Venda</span><span>Entrada</span><span>Laudo</span></div>
        ${items.map((item) => `
          <div class="operational-dashboard-row">
            <a href="/triagem/${encodeURIComponent(item.code)}" target="_blank" rel="noopener" title="Abrir laudo"><strong>${escapeHtml(item.code || "-")}</strong></a>
            <span>${escapeHtml([item.sku, item.descricao].filter(Boolean).join(" - ") || "-")}</span>
            <span>${escapeHtml(item.lotName || "-")}</span>
            <span>${escapeHtml(item.grade || "-")}</span>
            <span>${item.diagnosisCondition ? escapeHtml(triageDiagnosisConditionLabel(item.diagnosisCondition)) : item.status === "diagnosticado" ? "Diagnosticado" : "Aguardando teste"}</span>
            <span>${item.destination ? escapeHtml(destinationLabel(item.destination)) : "-"}</span>
            <span>${escapeHtml(item.operatorName || "-")}</span>
            <span>${money(item.salePrice || 0)}</span>
            <span>${formatDate(item.createdAt)}</span>
            <span>${formatDate(item.diagnosedAt)}</span>
          </div>
        `).join("")}
      </div>
      ${truncated}
    ` : '<p class="muted">Nenhum item.</p>'}
  `;
}

function openTriageWithFilters({ status = "", destination = "", diagnosisCondition = "" } = {}) {
  const filter = normalizeTriageStatsFilter(state.triageStatsFilter || defaultTriageStatsFilter());
  const url = new URL(routePath("/triagem"));
  if (status) url.searchParams.set("status", status);
  if (destination) url.searchParams.set("destination", destination);
  if (diagnosisCondition) url.searchParams.set("diagnosisCondition", diagnosisCondition);
  // A fila da triagem filtra um lote por vez.
  if (filter.lotIds.length === 1) url.searchParams.set("lotId", filter.lotIds[0]);
  window.open(url.toString(), "_blank", "noopener");
}

function applyTriageFiltersFromQuery() {
  const params = new URLSearchParams(window.location.search);
  state.triageFilters = {
    operator: "",
    status: params.get("status") || "",
    diagnosisCondition: params.get("diagnosisCondition") || "",
    destination: params.get("destination") || "",
    lotId: params.get("lotId") || "",
    date: ""
  };
  state.selectedTriageCode = null;
  clearTriageDetail();
}

function applyTriageStatsFilterFromForm(form) {
  const data = new FormData(form);
  state.triageStatsFilter = normalizeTriageStatsFilter({
    startDate: data.get("startDate") || "",
    endDate: data.get("endDate") || "",
    lotIds: data.getAll("lotIds").map(String)
  });
  loadTriageStats();
}

function downloadTriageStatsList(withPhotos = false, drill = null) {
  const message = $(drill ? "#triageStatsDrillDownloadMessage" : "#triageStatsDownloadMessage");
  const params = triageStatsQueryParams(normalizeTriageStatsFilter(state.triageStatsFilter || defaultTriageStatsFilter()));
  if (drill) {
    for (const [key, value] of Object.entries(drill.filter)) params.set(key, value);
  }
  if (message) {
    message.style.color = "#0f766e";
    message.textContent = withPhotos
      ? `Preparando ZIP com planilha e fotos${drill ? ` de ${drill.title}` : ""}. O download pode demorar conforme a quantidade de imagens.`
      : "Download enviado para o navegador.";
  }
  window.location.href = `/api/triage/stats/export.${withPhotos ? "zip" : "xlsx"}?${params.toString()}`;
}

function triageStatsOperatorsMarkup(operators = []) {
  if (!operators.length) return '<p class="muted">Nenhuma triagem registrada.</p>';
  const showCost = canViewCost();
  return `
    <div class="triage-operator-ranking">
      ${operators.map((operator) => {
        const total = Number(operator.total || 0);
        const totalValue = Number(operator.totalValue || 0);
        const totalCost = Number(operator.totalCost || 0);
        const diagnosed = Number(operator.diagnosed || 0);
        const completion = total ? Math.round((diagnosed / total) * 100) : 0;
        const costSummary = showCost ? ` - Custo ${money(totalCost)}` : "";
        const costMetric = showCost ? `<span><strong>${money(total ? totalCost / total : 0)}</strong><small>Custo med.</small></span>` : "";
        return `
          <article class="triage-operator-card">
            <button type="button" class="secondary" data-open-triage-operator="${escapeHtml(operator.operatorId)}" data-operator-name="${escapeHtml(operatorLabel(operator))}">Ver itens e baixar</button>
            <div class="triage-operator-main">
              <strong>${escapeHtml(operatorLabel(operator))}</strong>
              <span>${total} itens - Venda ${money(totalValue)}${costSummary}</span>
            </div>
            <div class="triage-operator-progress" aria-hidden="true"><span style="width: ${completion}%"></span></div>
            <div class="triage-operator-metrics">
              <span><strong>${diagnosed}</strong><small>Diag.</small></span>
              <span><strong>${operator.pending || 0}</strong><small>Pend.</small></span>
              <span><strong>${completion}%</strong><small>Conclusao</small></span>
              <span><strong>${money(total ? totalValue / total : 0)}</strong><small>Media</small></span>
              <span><strong>${formatTriageHours(operator.averageDiagnosisHours)}</strong><small>Tempo laudo</small></span>
              ${costMetric}
            </div>
          </article>
        `;
      }).join("")}
    </div>
  `;
}

function formatTriageHours(hours) {
  if (hours === null || hours === undefined || !Number.isFinite(Number(hours))) return "--";
  const value = Number(hours);
  if (value < 1) return `${Math.max(1, Math.round(value * 60))} min`;
  if (value < 48) return `${value.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`;
  return `${(value / 24).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias`;
}

// Variacao contra o periodo anterior; para tempo, cair e bom.
function triageStatsDelta(current, previous, { lowerIsBetter = false, prefix = true } = {}) {
  if (previous === null || previous === undefined) return "";
  const now = Number(current || 0);
  const before = Number(previous || 0);
  const separator = prefix ? "<br>" : "";
  if (!before) return now ? `${separator}<span class="triage-stats-delta up">novo no periodo</span>` : "";
  const change = Math.round(((now - before) / before) * 100);
  if (!change) return `${separator}<span class="triage-stats-delta">igual ao anterior</span>`;
  const better = lowerIsBetter ? change < 0 : change > 0;
  return `${separator}<span class="triage-stats-delta ${better ? "up" : "down"}">${change > 0 ? "+" : ""}${change}% vs anterior</span>`;
}

function triageStatsDailyMarkup(days = []) {
  if (!days.length) return '<p class="muted">Sem movimento no periodo.</p>';
  const max = days.reduce((value, day) => Math.max(value, day.triaged, day.diagnosed), 0);
  const labelEvery = Math.max(1, Math.ceil(days.length / 15));
  const height = (value) => (max ? Math.max(value ? 3 : 0, Math.round((value / max) * 100)) : 0);
  return `
    <div class="triage-stats-daily" role="img" aria-label="Itens triados e laudos por dia">
      ${days.map((day, index) => `
        <div class="triage-stats-day" title="${escapeHtml(formatShortDate(day.date))}: ${day.triaged} triados, ${day.diagnosed} laudos, ${escapeHtml(money(day.totalValue || 0))}">
          <div class="triage-stats-day-bars">
            <span class="triaged" style="height: ${height(day.triaged)}%"></span>
            <span class="diagnosed" style="height: ${height(day.diagnosed)}%"></span>
          </div>
          <small>${index % labelEvery === 0 ? escapeHtml(formatShortDate(day.date)) : "&nbsp;"}</small>
        </div>
      `).join("")}
    </div>
  `;
}

function triageStatsLotsMarkup(lots = []) {
  if (!lots.length) return '<p class="muted">Nenhum item com lote no filtro.</p>';
  const showCost = canViewCost();
  const columns = ["Lote", "Itens", "Laudos", "% RMA", "Venda", "Ticket medio", ...(showCost ? ["Custo", "Margem"] : []), "Tempo laudo"];
  const percent = (part, total) => (total ? `${Math.round((part / total) * 100)}%` : "--");
  const row = (lot, { name, overall = false } = {}) => {
    const total = Number(lot.total || 0);
    const totalValue = Number(lot.totalValue || 0);
    const totalCost = Number(lot.totalCost || 0);
    const costCells = showCost ? `<span>${money(totalCost)}</span><span>${money(totalValue - totalCost)} <small>${percent(totalValue - totalCost, totalValue)}</small></span>` : "";
    const attrs = !overall && lot.lotId ? ` data-triage-stats-only-lot="${escapeHtml(lot.lotId)}" title="Ver so este lote"` : "";
    return `
      <div class="operational-dashboard-row triage-stats-lot-row${overall ? " overall" : ""}"${attrs}>
        <strong>${escapeHtml(name)}</strong>
        <span>${overall ? `${total} <small>${(total / lots.length).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}/lote</small>` : total}</span>
        <span>${lot.diagnosed} <small>${percent(lot.diagnosed, total)}</small></span>
        <span>${percent(lot.rma, lot.diagnosed)}</span>
        <span>${money(totalValue)}</span>
        <span>${money(total ? totalValue / total : 0)}</span>
        ${costCells}
        <span>${formatTriageHours(lot.averageDiagnosisHours)}</span>
      </div>
    `;
  };
  // Media geral pondera pelo numero de itens: lote grande pesa mais que lote pequeno.
  const hoursWeight = lots.reduce((sum, lot) => sum + (lot.averageDiagnosisHours === null ? 0 : lot.diagnosed), 0);
  const overall = lots.reduce((sum, lot) => ({
    total: sum.total + lot.total,
    diagnosed: sum.diagnosed + lot.diagnosed,
    rma: sum.rma + lot.rma,
    totalValue: sum.totalValue + Number(lot.totalValue || 0),
    totalCost: sum.totalCost + Number(lot.totalCost || 0),
    hours: sum.hours + (lot.averageDiagnosisHours === null ? 0 : lot.averageDiagnosisHours * lot.diagnosed)
  }), { total: 0, diagnosed: 0, rma: 0, totalValue: 0, totalCost: 0, hours: 0 });
  overall.averageDiagnosisHours = hoursWeight ? overall.hours / hoursWeight : null;
  return `
    <div class="operational-dashboard-table triage-stats-lot-table" style="--triage-lot-columns: ${columns.length - 1}">
      <div class="operational-dashboard-row operational-dashboard-head">${columns.map((column) => `<span>${column}</span>`).join("")}</div>
      ${lots.map((lot) => row(lot, { name: lot.name || "Sem lote" })).join("")}
      ${lots.length > 1 ? row(overall, { name: `Media geral (${lots.length} lotes)`, overall: true }) : ""}
    </div>
  `;
}

function triageStatsGradesMarkup(grades = []) {
  if (!grades.length) return '<p class="muted">Nenhum item no periodo.</p>';
  const max = grades.reduce((value, item) => Math.max(value, Number(item.total || 0)), 0);
  const all = grades.reduce((sum, item) => sum + Number(item.total || 0), 0);
  return `
    <div class="triage-destination-list">
      ${grades.map((item) => {
        const total = Number(item.total || 0);
        const totalValue = Number(item.totalValue || 0);
        const width = max ? Math.max(6, Math.round((total / max) * 100)) : 0;
        return `
          <button type="button" class="triage-destination-card" data-open-triage-grade="${escapeHtml(item.grade)}">
            <span class="triage-destination-top">
              <strong>${item.grade ? `Grade ${escapeHtml(item.grade)}` : "Sem grade"}</strong>
              <span>${total} ${total === 1 ? "item" : "itens"} (${all ? Math.round((total / all) * 100) : 0}%)</span>
            </span>
            <span class="triage-destination-bar" aria-hidden="true"><span style="width: ${width}%"></span></span>
            <span class="triage-destination-meta">
              <span>${money(totalValue)} venda</span>
              <span>${money(total ? totalValue / total : 0)} media</span>
            </span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function triageStatsOldestPendingMarkup(items = []) {
  if (!items.length) return '<p class="muted">Nenhum item pendente no filtro.</p>';
  return `
    <div class="operational-dashboard-table triage-stats-pending-table">
      <div class="operational-dashboard-row operational-dashboard-head"><span>Codigo</span><span>Produto</span><span>Lote</span><span>Operador</span><span>Esperando</span></div>
      ${items.map((item) => `
        <div class="operational-dashboard-row">
          <strong>${escapeHtml(item.code || "-")}</strong>
          <span>${escapeHtml([item.sku, item.descricao].filter(Boolean).join(" - ") || "-")}</span>
          <span>${escapeHtml(item.lotName || "-")}</span>
          <span>${escapeHtml(item.operatorName || "-")}</span>
          <span>${formatTriageHours(item.ageHours)}</span>
        </div>
      `).join("")}
    </div>
  `;
}

function triageStatsDestinationsMarkup(destinations = []) {
  if (!destinations.length) return '<p class="muted">Nenhum destino definido.</p>';
  const maxValue = destinations.reduce((max, item) => Math.max(max, Number(item.totalValue || 0)), 0);
  const showCost = canViewCost();
  return `
    <div class="triage-destination-list">
      ${destinations.map((item) => {
        const total = Number(item.total || 0);
        const totalValue = Number(item.totalValue || 0);
        const totalCost = Number(item.totalCost || 0);
        const width = maxValue ? Math.max(6, Math.round((totalValue / maxValue) * 100)) : 0;
        const costMeta = showCost ? `<span>${money(totalCost)} custo</span>` : "";
        return `
          <button type="button" class="triage-destination-card" data-open-triage-destination="${escapeHtml(item.destination)}">
            <span class="triage-destination-top">
              <strong>${escapeHtml(destinationLabel(item.destination))}</strong>
              <span>${money(totalValue)}</span>
            </span>
            <span class="triage-destination-bar" aria-hidden="true"><span style="width: ${width}%"></span></span>
            <span class="triage-destination-meta">
              <span>${total} itens</span>
              <span>${money(total ? totalValue / total : 0)} media</span>
              ${costMeta}
            </span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function triageStatsDiagnosisConditionsMarkup(conditions = []) {
  if (!conditions.length) return '<p class="muted">Nenhum diagnostico registrado no periodo.</p>';
  const maxValue = conditions.reduce((max, item) => Math.max(max, Number(item.totalValue || 0)), 0);
  const showCost = canViewCost();
  return `
    <div class="triage-destination-list">
      ${conditions.map((item) => {
        const total = Number(item.total || 0);
        const totalValue = Number(item.totalValue || 0);
        const totalCost = Number(item.totalCost || 0);
        const width = maxValue ? Math.max(6, Math.round((totalValue / maxValue) * 100)) : 0;
        const costMeta = showCost ? `<span>${money(totalCost)} custo</span>` : "";
        return `
          <button type="button" class="triage-destination-card" data-open-triage-diagnosis-condition="${escapeHtml(item.condition)}">
            <span class="triage-destination-top">
              <strong>${escapeHtml(triageDiagnosisConditionLabel(item.condition))}</strong>
              <span>${money(totalValue)}</span>
            </span>
            <span class="triage-destination-bar" aria-hidden="true"><span style="width: ${width}%"></span></span>
            <span class="triage-destination-meta">
              <span>${total} itens</span>
              <span>${money(total ? totalValue / total : 0)} media</span>
              ${costMeta}
            </span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function operatorLabel(operator = {}) {
  const name = String(operator.name || "").trim();
  const email = String(operator.email || "").trim();
  const code = operator.operatorCode ? ` #${operator.operatorCode}` : "";
  return `${name || email || "Sem operador"}${code}`;
}

function destinationLabel(destination) {
  const value = String(destination || "").trim().toUpperCase();
  const configured = (state.triageTransferSettings?.destinations || []).find((item) => item.code === value);
  if (configured?.label) return configured.label;
  if (value === "LOJA") return "Loja";
  if (value === "VENDA_DIRETA") return "Venda direta";
  if (value === "INTERNET") return "Internet";
  if (value === "ECOMMERCE") return "Ecommerce";
  if (value === "RMA") return "RMA";
  return value || "Sem destino";
}

async function createTriageItem(event) {
  event.preventDefault();
  const form = event.currentTarget;
  // Leitor que manda Enter duas vezes nao pode gerar duas etiquetas; avisa em vez de ignorar em silencio.
  if (state.creatingTriageItem && Date.now() - state.creatingTriageItem < TRIAGE_CREATE_LOCK_MS) {
    $("#triageMessage").style.color = "";
    $("#triageMessage").textContent = "Aguarde: ainda gerando a etiqueta anterior...";
    return;
  }
  state.creatingTriageItem = Date.now();
  $("#triageMessage").style.color = "";
  $("#triageMessage").textContent = "Gerando etiqueta...";
  try {
    clearTriageProductOfOtherSku(form);
    // Salva os dados confirmados sem esperar consultas externas.
    const response = await api("/api/triage/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    form.reset();
    clearTriageProduct(form);
    renderTriageLookupPreview(null);
    state.triageItems = [response.item, ...state.triageItems.filter((item) => item.code !== response.item.code)];
    state.selectedTriageCode = response.item.code;
    renderTriageItems();
    renderTriageDetail(response.item, {
      openEdit: shouldOpenTriageEditForBling(response.bling),
      focusSelector: triageBlingCorrectionSelector(response.bling)
    });
    refreshTriageStatsIfVisible();
    updateRoute(`/triagem/${encodeURIComponent(response.item.code)}`);
    if (response.openPending) {
      $("#triageMessage").style.color = "";
      $("#triageMessage").textContent = `Nenhuma etiqueta nova foi gerada: voce tem a etiqueta ${response.item.code} (${response.item.descricao || response.item.sku || "sem descricao"}) sem laudo. Salve o laudo dela, ou exclua a etiqueta se foi criada por engano.`;
      schedulePrimaryInputFocus(["#triageDetail .triage-diagnosis-form input[name='serial']"]);
      return;
    }
    if (response.scanned) {
      $("#triageMessage").style.color = "#0f766e";
      $("#triageMessage").textContent = `Isso e uma etiqueta existente: ${response.item.code} aberta. Para gerar etiqueta nova, bipe o SKU do produto.`;
      schedulePrimaryInputFocus(["#triageCreateForm input[name='sku']"]);
      return;
    }
    $("#triageMessage").style.color = response.bling?.ok === false ? "" : "#0f766e";
    $("#triageMessage").textContent = triageBlingMessage(response.bling, "Etiqueta QR gerada.");
    schedulePrimaryInputFocus(["#triageDetail .triage-diagnosis-form input[name='serial']", "#triageCreateForm input[name='sku']"]);
  } catch (error) {
    $("#triageMessage").style.color = "";
    $("#triageMessage").textContent = error.message;
    if (error.code === "TRIAGE_CODE_AMBIGUOUS") {
      // Nao limpa o form: mostra os modelos possiveis para o operador escolher.
      await showTriageCandidatesForCode(String(form.elements?.sku?.value || "").trim());
      // Limpa o SKU: a proxima bipagem nao pode grudar no codigo ambiguo; o clique no modelo preenche o SKU certo.
      if (form.elements?.sku) form.elements.sku.value = "";
    }
    schedulePrimaryInputFocus(["#triageCreateForm input[name='sku']"]);
  } finally {
    state.creatingTriageItem = 0;
  }
}

async function showTriageCandidatesForCode(code) {
  if (!code) return;
  try {
    const response = await api(`/api/triage/lookup?code=${encodeURIComponent(code)}`);
    if (response.candidates?.length) renderTriageCandidates(response.candidates);
  } catch {
    // A mensagem do erro original continua na tela.
  }
}

function renderTriageCandidates(candidates) {
  const wrapper = $("#triageLookupPreview");
  if (!wrapper) return;
  state.triageCandidates = candidates;
  wrapper.classList.remove("hidden");
  wrapper.innerHTML = `
    <strong>Este codigo serve para mais de um modelo. Escolha:</strong>
    ${candidates.map((candidate, index) => `
      <button type="button" class="ghost triage-candidate" data-triage-candidate="${index}">
        <b>${index + 1}. ${escapeHtml(candidate.descricao || "Sem descricao")}</b>
        <small>SKU ${escapeHtml(candidate.sku || "-")} · Lote ${escapeHtml(candidate.sourceLotName || "-")}</small>
      </button>
    `).join("")}
  `;
}

function handleTriageCandidateClick(event) {
  const button = event.target.closest("[data-triage-candidate]");
  if (!button) return;
  const candidate = state.triageCandidates[Number(button.dataset.triageCandidate)];
  if (!candidate) return;
  const form = $("#triageCreateForm");
  fillTriageProduct(candidate);
  renderTriageLookupPreview(candidate);
  form.requestSubmit();
}

const TRIAGE_CREATE_LOCK_MS = 45000;

async function lookupTriageSku() {
  const form = $("#triageCreateForm");
  await hydrateTriageProductFromSku(form, { showNotFound: true });
}

async function hydrateTriageProductFromSku(form, { showNotFound = false } = {}) {
  const sku = String(form?.elements?.sku?.value || "").trim();
  if (!sku) return null;
  clearTriageProductOfOtherSku(form);
  const hasProductData = ["descricao", "ean", "asin", "productCode"].some((name) => String(form.elements?.[name]?.value || "").trim());
  if (hasProductData) return null;
  let response;
  try {
    response = await api(`/api/triage/lookup?code=${encodeURIComponent(sku)}`);
  } catch {
    if (String(form?.elements?.sku?.value || "").trim() !== sku) return null;
    if (showNotFound) renderTriageLookupPreview(null, "SKU nao encontrado na base. A etiqueta sera criada somente com o codigo bipado.");
    return null;
  }
  if (String(form?.elements?.sku?.value || "").trim() !== sku) return null;
  if (response.candidates?.length) {
    renderTriageCandidates(response.candidates);
    return null;
  }
  if (response.product) {
    fillTriageProduct(response.product);
    renderTriageLookupPreview(response.product);
    return response.product;
  }
  if (showNotFound) renderTriageLookupPreview(null, "SKU nao encontrado na base. A etiqueta sera criada somente com o codigo bipado.");
  return null;
}

function generateSecuritySealsPdf(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const params = new URLSearchParams();
  for (const [key, value] of new FormData(form)) {
    const text = String(value || "").trim();
    if (text) params.set(key, text);
  }
  const url = `/api/triage/security-seals.pdf?${params.toString()}`;
  window.open(url, "_blank", "noopener");
}

async function lookupTriageCode() {
  const form = $("#triageCreateForm");
  const code = String(new FormData(form).get("lookupCode") || "").trim();
  if (!code) return null;
  $("#triageMessage").style.color = "";
  $("#triageMessage").textContent = "";
  try {
    const response = await api(`/api/triage/lookup?code=${encodeURIComponent(code)}`);
    if (response.item) {
      form.elements.namedItem("lookupCode").value = "";
      renderTriageLookupPreview(null);
      state.selectedTriageCode = response.item.code;
      state.triageItems = [response.item, ...state.triageItems.filter((item) => item.code !== response.item.code)]
        .sort(compareTriageChronologyDesc);
      renderTriageItems();
      renderTriageDetail(response.item);
      updateRoute(`/triagem/${encodeURIComponent(response.item.code)}`);
      $("#triageMessage").style.color = "#0f766e";
      $("#triageMessage").textContent = "Etiqueta de triagem encontrada.";
      schedulePrimaryInputFocus(["#triageCreateForm input[name='sku']"]);
      return { item: response.item };
    }
    if (response.candidates?.length) {
      renderTriageCandidates(response.candidates);
      schedulePrimaryInputFocus(["#triageCreateForm input[name='sku']"]);
      return null;
    }
    if (!response.product) {
      renderTriageLookupPreview(null, "Etiqueta ou lacre nao encontrado.");
      schedulePrimaryInputFocus(["#triageCreateForm input[name='sku']"]);
      return null;
    }
    fillTriageProduct(response.product);
    renderTriageLookupPreview(response.product);
    schedulePrimaryInputFocus(["#triageCreateForm input[name='sku']"]);
    return response.product;
  } catch (error) {
    $("#triageMessage").textContent = error.message;
    schedulePrimaryInputFocus(["#triageCreateForm input[name='sku']"]);
    return null;
  }
}

const TRIAGE_PRODUCT_FIELDS = [
  "productCode", "descricao", "ean", "asin", "valorUnit", "precoCusto",
  "alturaCaixa", "larguraCaixa", "comprimentoCaixa", "pesoCaixa"
];

// form.reset() nao limpa <input type="hidden">: sem isto o codigo e o preco de um produto vao para o laudo do proximo.
function clearTriageProduct(form) {
  for (const name of TRIAGE_PRODUCT_FIELDS) {
    const input = form.elements.namedItem(name);
    if (input) input.value = "";
  }
  delete form.dataset.productSku;
}

function clearTriageProductOfOtherSku(form) {
  const filledSku = form.dataset.productSku;
  if (filledSku === undefined) return;
  const sku = String(form.elements.namedItem("sku")?.value || "").trim().toUpperCase();
  if (sku !== filledSku) clearTriageProduct(form);
}

function fillTriageProduct(product) {
  const form = $("#triageCreateForm");
  for (const [name, value] of Object.entries({
    productCode: product.productCode,
    descricao: product.descricao,
    sku: product.sku,
    ean: product.ean,
    asin: product.asin,
    valorUnit: product.valorUnit,
    precoCusto: product.precoCusto,
    alturaCaixa: product.alturaCaixa,
    larguraCaixa: product.larguraCaixa,
    comprimentoCaixa: product.comprimentoCaixa,
    pesoCaixa: product.pesoCaixa
  })) {
    const input = form.elements.namedItem(name);
    if (input) input.value = value || "";
  }
  form.dataset.productSku = String(product.sku || "").trim().toUpperCase();
}

function renderTriageLookupPreview(product, message = "") {
  state.triageCandidates = [];
  const wrapper = $("#triageLookupPreview");
  if (!wrapper) return;
  if (!product && !message) {
    wrapper.classList.add("hidden");
    wrapper.innerHTML = "";
    return;
  }
  wrapper.classList.remove("hidden");
  wrapper.innerHTML = product
    ? `
      <strong>Produto encontrado</strong>
      <span>${escapeHtml(product.descricao || "-")}</span>
      <small>SKU ${escapeHtml(product.sku || "-")} · EAN ${escapeHtml(product.ean || "-")} · Origem ${escapeHtml(product.sourceLotName || product.source || "-")}</small>
    `
    : `<span>${escapeHtml(message)}</span>`;
}

function renderTriageItems() {
  const wrapper = $("#triageItems");
  if (!wrapper) return;
  renderTriageFilterOptions();
  if (!state.triageItems.length) {
    wrapper.innerHTML = '<p class="muted">Nenhum produto em triagem.</p>';
    return;
  }
  const items = filteredTriageItems();
  if (!items.length) {
    wrapper.innerHTML = '<p class="muted">Nenhum produto encontrado para os filtros.</p>';
    return;
  }
  wrapper.innerHTML = items.map((item) => `
    <article class="lot-card triage-card ${state.selectedTriageCode === item.code ? "active" : ""}" data-triage-code="${escapeHtml(item.code)}">
      <strong>${escapeHtml(item.code)}</strong>
      <span>${escapeHtml(item.descricao || item.sku || item.ean || item.asin || "Produto sem descricao")}</span>
      <small>Operador: ${escapeHtml(triageOperatorLabel(item))}</small>
      <small>Entrada: ${escapeHtml(formatDate(item.createdAt))}</small>
      <small>${triageStatusLabel(item)}${item.diagnosisCondition ? ` - ${escapeHtml(triageDiagnosisConditionLabel(item.diagnosisCondition))}` : ""}${item.destination ? ` - ${escapeHtml(item.destination)}` : ""}</small>
    </article>
  `).join("");
}

function triageResponsibleUser(item = {}) {
  return item.operatorUser || item.createdByUser || null;
}

function triageOperatorId(item = {}) {
  const user = triageResponsibleUser(item);
  return user?.id || item.operatorUserId || item.createdByUserId || "";
}

function triageOperatorLabel(item = {}) {
  const user = triageResponsibleUser(item);
  if (!user) return item.operatorUserId || item.createdByUserId ? "Operador removido" : "Usuario principal";
  return operatorLabel(user);
}

function triageItemDateKey(item = {}) {
  const date = new Date(item.createdAt || item.updatedAt || "");
  return Number.isNaN(date.getTime()) ? "" : formatInputDate(date);
}

function triageChronologyDate(item = {}) {
  return item.diagnosedAt || item.createdAt || "";
}

function compareTriageChronologyDesc(a = {}, b = {}) {
  const byDate = String(triageChronologyDate(b)).localeCompare(String(triageChronologyDate(a)));
  if (byDate) return byDate;
  return String(b.code || "").localeCompare(String(a.code || ""));
}

function filteredTriageItems() {
  const operator = state.triageFilters.operator;
  const status = state.triageFilters.status;
  const diagnosisCondition = state.triageFilters.diagnosisCondition;
  const destination = state.triageFilters.destination;
  const lotId = state.triageFilters.lotId;
  const date = state.triageFilters.date;
  return state.triageItems.filter((item) => {
    if (operator && triageOperatorId(item) !== operator) return false;
    if (status && item.status !== status) return false;
    if (diagnosisCondition && item.diagnosisCondition !== diagnosisCondition) return false;
    if (destination && item.destination !== destination) return false;
    if (lotId && item.lotId !== lotId) return false;
    if (date && triageItemDateKey(item) !== date) return false;
    return true;
  });
}

function renderTriageFilterOptions() {
  const form = $("#triageFilterForm");
  const select = form?.elements.namedItem("operator");
  const statusSelect = form?.elements.namedItem("status");
  const diagnosisConditionSelect = form?.elements.namedItem("diagnosisCondition");
  const destinationSelect = form?.elements.namedItem("destination");
  const lotSelect = form?.elements.namedItem("lotId");
  const dateInput = form?.elements.namedItem("date");
  if (!select || !statusSelect || !diagnosisConditionSelect || !destinationSelect || !lotSelect || !dateInput) return;
  const current = state.triageFilters.operator;
  const operators = new Map();
  state.triageItems.forEach((item) => {
    const id = triageOperatorId(item);
    if (!id || operators.has(id)) return;
    operators.set(id, triageOperatorLabel(item));
  });
  select.innerHTML = `<option value="">Todos</option>${[...operators.entries()]
    .sort((a, b) => a[1].localeCompare(b[1], "pt-BR"))
    .map(([id, label]) => `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`)
    .join("")}`;
  select.value = operators.has(current) ? current : "";
  if (select.value !== state.triageFilters.operator) state.triageFilters.operator = select.value;
  statusSelect.value = state.triageFilters.status || "";
  diagnosisConditionSelect.innerHTML = `<option value="">Todos</option>${ensureSelectedOption(
    state.triageTransferSettings?.diagnosisOptions || [],
    state.triageFilters.diagnosisCondition,
    triageDiagnosisConditionLabel(state.triageFilters.diagnosisCondition)
  ).map((option) => `<option value="${escapeHtml(option.code)}">${escapeHtml(option.label || option.code)}</option>`).join("")}`;
  destinationSelect.innerHTML = `<option value="">Todos</option>${ensureSelectedOption(
    state.triageTransferSettings?.destinations || [],
    state.triageFilters.destination,
    destinationLabel(state.triageFilters.destination)
  ).map((option) => `<option value="${escapeHtml(option.code)}">${escapeHtml(option.label || option.code)}</option>`).join("")}`;
  diagnosisConditionSelect.value = state.triageFilters.diagnosisCondition || "";
  destinationSelect.value = state.triageFilters.destination || "";
  const currentLotId = state.triageFilters.lotId || "";
  lotSelect.innerHTML = `<option value="">Todos</option>${state.lots
    .map((lot) => `<option value="${escapeHtml(lot.id)}">${escapeHtml(lot.nomeArquivo || lot.prefixoSku || "Lote")}</option>`)
    .join("")}`;
  lotSelect.value = state.lots.some((lot) => lot.id === currentLotId) ? currentLotId : "";
  if (lotSelect.value !== state.triageFilters.lotId) state.triageFilters.lotId = lotSelect.value;
  dateInput.value = state.triageFilters.date;
}

function handleTriageFilterChange(event) {
  if (!event.target.matches("#triageFilterForm select, #triageFilterForm input")) return;
  const form = event.currentTarget;
  const previousLotId = state.triageFilters.lotId || "";
  state.triageFilters = {
    operator: String(form.elements.namedItem("operator")?.value || ""),
    status: String(form.elements.namedItem("status")?.value || ""),
    diagnosisCondition: String(form.elements.namedItem("diagnosisCondition")?.value || ""),
    destination: String(form.elements.namedItem("destination")?.value || ""),
    lotId: String(form.elements.namedItem("lotId")?.value || ""),
    date: String(form.elements.namedItem("date")?.value || "")
  };
  if (state.triageFilters.lotId !== previousLotId) {
    loadTriageItems();
    return;
  }
  renderTriageItems();
}

function handleTriageFilterClick(event) {
  if (!event.target.matches("[data-clear-triage-filters]")) return;
  const hadLotFilter = Boolean(state.triageFilters.lotId);
  state.triageFilters = { operator: "", status: "", diagnosisCondition: "", destination: "", lotId: "", date: "" };
  if (hadLotFilter) loadTriageItems();
  else renderTriageItems();
}

function handleTriageItemsClick(event) {
  const card = event.target.closest("[data-triage-code]");
  if (!card) return;
  selectTriageItem(card.dataset.triageCode);
}

async function selectTriageItem(code, { push = true, showLoading = false } = {}) {
  try {
    const detail = $("#triageDetail");
    if (showLoading && detail) {
      detail.classList.add("empty");
      detail.textContent = "Carregando item da triagem...";
    }
    const response = await api(`/api/triage/items/${encodeURIComponent(code)}`);
    const item = response.item;
    state.selectedTriageCode = item.code;
    state.triageItems = [item, ...state.triageItems.filter((candidate) => candidate.code !== item.code)]
      .sort(compareTriageChronologyDesc);
    renderTriageItems();
    renderTriageDetail(item);
    if (push) updateRoute(`/triagem/${encodeURIComponent(item.code)}`);
    return item;
  } catch (error) {
    $("#triageDetail").classList.add("empty");
    $("#triageDetail").textContent = error.message;
    return null;
  }
}

async function showTriageItemView(code) {
  const detail = $("#triageDetail");
  try {
    detail.classList.add("empty");
    detail.textContent = "Carregando item da triagem...";
    const response = await api(`/api/triage/items/${encodeURIComponent(code)}`);
    const item = response.item;
    state.selectedTriageCode = item.code;
    renderTriageItemView(item);
    return item;
  } catch (error) {
    detail.classList.add("empty");
    detail.textContent = error.message;
    return null;
  }
}

function clearTriageDetail() {
  const detail = $("#triageDetail");
  if (!detail) return;
  detail.classList.add("empty");
  detail.textContent = "Selecione um produto da triagem.";
}

function canPrintTriageLabel(item = {}) {
  return item.status === "diagnosticado";
}

function triageLabelBarcode(label, value, { format = "code39" } = {}) {
  const barcodeValue = code39BarcodeValue(value);
  const barcodeMarkup = format === "ean13" ? ean13Svg(value) : code39Svg(barcodeValue);
  return `
    <div class="triage-label-barcode-row ${barcodeValue ? "" : "is-empty"}" title="${escapeHtml(`${label}: ${barcodeValue || "-"}`)}">
      <span>${escapeHtml(label)}</span>
      ${barcodeValue ? barcodeMarkup : '<div class="triage-label-empty-barcode"></div>'}
    </div>
  `;
}

function triageLabelCodigoMl(item = {}) {
  return item.asin || item.productCode || "";
}

// Nao liga: a etiqueta orienta o fluxo -- vai para a assistencia; se nao tiver conserto, vai para venda direta.
const TRIAGE_LABEL_NAO_LIGA_ROUTE = "Nao liga → Assistência | Não → Venda direta";

function triageLabelIsNaoLiga(item = {}) {
  return String(item.diagnosisCondition || "").trim().toUpperCase() === "NAO_LIGA";
}

function triageLabelSimpleDestination(item = {}) {
  if (triageLabelIsNaoLiga(item)) return TRIAGE_LABEL_NAO_LIGA_ROUTE;
  return item.destination ? destinationLabel(item.destination) : "Nao definido";
}

function triageLabelSimpleFooter(item = {}) {
  const responsible = triageResponsibleUser(item);
  const operator = responsible?.operatorCode || triageOperatorLabel(item);
  const date = formatLabelDateTime(item.createdAt);
  return [operator, date].filter(Boolean).join(" ");
}

function triageLabelSimpleMarkup(item = {}) {
  const sku = item.sku || "";
  const destination = triageLabelSimpleDestination(item);
  const footer = triageLabelSimpleFooter(item);
  return `
    <div class="triage-label-simple-inner">
      <img class="triage-label-qr" src="${escapeHtml(item.qrDataUrl)}" alt="QR Code ${escapeHtml(item.code)}" />
      ${sku ? code39Svg(sku) : '<div class="triage-label-empty-barcode"></div>'}
      <strong>${escapeHtml(sku || "-")}</strong>
      <span class="triage-label-simple-code">${escapeHtml(item.code || "-")}</span>
      <span class="triage-label-simple-destination${triageLabelIsNaoLiga(item) ? " is-route" : ""}">${triageLabelIsNaoLiga(item) ? "" : "Destino: "}${escapeHtml(destination)}</span>
      <span class="triage-label-simple-footer">${escapeHtml(footer)}</span>
    </div>
  `;
}

function triageLabelCompleteBarcodeBlock(label, value, { format = "code39" } = {}) {
  const text = String(value || "").trim();
  if (!text) return "";
  const barcodeMarkup = format === "ean13" ? ean13Svg(text) : code39Svg(text);
  return `
    <div class="triage-label-complete-barcode">
      <div>
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(text)}</strong>
      </div>
      ${barcodeMarkup}
    </div>
  `;
}

function triageLabelCompleteMeta(item = {}) {
  const createdAt = item.createdAt ? new Date(item.createdAt) : null;
  const date = createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt.toLocaleDateString("pt-BR") : "-";
  const time = createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "-";
  const responsible = triageResponsibleUser(item);
  const operator = responsible?.operatorCode ? `#${responsible.operatorCode}` : triageOperatorLabel(item);
  return [
    ["Data", date],
    ["Horario", time],
    ["Cod. operador", operator],
    // Nao liga: a rota ja diz o diagnostico e os destinos, na linha larga do diagnostico (sem linha a mais, para nao empurrar os codigos de barras).
    ["Destino", triageLabelIsNaoLiga(item) ? "" : (item.destination ? destinationLabel(item.destination) : "")],
    ["Diagnostico", triageLabelIsNaoLiga(item) ? TRIAGE_LABEL_NAO_LIGA_ROUTE : (item.diagnosisCondition ? triageDiagnosisConditionLabel(item.diagnosisCondition) : "")]
  ].filter(([, value]) => value && value !== "-").map(([label, value]) => `
    <div${label === "Diagnostico" ? ` class="triage-label-complete-meta-wide${triageLabelIsNaoLiga(item) ? " is-route" : ""}"` : ""}>
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(String(value))}</strong>
    </div>
  `).join("");
}

// TVzinha vazada ao lado do horario/destino: o operador marca a caneta onde esta a avaria da tela.
// Medidas em mm (viewBox = tamanho impresso); traco preto grosso o bastante para a impressora termica.
function triageLabelCompleteTvOutline() {
  return `
    <svg class="triage-label-complete-tv" viewBox="0 0 28 19" role="img" aria-label="Contorno de TV para marcar a avaria" fill="none" stroke="#111" stroke-linejoin="round" stroke-linecap="round">
      <rect class="triage-label-complete-tv-frame" x="0.3" y="0.3" width="27.4" height="15.6" rx="1" stroke-width="0.45" />
      <rect class="triage-label-complete-tv-screen" x="1.4" y="1.4" width="25.2" height="13.4" stroke-width="0.3" />
      <path class="triage-label-complete-tv-stand" d="M12.5 15.9 L11.5 18.3 M15.5 15.9 L16.5 18.3 M8.5 18.4 H19.5" stroke-width="0.45" />
    </svg>
  `;
}

// Quadradinhos vazios para o operador marcar a caneta o que acompanha o produto (nada fica gravado no laudo).
const TRIAGE_LABEL_CHECKLIST = ["Cabo/Fonte", "Controle", "Manuais", "Base/Pé"];

function triageLabelCompleteChecklist() {
  return `
    <div class="triage-label-complete-checklist">
      ${TRIAGE_LABEL_CHECKLIST.map((label) => `<div><i></i><strong>${escapeHtml(label)}</strong></div>`).join("")}
    </div>
  `;
}

function triageLabelCompleteBarcodes(item = {}) {
  return [
    triageLabelCompleteBarcodeBlock("SKU", item.sku),
    triageLabelCompleteBarcodeBlock("EAN", item.ean, { format: "ean13" }),
    triageLabelCompleteBarcodeBlock("ASIN/COD ML", triageLabelCodigoMl(item)),
    triageLabelCompleteBarcodeBlock("N. serie", item.serial)
  ].filter(Boolean).join("") || `
    <div class="triage-label-complete-barcode is-empty">
      <div>
        <span>Codigo</span>
        <strong>${escapeHtml(item.code || "-")}</strong>
      </div>
      ${code39Svg(item.code || "")}
    </div>
  `;
}

function triageLabelCompleteMarkup(item = {}) {
  const qr = item.qrDataUrl
    ? `<div class="triage-label-complete-qr-box">
        <img class="triage-label-qr" src="${escapeHtml(item.qrDataUrl)}" alt="QR Code do laudo ${escapeHtml(item.code || "")}" />
        <small>Laudo</small>
      </div>`
    : "";
  return `
    <div class="triage-label-complete-inner">
      <div class="triage-label-complete-head">
        <div class="triage-label-complete-head-main">
          <span>Etiqueta completa</span>
          <strong>${escapeHtml(item.code || "-")}</strong>
        </div>
        ${qr}
      </div>
      <p class="triage-label-complete-desc">${escapeHtml(item.descricao || "Produto sem descricao")}</p>
      <div class="triage-label-complete-meta">
        ${triageLabelCompleteMeta(item)}
        ${triageLabelCompleteTvOutline()}
      </div>
      ${triageLabelCompleteChecklist()}
      <div class="triage-label-complete-codes">
        ${triageLabelCompleteBarcodes(item)}
      </div>
    </div>
  `;
}

// Etiqueta de leilao: so o QR do laudo publico e o codigo de barras do SKU (Code 128), com o SKU
// escrito embaixo. Descricao, EAN, codigo e grade ficam no laudo do QR: na 60x40 apertavam tudo e
// o leitor nao lia.
function triageLabelAuctionMarkup(item = {}) {
  const sku = String(item.sku || "").trim();
  return `
    <div class="triage-label-simple-inner triage-label-auction-inner">
      <img class="triage-label-qr" src="${escapeHtml(item.publicQrDataUrl || "")}" alt="QR Code laudo ${escapeHtml(item.code)}" />
      ${sku ? code128Svg(sku) : '<div class="triage-label-empty-barcode"></div>'}
      <strong>${escapeHtml(sku || "-")}</strong>
    </div>
  `;
}

function triageLabelMarkup(item = {}) {
  if (item.leilao === true) {
    const auction = triageLabelAuctionMarkup(item);
    return `
    <div class="triage-label-simple triage-label-auction">${auction}</div>
    <div class="triage-label-complete triage-label-auction">${auction}</div>
  `;
  }
  return `
    <div class="triage-label-simple">${triageLabelSimpleMarkup(item)}</div>
    <div class="triage-label-complete">${triageLabelCompleteMarkup(item)}</div>
  `;
}

function safeTriageLabelMarkup(item = {}) {
  try {
    return triageLabelMarkup(item);
  } catch (error) {
    const destination = triageLabelSimpleDestination(item);
    const footer = triageLabelSimpleFooter(item);
    return `
      <div class="triage-label-simple">
        <div class="triage-label-simple-inner">
          <img class="triage-label-qr" src="${escapeHtml(item.qrDataUrl || "")}" alt="QR Code ${escapeHtml(item.code || "")}" />
          ${item.sku ? code39Svg(item.sku) : '<div class="triage-label-empty-barcode"></div>'}
          <strong>${escapeHtml(item.sku || "-")}</strong>
          <span class="triage-label-simple-code">${escapeHtml(item.code || "-")}</span>
          <span class="triage-label-simple-destination">Destino: ${escapeHtml(destination)}</span>
          <span class="triage-label-simple-footer">${escapeHtml(footer)}</span>
        </div>
      </div>
      <div class="triage-label-complete"></div>
    `;
  }
}

async function printTriageLabel(mode = "simple") {
  if (!$("#triageLabelPrintable")) return;
  const auctionBlock = $("#triageLabelPrintable").dataset.auctionBlock || "";
  if (auctionBlock) {
    const message = $("#triageDetailMessage");
    if (message) {
      message.style.color = "";
      message.textContent = auctionBlock;
    }
    return;
  }
  const complete = mode === "complete";
  finishTriageLabelPrint();
  $("#triageLabelPrintable").classList.toggle("triage-label-mode-complete", complete);
  document.body.classList.add("printing-triage-label");
  document.body.classList.toggle("printing-triage-label-complete", complete);
  document.documentElement.classList.toggle("printing-triage-label-complete", complete);
  if (complete) appendTriageCompletePrintStyle();
  await waitForPrintableImages($("#triageLabelPrintable"));
  window.print();
  setTimeout(finishTriageLabelPrint, 250);
  triageLabelPrintFallbackTimer = setTimeout(finishTriageLabelPrint, LABEL_PRINT_FALLBACK_MS);
}

function renderTriageDetail(item, { openEdit = false, focusSelector = null } = {}) {
  const detail = $("#triageDetail");
  const deleteButton = item.canDelete
    ? `<button type="button" class="danger ghost" data-delete-triage-item>Excluir etiqueta</button>`
    : "";
  const printButton = canPrintTriageLabel(item) && item.leilao
    ? `<button type="button" data-print-triage-label="simple">Etiqueta de leilao</button>`
    : canPrintTriageLabel(item)
    ? `<button type="button" data-print-triage-label="simple">Simples 60x40</button><button type="button" data-print-triage-label="complete">Completa 100x150</button>`
    : "";
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="triage-detail-grid">
      <div class="triage-label-preview" id="triageLabelPrintable" data-auction-block="${escapeHtml(item.auctionPrintBlock || "")}">
        ${safeTriageLabelMarkup(item)}
      </div>
      <div class="triage-info">
        <div class="detail-heading">
          <div>
            <span class="muted">Identificacao interna</span>
            <h2>${escapeHtml(item.code)}</h2>
          </div>
          <button type="button" class="ghost" data-toggle-triage-edit>${openEdit ? "Fechar edicao" : "Editar dados"}</button>
        </div>
        <dl class="triage-fields">
          <div><dt>Status</dt><dd>${triageStatusLabel(item)}</dd></div>
          <div><dt>Destino</dt><dd>${escapeHtml(item.destination || "Nao definido")}</dd></div>
          <div><dt>Descricao</dt><dd>${escapeHtml(item.descricao || "-")}</dd></div>
          <div><dt>SKU</dt><dd>${escapeHtml(item.sku || "-")}</dd></div>
          <div><dt>Grade esperada</dt><dd>${escapeHtml(triageExpectedGradeLabel(item))}</dd></div>
          <div><dt>Grade avaliada</dt><dd>${escapeHtml(item.gradeAvaliada || "-")}</dd></div>
          <div><dt>Comparacao grade</dt><dd>${escapeHtml(triageGradeComparisonLabel(item.gradeComparacao))}</dd></div>
          <div><dt>EAN</dt><dd>${escapeHtml(item.ean || "-")}</dd></div>
          <div><dt>ASIN/COD ML</dt><dd>${escapeHtml(item.asin || "-")}</dd></div>
          <div><dt>Serial</dt><dd>${escapeHtml(item.serial || "-")}</dd></div>
          <div><dt>Lacre de seguranca</dt><dd>${escapeHtml(item.securitySealCode || "-")}</dd></div>
          <div><dt>Dimensao caixa</dt><dd>${escapeHtml(boxDimensionsLabel(item))}</dd></div>
          <div><dt>Peso caixa</dt><dd>${escapeHtml(boxWeightLabel(item))}</dd></div>
          <div><dt>Entrada</dt><dd>${formatDateTime(item.createdAt)}</dd></div>
          ${item.diagnosisCondition ? `<div><dt>Diagnostico</dt><dd>${escapeHtml(triageDiagnosisConditionLabel(item.diagnosisCondition))}</dd></div>` : ""}
          ${item.diagnosedAt ? `<div><dt>Operador ultimo laudo</dt><dd>${escapeHtml(triageDiagnosedByLabel(item))}</dd></div>` : ""}
        </dl>
        ${triageTransferSummaryMarkup(item.triageTransfer, item.code)}
        <div class="settings-actions">
          <a class="button-link" href="${escapeHtml(item.statusUrl)}" target="_blank" rel="noreferrer">Abrir status</a>
          ${printButton}
          ${deleteButton}
        </div>
      </div>
      ${triageDiagnosisFormMarkup(item)}
    </section>
    ${triageSaleMarkup(item)}
    ${triageDiagnosisPhotoMarkup(item.diagnosisPhoto, item.code)}
    ${triageDiagnosisHistoryMarkup(item.diagnosisHistory, item.code)}
    <form class="triage-edit-form ${openEdit ? "" : "hidden"}" data-triage-code="${escapeHtml(item.code)}">
      <div class="panel-heading">
        <span class="muted">Dados da etiqueta</span>
        <h3>Editar identificacao e informacoes</h3>
      </div>
      <label>Identificacao interna<input name="code" value="${escapeHtml(item.code)}" required /></label>
      <label>Descricao<input name="descricao" value="${escapeHtml(item.descricao || "")}" /></label>
      <label>SKU<input name="sku" value="${escapeHtml(item.sku || "")}" /></label>
      <label>Grade avaliada<input name="gradeAvaliada" value="${escapeHtml(item.gradeAvaliada || "")}" maxlength="20" placeholder="A, B, C ou D" /></label>
      <label>EAN<input name="ean" value="${escapeHtml(item.ean || "")}" /></label>
      <label>ASIN/COD ML<input name="asin" value="${escapeHtml(item.asin || "")}" /></label>
      <label>Codigo produto<input name="productCode" value="${escapeHtml(item.productCode || "")}" /></label>
      <label>Codigo Bling 2<input name="codigoBling2" value="${escapeHtml(item.codigoBling2 || "")}" /></label>
      <label>Serial<input name="serial" value="${escapeHtml(item.serial || "")}" /></label>
      <label>Lacre de seguranca<input name="securitySealCode" value="${escapeHtml(item.securitySealCode || "")}" /></label>
      <label>Altura caixa (cm)<input name="alturaCaixa" inputmode="decimal" value="${escapeHtml(item.alturaCaixa || "")}" /></label>
      <label>Largura caixa (cm)<input name="larguraCaixa" inputmode="decimal" value="${escapeHtml(item.larguraCaixa || "")}" /></label>
      <label>Comprimento caixa (cm)<input name="comprimentoCaixa" inputmode="decimal" value="${escapeHtml(item.comprimentoCaixa || "")}" /></label>
      <label>Peso caixa (kg)<input name="pesoCaixa" inputmode="decimal" value="${escapeHtml(item.pesoCaixa || "")}" /></label>
      <div class="settings-actions">
        <button type="submit">Salvar dados</button>
        <button type="button" class="ghost" data-cancel-triage-edit>Cancelar</button>
      </div>
      <p class="message" id="triageEditMessage"></p>
    </form>
  `;
  if (openEdit) {
    setTimeout(() => {
      const selector = focusSelector || 'input[name="ean"]';
      detail.querySelector(`.triage-edit-form ${selector}`)?.focus();
    }, 0);
  }
}

function renderTriageItemView(item) {
  const detail = $("#triageDetail");
  const canEditDiagnosis = Boolean(state.user?.triageAccess);
  detail.classList.remove("empty");
  detail.innerHTML = `
    <section class="triage-readonly-view">
      <div class="detail-heading">
        <span class="muted">Visualizacao da etiqueta</span>
        <h2>${escapeHtml(item.code)}</h2>
      </div>
      ${canEditDiagnosis ? triageDiagnosisFormMarkup(item, { qrMode: true }) : ""}
      ${triageTransferSummaryMarkup(item.triageTransfer, item.code)}
      ${triageSaleMarkup(item, canEditDiagnosis)}
      ${triageDiagnosisPhotoMarkup(item.diagnosisPhoto, item.code)}
      <dl class="triage-fields">
        <div><dt>Status</dt><dd>${triageStatusLabel(item)}</dd></div>
        <div><dt>Destino</dt><dd>${escapeHtml(item.destination || "Nao definido")}</dd></div>
        <div><dt>Descricao</dt><dd>${escapeHtml(item.descricao || "-")}</dd></div>
        <div><dt>SKU</dt><dd>${escapeHtml(item.sku || "-")}</dd></div>
        <div><dt>Grade esperada</dt><dd>${escapeHtml(triageExpectedGradeLabel(item))}</dd></div>
        <div><dt>Grade avaliada</dt><dd>${escapeHtml(item.gradeAvaliada || "-")}</dd></div>
        <div><dt>Comparacao grade</dt><dd>${escapeHtml(triageGradeComparisonLabel(item.gradeComparacao))}</dd></div>
        <div><dt>EAN</dt><dd>${escapeHtml(item.ean || "-")}</dd></div>
        <div><dt>ASIN/COD ML</dt><dd>${escapeHtml(item.asin || "-")}</dd></div>
        <div><dt>Serial</dt><dd>${escapeHtml(item.serial || "-")}</dd></div>
        <div><dt>Lacre de seguranca</dt><dd>${escapeHtml(item.securitySealCode || "-")}</dd></div>
        <div><dt>Dimensao caixa</dt><dd>${escapeHtml(boxDimensionsLabel(item))}</dd></div>
        <div><dt>Peso caixa</dt><dd>${escapeHtml(boxWeightLabel(item))}</dd></div>
        <div><dt>Entrada</dt><dd>${formatDateTime(item.createdAt)}</dd></div>
        ${item.diagnosisCondition ? `<div><dt>Diagnostico</dt><dd>${escapeHtml(triageDiagnosisConditionLabel(item.diagnosisCondition))}</dd></div>` : ""}
        ${item.diagnosedAt ? `<div><dt>Diagnostico em</dt><dd>${formatDateTime(item.diagnosedAt)}</dd></div>` : ""}
        ${item.diagnosedAt ? `<div><dt>Operador ultimo laudo</dt><dd>${escapeHtml(triageDiagnosedByLabel(item))}</dd></div>` : ""}
        ${item.diagnosis ? `<div class="wide-field"><dt>Descricao do diagnostico</dt><dd>${escapeHtml(item.diagnosis)}</dd></div>` : ""}
      </dl>
    </section>
  `;
}

function triageTransferSummaryMarkup(transfer, triageCode = "") {
  if (!transfer?.id) return "";
  const complete = ["ready_sync", "divergent", "synced"].includes(transfer.status);
  const directPlacement = transfer.wmsEnabled && !complete && /^LAB-\d{8}-\d{6}$/.test(triageCode);
  const receivePath = transferReceivePath(transfer) + (directPlacement ? `?laudo=${encodeURIComponent(triageCode)}` : "");
  const actionLabel = transfer.wmsEnabled ? complete ? "Ver entrada WMS" : directPlacement ? "Aceitar transferencia" : "Alocar produto" : complete ? "Ver estrutura de estoque" : "Aceitar entrada fisica";
  const action = userCanAcceptTransfer(transfer)
    ? `<a class="button-link primary-action" href="${escapeHtml(receivePath)}">${actionLabel}</a>`
    : "";
  return `
    <section class="triage-transfer-summary">
      <div>
        <span class="muted">Transferencia gerada pela triagem</span>
        <strong>${escapeHtml(transfer.depositoOrigem || "-")} -> ${escapeHtml(transfer.depositoDestino || "-")}</strong>
        <small>${escapeHtml(transferStatusLabel(transfer.status, transfer))} - ${Number(transfer.totalReceived || 0)}/${Number(transfer.totalPlanned ?? transfer.totalQty ?? 0)} ${transfer.wmsEnabled ? "alocado" : "recebido"}</small>
      </div>
      ${action}
    </section>
  `;
}

function transferReceivePath(lot) {
  const suffix = lot?.wmsEnabled ? "wms" : lot?.source === "triage" ? "aceite" : "loja";
  return `/transferencias/${encodeURIComponent(lot?.id || "")}/${suffix}`;
}

function packagePhotoPreviewMarkup(value) {
  return triagePhotoList(value).map((photo, index) => `<div><img class="transfer-row-photo" src="${escapeHtml(photo)}" alt="Foto ${index + 1} do pacote" /><button type="button" class="ghost" data-remove-package-photo="${index}">Remover foto ${index + 1}</button></div>`).join("");
}

async function readPackagePhotos(form) {
  const input = form.elements.packagePhotoFile;
  const files = Array.from(input.files || []);
  if (!files.length) return form.elements.packagePhoto.value;
  const photos = [...triagePhotoList(form.elements.packagePhoto.value), ...await Promise.all(files.map(imageFileToDataUrl))];
  const value = triagePhotoValue(photos);
  if (value.length > 7 * 1024 * 1024) throw new Error("As fotos do pacote devem somar ate 5 MB. Escolha imagens menores.");
  form.elements.packagePhoto.value = value;
  input.value = "";
  form.querySelector('[data-package-photo-preview]').innerHTML = packagePhotoPreviewMarkup(value);
  return value;
}

function triageSaleMarkup(item, editable = true) {
  const photo = item.packagePhoto || "";
  return `<section class="triage-sale-section"><h3>Venda Mercado Livre</h3>
    ${editable ? `<form class="triage-sale-form" data-triage-code="${escapeHtml(item.code)}">
      <label>Numero da venda (opcional)<input name="mercadoLivreSaleNumber" inputmode="numeric" pattern="[0-9]*" maxlength="40" value="${escapeHtml(item.mercadoLivreSaleNumber || '')}" placeholder="Ex.: 2000012345678900" /></label>
      <label>Fotos do pacote (opcional)<input name="packagePhotoFile" type="file" accept="image/png,image/jpeg,image/webp" multiple /></label>
      <input type="hidden" name="packagePhoto" value="${escapeHtml(photo)}" />
      <div data-package-photo-preview>${packagePhotoPreviewMarkup(photo)}</div>
      <button type="submit">Salvar venda e pacote</button><p class="message" data-sale-message></p>
    </form>` : `<p>Numero da venda: ${escapeHtml(item.mercadoLivreSaleNumber || '-')}</p>${triagePhotoList(photo).map((entry, index) => `<figure class="triage-diagnosis-photo"><img src="${escapeHtml(entry)}" alt="Foto ${index + 1} do pacote" />${triagePhotoDownloadLink(entry, `pacote-${item.code}-${index + 1}`)}</figure>`).join('')}`}
  </section>`;
}

function triageDiagnosisPhotoFormMarkup(item) {
  return `
    <form class="triage-diagnosis-form triage-photo-only-form" data-triage-code="${escapeHtml(item.code)}" data-had-photo="${item.diagnosisPhoto ? "1" : ""}">
      <div class="panel-heading">
        <span class="muted">Laudo ${escapeHtml(item.code)}</span>
        <h3>Adicionar fotos ao laudo</h3>
      </div>
      <input type="hidden" name="diagnosisCondition" value="${escapeHtml(item.diagnosisCondition || "")}" />
      <input type="hidden" name="diagnosis" value="${escapeHtml(item.diagnosis || "")}" />
      <input type="hidden" name="destination" value="${escapeHtml(item.destination || "")}" />
      <input type="hidden" name="gradeAvaliada" value="${escapeHtml(item.gradeAvaliada || "")}" />
      <input type="hidden" name="diagnosisPhoto" value="${escapeHtml(item.diagnosisPhoto || "")}" />
      <input type="hidden" name="photoOnly" value="1" />
      <label>Fotos do laudo
        <input name="diagnosisPhotoFile" type="file" accept="image/png,image/jpeg,image/webp" multiple />
      </label>
      ${celularConectarButtonMarkup()}
      ${triageVideosMarkup(item)}
      <div class="triage-photo-preview ${item.diagnosisPhoto ? "" : "hidden"}" data-triage-photo-preview>
        ${triagePhotoPreviewMarkup(item.diagnosisPhoto)}
      </div>
      <button type="submit">Salvar foto na ${escapeHtml(item.code)}</button>
      <p class="message" id="triageDetailMessage"></p>
    </form>
  `;
}

function triageDiagnosisFormMarkup(item, { qrMode = false } = {}) {
  const settings = state.triageTransferSettings || defaultTriageTransferSettings();
  const diagnosisOptions = ensureSelectedOption(settings.diagnosisOptions || [], item.diagnosisCondition, triageDiagnosisConditionLabel(item.diagnosisCondition));
  const selectedRule = triageDiagnosisRule(item.diagnosisCondition);
  const automaticDestination = selectedRule?.destination || item.destination || "";
  const automaticDestinationLabel = automaticDestination ? destinationLabel(automaticDestination) : "Selecione um diagnostico";
  return `
    <form class="triage-diagnosis-form ${qrMode ? "triage-qr-diagnosis-form" : ""}" data-triage-code="${escapeHtml(item.code)}" data-had-photo="${item.diagnosisPhoto ? "1" : ""}">
      <div class="panel-heading">
        <span class="muted">${qrMode ? "QR Code" : "Diagnostico"} ${escapeHtml(item.code)}</span>
        <h3>${qrMode ? "Atualizar laudo" : "Saida do teste"}</h3>
      </div>
      <label>Numero de serie<input name="serial" value="${escapeHtml(item.serial || "")}" required autocomplete="off" placeholder="Bipe ou digite o serial/IMEI" /></label>
      <label>Lacre de seguranca<input name="securitySealCode" value="${escapeHtml(item.securitySealCode || "")}" autocomplete="off" placeholder="Bipe o lacre quando utilizado" /></label>
      <label>Diagnostico
        <select name="diagnosisCondition" required>
          <option value="">Selecione</option>
          ${diagnosisOptions.map((option) => `<option value="${escapeHtml(option.code)}" ${item.diagnosisCondition === option.code ? "selected" : ""}>${escapeHtml(option.label || option.code)}</option>`).join("")}
        </select>
      </label>
      <label>Grade avaliada<input name="gradeAvaliada" value="${escapeHtml(item.gradeAvaliada || "")}" maxlength="20" placeholder="A, B, C ou D" /></label>
      ${triageGradeExpectationMarkup(item)}
      <label>Descricao do diagnostico<textarea name="diagnosis" rows="4">${escapeHtml(item.diagnosis || "")}</textarea></label>
      <input type="hidden" name="destination" value="${escapeHtml(automaticDestination)}" />
      <div class="readonly-field" data-triage-auto-destination>
        <span>Destino automatico</span>
        <strong>${escapeHtml(automaticDestinationLabel)}</strong>
      </div>
      <input type="hidden" name="diagnosisPhoto" value="${escapeHtml(item.diagnosisPhoto || "")}" />
      <label>Fotos do laudo
        <input name="diagnosisPhotoFile" type="file" accept="image/png,image/jpeg,image/webp" multiple />
      </label>
      ${celularConectarButtonMarkup()}
      ${triageVideosMarkup(item)}
      <p class="message" id="triageDetailMessage"></p>
      <div class="triage-photo-preview ${item.diagnosisPhoto ? "" : "hidden"}" data-triage-photo-preview>
        ${triagePhotoPreviewMarkup(item.diagnosisPhoto)}
      </div>
      <button type="submit">${qrMode ? "Salvar laudo" : "Salvar diagnostico"} da ${escapeHtml(item.code)}</button>
    </form>
  `;
}

function triageExpectedGradeLabel(item = {}) {
  return item.gradeEsperada || (item.gradeEsperadaLista || []).join(", ") || "-";
}

function triageGradeComparisonLabel(status) {
  const value = String(status || "").trim();
  if (value === "igual") return "Bateu com esperado";
  if (value === "melhor") return "Melhor que esperado";
  if (value === "pior") return "Pior que esperado";
  if (value === "divergente") return "Divergente";
  if (value === "pendente") return "Aguardando grade avaliada";
  return "Sem grade esperada";
}

function triageGradeExpectationMarkup(item = {}) {
  const expected = triageExpectedGradeLabel(item);
  const comparison = triageGradeComparisonLabel(item.gradeComparacao);
  return `
    <div class="readonly-field triage-grade-comparison">
      <span>Grade esperada</span>
      <strong>${escapeHtml(expected)}</strong>
      <small>${escapeHtml(comparison)}</small>
    </div>
  `;
}

function triageDiagnosisRule(condition) {
  const code = normalizeCodigoMl(condition);
  return (state.triageTransferSettings?.diagnosisOptions || []).find((option) => option.code === code) || null;
}

function updateTriageAutomaticDestination(form, condition) {
  const rule = triageDiagnosisRule(condition);
  const destination = rule?.destination || "";
  const destinationInput = form?.elements?.destination;
  if (destinationInput) destinationInput.value = destination;
  const preview = form?.querySelector("[data-triage-auto-destination] strong");
  if (preview) preview.textContent = destination ? destinationLabel(destination) : "Selecione um diagnostico";
}

function ensureSelectedOption(options = [], selectedCode = "", selectedLabel = "") {
  const selected = normalizeCodigoMl(selectedCode);
  const normalized = (options || []).map((option) => ({
    ...option,
    code: normalizeCodigoMl(option.code),
    label: String(option.label || option.code || "").trim()
  })).filter((option) => option.code);
  if (selected && !normalized.some((option) => option.code === selected)) normalized.push({ code: selected, label: selectedLabel || selected });
  return normalized;
}

function boxDimensionsLabel(item = {}) {
  const altura = String(item.alturaCaixa || "").trim();
  const largura = String(item.larguraCaixa || "").trim();
  const comprimento = String(item.comprimentoCaixa || "").trim();
  return altura || largura || comprimento ? `${altura || "-"} x ${largura || "-"} x ${comprimento || "-"} cm` : "-";
}

function boxWeightLabel(item = {}) {
  const peso = String(item.pesoCaixa || "").trim();
  return peso ? `${peso} kg` : "-";
}

function triagePhotoList(value) {
  if (!value) return [];
  try { return String(value).trim().startsWith('[') ? JSON.parse(value) : [value]; } catch { return []; }
}
function triagePhotoValue(photos) { return photos.length > 1 ? JSON.stringify(photos) : photos[0] || ''; }
function triagePhotoPreviewMarkup(value) {
  return triagePhotoList(value).map((photo, index) => `<div><img src="${escapeHtml(photo)}" alt="Foto ${index + 1} do laudo" /><button type="button" class="ghost" data-remove-triage-photo="${index}">Remover foto ${index + 1}</button></div>`).join('');
}
function triageDiagnosisPhotoMarkup(photo, code = "") {
  if (!photo) return "";
  if (triagePhotoList(photo).length > 1) return triagePhotoList(photo).map((entry, index) => triageDiagnosisPhotoMarkup(entry, `${code}-${index + 1}`)).join("");
  return `
    <figure class="triage-diagnosis-photo">
      <img src="${escapeHtml(photo)}" alt="Foto do laudo" />
      <figcaption>Foto do laudo</figcaption>
      ${triagePhotoDownloadLink(photo, `laudo-${code || "foto"}`)}
    </figure>
  `;
}

// Foto em data URL baixa direto; URL externa abre em outra aba (o navegador ignora download cross-origin).
function triagePhotoDownloadLink(photo, baseName) {
  const extension = String(photo).match(/^data:image\/(png|jpe?g|webp)/i)?.[1]?.toLowerCase().replace("jpeg", "jpg") || "jpg";
  const fileName = `${String(baseName).replace(/[^a-z0-9_-]+/gi, "-")}.${extension}`;
  return `<a class="button-link triage-photo-download" href="${escapeHtml(photo)}" download="${escapeHtml(fileName)}" target="_blank" rel="noopener">Baixar foto</a>`;
}

function triageDiagnosisHistoryMarkup(history = [], code = "") {
  if (!Array.isArray(history) || !history.length) return "";
  return `
    <section class="triage-history">
      <div class="panel-heading">
        <span class="muted">Historico</span>
        <h3>Laudos do produto</h3>
      </div>
      ${history.map((event) => `
        <article class="triage-history-item">
          <div class="triage-history-meta">
            <strong>${formatDateTime(event.createdAt)}</strong>
            <span>${escapeHtml(triageHistoryOperatorLabel(event))}</span>
            ${event.diagnosisCondition ? `<small>${escapeHtml(triageDiagnosisConditionLabel(event.diagnosisCondition))}</small>` : ""}
            ${event.destination ? `<small>${escapeHtml(event.destination)}</small>` : ""}
          </div>
          <p>${escapeHtml(event.diagnosis || "-")}</p>
          ${triageDiagnosisPhotoMarkup(event.diagnosisPhoto, `historico-${code}-${event.createdAt}`)}
        </article>
      `).join("")}
    </section>
  `;
}

function triageHistoryOperatorLabel(event) {
  const user = event?.operatorUser;
  if (user?.name && user?.email) return `${user.name} (${user.email})`;
  return user?.name || user?.email || "Usuario principal";
}

function triageDiagnosisConditionLabel(value) {
  const code = String(value || "").trim().toUpperCase();
  // O codigo do laudo nasce no cadastro e nao muda ao renomear (ex.: OK_COM_DETALHES pode se chamar "Nao Esquenta").
  // Por isso o nome vem sempre da configuracao da conta; a lista fixa abaixo e so o ultimo recurso.
  const accountLabel = (state.triageDiagnosisLabels || []).find((item) => String(item.code || "").trim().toUpperCase() === code);
  if (accountLabel?.label) return accountLabel.label;
  const configured = (state.triageTransferSettings?.diagnosisOptions || []).find((item) => item.code === code);
  if (configured?.label) return configured.label;
  const labels = {
    OK_VENDA_INTERNET: "OK venda internet",
    OK_VENDA_DIRETA: "OK venda direta",
    OK_COM_DETALHES: "OK com detalhes",
    RMA: "RMA",
    OK_FUNCIONANDO: "OK funcionando",
    FUNCIONANDO_COM_DETALHES: "Funcionando com detalhes",
    NAO_LIGA: "Nao liga",
    QUEBRADO_DANIFICADO: "Quebrado/danificado"
  };
  return labels[code] || value || "-";
}

async function handleTriageDetailChange(event) {
  const packageInput = event.target.closest('input[name="packagePhotoFile"]');
  if (packageInput) {
    const message = packageInput.form.querySelector('[data-sale-message]');
    try { await readPackagePhotos(packageInput.form); message.textContent = ""; }
    catch (error) { packageInput.value = ""; message.textContent = error.message; }
    return;
  }
  const diagnosisSelect = event.target.closest('select[name="diagnosisCondition"]');
  if (diagnosisSelect) {
    updateTriageAutomaticDestination(diagnosisSelect.form, diagnosisSelect.value);
    return;
  }
  const input = event.target.closest('input[name="diagnosisPhotoFile"]');
  if (!input) return;
  const form = input.form;
  const message = $("#triageDetailMessage");
  try {
    const photo = await readTriageDiagnosisPhoto(form);
    updateTriagePhotoPreview(form, photo);
    if (message) message.textContent = "";
  } catch (error) {
    input.value = "";
    updateTriagePhotoPreview(form, form?.elements?.diagnosisPhoto?.value || "");
    if (message) message.textContent = error.message;
  }
}

async function readTriageDiagnosisPhoto(form) {
  const fileInput = form?.elements?.diagnosisPhotoFile;
  const hiddenInput = form?.elements?.diagnosisPhoto;
  const files = Array.from(fileInput?.files || []);
  if (!files.length) return hiddenInput?.value || "";
  const photos = [...triagePhotoList(hiddenInput?.value), ...await Promise.all(files.map(imageFileToDataUrl))];
  const photo = triagePhotoValue(photos);
  if (photo.length > 7 * 1024 * 1024) throw new Error("As fotos devem somar ate 5 MB. Escolha imagens menores.");
  if (hiddenInput) hiddenInput.value = photo;
  fileInput.value = "";
  return photo;
}

async function imageFileToDataUrl(file) {
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) throw new Error("Escolha uma imagem JPG, PNG ou WebP.");
  if (file.size > 12 * 1024 * 1024) throw new Error("A foto deve ter ate 12 MB antes da compactacao.");
  const source = await readFileAsDataUrl(file);
  const image = await loadImage(source);
  const maxSide = 1280;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
  canvas.height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  if (dataUrl.length > 7 * 1024 * 1024) throw new Error("A foto ficou grande demais. Tente uma imagem menor.");
  return dataUrl;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result || "")));
    reader.addEventListener("error", () => reject(new Error("Nao foi possivel ler a foto.")));
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image));
    image.addEventListener("error", () => reject(new Error("Nao foi possivel abrir a imagem.")));
    image.src = src;
  });
}

function updateTriagePhotoPreview(form, photo) {
  if (form) form.dataset.photoChanged = "1";
  const preview = form?.querySelector("[data-triage-photo-preview]");
  const hiddenInput = form?.elements?.diagnosisPhoto;
  if (hiddenInput) hiddenInput.value = photo || "";
  if (!preview) return;
  preview.classList.toggle("hidden", !photo);
  preview.innerHTML = triagePhotoPreviewMarkup(photo);
}

// Celular tira foto do laudo: pareamento por QR (um por aba) e poll das fotos enquanto ha form de laudo na tela.
const CELULAR_RENOVAR_MS = 9 * 60_000;
const CELULAR_POLL_MS = 1500;

function celularConectarLabel() {
  return state.celular?.conectado ? "📱 Celular conectado" : "📱 Conectar celular";
}

function celularConectarButtonMarkup() {
  return `<button type="button" class="ghost celular-conectar-button" data-celular-conectar>${celularConectarLabel()}</button>`;
}

// Videos curtos do laudo (so uso interno, apagados apos 60 dias): salvos na hora pelo celular, direto no banco.
function triageVideosMarkup(item) {
  return `<div class="triage-videos hidden" data-triage-videos data-triage-code="${escapeHtml(item.code)}"></div>`;
}

function triageVideoSizeLabel(size) {
  return `${(Number(size || 0) / 1048576).toFixed(1).replace(".", ",")} MB`;
}

function triageVideosListMarkup(videos) {
  return `
    <strong>🎥 Vídeos</strong>
    <p class="muted">Salvos na hora (não esperam o Salvar), só para uso interno. Apagados automaticamente após 60 dias.</p>
    ${videos.map((video, index) => `
      <div class="triage-video-item" data-video-id="${escapeHtml(video.id)}">
        <span>Vídeo ${index + 1} · ${triageVideoSizeLabel(video.size)} · ${new Date(video.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
        <button type="button" class="ghost" data-video-ver="${escapeHtml(video.id)}">▶ Ver</button>
        <button type="button" class="ghost" data-video-remover="${escapeHtml(video.id)}">Remover</button>
      </div>`).join("")}`;
}

async function loadTriageVideos(box) {
  const code = normalizeCode(box?.dataset.triageCode);
  if (!code) return;
  try {
    const result = await api(`/api/triagem/videos?laudo=${encodeURIComponent(code)}`);
    if (!box.isConnected) return;
    const videos = result.videos || [];
    box.classList.toggle("hidden", !videos.length);
    box.innerHTML = videos.length ? triageVideosListMarkup(videos) : "";
  } catch {
    // Lista de videos e opcional: erro nao atrapalha o laudo.
  }
}

function hydrateTriageVideos() {
  document.querySelectorAll("[data-triage-videos]:not([data-videos-loaded])").forEach((box) => {
    box.dataset.videosLoaded = "1";
    loadTriageVideos(box);
  });
}

function reloadTriageVideos() {
  document.querySelectorAll("#triageDetail [data-triage-videos]").forEach((box) => loadTriageVideos(box));
}

function closeTriageVideoModal() {
  const modal = document.querySelector(".triage-video-modal");
  if (!modal) return;
  const player = modal.querySelector("video");
  if (player?.src) URL.revokeObjectURL(player.src);
  modal.remove();
}

async function openTriageVideo(id, button) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Carregando...";
  try {
    const response = await fetch(`/api/triagem/videos/${encodeURIComponent(id)}`, withSessionUser({}));
    if (!response.ok) throw new Error("Não foi possível carregar o vídeo.");
    const url = URL.createObjectURL(await response.blob());
    closeTriageVideoModal();
    const modal = document.createElement("div");
    modal.className = "celular-modal triage-video-modal";
    modal.innerHTML = `<div class="celular-modal-box" role="dialog" aria-modal="true">
      <video controls autoplay playsinline style="max-width:100%;max-height:70vh"></video>
      <button type="button" class="ghost" data-video-fechar>Fechar</button>
    </div>`;
    modal.querySelector("video").src = url;
    modal.addEventListener("click", (event) => {
      if (event.target === modal || event.target.closest("[data-video-fechar]")) closeTriageVideoModal();
    });
    document.body.appendChild(modal);
  } catch (error) {
    alert(error.message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function removeTriageVideo(id, box) {
  if (!confirm("Remover este vídeo do laudo? Não dá para desfazer.")) return;
  try {
    await api(`/api/triagem/videos/${encodeURIComponent(id)}`, { method: "DELETE" });
    await loadTriageVideos(box);
  } catch (error) {
    alert(error.message);
  }
}

document.addEventListener("click", (event) => {
  const ver = event.target.closest("[data-video-ver]");
  if (ver) { openTriageVideo(ver.dataset.videoVer, ver); return; }
  const remover = event.target.closest("[data-video-remover]");
  if (remover) removeTriageVideo(remover.dataset.videoRemover, remover.closest("[data-triage-videos]"));
});

new MutationObserver(hydrateTriageVideos).observe(document.documentElement, { childList: true, subtree: true });

function refreshCelularButtons() {
  document.querySelectorAll("[data-celular-conectar]").forEach((button) => { button.textContent = celularConectarLabel(); });
}

function celularForm() {
  const form = document.querySelector("#triageDetail .triage-diagnosis-form");
  return form && form.offsetParent !== null ? form : null;
}

function closeCelularModal() {
  clearTimeout(state.celular?.renovarTimer);
  if (state.celular) state.celular.renovarTimer = null;
  document.querySelector(".celular-modal")?.remove();
}

function clearCelularPareamento() {
  closeCelularModal();
  clearInterval(state.celular?.pollTimer);
  state.celular = null;
  celularPersistir();
  refreshCelularButtons();
}

// Guarda o pareamento da foto na aba (sessionStorage) para sobreviver a recarga da pagina.
const CELULAR_STORAGE = "etiquefacil.celularFoto";

function celularPersistir() {
  const p = state.celular;
  try {
    if (!p) sessionStorage.removeItem(CELULAR_STORAGE);
    else sessionStorage.setItem(CELULAR_STORAGE, JSON.stringify({ token: p.token, url: p.url, expiraEm: p.expiraEm, conectado: p.conectado }));
  } catch { /* sessionStorage indisponivel: segue sem persistir */ }
}

function restaurarCelularPareamento() {
  let salvo = null;
  try { salvo = JSON.parse(sessionStorage.getItem(CELULAR_STORAGE) || "null"); } catch { salvo = null; }
  if (!salvo?.token || !(salvo.expiraEm > Date.now())) return;
  state.celular = { token: salvo.token, url: salvo.url, expiraEm: salvo.expiraEm, conectado: Boolean(salvo.conectado), renovarTimer: null, pollTimer: setInterval(pollCelularFotos, CELULAR_POLL_MS), busy: false };
}

async function gerarCelularPareamento() {
  const result = await api("/api/celular/pareamento", { method: "POST" });
  const anterior = state.celular || {};
  clearInterval(anterior.pollTimer);
  state.celular = { token: result.token, url: result.url, expiraEm: result.expiraEm, conectado: false, renovarTimer: anterior.renovarTimer || null, pollTimer: setInterval(pollCelularFotos, CELULAR_POLL_MS), busy: false };
  celularPersistir();
  return state.celular;
}

function renderCelularModal() {
  const modal = document.querySelector(".celular-modal");
  const img = modal?.querySelector("img");
  if (img && state.celular) img.src = `/api/qr.svg?value=${encodeURIComponent(state.celular.url)}`;
}

async function openCelularPareamento() {
  const form = celularForm();
  const message = form?.querySelector(".message");
  try {
    if (!state.celular || state.celular.expiraEm <= Date.now() + 30_000) await gerarCelularPareamento();
  } catch (error) {
    if (message) message.textContent = error.message;
    return;
  }
  closeCelularModal();
  const modal = document.createElement("div");
  modal.className = "celular-modal";
  modal.innerHTML = `<div class="celular-modal-box" role="dialog" aria-modal="true">
    <h3>📱 Conectar celular</h3>
    <img alt="QR code para conectar o celular" width="260" height="260" />
    <p>Aponte a câmera do celular. O QR vale 10 minutos; depois de conectado, o celular fica ligado enquanto esta tela estiver aberta.</p>
    <button type="button" class="ghost" data-celular-fechar>Fechar</button>
  </div>`;
  modal.addEventListener("click", (event) => {
    if (event.target === modal || event.target.closest("[data-celular-fechar]")) closeCelularModal();
  });
  document.body.appendChild(modal);
  renderCelularModal();
  // Regera a cada 9 min enquanto o modal estiver aberto.
  state.celular.renovarTimer = setTimeout(async function renovar() {
    if (!document.querySelector(".celular-modal")) return;
    try {
      await gerarCelularPareamento();
      renderCelularModal();
      state.celular.renovarTimer = setTimeout(renovar, CELULAR_RENOVAR_MS);
    } catch {
      closeCelularModal();
    }
  }, CELULAR_RENOVAR_MS);
}

async function pollCelularFotos() {
  const pareamento = state.celular;
  if (!pareamento || pareamento.busy) return;
  // Sem laudo aberto o PC continua avisando o servidor: a conexao com o celular nao vence (ate 12 h).
  const form = celularForm();
  const laudo = form ? normalizeCode(form.dataset.triageCode) : "";
  pareamento.busy = true;
  try {
    const result = await api(`/api/celular/pareamento/${encodeURIComponent(pareamento.token)}/pc`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ laudo }) });
    if (state.celular !== pareamento) return;
    if (result.expiraEm) pareamento.expiraEm = result.expiraEm;
    if (result.celularConectado && !pareamento.conectado) {
      pareamento.conectado = true;
      closeCelularModal();
      refreshCelularButtons();
    }
    celularPersistir();
    for (const entry of result.fotos || []) receiveCelularFoto(entry);
    if (result.videosVersao !== undefined && result.videosVersao !== pareamento.videosVersao) {
      const primeira = pareamento.videosVersao === undefined;
      pareamento.videosVersao = result.videosVersao;
      if (!primeira) {
        reloadTriageVideos();
        const message = form?.querySelector(".message");
        if (message) message.textContent = "Vídeo do celular salvo no laudo.";
      }
    }
  } catch (error) {
    if (error.status === 404 || error.status === 403) clearCelularPareamento();
  } finally {
    pareamento.busy = false;
  }
}

function receiveCelularFoto(entry) {
  const form = celularForm();
  if (!form) return;
  const message = form.querySelector(".message");
  if (normalizeCode(entry.laudo) !== normalizeCode(form.dataset.triageCode)) {
    if (message) message.textContent = `Foto do celular era do laudo ${entry.laudo}, descartada.`;
    return;
  }
  const photos = [...triagePhotoList(form.elements.diagnosisPhoto?.value), entry.foto];
  const value = triagePhotoValue(photos);
  if (value.length > 7 * 1024 * 1024) {
    if (message) message.textContent = "As fotos devem somar ate 5 MB. A foto do celular foi descartada.";
    return;
  }
  updateTriagePhotoPreview(form, value);
  if (message) message.textContent = "Foto do celular adicionada. Clique em Salvar para gravar.";
}

// Celular como leitor do PC: o celular le o codigo e o PC o digita no campo de bipagem aberto,
// como se fosse o Enter do leitor. Um pareamento por aba, guardado em sessionStorage para sobreviver a recarga.
const CELULAR_LEITOR_POLL_MS = 1000;
const CELULAR_LEITOR_ESPERA_MS = 4000;
const CELULAR_LEITOR_STORAGE = "etiquefacil.celularLeitor";
// Desligado no topo em 14/12/2026: o botao confundia o operador com o celular da foto do laudo, e os
// produtos devem entrar pela planilha. Fica so no agrupamento, com o botao dentro da tela, onde e usado.
// CELULAR_LEITOR_ATIVO = true religa o botao do topo e todas as telas.
const CELULAR_LEITOR_ATIVO = false;
const CELULAR_LEITOR_SO_AGRUPAMENTO = true;

function celularLeitorLigado() {
  return CELULAR_LEITOR_ATIVO || CELULAR_LEITOR_SO_AGRUPAMENTO;
}

function celularLeitorAgrupamentoButtonMarkup() {
  if (CELULAR_LEITOR_ATIVO || !CELULAR_LEITOR_SO_AGRUPAMENTO) return "";
  return `<button type="button" class="ghost" data-celular-leitor-agrupamento>${celularLeitorLabel()}</button>`;
}
// Campo de bipagem -> como enviar. pallet: Enter no input; agrupamento/wms/bag: submit do form; triagem: abre o laudo.
const CELULAR_LEITOR_CAMPOS = [
  { selector: "#scanInput", kind: "pallet" },
  { selector: "#diverseScanForm input[name='codigoMl']", kind: "diverso" },
  { selector: "#transferScanInput", kind: "agrupamento" },
  { selector: "#transferReceiveInput", kind: "wms" },
  { selector: "#transferWmsLocationInput", kind: "wms" },
  { selector: "#bagReceiveScanInput", kind: "bag" },
  { selector: "#nextTriageLabelInput", kind: "triagem" }
];

function celularLeitorPersistir() {
  const p = state.celularLeitor;
  try {
    if (!p) sessionStorage.removeItem(CELULAR_LEITOR_STORAGE);
    else sessionStorage.setItem(CELULAR_LEITOR_STORAGE, JSON.stringify({ token: p.token, url: p.url, expiraEm: p.expiraEm, conectado: p.conectado, resultados: p.resultados }));
  } catch { /* sessionStorage indisponivel: segue sem persistir */ }
}

function celularLeitorLabel() {
  return state.celularLeitor?.conectado ? "📱 Celular conectado" : "📱 Celular leitor";
}

function refreshCelularLeitorButton() {
  const button = $("#celularLeitorButton");
  if (button) button.textContent = celularLeitorLabel();
  document.querySelectorAll("[data-celular-leitor-agrupamento]").forEach((item) => { item.textContent = celularLeitorLabel(); });
}

function closeCelularLeitorModal() {
  clearTimeout(state.celularLeitor?.renovarTimer);
  if (state.celularLeitor) state.celularLeitor.renovarTimer = null;
  document.querySelector(".celular-modal[data-celular-leitor-modal]")?.remove();
}

function clearCelularLeitor() {
  closeCelularLeitorModal();
  state.celularLeitor?.pollTimer?.parar?.();
  state.celularLeitor = null;
  celularLeitorPersistir();
  refreshCelularLeitorButton();
}

// Com a aba em segundo plano o navegador atrasa setInterval para 1x por minuto e o celular veria "PC sem sinal".
// Timers dentro de um Worker nao sofrem esse atraso; o Worker so avisa a pagina a cada tique.
function celularLeitorTicker(fn, ms) {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${Number(ms)});`], { type: "text/javascript" }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = () => fn();
    return { parar: () => worker.terminate() };
  } catch {
    const id = setInterval(fn, ms);
    return { parar: () => clearInterval(id) };
  }
}

function startCelularLeitor({ token, url, expiraEm, conectado = false, resultados = [] }, anterior = {}) {
  anterior.pollTimer?.parar?.();
  state.celularLeitor = {
    token, url, expiraEm, conectado, resultados,
    fila: [], vistos: new Set(), busy: false, processando: false,
    renovarTimer: anterior.renovarTimer || null,
    pollTimer: celularLeitorTicker(pollCelularLeitor, CELULAR_LEITOR_POLL_MS)
  };
  celularLeitorPersistir();
  refreshCelularLeitorButton();
  return state.celularLeitor;
}

function initCelularLeitor() {
  if (!celularLeitorLigado()) {
    // Pareamento guardado de antes do desligamento: descarta para o PC nao ficar ouvindo o celular.
    try { sessionStorage.removeItem(CELULAR_LEITOR_STORAGE); } catch { /* sem sessionStorage */ }
    $("#celularLeitorButton")?.classList.add("hidden");
    return;
  }
  $("#celularLeitorButton")?.classList.toggle("hidden", !CELULAR_LEITOR_ATIVO);
  if (state.celularLeitor) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(CELULAR_LEITOR_STORAGE) || "null");
    if (saved?.token && Number(saved.expiraEm) > Date.now()) startCelularLeitor(saved);
    else if (saved) sessionStorage.removeItem(CELULAR_LEITOR_STORAGE);
  } catch { /* guardado ilegivel: ignora */ }
  refreshCelularLeitorButton();
}

async function gerarCelularLeitor() {
  const result = await api("/api/celular/leitor/pareamento", { method: "POST" });
  return startCelularLeitor({ token: result.token, url: result.url, expiraEm: result.expiraEm }, state.celularLeitor || {});
}

function renderCelularLeitorModal() {
  const img = document.querySelector(".celular-modal[data-celular-leitor-modal] img");
  if (img && state.celularLeitor) img.src = `/api/qr.svg?value=${encodeURIComponent(state.celularLeitor.url)}`;
}

async function handleCelularLeitorButtonClick() {
  const atual = state.celularLeitor;
  if (atual?.conectado) {
    if (confirm("Desconectar o celular leitor?")) clearCelularLeitor();
    return;
  }
  try {
    if (!atual || atual.expiraEm <= Date.now() + 30_000) await gerarCelularLeitor();
  } catch (error) {
    alert(error.message);
    return;
  }
  closeCelularLeitorModal();
  const modal = document.createElement("div");
  modal.className = "celular-modal";
  modal.dataset.celularLeitorModal = "1";
  modal.innerHTML = `<div class="celular-modal-box" role="dialog" aria-modal="true">
    <h3>📱 Celular leitor</h3>
    <img alt="QR code para conectar o celular leitor" width="260" height="260" />
    <p>Aponte a camera do celular. Tudo que o celular ler entra no campo de bipagem aberto neste computador.</p>
    <button type="button" class="ghost" data-celular-leitor-fechar>Fechar</button>
  </div>`;
  modal.addEventListener("click", (event) => {
    if (event.target === modal || event.target.closest("[data-celular-leitor-fechar]")) closeCelularLeitorModal();
  });
  document.body.appendChild(modal);
  renderCelularLeitorModal();
  // Regera o QR a cada 9 min enquanto o modal estiver aberto e o celular ainda nao conectou.
  state.celularLeitor.renovarTimer = setTimeout(async function renovar() {
    if (!document.querySelector(".celular-modal[data-celular-leitor-modal]") || state.celularLeitor?.conectado) return;
    try {
      await gerarCelularLeitor();
      renderCelularLeitorModal();
      state.celularLeitor.renovarTimer = setTimeout(renovar, CELULAR_RENOVAR_MS);
    } catch {
      closeCelularLeitorModal();
    }
  }, CELULAR_RENOVAR_MS);
}

function celularLeitorVisivel(el) {
  return Boolean(el) && !el.disabled && el.type !== "hidden" && el.offsetParent !== null;
}

// Campo de bipagem aberto agora: o focado se estiver na lista, senao o primeiro visivel.
function celularLeitorCampo() {
  const lista = CELULAR_LEITOR_CAMPOS
    .filter((campo) => CELULAR_LEITOR_ATIVO || campo.kind === "agrupamento")
    .map((campo) => ({ ...campo, el: $(campo.selector) }))
    .filter((campo) => celularLeitorVisivel(campo.el));
  const ativo = document.activeElement;
  // Fora das telas conhecidas, faz o que o leitor faria: digita no campo de texto focado e da Enter.
  if (!lista.length) return CELULAR_LEITOR_ATIVO && celularLeitorCampoTexto(ativo) ? { selector: "", kind: "generico", el: ativo } : null;
  const campo = lista.find((item) => item.el === ativo) || lista[0];
  if (campo.kind !== "wms") return campo;
  // Entrada WMS: primeiro o codigo do produto, depois a posicao. Com o codigo ja digitado (ou so a posicao), vai para a posicao.
  const codigo = lista.find((item) => item.selector === "#transferReceiveInput");
  const posicao = lista.find((item) => item.selector === "#transferWmsLocationInput");
  if (!codigo || !posicao) return codigo || posicao;
  if (ativo === posicao.el || codigo.el.value) return posicao;
  return codigo;
}

function celularLeitorCampoTexto(el) {
  return el instanceof HTMLInputElement && ["text", "search", "number", "tel", ""].includes(el.type) && celularLeitorVisivel(el) && !el.readOnly;
}

function celularLeitorTela() {
  const campo = celularLeitorCampo();
  let tela = "";
  if (!campo) {
    if (state.pendingTransferConfirmation && $("#transferReceiveForm")) tela = "Entrada WMS · confirmar no PC";
  } else if (campo.kind === "pallet") {
    tela = state.selectedRz ? `Conferencia · Pallet ${state.selectedRz}` : "Conferencia";
  } else if (campo.kind === "diverso") {
    tela = state.selectedDiverseRz ? `Conferencia · Pallet ${state.selectedDiverseRz}` : "Conferencia";
  } else if (campo.kind === "generico") {
    tela = "Campo focado no PC";
  } else if (campo.kind === "agrupamento") {
    tela = `Agrupamento ${$("#transferDetail h2")?.textContent.trim() || ""}`;
  } else if (campo.kind === "wms") {
    tela = "Entrada WMS";
  } else if (campo.kind === "bag") {
    tela = `Recebimento ${$("#transferDetail h2")?.textContent.trim() || ""}`;
  } else if (campo.kind === "triagem") {
    tela = "Triagem";
  }
  return tela.trim().slice(0, 80);
}

function celularLeitorEsperar(pronto, max = CELULAR_LEITOR_ESPERA_MS) {
  const fim = Date.now() + max;
  return new Promise((resolve) => {
    (function checar() {
      if (pronto()) return resolve(true);
      if (Date.now() >= fim) return resolve(false);
      setTimeout(checar, 60);
    })();
  });
}

function celularLeitorTomDoFeedback(tone) {
  return tone === "success" ? "ok" : tone === "warning" ? "aviso" : tone === "error" ? "erro" : "info";
}

// Mensagens das telas de agrupamento/recebimento: o tom vem da cor (verde = ok, ambar = aviso, sem cor = erro).
function celularLeitorLerMensagem(selector) {
  const el = $(selector);
  const texto = String(el?.textContent || "").trim();
  if (!texto) return { tom: "info", texto: "" };
  const cor = String(el.style.color || "").replace(/\s/g, "").toLowerCase();
  const tom = cor === "" ? "erro" : cor.includes("15,118,110") || cor === "#0f766e" ? "ok" : cor.includes("163,92,0") || cor === "#a35c00" ? "aviso" : "info";
  return { tom, texto };
}

function celularLeitorPreencher(input, code) {
  input.value = code;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// Envia o codigo do mesmo jeito que o Enter do leitor naquele campo e devolve { tom, texto }.
async function submitCelularLeitorCodigo(rawCode) {
  const code = String(rawCode || "").trim();
  const campo = celularLeitorCampo();
  if (!campo) {
    if (state.pendingTransferConfirmation && $("#transferReceiveForm")) return { tom: "aviso", texto: "Confirme a entrada pendente no PC antes de ler outro codigo." };
    return { tom: "erro", texto: "Nenhum campo de bipagem aberto no PC." };
  }
  if (!code) return { tom: "erro", texto: "Codigo vazio." };
  const form = campo.el.form;

  if (campo.kind === "pallet") {
    // scanCurrent ja enfileira (state.scanQueue) se houver outra bipagem em andamento.
    const inicio = Date.now();
    celularLeitorPreencher(campo.el, code);
    campo.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const terminou = await celularLeitorEsperar(() => !state.pendingScan);
    const feedback = state.lastScanFeedback && state.lastScanFeedback.at >= inicio ? state.lastScanFeedback : null;
    if (!terminou) {
      if (feedback?.tone === "error") return { tom: "aviso", texto: "Codigo desconhecido: complete o cadastro no PC." };
      return { tom: "info", texto: feedback?.text || "Processando no PC." };
    }
    return { tom: feedback ? celularLeitorTomDoFeedback(feedback.tone) : "info", texto: feedback?.text || "Enviado ao PC." };
  }

  if (campo.kind === "diverso") {
    // addDiverseItem usa o primeiro botao do form como trava de "ocupado".
    const trava = form.querySelector("button");
    if (!(await celularLeitorEsperar(() => !trava.disabled))) return { tom: "aviso", texto: "PC aguardando: termine o cadastro aberto no PC e leia de novo." };
    const inicio = Date.now();
    celularLeitorPreencher(campo.el, code);
    form.requestSubmit();
    // Sem resposta em 4 s: a tela abriu o cadastro manual (produto nao encontrado) e espera o operador.
    if (!(await celularLeitorEsperar(() => !trava.disabled))) return { tom: "aviso", texto: "Produto nao encontrado: complete o cadastro no PC." };
    const feedback = state.lastScanFeedback && state.lastScanFeedback.at >= inicio ? state.lastScanFeedback : null;
    const lido = celularLeitorLerMensagem("#diverseScanMessage");
    return lido.texto ? lido : { tom: feedback ? celularLeitorTomDoFeedback(feedback.tone) : "info", texto: feedback?.text || "Enviado ao PC." };
  }

  if (campo.kind === "generico") {
    celularLeitorPreencher(campo.el, code);
    if (form) form.requestSubmit();
    else campo.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    return { tom: "info", texto: "Enviado ao campo focado no PC." };
  }

  if (campo.kind === "agrupamento") {
    if (!(await celularLeitorEsperar(() => !state.transferScanBusy))) return { tom: "aviso", texto: "PC ocupado com a bipagem anterior." };
    const message = $("#transferScanMessage");
    if (message) message.textContent = "";
    celularLeitorPreencher(campo.el, code);
    form.requestSubmit();
    await celularLeitorEsperar(() => !state.transferScanBusy);
    return celularLeitorLerMensagem("#transferScanMessage");
  }

  if (campo.kind === "wms") {
    if (!(await celularLeitorEsperar(() => !state.pendingTransferReceive))) return { tom: "aviso", texto: "PC ocupado com a entrada anterior." };
    celularLeitorPreencher(campo.el, code);
    const eCodigo = campo.selector === "#transferReceiveInput";
    if (!form.checkValidity()) {
      // Falta o outro campo (codigo ou posicao): o form nao envia; o proximo codigo cai no campo que falta.
      return { tom: "info", texto: eCodigo ? "Codigo lido. Leia agora a posicao WMS." : "Posicao lida. Leia agora o codigo do produto." };
    }
    const message = $("#transferReceiveMessage");
    if (message) message.textContent = "";
    form.requestSubmit();
    await celularLeitorEsperar(() => !state.pendingTransferReceive);
    const lido = celularLeitorLerMensagem("#transferReceiveMessage");
    // Sem a confirmacao do operador a entrada ainda nao foi gravada.
    if (state.pendingTransferConfirmation) return { tom: "aviso", texto: lido.texto || "Confirme a entrada no PC." };
    return lido;
  }

  if (campo.kind === "bag") {
    const button = form.querySelector("button");
    const message = $("#transferReceiveMessage");
    if (message) message.textContent = "";
    celularLeitorPreencher(campo.el, code);
    form.requestSubmit();
    await celularLeitorEsperar(() => !button.disabled);
    return celularLeitorLerMensagem("#transferReceiveMessage");
  }

  // Triagem: o submit abre /laudo/<codigo> e recarrega a pagina; o resultado e guardado antes (vai no primeiro poll apos recarregar).
  const laudo = triageCodeFromScan(code);
  celularLeitorPreencher(campo.el, code);
  if (laudo) {
    state.celularLeitor?.resultados.push({ id: state.celularLeitor.atual, tom: "ok", texto: `Abrindo laudo ${laudo}.` });
    state.celularLeitor.atual = null;
    celularLeitorPersistir();
    form.requestSubmit();
    return null;
  }
  form.requestSubmit();
  return celularLeitorLerMensagem("#transferReceiveMessage");
}

async function processarFilaCelularLeitor(p) {
  if (p.processando) return;
  p.processando = true;
  try {
    while (p.fila.length && state.celularLeitor === p) {
      const item = p.fila.shift();
      p.atual = item.id;
      let resultado;
      try {
        resultado = await submitCelularLeitorCodigo(item.code);
      } catch (error) {
        resultado = { tom: "erro", texto: error.message };
      }
      p.atual = null;
      if (!resultado) continue; // ja registrado (triagem)
      p.resultados.push({ id: item.id, tom: resultado.tom, texto: String(resultado.texto || "").slice(0, 300) });
      celularLeitorPersistir();
    }
  } finally {
    p.processando = false;
  }
}

async function pollCelularLeitor() {
  const p = state.celularLeitor;
  if (!p || p.busy) return;
  p.busy = true;
  const enviados = p.resultados.splice(0);
  try {
    const result = await api(`/api/celular/leitor/pareamento/${encodeURIComponent(p.token)}/pc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tela: celularLeitorTela(), resultados: enviados })
    });
    if (state.celularLeitor !== p) return;
    if (result.expiraEm) p.expiraEm = result.expiraEm;
    celularLeitorPersistir();
    if (result.celularConectado && !p.conectado) {
      p.conectado = true;
      closeCelularLeitorModal();
      refreshCelularLeitorButton();
      celularLeitorPersistir();
    }
    for (const entry of result.codigos || []) {
      if (p.vistos.has(entry.id)) continue;
      p.vistos.add(entry.id);
      p.fila.push({ id: entry.id, code: String(entry.code || "") });
    }
    processarFilaCelularLeitor(p);
  } catch (error) {
    if (error.status === 404 || error.status === 403) {
      if (state.celularLeitor === p) clearCelularLeitor();
    } else if (state.celularLeitor === p) {
      p.resultados.unshift(...enviados);
    }
  } finally {
    p.busy = false;
  }
}

async function handleTriageDetailSubmit(event) {
  if (event.target.matches(".triage-sale-form")) {
    event.preventDefault();
    const form = event.target;
    const message = form.querySelector("[data-sale-message]");
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const data = new FormData(form);
      data.set("packagePhoto", await readPackagePhotos(form));
      data.delete("packagePhotoFile");
      const response = await api(`/api/triage/items/${encodeURIComponent(form.dataset.triageCode)}/sale`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.fromEntries(data))
      });
      form.elements.packagePhoto.value = response.item.packagePhoto || "";
      form.elements.packagePhotoFile.value = "";
      form.querySelector('[data-package-photo-preview]').innerHTML = packagePhotoPreviewMarkup(response.item.packagePhoto);
      state.triageItems = state.triageItems.map(item => item.code === response.item.code ? response.item : item);
      message.textContent = "Venda e fotos do pacote salvas.";
    } catch (error) { message.textContent = error.message; }
    finally { button.disabled = false; }
    return;
  }
  if (event.target.matches(".triage-edit-form")) {
    await handleTriageEditSubmit(event);
    return;
  }
  if (!event.target.matches(".triage-diagnosis-form")) return;
  event.preventDefault();
  const message = $("#triageDetailMessage");
  try {
    const form = event.target;
    const shouldPrintAfterSave = !form.classList.contains("triage-photo-only-form");
    if (form.classList.contains("triage-photo-only-form")) {
      const condition = form.elements?.diagnosisCondition?.value;
      const destination = form.elements?.destination?.value;
      if (!condition || !destination) throw new Error("Antes de adicionar foto, salve o diagnostico e o destino do laudo na triagem.");
    }
    const code = form.dataset.triageCode || state.selectedTriageCode;
    const formData = new FormData(form);
    formData.delete("diagnosisPhotoFile");
    const diagnosisPhoto = await readTriageDiagnosisPhoto(form);
    formData.set("diagnosisPhoto", diagnosisPhoto);
    const currentItem = state.triageItems.find((candidate) => candidate.code === code);
    // Todo laudo exige foto do teste (o servidor recusa igual). Removeu todas as fotos da tela: recusa aqui,
    // senao o servidor manteria a foto antiga em silencio.
    const semFoto = !String(diagnosisPhoto || "").trim();
    if (semFoto && (form.dataset.hadPhoto === "1" || (!currentItem?.hasDiagnosisPhoto && !currentItem?.diagnosisPhoto))) {
      throw new Error("Tire a foto do teste antes de salvar o laudo.");
    }
    const response = await api(`/api/triage/items/${encodeURIComponent(code)}/diagnosis`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(formData))
    });
    state.triageItems = [response.item, ...state.triageItems.filter((item) => item.code !== response.item.code)];
    renderTriageItems();
    if ($("#triageTab")?.classList.contains("triage-view-only")) {
      renderTriageItemView(response.item);
    } else {
      renderTriageDetail(response.item);
    }
    refreshTriageStatsIfVisible();
    $("#triageDetailMessage").style.color = "#0f766e";
    $("#triageDetailMessage").textContent = triageDiagnosisSaveMessage(response, form);
    if (response.transfer?.lot && state.user?.transferAccess) await loadTransferLots();
    if (shouldPrintAfterSave && !$("#triageTab")?.classList.contains("triage-view-only")) {
      setTimeout(printTriageLabel, 0);
    }
  } catch (error) {
    message.textContent = error.message;
    if (/numero de serie/i.test(error.message)) openTriageEditOnSerial();
    // Trava do "OK venda direta": leva o operador ao campo que precisa corrigir, sem perder fotos nem descricao.
    if (/OK venda direta|^Grade /i.test(error.message)) {
      const field = /descricao/i.test(error.message) ? "diagnosis" : "gradeAvaliada";
      const target = event.target.elements?.[field];
      target?.focus();
    }
  }
}

function openTriageEditOnSerial() {
  const diagnosisSerial = $("#triageDetail .triage-diagnosis-form input[name='serial']");
  if (diagnosisSerial) {
    diagnosisSerial.focus();
    diagnosisSerial.select();
    return;
  }
  const form = $("#triageDetail .triage-edit-form");
  if (!form) return;
  form.classList.remove("hidden");
  const toggle = $("#triageDetail [data-toggle-triage-edit]");
  if (toggle) toggle.textContent = "Fechar edicao";
  const input = form.querySelector('input[name="serial"]');
  input?.focus();
  input?.select();
}

// O que foi preenchido no laudo e ainda nao salvo sobrevive a um "Salvar dados" (que redesenha a tela).
// Serial e lacre ficam com o valor recem-salvo em "Editar dados".
const TRIAGE_DIAGNOSIS_DRAFT_FIELDS = ["diagnosisCondition", "gradeAvaliada", "diagnosis", "diagnosisPhoto"];

function snapshotUnsavedTriageDiagnosis() {
  const form = $("#triageDetail .triage-diagnosis-form:not(.triage-photo-only-form)");
  if (!form) return null;
  const values = {};
  for (const name of TRIAGE_DIAGNOSIS_DRAFT_FIELDS) {
    const field = form.elements?.[name];
    const changed = name === "diagnosisPhoto" ? form.dataset.photoChanged === "1" : field && isTriageFieldChanged(field);
    if (field && changed) values[name] = field.value;
  }
  return Object.keys(values).length ? { code: form.dataset.triageCode, values } : null;
}

function isTriageFieldChanged(field) {
  if (field.tagName === "SELECT") {
    const original = [...field.options].find((option) => option.defaultSelected)?.value ?? "";
    return field.value !== original;
  }
  return field.value !== field.defaultValue;
}

function restoreUnsavedTriageDiagnosis(snapshot, previousCode, nextCode) {
  if (!snapshot || snapshot.code !== previousCode) return;
  const form = $("#triageDetail .triage-diagnosis-form:not(.triage-photo-only-form)");
  if (!form || form.dataset.triageCode !== nextCode) return;
  for (const [name, value] of Object.entries(snapshot.values)) {
    if (form.elements?.[name]) form.elements[name].value = value;
  }
  if (snapshot.values.diagnosisCondition !== undefined) updateTriageAutomaticDestination(form, snapshot.values.diagnosisCondition);
  if (snapshot.values.diagnosisPhoto !== undefined) updateTriagePhotoPreview(form, snapshot.values.diagnosisPhoto);
}

async function handleTriageEditSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const message = $("#triageEditMessage");
  try {
    const previousCode = form.dataset.triageCode || state.selectedTriageCode;
    const unsavedDiagnosis = snapshotUnsavedTriageDiagnosis();
    const payload = Object.fromEntries(new FormData(form));
    delete payload.valorUnit;
    delete payload.precoCusto;
    const response = await api(`/api/triage/items/${encodeURIComponent(previousCode)}/details`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    state.selectedTriageCode = response.item.code;
    state.triageItems = [response.item, ...state.triageItems.filter((item) => item.code !== previousCode && item.code !== response.item.code)]
      .sort(compareTriageChronologyDesc);
    renderTriageItems();
    renderTriageDetail(response.item, {
      openEdit: shouldOpenTriageEditForBling(response.bling),
      focusSelector: triageBlingCorrectionSelector(response.bling)
    });
    restoreUnsavedTriageDiagnosis(unsavedDiagnosis, previousCode, response.item.code);
    refreshTriageStatsIfVisible();
    updateRoute(`/triagem/${encodeURIComponent(response.item.code)}`);
    $("#triageDetailMessage").style.color = response.bling?.ok === false ? "" : "#0f766e";
    $("#triageDetailMessage").textContent = triageBlingMessage(response.bling, "Dados atualizados.");
  } catch (error) {
    if (message) message.textContent = error.message;
  }
}

function triageDiagnosisSaveMessage(response, form) {
  if (form.classList.contains("triage-photo-only-form")) return "Foto salva no laudo.";
  const transferStatus = response?.transfer?.status;
  if (transferStatus === "created") return "Diagnostico salvo e estrutura enviada para entrada fisica.";
  if (transferStatus === "updated") return "Diagnostico salvo e estrutura de triagem atualizada.";
  return "Diagnostico salvo.";
}

async function deleteSelectedTriageItem() {
  const code = state.selectedTriageCode;
  if (!code) return;
  if (!confirm(`Excluir a etiqueta de identificacao ${code}?`)) return;

  const button = $("#triageDetail [data-delete-triage-item]");
  if (button) button.disabled = true;
  try {
    await api(`/api/triage/items/${encodeURIComponent(code)}`, { method: "DELETE" });
    state.triageItems = state.triageItems.filter((item) => item.code !== code);
    state.selectedTriageCode = null;
    renderTriageItems();
    clearTriageDetail();
    refreshTriageStatsIfVisible();
    updateRoute("/triagem");
    $("#triageMessage").style.color = "#0f766e";
    $("#triageMessage").textContent = "Etiqueta excluida.";
  } catch (error) {
    $("#triageDetailMessage").style.color = "";
    $("#triageDetailMessage").textContent = error.message;
  } finally {
    if (button) button.disabled = false;
  }
}

function handleTriageDetailClick(event) {
  const removePackage = event.target.closest("[data-remove-package-photo]");
  if (removePackage) {
    const form = removePackage.closest("form");
    const photos = triagePhotoList(form.elements.packagePhoto.value);
    photos.splice(Number(removePackage.dataset.removePackagePhoto), 1);
    form.elements.packagePhoto.value = triagePhotoValue(photos);
    form.querySelector('[data-package-photo-preview]').innerHTML = packagePhotoPreviewMarkup(form.elements.packagePhoto.value);
    return;
  }
  if (event.target.closest("[data-celular-conectar]")) {
    openCelularPareamento();
    return;
  }
  const removePhoto = event.target.closest("[data-remove-triage-photo]");
  if (removePhoto) {
    const form = removePhoto.closest("form");
    const fileInput = form?.elements?.diagnosisPhotoFile;
    if (fileInput) fileInput.value = "";
    const photos = triagePhotoList(form?.elements?.diagnosisPhoto?.value);
    photos.splice(Number(removePhoto.dataset.removeTriagePhoto), 1);
    updateTriagePhotoPreview(form, triagePhotoValue(photos));
    return;
  }

  const toggle = event.target.closest("[data-toggle-triage-edit]");
  if (toggle) {
    const form = event.currentTarget.querySelector(".triage-edit-form");
    if (!form) return;
    form.classList.toggle("hidden");
    toggle.textContent = form.classList.contains("hidden") ? "Editar dados" : "Fechar edicao";
    if (!form.classList.contains("hidden")) form.querySelector('input[name="ean"]')?.focus();
    return;
  }

  if (event.target.closest("[data-cancel-triage-edit]")) {
    const form = event.currentTarget.querySelector(".triage-edit-form");
    const toggleButton = event.currentTarget.querySelector("[data-toggle-triage-edit]");
    form?.classList.add("hidden");
    if (toggleButton) toggleButton.textContent = "Editar dados";
    return;
  }

  if (event.target.closest("[data-delete-triage-item]")) {
    deleteSelectedTriageItem();
    return;
  }

  const printButton = event.target.closest("[data-print-triage-label]");
  if (!printButton) return;
  const diagnosisForm = $("#triageDetail .triage-diagnosis-form:not(.triage-photo-only-form)");
  const unsavedMessage = triageUnsavedDiagnosisPrintMessage(diagnosisForm);
  if (unsavedMessage) {
    const message = $("#triageDetailMessage");
    if (message) {
      message.style.color = "";
      message.textContent = unsavedMessage;
    }
    diagnosisForm.elements.diagnosisCondition.focus();
    return;
  }
  printTriageLabel(printButton.dataset.printTriageLabel || "simple");
}

// A etiqueta imprime o laudo SALVO. Se o operador trocou o diagnostico no select (ex.: de "OK com detalhes"
// para "RMA") e nao salvou, ou se o salvamento falhou no meio, a impressao sairia com o laudo antigo.
// Imprimir nao salva sozinho: salvar gera/atualiza a transferencia do Bling.
function triageUnsavedDiagnosisPrintMessage(form) {
  const select = form?.elements?.diagnosisCondition;
  if (!select || select.tagName !== "SELECT" || !isTriageFieldChanged(select)) return "";
  const selected = String(select.options[select.selectedIndex]?.textContent || "").trim();
  const saved = String([...select.options].find((option) => option.defaultSelected)?.textContent || "").trim();
  const change = select.value ? `O diagnostico foi trocado para "${selected}" e ainda nao foi salvo.` : "O diagnostico foi alterado e ainda nao foi salvo.";
  const savedNote = saved ? ` Do jeito que esta, a etiqueta sairia com "${saved}".` : "";
  return `${change} Clique em "Salvar diagnostico" antes de imprimir.${savedNote}`;
}

function triageStatusLabel(item) {
  if (item.status === "diagnosticado") return "Diagnosticado";
  return "Aguardando teste";
}

function triageBlingMessage(bling, baseMessage) {
  if (!bling) return baseMessage;
  if (bling.ok && !bling.skipped) return `${baseMessage} Bling atualizado.`;
  if (bling.ok && bling.skipped) return baseMessage;
  return `${baseMessage} Bling nao atualizado: ${bling.error || "verifique a integracao."}`;
}

function shouldOpenTriageEditForBling(bling) {
  return Boolean(bling && bling.ok === false);
}

function triageBlingCorrectionSelector(bling) {
  const error = String(bling?.error || "").toLowerCase();
  if (error.includes("asin") || error.includes("marca")) return 'input[name="asin"]';
  if (error.includes("ean") || error.includes("gtin")) return 'input[name="ean"]';
  return 'input[name="ean"]';
}

function triageDiagnosedByLabel(item) {
  const user = item?.diagnosedByUser;
  if (user?.name && user?.email) return `${user.name} (${user.email})`;
  return user?.name || user?.email || "Nao registrado";
}

// O cookie de login vale para todas as abas do navegador. Cada chamada diz qual usuario esta
// tela esta mostrando; se alguem entrou com outro usuario em outra aba, o servidor recusa (409)
// e a tela recarrega, em vez de bipar no nome e no agrupamento de outra pessoa.
function withSessionUser(options = {}) {
  if (!state.user?.id) return options;
  const headers = new Headers(options.headers || {});
  headers.set("X-Expected-User", state.user.id);
  return { ...options, headers };
}

let sessionUserChangedNotified = false;
function handleSessionUserChanged(message) {
  if (sessionUserChangedNotified) return;
  sessionUserChangedNotified = true;
  alert(message || "Esta tela estava aberta com outro usuario. A pagina vai recarregar.");
  location.reload();
}

async function sessionFetch(url, options = {}) {
  const response = await fetch(url, withSessionUser(options));
  if (response.status === 409) {
    const payload = await response.clone().json().catch(() => ({}));
    if (payload.code === "SESSION_USER_CHANGED") handleSessionUserChanged(payload.error);
  }
  return response;
}

async function api(url, options = {}) {
  const response = await fetch(url, withSessionUser(options));
  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      const error = new Error(response.ok ? "Resposta invalida do servidor." : "Servidor retornou uma pagina de erro. Recarregue e tente novamente.");
      error.status = response.status;
      error.raw = text.slice(0, 200);
      throw error;
    }
  }
  if (!response.ok) {
    if (response.status === 409 && payload.code === "SESSION_USER_CHANGED") handleSessionUserChanged(payload.error);
    if (response.status === 409 && payload.code === "PALLET_CLOSED") notePalletClosed(payload.closure);
    const error = new Error(payload.error || "Erro inesperado.");
    error.code = payload.code;
    error.status = response.status;
    error.product = payload.product;
    error.lotId = payload.lotId;
    throw error;
  }
  return payload;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function normalizeCode(value) {
  return String(value ?? "").trim().toUpperCase();
}

function normalizeLooseText(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeAcceptedDeposits(values = []) {
  const list = Array.isArray(values) ? values : String(values || "").split(/\n|,|;/);
  const seen = new Set();
  const normalized = [];
  for (const value of list) {
    const deposit = String(value || "").trim();
    const key = normalizeLooseText(deposit);
    if (!deposit || seen.has(key)) continue;
    seen.add(key);
    normalized.push(deposit);
  }
  return normalized;
}

function userCanAcceptTransfer(transfer) {
  if (!state.user?.stockTransferAcceptanceAccess) return false;
  if (isOwnerUser() || state.user?.role === "admin") return true;
  const expected = normalizeLooseText(transfer?.depositoDestino);
  return Boolean(expected && normalizeAcceptedDeposits(state.user?.acceptedDeposits || []).some((deposit) => normalizeLooseText(deposit) === expected));
}

function normalizeFilterText(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isSameInputDate(value, inputDate) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  return formatInputDate(date) === inputDate;
}
