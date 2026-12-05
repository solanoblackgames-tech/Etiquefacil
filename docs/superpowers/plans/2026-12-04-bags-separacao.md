# Bags da separação — plano de implementação

> **Para agentes:** use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans,
> tarefa por tarefa. Os passos usam caixas `- [ ]`.

**Objetivo:** tudo o que sai do galpão sai numa bag (agrupamento com tipo = destino da triagem), cheia de laudos,
com etiqueta, recebida pelo QR no destino ou despachada (leilão), sem mover o estoque duas vezes.

**Arquitetura:**
- A bag é um `transfer_lots` com a coluna nova `bag_destination` (código do destino da triagem).
- As regras puras (destino → depósitos, laudo combina com a bag) ficam num módulo novo, `src/bags.js`.
- `src/store.js` faz a ligação com o banco nos dois caminhos (Postgres e JSON).
- O agrupamento automático da triagem que entra numa bag vai para o status `bagged`, com
  `bagged_into_transfer_lot_id` apontando para a bag.

**Stack:** Node ≥ 20, Express 4, Postgres (`pg`), store JSON local nos testes, `node --test`.

**Desenho:** `docs/superpowers/specs/2026-12-04-bags-separacao-design.md` (aprovado em 04/12/2026).

## Restrições gerais

- Toda função de dados nova ou alterada funciona nos dois caminhos: Postgres (`hasPostgres()`) e JSON (`readDb`/`writeDb`).
  Os testes rodam no JSON; o caminho Postgres espelha a mesma regra, query a query.
- Colunas novas: `alter table … add column if not exists` dentro de `ensureTransferLotTriageColumnsPg`
  (`src/store.js:7625`), e incluídas em `insertTransferLotRows` (7593), `transferLotFromRow` (13125),
  `summarizeTransferLot` (10255) e no formato JSON.
- Mensagens ao usuário em português sem acento, como o resto do `src/store.js`.
- **Não commitar.** O usuário decide quando commitar e abrir o PR (repositório do Lucas Solano).
- O agrupamento de leilão com kit (`grouping_type='leilao'`) e os agrupamentos comuns por SKU/EAN não mudam de
  comportamento.

## Foco da revisão

1. Bipar o mesmo laudo duas vezes na mesma bag: recusado, e a quantidade continua 1 (Tarefa 3).
2. Laudo cujo agrupamento automático já está sendo recebido (`checking`, `divergent`, `ready_sync`) ou já foi
   sincronizado: recusado, sem mudar o agrupamento automático (Tarefa 3).
3. Agrupamento automático em `bagged` recebido pela tela de aceite da triagem: recusado (Tarefa 3).
4. Bag de saída liberada pelo botão comum "Liberar": recusado; só sai por "Registrar saída" (Tarefa 6).
5. Excluir a bag depois que um laudo dela foi rediagnosticado para outro destino: só devolve os agrupamentos
   automáticos que ainda apontam para esta bag (Tarefa 4).

---

### Task 1: Regras puras da bag (`src/bags.js`) e flag de saída nos destinos

**Arquivos:**
- Criar: `src/bags.js`
- Alterar: `src/store.js` — `normalizeTriageTransferSettings` (14014) passa a guardar `exit: Boolean` em cada
  destino; `createOrUpdateTriageTransfer` (5039) passa a usar `laudoDepositFor` para o depósito de destino.
- Teste: `test/bags-rules.test.js`

**Interfaces (produz):**
- `bagDestinationOf(settings, destinationCode) -> { code, label, depositoOrigem, depositoDestino, exit }`.
  Lança `"Tipo de bag nao configurado."` se o código não existe, `"Configure o deposito do destino <label>."` sem
  `depositName`, `"Origem e destino precisam ser diferentes."` se forem iguais (comparação com `normalizeText`).
  A origem é `settings.defaultOriginDeposit`.
- `laudoDepositFor(settings, triageItem) -> string | null`: `rule.depositDestination` ou
  `destinationDepositName(settings, rule.destination || item.destination)`. Devolve `null` se não há regra,
  `transferEnabled` é falso ou não há depósito.
- `assertLaudoFitsBag(settings, triageItem, bag) -> void`: lança
  - `"Item de triagem ainda nao possui laudo salvo."` se `status !== "diagnosticado"`;
  - `"Laudo sem destino configurado."` se `laudoDepositFor` é `null`;
  - `"Este laudo e de <deposito do laudo>, nao de <bag.depositoDestino>."` se os depósitos diferem
    (comparação com `normalizeText`).
