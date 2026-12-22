# Acordar um terminal offline — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** quando um agente do terminal A manda uma tarefa ou pergunta a um terminal B offline, o Claudinei mostra ao operador um cartão com o último motor usado no B, e só o clique dele acorda o B e entrega o pedido.

**Architecture:** o pedido é uma linha `queued` de `tasks` (tarefa ou pergunta); a entrega continua com um caminho só, o `drain` do orquestrador. Um serviço novo (`server/src/delegate/wake-offline.ts`) calcula os cartões, publica-os no estado do terminal A e executa as ações do operador com `restart.bringUp` + `nextSend.poke`. A tela mostra o cartão no chat de A e em "Precisa de mim".

**Tech Stack:** Node 24, Fastify, better-sqlite3, Vitest; React + TypeScript, zustand, i18next (pt-BR, en, es).

**Spec:** `docs/superpowers/specs/2026-12-22-acordar-terminal-offline-design.md`

## Global Constraints

- Worktree `/home/coppi/Projects/61-Claudinei/claudinei-acordar`, branch `acordar-terminal`. Adicione ao commit só os arquivos da tarefa, pelo nome (os `node_modules` são links e não entram).
- Servidor: `cd server && PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH npx vitest run test/<arquivo>`; tipos com `npx tsc --noEmit -p .`. Web: `cd web && npx vitest run src/test/<arquivo>`; tipos com `npx tsc --noEmit -p .`
- Nunca reiniciar o serviço, tocar na porta 9105 ou usar `pkill`.
- Migração aditiva, no padrão do `db.ts`. Linhas antigas de `tasks` são tarefas, sem a marca de "deixar na fila".
- Textos ao agente em inglês; textos da tela em pt-BR, en e es; comentários em português com acentos.
- Cartão estático, sem animação (AGENTS.md: a interface precisa andar sem GPU).
- Nada muda para terminais ligados nem para B em `in_terminal`: resposta direta, cópia, entrega imediata e erros de hoje.
- Só um usuário autenticado acorda, deixa na fila ou cancela. O token de serviço é recusado.
- Commits terminam com `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. Um pedido novo chega ao mesmo B entre a tela desenhar o cartão e o clique em Cancelar: só os listados são cancelados (Task 3).
2. Dois terminais de origem esperam o mesmo B: acordar por um entrega os dois pedidos, e os dois cartões somem (Task 3).
3. O operador liga o B pelo ▶ ou abre o B no terminal embutido com o cartão na tela: o cartão some nos dois casos e volta quando o B fica offline sem ter recebido (Task 3).
4. O terminal B é excluído com pedidos na fila: o cartão some do A, sem erro (Task 3).
5. A descrição tem milhares de caracteres, quebras de linha ou emoji no ponto do corte: o trecho sai em uma linha e sem caractere partido (Task 3).

---

### Task 1: Dados do pedido e último motor

**Files:**
- Modify: `server/src/db.ts` (junto dos `ALTER TABLE tasks`, ~221-232), `server/src/tasks.ts`, `server/src/delegate/chain.ts` (`countsAsFailure`)
- Create: `server/src/delegate/offline.ts`
- Test: `server/test/tasks.test.ts`, `server/test/delegate-chain.test.ts`, `server/test/delegate-offline.test.ts` (novo)

**Interfaces — Produces:**

```ts
// tasks.ts
export type TaskKind = 'task' | 'question'
// Task ganha: kind: TaskKind; parked: 0 | 1; wakeError: string | null; askLevel: number | null
create(fromProjectId, toProjectId, description, status?, fromEngine?, chain?, opts?: { kind?: TaskKind; askLevel?: number }): { id: number }
queuedWithOrigin(): Task[]                    // queued, parked=0, from_project_id não nulo, por id
queuedTo(toProjectId: number): Task[]         // todas as queued do alvo, por id
park(ids: number[]): void
setWakeError(ids: number[], error: string | null): void
/** in_progress → queued: limpa to_engine e started_at, desmarca parked e grava o motivo. */
requeue(id: number, reason: string): boolean
/** Só fecha a que ainda está queued: failed + CANCELLED_TEXT. */
cancelQueued(id: number): boolean

