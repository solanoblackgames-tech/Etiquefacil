import { createBlingDepositsCache } from "./bling-deposits-cache.js";
import { blingUsageLabel, getBlingRateLimiter, getBlingTokenRateLimiter } from "./bling-rate-limit.js";

const BLING_API_BASE_URL = "https://api.bling.com.br/Api/v3";
const BLING_OAUTH_TOKEN_URL = `${BLING_API_BASE_URL}/oauth/token`;
const BLING_OAUTH_REVOKE_URL = `${BLING_API_BASE_URL}/oauth/revoke`;
const BLING_HOMOLOGATION_HEADER = "x-bling-homologacao";
const BLING_FETCH_TIMEOUT_MS = 12_000;
const WMS_EXPEDITION_LOOKBACK_DAYS = 7;
const WMS_EXPEDITION_MAX_PAGES = 5;
const blingSupplierCache = new Map();
const tokenRefreshes = new Map();
// Compartilhada entre as telas e os envios de estoque.
const depositsCache = createBlingDepositsCache();

export async function runBlingHomologation({ integration, saveIntegration, fetchImpl = globalThis.fetch } = {}) {
  if (!integration?.accessToken) throw new Error("Informe o access token do Bling para executar a homologacao.");
  if (typeof fetchImpl !== "function") throw new Error("Runtime sem fetch disponivel para executar a homologacao.");

  const client = new BlingHomologationClient({ integration, saveIntegration, fetchImpl });
  const startedAt = Date.now();
  const steps = [];

  const productSeed = await client.request("/homologacao/produtos");
  steps.push({ step: 1, method: "GET", path: "/homologacao/produtos" });

  const productPayload = productSeed?.data || {};
  const created = await client.request("/homologacao/produtos", { method: "POST", body: productPayload });
  const product = created?.data || {};
  const productId = product.id;
  if (!productId) throw new Error("A homologacao nao retornou o ID do produto criado.");
  steps.push({ step: 2, method: "POST", path: "/homologacao/produtos", productId });

  const updatedProduct = { ...product, nome: "Copo" };
  delete updatedProduct.id;
  await client.request(`/homologacao/produtos/${encodeURIComponent(productId)}`, { method: "PUT", body: updatedProduct });
  steps.push({ step: 3, method: "PUT", path: `/homologacao/produtos/${productId}` });

  await client.request(`/homologacao/produtos/${encodeURIComponent(productId)}/situacoes`, {
    method: "PATCH",
    body: { situacao: "I" }
  });
  steps.push({ step: 4, method: "PATCH", path: `/homologacao/produtos/${productId}/situacoes` });

  await client.request(`/homologacao/produtos/${encodeURIComponent(productId)}`, { method: "DELETE" });
  steps.push({ step: 5, method: "DELETE", path: `/homologacao/produtos/${productId}` });

  return {
    ok: true,
    elapsedMs: Date.now() - startedAt,
    productId,
    steps,
    homologationHash: client.homologationHash || null,
    tokenRefreshed: client.tokenRefreshed
  };
}

export async function revokeBlingIntegrationTokens(integration, { fetchImpl = globalThis.fetch } = {}) {
  if (!integration?.clientId || !integration?.clientSecret) throw new Error("Credenciais do aplicativo Bling indisponiveis para revogar a autorizacao.");
  if (typeof fetchImpl !== "function") throw new Error("Runtime sem fetch disponivel para revogar a autorizacao Bling.");

  const candidates = [
    { token: integration.refreshToken, hint: "refresh_token" },
    { token: integration.accessToken, hint: "access_token" }
  ].filter((item, index, rows) => item.token && rows.findIndex((candidate) => candidate.token === item.token) === index);

  if (!candidates.length) return { ok: true, revoked: [] };

  const revoked = [];
  const failures = [];
  for (const candidate of candidates) {
    try {
      await revokeBlingToken(integration, candidate, fetchImpl);
      revoked.push(candidate.hint);
    } catch (error) {
      failures.push({ hint: candidate.hint, error });
    }
  }
  if (!revoked.length && failures.length) throw failures[0].error;
  return { ok: true, revoked };
}

export async function refreshBlingIntegrationToken(integration, { fetchImpl = fetchWithTimeout } = {}) {
  if (!integration?.clientId || !integration?.clientSecret) throw new Error("Credenciais do aplicativo Bling indisponiveis para validar a autorizacao.");
  if (!integration?.refreshToken) throw new Error("Refresh token Bling indisponivel. Autorize a integracao novamente.");
  if (typeof fetchImpl !== "function") throw new Error("Runtime sem fetch disponivel para validar a autorizacao Bling.");

  // Concurrent clients may hold an old token after another operation rotates it.
  const key = JSON.stringify([integration.clientId, integration.refreshToken]);
  const now = Date.now();
  for (const [entryKey, entry] of tokenRefreshes) {
    if (entry.expiresAt <= now) tokenRefreshes.delete(entryKey);
  }
  let entry = tokenRefreshes.get(key);
  if (!entry) {
    entry = { expiresAt: Infinity };
    entry.promise = requestBlingTokenRefresh(integration, fetchImpl).finally(() => {
      entry.expiresAt = Date.now() + 60_000;
    });
    tokenRefreshes.set(key, entry);
  }
  return { ...integration, ...await entry.promise };
}

async function requestBlingTokenRefresh(integration, fetchImpl) {
  const limiter = getBlingTokenRateLimiter();
  await limiter.acquire();
  const response = await fetchImpl(BLING_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(integration.clientId + ":" + integration.clientSecret).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
      "enable-jwt": "1"
    },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: integration.refreshToken }).toString()
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 429) {
    limiter.onRateLimit({ headers: { get: () => response.headers?.get?.("retry-after") || "60" } }, payload, 3);
  }
  if (!response.ok) throw new BlingApiError(blingErrorMessage(payload, response.status), { status: response.status, payload });
  if (!payload.access_token) throw new Error("Bling nao retornou o access token na renovacao.");
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token || integration.refreshToken,
    tokenExpiresAt: payload.expires_in ? new Date(Date.now() + Number(payload.expires_in) * 1000).toISOString() : null
  };
}

export function buildBlingProductPayload(product, existing = {}, { zeroInvalidFields = [], categoryMappings = [] } = {}) {
  const midia = buildBlingMediaPayload(product.foto);
  const invalidFields = new Set(zeroInvalidFields);
  const tributacao = buildBlingTaxPayload(product, existing.tributacao, { zeroNcm: invalidFields.has("ncm") });
  const ean = invalidFields.has("ean") ? "0" : product.ean || "";
  return compactObject({
    nome: product.descricao || product.sku,
    codigo: product.sku || "",
    preco: numberOrZero(product.valorUnit),
    precoCusto: numberOrZero(product.precoCusto),
    tipo: "P",
    situacao: "A",
    formato: "S",
    categoria: blingProductCategory(product, existing, categoryMappings),
    unidade: "UN",
    gtin: ean,
    gtinEmbalagem: ean,
    marca: product.codigoMl || "",
    dataValidade: product.dataValidade || "",
    linkExterno: product.link || "",
    localizacao: product.localizacaoEstoque || product.localizacao || "",
    midia,
    descricaoCurta: product.descricao || "",
    tipoProducao: "T",
    condicao: 0,
    freteGratis: false,
    pesoLiquido: numberOrZero(product.pesoCaixa ?? product.pesoLiquido ?? product.peso),
    pesoBruto: numberOrZero(product.pesoCaixa ?? product.pesoBruto ?? product.peso),
    volumes: 0,
    itensPorCaixa: 0,
    dimensoes: buildBlingDimensionsPayload(product),
    tributacao
  });
}

export function blingCategoryMappingKey(category, subcategory) {
  return JSON.stringify([normalizeText(category), normalizeText(subcategory)]);
}

function blingProductCategory(product, existing, mappings) {
  const exactKey = blingCategoryMappingKey(product.categoria, product.subcategoria);
  const parentKey = blingCategoryMappingKey(product.categoria, "");
  const exact = mappings.find(({ category, subcategory }) => blingCategoryMappingKey(category, subcategory) === exactKey);
  const parent = exact || exactKey === parentKey ? null : mappings.find(({ category, subcategory }) =>
    blingCategoryMappingKey(category, subcategory) === parentKey
  );
  const id = Number((exact || parent)?.blingCategoryId || existing.categoria?.id);
  return Number.isSafeInteger(id) && id > 0 ? { id } : undefined;
}

export function buildBlingProductSupplierPayload(product, { productId, supplierId } = {}) {
  return compactObject({
    produto: { id: Number(productId) },
    fornecedor: { id: Number(supplierId) },
    descricao: product.descricao || product.sku || "",
    codigo: product.sku || "",
    precoCusto: numberOrZero(product.precoCusto),
    precoCompra: numberOrZero(product.precoCusto),
    padrao: true
  });
}