- `normalizeText` e `destinationDepositName` passam a ser exportados de `src/store.js` ou movidos para
  `src/bags.js`. Quem implementa escolhe, sem criar import circular.

- [ ] **Passo 1: testes que falham** em `test/bags-rules.test.js`:
  - `"bag destination takes deposits from the triage destination"`: destinos
    `[{code:"LOJA",label:"Loja",depositName:"SOLDIM MATRIZ"}]`, origem `"Geral"` →
    `{code:"LOJA", depositoOrigem:"Geral", depositoDestino:"SOLDIM MATRIZ", exit:false}`.
  - `"bag destination refuses unknown code, missing deposit and origin equal to destination"`: as três mensagens acima.
  - `"laudo deposit prefers the rule deposit over the destination deposit"`: regra com
    `depositDestination:"VENDA B2B"` e destino com `depositName:"Outro"` → `"VENDA B2B"`.
  - `"laudo fits bag only when deposits match"`: laudo OK venda direta (VENDA B2B) numa bag SOLDIM MATRIZ lança
    `"Este laudo e de VENDA B2B, nao de SOLDIM MATRIZ."`; laudo OK com detalhes (SOLDIM MATRIZ) passa.
  - `"laudo without transfer rule does not fit"`: `transferEnabled:false` → `"Laudo sem destino configurado."`.
  - `"settings keep the exit flag on destinations"`: `normalizeTriageTransferSettings` com
    `{code:"BIDU_LEILAO", exit:true}` mantém `exit === true`; sem a flag, `exit === false`.
- [ ] **Passo 2:** `node --test test/bags-rules.test.js` → FALHA (módulo não existe).
- [ ] **Passo 3:** implementar `src/bags.js` e as duas mudanças em `src/store.js`.
- [ ] **Passo 4:** `node --test test/bags-rules.test.js test/triage-transfer.test.js` → PASSA.
  O teste de triagem garante que `createOrUpdateTriageTransfer` continua igual.

### Task 2: Colunas novas e criar bag

**Arquivos:**
- Alterar: `src/store.js` — `ensureTransferLotTriageColumnsPg`, `insertTransferLotRows`, `transferLotFromRow`,
  `summarizeTransferLot`, `createTransferLot` (5003).
- Alterar: `src/server.js:1621` — `POST /api/transfer-lots` aceita `bagDestination`.
- Teste: `test/bags-store.test.js`, no seed/estilo de `test/triage-transfer.test.js`.

**Interfaces (produz):**
- Colunas em `transfer_lots`:
  - `bag_destination text not null default ''`;
  - `bagged_into_transfer_lot_id text not null default ''`;
  - `dispatch_auction text not null default ''`;
  - `dispatch_carrier text not null default ''`;
  - `dispatched_at timestamptz null`;
  - `dispatched_by_user_id text null`.
- No objeto do lote: `bagDestination`, `baggedIntoTransferLotId`, `dispatchAuction`, `dispatchCarrier`,
  `dispatchedAt`, `dispatchedByUserId`.
- O resumo também traz `bagLabel` (rótulo do destino) e `bagExit` (boolean). Ambos vêm de `bagDestinationOf` com
  as configurações do dono; o resumo pode recebê-los prontos de quem chama.
- `createTransferLot({ …, bagDestination = "" })`: com `bagDestination`, ignora `depositoOrigem`/`depositoDestino`
  recebidos, usa `bagDestinationOf(await getUserTriageTransferSettings(userId), bagDestination)` e copia o WMS de
  `triageDestinationWmsConfig(settings, depositoDestino)` (`wms_enabled`, `wms_prefix`). O tipo é sempre
  `transferencia`.

- [ ] **Passo 1: testes que falham:**
  - `"creating a bag takes deposits and WMS from the triage destination"`: bag `LOJA` → `depositoDestino`
    `"SOLDIM MATRIZ"`, `bagDestination` `"LOJA"`, `status` `"open"`, `type` `"transferencia"`.
  - `"creating a bag for an unknown destination fails"` → `"Tipo de bag nao configurado."`.
  - `"ordinary transfer lots keep bagDestination empty"`.