// chain.ts
export const CANCELLED_TEXT = 'cancelled by the operator'   // não conta em countsAsFailure

// delegate/offline.ts
export function isOffline(db: Db, manager: Pick<SessionManager, 'hasActiveSession'>, projectId: number): boolean
export interface EngineUse { id: string; lastUsedAt: string | null }   // UTC do SQLite; null = sem uso registrado
/** Motores da lista do terminal que estão instalados, na ordem da lista, e o sugerido. */
export function engineUses(db: Db, projectId: number, installed?: (id: string) => boolean): { engines: EngineUse[]; suggested: string | null; used: boolean }
```

Colunas novas em `tasks`: `kind TEXT NOT NULL DEFAULT 'task'`, `parked INTEGER NOT NULL DEFAULT 0`, `wake_error TEXT`, `ask_level INTEGER`. `isOffline`: `!manager.hasActiveSession(id)` e nenhuma linha de `sessions` do projeto com `status='in_terminal'`. O padrão de `installed` é `hasEngine(id) && binAvailableCached(getEngine(id).bin())`. `used` é falso quando o sugerido veio só da lista, sem sessão nenhuma. `lastUsedAt` é o `MAX(turn_ended_at)` do motor.

- [ ] **Step 1: Testes que falham**

```ts
// delegate-offline.test.ts (installed injetado; sessões gravadas direto na tabela)
it('sugere o motor do turn_ended_at mais recente, e não o da updated_at')
//  claude: ended 2026-12-01, updated 2026-12-22; codex: ended 2026-12-19, updated 2026-12-19
expect(engineUses(db, b, () => true)).toMatchObject({ suggested: 'codex', used: true })
it('sessão sem turno fechado só vale quando não há outra')
//  claude ended null/updated 22; codex ended 01 → 'codex'; só o claude (ended null) → 'claude', com lastUsedAt null
it('ignora motor fora da lista do terminal ou não instalado')
it('sem sessão: o primeiro instalado da lista, used=false; nada instalado: suggested null, engines []')
it('offline: sem sessão viva; in_terminal não é offline; Codex em repouso (idle) não é offline')
// tasks.test.ts
it('linha antiga é task sem marca')          // INSERT só com as colunas antigas → kind 'task', parked 0
it('requeue devolve à fila com o motivo e desmarca parked')
expect(tasks.get(id)).toMatchObject({ status: 'queued', toEngine: null, parked: 0, wakeError: 'spawn codex ENOENT' })
it('cancelQueued só fecha a que está na fila')
expect(tasks.cancelQueued(entregue)).toBe(false)
expect(tasks.get(naFila)).toMatchObject({ status: 'failed', result: 'cancelled by the operator' })
it('queuedWithOrigin exclui as marcadas e as sem origem; queuedTo inclui todas')
// delegate-chain.test.ts
expect(countsAsFailure('cancelled by the operator')).toBe(false)
```

- [ ] **Step 2:** rode os três arquivos; esperado: FAIL (módulo e funções inexistentes).
- [ ] **Step 3:** implemente as assinaturas acima.
- [ ] **Step 4:** rode de novo; esperado: PASS, e `tsc` limpo.
- [ ] **Step 5:** commit `feat: guarda perguntas na fila e identifica o último motor do terminal`.

---

### Task 2: Entrega de perguntas e devolução do pedido quando o B morre ao subir

**Files:**
- Modify: `server/src/claude/manager.ts` (`watchTurnEnd` ~250, `watchTask` ~320, `wire` ~700, `dispatchTask` ~1786), `server/src/routes/orchestrator.ts` (`onTaskEnd`, `drain`, `reattach`), `server/src/routes/hermes.ts` (`answering`/`askerLevel`/`release`, ~114-150), `server/src/delegate/texts.ts` (`TaskResultItem`, `block`), `server/src/delegate/task-wake.ts` (`offer`), `server/src/app.ts`
- Create: `server/src/delegate/answering.ts`
- Test: `server/test/delegate-tasks.test.ts`, `server/test/routes-orchestrator.test.ts`, `server/test/task-wake.test.ts`

**Interfaces:**
- Consumes: `Task.kind`, `Task.askLevel`, `tasks.requeue` (Task 1).
- Produces:

```ts
// manager.dispatchTask: o último parâmetro
opts?: TaskTarget & { kind?: 'task' | 'question'; onStillborn?: (reason: string) => void }
// delegate/answering.ts — o mapa que hoje mora na rota do Hermes; app.ts cria um e passa às duas rotas
export function createAnswering(manager: Pick<SessionManager, 'list'>): {
  mark(localId: string, level: number): () => void        // devolve quem solta (só a própria marca)
  levelOf(projectId: number | undefined, engine: string | undefined): number | undefined
}
// registerOrchestratorRoutes ganha: answering?: Answering; onQueueChanged?: (toProjectId: number) => void
// TaskResultItem ganha: kind?: 'task' | 'question'
```

Regras:
- **Pergunta:** `drain` entrega `[Question from agent of <origem>]: <texto>`, sem `TASK_CONTRACT`, com `echoToClients` e sem prazo. O nível `askLevel` fica marcado na sessão que recebeu até o fim do turno; `reattach` marca de novo. A sessão que recebe é `localId` ou a de `manager.askTarget(projectId, { accept })`, lida no mesmo passo síncrono.
- **Resposta do agente:** a entrada viva ganha `responded`, falso no `wire`. Passa a verdadeiro no primeiro evento `assistant`, `stream` ou `result` sem erro.
- **Morte ao subir:** com `onStillborn`, a sessão que termina `dead` com `responded` falso chama `onStillborn(lastStderr || 'target agent exited')` no lugar do `onComplete`. O Codex e o OpenCode emitem um `result` com erro antes do `dead`: um `result` com erro e `responded` falso espera até `STILLBORN_GRACE_MS = 1000` pelo `dead`; sem ele, fecha como hoje. Parada pelo operador (`stopped`), limite e interrupção fecham como hoje.
- **No `drain`:** `onStillborn` faz `tasks.requeue(id, motivo)`, `broadcastTask` e `onQueueChanged`. Não chama `taskEnded` nem `drain`.
- `onQueueChanged(toProjectId)` também é chamado quando um pedido entra na fila e quando é entregue.
- **Aviso de resultado:** pergunta sai como `Question #<id> sent to <Projeto> answered.` ou `Question #<id> sent to <Projeto> failed.`; tarefa não muda.

