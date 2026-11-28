# Cartões de aprovação — plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para executar este plano tarefa por tarefa. Os passos usam caixas (`- [ ]`) para acompanhamento.

**Objetivo:** fora do bypass, a sessão do Claude pede licença no chat por cartões (uma vez / nesta sessão / sempre neste projeto / negar), com prazo que nega sozinho.

**Arquitetura:** a CLI já entrega os pedidos pelo canal `stdio` (`can_use_tool`), o mesmo da AskUserQuestion. A sessão passa a subir sem `--dangerously-skip-permissions` quando o modo pergunta, guarda os pedidos numa lista com temporizador, e o manager publica a lista no `SessionInfo`. A web desenha um cartão por pedido e responde pelo WebSocket, como já faz com a pergunta. "Sempre" devolve à CLI as regras que ela mesma sugeriu, no destino `localSettings`.

**Tecnologias:** Node 24 + TypeScript (Fastify, better-sqlite3, vitest) no `server/`; React 19 + zustand + vitest/testing-library no `web/`.

**Design:** `docs/superpowers/specs/2026-11-28-cartoes-de-aprovacao-design.md`

## Medido na CLI real (2.1.332) antes do plano

- Com `--allow-dangerously-skip-permissions --permission-mode default` (sem `--dangerously-skip-permissions`), o Bash chega assim. **Não** traz `requires_user_interaction`:
  ```json
  {"subtype":"can_use_tool","tool_name":"Bash","display_name":"Bash",
   "input":{"command":"echo probe-ok > probe.txt","description":"Write probe-ok to probe.txt"},
   "description":"Write probe-ok to probe.txt",
   "permission_suggestions":[
     {"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"echo probe-ok *"}],"behavior":"allow","destination":"localSettings"},
     {"type":"addDirectories","directories":["/tmp/x"],"destination":"session"}],
   "blocked_path":"/tmp/x/probe.txt","tool_use_id":"toolu_…"}
  ```
- `allow` + `updatedPermissions` com a sugestão `addRules` e `destination:"session"`: o comando roda e **nada** é gravado. Com `destination:"localSettings"`: a CLI grava `{"permissions":{"allow":["Bash(echo probe-ok *)"]}}` em `<projeto>/.claude/settings.local.json`.
- `--permission-mode default` é aceito, e o `init` informa `permissionMode: "default"`. **Não é preciso mapear para `manual`** (isto corrige o design: o Claudinei continua mandando `default`).
- ExitPlanMode chega com `requires_user_interaction: true` e `input: { plan, planFilePath }`. Depois do `allow`, a CLI emite `{"type":"system","subtype":"status","status":null,"permissionMode":"default"}`.

## Restrições gerais

- Uma sessão em `bypassPermissions` (ou sem modo, como as laterais `/side` e `/btw`) se comporta **exatamente** como hoje: `--dangerously-skip-permissions`, ExitPlanMode negado com "ainda não exibe", o resto permitido.
- Codex, Kimi e OpenCode não mudam.
- O prazo vencido **nunca** aprova: sempre nega.
- Prazo: configuração global `permissionTimeoutMinutes`, inteiro de 1 a 120, padrão **15**, só o admin altera.
- "Nesta sessão" e "sempre" só usam sugestões `type: "addRules"`. `setMode` e `addDirectories` são ignoradas.
- Fora do bypass, a sessão sobe com `--allowedTools mcp__hermes`.
- Textos de interface nos três idiomas (`web/src/i18n/pt-BR.ts`, `en.ts`, `es.ts`). As mensagens para o modelo ficam em português, como as que já existem em `session.ts`.
- **Sem commits.** O Danilo só quer commit quando pedir. No fim de cada tarefa o passo é rodar os testes, não commitar.
- Não reiniciar o serviço `claudinei` sem confirmação explícita do Danilo (AGENTS.md).

## Pontos de atenção na revisão

1. **Dois cartões abertos ao mesmo tempo:** responder a um não pode responder nem tirar o outro. O teste fica na Tarefa 2.
2. **Resposta que chega depois do prazo** (ou depois de a CLI cancelar): erro claro, nenhuma segunda resposta à CLI, e o cartão some. Teste na Tarefa 2.
3. **Sessão em bypass recebendo um `can_use_tool` comum:** continua permitido na hora, sem cartão. Teste na Tarefa 2.
4. **Trocar de bypass para "Perguntar" com processo em segundo plano vivo:** recusado, e a sessão não é reaberta. Teste na Tarefa 3.
5. **Parar o turno com cartões abertos:** cada pedido recebe um único `deny`, mesmo que a CLI mande `control_cancel_request` logo depois. Teste na Tarefa 2.