- [ ] **Passo 2:** rodar → FALHA.
- [ ] **Passo 3:** implementar; a rota repassa `req.body.bagDestination`.
- [ ] **Passo 4:** `node --test test/bags-store.test.js test/transfer-scan.test.js` → PASSA.

### Task 3: Bipar laudo na bag (e travas dos dois lados)

**Arquivos:**
- Alterar: `src/store.js`:
  - `scanTransferLot` (5158) e `scanTransferLotPg` (8856);
  - `findAuctionGroupingTriageProduct` e `findPgAuctionGroupingTriageProduct` (9319);
  - `receiveTransferLotScan` (5209) e o equivalente Postgres.
- Alterar: `src/server.js` — rota de bipagem (`scan_transfer`) registra também `bag_add_triage`.
- Teste: `test/bags-store.test.js`

**Interfaces:**
- Consome: `assertLaudoFitsBag`, `triageCodeCandidates` (13685), `transferProductFromTriageItem` (11254),
  `buildTransferItem` (10985).
- Produz: com bag (`lot.bagDestination`), `scanTransferLot` devolve
  `{ status: "added", product, lot, baggedTriageTransferLotId }`, onde `baggedTriageTransferLotId` é `""` se a
  peça não tinha agrupamento automático.

Regras da bag, em ordem, numa transação no Postgres:
1. Acha o laudo pelo código (só laudo; SKU/EAN em bag → `"Bipe o laudo da peca."`).
2. `assertLaudoFitsBag`.
3. O laudo já está nesta bag → `"Este laudo ja esta nesta bag."`.
4. O laudo está noutra bag não sincronizada → `"Este laudo ja esta na bag <nome>."`.
5. O laudo está num agrupamento de leilão com kit não sincronizado → `"Este laudo ja esta no agrupamento de leilao <nome>."`.
6. O agrupamento automático da peça (`source='triage'`, `triage_item_id`, o mais novo):
   - `synced` → `"Esta peca ja foi recebida em <deposito>."`;
   - `checking`, `divergent` ou `ready_sync` → `"O recebimento desta peca ja comecou em <deposito>."`;
   - `waiting_store` ou `open` → muda para `bagged` com `bagged_into_transfer_lot_id = bag.id`.
7. Insere o item com quantidade 1.

No caminho contrário:
- Agrupamento de leilão com kit recusa laudo que está numa bag não sincronizada.
- Recebimento de agrupamento em `bagged` → `"Esta peca esta na bag <nome>; receba pela bag."`.

- [ ] **Passo 1: testes que falham:**
  - `"scanning a laudo into a bag moves its triage transfer to bagged"`.
  - `"scanning the same laudo twice keeps quantity 1"`.
  - `"laudo of another destination is refused with its deposit"`.
  - `"laudo in another open bag is refused"`.
  - `"laudo whose triage transfer is being received is refused and the transfer is untouched"`, para `checking`
    e para `synced`.
  - `"SKU scan into a bag is refused"`.
  - `"auction grouping refuses a laudo that is in an open bag"`.
  - `"receiving a bagged triage transfer is refused"`.
- [ ] **Passo 2:** rodar → FALHA.
- [ ] **Passo 3:** implementar os dois caminhos e a atividade
  `bag_add_triage { transferLotId, code, triageTransferLotId }`.
- [ ] **Passo 4:** `node --test test/bags-store.test.js test/transfer-scan.test.js test/triage-transfer.test.js` → PASSA.

### Task 4: Tirar peça e excluir bag

**Arquivos:**
- Alterar: `src/store.js` — `deleteTransferLotItem` (5382) e `deleteTransferLotItemPg` (9109).
- Criar em `src/store.js`: `deleteBag({ userId, transferLotId }) -> { restoredTriageTransferLotIds: string[] }`.
- Alterar: `src/server.js` — novo `DELETE /api/transfer-lots/:transferLotId` (só bag aberta), com a atividade
  `bag_delete`; a exclusão de item registra `bag_remove_triage` quando o item tem laudo.
- Teste: `test/bags-store.test.js`

**Regra:**
- Tirar um item de laudo da bag aberta devolve o agrupamento automático a `waiting_store` e limpa
  `bagged_into_transfer_lot_id`, **só se** ele está `bagged` apontando para esta bag.
- `deleteBag` faz o mesmo para todos os itens e apaga os itens e o lote.
- Bag que não está `open` → `"So e possivel excluir a bag enquanto ela esta aberta."`.
- Lote que não é bag → `"Este agrupamento nao e uma bag."`.