- [ ] **Step 1: Testes que falham**

```ts
it('pergunta na fila vai com o prefixo de pergunta e sem o contrato')
expect(recebido).toBe('[Question from agent of Origem]: qual a porta?')
it('a pergunta em andamento conta para a profundidade até o turno acabar')
//  askLevel 4: durante o turno, POST /api/hermes/ask vindo do Destino responde { refused: true, reason: 'depth' }; depois do result, não
it('sessão que morre sem responder devolve a tarefa à fila com o motivo')
//  sessão nova + descrição 'crash' → status 'queued', wakeError não vazio, onTaskEnded NÃO chamado, onQueueChanged chamado
it('result com erro seguido de morte também devolve; seguido de sessão viva fecha como hoje')
it('morte depois do primeiro evento do agente é falha comum')
//  um turno bom antes e depois 'crash' → status 'failed', result 'target agent exited'
it('sessão parada pelo operador antes de responder é falha comum')
it('o aviso diz que é a resposta da pergunta')
expect(taskResultText([{ id: 7, kind: 'question', toProjectName: 'B', status: 'completed', result: '9198' }]))
  .toBe('[Claudinei: task result]: Question #7 sent to B answered.\n9198')
```

- [ ] **Step 2:** rode os três arquivos; esperado: FAIL.
- [ ] **Step 3:** implemente. Testes antigos que usam `crash` como primeira mensagem de uma sessão pela rota de dispatch passam a mandar um turno bom antes; os que chamam `dispatchTask` sem `onStillborn` não mudam.
- [ ] **Step 4:** rode os três e mais `test/manager.test.ts`, `test/routes-hermes.test.ts` e `test/limit-detect.test.ts`; esperado: PASS, e `tsc` limpo.
- [ ] **Step 5:** commit `feat: entrega perguntas pela fila e devolve o pedido quando o terminal morre ao subir`.

