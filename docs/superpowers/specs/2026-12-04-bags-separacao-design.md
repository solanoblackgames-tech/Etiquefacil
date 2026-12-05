# Bags da separação — desenho

Data: 04/12/2026. Repositório: Etiquefacil. Etapa A (esta). A etapa C — guia digital da viagem — vem depois.

## Por que

Em 04/12 desceram do galpão para a loja (SOLDIM MATRIZ) 3 caixas retornáveis e 1 palete com uma guia de papel:
"3 paletes cadastro, lote 203" e "1 palete TV, lote 50", sem SKU nem quantidade. As caixas tinham folhas impressas
("pronto para loja 56", "60 produtos pronto para loja", "produtos ok loja 87"); 56 + 60 + 87 = 203 era o total de peças.

Rastreando pelos sistemas:
- **As caixas não existem em nenhum sistema.** A única identidade por peça é o laudo de triagem (`LAB-…`).
- **Cada peça triada gera um agrupamento automático só dela** (`source='triage'`), para o destino da condição do laudo.
  Esses agrupamentos nascem em `waiting_store` e praticamente nunca são recebidos: há centenas parados desde novembro.
- **O destino do laudo não manda no físico.** Uma peça com laudo "OK venda direta" (destino VENDA B2B) desceu
  na caixa "ok loja".
- **O depósito da loja está errado na configuração.** A triagem manda para o depósito "Loja"; a loja é "SOLDIM MATRIZ",
  que é o que o inventário e o Bling usam.

O objetivo é **rastreabilidade da separação**: tudo o que sai do galpão sai numa bag com etiqueta; a bag diz o que tem
dentro, para onde vai, quem montou e quem recebeu; e o estoque no Bling acompanha.

## Metas

1. **Montar a bag:** o operador cria uma bag escolhendo o **tipo** (um destino da triagem: Loja, Atacado/VENDA B2B,
   RMA, Venda Direta, Soldim Ecommerce, Leilão…). O depósito de destino vem do tipo, sem digitar.
2. **Encher a bag:** o operador bipa o **laudo** de cada peça.
   - Só entra laudo diagnosticado cuja condição aponta para o mesmo destino da bag. Senão, a bipagem é recusada
     com o destino certo da peça ("Este laudo é de VENDA B2B").
   - Ao entrar na bag, a peça **sai do agrupamento automático da triagem**, que deixa de esperar recebimento.
3. **Etiqueta da bag:** impressa ao liberar, com o tipo em destaque, nome da bag, origem → destino, quantidade e QR.
4. **Receber a bag:** no destino, o operador bipa o QR e confere as peças na tela de recebimento que já existe.
   Cada peça recebida move o estoque no Bling de Geral para o depósito do destino, como hoje.
5. **Saída do leilão:** a bag de leilão não é recebida por ninguém do nosso lado. Ela fecha com **"Registrar saída"**:
   para qual leilão foi, quem levou e quando. Nesse momento o estoque sai no Bling.
6. **Visível no Global View:** quem montou, liberou, despachou e recebeu, pelas atividades que o Global View já lê.

## Fora do escopo

- Guia digital da viagem (motorista, placa, várias bags num caminhão) — etapa C.
- Mudar a triagem em si: tela do laudo, condições, impressão da etiqueta do laudo.
- Recuperar os agrupamentos automáticos parados desde novembro. Eles se resolvem quando a peça entra numa bag;
  uma limpeza em massa é outro trabalho.
- O agrupamento de leilão que cria kit no Bling (`grouping_type='leilao'`) continua como está.
- Telas novas no Global View (pode vir com a etapa C).

## Não pode acontecer

- **Mover o estoque duas vezes.** Uma peça nunca pode estar ao mesmo tempo numa bag e no agrupamento automático
  dela esperando recebimento. Receber os dois moveria o estoque duas vezes no Bling.