- [ ] **Passo 1: testes que falham:**
  - `"removing a laudo from an open bag restores its triage transfer"`.
  - `"deleting an open bag restores every triage transfer and removes the bag"`.
  - `"deleting a bag does not touch a triage transfer that no longer points to it"`.
  - `"deleting a released bag fails"`.
- [ ] **Passo 2:** rodar → FALHA.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** `node --test test/bags-store.test.js` → PASSA.

### Task 5: Rediagnóstico e peças que não chegaram

**Arquivos:**
- Alterar: `src/store.js` — `createOrUpdateTriageTransfer` (5039, nos dois caminhos) e
  `markTransferLotSynced` (5514).
- Alterar: `src/server.js` — onde `markTransferLotSynced` é chamado para um agrupamento (rotas de recebimento e
  `POST …/bling/sync`, 1968): registra `bag_missing_triage` para cada laudo devolvido.
- Teste: `test/bags-store.test.js`

**Interfaces (produz):** `markTransferLotSynced` passa a devolver também
`restoredTriageTransferLotIds: string[]` (vazio fora de bag).

**Regra:**
- **Rediagnóstico de laudo cujo agrupamento automático está `bagged`:**
  - Se `laudoDepositFor` com a condição nova ainda é o depósito da bag, nada muda.
  - Senão, se a bag está `open`, o item sai da bag e o agrupamento automático é atualizado como hoje
    (volta a `waiting_store`).
  - Se a bag já foi liberada, o rediagnóstico é recusado: `"Este laudo esta na bag <nome>, ja liberada."`.
- **`markTransferLotSynced` de uma bag:** para cada item de laudo com `quantidade_conferida < quantidade`, devolve o
  agrupamento automático a `waiting_store` (limpando `bagged_into_transfer_lot_id`).

- [ ] **Passo 1: testes que falham:**
  - `"rediagnosis to the same deposit keeps the laudo in the bag"`.
  - `"rediagnosis to another deposit takes the laudo out of an open bag"`.
  - `"rediagnosis of a laudo in a released bag is refused"`.
  - `"syncing a bag returns unreceived laudos to their triage transfer"`.
- [ ] **Passo 2:** rodar → FALHA.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** `node --test test/bags-store.test.js test/triage-transfer.test.js` → PASSA.

### Task 6: Saída da bag de leilão

**Arquivos:**
- Alterar: `src/store.js`:
  - `releaseTransferLotForStore` (5187): bag de saída → `"Use Registrar saida para esta bag."`;
  - criar `registerBagDispatch({ userId, transferLotId, auctionName, carrierName, dispatchedByUserId }) -> { lot }`.
- Alterar: `src/server.js`:
  - `POST /api/transfer-lots/:transferLotId/dispatch` chama `registerBagDispatch`, depois o mesmo envio ao Bling
    de `POST …/bling/sync` (`syncBlingStockTransfers` com `transferItemsForBling(lot)`, 2015);
  - no sucesso, `markTransferLotSynced`; na falha, `enqueueStockTransferSync`, que já existe;
  - registra a atividade `bag_dispatch { transferLotId, auctionName, carrierName }`.
- Teste: `test/bags-store.test.js` (store) e `test/bags-dispatch-route.test.js`, no estilo de
  `test/globalview-express.test.js`, com o Bling falso.

**Regra de `registerBagDispatch`:**
- Só para bag de destino com `exit`, status `open`, com pelo menos 1 item.
- `auctionName` e `carrierName` obrigatórios (`"Informe para qual leilao vai."` e `"Informe quem levou."`).
- Grava `dispatch_auction`, `dispatch_carrier`, `dispatched_at`, `dispatched_by_user_id`.
- Iguala `quantidade_conferida = quantidade` em todos os itens e muda o status para `ready_sync`.

- [ ] **Passo 1: testes que falham:**
  - `"releasing an exit bag is refused"`.
  - `"dispatching an exit bag records auction, carrier and time and makes it ready to sync"`.
  - `"dispatch requires auction and carrier"`.
  - `"dispatch of a non-exit bag is refused"`.
  - Na rota: `"dispatch route syncs Bling and marks the bag synced"` e
    `"dispatch route queues Bling on failure and keeps the dispatch record"`.