---

### Task 3: Serviço do cartão, ações do operador e triagem

**Files:**
- Create: `server/src/delegate/wake-offline.ts`, `server/src/delegate/origin.ts` (move `engineForUnknown` e `originOf` de `task-wake.ts`, que passa a importar)
- Modify: `server/src/restart/terminal-state.ts` (`TerminalStateDto`, `toDto`), `server/src/routes/terminals.ts`, `server/src/routes/projects.ts` (chama `onRemoved?.(id)` depois do `svc.remove`), `server/src/claude/manager.ts` (gancho de presença), `server/src/triage/store.ts` (`WakeReason`), `server/src/app.ts`, `server/src/index.ts`
- Test: `server/test/wake-offline.test.ts` (novo; molde do `task-wake.test.ts`), `server/test/wake-offline-routes.test.ts` (novo; app inteiro com autenticação, molde do `auth-hermes-token.test.ts`)

**Interfaces:**
- Consumes: Task 1 e `onQueueChanged` da Task 2.
- Produces:

```ts
// terminal-state.ts; TerminalStateDto ganha wakeRequests: WakeCard[] (toDto: [])
export interface WakeCard {
  projectId: number; projectName: string            // o B
  suggested: string | null                          // null = nenhum motor instalado
  engines: { id: string; lastUsedAt: string | null; blocked: 'interrupted' | 'usage_limit' | null; operatorMessages: number }[]
  requests: { id: number; kind: 'task' | 'question'; excerpt: string }[]
  otherRequests: number                             // demais pedidos queued ao B, fora deste cartão
  error: string | null
}
// wake-offline.ts
export type WakeOffline = ReturnType<typeof createWakeOffline>
cardsFor(projectId: number, engine: string): WakeCard[]
terminals(): { projectId: number; engine: string }[]
hasCard(taskId: number): boolean
refresh(toProjectId?: number): void                 // republica os terminais de origem afetados, juntando chamadas do mesmo tique
wake(from: Terminal, toProjectId: number, ids: number[], engine: string): void     // lança UserError
leave(from: Terminal, toProjectId: number, ids: number[]): void
cancel(from: Terminal, toProjectId: number, ids: number[]): { cancelled: number[]; delivered: number[] }
// manager: onPresenceChanged?: (projectId: number) => void
// WakeReason ganha 'wake_request'; registerProjectRoutes ganha onRemoved?: (projectId: number) => void
```

Rota: `POST /api/projects/:id/terminals/:engine/wake-request` (`:id/:engine` é o A), corpo `{ projectId: number (o B), action: 'wake' | 'leave' | 'cancel', ids: number[], engine?: string }`. A resposta é `{ ok: true }`; no cancelar, `{ cancelled, delivered }`. Erros: 403 sem `authUser.kind === 'user'` (com a autenticação ligada) ou sem acesso ao B; 409 `shutting_down`; 409 `wake_gone` (B offline e nenhum dos ids na fila); 409 `wake_engine_blocked`; 400 `wake_engine_unavailable` (fora da lista ou não instalado); 409 `already_delivered` (cancelar sem sobrar nenhum); 400 com o erro do `bringUp`.