export function buildBlingSupplierContactPayload(name, supplierType, existing = {}) {
  return compactObject({
    ...existing,
    nome: name || existing.nome || "",
    tipo: existing.tipo || "J",
    situacao: existing.situacao || "A",
    tiposContato: mergeContactTypes(existing.tiposContato, supplierType)
  });
}

export function buildBlingStockEntryPayload(item, { productId, depositoId, observacao = "" } = {}) {
  return compactObject({
    produto: { id: Number(productId), codigo: item.sku || "" },
    deposito: { id: Number(depositoId) },
    operacao: "E",
    quantidade: numberOrZero(item.qtdConferida ?? item.quantidade),
    preco: numberOrZero(item.precoCusto),
    custo: numberOrZero(item.precoCusto),
    observacoes: observacao
  });
}

export function buildBlingStockExitPayload(item, { productId, depositoId, observacao = "" } = {}) {
  return compactObject({
    produto: { id: Number(productId), codigo: item.sku || "" },
    deposito: { id: Number(depositoId) },
    operacao: "S",
    quantidade: numberOrZero(item.quantidade ?? item.qtdConferida ?? 1),
    observacoes: observacao
  });
}

export function buildBlingStockTransferPayload(item, { productId, depositoOrigemId, depositoDestinoId, observacao = "" } = {}) {
  const quantidade = item.quantidade ?? item.qtdConferida ?? item.quantidadeConferida ?? 1;
  const transferItem = {
    ...item,
    quantidade,
    qtdConferida: quantidade
  };
  return {
    saida: buildBlingStockExitPayload(transferItem, {
      productId,
      depositoId: depositoOrigemId,
      observacao
    }),
    entrada: buildBlingStockEntryPayload(transferItem, {
      productId,
      depositoId: depositoDestinoId,
      observacao
    })
  };
}

export async function syncBlingSupplier({ integration, name, saveIntegration }) {
  name = String(name || "").trim();
  if (!name) throw new Error("Informe o fornecedor do lote.");
  const client = new BlingApiClient(integration, saveIntegration);
  const supplier = await client.findOrCreateSupplier(name);
  if (!supplier?.id) throw new Error("O Bling nao retornou o ID do fornecedor.");
  return { id: supplier.id, name: supplier.nome || name };
}