---

### Tarefa 1: subida por modo (argv do Claude e do terminal PTY)

**Arquivos:**
- Modificar: `server/src/claude/session.ts` (`buildClaudeArgs`, a chamada em `start()` e a aplicação do modo no `init`, por volta da linha 298)
- Modificar: `server/src/engine/claude-engine.ts:76-83` (`terminalCommand`)
- Modificar: `server/src/engine/types.ts:176` (assinatura de `terminalCommand`)
- Modificar: `server/src/claude/manager.ts:1303` (passar o modo ao `terminalCommand`)
- Testar: `server/test/session-control.test.ts` (bloco `describe('buildClaudeArgs')`) e `server/test/claude-engine*.test.ts` (o que já testa `terminalCommand`; se não houver, criar `server/test/claude-terminal-command.test.ts`)

**Interfaces:**
- Produz: `export function asksPermission(mode?: PermissionMode | string | null): boolean`, em `session.ts`. É `true` só quando o modo existe e é diferente de `'bypassPermissions'`.
- Produz: `buildClaudeArgs(opts)` passa a aceitar `permissionMode?: PermissionMode`.
- Produz: `terminalCommand(opts: { resumeSessionId?: string | null; projectPath: string; bin?: string; permissionMode?: string | null })`.

- [ ] **Passo 1: escrever os testes que falham** (troca o teste "sempre usa --dangerously-skip-permissions e nunca --permission-mode")

```ts
it('em bypass (ou sem modo) sobe com --dangerously-skip-permissions e sem --permission-mode', () => {
  for (const permissionMode of [undefined, 'bypassPermissions'] as const) {
    const a = buildClaudeArgs({ permissionMode })
    expect(a).toContain('--dangerously-skip-permissions')
    expect(a).not.toContain('--permission-mode')
    expect(a).not.toContain('--allow-dangerously-skip-permissions')
  }
})
it('fora do bypass sobe perguntando: --allow-dangerously-skip-permissions + --permission-mode <modo>', () => {
  const a = buildClaudeArgs({ permissionMode: 'default' })
  expect(a).not.toContain('--dangerously-skip-permissions')
  expect(a).toContain('--allow-dangerously-skip-permissions')
  expect(a[a.indexOf('--permission-mode') + 1]).toBe('default')
  expect(a).toContain('--permission-prompt-tool')
})
it('fora do bypass, com hermes, libera as ferramentas do hermes', () => {
  const a = buildClaudeArgs({ permissionMode: 'acceptEdits', hermes: HERMES })
  expect(a[a.indexOf('--allowedTools') + 1]).toBe('mcp__hermes')
})
it('em bypass não passa --allowedTools', () => {
  expect(buildClaudeArgs({ permissionMode: 'bypassPermissions', hermes: HERMES })).not.toContain('--allowedTools')
})
```

(`HERMES` é um `HermesOptions` mínimo: `{ command: 'node', args: ['h.js'], apiUrl: 'http://x', projectId: 1 }`.)

Para o terminal:

```ts
expect(claudeEngine.terminalCommand({ projectPath: '/p', permissionMode: 'default' }).args).toEqual(['--permission-mode', 'default'])
expect(claudeEngine.terminalCommand({ projectPath: '/p', resumeSessionId: 'abc', permissionMode: 'plan' }).args).toEqual(['--resume', 'abc', '--permission-mode', 'plan'])
expect(claudeEngine.terminalCommand({ projectPath: '/p', permissionMode: 'bypassPermissions' }).args).toEqual(['--dangerously-skip-permissions'])
expect(claudeEngine.terminalCommand({ projectPath: '/p' }).args).toEqual(['--dangerously-skip-permissions'])
```

- [ ] **Passo 2: rodar e ver falhar**

Rodar: `cd server && npx vitest run test/session-control.test.ts -t buildClaudeArgs`
Esperado: FAIL nos testes novos.