Regras:
- **Trecho:** espaços e quebras viram um espaço só; corte em 200 caracteres com o `cutText` de `texts.ts` (exporte-o) e `…`.
- **`operatorMessages`:** itens da fila do operador daquele motor; 0 com a fila pausada.
- **`blocked`:** `interrupted` se `interruptedAt` não é nulo; senão `usage_limit` quando `holdsForNotice(row)`.
- **`error`:** o `wakeError` mais recente dos pedidos do cartão.
- **`wake`:** se o B não está offline, só cutuca o árbitro do motor vivo e devolve sucesso. Senão valida, limpa o `wakeError`, chama `restart.bringUp(b, engine, null)` e `nextSend().poke(b, engine)`, tudo no mesmo passo síncrono (é o que impede dois motores). Se o `bringUp` lança, grava o `wakeError`, publica e relança.
- **`cancel`:** `cancelQueued` para cada id e, nos cancelados, `broadcastTask` e o aviso de fim (`taskWake.onTaskEnded`), para o agente de A ser avisado.
- Ids que não são deste A e deste B são ignorados.
- `engine` ausente no corpo vale o `suggested` do cartão.
- **Presença:** o manager chama `onPresenceChanged` no fim do `wire`, no `announceEnd`, depois do `persist(..., 'in_terminal')` e no `onExit` do terminal embutido. O `index.ts` o liga ao `refresh`.
- **Triagem:** quando um pedido passa a ter cartão, `triageWaker.wake(A, 'wake_request')`. Os que já estavam na fila na construção do serviço não acordam a triagem.

- [ ] **Step 1: Testes que falham**

```ts
// serviço
it('tarefa a um B offline: cartão no terminal de origem, com o último motor')
it('B ligado, em repouso ou in_terminal: sem cartão')
it('acordar sobe o motor escolhido, entrega o pedido e o cartão some')
it('acordar duas vezes no mesmo tique: uma sessão só, sem erro')
it('bringUp que lança: o cartão fica com o motivo e nada foi entregue')
it('B que morre ao subir: o cartão volta com o motivo e nada é reenviado sozinho')
it('motor com limite ou interrompido: blocked, e acordar por ele recusa wake_engine_blocked; outro motor sobe')
it('deixar na fila: o cartão some e o pedido segue queued')
it('cancelar fecha só os ids listados, com CANCELLED_TEXT, e avisa a origem')
it('cancelar o que já foi entregue devolve o id em delivered e não mexe na tarefa')
it('dois terminais de origem: acordar por um entrega os dois e os dois cartões somem')
it('cartão some quando o B sobe por fora ou abre no terminal embutido, e volta quando ele fica offline sem receber')
it('B excluído com pedido na fila: o estado de A é republicado sem cartão')
it('fila do operador pausada não conta em operatorMessages')
it('trecho em uma linha, 200 caracteres, sem partir emoji')
it('tarefa antiga sem motor de origem aparece no motor mais recente de A; sem projeto de origem, em lugar nenhum')
it('o cartão novo acorda a triagem uma vez; o que já existia na subida, não')
// rotas
it('token de serviço: 403 e nada sobe')
it('usuário com acesso só ao A: 403; com acesso aos dois: 200')
it('encerrando: 409 shutting_down e o pedido segue na fila')
```

- [ ] **Step 2:** rode os dois arquivos; esperado: FAIL.
- [ ] **Step 3:** implemente o serviço, a rota e a montagem. No `app.ts`, `decorate` junta os campos do `taskWake` e `{ wakeRequests: wakeOffline.cardsFor(...) }`, e `decoratedTerminals` junta as duas listas.
- [ ] **Step 4:** rode os dois e mais `test/task-wake.test.ts`, `test/restart-routes.test.ts`, `test/restart-state.test.ts` e `test/routes-orchestrator.test.ts`; esperado: PASS, e `tsc` limpo.
- [ ] **Step 5:** commit `feat: cartão para acordar terminal offline com o sim do operador`.

---

### Task 4: O que o agente recebe

**Files:**
- Modify: `server/src/routes/orchestrator.ts`, `server/src/routes/hermes.ts`, `server/src/delegate/texts.ts`, `server/src/hermes/run-hermes.ts` (~96-198), `server/src/app.ts`
- Test: `server/test/routes-orchestrator.test.ts`, `server/test/routes-hermes.test.ts`, `server/test/hermes-dispatch.test.ts`

