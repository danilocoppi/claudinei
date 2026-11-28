# Cartões de aprovação no chat

## Por quê

Hoje toda sessão do Claude sobe com `--dangerously-skip-permissions`: nada pede
licença. Os modos do seletor de permissão ("default", "acceptEdits", "plan",
"auto") existem, mas um pedido que exige uma pessoa é **negado** com "O Claudinei
ainda não exibe este pedido" (`server/src/claude/session.ts:440`). O aviso da
engrenagem manda usar o terminal PTY para aprovar.

O Danilo quer que, **quando a sessão não estiver em bypass**, o agente peça
licença no próprio chat e ele responda ali, como já faz com as perguntas
(AskUserQuestion). A ideia veio do OpenMausBot, que tem cartões de "permitir uma
vez / nesta sessão / sempre / negar".

## Como funciona hoje

- **Subida.** `buildArgs` em `session.ts` sempre põe `--dangerously-skip-permissions`
  e `--permission-prompt-tool stdio`. O modo escolhido só é aplicado depois do
  `init`, via `set_permission_mode`. Pelo comentário no código (medido), nessa
  situação o Bash continua sem pedir: só chega ao host o que tem
  `requires_user_interaction` (AskUserQuestion e ExitPlanMode).
- **Pedidos.** `handleControlRequest` trata `can_use_tool`:
  - AskUserQuestion vira `this.pending` (uma por vez) e é exposta em
    `SessionInfo.pendingQuestion`. A web mostra o `QuestionPanel`.
  - Outro pedido com `requires_user_interaction` (na prática, ExitPlanMode) é negado.
  - O resto é permitido, espelhando o bypass.
- **Limpeza da pendência.** A pergunta pendente some no `control_cancel_request`
  da CLI, no `result` e quando a CLI morre.
- **Troca de modo.** `PATCH /api/sessions/:localId/options` → `manager.setSessionOptions`
  → `session.setPermissionMode` (recusado com a sessão em `working`), persistido
  em `sessions.permission_mode`. O padrão de sessão nova é `bypassPermissions`.
- **Modos da CLI.** Na CLI 2.1.332 os modos são `acceptEdits`, `auto`,
  `bypassPermissions`, `manual`, `dontAsk` e `plan`. O antigo `default` virou
  `manual`. O Claudinei ainda usa `'default'` nos tipos (`session.ts:16`,
  `routes/sessions.ts:17`, `web/src/types.ts:6`).
- **O protocolo.** O `can_use_tool` traz `tool_name`, `input`, `tool_use_id`,
  `permission_suggestions` (regras prontas que a CLI propõe), `blocked_path`,
  `decision_reason` e `mcp_server`. A resposta `allow` aceita `updatedInput` e
  `updatedPermissions`: as regras a aplicar, cada uma com o seu destino, como
  sessão ou `localSettings`. A resposta `deny` aceita `message`.

## Decisões do Danilo

- **Só fora do bypass.** Uma sessão em `bypassPermissions` continua exatamente
  como hoje: sobe com `--dangerously-skip-permissions` e nada pergunta.
- **Codex fica de fora.** Ele roda fixo em `approvalPolicy: 'never'` (nunca
  perguntar), então nada muda nele. Kimi e OpenCode também ficam como estão.
- **O cartão espera até um prazo e então nega**, com uma mensagem que o agente
  lê para seguir sem aquilo. Nunca aprova por esgotar o tempo.
- **"Sempre" usa as regras da própria CLI (abordagem A).** O botão aceita a regra
  que a CLI sugeriu, e a CLI a grava no `.claude/settings.local.json` do projeto.
  Vale também no terminal PTY e no `claude` rodado à mão, e se revoga pelo
  `/permissions` da CLI ou editando o arquivo.

## Abordagens

1. **Regras da própria CLI (escolhida).** A resposta ao `can_use_tool` devolve as
   `permission_suggestions` com o destino trocado: sessão para "nesta sessão",
   `localSettings` para "sempre neste projeto". Não há cadastro no Claudinei.
   Contra: o alcance é o que a CLI sugere (muitas vezes um prefixo, como
   `Bash(npm test:*)`), e não o comando exato.
2. **Lista própria do Claudinei.** Comando exato + pasta, guardado no banco, com
   uma tela de revogar, como faz o OpenMausBot. Só valeria dentro do Claudinei e
   duplicaria um mecanismo que a CLI já tem. Descartada.
3. **Servidor MCP intermediário com socket** (o jeito do OpenMausBot de receber
   o pedido). O canal `stdio`, que já usamos para as perguntas, faz o mesmo
   trabalho. Descartada.

## Desenho

### Subida e troca de modo (servidor)

- **Subida por modo.** `buildArgs` passa a depender do modo:
  - `bypassPermissions`, ou modo nenhum: tudo como hoje, com
    `--dangerously-skip-permissions`.
  - Qualquer outro modo: sem `--dangerously-skip-permissions`; no lugar dele,
    `--allow-dangerously-skip-permissions` e `--permission-mode <modo da CLI>`.
    O `--allow-…` deixa voltar ao bypass depois sem reiniciar. O
    `--permission-prompt-tool stdio` continua nos dois casos.