- [ ] **Passo 2:** rodar → FALHA.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** `node --test test/bags-store.test.js test/bags-dispatch-route.test.js` → PASSA.

### Task 7: Telas — nova bag, etiqueta, saída e flag de saída na configuração

**Arquivos:**
- Alterar: `public/app.js` — formulário de agrupamento (`#transferLotForm`, ~8935–9010), detalhe/lista
  (`renderTransferDetail`, ~9236), `showTransferQrLabel` (9529), configuração da triagem (onde edita
  `destinations`).
- Alterar: `public/styles.css` — título grande da etiqueta da bag no tamanho 60 × 40 mm (`.transfer-qr-label`).
- Teste: `test/bags-ui.test.js`, no estilo de `test/transfer-wms-flow.test.js` (funções extraídas com `vm`).

**Comportamento:**
- **Formulário:** seletor "Tipo" com "Transferencia comum", os destinos da triagem (de `GET /api/triage/settings`)
  e "Leilao (kit)".
  - Escolhendo um destino, os campos de depósito somem e o envio leva `bagDestination`.
- **Detalhe da bag:**
  - selo com o rótulo do destino;
  - botão "Excluir bag" quando `open`;
  - para bag de saída, o botão "Liberar" vira "Registrar saida", que pede "Para qual leilao" e "Quem levou";
  - depois da saída, mostra leilão, quem levou e a hora.
- **Status `bagged`:** rótulo "Na bag", com o nome da bag (pode ser um link).
- **Etiqueta da bag** (`bagQrLabelMarkup(lot) -> string`, função nova):
  - título `"BAG " + bagLabel` em maiúsculas;
  - `"<origem> → <destino>"`;
  - `"<totalQty> pecas · <totalSkus> SKUs"`;
  - o nome do lote e o QR que já existe.
  - Bag de saída: título `"LEILAO — " + depositoDestino`.
- **Configuração da triagem:** cada destino ganha a caixa "Saida (nao e recebida no destino)", salva como `exit`.

- [ ] **Passo 1: testes que falham:**
  - `"bag label shows the destination label as title, route and totals"`.
  - `"exit bag label shows LEILAO and the deposit"`.
  - `"transfer form sends bagDestination and hides deposits for a bag type"`.
  - `"bagged triage transfer shows Na bag"`.
- [ ] **Passo 2:** rodar → FALHA.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** `npm test` → todos PASSAM (a suíte completa, para pegar regressões em agrupamentos comuns,
  triagem e leilão).

### Task 8: Lançamento

**Arquivos:**
- Criar: `docs/bags-lancamento.md`, com os passos de configuração na tela da triagem, feitos pelo dono:
  - destino `LOJA` com depósito **SOLDIM MATRIZ**;
  - destino `BIDU_LEILAO` marcado como saída;
  - conferir que as outras condições apontam para o depósito certo.
- Teste: nenhum (documento).

- [ ] **Passo 1:** escrever o documento.
- [ ] **Passo 2:** `npm test` → PASSA. Entregar ao usuário o resumo e perguntar sobre commit e PR.


---

# Rodada 2 (desenho: seção "Rodada 2" da spec)

Restrições gerais valem iguais. Regra central da rodada: **para bag, "conferido" sempre significa "movido no Bling"**
(ou na fila de reenvio antes de mover). `markTransferLotSynced` de bag devolve exatamente as peças não conferidas.

### Task 9: Todo recebimento de bag move o Bling peça a peça

**Arquivos:** `src/bag-dispatch.js`, `src/server.js` (rotas autenticadas `receive-scan`, `force-receive-scan`,
`bling/sync`; rotas públicas `force-receive-scan`), `src/store.js` se precisar, testes em `test/bags-dispatch-route.test.js`.

**Interfaces:**
- `receivePieceAndSync({ transferLotId, code, wmsLocation, receive }, deps)`: `receive` é a função que confere a peça
  (`receivePublicTransferLotScan` na rota pública; na autenticada, uma função que chama `receiveTransferLotScan` com o
  `userId` do workspace). Para lote que não é bag, a rota autenticada continua só conferindo, como hoje.
- `bagManualBlingRefusal(lot)` passa a recusar **toda** bag: "Bag nao usa envio manual ao Bling; receba peca a peca."
- Forçar peça em bag (rotas autenticada e pública): "Peca fora da bag: receba como transferencia comum."