**Interfaces:**
- Consumes: `hasCard`, `engineUses`, `isOffline`, `originOf`.
- Produces:

```ts
// OrchestratorHooks ganha (o POST /dispatch passa a usar a mesma função)
enqueue(req: { fromProjectId: number | null; fromEngine: string | null; target: Project; text: string; kind: TaskKind; askLevel?: number }):
  | { id: number; refused?: undefined } | { refused: true; reason: string; message: string }
// respostas: dispatch → { id, note?: string }; ask → { answer } com o texto abaixo; GET /api/hermes/projects → lastEngine?: string (rótulo)
```

Textos exatos (`texts.ts`):

```ts
offlineTaskNote(name)         = `${name} is offline. Claudinei has already asked the operator for permission to wake it; do not ask again. The task starts once the terminal is on, and the result reaches you in a Claudinei message.`
offlineQuestionText(name, id) = `${name} is offline, so there is no answer yet. Claudinei has already asked the operator for permission to wake it; do not ask again. Your question was saved as #${id} and the answer will reach you in a Claudinei message. Continue with whatever does not depend on it, or end your turn.`
```

Regras:
- **`ask` guarda a pergunta** só quando `askTarget` devolve null, o B está offline, o projeto de origem existe e `originOf` acha o terminal dele. Nos demais casos (aviso aberto, `in_terminal`, encerrando, origem desconhecida), o erro de hoje. A profundidade é conferida antes, como hoje, e o nível vai em `askLevel`.
- As rotas do Hermes nascem antes do orquestrador no `app.ts`: recebem o `enqueue` por referência tardia, como já fazem com `goal` e `branch`.
- **Freios:** a pergunta passa pelos mesmos da tarefa, e as recusas voltam em texto. O teste de repetição compara também o `kind`.
- **`dispatch`** devolve `note` quando `hasCard(id)`; a ferramenta imprime `task dispatched (id N)` e, na linha de baixo, a nota.
- **`list_projects`** imprime `Nome (offline, last engine: Codex)` quando `engineUses(...).used`, `Nome (active)` como hoje e só o nome nos demais.
- **Descrições:** `ask_agent` e `list_projects` deixam de dizer que o projeto offline não responde, e `dispatch_task` diz que o operador é consultado para acordá-lo. As três dizem para não pedir ao operador por conta própria.

- [ ] **Step 1: Testes que falham**

```ts
it('ask a um B offline guarda a pergunta e responde na hora')
expect(res.json().answer).toBe(offlineQuestionText('Destino', id)); expect(tasks.get(id)).toMatchObject({ kind: 'question', status: 'queued', askLevel: 1 })
it('ask sem projeto de origem, com aviso aberto ou com o B in_terminal: o erro de hoje e nenhuma linha em tasks')
it('ask passa pelos freios: repetição e corte por falhas voltam como refused')
it('dispatch a um B offline traz a nota; a um B ligado, não')
it('list_projects mostra o último motor só dos offline que já foram usados')
it('ponta a ponta: pergunta guardada, acordar, resposta chega ao A como Question #N ... answered')
```

- [ ] **Step 2:** rode os três arquivos; esperado: FAIL.
- [ ] **Step 3:** implemente. O teste antigo de `ask` sem sessão ativa passa a cobrir o caso sem origem.
- [ ] **Step 4:** rode os três e mais `test/hermes-instructions.test.ts` e `test/delegate-chain.test.ts`; esperado: PASS, e `tsc` limpo.
- [ ] **Step 5:** commit `feat: agente sabe que o terminal está offline e que o operador foi consultado`.

---

### Task 5: Todo terminal que sobe recebe o que espera por ele

**Files:**
- Modify: `server/src/routes/sessions.ts` (start ~207, revive ~327), `server/src/restart/boot.ts` (`runAction`, só o ramo que não é `resume`), `server/src/app.ts`
- Test: `server/test/routes-orchestrator.test.ts`, `server/test/restart-boot.test.ts`

**Interfaces — Produces:** `registerSessionRoutes` e `createRestartService` ganham `onStarted?: (projectId: number, engine: string) => void`; o `app.ts` os liga a um `setImmediate` que chama `nextSend.poke`, com a falha só no log.

O cutucão fica nesses pontos, e não no `wire`: agendamento, ramificar, troca de motor, desfazer e retomada também sobem sessões, mas mandam a própria mensagem logo depois, e um pedido entregue antes dela tomaria o turno. Nesses casos a fila sai no fim do primeiro turno, como hoje.

- [ ] **Step 1: Testes que falham** (CLI falso com `--init-tardio`, que deixa a sessão em `starting`)

```ts
it('revive entrega o pedido deixado na fila sem ninguém escrever')
it('start entrega a fila do operador antes do pedido de outro agente')
it('com aviso de limite aberto, subir não entrega')
it('a subida automática do serviço entrega o que esperava')
it('a retomada de trabalho interrompido manda a retomada primeiro')
```

- [ ] **Step 2:** rode os dois arquivos; esperado: FAIL nos casos de entrega.
- [ ] **Step 3:** implemente os três pontos.
- [ ] **Step 4:** rode os dois e mais `test/next-send-order.test.ts`, `test/operator-queue-routes.test.ts`, `test/task-wake.test.ts` e os arquivos `test/schedul*.test.ts`; esperado: PASS, e `tsc` limpo.
- [ ] **Step 5:** commit `feat: terminal que sobe recebe o que estava na fila em qualquer motor`.

---

### Task 6: O cartão na tela

**Files:**
- Create: `web/src/components/WakeRequestCard.tsx`, `web/src/lastUsed.ts`
- Modify: `web/src/types.ts` (`WakeCard`, `TerminalState.wakeRequests`), `web/src/api.ts`, `web/src/components/ChatView.tsx` (~733, depois do `TaskResultNotice`), `web/src/components/Decisions.tsx`, `web/src/chat/applyEvent.ts` (`TASK_HEAD`), `web/src/components/MessageBlock.tsx` (`ClaudineiTaskEntry`), `web/src/styles.css`, `web/src/i18n/{pt-BR,en,es}.ts`
- Test: `web/src/test/wake-request.test.tsx` (novo), `web/src/test/decisions.test.tsx`, `web/src/test/delegate-cards.test.tsx`

**Interfaces:**
- Consumes: `WakeCard` e a rota da Task 3.
- Produces:

```ts
wakeRequest(projectId: number, engine: string, body: { projectId: number; action: 'wake' | 'leave' | 'cancel'; ids: number[]; engine?: string })
WakeRequestCards({ projectId, engine }: { projectId: number; engine: string })   // todos os do terminal, para o chat
WakeRequestCard({ from, card }: { from: { projectId: number; engine: string }; card: WakeCard })
lastUsedLabel(iso: string, lang: string, now?: number): string                   // Intl.RelativeTimeFormat, numeric 'always': "há 3 dias"
```

Textos em pt-BR (`wakeRequest.*`; en e es com o mesmo sentido):

| Chave | Texto |
|---|---|
| `title` | `{{project}} está offline. Posso acordar?` |
| `lastEngine` | `Último motor: {{engine}}, usado {{when}}` |
| `neverUsed` | `Motor: {{engine}} (sem uso recente)` |
| `noEngine` | `Nenhum motor deste terminal está instalado.` |
| `task` / `question` | `Tarefa #{{id}}: "{{text}}"` / `Pergunta #{{id}}: "{{text}}"` |
| `also` | `Vai receber também: {{list}}` |
| `alsoMessages` | `{{count}} mensagem sua` / `{{count}} mensagens suas` |
| `alsoRequests` | `{{count}} outro pedido de agente` / `{{count}} outros pedidos de agentes` |
| `wake` / `engine` / `leave` / `cancel` | `Acordar e enviar` / `Motor` / `Deixar na fila` / `Cancelar` |
| `leaveHint` | `O pedido espera até este terminal ser ligado` |
| `noRecentUse` | `sem uso recente` |
| `blockedLimit` / `blockedInterrupted` | `no limite de uso` / `com trabalho interrompido` |
| `failed` | `Não subiu: {{error}}` |