- **`default` continua `default`.** Medido na CLI 2.1.332: `--permission-mode
  default` é aceito, e o `init` informa `default`. Não há mapeamento para `manual`.
- **Troca de modo com a sessão viva.**
  - Uma sessão que subiu fora do bypass e vai para outro modo (bypass incluído)
    troca com `set_permission_mode`, como hoje.
  - Uma sessão que subiu com `--dangerously-skip-permissions` e vai para um modo
    que pergunta precisa ser **reaberta** com `--resume` no modo novo, porque a
    troca em processo não passa a perguntar (medido).
  - A reabertura acontece na hora da troca. A sessão está parada, porque a troca
    já é recusada em `working`.
  - **Escolha do Claude:** a reabertura mataria os processos em segundo plano
    (dev servers com `run_in_background`, subagentes), que seguem vivos com a
    sessão em `idle`. Por isso, essa troca específica é **recusada** enquanto
    houver tarefas em segundo plano, com uma mensagem que diz por quê: "pare os
    processos em segundo plano ou espere que terminem". As outras trocas não mudam.
- **As ferramentas do próprio Claudinei não pedem licença (escolha do Claude).**
  Fora do bypass, a sessão sobe com `--allowedTools mcp__hermes`. Sem isso, cada
  `update_progress` (obrigatório pelas instruções), `dispatch_task` e `browser_*`
  viraria um cartão, e as tarefas sem ninguém olhando morreriam no prazo.
- **Terminal PTY (escolha do Claude).** `claude-engine.ts` deixa de abrir a TUI
  sempre com `--dangerously-skip-permissions`: fora do bypass, ela abre com
  `--permission-mode <modo da CLI>`, e quem pergunta é a própria TUI. Assim, o
  modo da engrenagem vale nos dois lugares.
- **Sessões laterais (`/side`, `/btw`) não mudam (escolha do Claude).** Elas já
  sobem em plano e só leitura, sem o bypass e sem `permissionMode`. Continuam com
  o comportamento de hoje (o "permitir o resto").

### Pedidos pendentes (servidor)

- **Várias pendências.** A CLI pode pedir mais de uma licença ao mesmo tempo, por
  exemplo com ferramentas em paralelo. A sessão guarda uma **lista**
  `pendingPermissions`, separada da pergunta (`this.pending` continua só da
  AskUserQuestion).
- **Quais pedidos viram cartão.** Com a sessão fora do bypass, todo
  `can_use_tool` que não é AskUserQuestion vira cartão, tenha ou não
  `requires_user_interaction`. O "permitir o resto" de hoje continua só para as
  sessões em bypass.
- **O que cada pendência carrega:** `requestId`, `toolUseId`, `toolName`,
  `mcpServer`, `input`, `decisionReason`, `blockedPath`, `suggestions` (as
  `permission_suggestions` como vieram), `createdAt` e `expiresAt`.
- **Exposição.** `SessionInfo.pendingPermissions` (lista, mais antiga primeiro)
  vai no snapshot e no `session_status`, pelo mesmo canal da pergunta.
- **Prazo.** Cada pendência tem um temporizador. Ao vencer, a sessão nega com uma
  mensagem fixa para o modelo, algo como "Ninguém respondeu ao pedido de
  permissão em N minutos; siga sem esta ação e diga na resposta o que ficou
  faltando". O prazo vale para todos os turnos, inclusive os que o operador
  iniciou.
- **Limpeza.** A pendência some (e o temporizador é cancelado) quando:
  - a CLI manda `control_cancel_request` daquele `request_id`;
  - a CLI morre;
  - o operador para o turno. Nesse caso, a sessão nega cada pendência antes de
    interromper.
- **O `result` não limpa as pendências (escolha do Claude).** Um pedido pode vir
  de um subagente em segundo plano que sobrevive ao turno. Apagar a pendência sem
  responder deixaria a CLI travada. Ela fica até ser respondida, cancelada pela
  CLI ou vencer o prazo.
- **Estado.** Com pelo menos uma pendência, a sessão conta como "esperando você",
  como a pergunta pendente. Isso faz o rosto ficar amarelo de "sua vez", a
  bolinha ficar em `needs_attention`, o terminal sair dos assentados ou adiados
  e a notificação disparar.

### Resposta (servidor)