- [ ] **Passo 3: implementar**
  - `asksPermission` em `session.ts`.
  - Em `buildClaudeArgs`, o `'--dangerously-skip-permissions'` fixo vira condicional:
    - em bypass, como hoje;
    - fora dele, `'--allow-dangerously-skip-permissions', '--permission-mode', mode`, mais `'--allowedTools', 'mcp__hermes'` quando houver `hermes`.
  - `start()` passa `permissionMode: this.opts.permissionMode`.
  - No `init`, o `setPermissionMode(desired)` só roda quando a sessão **não** subiu com o modo no argv (`extraArgsOverride` presente, como nos testes com o fake). Com o modo no argv, a chamada é redundante.
  - Atualizar o comentário acima de `--permission-prompt-tool`: ele hoje diz que "só chega ao host o que tem requires_user_interaction", o que deixa de valer fora do bypass.
  - `terminalCommand` segue o mesmo critério, sem `--allowedTools`, porque o PTY não carrega o hermes. Os outros motores aceitam o campo novo e o ignoram.
  - O manager, na linha 1303, passa `permissionMode: row.permission_mode`.

- [ ] **Passo 4: rodar e ver passar**

Rodar: `cd server && npx vitest run test/session-control.test.ts test/claude-terminal-command.test.ts && npx tsc --noEmit -p .`
Esperado: PASS e o tsc sem erros.

---

### Tarefa 2: pendências de permissão na sessão

**Arquivos:**
- Modificar: `server/src/claude/session.ts` (tipos, `handleControlRequest`, `control_cancel_request`, `close`, `interrupt`, rastreio do `system/status`)
- Modificar: `server/test/fake-claude.mjs` (gatilhos novos e mais de um pedido aberto)
- Testar: `server/test/permission-cards.test.ts` (novo, nível sessão)

**Interfaces:**
- Consome: `asksPermission` (Tarefa 1).
- Produz, em `session.ts`:
  ```ts
  export type PermissionDecision = 'once' | 'session' | 'always' | 'deny'
  export interface PermissionRule { toolName: string; ruleContent?: string }
  export interface PendingPermission {
    requestId: string; toolUseId: string; toolName: string; mcpServer?: string
    input: Record<string, unknown>; description?: string; decisionReason?: string; blockedPath?: string
    rules: PermissionRule[]   // achatado de todas as sugestões addRules; [] = sem "sessão"/"sempre"
    createdAt: number; expiresAt: number  // epoch ms
  }
  ```
  - `SessionOptions.permissionTimeoutMs?: () => number`. É lida a cada pedido novo; o padrão é `15 * 60_000`.
  - `get pendingPermissions(): PendingPermission[]`: em ordem de chegada; uma cópia nova a cada leitura.
  - `get spawnedInBypass(): boolean`: `!asksPermission(modo)`, com o modo capturado em `start()`. É o modo de subida, não o atual, e não depende de ler o argv: as sessões de teste com o fake (`extraArgsOverride`) se comportam como as reais.
  - `answerPermission(requestId: string, decision: PermissionDecision, message?: string): void`. Lança `Error('pedido de permissão não está pendente')` quando o `requestId` não está na lista, e `Error('este pedido não tem regra para lembrar')` para `session`/`always` sem regras.
  - Evento `'permissionMode'` com `(mode: string)`, emitido quando o `system/status` traz um `permissionMode` diferente do atual.

- [ ] **Passo 1: ampliar o fake**

O fake guarda os pedidos abertos num `Map` por `request_id`, em vez do `pendingQuestion` único. Um `control_response` fecha o pedido dele: `allow` → `tool_result` "ok" e o texto `eco: permitido <tool> <json de updatedPermissions ou ->`; `deny` → `tool_result` is_error e `eco: negado <message>`. O `result` do turno só sai quando o último pedido aberto é respondido.

Gatilhos novos:
- `pede-bash`: um can_use_tool de Bash no formato medido acima (`request_id` `p-req-1`, `tool_use_id` `toolu_p_1`, com uma sugestão `addRules` e uma `addDirectories`).
- `pede-sem-regra`: um Bash sem `permission_suggestions` (`p-req-9`).
- `pede-dois`: dois can_use_tool seguidos (`p-req-1` Bash e `p-req-2` Edit com `{file_path, old_string, new_string}`) antes de qualquer resposta.
- `pede-plano`: ExitPlanMode com `requires_user_interaction: true` e `input: { plan: '# plano\n- passo' }`. Depois do `allow`, emite `system/status` com `permissionMode: "default"`.
- Interrupt com pedido aberto: o fake manda `control_cancel_request` de cada pedido aberto **depois** de receber o `deny` dele (para provar que não sai resposta dupla).