Os erros `wake_gone`, `wake_engine_blocked`, `wake_engine_unavailable` e `already_delivered` ganham tradução ao lado de `shutting_down`.

Regras:
- Classes `restart-notice` do `TaskResultNotice`, com `role="status"` e sem animação.
- O seletor de motor é um `<select>`, só com mais de um motor. A escolha manual vale enquanto o cartão existir, e `operatorMessages` acompanha o motor escolhido.
- **Acordar** fica desligado sem motor instalado e com o motor escolhido em `blocked`, com o motivo à vista.
- Sem o B na lista `projects` do usuário, o cartão sai sem os botões e sem o seletor.
- `Decisions` ganha linhas `type: 'wake'` (id `<A>:wake:<B>`), uma por cartão, contadas no atalho mesmo com o A parado. "Responder aqui" abre o `WakeRequestCard`; o clique na linha abre a sessão de A, viva ou parada.
- `TASK_HEAD` aceita `Task … completed|failed` e `Question … answered|failed`. O item ganha `kind`, e o cartão mostra `chat.questionResultItem` ("Pergunta #7 para B") e "respondida".

- [ ] **Step 1: Testes que falham**

```tsx
it('mostra o B, o último motor, os pedidos e o que mais vai receber')
it('Acordar manda os ids listados e o motor escolhido')
expect(api.wakeRequest).toHaveBeenCalledWith(1, 'claude', { projectId: 2, action: 'wake', ids: [7, 8], engine: 'codex' })
it('um motor só: sem seletor')
it('motor no limite: motivo à vista e Acordar desligado; trocar de motor liga')
it('nenhum motor instalado: motivo e Acordar desligado, Cancelar ligado')
it('sem acesso ao B: cartão sem botões')
it('erro da chamada e o error do cartão aparecem; o botão volta a funcionar')
it('dois terminais B: dois cartões')
// decisions.test.tsx
it('o pedido entra em Precisa de mim com o A parado, conta no atalho e abre com os mesmos botões')
// delegate-cards.test.tsx
it('Question #7 sent to B answered vira o cartão de resposta')
```

