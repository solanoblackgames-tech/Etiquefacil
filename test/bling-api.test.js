import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBlingProductPayload,
  buildBlingProductSupplierPayload,
  buildBlingSupplierContactPayload,
  buildBlingStockEntryPayload,
  buildBlingStockExitPayload,
  buildBlingStockTransferPayload,
  blingProductToTriageLookup,
  deleteBlingProductBySku,
  listBlingProductCategories,
  listBlingSalesOrdersForStore,
  createBlingSalesReader,
  lookupBlingProductForTriage,
  prepareBlingWmsInventoryEntry,
  revokeBlingIntegrationTokens,
  runBlingHomologation,
  syncBlingProducts,
  syncBlingStockBalances,
  syncBlingStockMovement,
  updateExistingBlingProducts
} from "../src/bling-api.js";

test("lists Bling product categories with their parent across pages", async (t) => {
  const pages = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const request = new URL(url);
    assert.equal(request.pathname, "/Api/v3/categorias/produtos");
    assert.equal(request.searchParams.get("limite"), "100");
    const page = request.searchParams.get("pagina");
    pages.push(page);
    const data = page === "1"
      ? Array.from({ length: 100 }, (_, index) => ({ id: index + 1, descricao: "Categoria " + (index + 1) }))
      : [{ id: 101, descricao: "TVs", categoriaPai: { id: 1 } }];
    return Response.json({ data });
  });
  const categories = await listBlingProductCategories({ integration: { accessToken: "category-list-test" } });
  assert.deepEqual(pages, ["1", "2"]);
  assert.equal(categories.length, 101);
  assert.deepEqual(categories.at(-1), { id: 101, name: "TVs", parentId: 1 });
});

test("Bling product updates prefer the subcategory mapping and preserve the existing category without a match", async (t) => {
  const writes = [];
  let mappingsRead = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (options.method === "PUT") {
      writes.push(JSON.parse(options.body).categoria);
      return Response.json({ data: { id: 123 } });
    }
    if (pathname.endsWith("/produtos")) {
      return Response.json({ data: [{ id: 123, codigo: searchParams.get("codigos[]") }] });
    }
    assert.ok(pathname.endsWith("/produtos/123"));
    return Response.json({ data: { categoria: { id: 99, descricao: "Atual" } } });
  });
  const result = await updateExistingBlingProducts({
    integration: {
      accessToken: "category-sync-test",
      getCategoryMappings: async () => {
        mappingsRead += 1;
        return [
          { category: "Eletrônicos", subcategory: "", blingCategoryId: 10 },
          { category: "Eletrônicos", subcategory: "TVs", blingCategoryId: 11 }
        ];
      }
    },
    products: [
      { sku: "TV-1", categoria: "  ELETRONICOS ", subcategoria: "tvs" },
      { sku: "AUDIO-1", categoria: "Eletrônicos", subcategoria: "Áudio" },
      { sku: "CASA-1", categoria: "Casa", subcategoria: "TVs" },
      { sku: "SEM-1" }
    ]
  });
  assert.equal(result.updated, 4);
  assert.equal(mappingsRead, 1);
  assert.deepEqual(writes, [{ id: 11 }, { id: 10 }, { id: 99 }, { id: 99 }]);
});

test("WMS inventory posts exactly one unit to the matching deposit without editing the product", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const pathname = new URL(url).pathname;
    requests.push({ method: options.method, pathname, body: options.body && JSON.parse(options.body) });
    if (pathname.endsWith("/depositos")) return Response.json({ data: [{ id: 1, descricao: "Geral" }, { id: 2, descricao: "VENDA B2B" }] });
    if (pathname.endsWith("/produtos")) return Response.json({ data: [{ id: 123, codigo: "SKU-1", situacao: "A" }] });
    return Response.json({ data: { id: 10 } }, { status: 201 });
  });
  const send = await prepareBlingWmsInventoryEntry({
    integration: { accessToken: "wms-inventory-test" },
    sku: "SKU-1",
    depositName: "Venda B2B",
    observation: "Inventário WMS LAB-20261118-000001"
  });
  assert.deepEqual(requests.map(({ method }) => method), ["GET", "GET"]);
  await send();
  assert.deepEqual(requests.at(-1), {
    method: "POST",
    pathname: "/Api/v3/estoques",
    body: {
      produto: { id: 123 },
      deposito: { id: 2 },
      operacao: "E",
      quantidade: 1,
      observacoes: "Inventário WMS LAB-20261118-000001"
    }
  });
});

