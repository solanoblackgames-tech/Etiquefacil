# Lançamento das bags

Guia para o dono da conta. Antes de liberar as bags para a equipe, faça a configuração abaixo na tela de
configurações da triagem. Ela é feita só pelo dono (o código não traz isso como padrão, porque é configuração da conta).

## 1. Configuração antes de liberar

Na tela de configurações da triagem:

- **Regra "OK com detalhes":** troque o depósito de destino de "Loja" para **SOLDIM MATRIZ**.
  - A tela recria o código do destino a partir do nome do depósito. Depois de salvar, o destino deixa de se
    chamar `LOJA` e passa a ser **`SOLDIM_MATRIZ`**, com o rótulo **"SOLDIM MATRIZ"**.
  - É isso que a equipe vai ver: o tipo de bag aparece como **"SOLDIM MATRIZ"** e a etiqueta sai como
    **"BAG SOLDIM MATRIZ"**.
  - **Crie bags só depois dessa troca.** Uma bag criada antes fica com o código antigo (`LOJA`) e com o depósito
    antigo, e os laudos novos (destino SOLDIM MATRIZ) não entram nela. Se alguma foi criada antes, exclua-a
    enquanto ainda está aberta ("Excluir bag") e crie de novo.
- **Destino BIDU_LEILAO:** marque **"Saída (não é recebida no destino)"**. A opção fica no cartão da regra e vale
  para o destino inteiro. Para desmarcar, desmarque em todos os cartões de regra desse destino.
- **Confira se as demais condições** apontam para o depósito certo:

| Condição do laudo | Destino (código) | Depósito esperado |
|---|---|---|
| OK venda internet | SOLDIM_ECOMMERCE | Soldim Ecommerce |
| OK venda direta | VENDA_B2B | VENDA B2B |
| OK com detalhes | SOLDIM_MATRIZ (era LOJA) | SOLDIM MATRIZ (após a troca) |
| RMA e TELA quebrado/danificado | RMA | RMA |
| Não liga | VENDA_DIRETA | Venda Direta |
| OK LEILÃO | BIDU_LEILAO | BIDU LEILAO |

## 2. Como a equipe usa

1. **Criar a bag** escolhendo o tipo (o destino da triagem: SOLDIM MATRIZ, RMA, BIDU LEILAO etc.).
2. **Bipar cada laudo** na bag. O sistema recusa o laudo se o destino dele não for o da bag, e informa o destino certo.
   Depois de liberada, a bag não aceita mais laudos ("Esta bag ja foi liberada.").
3. **Liberar e imprimir a etiqueta** da bag no momento da liberação.
4. **No destino**, bipar o QR da bag. O que a tela oferece depende do depósito:
   - **Depósito com WMS:** cada peça é bipada pelo laudo e alocada numa posição; cada peça bipada move o Bling
     na hora.
   - **Depósito sem WMS (ex.: SOLDIM MATRIZ):** a tela pede só o **total recebido**. O total tem que ser igual ao
     da etiqueta: aí todas as peças contam como recebidas e o estoque vai para o Bling de uma vez (pela fila).
     Se o total for diferente, a tela recusa ("Total diferente do esperado: confira a bag peca a peca pelo
     laudo.") e nada é movido. Hoje essa tela não tem bipagem peça a peça: confira a bag de novo e, se faltar ou
     sobrar peça, registre em "Reportar divergência" e avise o dono antes de seguir.
5. **Bag de leilão:** em vez de receber, use **"Registrar saída"**. Informe para qual leilão (texto livre, ex.:
   "BIDU — leilão 10/12") e quem levou. O estoque de todas as peças sai de Geral para BIDU LEILAO de uma vez.
   - A bag de saída não é recebida por ninguém: o QR dela abre o detalhe da bag (não a tela de recebimento), e
     recebimento, total e divergência são recusados ("Bag de saida nao e recebida no destino.").
   - Nenhuma bag tem "Enviar transferência ao Bling" nem "Transformar em produto no Bling" na tela do agrupamento.

## 3. O que muda para as peças

- Um laudo bipado numa bag sai da sua transferência individual da triagem e fica **"Na bag"**. Ele some das listas
  de pendentes e não pode mais ser recebido avulso.
- Se uma peça da bag não chegar no recebimento, ela **volta para pendente**, com o estoque ainda no depósito de
  origem. Ela não some, e a ocorrência fica registrada como `bag_missing_triage`.
- Depois que a bag é recebida, o laudo pode ser rediagnosticado normalmente: o novo diagnóstico gera uma nova
  transferência da triagem, como antes das bags.

## 4. Transferências antigas

As transferências de triagem pendentes desde novembro **não são limpas automaticamente**. Elas saem da fila
conforme os laudos correspondentes forem colocados em bags.