- [ ] **Step 2:** rode os três arquivos; esperado: FAIL.
- [ ] **Step 3:** implemente. As fábricas de `TerminalState` dos testes existentes ganham `wakeRequests: []`; a tela tolera o campo ausente.
- [ ] **Step 4:** rode a suíte web inteira (`npx vitest run`) e o `tsc`; esperado: PASS.
- [ ] **Step 5:** commit `feat: cartão de acordar terminal no chat e em Precisa de mim`.

---

### Task 7: Conferência de ponta a ponta

**Files:** nenhum arquivo de produto; correções voltam à tarefa dona, com teste.

- [ ] **Step 1:** servidor inteiro (Node 24) e web inteira, em paralelo; `tsc` nos dois. Falha só sob carga: rode o arquivo sozinho e relate.
- [ ] **Step 2:** instância isolada na porta 9198, com banco e pastas temporários, sem as variáveis do Hermes do serviço e com os CLIs falsos do Claude e do Codex. Pelo navegador e pela API, confira os 7 itens de "Como saber que ficou pronto" do spec, um a um, com captura do cartão no chat e em "Precisa de mim". No item 7, aponte o binário do motor para um que sai com código 1.
- [ ] **Step 3:** confira o cartão em 390 px de largura e nos temas claro e escuro.
- [ ] **Step 4:** encerre a instância pelo PID e apague só as pastas criadas aqui.
- [ ] **Step 5:** relate o resultado de cada item. Merge, push, pacote, instalação e reinício são pedidos à parte ao Danilo.