test("Bling token revocation sends refresh and access tokens to OAuth revoke endpoint", async () => {
  const calls = [];
  const result = await revokeBlingIntegrationTokens(
    {
      clientId: "client-id",
      clientSecret: "client-secret",
      accessToken: "access-token",
      refreshToken: "refresh-token"
    },
    {
      fetchImpl: async (url, options) => {
        calls.push({
          url,
          auth: options.headers.Authorization,
          body: Object.fromEntries(options.body.entries())
        });
        return { ok: true, json: async () => ({}) };
      }
    }
  );

  assert.deepEqual(result.revoked, ["refresh_token", "access_token"]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://api.bling.com.br/Api/v3/oauth/revoke");
  assert.equal(calls[0].auth, `Basic ${Buffer.from("client-id:client-secret").toString("base64")}`);
  assert.deepEqual(calls.map((call) => call.body.token), ["refresh-token", "access-token"]);
});

test("Bling token revocation succeeds when refresh revokes and access token is already invalid", async () => {
  const result = await revokeBlingIntegrationTokens(
    {
      clientId: "client-id",
      clientSecret: "client-secret",
      accessToken: "invalid-access-token",
      refreshToken: "refresh-token"
    },
    {
      fetchImpl: async (url, options) => {
        const body = Object.fromEntries(options.body.entries());
        if (body.token === "invalid-access-token") {
          return {
            ok: false,
            status: 400,
            json: async () => ({ error: { description: "Invalid token parameter to revoke" } })
          };
        }
        return { ok: true, json: async () => ({}) };
      }
    }
  );

  assert.deepEqual(result.revoked, ["refresh_token"]);
});

test("Bling product payload maps Etiquefacil product to API v3 product", () => {
  const payload = buildBlingProductPayload({
    sku: "AMZ04L0001",
    codigoMl: "JQQR53377",
    descricao: "Alternador Lifan",
    valorUnit: 1659.17,
    precoCusto: 331.83,
    ean: "7891234567890",
    ncm: "42010000",
    localizacaoEstoque: "Rua A - Prateleira 3",
    foto: "https://img.example/produto.jpg; https://img.example/produto-2.jpg",
    link: "https://example/produto"
  });

  assert.equal(payload.nome, "Alternador Lifan");
  assert.equal(payload.codigo, "AMZ04L0001");
  assert.equal(payload.preco, 1659.17);
  assert.equal(payload.precoCusto, 331.83);
  assert.equal(payload.tipo, "P");
  assert.equal(payload.situacao, "A");
  assert.equal(payload.formato, "S");
  assert.equal(payload.unidade, "UN");
  assert.equal(payload.gtin, "7891234567890");
  assert.equal(payload.marca, "JQQR53377");
  assert.deepEqual(payload.tributacao, { origem: 0, ncm: "42010000" });
  assert.equal(payload.localizacao, "Rua A - Prateleira 3");
  assert.deepEqual(payload.midia, {
    video: { url: "" },
    imagens: {
      imagensURL: [
        { link: "https://img.example/produto.jpg" },
        { link: "https://img.example/produto-2.jpg" }
      ]
    }
  });
  assert.equal(payload.linkExterno, "https://example/produto");
});

test("Bling product payload keeps existing tax data while changing NCM", () => {
  const payload = buildBlingProductPayload(
    {
      sku: "AMZ04L0001",
      descricao: "Guia para pet",
      valorUnit: 42,
      precoCusto: 12,
      ncm: "4201.00.00"
    },
    {
      tributacao: {
        origem: 2,
        cest: "0100100"
      }
    }
  );

  assert.deepEqual(payload.tributacao, {
    origem: 2,
    cest: "0100100",
    ncm: "42010000"
  });
});

test("Bling product payload ignores marketplace pages as media images", () => {
  const marketplacePage = "https://www.mercadolivre.com.br/grill-e-sanduicheira-bgr28a/p/MLB63327642#polycard_client=search-desktop";
  const payload = buildBlingProductPayload({
    sku: "DIV-SORO-06PLTS0027",
    codigoMl: "PHTZ34405",
    descricao: "Grill E Sanduicheira BRITANIA",
    valorUnit: 140,
    precoCusto: 42,
    foto: marketplacePage,
    link: marketplacePage
  });

  assert.equal(payload.linkExterno, marketplacePage);
  assert.equal(payload.midia, undefined);
});

test("Bling product maps to triage lookup fields", () => {
  const product = blingProductToTriageLookup(
    {
      codigo: "190626L269",
      nome: "FISCHER CHURRASQUEIRA ELETRICA PORTATIL",
      preco: 242.9,
      precoCusto: 52.54,
      gtin: "7891234567890",
      marca: "B0ABC12345",
      categoria: { descricao: "Eletro" }
    },
    "fallback"
  );

  assert.deepEqual(product, {
    productCode: "190626L269",
    sku: "190626L269",
    ean: "7891234567890",
    asin: "B0ABC12345",
    codigoBling2: "190626L269",
    descricao: "FISCHER CHURRASQUEIRA ELETRICA PORTATIL",
    valorUnit: 242.9,
    precoCusto: 52.54,
    categoria: "Eletro",
    subcategoria: "",
    source: "bling",
    sourceLotId: "",
    sourceLotName: "Bling"
  });
});

test("Bling sales orders map store orders to WMS expedition items", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { data: [{ id: 98, nome: "Vendas", descricao: "Pedidos de Venda" }] },
    { data: [{ id: 6, nome: "Em aberto" }, { id: 9, nome: "Atendido" }, { id: 12, nome: "Cancelado" }, { id: 15, nome: "Em andamento" }] },
    { data: [{ id: 101, numero: "PV-101", loja: { id: 203, nome: "Mercado Livre" } }] },
    {
      data: {
        id: 101,
        numero: "PV-101",
        loja: { id: 203, nome: "Mercado Livre" },
        itens: [
          { quantidade: 2, descricao: "Produto ML", produto: { codigo: "SKU1", marca: "ML1", gtin: "789" } }
        ]
      }
    }
  ];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET" });
    return {
      ok: true,
      status: 200,
      json: async () => responses.shift()
    };
  };

  try {
    const orders = await listBlingSalesOrdersForStore({
      integration: { accessToken: "token" },
      storeName: "Mercado Livre",
      storeId: "203"
    });

    const listUrl = new URL(calls[2].url);
    assert.equal(listUrl.pathname.endsWith("/pedidos/vendas"), true);
    assert.deepEqual(listUrl.searchParams.getAll("idsSituacoes[]"), ["9"]);
    assert.equal(listUrl.searchParams.get("idLoja"), "203");
    assert.match(listUrl.searchParams.get("dataAlteracaoInicial"), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(calls[3].url.includes("/pedidos/vendas/101"), true);
    assert.equal(orders[0].pedidoNumero, "PV-101");
    assert.equal(orders[0].lojaNome, "Mercado Livre");
    assert.equal(orders[0].blingPedidoId, "101");
    assert.deepEqual(orders[0].items, [
      { sku: "SKU1", codigoMl: "ML1", ean: "789", descricao: "Produto ML", quantidade: 2 }
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling triage lookup reads supplier cost relationship", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "SKU-1" }] }) },
    {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ data: { id: 123, codigo: "SKU-1", nome: "Produto Bling", preco: 100, precoCusto: 0 } })
    },
    {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ data: [{ id: 555, produto: { id: 123 }, precoCusto: 31.25, precoCompra: 31.25 }] })
    }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET" });
    return responses.shift();
  };

  try {
    const product = await lookupBlingProductForTriage({
      integration: { accessToken: "token" },
      code: "SKU-1"
    });

    assert.equal(product.valorUnit, 100);
    assert.equal(product.precoCusto, 31.25);
    assert.ok(calls.some((call) => call.url.includes("/produtos/fornecedores") && call.url.includes("idProduto=123")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling triage lookup keeps list fields when detail response is partial", async () => {
  const originalFetch = globalThis.fetch;
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "SKU-1", nome: "Produto da lista", preco: 99.9, precoCusto: 44.4 }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123, categoria: { descricao: "Eletronicos" } } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) }
  ];

  globalThis.fetch = async () => responses.shift();

  try {
    const product = await lookupBlingProductForTriage({
      integration: { accessToken: "token" },
      code: "SKU-1"
    });

    assert.equal(product.descricao, "Produto da lista");
    assert.equal(product.valorUnit, 99.9);
    assert.equal(product.precoCusto, 44.4);
    assert.equal(product.categoria, "Eletronicos");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling product deletion reports validation failures without throwing", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "SKU-1" }] }) },
    {
      ok: false,
      status: 400,
      headers: new Headers(),
      json: async () => ({
        error: {
          description: "O produto nao pode ser removido, pois ocorreram problemas de validacao.",
          fields: [{ msg: "GTIN/EAN invalido" }]
        }
      })
    }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET" });
    return responses.shift();
  };

  try {
    const result = await deleteBlingProductBySku({
      integration: { accessToken: "token" },
      sku: "SKU-1"
    });

    assert.equal(result.status, "delete_failed");
    assert.equal(result.ok, false);
    assert.equal(result.blingProductId, 123);
    assert.match(result.error, /validacao/i);
    assert.deepEqual(calls.map((call) => call.method), ["GET", "DELETE"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling product supplier payload maps supplier cost relationship", () => {
  const payload = buildBlingProductSupplierPayload(
    {
      sku: "AMZ04L0001",
      descricao: "Alternador Lifan",
      precoCusto: 331.83
    },
    {
      productId: 123,
      supplierId: 456
    }
  );

  assert.deepEqual(payload.produto, { id: 123 });
  assert.deepEqual(payload.fornecedor, { id: 456 });
  assert.equal(payload.descricao, "Alternador Lifan");
  assert.equal(payload.codigo, "AMZ04L0001");
  assert.equal(payload.precoCusto, 331.83);
  assert.equal(payload.precoCompra, 331.83);
  assert.equal(payload.padrao, true);
});

test("Bling supplier contact payload marks contact as supplier", () => {
  const payload = buildBlingSupplierContactPayload("AMZ04LOTE", { id: 2, descricao: "Fornecedor" }, { tiposContato: [{ id: 1, descricao: "Cliente" }] });

  assert.equal(payload.nome, "AMZ04LOTE");
  assert.equal(payload.tipo, "J");
  assert.equal(payload.situacao, "A");
  assert.deepEqual(payload.tiposContato, [
    { id: 1, descricao: "Cliente" },
    { id: 2, descricao: "Fornecedor" }
  ]);
});

test("Bling stock entry payload maps checked RZ item to stock entry", () => {
  const payload = buildBlingStockEntryPayload(
    {
      sku: "AMZ04L0001",
      qtdConferida: 2,
      precoCusto: 331.83
    },
    {
      productId: 123,
      depositoId: 456,
      observacao: "Entrada por conferencia RZ RZ-01"
    }
  );

  assert.deepEqual(payload.produto, { id: 123, codigo: "AMZ04L0001" });
  assert.deepEqual(payload.deposito, { id: 456 });
  assert.equal(payload.operacao, "E");
  assert.equal(payload.quantidade, 2);
  assert.equal(payload.preco, 331.83);
  assert.equal(payload.custo, 331.83);
  assert.equal(payload.observacoes, "Entrada por conferencia RZ RZ-01");
});

test("Bling stock transfer payload maps origin and destination deposits", () => {
  const payload = buildBlingStockTransferPayload(
    {
      sku: "AMZ04L0001",
      quantidade: 3
    },
    {
      productId: 123,
      depositoOrigemId: 456,
      depositoDestinoId: 789,
      observacao: "Transferencia Etiquefacil"
    }
  );

  assert.deepEqual(payload.saida.produto, { id: 123, codigo: "AMZ04L0001" });
  assert.deepEqual(payload.saida.deposito, { id: 456 });
  assert.equal(payload.saida.operacao, "S");
  assert.equal(payload.saida.quantidade, 3);
  assert.equal(payload.saida.observacoes, "Transferencia Etiquefacil");

  assert.deepEqual(payload.entrada.produto, { id: 123, codigo: "AMZ04L0001" });
  assert.deepEqual(payload.entrada.deposito, { id: 789 });
  assert.equal(payload.entrada.operacao, "E");
  assert.equal(payload.entrada.quantidade, 3);
  assert.equal(payload.entrada.observacoes, "Transferencia Etiquefacil");
});

test("Bling stock transfer payload prefers explicit quantity over accumulated conference count", () => {
  const payload = buildBlingStockTransferPayload(
    {
      sku: "AMZ04L0001",
      quantidade: 1,
      quantidadeConferida: 7
    },
    {
      productId: 123,
      depositoOrigemId: 456,
      depositoDestinoId: 789,
      observacao: "Transferencia Etiquefacil - conferencia QR"
    }
  );

  assert.equal(payload.saida.quantidade, 1);
  assert.equal(payload.entrada.quantidade, 1);
});

test("Bling stock exit payload maps decremented item to stock output", () => {
  const payload = buildBlingStockExitPayload(
    {
      sku: "AMZ04L0001",
      quantidade: 1
    },
    {
      productId: 123,
      depositoId: 456,
      observacao: "Saida automatica por diminuicao RZ RZ-01"
    }
  );

  assert.deepEqual(payload.produto, { id: 123, codigo: "AMZ04L0001" });
  assert.deepEqual(payload.deposito, { id: 456 });
  assert.equal(payload.operacao, "S");
  assert.equal(payload.quantidade, 1);
  assert.equal(payload.observacoes, "Saida automatica por diminuicao RZ RZ-01");
});

test("Bling stock payloads preserve explicit zero quantity", () => {
  const entry = buildBlingStockEntryPayload(
    { sku: "AMZ04L0001", quantidade: 4, qtdConferida: 0 },
    { productId: 123, depositoId: 456 }
  );
  const exit = buildBlingStockExitPayload(
    { sku: "AMZ04L0001", quantidade: 0, qtdConferida: 0 },
    { productId: 123, depositoId: 456 }
  );
  const transfer = buildBlingStockTransferPayload(
    { sku: "AMZ04L0001", quantidade: 0, quantidadeConferida: 7 },
    { productId: 123, depositoOrigemId: 456, depositoDestinoId: 789 }
  );

  assert.equal(entry.quantidade, 0);
  assert.equal(exit.quantidade, 0);
  assert.equal(transfer.saida.quantidade, 0);
  assert.equal(transfer.entrada.quantidade, 0);
});

test("Bling stock movement sync posts incremental no-sheet entry quantity", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 456, descricao: "Geral" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "LV010027" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123, codigo: "LV010027", tributacao: { origem: 0, ncm: "85258929" } } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123 } }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 999 } }) }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const result = await syncBlingStockMovement({
      integration: { accessToken: "token" },
      depositoName: "Geral",
      operation: "entry",
      observacao: "Entrada automatica pendente por bipagem RZ LV01-1001-001",
      item: {
        sku: "LV010027",
        descricao: "Camera",
        valorUnit: 150,
        precoCusto: 45,
        quantidade: 1,
        qtdConferida: 1
      }
    });

    const balanceCalls = calls.filter((call) => call.url.includes("/estoques/saldos"));
    const movement = calls.find((call) => call.method === "POST" && call.url.endsWith("/estoques"));
    assert.equal(result.operation, "entry");
    assert.equal(balanceCalls.length, 0);
    assert.equal(movement.body.operacao, "E");
    assert.equal(movement.body.quantidade, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling stock balance sync reduces stock when target is below current balance", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 456, descricao: "Geral" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "228L1090" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123, codigo: "228L1090", tributacao: { origem: 0, ncm: "42010000" } } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123 } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ produto: { id: 123 }, saldoFisico: 2 }] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 999 } }) }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const result = await syncBlingStockBalances({
      integration: { accessToken: "stock-balance-down" },
      depositoName: "Geral",
      observacao: "Entrada automatica pendente por bipagem RZ 228L-1008-001",
      items: [
        {
          sku: "228L1090",
          descricao: "Carteira Envelope Marrom Couro",
          valorUnit: 600.9,
          precoCusto: 199.5,
          quantidade: 1,
          qtdConferida: 1
        }
      ]
    });

    const movement = calls.find((call) => call.method === "POST" && call.url.endsWith("/estoques"));
    assert.equal(result.exits, 1);
    assert.equal(result.results[0].delta, -1);
    assert.equal(movement.body.operacao, "S");
    assert.equal(movement.body.quantidade, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling stock balance sync adds only the missing quantity for balance correction", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 456, descricao: "Geral" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "BRS2406L0393" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123, codigo: "BRS2406L0393", tributacao: { origem: 0, ncm: "42010000" } } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123 } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ produto: { id: 123 }, saldoFisico: 1 }] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 999 } }) }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const result = await syncBlingStockBalances({
      integration: { accessToken: "stock-balance-up" },
      depositoName: "Geral",
      observacao: "Entrada automatica pendente por bipagem RZ BRS2406L-1013-001",
      items: [
        {
          sku: "BRS2406L0393",
          descricao: "testessssssss",
          valorUnit: 50,
          precoCusto: 15,
          quantidade: 2,
          qtdConferida: 2
        }
      ]
    });

    const movement = calls.find((call) => call.method === "POST" && call.url.endsWith("/estoques"));
    assert.equal(result.entries, 1);
    assert.equal(result.results[0].current, 1);
    assert.equal(result.results[0].target, 2);
    assert.equal(result.results[0].delta, 1);
    assert.equal(movement.body.operacao, "E");
    assert.equal(movement.body.quantidade, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling product sync keeps retrying while API rate limit is reached", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    {
      ok: false,
      status: 429,
      headers: new Headers({ "retry-after": "0" }),
      json: async () => ({ error: { description: "O limite de requisicoes por segundo foi atingido" } })
    },
    {
      ok: false,
      status: 429,
      headers: new Headers({ "retry-after": "0" }),
      json: async () => ({ error: { description: "O limite de requisicoes por segundo foi atingido" } })
    },
    {
      ok: false,
      status: 429,
      headers: new Headers({ "retry-after": "0" }),
      json: async () => ({ error: { description: "O limite de requisicoes por segundo foi atingido" } })
    },
    {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ data: [] })
    },
    {
      ok: true,
      status: 201,
      headers: new Headers(),
      json: async () => ({ data: { id: 987 } })
    }
  ];

  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), method: options?.method || "GET" });
    return responses.shift();
  };

  try {
    const result = await syncBlingProducts({
      integration: { accessToken: "token" },
      products: [{ sku: "AMZ04L0001", descricao: "Produto novo", valorUnit: 10 }]
    });

    assert.equal(result.created, 1);
    assert.equal(result.skipped, 0);
    assert.equal(result.results[0].blingProductId, 987);
    assert.deepEqual(calls.map((call) => call.method), ["GET", "GET", "GET", "GET", "POST"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling product sync retries with zeroed EAN when Bling rejects GTIN", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ data: [] })
    },
    {
      ok: false,
      status: 400,
      headers: new Headers(),
      json: async () => ({
        error: {
          description: "Validacao do produto",
          fields: [{ element: "gtin", msg: "GTIN/EAN invalido" }]
        }
      })
    },
    {
      ok: true,
      status: 201,
      headers: new Headers(),
      json: async () => ({ data: { id: 987 } })
    }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const result = await syncBlingProducts({
      integration: {
        accessToken: "token",
        getCategoryMappings: async () => [{ category: "Casa", subcategory: "", blingCategoryId: 42 }]
      },
      products: [{ sku: "AMZ04L0001", descricao: "Produto novo", valorUnit: 10, ean: "789INVALIDO", categoria: "Casa" }]
    });

    assert.equal(result.created, 1);
    assert.equal(result.alerted, 1);
    assert.equal(result.results[0].alerts[0].field, "ean");
    assert.equal(calls[1].body.gtin, "789INVALIDO");
    assert.equal(calls[2].body.gtin, "0");
    assert.equal(calls[2].body.gtinEmbalagem, "0");
    assert.deepEqual(calls[1].body.categoria, { id: 42 });
    assert.deepEqual(calls[2].body.categoria, { id: 42 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling product sync updates existing supplier cost relationship", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 2, descricao: "Fornecedor" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 321, nome: "Fornecedor X" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 321, nome: "Fornecedor X", tiposContato: [{ id: 2, descricao: "Fornecedor" }] } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "AMZ04L0001" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123, tributacao: { origem: 0, ncm: "42010000" } } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123 } }) },
    {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ data: [{ id: 555, produto: { id: 123 }, fornecedor: { id: 321 } }] })
    },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 555 } }) }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const result = await syncBlingProducts({
      integration: { accessToken: "token" },
      products: [{ sku: "AMZ04L0001", descricao: "Prato unitario", valorUnit: 20, precoCusto: 10, fornecedor: "Fornecedor X" }]
    });

    assert.equal(result.updated, 1);
    const supplierUpdate = calls.find((call) => call.method === "PUT" && call.url.includes("/produtos/fornecedores/555"));
    assert.ok(supplierUpdate);
    assert.equal(supplierUpdate.body.precoCusto, 10);
    assert.equal(supplierUpdate.body.precoCompra, 10);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling product sync does not block product creation when supplier contact is rejected", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 2, descricao: "Fornecedor" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) },
    {
      ok: false,
      status: 400,
      headers: new Headers(),
      json: async () => ({
        error: {
          description: "O contato não pode ser salvo, pois ocorreram problemas em sua validação.",
          fields: [{ msg: "Para contribuintes do ICMS é obrigatória a informação da IE" }]
        }
      })
    },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 987 } }) }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const result = await syncBlingProducts({
      integration: { accessToken: "token" },
      products: [{ sku: "AMZ04L0001", descricao: "Produto novo", valorUnit: 10, precoCusto: 5, fornecedor: "Fornecedor sem IE" }]
    });

    assert.equal(result.created, 1);
    assert.equal(result.failed, 0);
    assert.equal(result.alerted, 1);
    assert.equal(result.results[0].blingProductId, 987);
    assert.equal(result.results[0].alerts[0].field, "fornecedor");
    assert.ok(calls.some((call) => call.method === "POST" && call.url.endsWith("/produtos")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling supplier contact is reused when contact search is stale", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 2, descricao: "Fornecedor" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 321, nome: "Fornecedor Cache" } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 987 } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 555 } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 988 } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) },
    { ok: true, status: 201, headers: new Headers(), json: async () => ({ data: { id: 556 } }) }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const integration = { accessToken: "token-supplier-cache" };
    const first = await syncBlingProducts({
      integration,
      products: [{ sku: "CACHE001", descricao: "Produto cache 1", valorUnit: 10, precoCusto: 5, fornecedor: "Fornecedor Cache" }]
    });
    const second = await syncBlingProducts({
      integration,
      products: [{ sku: "CACHE002", descricao: "Produto cache 2", valorUnit: 20, precoCusto: 8, fornecedor: "Fornecedor Cache" }]
    });

    assert.equal(first.created, 1);
    assert.equal(second.created, 1);
    assert.equal(calls.filter((call) => call.method === "POST" && call.url.endsWith("/contatos")).length, 1);
    assert.equal(calls.filter((call) => call.url.includes("/contatos?")).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling existing product update does not create missing products", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: 123, codigo: "SKU-1" }] }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123, codigo: "SKU-1" } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { id: 123 } }) },
    { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) }
  ];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    return responses.shift();
  };

  try {
    const result = await updateExistingBlingProducts({
      integration: { accessToken: "token" },
      products: [
        { sku: "SKU-1", descricao: "Produto existente", valorUnit: 12.5, precoCusto: 4 },
        { sku: "SKU-2", descricao: "Produto ausente", valorUnit: 22.5, precoCusto: 8 }
      ]
    });

    assert.equal(result.updated, 1);
    assert.equal(result.missing, 1);
    assert.equal(result.created, 0);
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);
    assert.equal(calls.find((call) => call.method === "PUT")?.body.preco, 12.5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling homologation chains hash header and refreshes invalid access token", async () => {
  const calls = [];
  const saved = [];
  const hashes = ["hash-1", "hash-2", "hash-3", "hash-4", "hash-5"];
  const responses = [
    {
      ok: true,
      status: 200,
      headers: new Headers({ "x-bling-homologacao": hashes[0] }),
      json: async () => ({ data: { nome: "Copo do Bling", preco: 32.56, codigo: "COD-4587" } })
    },
    {
      ok: true,
      status: 201,
      headers: new Headers({ "x-bling-homologacao": hashes[1] }),
      json: async () => ({ data: { nome: "Copo do Bling", preco: 32.56, codigo: "COD-4587", id: 16842381880 } })
    },
    {
      ok: false,
      status: 401,
      headers: new Headers({ "x-bling-homologacao": hashes[2] }),
      json: async () => ({ error: { description: "Token invalido" } })
    },
    {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ access_token: "fresh-token", refresh_token: "fresh-refresh", expires_in: 3600 })
    },
    {
      ok: true,
      status: 200,
      headers: new Headers({ "x-bling-homologacao": hashes[3] }),
      json: async () => ({ data: { id: 16842381880 } })
    },
    {
      ok: true,
      status: 200,
      headers: new Headers({ "x-bling-homologacao": hashes[4] }),
      json: async () => ({ data: { id: 16842381880, situacao: "I" } })
    },
    {
      ok: true,
      status: 204,
      headers: new Headers(),
      json: async () => ({})
    }
  ];

  const fetchImpl = async (url, options = {}) => {
    calls.push({
      url: String(url),
      method: options.method || "GET",
      auth: options.headers.Authorization,
      hash: options.headers["x-bling-homologacao"],
      jwt: options.headers["enable-jwt"],
      body: options.body ? (options.headers["Content-Type"] === "application/x-www-form-urlencoded"
        ? Object.fromEntries(new URLSearchParams(options.body)) : JSON.parse(options.body)) : null
    });
    return responses.shift();
  };

  const result = await runBlingHomologation({
    integration: {
      clientId: "client",
      clientSecret: "secret",
      accessToken: "stale-token",
      refreshToken: "refresh-token"
    },
    saveIntegration: async (integration) => saved.push(integration),
    fetchImpl
  });

  assert.equal(result.ok, true);
  assert.equal(result.productId, 16842381880);
  assert.equal(result.tokenRefreshed, true);
  assert.equal(saved[0].accessToken, "fresh-token");
  assert.deepEqual(calls.filter((call) => call.url.includes("/homologacao")).map((call) => call.method), ["GET", "POST", "PUT", "PUT", "PATCH", "DELETE"]);
  assert.equal(calls[1].hash, "hash-1");
  assert.equal(calls[2].hash, "hash-2");
  assert.equal(calls[4].hash, "hash-3");
  assert.equal(calls[5].hash, "hash-4");
  assert.equal(calls[2].body.nome, "Copo");
  assert.equal(calls[5].body.situacao, "I");
  assert.equal(calls[4].auth, "Bearer fresh-token");
  assert.ok(calls.every((call) => call.jwt === "1"));
  assert.equal(calls[3].url, "https://api.bling.com.br/Api/v3/oauth/token");
  assert.deepEqual(calls[3].body, { grant_type: "refresh_token", refresh_token: "refresh-token" });
});