O `pedido-comum` e o `pedido-interativo` continuam como estão.

- [ ] **Passo 2: escrever os testes que falham.** Use o helper `start({ permissionMode })`, no mesmo estilo do `session-control.test.ts`, com o fake via `extraArgsOverride`. Os nomes e as asserções:

```ts
describe('cartões de permissão (sessão fora do bypass)', () => {
  it('Bash vira pendência com regras achatadas e prazo; o turno segue working', async () => {
    const s = start({ permissionMode: 'default', permissionTimeoutMs: () => 60_000 })
    await idle(s); s.send('pede-bash')
    await waitUntil(() => s.pendingPermissions.length === 1)
    const p = s.pendingPermissions[0]
    expect(p).toMatchObject({ requestId: 'p-req-1', toolName: 'Bash', rules: [{ toolName: 'Bash', ruleContent: 'echo probe-ok *' }] })
    expect(p.expiresAt - p.createdAt).toBe(60_000)
    expect(s.status).toBe('working')
  })
  it('once: allow com o input original e sem updatedPermissions', /* eco: 'eco: permitido Bash -' */)
  it('session: updatedPermissions = só as addRules, destino session', /* eco contém '"destination":"session"' e NÃO contém 'addDirectories' */)
  it('always: updatedPermissions = só as addRules, destino localSettings', /* eco contém '"destination":"localSettings"' */)
  it('deny com motivo: o modelo lê "O operador negou esta ação: <motivo>"', /* eco: 'eco: negado O operador negou esta ação: não mexa aí' */)
  it('deny sem motivo usa "O operador negou esta ação."')
  it('session/always sem regras lança "este pedido não tem regra para lembrar" e a pendência fica', /* pede-sem-regra */)
  it('dois pedidos abertos: responder p-req-2 não tira p-req-1', async () => { /* pede-dois; answerPermission('p-req-2','once'); só p-req-1 sobra */ })
  it('prazo vencido nega com a mensagem do prazo e tira o cartão', async () => {
    // permissionTimeoutMs: () => 50 → eco 'eco: negado Ninguém respondeu ao pedido de permissão em 1 min; siga sem esta ação e diga na resposta o que ficou faltando.'
    // (o "1 min" é Math.max(1, Math.round(ms/60000)))
  })
  it('responder depois do prazo lança "pedido de permissão não está pendente" e não escreve nada na CLI')
  it('control_cancel_request da CLI tira só aquele pedido e cancela o temporizador')
  it('o result do turno NÃO limpa as pendências')
  it('morte da CLI limpa as pendências e os temporizadores')
  it('interrupt nega cada pendência uma única vez antes de interromper; o cancel posterior da CLI não gera 2ª resposta')
  it('ExitPlanMode vira pendência com input.plan; allow emite permissionMode "default"', async () => { /* pede-plano */ })
  it('ExitPlanMode deny sem texto manda "O operador quer continuar planejando."')
})
describe('sessão em bypass não muda', () => {
  it('pedido comum segue permitido na hora, sem pendência', /* permissionMode bypassPermissions + 'pedido-comum' → 'eco: permitido', pendingPermissions [] */)
  it('ExitPlanMode segue negado com "ainda não exibe este pedido"', /* 'pedido-interativo' */)
})
```

Os testes atuais em `session-control.test.ts`, "pedido interativo de OUTRA tool é negado" e "pedido sem interação é permitido", passam a fixar `permissionMode: 'bypassPermissions'` e continuam valendo.

- [ ] **Passo 3: rodar e ver falhar**

Rodar: `cd server && npx vitest run test/permission-cards.test.ts`
Esperado: FAIL (`pendingPermissions` não existe).