- **Uma peça em duas bags ativas.**
- **Bag para a loja chegando como sobra real no inventário.** A bag da loja tem que ter destino SOLDIM MATRIZ.
- **Quebrar o fluxo atual.** Agrupamentos comuns (por SKU/EAN), triagem e leilão com kit seguem funcionando igual.

## Restrições

- Node/Express + Postgres, com o caminho JSON local (`src/store.js`) usado nos testes. Toda mudança de dados vale
  nos dois caminhos.
- Colunas novas no padrão do projeto: `alter table … add column if not exists` em helper `ensure…ColumnsPg`, e
  incluídas em `insertTransferLotRows`, `transferLotFromRow`, `summarizeTransferLot` e no formato JSON.
- Testes com `node --test` em `test/*.test.js`, no estilo de `test/transfer-scan.test.js` e
  `test/triage-transfer.test.js`.
- Etiqueta no tamanho atual (60 × 40 mm, `@page` em `public/styles.css`).
- O repositório é do Lucas Solano: entra por PR.

## Abordagens consideradas

- **A) A bag é um agrupamento com tipo** — escolhida. Reaproveita criação, bipagem, liberação, etiqueta com QR,
  recebimento, movimentação no Bling e as atividades que o Global View lê. Uma bag tem um único destino, que é o que
  a operação faz.
- **B) Cadastro novo de bags, separado do agrupamento** (como no JZ). Mais flexível, mas duplica bipagem, etiqueta e
  recebimento e cria um segundo caminho para a mesma peça — a duplicidade que gerou o problema.
- **C) A + guia digital da viagem.** Fecha o rastreio do caminhão inteiro; fica para depois, se a equipe aderir às bags.

## Como funciona (decidido)

### Tipos de bag = destinos da triagem

A configuração de triagem da conta (`user_settings`, chave `triage_transfer`) já tem a lista de destinos e, para cada
condição de laudo, o destino. Hoje, na conta da operação:

| Condição do laudo | Destino | Depósito |
|---|---|---|
| OK venda internet | SOLDIM_ECOMMERCE | Soldim Ecommerce |
| OK venda direta | VENDA_B2B | VENDA B2B |
| OK com detalhes | LOJA | Loja → **trocar para SOLDIM MATRIZ** |
| RMA, TELA quebrado/danificado | RMA | RMA |
| Não liga | VENDA_DIRETA | Venda Direta |
| OK LEILÃO | BIDU_LEILAO | BIDU LEILAO |

- O tipo da bag é um **destino** dessa lista. O depósito da bag é o `depositName` do destino; a origem é o
  `defaultOriginDeposit` ("Geral").
- A troca "Loja" → "SOLDIM MATRIZ" é **configuração**, feita pelo dono na tela de configurações da triagem.
  Não é código.
- Um destino pode ser marcado como **saída** (flag nova no destino, editável na mesma tela). BIDU_LEILAO é saída.
  Bag de destino de saída segue o fluxo do item 5 das metas.

### Bipar o laudo na bag

Regras, nesta ordem:

1. O laudo existe e está diagnosticado.
2. O destino da condição do laudo é o destino da bag. Senão, a bipagem é recusada, dizendo o destino certo.
3. O laudo não está noutra bag ativa (não sincronizada).
4. O agrupamento automático da triagem da peça, se existir e não estiver sincronizado, **passa a "na bag"**:
   ele sai das listas de pendentes e não pode mais ser recebido.
   - Se o agrupamento automático já foi recebido ou sincronizado, a peça já foi movida no Bling: a bipagem é
     recusada ("esta peça já foi recebida em …").
   - Se o recebimento dele já começou (`checking`/`divergent`), a bipagem também é recusada.
5. A peça entra na bag com o laudo, SKU e EAN, como item de quantidade 1.

**Tirar a peça da bag** (enquanto a bag está aberta, com a exclusão de item que já existe) devolve o agrupamento
automático ao estado de antes (`waiting_store`).

**Rediagnóstico:** se a peça está numa bag ativa, o novo diagnóstico não reabre o agrupamento automático. Se o novo
destino for diferente do destino da bag, a peça sai da bag e volta ao fluxo normal da triagem (agrupamento automático
atualizado, como hoje).

