# Bipar o agrupamento pelo celular — design curto

**Por quê:** o operário anda pelo CD com notebook + leitor para montar o agrupamento. Queremos que ele faça a bipagem só com o celular (Android).

**Objetivo:** botão "📱 Bipar pelo celular" no detalhe do agrupamento aberto (aba Agrupamentos). O PC mostra um QR; o celular abre uma página leve e bipa naquele agrupamento, pela câmera ou por leitor Bluetooth.

**Fora do escopo:** criar, liberar, excluir ou enviar ao Bling pelo celular (continua no PC); bipagem de pallet da Conferência; iPhone; app instalável (PWA).

**Não pode:** o celular dar acesso a outro agrupamento ou a outra conta; a câmera contar o mesmo item duas vezes sem o operário querer.

## Abordagens
- **QR de pareamento, sem login no celular** (escolhida): igual à foto do laudo (`src/celular-pareamento.js`, PR #20). O operário não digita senha no celular e o token só serve para aquele agrupamento.
- Login normal no celular + tela responsiva: exige senha no celular e adaptar a tela do SPA, que é grande; mais trabalho e pior de usar no CD.
- Leitura: usuário pediu **as duas** (câmera + leitor Bluetooth).

## Como funciona
- **Token:** o pareamento ganha um tipo `agrupamento` com `transferLotId`, usuário que gerou e workspace. Validade de 10 min renovada a cada bipagem ou consulta do celular, teto de 12 h. Não depende do PC estar ligado (diferente do laudo): o operário pode deixar o notebook.
- **Rotas novas (só token):** `GET /api/celular/:token/agrupamento` (nome, status, itens) e `POST /api/celular/:token/agrupamento/bipar {code}`. A bipagem chama a mesma `scanTransferLotWithBlingFallback` da rota do PC e grava `recordOperatorActivity` em nome de quem gerou o QR, com o usuário relido do banco e a permissão `transferAccess` conferida de novo. `POST .../desfazer {itemId}` chama `decrementTransferLotItem` para desfazer a última bipagem.
- **Geração:** `POST /api/celular/pareamento/agrupamento/:transferLotId`, com `requireAuth` + `requireTransferAccess`; recusa agrupamento que não está aberto.
- **Página do celular** (`/celular/agrupamento/:token`): mostra o nome do agrupamento e o total de itens; campo para leitor Bluetooth sempre focado com `inputmode="none"` (o teclado não sobe; Enter bipa); botão "📷 Câmera" com `BarcodeDetector` (Chrome Android), que lê de forma contínua e ignora o mesmo código por 3 s; vibração e bip diferentes para sucesso e erro; lista das últimas bipagens com "Desfazer" na última.
- **PC:** o detalhe do agrupamento atualiza a lista a cada poucos segundos enquanto o QR estiver aberto, para ver o que o celular bipou.

## Fica para quem implementa
Nomes das funções, formatos de código aceitos pela câmera (conferir os das etiquetas: Code 128, EAN-13, QR), visual da página e o intervalo de atualização do PC.