- [ ] **Passo 4: implementar em `session.ts`**
  - **Roteamento em `handleControlRequest`:**
    - AskUserQuestion: como hoje.
    - Sessão perguntando (`asksPermission(this.opts.permissionMode)` e `!this.spawnedInBypass`): qualquer outro `can_use_tool` vira `PendingPermission`, com o temporizador de `permissionTimeoutMs()`.
    - Sessão em bypass: o código atual, intocado.
  - **Respostas para a CLI:**
    - `once` → `{ behavior: 'allow', updatedInput: input }`.
    - `session` e `always` → o mesmo, mais `updatedPermissions`: as sugestões originais com `type === 'addRules'`, cada uma com `destination` trocado para `'session'` ou `'localSettings'`.
    - `deny` → `{ behavior: 'deny', message }`.
  - **Mensagens fixas para o modelo:**
    - `'O operador negou esta ação.'`
    - `` `O operador negou esta ação: ${motivo}` ``
    - `'O operador quer continuar planejando.'` (ExitPlanMode sem texto)
    - `` `Ninguém respondeu ao pedido de permissão em ${min} min; siga sem esta ação e diga na resposta o que ficou faltando.` ``
  - **Toda saída de um item** (resposta, prazo, cancel, interrupt) tira o item da lista, cancela o temporizador e emite `'status'`. Um item só é respondido uma vez.
  - **`close`:** limpa a lista e os temporizadores.
  - **`interrupt()`:** antes do controle `interrupt`, nega cada pendência com `'O operador parou o turno.'`.
  - **`system/status` com `permissionMode`:** atualiza `this.opts.permissionMode` e emite `'permissionMode'` quando mudou.

- [ ] **Passo 5: rodar e ver passar**

Rodar: `cd server && npx vitest run test/permission-cards.test.ts test/session-control.test.ts test/ask-user-question.test.ts && npx tsc --noEmit -p .`
Esperado: PASS.

---

### Tarefa 3: manager, WebSocket, troca de modo e prazo global

**Arquivos:**
- Modificar: `server/src/engine/types.ts` (`EngineSession`, `EngineSessionOptions`)
- Modificar: `server/src/engine/claude-engine.ts` (`createSession` repassa `permissionTimeoutMs`)
- Modificar: `server/src/claude/manager.ts` (`SessionInfo`, `statusMsg`, `infoOf`/`list`, `wire`, `setSessionOptions`, `answerPermission`, deps)
- Modificar: `server/src/triage/wake.ts` (`WakeReason` ganha `'permission'`)
- Modificar: `server/src/routes/ws.ts` (mensagem `answer_permission`)
- Modificar: `server/src/routes/sessions.ts` (rotas do prazo) e `server/src/index.ts` (deps do manager)
- Testar: `server/test/permission-cards-manager.test.ts` (novo) e `server/test/ws*.test.ts` (o arquivo que já testa `answer_question`)

**Interfaces:**
- Consome: `PendingPermission`, `PermissionDecision`, `answerPermission`, `pendingPermissions`, `spawnedInBypass` e o evento `'permissionMode'` (Tarefa 2).
- Produz:
  - `SessionInfo.pendingPermissions?: PendingPermission[]`, no snapshot e no `session_status`; ausente quando vazia.
  - `manager.answerPermission(localId: string, requestId: string, decision: PermissionDecision, message?: string): void`, que lança `UserError('engine_no_permissions', …)` em motor sem suporte.
  - WebSocket: `{ type: 'answer_permission', localId, requestId, decision, message? }`, com a mesma checagem de acesso por projeto das outras mensagens.
  - `GET /api/permission-timeout` → `{ minutes }`; `PUT /api/permission-timeout` com `{ minutes }`, só admin, inteiro de 1 a 120 (400 fora disso). A chave em `settings` é `permissionTimeoutMinutes`, com padrão 15.
  - `deps.permissionTimeoutMin?: () => number` no manager, repassado a cada sessão como `permissionTimeoutMs: () => deps.permissionTimeoutMin() * 60_000`.

- [ ] **Passo 1: escrever os testes que falham**

