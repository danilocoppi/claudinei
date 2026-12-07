# Alerta de contexto por tokens — design curto

## Por quê

A cada chamada de ferramenta, o agente relê a conversa inteira (quase toda pelo cache). Uma
sessão com 300k tokens de contexto relê 300k a cada chamada: o tamanho do contexto vezes o
número de chamadas é o maior gasto de tokens, bem acima do tamanho das respostas. Hoje o
medidor da aba só fica amarelo em 60% da janela e vermelho em 85%; com a janela de 1M dos
Opus/Sonnet/Fable, o amarelo só aparece em 600k. O Danilo quer saber cedo que uma conversa
ficou cara de manter, para compactar ou começar outra.

## Objetivos

- Avisar por tamanho absoluto do contexto, com limites configuráveis (padrão: amarelo em
  **200k**, vermelho em **400k**).
- Dizer o porquê no aviso: cada chamada do agente relê esse contexto.
- Oferecer "Compactar agora" no próprio aviso.

## Não objetivos e antiobjetivos

- **Não age sozinho.** Nenhuma compactação automática nova (abordagem A, escolhida). O
  "Auto-compactar" atual, por %, fica como está.
- Sem valor em dinheiro: o Claudinei não tem tabela de preços, e com assinatura o dólar
  seria fictício. O aviso fala em tokens.
- Sem efeito em Kimi e OpenCode, que não informam o contexto (o medidor já some neles).
- Não interrompe nem bloqueia o agente nem o campo de digitação.
- Sem animação nova (o front precisa rodar bem sem GPU).

## Abordagens consideradas

- **A. Só avisar (escolhida):** cor do medidor e aviso na conversa; nada acontece sem clique.
  Não corta raciocínio longo nem perde detalhe sem o usuário querer.
- **B. Avisar e compactar sozinho:** o Auto-compactar aceitaria "acima de N mil tokens".
  Economiza sem depender de lembrar, mas compactar resume e perde detalhes no meio de tarefa
  longa. Fica como extensão futura, se o aviso não bastar.

## Como funciona

**Limites (global, admin).** Duas chaves em `settings`: `ctxWarnTokens` (padrão 200000) e
`ctxDangerTokens` (padrão 400000). `GET /api/context-alert` devolve `{ warn, danger }`;
`PUT` (admin) valida inteiros ≥ 0, com `danger > warn` quando os dois são > 0; 0 desliga
aquele degrau. Editados no ⚙ da sessão, ao lado de "Auto-compactar", com o mesmo padrão de
UI (select ou campo) e a mesma regra de admin.

**Medidor da aba (`ContextMeter`).** O tom passa a ser o mais grave entre:
- por %: ≥ 85% `danger`, ≥ 60% `warn` (como hoje — mantém o aviso no Haiku, janela 200k);
- por tokens: ≥ `danger` → `danger`, ≥ `warn` → `warn`.

A dica (`title`) passa a dizer, quando acima de um limite em tokens: "Contexto ~312k tokens —
cada chamada do agente relê isso. Compacte (⚙ → Compactar agora) ou comece uma conversa
nova." Abaixo dos limites, a dica atual.

**Aviso na conversa.** Faixa no fim da conversa, acima do campo de digitação (mesma região
do painel de pergunta), só para sessões Claude e Codex:

```
⚠ Esta conversa passou de 200k tokens de contexto.
  Cada chamada do agente relê tudo isso.
  [Compactar agora]  [Dispensar]
```

- Aparece ao cruzar `warn` e de novo ao cruzar `danger` (texto com o limite cruzado), uma vez
  por degrau por sessão.
- "Dispensar" esconde o degrau atual; "Compactar agora" envia `/compact` exatamente como o
  item do ⚙ (`compactNow`) e esconde a faixa.
- Quando o contexto volta abaixo de `warn` (depois de compactar, ou numa sessão nova), os
  degraus dispensados zeram e podem avisar de novo.
- O estado de "dispensado" fica no cliente por sessão (`localId`), em `localStorage`, para
  não voltar a cada recarga.
- No celular, a faixa não pode empurrar o campo de digitação para fora da tela (vide a
  correção do painel de pergunta no iOS).

**Textos** em pt-BR, en e es.

## Deixado para quem constrói

Nomes de componentes, onde exatamente no `ChatView` a faixa entra, se o tom é calculado numa
função pura compartilhada entre medidor e faixa (recomendado, com teste), e o controle de UI
dos limites no ⚙.