test("Bling sales reader lista pedidos Atendidos do periodo e resume o detalhe", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { data: [{ id: 98, nome: "Vendas", descricao: "Pedidos de Venda" }] },
    { data: [{ id: 6, nome: "Em aberto" }, { id: 9, nome: "Atendido" }] },
    { data: [{ id: 101, data: "2026-10-19", total: 150.5, loja: { id: 203 } }, { id: 102, data: "2026-10-18", total: 20, loja: { id: 0 } }] },
    {
      data: {
        id: 101,
        vendedor: { id: 55 },
        itens: [{ codigo: "sku1", descricao: "Produto", quantidade: 2, valor: 70.25, produto: { id: 9001 } }]
      }
    }
  ];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => responses.shift() };
  };
  try {
    const reader = createBlingSalesReader({ integration: { accessToken: "token-sales-reader" } });
    const orders = await reader.listAttendedOrders({ startDay: "2026-09-01", endDay: "2026-10-19" });
    const listUrl = new URL(calls[2]);
    assert.deepEqual(listUrl.searchParams.getAll("idsSituacoes[]"), ["9"]);
    assert.equal(listUrl.searchParams.get("dataInicial"), "2026-09-01");
    assert.equal(listUrl.searchParams.get("dataFinal"), "2026-10-19");
    assert.deepEqual(orders, [
      { id: "101", day: "2026-10-19", total: 150.5, storeId: "203" },
      { id: "102", day: "2026-10-18", total: 20, storeId: "0" }
    ]);
    const detail = await reader.getOrderDetail("101");
    assert.deepEqual(detail, { sellerId: "55", items: [{ sku: "SKU1", name: "Produto", quantity: 2, value: 140.5, productId: "9001" }] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Bling sales reader usa o Atendido padrao (ID 9) quando o nome nao aparece no modulo", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const responses = [
    { data: [] },
    { data: [] }
  ];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => responses.shift() || { data: [] } };
  };
  try {
    const reader = createBlingSalesReader({ integration: { accessToken: "token-sales-reader-default" } });
    const orders = await reader.listAttendedOrders({ startDay: "2026-09-01", endDay: "2026-10-19" });
    const listUrl = new URL(calls.find((url) => url.includes("/pedidos/vendas")));
    assert.deepEqual(listUrl.searchParams.getAll("idsSituacoes[]"), ["9"]);
    assert.deepEqual(orders, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