```ts
it('a pendência chega no session_status e no list(); some quando respondida', /* pede-bash; statusesOf(...).at(-1).pendingPermissions[0].requestId === 'p-req-1'; answerPermission → último status sem o campo */)
it('a 1ª pendência acorda a triagem com motivo "permission"', /* onNeedsOperator chamado com (project.id, 'permission') uma vez para dois pedidos seguidos */)
it('permissionMode vindo da CLI é gravado no banco e publicado', /* pede-plano + once → row.permission_mode === 'default' e status com permissionMode 'default' */)
it('trocar de bypass para "default" com sessão parada reabre a sessão com --resume e o modo novo', /* sessionFactory espia as opts: 2ª criação com permissionMode 'default' e resumeSessionId = engineSessionId */)
it('trocar de bypass para "default" com tarefa em segundo plano é recusado (session_has_background) e não reabre', /* fake 'com-bg' até idle com task aberta; setSessionOptions rejeita; factory chamada 1 vez */)
it('trocar entre modos que perguntam não reabre (set_permission_mode)')
it('PUT /api/permission-timeout: admin 1..120; 0, 121 e 2.5 → 400; não admin → 403; GET padrão 15')
it('ws answer_permission de usuário sem acesso ao projeto → forbidden')
```

- [ ] **Passo 2: rodar e ver falhar**

Rodar: `cd server && npx vitest run test/permission-cards-manager.test.ts`
Esperado: FAIL.

- [ ] **Passo 3: implementar**
  - `EngineSession` ganha `readonly pendingPermissions?`, `readonly spawnedInBypass?` e `answerPermission?`. `EngineSessionOptions` ganha `permissionTimeoutMs?: () => number`.
  - O `statusMsg` e o `infoOf` repassam `pendingPermissions` (vazio → `undefined`).
  - No `wire`:
    - um `hadPermission` por `localId`, como o `hadQuestion`, que dispara `onNeedsOperator(projectId, 'permission')` na transição para "tem pendência";
    - o `session.on('permissionMode')` grava `permission_mode` e publica o `statusMsg`.
  - **`setSessionOptions`.** Quando `opts.permissionMode` pede licença e a sessão viva tem `spawnedInBypass`:
    - se `backgroundTasks.length > 0`, lança `UserError('session_has_background', 'pare os processos em segundo plano ou espere que terminem para passar a pedir licença')`;
    - senão, grava o modo e chama `relaunch(localId, { resumeSessionId: session.sessionId ?? null, holdEngineId: true })`, sem chamar `setPermissionMode`.

    Os demais casos seguem como hoje.
  - `ws.ts` valida `decision` em `{'once','session','always','deny'}`, `requestId` string e `message` string opcional de até 2000 caracteres. Os erros voltam pelo mesmo canal `error` das outras mensagens.

- [ ] **Passo 4: rodar e ver passar**

Rodar: `cd server && npx vitest run && npx tsc --noEmit -p .`
Esperado: a suíte inteira passa. Os testes de tempo (`history-search`, `hermes-mode`) podem falhar sob carga; se falharem, rode-os isolados para confirmar que é só carga.

---

### Tarefa 4: web — estado, "esperando você" e notificação

**Arquivos:**
- Modificar: `web/src/types.ts` (`PendingPermission`, `PermissionRule`, `PermissionDecision` e `SessionInfo.pendingPermissions?`)
- Modificar: `web/src/store.ts:761` e `:805` (copiar o campo **sem** cair no valor anterior; notificar quando surge uma pendência nova)
- Modificar: `web/src/engineSession.ts` (`isWaitingForYou`, `displayStatusKey` → `'permission'`, `dotClassOf`)
- Modificar: `web/src/components/AgentFace.tsx:27` (pendência = `'attention'`)
- Modificar: `web/src/notifications.ts` (`notifyPermission(projectName)` com bipe e texto `notify.permission`)
- Modificar: i18n (`notify.permission`, o rótulo de status `permission`)
- Testar: `web/src/test/permission-store.test.ts` (novo) e os testes existentes de `engineSession` / `question-waiting`

**Interfaces:**
- Consome: a forma de `PendingPermission` (Tarefa 2), espelhada em `web/src/types.ts`.
- Produz: `notifyPermission(projectName: string): void`; `displayStatusKey` pode devolver `'permission'`.

- [ ] **Passo 1: escrever os testes que falham**
  - `isWaitingForYou({ status: 'working', pendingPermissions: [p] })` → `true`;
  - `displayStatusKey(...)` → `'permission'`;
  - `dotClassOf(...)` → `'status-dot status-needs_attention'`;
  - `faceStateOf(...)` → `'attention'`;
  - store: um `session_status` sem `pendingPermissions` zera o campo, mesmo que houvesse antes;
  - store: `notifyPermission` é chamado só quando aparece um `requestId` que não estava na lista.

- [ ] **Passo 2: rodar e ver falhar**