### Etiqueta da bag

```
┌──────────────────────────────┐
│ BAG  OK COM DETALHES   [QR]  │
│ Geral → SOLDIM MATRIZ        │
│ 87 peças · 41 SKUs           │
│ Bag Ana 041226-12 · 04/12    │
└──────────────────────────────┘
```

- O título é o rótulo do destino (ex.: "LOJA"), em destaque.
- O QR leva à tela de recebimento do destino.
- Para bag de saída, o título é "LEILÃO — BIDU LEILAO" e o QR leva ao detalhe da bag.

### Receber a bag

- Usa a tela e as rotas de recebimento que já existem para agrupamentos comuns, que movem o Bling peça a peça.
- A bipagem no recebimento aceita o laudo, o SKU ou o EAN, como hoje.
- Ao terminar, a bag fica sincronizada; o agrupamento automático de cada peça continua "na bag", que é o estado final.

### Saída (leilão)

- Ao liberar uma bag de destino de saída, o botão é **"Registrar saída"**. O operador preenche:
  - **para qual leilão:** texto livre (ex.: "BIDU — leilão 10/12");
  - **quem levou:** texto livre (nome de quem levou).
- O registro guarda também quem registrou e a hora.
- Nesse momento o estoque de todas as peças vai de Geral para o depósito do destino (BIDU LEILAO) no Bling, de uma vez,
  e a bag fica sincronizada. Se o Bling falhar, entra na fila de reenvio que já existe.

### Atividades (Global View)

Atividades novas em `operator_activities`, com `transferLotId` no metadata:
- `bag_add_triage` (laudo, código do agrupamento automático que ficou "na bag");
- `bag_remove_triage`;
- `bag_dispatch` (leilão, quem levou).

As atividades que já existem (`create_transfer_lot`, `scan_transfer`, `release_transfer_lot`, `receive_transfer`)
continuam valendo para a bag.

## Decisões minhas, para conferir

- **Como marcar uma bag:** coluna nova no agrupamento com o código do destino da triagem (vazia = agrupamento comum),
  em vez de um `grouping_type` novo. Assim todo o código que trata `transferencia` continua valendo.
- **Estado "na bag" do agrupamento automático:** um status novo (`bagged`) mais a referência à bag. Ele fica fora de
  `TRANSFER_LOT_ACTIVE_STATUSES` e fora da lista de pendentes do inventário, que só olha `waiting_store`, `checking` e
  `divergent`.
- **Saída do leilão:** texto livre para o leilão e para quem levou. Uma lista de leilões cadastrados pode vir na etapa C.
- **Só laudo na bag:** a bag aceita apenas laudos. Peça sem laudo (ex.: o palete de TV do lote 50) continua indo num
  agrupamento comum por SKU/EAN.

## Casos de borda (decisões minhas, depois da revisão)

1. **Peça da bag que não chega.**
   - Se a bag fecha com divergência e uma peça não foi recebida, o agrupamento automático dela volta a
     `waiting_store`.
   - A peça reaparece como pendente, com o estoque ainda no depósito de origem. Ela não some.
   - Fica registrada a atividade `bag_missing_triage`.
   - Peça forçada no recebimento (que não estava na bag) segue o fluxo de forçado que já existe.
2. **Agrupamento de leilão com kit.**
   - Um laudo numa bag ativa não entra num agrupamento de leilão com kit, e vice-versa.
   - As peças "OK LEILÃO" têm agrupamento automático para BIDU LEILAO. Na conta da operação há 274 transferências
     para esse depósito nos últimos 60 dias.
3. **Depósito que vale.**
   - O laudo só entra se o depósito que a triagem usaria para ele for o depósito da bag. Esse depósito vem do
     `depositDestination` da condição ou, sem ele, do `depositName` do destino, como em
     `createOrUpdateTriageTransfer`.
   - A comparação é pelo depósito, não só pelo código do destino.
