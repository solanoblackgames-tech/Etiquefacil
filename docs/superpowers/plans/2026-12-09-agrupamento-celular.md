# Bipar o agrupamento pelo celular — plano

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** botão "📱 Bipar pelo celular" no detalhe do agrupamento que gera um QR; o celular (Android) bipa naquele agrupamento pela câmera ou por leitor Bluetooth, sem login.

**Architecture:** módulo novo `src/celular-agrupamento.js` com (a) o registro de tokens em memória, separado do pareamento do laudo, e (b) uma função que registra as rotas no Express com dependências injetadas (testável sem banco). `server.js` só chama essa função passando as funções reais. Página estática nova `public/celular-agrupamento.html`. O SPA (`public/app.js`) ganha o botão, o modal do QR e um refresh periódico do detalhe enquanto o pareamento estiver ativo.

**Tech Stack:** Node 20 ESM, Express 4, `node --test`, JS puro no navegador (sem build), `BarcodeDetector` do Chrome Android.

**Spec:** `docs/superpowers/specs/2026-12-09-agrupamento-celular-design.md`

## Global Constraints
- Repo é PÚBLICO: nada de IP, senha, URL interna ou dado de cliente no código.
- Não mexer em `src/celular-pareamento.js` nem em `public/celular.html` (foto do laudo continua igual).
- Token: 10 min de validade, renovada a cada uso pelo celular (`estado`/`bipar`/`desfazer`), teto de 12 h desde a criação. Não depende do PC.
- O token só vale para o `transferLotId` e o workspace em que foi gerado.
- Toda bipagem/desfazer reconfere: usuário existe e tem `transferAccess` (ou é admin). Sem isso → 403.
- Mensagens ao usuário em português sem acento, no padrão do código (`"QR vencido. Gere outro no PC."`).
- Câmera: o mesmo código lido de novo em menos de 3000 ms é ignorado.
- Não commitar `graphify-out/`.

## Review Focus
1. Câmera parada sobre a mesma etiqueta → um item só (debounce de 3 s por código), mas bipar o mesmo SKU de novo depois de 3 s soma +1 (comportamento normal do agrupamento).
2. QR público do laudo (`/p/<token>`, diferencia maiúsculas) lido pela câmera → não pode virar maiúsculas antes do scan (mesma regra da rota do PC).
3. Agrupamento liberado/enviado ao Bling no PC enquanto o celular bipa → erro claro no celular, sem quebrar a página.
4. Usuário que gerou o QR perde a permissão ou é removido → próxima bipagem do celular recusa (403).
5. Token de outro agrupamento/conta ou token vencido → 404 "QR vencido. Gere outro no PC." e a página do celular para de tentar.

---

### Task 1: Registro de tokens e rotas do celular (backend)

**Files:**
- Create: `src/celular-agrupamento.js`
- Modify: `src/server.js` (perto das rotas do celular, ~linha 1032)
- Test: `test/celular-agrupamento.test.js`