Rodar: `cd web && npx vitest run src/test/permission-store.test.ts`
Esperado: FAIL.

- [ ] **Passo 3: implementar** os itens acima. Texto `notify.permission`: pt-BR `'O agente pede sua licença para continuar'`, en `'The agent needs your permission to continue'`, es `'El agente pide tu permiso para continuar'`. O rótulo de status `permission` é pt-BR `'pedindo licença'`, en `'asking permission'`, es `'pidiendo permiso'`.

- [ ] **Passo 4: rodar e ver passar**

Rodar: `cd web && npx vitest run && npx tsc --noEmit -p .`
Esperado: PASS.

---

### Tarefa 5: web — o `PermissionCard`

**Arquivos:**
- Criar: `web/src/components/PermissionCard.tsx`
- Modificar: `web/src/components/ChatView.tsx:670` (desenhar os cartões, mais antigo primeiro, junto do `QuestionPanel`, fora de `in_terminal`)
- Modificar: `web/src/components/ChatInput.tsx:615` (placeholder `chat.placeholderPermission` com pendência)
- Modificar: `web/src/styles.css` (só tokens, como exige o teste `theme-tokens`) e i18n
- Testar: `web/src/test/permission-card.test.tsx` (novo)

**Interfaces:**
- Consome: `PendingPermission` (Tarefa 4) e a mensagem WS `answer_permission` (Tarefa 3).
- Produz: `export function PermissionCard({ localId, pending, now }: { localId: string; pending: PendingPermission; now?: () => number })`. O `now` existe para testar a contagem.

- [ ] **Passo 1: escrever os testes que falham** (com o `WsContext` falso, como em `question-panel.test.tsx`)
  - **Bash:** mostra `input.command` num bloco de código e `description`.
  - **Edit:** mostra `file_path` e o `DiffView` de `old_string` → `new_string`.
  - **Write:** mostra `file_path` e o conteúdo.
  - **WebFetch e WebSearch:** mostram `url` / `query`.
  - **MCP** (`mcpServer`) e **ferramenta desconhecida:** nome e o JSON do `input`, recolhido num `<details>`.
  - **`decisionReason`:** aparece quando existe.
  - **Botões com regras:**
    - "Permitir uma vez" envia `{ type: 'answer_permission', localId, requestId, decision: 'once' }`;
    - "Permitir nesta sessão" → `'session'`;
    - "Sempre neste projeto" → `'always'`, com a letra menor `Bash(echo probe-ok *)`, montada como `` `${toolName}(${ruleContent})` `` ou só `toolName` sem `ruleContent`.
  - **Botões sem regras:** os de sessão e sempre **não** aparecem.
  - **Negar:** o primeiro clique abre um campo de motivo, e "Confirmar" envia `decision: 'deny'` com `message` (campo vazio → sem `message`).
  - **ExitPlanMode:** o plano renderizado em markdown, e os botões "Aprovar o plano" (`once`) e "Continuar planejando" (`deny`, com o texto opcional).
  - **Contagem:** com `expiresAt - now() = 12 * 60_000` mostra "nega sozinho em 12 min"; abaixo de 1 min, "nega sozinho em menos de 1 min". Atualiza a cada 30 s com `setInterval` (limpo no unmount), **nunca** por quadro.
  - **Depois de clicar:** os botões ficam desabilitados até o `session_status` seguinte tirar o cartão.

- [ ] **Passo 2: rodar e ver falhar**

Rodar: `cd web && npx vitest run src/test/permission-card.test.tsx`
Esperado: FAIL.

- [ ] **Passo 3: implementar.** Reaproveitar o markdown que o chat já usa para o plano e o `DiffView` para o Edit. O visual segue o do `QuestionPanel`, sem animação e sem `backdrop-filter`. Textos (pt-BR / en / es):
  - `perm.once`: Permitir uma vez / Allow once / Permitir una vez
  - `perm.session`: Permitir nesta sessão / Allow for this session / Permitir en esta sesión
  - `perm.always`: Sempre neste projeto / Always in this project / Siempre en este proyecto
  - `perm.deny`: Negar / Deny / Denegar
  - `perm.denyReason`: Motivo (opcional) / Reason (optional) / Motivo (opcional)
  - `perm.confirm`: Confirmar / Confirm / Confirmar
  - `perm.approvePlan`: Aprovar o plano / Approve the plan / Aprobar el plan
  - `perm.keepPlanning`: Continuar planejando / Keep planning / Seguir planificando
  - `perm.expiresIn`: nega sozinho em {{n}} min / auto-denies in {{n}} min / se deniega solo en {{n}} min
  - `perm.expiresSoon`: nega sozinho em menos de 1 min / auto-denies in under 1 min / se deniega solo en menos de 1 min
  - `perm.title`: O agente pede licença / The agent asks permission / El agente pide permiso
  - `chat.placeholderPermission`: O agente está esperando a sua licença acima / The agent is waiting for your permission above / El agente espera tu permiso arriba