export async function syncBlingProducts({ integration, products, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const supplierSync = await prepareOptionalSupplierForItems(client, products);
  const results = [];

  for (const product of products) {
    try {
      const existing = await client.findProductBySku(product.sku, { detail: true, supplierCost: false });
      if (existing?.id) {
        const update = await saveProductWithBlingFallback(client, {
          operation: "update",
          product,
          existing,
          productId: existing.id
        });
        const supplierAlerts = await ensureOptionalProductSupplier(client, product, existing.id, supplierSync.supplier);
        results.push({ sku: product.sku, status: "updated", blingProductId: existing.id, alerts: mergeBlingAlerts(update.alerts, supplierSync.alerts, supplierAlerts) });
        continue;
      }

      const created = await createProductAndResolveId(client, product);
      const response = created.response;
      const blingProductId = created.productId;
      const supplierAlerts = blingProductId ? await ensureOptionalProductSupplier(client, product, blingProductId, supplierSync.supplier) : [];
      results.push({ sku: product.sku, status: "created", blingProductId, response, alerts: mergeBlingAlerts(created.alerts, supplierSync.alerts, supplierAlerts) });
    } catch (error) {
      results.push({ sku: product.sku, status: "error", error: error.message });
    }
  }

  return summarizeSync(results);
}

export async function updateExistingBlingProducts({ integration, products, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const supplierSync = await prepareOptionalSupplierForItems(client, products);
  const results = [];

  for (const product of products) {
    const existing = await client.findProductBySku(product.sku, { detail: true, supplierCost: false });
    if (!existing?.id) {
      results.push({ sku: product.sku, status: "missing" });
      continue;
    }

    const update = await saveProductWithBlingFallback(client, {
      operation: "update",
      product,
      existing,
      productId: existing.id
    });
    const supplierAlerts = await ensureOptionalProductSupplier(client, product, existing.id, supplierSync.supplier);
    results.push({ sku: product.sku, status: "updated", blingProductId: existing.id, alerts: mergeBlingAlerts(update.alerts, supplierSync.alerts, supplierAlerts) });
  }

  return summarizeSync(results);
}

export async function syncBlingStockEntries({ integration, items, depositoName, observacao, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const supplierSync = await prepareOptionalSupplierForItems(client, items);
  const deposito = await client.findDepositByDescription(depositoName);
  if (!deposito?.id) throw new Error(`Deposito Bling nao encontrado: ${depositoName}`);

  const results = [];
  for (const item of items) {
    let product = await client.findProductBySku(item.sku, { detail: true, supplierCost: false });
    let productSync = { alerts: [] };
    if (!product?.id) {
      productSync = await createProductAndResolveId(client, item);
      product = { id: productSync.productId, codigo: item.sku };
      if (product.id) productSync.alerts = mergeBlingAlerts(productSync.alerts, supplierSync.alerts, await ensureOptionalProductSupplier(client, item, product.id, supplierSync.supplier));
    } else {
      productSync = await saveProductWithBlingFallback(client, {
        operation: "update",
        product: item,
        existing: product,
        productId: product.id,
        allowExistingOnDuplicateCode: true
      });
      productSync.alerts = mergeBlingAlerts(productSync.alerts, supplierSync.alerts, await ensureOptionalProductSupplier(client, item, product.id, supplierSync.supplier));
    }
    if (!product?.id) throw new Error(`Produto ${item.sku} nao retornou ID no Bling.`);

    const response = await client.createStockEntry(
      buildBlingStockEntryPayload(item, {
        productId: product.id,
        depositoId: deposito.id,
        observacao
      })
    );
    results.push({ sku: item.sku, status: "entered", blingProductId: product.id, response, alerts: productSync.alerts });
  }

  return {
    ...summarizeSync(results),
    deposito: { id: deposito.id, descricao: deposito.descricao || depositoName }
  };
}

export async function syncBlingStockBalances({
  integration,
  items,
  depositoName,
  observacao,
  saveIntegration,
  createMissingProducts = true,
  updateExistingProducts = true,
  syncSuppliers = true
}) {
  const client = new BlingApiClient(integration, saveIntegration);
  const supplierSync = syncSuppliers ? await prepareOptionalSupplierForItems(client, items) : { supplier: null, alerts: [] };
  const deposito = await client.findDepositByDescription(depositoName);
  if (!deposito?.id) throw new Error(`Deposito Bling nao encontrado: ${depositoName}`);

  const results = [];
  for (const item of items) {
    let product = await client.findProductBySku(item.sku, { detail: true, supplierCost: false });
    let productSync = { alerts: [] };
    if (!product?.id) {
      if (!createMissingProducts) {
        results.push({ sku: item.sku, status: "missing", current: 0, target: numberOrZero(item.qtdConferida ?? item.quantidade), delta: 0 });
        continue;
      }
      productSync = await createProductAndResolveId(client, item);
      product = { id: productSync.productId, codigo: item.sku };
    } else if (updateExistingProducts) {
      productSync = await saveProductWithBlingFallback(client, {
        operation: "update",
        product: item,
        existing: product,
        productId: product.id
      });
    }
    if (!product?.id) throw new Error(`Produto ${item.sku} nao retornou ID no Bling.`);
    if (syncSuppliers) {
      productSync.alerts = mergeBlingAlerts(productSync.alerts, supplierSync.alerts, await ensureOptionalProductSupplier(client, item, product.id, supplierSync.supplier));
    }

    const target = numberOrZero(item.qtdConferida ?? item.quantidade);
    const current = await client.getProductStockBalance(product.id, deposito.id);
    const delta = target - current;
    if (delta > 0) {
      const response = await client.createStockEntry(
        buildBlingStockEntryPayload(
          { ...item, quantidade: delta, qtdConferida: delta },
          { productId: product.id, depositoId: deposito.id, observacao }
        )
      );
      results.push({ sku: item.sku, status: "entered", blingProductId: product.id, current, target, delta, response, alerts: productSync.alerts });
      continue;
    }
    if (delta < 0) {
      const response = await client.createStockEntry(
        buildBlingStockExitPayload(
          { ...item, quantidade: Math.abs(delta), qtdConferida: Math.abs(delta) },
          { productId: product.id, depositoId: deposito.id, observacao }
        )
      );
      results.push({ sku: item.sku, status: "exited", blingProductId: product.id, current, target, delta, response, alerts: productSync.alerts });
      continue;
    }
    results.push({ sku: item.sku, status: "unchanged", blingProductId: product.id, current, target, delta: 0, alerts: productSync.alerts });
  }

  return {
    ...summarizeSync(results),
    adjusted: results.filter((item) => item.status === "entered" || item.status === "exited").length,
    unchanged: results.filter((item) => item.status === "unchanged").length,
    entries: results.filter((item) => item.status === "entered").length,
    exits: results.filter((item) => item.status === "exited").length,
    deposito: { id: deposito.id, descricao: deposito.descricao || depositoName }
  };
}

export async function syncBlingStockMovement({ integration, item, depositoName, operation = "entry", observacao, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const supplierSync = operation === "entry" ? await prepareOptionalSupplierForItems(client, [item]) : { supplier: null, alerts: [] };
  const deposito = await client.findDepositByDescription(depositoName);
  if (!deposito?.id) throw new Error(`Deposito Bling nao encontrado: ${depositoName}`);

  let product = await client.findProductBySku(item.sku, { detail: true, supplierCost: false });
  let productSync = { alerts: [] };
  if (!product?.id && operation === "entry") {
    productSync = await createProductAndResolveId(client, item);
    product = { id: productSync.productId, codigo: item.sku };
    if (product.id) productSync.alerts = mergeBlingAlerts(productSync.alerts, supplierSync.alerts, await ensureOptionalProductSupplier(client, item, product.id, supplierSync.supplier));
  } else if (product?.id && operation === "entry") {
    productSync = await saveProductWithBlingFallback(client, {
      operation: "update",
      product: item,
      existing: product,
      productId: product.id,
      allowExistingOnDuplicateCode: true
    });
    productSync.alerts = mergeBlingAlerts(productSync.alerts, supplierSync.alerts, await ensureOptionalProductSupplier(client, item, product.id, supplierSync.supplier));
  }
  if (!product?.id) throw new Error(`Produto ${item.sku} nao encontrado no Bling.`);

  const payloadBuilder = operation === "exit" ? buildBlingStockExitPayload : buildBlingStockEntryPayload;
  const response = await client.createStockEntry(
    payloadBuilder(
      { ...item, quantidade: item.quantidade ?? 1, qtdConferida: item.qtdConferida ?? 1 },
      {
        productId: product.id,
        depositoId: deposito.id,
        observacao
      }
    )
  );

  return {
    ok: true,
    operation,
    sku: item.sku,
    blingProductId: product.id,
    deposito: { id: deposito.id, descricao: deposito.descricao || depositoName },
    alerts: productSync.alerts,
    results: [{ sku: item.sku, status: operation === "entry" ? "entered" : "exited", blingProductId: product.id, alerts: productSync.alerts }],
    response
  };
}

export async function prepareBlingWmsInventoryEntry({ integration, sku, depositName, observation, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const deposits = (await client.findDepositsByName(depositName)).filter((deposit) => deposit.id && normalizeText(deposit.descricao) === normalizeText(depositName));
  if (deposits.length !== 1) throw new Error(`Confira o cadastro do depósito ${depositName} no Bling.`);
  const products = (await client.findProductsBySkus([sku])).filter((product) => product.id && !["I", "E"].includes(product.situacao));
  if (!products.length) throw new Error(`SKU ${sku} sem cadastro ativo no Bling.`);
  if (products.length > 1) throw new Error(`SKU ${sku} tem mais de um cadastro ativo no Bling.`);

  return () => client.createStockEntry({
    produto: { id: Number(products[0].id) },
    deposito: { id: Number(deposits[0].id) },
    operacao: "E",
    quantidade: 1,
    observacoes: observation
  });
}

export function isRejectedBlingStockEntry(error) {
  return error instanceof BlingApiError && [400, 401, 403, 404, 422, 429].includes(error.status);
}

export async function listBlingProductCategories({ integration, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const categories = [];
  const limite = 100;
  for (let pagina = 1; ; pagina += 1) {
    const { data } = await client.request("/categorias/produtos", { query: { pagina, limite } });
    if (!Array.isArray(data)) throw new Error("O Bling retornou uma lista de categorias inválida.");
    for (const { id, descricao, categoriaPai } of data) {
      if (Number.isSafeInteger(id) && id > 0 && descricao) {
        categories.push({ id, name: descricao, parentId: categoriaPai?.id || null });
      }
    }
    if (data.length < limite) return categories;
  }
}

export async function listBlingDeposits({ integration, saveIntegration, refresh = false }) {
  const client = new BlingApiClient(integration, saveIntegration);
  return client.listDeposits({ refresh });
}

// Outra empresa pode ter sido conectada: a lista antiga nao vale mais.
export function forgetBlingDeposits(userId, account = "principal") {
  depositsCache.forget(userId, account);
}

export async function getBlingStockBalancesForSkus({ integration, skus = [], depositoName, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const deposito = await client.findDepositByDescription(depositoName);
  if (!deposito?.id) throw new Error(`Deposito Bling nao encontrado: ${depositoName}`);

  const results = [];
  for (const batch of chunks(skus, 100)) {
    const products = await client.findProductsBySkus(batch);
    const productsBySku = new Map(products.map((product) => [normalizeCode(product.codigo), product]));
    const balancesByProductId = await client.getProductStockBalances(products.map((product) => product.id).filter(Boolean), deposito.id);
    for (const sku of batch) {
      const product = productsBySku.get(normalizeCode(sku));
      if (!product?.id) {
        results.push({ sku, status: "not_found", balance: 0 });
        continue;
      }
      results.push({ sku, status: "found", blingProductId: product.id, balance: balancesByProductId.get(String(product.id)) || 0 });
    }
  }
  return { deposito: { id: deposito.id, descricao: deposito.descricao || depositoName }, results };
}

export async function listBlingSalesOrdersForStore({ integration, storeName = "", storeId = "", saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  return client.listSalesOrdersForStore({ storeName, storeId });
}

// PDF da etiqueta de envio (ex.: Mercado Envios) com a DANFE simplificada, como o Bling devolve.
export async function getBlingShippingLabelPdf({ integration, blingPedidoId, saveIntegration }) {
  const orderId = String(blingPedidoId || "").trim();
  if (!orderId) throw new Error("Pedido sem vinculo com o Bling.");
  const client = new BlingApiClient(integration, saveIntegration);

  const labels = await client.getShippingLabelLinks([orderId], "PDF");
  const label = labels.find((row) => String(row?.id) === orderId) || labels[0];
  if (!label) throw new Error("Etiqueta nao disponivel para este pedido.");
  if (!label.link) {
    const note = String(label.observacao || label.dataLiberacao || label.mensagem || "");
    const releaseDate = note.match(/\d{2}\/\d{2}\/\d{4}/)?.[0] || note.match(/\d{4}-\d{2}-\d{2}/)?.[0]?.split("-").reverse().join("/");
    throw new Error(releaseDate
      ? `Aguardando liberacao da etiqueta. Disponivel em: ${releaseDate}`
      : "Etiqueta ainda nao liberada pela logistica do pedido (Mercado Livre ou transportadora).");
  }

  const response = await fetchWithTimeout(label.link);
  if (!response.ok) throw new Error("Nao foi possivel carregar a etiqueta PDF.");
  const content = Buffer.from(await response.arrayBuffer());
  if (content.subarray(0, 4).toString("latin1") !== "%PDF") {
    throw new Error(label.observacao || "O Bling devolveu a etiqueta em formato diferente de PDF. Configure a logistica para PDF.");
  }
  return content;
}

// Confere se a autorizacao continua valida com uma consulta leve. O cliente so renova o token
// quando ele esta vencendo (ou se o Bling responder 401), e salva o token novo.
export async function checkBlingConnection({ integration, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  await client.request("/produtos", { query: { limite: 1 } });
  return true;
}

// Empresa dona do token: identifica qual conta Bling foi autorizada.
export async function getBlingCompany({ integration, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const company = await client.getCompany();
  return company ? { id: String(company.id || "").trim(), name: String(company.nome || "").trim(), cnpj: String(company.cnpj || "").trim() } : null;
}

// Busca leve (so o cadastro) para validar SKU no inventario do WMS.
export async function findBlingProductForWms({ integration, code, saveIntegration }) {
  const normalizedCode = normalizeCode(code);
  if (!normalizedCode) return null;
  const client = new BlingApiClient(integration, saveIntegration);
  const product = await client.findProductBySku(normalizedCode);
  if (!product) return null;
  return {
    sku: normalizeCode(product.codigo || normalizedCode),
    codigoMl: normalizeCode(product.marca),
    ean: String(product.gtin || product.gtinEmbalagem || "").trim(),
    descricao: product.nome || product.descricao || normalizedCode
  };
}

// Leitura de vendas para o painel da TV: pedidos Atendidos do periodo, detalhe (itens e vendedor),
// nome do vendedor e foto do produto. Um cliente so por conta, para respeitar o limite do Bling.
export function createBlingSalesReader({ integration, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  return {
    listAttendedOrders: (period) => client.listAttendedSalesOrders(period),
    listSalesChannels: () => client.listSalesChannels(),
    async getOrderDetail(id) {
      const order = await client.getSalesOrder(id);
      return order ? blingSalesOrderToTvDetail(order) : null;
    },
    async getSellerName(id) {
      const payload = await client.request(`/vendedores/${encodeURIComponent(id)}`);
      const seller = payload?.data || {};
      return String(seller.contato?.nome || seller.nome || "").trim();
    },
    async getProductImage(id) {
      const payload = await client.request(`/produtos/${encodeURIComponent(id)}`);
      const images = payload?.data?.midia?.imagens || {};
      const image = [...(images.internas || []), ...(images.externas || [])].find((candidate) => candidate?.link || candidate?.linkMiniatura);
      return String(image?.linkMiniatura || image?.link || "").trim();
    }
  };
}

export async function listBlingSalesChannels({ integration, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  return client.listSalesChannels();
}

// Canais que vendem pelo deposito: cada canal tem seu deposito fixo no Bling (por filial).
export async function listBlingSalesChannelsForDeposit({ integration, depositName, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const expected = normalizeText(depositName);
  const deposit = (await client.findDepositsByName(depositName)).find((candidate) => normalizeText(candidate.descricao) === expected);
  if (!deposit) throw new Error(`Deposito "${depositName}" nao encontrado nesta conta Bling.`);
  const channels = await client.listSalesChannels();
  const result = [];
  for (const channel of channels) {
    const detail = await client.getSalesChannel(channel.id).catch(() => null);
    const depositIds = (detail?.filiais || []).map((filial) => String(filial?.deposito?.id || "")).filter(Boolean);
    if (depositIds.includes(String(deposit.id))) result.push({ ...channel, depositId: String(deposit.id) });
  }
  return result;
}

export async function deleteBlingProductBySku({ integration, sku, saveIntegration }) {
  const client = new BlingApiClient(integration, saveIntegration);
  const product = await client.findProductBySku(sku);
  if (!product?.id) return { status: "not_found", sku };
  try {
    await client.deleteProduct(product.id);
  } catch (error) {
    if (error?.name !== "BlingApiError" || error.status === 401 || error.status === 403) throw error;
    return { status: "delete_failed", ok: false, sku, blingProductId: product.id, error: error.message };
  }
  return { status: "deleted", sku, blingProductId: product.id };
}

// Movimento enviado ao Bling sem resposta clara: pode ter sido registrado. Repetir sozinho poderia mover em dobro.
export class BlingTransferUnconfirmedError extends Error {
  constructor(message) {
    super(message);
    this.name = "BlingTransferUnconfirmedError";
  }
}

// progresso = { feitos, enviando }: cada item sao 2 movimentos (saida e entrada), na ordem de items.
// Com saveProgress, o andamento e gravado antes de cada movimento; numa nova tentativa so vai o que falta.
export async function syncBlingStockTransfers({ integration, items, depositoOrigemName, depositoDestinoName, observacao, saveIntegration, progresso = null, saveProgress = null }) {
  let feitos = Number(progresso?.feitos || 0);
  if (progresso?.enviando) throw unconfirmedTransfer(items, feitos);
  const client = new BlingApiClient(integration, saveIntegration);
  const origem = await client.findDepositByDescription(depositoOrigemName);
  if (!origem?.id) throw new Error(`Deposito Bling de origem nao encontrado: ${depositoOrigemName}`);
  const destino = await client.findDepositByDescription(depositoDestinoName);
  if (!destino?.id) throw new Error(`Deposito Bling de destino nao encontrado: ${depositoDestinoName}`);
  if (String(origem.id) === String(destino.id)) throw new Error("Escolha depositos diferentes para transferir.");

  // Confere o cadastro de todos os SKUs ANTES do primeiro movimento: erro de cadastro nao deixa lote movido pela metade.
  const productsBySku = new Map();
  for (const item of items) {
    if (productsBySku.has(item.sku)) continue;
    const product = await client.findProductBySku(item.sku);
    if (!product?.id) throw new Error(`Produto ${item.sku} nao encontrado no Bling.`);
    productsBySku.set(item.sku, product);
  }

  const results = [];
  for (const [index, item] of items.entries()) {
    const product = productsBySku.get(item.sku);
    const payloads = buildBlingStockTransferPayload(item, {
      productId: product.id,
      depositoOrigemId: origem.id,
      depositoDestinoId: destino.id,
      observacao
    });
    const response = {};
    for (const [offset, movimento] of ["saida", "entrada"].entries()) {
      const passo = index * 2 + offset;
      if (passo < feitos) continue;
      // renova o token antes de marcar o envio: falha aqui ainda nao tocou no estoque
      await client.refreshTokenIfNeeded();
      await saveProgress?.({ feitos: passo, enviando: true });
      try {
        response[movimento] = await client.createStockEntry(payloads[movimento]);
      } catch (error) {
        if (!saveProgress) throw error;
        // 429 e recusa: o Bling (ou o proprio limitador) nao registrou o movimento
        if (!isRejectedBlingStockEntry(error) && error?.status !== 429) throw unconfirmedTransfer(items, passo, error);
        await saveProgress({ feitos: passo, enviando: false });
        throw error;
      }
      feitos = passo + 1;
    }
    results.push({ sku: item.sku, status: "transferred", blingProductId: product.id, response });
  }
  await saveProgress?.({ feitos, enviando: false });

  return {
    ...summarizeSync(results),
    transferred: results.length,
    depositoOrigem: { id: origem.id, descricao: origem.descricao || depositoOrigemName },
    depositoDestino: { id: destino.id, descricao: destino.descricao || depositoDestinoName }
  };
}

function unconfirmedTransfer(items, passo, error = null) {
  const item = items[Math.floor(passo / 2)];
  const movimento = passo % 2 ? "entrada no destino" : "saida da origem";
  const motivo = error?.message ? ` (${error.message})` : "";
  return new BlingTransferUnconfirmedError(
    `O Bling nao confirmou a ${movimento} do SKU ${item?.sku || "?"}${motivo}. Confira esse movimento no Bling antes de reenviar; os itens anteriores ja foram movidos.`
  );
}

export async function updateBlingProductFromTriage({ integration, item, saveIntegration }) {
  const sku = normalizeCode(item?.sku || item?.productCode || item?.codigoBling2);
  if (!sku) return { ok: false, skipped: true, error: "SKU/codigo do produto nao informado para atualizar no Bling." };
  const client = new BlingApiClient(integration, saveIntegration);
  const product = await client.findProductBySku(sku, { detail: true });
  if (!product?.id) return { ok: false, skipped: true, error: `Produto nao encontrado no Bling: ${sku}` };

  const payload = compactObject({
    ...product,
    nome: product.nome || item.descricao || sku,
    codigo: product.codigo || sku,
    gtin: item.ean || product.gtin || "",
    gtinEmbalagem: item.ean || product.gtinEmbalagem || product.gtin || "",
    marca: item.asin || product.marca || "",
    dataValidade: item.dataValidade || product.dataValidade || "",
    pesoLiquido: item.pesoCaixa || product.pesoLiquido || product.pesoBruto || "",
    pesoBruto: item.pesoCaixa || product.pesoBruto || product.pesoLiquido || "",
    dimensoes: buildBlingDimensionsPayload(item) || product.dimensoes
  });
  const response = await client.updateProduct(product.id, payload);
  return { ok: true, status: "updated", sku, blingProductId: product.id, response };
}

export async function lookupBlingProductForTriage({ integration, code, saveIntegration }) {
  const normalizedCode = normalizeCode(code);
  if (!normalizedCode) return null;
  const client = new BlingApiClient(integration, saveIntegration);
  const product = await client.findProductBySku(normalizedCode, { detail: true });
  return product ? blingProductToTriageLookup(product, normalizedCode) : null;
}

export function blingProductToTriageLookup(product = {}, fallbackCode = "") {
  const code = normalizeCode(product.codigo || fallbackCode);
  const ean = String(product.gtin || product.gtinEmbalagem || product.ean || "").trim();
  const asin = normalizeCode(product.marca);
  const dimensoes = product.dimensoes || {};
  const triageDimensions = compactObject({
    alturaCaixa: dimensoes.altura || product.alturaCaixa || "",
    larguraCaixa: dimensoes.largura || product.larguraCaixa || "",
    comprimentoCaixa: dimensoes.profundidade || dimensoes.comprimento || product.comprimentoCaixa || "",
    pesoCaixa: product.pesoBruto || product.pesoLiquido || product.pesoCaixa || ""
  });
  return {
    productCode: code,
    sku: code,
    ean,
    asin,
    codigoBling2: code,
    descricao: product.nome || product.descricaoCurta || product.descricao || code,
    valorUnit: numberOrZero(product.preco ?? product.valorUnit ?? product.precoVenda),
    precoCusto: numberOrZero(product.precoCusto ?? product.precoCompra ?? product.custo),
    categoria: product.categoria?.descricao || product.categoria || "",
    subcategoria: "",
    ...triageDimensions,
    source: "bling",
    sourceLotId: "",
    sourceLotName: "Bling"
  };
}

const auctionKitRequests = new Map();

export async function createBlingAuctionKit(options) {
  const key = JSON.stringify([options.integration?.accessToken, options.lot?.id]);
  if (auctionKitRequests.has(key)) return auctionKitRequests.get(key);
  const pending = createBlingAuctionKitOnce(options);
  auctionKitRequests.set(key, pending);
  try {
    return await pending;
  } finally {
    auctionKitRequests.delete(key);
  }
}

async function createBlingAuctionKitOnce({ integration, lot, saveIntegration, productName, salePrice }) {
  if (!lot?.id) throw new Error("Agrupamento nao encontrado.");
  const auction = lot.type === "leilao";
  if (auction && !["ready_sync", "synced"].includes(lot.status)) throw new Error("Feche o agrupamento de leilao antes de criar o lote.");
  if (!lot.items?.length) throw new Error("O agrupamento esta vazio.");
  const price = Number(salePrice);
  if (!Number.isFinite(price) || Math.round(price * 100) < 1) throw new Error("Informe um preco de venda maior que zero.");
  if (!/^LOTE \d{3,}$/.test(productName || "")) throw new Error("Nome sequencial do lote nao reservado.");
  const client = new BlingApiClient(integration, saveIntegration);
  const codigo = `${auction ? "LEILAO" : "LOTE"}-${lot.id}`;
  const quantities = new Map();
  for (const item of lot.items) {
    const sku = String(item.sku || "").trim();
    const quantity = Number(item.quantidade);
    if (!sku || !Number.isFinite(quantity) || quantity <= 0) throw new Error("Componente sem SKU ou quantidade valida.");
    quantities.set(sku, (quantities.get(sku) || 0) + quantity);
  }
  const componentes = [];
  for (const [sku, quantidade] of quantities) {
    const product = await client.findProductBySku(sku, { supplierCost: false });
    if (!product?.id) throw new Error(`Cadastre o componente ${sku} no Bling antes de criar o lote.`);
    componentes.push({ produto: { id: product.id }, quantidade });
  }
  const existing = await client.findProductBySku(codigo, { detail: true, supplierCost: false });
  if (existing) {
    const signature = (rows) => JSON.stringify((rows || []).map((row) => [String(row.produto?.id), Number(row.quantidade)]).sort((a, b) => a[0].localeCompare(b[0])));
    if (existing.formato !== "E" || signature(existing.estrutura?.componentes) !== signature(componentes)) throw new Error("O SKU do lote ja existe no Bling com outra composicao. Confira o cadastro.");
    if (!Number.isFinite(Number(existing.preco)) || Math.abs(Number(existing.preco) - price) > 0.005) throw new Error("O lote ja existe no Bling com outro preco. Confira o cadastro antes de tentar novamente.");
    return { ok: true, id: existing.id, codigo, nome: existing.nome, preco: existing.preco, existing: true };
  }
  const created = await client.createProduct({
    nome: productName, codigo, tipo: "P", situacao: "A", formato: "E", unidade: "UN", preco: Math.round(price * 100) / 100,
    estrutura: { tipoEstoque: "V", lancamentoEstoque: "M", componentes }
  });
  const id = created?.data?.id;
  if (!id) throw new Error("Bling nao confirmou o ID do lote. Tente novamente para conferir o cadastro.");
  return { ok: true, id, codigo, nome: productName, preco: price, existing: false };
}

class BlingApiClient {
  constructor(integration, saveIntegration) {
    if (!integration?.accessToken) throw new Error("Autorize a integracao Bling antes de enviar dados.");
    this.integration = integration;
    this.saveIntegration = saveIntegration;
    this.rateLimiter = getBlingRateLimiter(integration);
    this.depositsOwner = integration.userId || integration.accessToken;
    this.depositsAccount = integration.account || "principal";
    this.supplierContactType = null;
  }

  async getCategoryMappings(product) {
    if (!normalizeText(product.categoria)) return [];
    this.categoryMappings ??= this.integration.getCategoryMappings?.() || Promise.resolve([]);
    return this.categoryMappings;
  }

  async findProductBySku(sku, { detail = false, supplierCost: includeSupplierCost = true } = {}) {
    const payload = await this.request("/produtos", {
      query: { "codigos[]": sku, criterio: 5, limite: 1 }
    });
    const product = (payload?.data || []).find((candidate) => normalizeCode(candidate.codigo) === normalizeCode(sku));
    if (!detail || !product?.id) return product || null;
    const detailPayload = await this.request(`/produtos/${encodeURIComponent(product.id)}`);
    const detailedProduct = { ...product, ...(detailPayload?.data || {}) };
    const supplierCost = includeSupplierCost ? await this.findProductSupplierCost(product.id) : 0;
    return supplierCost > 0 ? { ...detailedProduct, precoCusto: supplierCost, precoCompra: supplierCost } : detailedProduct;
  }

  async findProductsBySkus(skus = []) {
    if (!skus.length) return [];
    const payload = await this.request("/produtos", {
      query: { "codigos[]": skus, criterio: 5, limite: Math.min(Math.max(skus.length, 1), 100) }
    });
    const wanted = new Set(skus.map(normalizeCode));
    return (payload?.data || []).filter((candidate) => wanted.has(normalizeCode(candidate.codigo)));
  }

  async createProduct(payload) {
    return this.request("/produtos", { method: "POST", body: payload });
  }

  async updateProduct(productId, payload) {
    return this.request(`/produtos/${encodeURIComponent(productId)}`, { method: "PUT", body: payload });
  }

  async deleteProduct(productId) {
    return this.request(`/produtos/${encodeURIComponent(productId)}`, { method: "DELETE" });
  }

  async prepareSupplierForItems(items = []) {
    const supplierName = (items || []).map((item) => item?.fornecedor).find(Boolean);
    if (!supplierName) return null;
    const supplier = await this.findOrCreateSupplier(supplierName);
    if (!supplier?.id) throw new Error(`Fornecedor Bling nao retornou ID: ${supplierName}`);
    return supplier;
  }

  async ensureProductSupplier(product, productId, supplier = null) {
    if (!product?.fornecedor || !productId) return null;
    supplier = supplier || (await this.findOrCreateSupplier(product.fornecedor));
    if (!supplier?.id) throw new Error(`Fornecedor Bling nao retornou ID: ${product.fornecedor}`);
    const existing = await this.findProductSupplier(productId, supplier.id);
    if (existing?.id) return this.updateProductSupplier(existing.id, buildBlingProductSupplierPayload(product, { productId, supplierId: supplier.id }));
    return this.createProductSupplier(buildBlingProductSupplierPayload(product, { productId, supplierId: supplier.id }));
  }

  async findProductSupplier(productId, supplierId) {
    const payload = await this.request("/produtos/fornecedores", {
      query: { idProduto: productId, limite: 100 }
    });
    return (payload?.data || []).find((item) => {
      return String(item.produto?.id || item.idProduto || "") === String(productId) && String(item.fornecedor?.id || item.idFornecedor || "") === String(supplierId);
    });
  }

  async findProductSupplierCost(productId) {
    const payload = await this.request("/produtos/fornecedores", {
      query: { idProduto: productId, limite: 100 }
    });
    return supplierCostFromPayload(payload?.data || []);
  }

  async findOrCreateSupplier(name) {
    const normalized = normalizeText(name);
    if (!normalized) return null;
    const cacheKey = blingSupplierCacheKey(this.integration, normalized);
    const cached = blingSupplierCache.get(cacheKey);
    if (cached) return cached instanceof Promise ? await cached : cached;

    const pending = this.findOrCreateSupplierFresh(name, normalized);
    blingSupplierCache.set(cacheKey, pending);
    try {
      const supplier = await pending;
      if (supplier?.id) {
        blingSupplierCache.set(cacheKey, supplier);
      } else {
        blingSupplierCache.delete(cacheKey);
      }
      return supplier;
    } catch (error) {
      blingSupplierCache.delete(cacheKey);
      throw error;
    }
  }

  async findOrCreateSupplierFresh(name, normalized) {
    const supplierType = await this.findSupplierContactType();
    if (!supplierType?.id) throw new Error("Tipo de contato Fornecedor nao encontrado no Bling.");
    const payload = await this.request("/contatos", {
      query: { pesquisa: name, limite: 100 }
    });
    const existing = (payload?.data || []).find((contact) => normalizeText(contact.nome) === normalized);
    if (existing?.id) return this.ensureSupplierContactType(existing, supplierType);

    const created = await this.request("/contatos", {
      method: "POST",
      body: buildBlingSupplierContactPayload(name, supplierType)
    });
    return created?.data || null;
  }

  async findSupplierContactType() {
    if (this.supplierContactType) return this.supplierContactType;
    const payload = await this.request("/contatos/tipos");
    this.supplierContactType = (payload?.data || []).find((type) => normalizeText(type.descricao) === "fornecedor") || null;
    return this.supplierContactType;
  }

  async ensureSupplierContactType(contact, supplierType) {
    if (!contact?.id || !supplierType?.id) return contact;
    const detail = await this.request(`/contatos/${encodeURIComponent(contact.id)}`);
    const fullContact = detail?.data || contact;
    const currentTypes = Array.isArray(fullContact.tiposContato) ? fullContact.tiposContato : [];
    if (currentTypes.some((type) => String(type.id) === String(supplierType.id) || normalizeText(type.descricao) === "fornecedor")) return fullContact;

    await this.request(`/contatos/${encodeURIComponent(contact.id)}`, {
      method: "PUT",
      body: buildBlingSupplierContactPayload(fullContact.nome || contact.nome, supplierType, fullContact)
    });
    return { ...fullContact, tiposContato: mergeContactTypes(currentTypes, supplierType) };
  }

  async createProductSupplier(payload) {
    return this.request("/produtos/fornecedores", { method: "POST", body: payload });
  }

  async updateProductSupplier(productSupplierId, payload) {
    return this.request(`/produtos/fornecedores/${encodeURIComponent(productSupplierId)}`, { method: "PUT", body: payload });
  }

  async findDepositByDescription(description) {
    const deposits = await this.findDepositsByName(description);
    const normalized = normalizeText(description);
    return deposits.find((deposito) => normalizeText(deposito.descricao) === normalized) || deposits[0];
  }

  // Usa a lista guardada; so pergunta pelo nome ao Bling quando ela nao tem exatamente um deposito
  // com esse nome (deposito criado agora, repetido ou fora dos 100 primeiros).
  async findDepositsByName(name) {
    const normalized = normalizeText(name);
    const known = (await this.listDeposits()).filter((deposito) => deposito.id && normalizeText(deposito.descricao) === normalized);
    if (known.length === 1) return known;
    const payload = await this.request("/depositos", {
      query: { descricao: name, situacao: 1, limite: 100 }
    });
    return payload?.data || [];
  }

  async listDeposits({ refresh = false } = {}) {
    return depositsCache.get(this.depositsOwner, this.depositsAccount, async () => {
      const payload = await this.request("/depositos", {
        query: { situacao: 1, limite: 100 }
      });
      return (payload?.data || []).map((deposito) => ({
        id: deposito.id,
        descricao: deposito.descricao || ""
      }));
    }, { refresh });
  }

  // O vendedor marca o pedido como Atendido no Bling e isso libera a expedicao. Busca os pedidos
  // que viraram Atendido nos ultimos dias (o ID da situacao muda de conta para conta).
  async listSalesOrdersForStore({ storeName = "", storeId = "", sinceDays = WMS_EXPEDITION_LOOKBACK_DAYS } = {}) {
    const situations = await this.listSalesOrderSituations();
    const attendedIds = attendedSituationIds(situations);
    const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const query = { limite: 100, "idsSituacoes[]": attendedIds, dataAlteracaoInicial: since };
    if (storeId) query.idLoja = storeId;
    const rows = [];
    for (let pagina = 1; pagina <= WMS_EXPEDITION_MAX_PAGES; pagina += 1) {
      const page = (await this.request("/pedidos/vendas", { query: { pagina, ...query } }))?.data || [];
      rows.push(...page);
      if (page.length < query.limite) break;
    }
    const filtered = storeId
      ? rows
      : rows.filter((order) => blingOrderStoreMatches(order, { storeName }));

    const orders = [];
    for (const row of filtered) {
      const id = row?.id;
      let detail = row;
      if (id) {
        try {
          const detailPayload = await this.request(`/pedidos/vendas/${encodeURIComponent(id)}`);
          detail = detailPayload?.data || row;
        } catch {
          detail = row;
        }
      }
      const order = blingSalesOrderToWmsOrder(detail, { fallbackStoreName: storeName, fallbackStoreId: storeId });
      if (order.items.length) orders.push(order);
    }
    return orders;
  }

  // Pedidos Atendidos com data entre startDay e endDay (YYYY-MM-DD). A listagem ja traz total e loja.
  async listAttendedSalesOrders({ startDay, endDay, maxPages = 200 } = {}) {
    // Situacoes so acrescentam as personalizadas; sem acesso a elas, vale o Atendido padrao (ID 9).
    const situations = await this.listSalesOrderSituations().catch(() => []);
    const attendedIds = attendedSituationIds(situations);
    const query = { limite: 100, "idsSituacoes[]": attendedIds, dataInicial: startDay, dataFinal: endDay };
    const orders = [];
    for (let pagina = 1; pagina <= maxPages; pagina += 1) {
      const page = (await this.request("/pedidos/vendas", { query: { pagina, ...query } }))?.data || [];
      for (const row of page) {
        const id = String(row?.id || "").trim();
        if (!id) continue;
        orders.push({
          id,
          day: String(row.data || "").slice(0, 10),
          total: numberOrZero(row.total),
          storeId: String(row.loja?.id ?? "0").trim() || "0"
        });
      }
      if (page.length < query.limite) break;
    }
    return orders;
  }

  async getCompany() {
    const payload = await this.request("/empresas/me/dados-basicos");
    return payload?.data || null;
  }

  async getSalesOrder(id) {
    const payload = await this.request(`/pedidos/vendas/${encodeURIComponent(id)}`);
    return payload?.data || null;
  }

  async getSalesChannel(id) {
    const payload = await this.request(`/canais-venda/${encodeURIComponent(id)}`);
    return payload?.data || null;
  }

  async listSalesChannels() {
    const payload = await this.request("/canais-venda", { query: { pagina: 1, limite: 100 } });
    return (payload?.data || [])
      .map((channel) => ({
        id: String(channel.id || "").trim(),
        name: String(channel.descricao || channel.nome || `Loja ${channel.id}`).trim(),
        type: String(channel.tipo || "").trim(),
        active: channel.situacao === undefined ? true : Number(channel.situacao) === 1
      }))
      .filter((channel) => channel.id && channel.id !== "0");
  }

  // Situacoes do modulo Vendas da conta (os IDs variam de conta para conta).
  async listSalesOrderSituations() {
    const modules = (await this.request("/situacoes/modulos"))?.data || [];
    const salesModule = modules.find((module) => normalizeText(module.nome) === "vendas")
      || modules.find((module) => /pedidos de venda/.test(normalizeText(module.descricao)));
    if (!salesModule?.id) return [];
    const payload = await this.request(`/situacoes/modulos/${encodeURIComponent(salesModule.id)}`);
    return (payload?.data || []).map((situation) => ({
      id: Number(situation.id),
      name: String(situation.nome || "").trim(),
      inheritedId: Number(situation.idHerdado || 0)
    }));
  }

  async getShippingLabelLinks(orderIds = [], formato = "PDF") {
    const payload = await this.request("/logisticas/etiquetas", {
      query: { formato, "idsVendas[]": orderIds }
    });
    return payload?.data || [];
  }

  async createStockEntry(payload) {
    return this.request("/estoques", { method: "POST", body: payload });
  }

  async getProductStockBalance(productId, depositoId) {
    try {
      const payload = await this.request(`/estoques/saldos/${encodeURIComponent(depositoId)}`, {
        query: { "idsProdutos[]": productId }
      });
      return stockBalanceFromPayload(payload, productId);
    } catch (error) {
      const payload = await this.request("/estoques/saldos", {
        query: { "idsProdutos[]": productId }
      });
      return stockBalanceFromPayload(payload, productId);
    }
  }

  async getProductStockBalances(productIds = [], depositoId) {
    if (!productIds.length) return new Map();
    try {
      const payload = await this.request(`/estoques/saldos/${encodeURIComponent(depositoId)}`, {
        query: { "idsProdutos[]": productIds }
      });
      return stockBalancesFromPayload(payload);
    } catch (error) {
      const payload = await this.request("/estoques/saldos", {
        query: { "idsProdutos[]": productIds }
      });
      return stockBalancesFromPayload(payload);
    }
  }

  async request(path, { method = "GET", query = {}, body = null, retry = true, rateLimitRetries = 0 } = {}) {
    await this.refreshTokenIfNeeded();

    const url = new URL(`${BLING_API_BASE_URL}${path}`);
    for (const [key, value] of Object.entries(query)) {
      const values = Array.isArray(value) ? value : [value];
      for (const entry of values) {
        if (entry !== undefined && entry !== null && entry !== "") url.searchParams.append(key, String(entry));
      }
    }

    await this.waitForRequestSlot(blingUsageLabel(method, path));

    const response = await fetchWithTimeout(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.integration.accessToken}`,
        "enable-jwt": "1",
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });

    if (response.status === 401 && retry && this.integration.refreshToken) {
      await this.refreshToken();
      return this.request(path, { method, query, body, retry: false, rateLimitRetries });
    }

    if (response.status === 429) {
      const payload = await response.json().catch(() => ({}));
      this.rateLimiter.onRateLimit(response, payload, rateLimitRetries);
      return this.request(path, { method, query, body, retry, rateLimitRetries: rateLimitRetries + 1 });
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new BlingApiError(blingErrorMessage(payload, response.status), { status: response.status, payload });
    return payload;
  }

  async refreshTokenIfNeeded() {
    if (!this.integration.refreshToken || !this.integration.tokenExpiresAt) return;
    const expiresAt = new Date(this.integration.tokenExpiresAt).getTime();
    if (Number.isFinite(expiresAt) && expiresAt - Date.now() > 60_000) return;
    await this.refreshToken();
  }

  async refreshToken() {
    this.integration = await refreshBlingIntegrationToken(this.integration);
    if (this.saveIntegration) await this.saveIntegration(this.integration);
  }

  async waitForRequestSlot(label) {
    await this.rateLimiter.acquire(label);
  }
}

function summarizeSync(results) {
  return {
    ok: true,
    count: results.length,
    created: results.filter((item) => item.status === "created").length,
    updated: results.filter((item) => item.status === "updated").length,
    skipped: results.filter((item) => item.status === "skipped").length,
    missing: results.filter((item) => item.status === "missing").length,
    failed: results.filter((item) => item.status === "error").length,
    entered: results.filter((item) => item.status === "entered").length,
    exited: results.filter((item) => item.status === "exited").length,
    transferred: results.filter((item) => item.status === "transferred").length,
    alerted: results.filter((item) => (item.alerts || []).length).length,
    results
  };
}

// "Atendido" padrao do Bling tem o ID fixo 9 em todas as contas; situacoes personalizadas herdam dele.
const BLING_ATTENDED_SITUATION_ID = 9;

function attendedSituationIds(situations = []) {
  const ids = situations
    .filter((situation) => normalizeText(situation.name) === "atendido" || situation.inheritedId === BLING_ATTENDED_SITUATION_ID)
    .map((situation) => situation.id);
  return [...new Set([BLING_ATTENDED_SITUATION_ID, ...ids])];
}

function blingOrderStoreMatches(order = {}, { storeName = "" } = {}) {
  const expected = normalizeText(storeName);
  if (!expected) return true;
  const candidates = [
    order.loja?.nome,
    order.loja?.descricao,
    order.lojaNome,
    order.nomeLoja,
    order.ecommerce?.nome,
    order.ecommerce?.descricao
  ];
  return candidates.some((value) => normalizeText(value) === expected);
}

function blingSalesOrderToWmsOrder(order = {}, { fallbackStoreName = "", fallbackStoreId = "" } = {}) {
  const items = Array.isArray(order.itens) ? order.itens : [];
  return {
    pedidoNumero: String(order.numero || order.numeroPedidoLoja || order.id || "").trim(),
    blingPedidoId: String(order.id || "").trim(),
    lojaNome: String(order.loja?.nome || order.loja?.descricao || order.lojaNome || order.nomeLoja || fallbackStoreName || "").trim(),
    blingStoreId: String(order.loja?.id || order.idLoja || order.ecommerce?.id || fallbackStoreId || "").trim(),
    situacao: order.situacao?.descricao || order.situacao?.nome || order.situacao || "",
    items: items.map(blingSalesOrderItemToWmsItem).filter(Boolean)
  };
}

// Detalhe enxuto do pedido para o painel: vendedor e itens (sku, descricao, quantidade, valor total, produto).
function blingSalesOrderToTvDetail(order = {}) {
  const items = (Array.isArray(order.itens) ? order.itens : []).map((item) => {
    const quantity = numberOrZero(item.quantidade);
    return {
      sku: normalizeCode(item.codigo || item.produto?.codigo),
      name: String(item.descricao || item.produto?.nome || "").trim(),
      quantity,
      value: Math.round(quantity * numberOrZero(item.valor) * 100) / 100,
      productId: String(item.produto?.id || "").trim()
    };
  }).filter((item) => item.sku || item.name);
  return { sellerId: String(order.vendedor?.id || "").replace(/^0$/, "").trim(), items };
}

function blingSalesOrderItemToWmsItem(item = {}) {
  const product = item.produto || {};
  const sku = normalizeCode(product.codigo || item.codigo || item.sku);
  const codigoMl = normalizeCode(product.marca || item.codigoMl || item.asin || sku);
  const ean = normalizeCode(product.gtin || product.gtinEmbalagem || item.ean);
  const quantidade = Math.max(1, Math.round(numberOrZero(item.quantidade || item.qtd || 1)));
  if (!sku && !codigoMl && !ean) return null;
  return {
    sku: sku || codigoMl || ean,
    codigoMl: codigoMl || sku || "",
    ean,
    descricao: item.descricao || product.nome || product.descricao || sku || codigoMl || ean,
    quantidade
  };
}

async function prepareOptionalSupplierForItems(client, items = []) {
  try {
    return { supplier: await client.prepareSupplierForItems(items), alerts: [] };
  } catch (error) {
    return { supplier: null, alerts: [supplierBlingAlert(error)] };
  }
}

async function ensureOptionalProductSupplier(client, product, productId, supplier = null) {
  if (product?.fornecedor && !supplier) return [];
  try {
    await client.ensureProductSupplier(product, productId, supplier);
    return [];
  } catch (error) {
    return [supplierBlingAlert(error)];
  }
}

function supplierBlingAlert(error) {
  return {
    field: "fornecedor",
    message: `Fornecedor nao vinculado no Bling: ${error.message}`
  };
}

function mergeBlingAlerts(...groups) {
  return groups.flat().filter(Boolean);
}

class BlingHomologationClient {
  constructor({ integration, saveIntegration, fetchImpl }) {
    this.integration = integration;
    this.saveIntegration = saveIntegration;
    this.fetchImpl = fetchImpl;
    this.homologationHash = null;
    this.rateLimiter = getBlingRateLimiter(integration);
    this.tokenRefreshed = false;
  }

  async request(path, { method = "GET", body = null, retry = true, rateLimitRetries = 0 } = {}) {
    await this.refreshTokenIfNeeded();
    await this.waitForRequestSlot(blingUsageLabel(method, path));

    const response = await this.fetchImpl(`${BLING_API_BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.integration.accessToken}`,
        "enable-jwt": "1",
        Accept: "application/json",
        ...(this.homologationHash ? { [BLING_HOMOLOGATION_HEADER]: this.homologationHash } : {}),
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });

    this.updateHomologationHash(response);

    if (response.status === 401 && retry && this.integration.refreshToken) {
      await this.refreshToken();
      return this.request(path, { method, body, retry: false, rateLimitRetries });
    }

    if (response.status === 429) {
      const payload = await response.json().catch(() => ({}));
      this.rateLimiter.onRateLimit(response, payload, rateLimitRetries);
      return this.request(path, { method, body, retry, rateLimitRetries: rateLimitRetries + 1 });
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new BlingApiError(blingErrorMessage(payload, response.status), { status: response.status, payload });
    return payload;
  }

  updateHomologationHash(response) {
    const hash = response.headers?.get?.(BLING_HOMOLOGATION_HEADER);
    if (hash) this.homologationHash = hash;
  }

  async refreshTokenIfNeeded() {
    if (!this.integration.refreshToken || !this.integration.tokenExpiresAt) return;
    const expiresAt = new Date(this.integration.tokenExpiresAt).getTime();
    if (Number.isFinite(expiresAt) && expiresAt - Date.now() > 60_000) return;
    await this.refreshToken();
  }

  async refreshToken() {
    this.integration = await refreshBlingIntegrationToken(this.integration, { fetchImpl: this.fetchImpl });
    this.tokenRefreshed = true;
    if (this.saveIntegration) await this.saveIntegration(this.integration);
  }

  async waitForRequestSlot(label) {
    await this.rateLimiter.acquire(label);
  }
}

async function saveProductWithBlingFallback(client, { operation, product, existing = {}, productId = null, allowExistingOnDuplicateCode = false }) {
  const categoryMappings = await client.getCategoryMappings(product);
  const payload = buildBlingProductPayload(product, existing, { categoryMappings });
  try {
    const response = operation === "update"
      ? await client.updateProduct(productId, payload)
      : await client.createProduct(payload);
    return { response, alerts: [] };
  } catch (error) {
    // Stock entries already target this exact existing ID/SKU. A rejected
    // metadata change must not prevent the independent stock movement.
    const fields = error?.payload?.error?.fields;
    const duplicateCode = error?.status === 400 && Array.isArray(fields) && fields.length > 0 && fields.every((field) =>
      field.element === "codigo" && /ja foi cadastrado/.test(normalizeText(field.msg || field.message || ""))
    );
    if (allowExistingOnDuplicateCode && operation === "update" && productId &&
        normalizeCode(existing.codigo) === normalizeCode(product.sku) && duplicateCode) {
      return { response: null, alerts: [{
        field: "codigo",
        message: "Entrada registrada no cadastro existente do Bling. A atualizacao dos dados do produto continua pendente porque ha outro cadastro com o mesmo SKU no Bling."
      }] };
    }
    const invalidFields = invalidBlingProductFields(error);
    if (!invalidFields.length) throw error;

    const fallbackPayload = buildBlingProductPayload(product, existing, { categoryMappings, zeroInvalidFields: invalidFields });
    const response = operation === "update"
      ? await client.updateProduct(productId, fallbackPayload)
      : await client.createProduct(fallbackPayload);
    return {
      response,
      alerts: invalidFields.map((field) => ({
        field,
        message: blingProductAlertMessage(field)
      }))
    };
  }
}

async function createProductAndResolveId(client, product) {
  const created = await saveProductWithBlingFallback(client, { operation: "create", product });
  const responseProductId = blingProductIdFromResponse(created.response);
  const productId = responseProductId || (await client.findProductBySku(product.sku))?.id || null;
  if (!productId) {
    throw new Error(`O Bling recebeu o cadastro do produto ${product.sku || ""}, mas nao retornou nem confirmou o ID. Confira o SKU no Bling e tente novamente.`);
  }
  return { ...created, productId };
}

function blingProductIdFromResponse(response = {}) {
  const data = response?.data;
  if (data?.id) return data.id;
  if (data?.produto?.id) return data.produto.id;
  if (Array.isArray(data)) {
    const item = data.find((candidate) => candidate?.id || candidate?.produto?.id);
    return item?.id || item?.produto?.id || null;
  }
  return response?.id || response?.produto?.id || null;
}

function invalidBlingProductFields(error) {
  const parts = [
    error?.message,
    error?.payload?.error?.description,
    ...(Array.isArray(error?.payload?.error?.fields)
      ? error.payload.error.fields.flatMap((field) => [field.element, field.msg, field.message])
      : [])
  ];
  const text = normalizeText(parts.filter(Boolean).join(" "));
  const fields = [];
  if (/\b(ean|gtin|codigo de barras)\b/.test(text)) fields.push("ean");
  if (/\bncm\b/.test(text)) fields.push("ncm");
  return [...new Set(fields)];
}

function blingProductAlertMessage(field) {
  if (field === "ean") return "EAN nao aceito pelo Bling. Produto cadastrado com EAN zerado; corrija o EAN ou feche este alerta para aceitar o cadastro sem EAN.";
  if (field === "ncm") return "NCM nao aceito pelo Bling. Produto cadastrado com NCM zerado; corrija o NCM ou feche este alerta para aceitar o cadastro sem NCM.";
  return "Dado nao aceito pelo Bling. Produto cadastrado com valor zerado; corrija o dado ou feche este alerta.";
}

async function revokeBlingToken(integration, { token, hint }, fetchImpl) {
  const body = new URLSearchParams({ token });
  if (hint) body.set("token_type_hint", hint);

  const response = await fetchImpl(BLING_OAUTH_REVOKE_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${integration.clientId}:${integration.clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new BlingApiError(blingErrorMessage(payload, response.status), { status: response.status, payload });
}

class BlingApiError extends Error {
  constructor(message, { status, payload } = {}) {
    super(message);
    this.name = "BlingApiError";
    this.status = status;
    this.payload = payload;
  }
}

function blingErrorMessage(payload, status) {
  const description = payload?.error?.description || payload?.error_description || payload?.message || payload?.error;
  const fields = Array.isArray(payload?.error?.fields)
    ? payload.error.fields.map((field) => field.msg || field.message || field.element).filter(Boolean).join("; ")
    : "";
  return [description || `Erro ${status} na API do Bling`, fields].filter(Boolean).join(": ");
}

function supplierCostFromPayload(items = []) {
  for (const item of items) {
    const cost = numberOrZero(item?.precoCusto ?? item?.precoCompra ?? item?.custo ?? item?.valor);
    if (cost > 0) return cost;
  }
  return 0;
}

function compactObject(input) {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== "" && value !== null && value !== undefined));
}

function buildBlingMediaPayload(photoUrls) {
  const imagensURL = splitPhotoUrls(photoUrls)
    .filter(isDirectImageUrl)
    .map((link) => ({ link }));
  if (!imagensURL.length) return undefined;
  return {
    video: { url: "" },
    imagens: { imagensURL }
  };
}

function splitPhotoUrls(value) {
  return String(value || "")
    .split(/[\n\r,;|]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function isDirectImageUrl(value) {
  const raw = String(value || "").trim();
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(raw)) return true;
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    return /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function buildBlingTaxPayload(product = {}, existingTax = {}, { zeroNcm = false } = {}) {
  const ncm = zeroNcm ? "00000000" : normalizeNcmText(product.ncm);
  if (!ncm) return Object.keys(existingTax || {}).length ? existingTax : undefined;
  return compactObject({
    ...existingTax,
    origem: existingTax.origem ?? 0,
    ncm
  });
}

function normalizeNcmText(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 8);
}

function buildBlingDimensionsPayload(product = {}) {
  const altura = numberOrEmpty(product.alturaCaixa ?? product.altura);
  const largura = numberOrEmpty(product.larguraCaixa ?? product.largura);
  const profundidade = numberOrEmpty(product.comprimentoCaixa ?? product.comprimento ?? product.profundidade);
  if (altura === "" && largura === "" && profundidade === "") return undefined;
  return compactObject({
    largura,
    altura,
    profundidade,
    unidadeMedida: 1
  });
}

function normalizeCode(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function blingSupplierCacheKey(integration = {}, normalizedName = "") {
  return `${integration.accessToken || ""}:${normalizedName}`;
}

function numberOrZero(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function numberOrEmpty(value) {
  if (value === undefined || value === null || value === "") return "";
  const number = Number(String(value).replace(",", "."));
  return Number.isFinite(number) ? number : "";
}

function mergeContactTypes(types = [], supplierType) {
  const merged = Array.isArray(types) ? [...types] : [];
  if (!supplierType?.id) return merged;
  if (!merged.some((type) => String(type.id) === String(supplierType.id) || normalizeText(type.descricao) === "fornecedor")) {
    merged.push({ id: Number(supplierType.id), descricao: supplierType.descricao || "Fornecedor" });
  }
  return merged;
}

function stockBalanceFromPayload(payload, productId) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const row = rows.find((item) => {
    return String(item.produto?.id || item.idProduto || item.produtoId || item.id || "") === String(productId);
  }) || rows[0] || {};
  const value = row.saldoFisico ?? row.saldoFisicoTotal ?? row.saldo ?? row.quantidade ?? row.estoque ?? 0;
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function stockBalancesFromPayload(payload) {
  const result = new Map();
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  for (const row of rows) {
    const productId = row.produto?.id || row.idProduto || row.produtoId || row.id || "";
    if (!productId) continue;
    const value = row.saldoFisico ?? row.saldoFisicoTotal ?? row.saldo ?? row.quantidade ?? row.estoque ?? 0;
    const number = Number(value || 0);
    result.set(String(productId), Number.isFinite(number) ? number : 0);
  }
  return result;
}

function chunks(items = [], size = 100) {
  const result = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = BLING_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Bling demorou para responder. A sincronizacao foi enviada para a fila.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