**Interfaces:**
- Produces:
  - `export const VALIDADE_MS = 10 * 60_000; export const SESSAO_MAX_MS = 12 * 60 * 60_000; export const DEBOUNCE_CAMERA_MS = 3000;`
  - `export function criarPareamentoAgrupamento({ agora = Date.now } = {})` → `{ gerar({ userId, workspaceUserId, transferLotId }) → { token, expiraEm }, usar(token) → { userId, workspaceUserId, transferLotId, expiraEm } | null }`. `usar` devolve null se vencido/inexistente e, se válido, renova `expiraEm = min(criadoEm + SESSAO_MAX_MS, agora + VALIDADE_MS)`.
  - `export function codigoDoScan(raw)` → string: `trim`; se `publicTokenFromScan(raw)` (de `./store.js`… ver onde é exportado; se não for exportável sem efeitos, receber como dependência) mantém a caixa, senão `toUpperCase()`. A rota do PC em `server.js:1722` passa a usar a mesma função.
  - `export function registrarRotasCelularAgrupamento(app, deps)` com `deps = { pareamento, requireAuth, requireTransferAccess, workspaceUserId(req), publicBaseUrl(req), getTransferLotDetail(userId, lotId), scan({ userId, transferLotId, code }), decrement({ userId, transferLotId, itemId }), loadUser(userId) → user|null, hasTransferAccess(user) → Promise<boolean>, recordActivity(user, tipo, dados), publicTokenFromScan }`.
  - Rotas:
    - `POST /api/celular/pareamento/agrupamento/:transferLotId` (requireAuth, requireTransferAccess): 404 se o lote não existe no workspace; 409 `"Agrupamento nao esta aberto para bipagem."` se `lot.status === "synced"`; ou se `lot.bagDestination && lot.status !== "open"`. Responde `{ token, url: \`${publicBaseUrl}/celular/agrupamento/${token}\`, expiraEm }`.
    - `GET /api/celular/agrupamento/:token` (só token): `{ ok, expiraEm, lot: { id, nome/name (o campo de nome que o lote usa), status, totalQty, totalSkus, items: primeiros 20 com { id, sku, descricao/nome, quantidade } } }`. `Cache-Control: no-store`.
    - `POST /api/celular/agrupamento/:token/bipar { code }`: confere usuário + permissão, `recordActivity(user, "scan_transfer", { transferLotId, code, origem: "celular" })`, chama `scan`, responde `{ ok, status, product: { sku, ... }, itemId, lot: <mesmo resumo do GET> }`. `itemId` = id do item de `result.lot.items` com o mesmo `sku` do `result.product`.
    - `POST /api/celular/agrupamento/:token/desfazer { itemId }`: confere usuário + permissão, chama `decrement`, `recordActivity(user, "decrement_transfer_item", { transferLotId, itemId, origem: "celular" })`, responde `{ ok, lot: <resumo> }`.
    - `GET /celular/agrupamento/:token` → `public/celular-agrupamento.html` com `Cache-Control: no-store, max-age=0`.
  - Erros: token inválido → 404 `"QR vencido. Gere outro no PC."`; sem usuário/permissão → 403 `"Usuario sem acesso a transferencia."`; erros do `scan`/`decrement` saem com `error.status || 400` e `error.message` (usar o `sendError` do server via deps se for mais simples, desde que o teste injete um equivalente).

- [ ] **Step 1: Testes que falham** em `test/celular-agrupamento.test.js`, usando relógio falso para o registro e um Express mínimo (padrão de `test/globalview-express.test.js`: `app.listen(0)`, sessão falsa, `fetch`) com deps falsas:
  - `gera e renova ate o teto de 12 h`: `usar` dentro de 10 min renova; parado 10 min vence; usado a cada 5 min por 12 h vence no teto.
  - `token de outro lote nao serve`: a rota `bipar` usa sempre o `transferLotId` do token (o scan falso recebe `transferLotId === "L1"` mesmo que o body mande outro).
  - `bipar chama scan com codigo em maiusculas e devolve itemId`.
  - `QR publico mantem a caixa`: `code = "https://x/p/AbC123"` com `publicTokenFromScan` falso que reconhece → scan recebe `"https://x/p/AbC123"`.
  - `recusa usuario sem permissao` → 403 e scan não é chamado.
  - `token vencido da 404` nas três rotas de token.
  - `gerar recusa lote enviado ao Bling` → 409.
  - `erro do scan sai com status e mensagem` (ex.: status 404 "Produto nao encontrado nos lotes deste usuario.").
  - `desfazer chama decrement com itemId e lote do token`.
- [ ] **Step 2:** `node --test test/celular-agrupamento.test.js` → FAIL (módulo não existe).
- [ ] **Step 3:** implementar `src/celular-agrupamento.js`.
- [ ] **Step 4:** `node --test test/celular-agrupamento.test.js` → PASS.
- [ ] **Step 5:** ligar em `server.js`: `registrarRotasCelularAgrupamento(app, { ... })` com `scan: scanTransferLotWithBlingFallback`, `decrement: decrementTransferLotItem`, `getTransferLotDetail`, `loadUser`/`hasTransferAccess` reaproveitando o que `refreshSessionUser`/`userHasWorkspaceFeature(user, "transferAccess")` já fazem (admin passa), `recordActivity: recordOperatorActivity`. A rota do PC `/api/transfer-lots/:id/scan` passa a usar `codigoDoScan`. As rotas `/api/celular/agrupamento/...` devem ficar registradas ANTES de `/api/celular/:token/estado` não conflitar (conferir que `/api/celular/agrupamento/:token` não casa com `/api/celular/:token/estado` — caminhos diferentes, mas conferir ordem e o GET `/celular/:token` vs `/celular/agrupamento/:token`: registrar o de agrupamento antes).
- [ ] **Step 6:** `npm test` inteiro → PASS. `node --check src/server.js`.
- [ ] **Step 7:** commit `feat: rotas para bipar agrupamento pelo celular`.

### Task 2: Página do celular