- [ ] **Passo 4: rodar e ver passar**

Rodar: `cd web && npx vitest run && npx tsc --noEmit -p .`
Esperado: PASS.

---

### Tarefa 6: web — engrenagem (aviso, rótulo e prazo)

**Arquivos:**
- Modificar: `web/src/components/SessionControls.tsx` (o aviso `permWarning`, o rótulo do modo `default`, o campo do prazo para o admin junto do auto-compact, e o erro `session_has_background` legível)
- Modificar: `web/src/api.ts` (`fetchPermissionTimeout`, `putPermissionTimeout`, ao lado de `fetchAutoCompact`)
- Modificar: i18n
- Testar: `web/src/test/session-controls.test.tsx`

**Interfaces:**
- Consome: `GET`/`PUT /api/permission-timeout` (Tarefa 3).
- Produz: `fetchPermissionTimeout(): Promise<{ minutes: number }>` e `putPermissionTimeout(minutes: number): Promise<{ minutes: number }>`.

- [ ] **Passo 1: escrever os testes que falham**
  - Fora do bypass, o aviso diz o novo texto com o prazo atual: "Fora do bypass, o agente pede licença aqui no chat; sem resposta em 15 min, nega sozinho."
  - O modo `default` aparece como "Perguntar" (en "Ask", es "Preguntar"). A chave `manual` do i18n passa a esse texto.
  - Para o admin aparece o campo do prazo, e salvar chama `putPermissionTimeout(30)`. Para não admin o campo não aparece.
  - Se a troca de modo for recusada com `session_has_background`, a engrenagem mostra a mensagem do servidor e o modo selecionado volta ao anterior.

- [ ] **Passo 2: rodar e ver falhar**

Rodar: `cd web && npx vitest run src/test/session-controls.test.tsx`
Esperado: FAIL.

- [ ] **Passo 3: implementar.** `permWarning` passa a ter interpolação: pt-BR `'Fora do bypass, o agente pede licença aqui no chat; sem resposta em {{n}} min, nega sozinho.'`, en `'Outside bypass, the agent asks permission here in the chat; with no answer in {{n}} min, it denies on its own.'`, es `'Fuera del bypass, el agente pide permiso aquí en el chat; sin respuesta en {{n}} min, se deniega solo.'`. O rótulo do campo do prazo é "Prazo das licenças (min)" / "Permission timeout (min)" / "Plazo de los permisos (min)".

- [ ] **Passo 4: rodar e ver passar**

Rodar: `cd web && npx vitest run && npx tsc --noEmit -p . && npm run build`
Esperado: PASS e o build ok.

---

### Tarefa 7: verificação de ponta a ponta e entrega

- [ ] **Passo 1:** rodar as duas suítes inteiras, `cd server && npx vitest run` e `cd web && npx vitest run`, mais o `tsc` dos dois. Esperado: tudo verde, exceto os testes de tempo sob carga já conhecidos, confirmados verdes isolados.
- [ ] **Passo 2:** repetir a sonda da CLI real, numa pasta temporária, passando pelo `buildClaudeArgs` de verdade:
  - em modo `default`, um Bash chega como pendência;
  - "sempre" grava em `.claude/settings.local.json`;
  - um Bash numa sessão em bypass não pergunta.
- [ ] **Passo 3:** construir o web em `web/dist-next` (sem trocar o `dist`) e **perguntar ao Danilo** se pode reiniciar, explicando que só depois do reinício o servidor novo passa a valer. Não reiniciar sem a confirmação.
- [ ] **Passo 4:** relatar o que mudou, os resultados dos testes e o que falta (reinício e commit, os dois a pedido do Danilo).
