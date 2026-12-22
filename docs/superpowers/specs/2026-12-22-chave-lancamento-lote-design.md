# Chave de lançamento de lote

## Por que
Um agente externo vai lançar os lotes já conferidos. Hoje só existe login por sessão, e entregar a senha do dono daria a ele acesso a tudo. A chave dá um acesso que só cria lote, e sempre oculto dos operadores.

## O que faz
- O dono gera, troca ou revoga a chave na tela de configurações. Ela aparece uma única vez; o banco guarda só o hash SHA-256.
- `POST /api/agente/lotes`, com `Authorization: Bearer <chave>`, recebe a mesma planilha e os mesmos campos do lançamento manual, mais `quantidadeEsperada`.
- O lote nasce oculto dos operadores na mesma transação. O dono confere e libera na tela, como já faz hoje.

## O que recusa, sem gravar nada
- Chave ausente, errada ou revogada (401), antes de ler o arquivo.
- Percentual zero, negativo ou acima de 100, fornecedor ou prefixo vazio, arquivo que não é .xlsx (400).
- Total de peças diferente de `quantidadeEsperada` (422).
- Prefixo de SKU ou nome de arquivo que já existe na conta (409). A checagem e a gravação usam uma trava por conta, para dois envios simultâneos não duplicarem o lote.

## O que a chave não alcança
Só essa rota lê a chave. Ela não abre sessão, então não lista, edita, apaga nem mostra lote, e não envia nada ao Bling. A resposta traz só o resumo do lote criado.

## Caminhos considerados
1. **Chave por conta, guardada no banco (escolhido):** o dono gera e revoga sozinho, sem novo deploy.
2. Chave em variável de ambiente: trocar ou revogar exigiria acesso ao servidor.
3. Usuário comum para o agente: criar lote exige o papel de dono, que libera todo o resto.

## Fora do escopo
Alterar lote existente, liberar para operadores, permitir várias chaves por conta.