**Files:**
- Create: `public/celular-agrupamento.html` (HTML + CSS + JS inline, estilo de `public/celular.html`)
- Test: `test/celular-agrupamento-pagina.test.js` (testes estáticos do HTML, como `test/bags-ui.test.js` faz com o front)

**Interfaces:**
- Consumes: rotas da Task 1 (`GET /api/celular/agrupamento/:token`, `POST .../bipar`, `POST .../desfazer`).

**Comportamento:**
- Token = último segmento do path. Cabeçalho com nome do agrupamento, `totalQty` itens. Status: conectado / "QR vencido, gere outro no PC." (ao receber 404 para tudo: para poll e desativa botões).
- Campo `#codigo` para o leitor Bluetooth: `inputmode="none"`, `autocomplete="off"`, sempre com foco (refocar ao tocar fora, após cada bipagem e ao fechar a câmera); Enter envia. Um link "⌨️ Digitar" troca para `inputmode="text"` para digitar à mão.
- Botão "📷 Câmera": se `!("BarcodeDetector" in window)` mostra "Camera nao suportada neste navegador. Use o Chrome." Senão abre `<video>` com `getUserMedia({ video: { facingMode: "environment" } })`, `BarcodeDetector` com os formatos de `getSupportedFormats()` filtrados para `code_128, code_39, ean_13, ean_8, upc_a, upc_e, qr_code, data_matrix, itf`, detecta a cada ~250 ms; mesmo código < 3000 ms ignorado; botão "Fechar câmera" para o stream.
- Fila: bipagens enviadas uma por vez (as que chegam durante um envio esperam), para não perder leitura rápida do leitor.
- Resultado: sucesso → fundo verde, `navigator.vibrate(80)` e bip agudo curto (WebAudio); erro → fundo vermelho, `navigator.vibrate([200,100,200])` e bip grave; mensagem com o texto do servidor.
- Lista das últimas 15 bipagens (SKU + status); a mais recente com sucesso tem "Desfazer" que chama `desfazer` com o `itemId` e marca a linha como desfeita.
- Poll do `GET` a cada 5 s para manter total e token vivos.

- [ ] **Step 1: teste estático que falha**: o HTML existe; contém `inputmode="none"`, `BarcodeDetector`, `3000`, `/bipar`, `/desfazer`, `facingMode`, `navigator.vibrate`; não contém `innerHTML` com dados do servidor (usar `textContent`).
- [ ] **Step 2:** rodar → FAIL. **Step 3:** escrever a página. **Step 4:** rodar → PASS.
- [ ] **Step 5:** commit `feat: pagina do celular para bipar agrupamento`.

### Task 3: Botão e QR no PC

**Files:**
- Modify: `public/app.js` (`renderTransferDetail` ~9541 e handlers ~9741; seguir o padrão do laudo em ~14772: modal `.celular-modal`, QR via `/api/qr.svg?value=`)
- Modify: `public/styles.css` só se precisar (reusar `.celular-modal`).
- Test: estender um teste de UI existente ou criar `test/agrupamento-celular-ui.test.js` com checagem estática como os demais testes de UI do repo.

**Comportamento:**
- Botão `📱 Bipar pelo celular` (`data-agrupamento-celular`) ao lado do campo de bipagem do detalhe, só quando o agrupamento aceita bipagem (mesma condição em que o formulário de bipagem aparece).
- Clique → `POST /api/celular/pareamento/agrupamento/:id` → modal com o QR, o texto "Aponte a camera do celular. O QR vale 10 minutos para conectar; depois o celular continua bipando mesmo com este computador fechado." e botão Fechar. Erro → mensagem em `#transferScanMessage`.
- Enquanto houver pareamento para o agrupamento aberto na tela (estado `state.agrupamentoCelular = { transferLotId, token }`), recarregar o detalhe a cada 5 s (`GET /api/transfer-lots/:id`, re-render sem roubar o foco do `#transferScanInput` nem limpar o que está digitado). Para ao sair do detalhe ou trocar de agrupamento.

- [ ] **Step 1:** teste estático que falha (função/atributo existe, rota chamada). **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** commit `feat: botao bipar pelo celular no agrupamento`.

### Task 4: Verificação no navegador
- Subir local SEM banco de produção (modo JSON ou Postgres local de teste; nunca `ETQ_DB_*` de produção), criar usuário/lote de teste, abrir o agrupamento, gerar o QR, abrir `/celular/agrupamento/<token>` em viewport mobile, bipar pelo campo, conferir no PC que o item aparece, desfazer, vencer o token.