- [ ] Testes que falham:
  - "private receive of a bag piece moves it in Bling once" (um envio, lote sincronizado ao conferir a última);
  - "private receive of an ordinary transfer does not call Bling" (comportamento atual preservado);
  - "manual Bling sync is refused for every bag";
  - "forcing a piece into a bag is refused";
  - "mixed private and public receive moves each bag piece once and restores nothing".
- [ ] Implementar; `node --test test/bags-dispatch-route.test.js test/bags-store.test.js test/transfer-scan.test.js` → PASSA.

### Task 10: Fechar bag com faltantes

**Arquivos:** `src/store.js` (nova `closeBagWithMissing`, JSON e Pg), `src/server.js` (rota
`POST /api/transfer-lots/:transferLotId/close-missing`, `requireAuth` + `requireStockTransferAcceptanceAccess` +
`requireTransferLotAcceptanceDeposit`), `test/bags-store.test.js`.

**Interfaces:** `closeBagWithMissing({ userId, transferLotId }) -> { lot, restoredTriageTransferLotIds }`.
- Só bag que não é de saída e não sincronizada; senão "So bag recebida no destino pode ser fechada com faltantes."
  ou "Esta bag ja foi enviada.".
- Não chama o Bling. Marca a bag `synced` (com `synced_at`) e devolve as peças não conferidas (mesma regra de
  `markTransferLotSynced`), numa transação no Pg com a ordem de locks da feature.
- Atividades: `bag_close_missing { transferLotId, restoredCount }` e `bag_missing_triage` por peça (não fatais).

- [ ] Testes que falham:
  - "closing a bag with missing pieces restores only the unreceived laudos and does not call Bling";
  - "closing an untouched bag restores every laudo";
  - "closing an exit bag or a synced bag is refused".
- [ ] Implementar; `node --test test/bags-store.test.js test/bags-dispatch-route.test.js` → PASSA.

### Task 11: Tela da loja com bipagem laudo a laudo e botão de fechar

**Arquivos:** `public/app.js` (`renderTransferReceivePage` ~7347; detalhe da bag; tela de aceite), `public/styles.css`,
`test/bags-ui.test.js`.

**Comportamento:**
- Bag sem WMS na tela `/loja`: além de "Total recebido", um formulário "Bipe o laudo" que chama
  `POST /api/public/transfer-lots/:id/receive-scan` e uma lista "Recebidas" / "Faltam" (função pura nova
  `bagReceiveListMarkup(lot) -> string`, com `escapeHtml`).
- Botão "Fechar bag com faltantes" no detalhe da bag e na tela de aceite autenticada, quando a bag não é de saída e
  não está sincronizada; confirma com "N pecas nao chegaram e voltam para pendente. Fechar a bag?" antes de chamar
  `close-missing`.
- Sem mudança para agrupamentos comuns.

- [ ] Testes que falham: "bag receive page lists received and missing pieces"; "close-missing button shows only for
  open-for-receipt non-exit bags"; "ordinary transfer receive page is unchanged".
- [ ] Implementar; `npm test` → PASSA.

### Task 12: Fluxos de bag num Postgres de verdade

**Arquivos:** `test/bags-postgres.test.js` (novo; pula tudo se `BAGS_PG_URL` não estiver definida), e correções em
`src/store.js`/`src/bag-dispatch.js` que o teste revelar.

- O teste aponta `DATABASE_URL` para `BAGS_PG_URL` (banco descartável; nunca produção), cria o schema pelo próprio
  `ensureStore`, e percorre com Bling falso: criar bag; bipar laudo (automático vira `bagged`); recusas (outra bag,
  outro destino, recebimento do automático); tirar peça e excluir bag (restaura); rediagnóstico (mesmo depósito,
  outro depósito com bag aberta, bag liberada); receber peça a peça pela rota autenticada e pela pública; confirmar
  total exato; fechar com faltantes; saída de leilão; e duas bipagens concorrentes do mesmo laudo em duas bags (só uma
  vence, sem deadlock).
- Rodar: `BAGS_PG_URL=postgresql://gv:gv@127.0.0.1:5436/etq_bags_test node --test test/bags-postgres.test.js`
  (Postgres local do globalview; o banco `etq_bags_test` é criado vazio para isso).
- [ ] Escrever o teste, rodar, corrigir o que falhar no caminho Pg, rodar de novo → PASSA; `npm test` sem a variável → PASSA (teste pulado).
