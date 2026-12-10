# Celular como leitor do PC — design curto

**Por quê:** substituir aos poucos os leitores de código de barras. O celular (Android) faz o papel do leitor: tudo que ele lê entra no campo de bipagem aberto no PC, que continua fazendo tudo (impressão da etiqueta, Bling, formulário de excedente, WMS). Mais tarde entra IA (fora deste escopo).

**Decidido com o usuário (10/12/2026):** sincronizado com o PC, pareado por QR com o usuário logado no PC, igual à foto do laudo (`src/celular-pareamento.js`). Vale para as conferências (pallet do lote e recebimento) e, por ser genérico, para as outras telas de bipagem. A página própria do agrupamento (PR #24) continua para quem anda pelo CD sem o PC.

**Fora do escopo:** IA; refazer fluxos no celular; iPhone.

## Como funciona
- **Token** (`src/celular-leitor.js`, em memória): gerado pelo PC logado; 10 min de validade renovada pelo poll do PC, teto 12 h desde o QR; só o mesmo usuário do PC consome a fila.
- **Celular** (`/celular/leitor/<token>`, sem login): campo para leitor Bluetooth (`inputmode="none"`, Enter envia) e câmera (`BarcodeDetector`, mesmas regras anti-duplicidade do agrupamento). Mostra a tela aberta no PC, se o PC está conectado e a lista das últimas leituras com o resultado que o PC devolveu (pendente / ok / aviso / erro + texto).
- **Rotas:**
  - `POST /api/celular/leitor/pareamento` (requireAuth) → `{ token, url, expiraEm }`
  - `POST /api/celular/leitor/pareamento/:token/pc` (requireAuth, dono) body `{ tela, resultados: [{ id, tom, texto }] }` → `{ codigos: [{ id, code }], expiraEm, celularConectado }` (consome a fila)
  - `GET /api/celular/leitor/:token/estado` → `{ ok, pcConectado, tela, expiraEm, leituras: últimas 20 [{ id, code, tom, texto }] }`
  - `POST /api/celular/leitor/:token/codigo` body `{ id, code }` → `{ ok, id, pendentes }`; 409 se o PC está sem sinal; id repetido é ignorado (reenvio por rede ruim não duplica).
  - Token vencido → 404 `{ error: "QR vencido. Gere outro no PC.", vencido: true }`.
- **PC** (`public/app.js`): botão "📱 Celular leitor" no topo, modal com QR; poll a cada 1 s enquanto pareado. Cada código vai para o campo de bipagem visível (pallet `#scanInput`, agrupamento `#transferScanInput`, recebimento `#transferReceiveInput` / `#transferWmsLocationInput`, bag `#bagReceiveScanInput`, triagem `#nextTriageLabelInput`) e é enviado do mesmo jeito que o Enter do leitor. Sem campo aberto → resultado "erro: Nenhum campo de bipagem aberto no PC". O PC devolve ao celular a mensagem que a tela mostrou.