4. **Laudo sem regra de transferência.** Condição com `transferEnabled` falso ou sem depósito não entra em bag
   ("laudo sem destino configurado").
5. **Criar bag.** É recusado se o destino não tem depósito ou se o depósito é igual à origem, como os agrupamentos
   já fazem.
6. **Configuração antes de usar.**
   - Trocar "Loja" por "SOLDIM MATRIZ" e marcar BIDU_LEILAO como saída são passos do lançamento, feitos pelo dono
     na tela da triagem antes de liberar as bags para a equipe.
   - O código não traz isso como padrão, porque é configuração da conta.
7. **WMS.**
   - A bag copia do destino o WMS (`triageDestinationWmsConfig`), como o agrupamento automático. O recebimento pede
     a posição quando o destino tem WMS.
   - Bag de saída não usa WMS.
8. **Excluir bag aberta.**
   - Ação nova "Excluir bag", só enquanto a bag está aberta.
   - Devolve todos os agrupamentos automáticos ao estado de antes e registra `bag_delete`.
9. **Falha no Bling na saída.**
   - "Registrar saída" usa o mesmo caminho do envio em lote que já existe (`POST …/bling/sync`,
     `syncBlingStockTransfers`). Na falha, usa a fila de reenvio que já existe (`enqueueStockTransferSync`).
   - O registro da saída (leilão, quem levou, hora) fica gravado mesmo se o Bling falhar.

## Deixado para quem constrói

- Nomes de colunas, rotas e funções.
- Onde o botão "Nova bag" fica na tela de agrupamentos e como o tipo é escolhido (um seletor com os destinos).
- O texto exato das mensagens de erro, desde que digam o destino certo da peça.
- Como o caminho JSON local representa o status novo e a referência à bag.

## Rodada 2 (aprovada em 04/12/2026, depois da revisão final)

A revisão final mostrou que a garantia "o estoque nunca se move duas vezes / a peça nunca some" ainda quebrava no
recebimento:
- a bag de VENDA B2B (depósito com WMS na conta da operação) é recebida pela tela de WMS, que confere a peça
  **sem mover o Bling**;
- a tela da loja sem WMS só tem "Total recebido": uma bag com peça faltando é recusada e não tem como fechar.

Decidido:
1. **Todo recebimento de bag move o Bling peça a peça.**
   - A rota autenticada de bipagem no recebimento (tela de WMS e de aceite) faz para bag o mesmo que a rota pública:
     confere a peça e move essa peça no Bling na hora (fila de reenvio se o Bling falhar antes de mover; nunca
     reenfileira depois que o Bling moveu).
   - O envio manual ao Bling (`POST …/bling/sync`) é recusado para qualquer bag.
   - "Confirmar total" com o total exato continua valendo (marca todas como conferidas e envia de uma vez); total
     diferente continua recusado.
   - Peça forçada (fora da bag) não é aceita no recebimento de bag: "Peca fora da bag: receba como transferencia comum."
2. **A tela da loja ganha bipagem laudo a laudo para bags:** campo para bipar o laudo (ou SKU/EAN), lista do que foi
   recebido e do que falta, usando a rota pública de recebimento peça a peça.
3. **"Fechar bag com faltantes"** (só com login, quem tem acesso a aceite de estoque):
   - vale para bag que não é de saída, com o recebimento começado ou não, ainda não sincronizada;
   - não move nada no Bling (as peças recebidas já foram movidas uma a uma);
   - devolve as peças não recebidas para o agrupamento automático delas (pendentes) e marca a bag como sincronizada;
   - registra `bag_close_missing` e `bag_missing_triage` para cada peça devolvida;
   - aparece no detalhe da bag e na tela de aceite, com confirmação ("N pecas nao chegaram e voltam para pendente").
4. **Postgres testado de verdade:** os fluxos de bag rodam uma vez contra um Postgres local descartável, num teste que
   só roda quando a variável `BAGS_PG_URL` está definida.