- **Canal.** Uma mensagem de WebSocket `answer_permission` com
  `{ localId, requestId, decision, message? }`, pelo mesmo canal e com a mesma
  checagem de acesso do `answer_question`. Decisões:
  - `once`: `allow` com o `input` original.
  - `session`: `allow` + `updatedPermissions` = as sugestões com destino de sessão.
  - `always`: `allow` + `updatedPermissions` = as sugestões com destino
    `localSettings` (o `.claude/settings.local.json` do projeto).
  - `deny`: `deny` com a `message` do operador, ou uma padrão ("O operador negou
    esta ação.").
- **Quais sugestões valem (escolha do Claude).** Só as de regra (`addRules`). As
  que trocam o modo (`setMode`) ou somam pastas (`addDirectories`) são ignoradas.
  Uma `setMode` gravada em `localSettings` viraria um `defaultMode` no arquivo do
  projeto e mudaria, sem aviso, o modo do terminal PTY e da CLI rodada à mão. Os
  botões aplicam **todas** as regras sugeridas, e a letra menor lista todas.
- **Validação.** `session` e `always` são recusados quando a pendência não tem
  sugestões de regra. Um `requestId` que não está pendente (vencido, cancelado, já
  respondido) volta um erro claro, e o front tira o cartão.
- **Quem pode responder:** quem pode mandar mensagem naquele terminal. É a mesma
  checagem de acesso da rota da pergunta.

### ExitPlanMode

- Deixa de ser negado: vira uma pendência como as outras, com o `input.plan` à
  mostra.
- Os botões mudam:
  - **"Aprovar o plano"** = `once`;
  - **"Continuar planejando"** = `deny` com o texto do operador, se houver.
- Depois de aprovado, a CLI sai do modo plano. A engrenagem passa a mostrar o
  modo que a CLI informar (o builder confere de onde vem esse modo novo, por
  exemplo `system/status`, e atualiza `permission_mode`).

### Web

- **`PermissionCard`**, no mesmo lugar e com o mesmo estilo do `QuestionPanel`
  (acima do campo, fora da lista de mensagens). Com várias pendências, os
  cartões se empilham, do mais antigo para o mais novo.
- **O corpo do cartão depende da ferramenta:**
  - **Bash:** o comando em bloco de código e a `description`, se houver.
  - **Edit, Write e MultiEdit:** o caminho do arquivo e o diff (`DiffView`).
  - **WebFetch e WebSearch:** a URL ou a busca.
  - **MCP:** servidor, ferramenta e o `input` em JSON recolhido.
  - **Qualquer outra:** nome e `input` em JSON.
  - **Em todos:** o `decisionReason`, quando vier.
- **Botões:**
  - "Permitir uma vez";
  - "Permitir nesta sessão";
  - "Sempre neste projeto", com o texto da regra em letra menor (por exemplo
    `Bash(npm test:*)`);
  - "Negar", com um campo opcional de motivo.

  Sem sugestões de regra, os dois do meio não aparecem.
- **Contagem regressiva** discreta: "nega sozinho em 12 min".
- **Notificação** do navegador ao chegar uma pendência nova, como `notifyQuestion`.
- **Campo de texto.** Enquanto houver cartão, o placeholder diz que o agente está
  esperando a sua licença. Digitar e enviar uma mensagem não responde ao cartão.
- **Engrenagem.** O aviso `session.permWarning` muda para algo como "Fora do
  bypass, o agente pede licença aqui no chat; sem resposta em N min, nega
  sozinho". O modo `default` ganha o rótulo "Perguntar".

### Configuração

- **`permissionTimeoutMinutes`** global, ajustável pelo admin, de 1 a 120, com
  padrão 15. Fica ao lado das outras configurações globais de sessão (o limite de
  auto-compactação). A sessão lê o valor quando cria cada pendência.

## Fora do escopo

- Pedidos do Codex, do Kimi e do OpenCode.
- Lista própria de regras no Claudinei, tela para revogar regras e log de
  auditoria das decisões.
- Aprovação automática por regra do Claudinei (classificar risco, liberar
  leituras). A única exceção são as ferramentas do próprio hermes, que sobem
  liberadas.
- Ocultação de segredos: é o item 3 do relatório, um projeto à parte.
- Responder cartões pelo celular de outro jeito que não seja a web.

## O que não pode acontecer

- Uma sessão em bypass passar a perguntar ou mudar de comportamento.
- O prazo vencido **aprovar** alguma coisa.
- Um pedido ficar sem resposta para sempre: a CLI travaria até Stop ou kill.
- Responder a um `request_id` errado, ou responder duas vezes ao mesmo.

## O que fica com o builder

- **Medir na CLI real** antes de codar, com uma sonda curta:
  - se, subindo fora do bypass, o Bash chega como `can_use_tool` e com que campos;
  - o formato exato das `permission_suggestions` e do destino de sessão;
  - se `default` ainda é aceito;
  - de onde vem o modo novo depois do ExitPlanMode.
- O texto final das mensagens de negar e de prazo vencido, nos três idiomas.
- Ampliar o `fake-claude.mjs` com pedidos comuns (Bash com sugestões, Edit) e
  pedidos em paralelo, e os testes de: decisões, prazo, cancelamento pela CLI,
  `result` com pendência, morte da CLI, e uma sessão em bypass que continua igual.
