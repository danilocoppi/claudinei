# Freios entre agentes — plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para executar este plano tarefa por tarefa. Os passos usam caixas (`- [ ]`) para acompanhamento.

**Objetivo:** tirar os laços sem fim da colaboração entre agentes e fazer a pergunta a um terminal ocupado ser respondida por uma cópia da conversa dele.

**Arquitetura:**
- Cada tarefa ganha uma cadeia, com mãe, raiz e nível. O servidor deduz essa cadeia, e uma política pura decide se a delegação é recusada.
- A recusa volta ao agente como texto, com HTTP 200.
- Quando o terminal perguntado está ocupado, a resposta vem de uma cópia escondida da conversa. A cópia é aberta pelo mecanismo da conversa lateral, numa vaga própria, e recebe junto um pacote do turno em andamento.
- Depois, o terminal copiado recebe um aviso pelo árbitro do próximo envio.

**Tecnologias:** Node 24 + TypeScript (Fastify, better-sqlite3, vitest) no `server/`; React no `web/`.

**Design:** `docs/superpowers/specs/2026-11-29-freios-entre-agentes-design.md`

## Restrições gerais

- **Tetos:** profundidade **4**, **20** tarefas por cadeia, corte com **3** falhas seguidas, janela do corte de **30 min**. Ficam em constantes do servidor, sem nenhuma rota ou ferramenta que as altere.
- **Falhas que não contam para o corte:**
  - `TASK_INTERRUPTED_TEXT` (`'interrupted by the operator'`);
  - textos que começam com `USAGE_LIMIT_FAIL_PREFIX`;
  - `RESTART_FAIL_TEXT`;
  - `'target agent is busy'`.

  Uma tarefa `completed` para aquele destino zera a contagem.
- **Textos que vão ao agente:** em inglês, exatamente como no design (recusas, contrato, preâmbulo da cópia, selo, aviso).
- **Recusa de delegação ou de pergunta:** HTTP 200 com `{ refused: true, reason, message }`. O hermes devolve a `message` como texto normal da ferramenta.
- **Cópia:**
  - sem hermes, com as mesmas regras de arquivos da `/side`;
  - **nunca para Kimi**;
  - uma vaga escondida por terminal e motor, separada da `/side`;
  - prazo total de **120 s**;
  - sempre fechada no fim, com ou sem resposta.
- **Pacote do turno:** teto de **20 000** caracteres, cortando os mais antigos primeiro; cada resultado de ferramenta com até **400** caracteres.
- **Cortes:** pergunta e resposta no aviso, **4000** caracteres cada (o `cutResult` atual). A pergunta continua limitada a 50 000.
- **Tarefas antigas** (sem as colunas novas) listam e funcionam normalmente.
- **Desenvolvimento:** num worktree, com commits locais por tarefa, sem push. Nada de reiniciar o serviço sem a confirmação do Danilo.

## Pontos de atenção na revisão

1. **Avisos que chegam juntos:** um resultado de tarefa e o aviso da cópia, pendentes no mesmo terminal, saem os dois, e nenhum apaga o outro. Teste na Tarefa 5.
2. **Cópia que estoura o prazo:** quem perguntou recebe erro, a cópia é fechada sem deixar thread, e nenhum aviso é enfileirado. Teste na Tarefa 4.
3. **Turno principal que termina antes de a cópia responder:** o aviso continua sendo entregue, e o terminal é cutucado quando já está livre. Teste na Tarefa 5.
4. **`/side` do operador aberta quando chega uma pergunta:** a cópia abre na outra vaga, e as duas convivem. Teste na Tarefa 4.
5. **Tarefas antigas com cadeia nula:** `list_tasks` e o painel mostram tudo, sem "←". Teste nas Tarefas 2 e 3.

---

### Task 1: cadeia no banco e a política de recusa

**Arquivos:**
- Modificar: `server/src/db.ts` (depois da migração `notify`, perto da linha 220)
- Modificar: `server/src/tasks.ts`
- Criar: `server/src/delegate/chain.ts`
- Testar: `server/test/delegate-chain.test.ts` (novo) e `server/test/db.test.ts`

**Interfaces:**
- Produz, em `tasks.ts`:
  - `Task` ganha `parentTaskId: number | null`, `rootTaskId: number | null` e `depth: number | null`.
  - `create(...)` ganha um último parâmetro opcional `chain?: { parentTaskId: number | null; rootTaskId: number | null; depth: number }`. Sem ele, a tarefa é raiz: `parent` nulo, `root` = o próprio id e `depth` 0, com o `root` gravado logo depois do insert.
  - `countInRoot(rootTaskId: number): number`.
  - `openAncestorOrigins(taskId: number): number[]`: sobe pela cadeia a partir de `taskId`, inclusive, e devolve os `from_project_id` das tarefas `in_progress` encontradas.
  - `recentOutcomes(fromProjectId: number, fromEngine: string | null, toProjectId: number, limit: number): Array<{ status: TaskStatus; result: string | null; updatedAt: string }>`, da mais nova para a mais antiga.
- Produz, em `delegate/chain.ts`:
  ```ts
  export const CHAIN_MAX_DEPTH = 4
  export const CHAIN_MAX_TASKS = 20
  export const BREAKER_FAILURES = 3
  export const BREAKER_WINDOW_MS = 30 * 60_000
  export interface ChainParent { parentTaskId: number | null; rootTaskId: number; depth: number }
  export type DispatchDecision =
    | { ok: true; chain: { parentTaskId: number | null; rootTaskId: number | null; depth: number } }
    | { ok: false; reason: 'ancestor' | 'depth' | 'cap' | 'breaker'; message: string }
  export function countsAsFailure(result: string | null): boolean
  export function decideDispatch(input: {
    parent: ChainParent | null            // null = cadeia nova
    sibling: boolean                      // true = turno acordado por resultado: mesmo nível/mãe da tarefa do aviso
    targetProjectId: number; targetName: string
    openAncestorOrigins: number[]         // de tasks.openAncestorOrigins(parent.parentTaskId ?? parent.rootTaskId)
    tasksInRoot: number
    recent: Array<{ status: string; result: string | null; updatedAt: string }>
    now: number
  }): DispatchDecision
  ```
  - **Filha** (`sibling` falso, com `parent`): `depth = parent.depth + 1` e `parentTaskId` = a mãe.
  - **Irmã** (`sibling` verdadeiro): o mesmo `depth` e a mesma mãe da tarefa do aviso, com `parent` = `{ parentTaskId: tarefa-do-aviso.parentTaskId, rootTaskId, depth: tarefa-do-aviso.depth }`.
  - **Ordem das checagens:** ancestral, depois profundidade (`depth > CHAIN_MAX_DEPTH`), depois teto (`tasksInRoot >= CHAIN_MAX_TASKS`), depois corte. O corte dispara quando as `BREAKER_FAILURES` mais recentes que contam (ignorando as que `countsAsFailure` diz que não contam) são todas `failed`, não há nenhuma `completed` mais nova que elas, e a mais nova tem menos de `BREAKER_WINDOW_MS`.
  - **Mensagens:** os quatro textos do design, com `<Projeto>` = `targetName`.

- [ ] **Passo 1: testes que falham** (`delegate-chain.test.ts`)

```ts
it('cadeia nova: ok, depth 0', () => expect(decideDispatch(base({ parent: null }))).toEqual({ ok: true, chain: { parentTaskId: null, rootTaskId: null, depth: 0 } }))
it('filha: depth+1 e mãe = parentTaskId', /* parent {parentTaskId:9, rootTaskId:9, depth:0} → chain {parentTaskId:9, rootTaskId:9, depth:1} */)
it('irmã: mesmo depth e mesma mãe', /* sibling true, parent {parentTaskId:9, rootTaskId:9, depth:1} → {parentTaskId:9, rootTaskId:9, depth:1} */)
it('ancestral em aberto recusa com o texto do design', /* openAncestorOrigins:[targetProjectId] → reason 'ancestor', message 'Refused: B is still working on a task above you in this chain. Finish your part; your result reaches whoever asked you automatically.' */)
it('profundidade 5 recusa; 4 passa')
it('teto: 20 tarefas na raiz recusa; 19 passa')
it('corte: 3 falhas que contam em < 30 min recusa', /* message 'Refused: the last 3 tasks sent from here to B failed in the last 30 minutes. Do not retry; tell the operator what happened.' */)
it('corte: falha por interrupção, limite, reinício ou busy não conta')
it('corte: uma completed mais nova zera')
it('corte: a mais nova falha há 31 min solta')
```

Em `db.test.ts`: um banco criado antes das colunas novas migra e lista as tarefas antigas com `parentTaskId/rootTaskId/depth` nulos.

- [ ] **Passo 2:** rodar `cd server && npx vitest run test/delegate-chain.test.ts test/db.test.ts`. Esperado: FAIL.
- [ ] **Passo 3: implementar.**
  - **Migração:** idioma A (`try { ALTER TABLE tasks ADD COLUMN parent_task_id INTEGER } catch {}`, e o mesmo para `root_task_id INTEGER` e `depth INTEGER`), mais `CREATE INDEX IF NOT EXISTS idx_tasks_root ON tasks(root_task_id)`.
  - **Store:** as funções de `tasks.ts` listadas acima, com o `SELECT_TASK` incluindo as colunas novas.
  - **`chain.ts`:** puro, sem I/O.
- [ ] **Passo 4:** rodar os mesmos testes e `npx tsc --noEmit -p .`. Esperado: PASS.
- [ ] **Passo 5: commit** `feat(delegação): cadeia de tarefas e a política de recusa`.

---

### Task 2: recusas no dispatch, a cadeia do aviso, o contrato da tarefa e o hermes

**Arquivos:**
- Modificar: `server/src/routes/orchestrator.ts` (rota `POST /api/orchestrator/dispatch`, entre as linhas 122 e 123, e o `drain`)
- Modificar: `server/src/delegate/task-wake.ts` (`offer` e `onTurnResult`)
- Modificar: `server/src/delegate/texts.ts` (`TASK_CONTRACT`)
- Modificar: `server/src/hermes/run-hermes.ts` (`dispatch_task`, `list_tasks`, `OrchestratorTask`)
- Modificar: `server/src/app.ts` (ligação das deps)
- Testar: `server/test/routes-orchestrator.test.ts`, `server/test/delegate-routes.test.ts` e um teste de texto da ferramenta com `server/test/helpers/hermes.ts`

**Interfaces:**
- Consome: `decideDispatch`, as constantes e as funções de `tasks.ts` da Task 1.
- Produz:
  - `createTaskWake` passa a expor `wakeChainOf(projectId: number, engine: string): { taskId: number } | undefined`. Esse valor é gravado no `offer` ao entregar o aviso, com a tarefa **mais antiga** do aviso, e apagado no `onTurnResult` daquele terminal.
  - `registerOrchestratorRoutes` ganha a dep opcional `wakeChainOf` (a função acima, ligada no `app.ts`).
  - `TASK_CONTRACT` em `texts.ts`: o bloco exato do design, começando com `\n---\n`.

- [ ] **Passo 1: testes que falham**
  - **Dispatch de um terminal que executa a tarefa #9:** a nova tarefa grava `parentTaskId 9`, `rootTaskId 9` e `depth 1`. Use o fake `demorada` para manter #9 `in_progress`. A mãe vem de `tasks.inProgressFor(fromProjectId, fromEngine)`.
  - **Dispatch de um turno acordado por resultado:** a nova tarefa vira irmã da tarefa do aviso.
  - **Dispatch de um turno do operador ou de agenda:** a nova tarefa é raiz (`rootTaskId = id`, `depth 0`).
  - **Recusa:** responde 200 `{ refused: true, reason, message }` e **não** cria a tarefa (a contagem de tarefas não muda).
  - **Ferramenta `dispatch_task` diante de `{ refused: true }`:** devolve exatamente a `message` como texto (sem `isError`).
  - **Entrega:** a mensagem entregue ao alvo é `[Task from A]: <descrição>` + `TASK_CONTRACT`. A descrição gravada no banco fica sem o contrato.
  - **`list_tasks`:** mostra `#12 ← #9` quando há mãe, e nada a mais quando a cadeia é nula (tarefas antigas).
- [ ] **Passo 2:** rodar `cd server && npx vitest run test/routes-orchestrator.test.ts test/delegate-routes.test.ts`. Esperado: FAIL.
- [ ] **Passo 3: implementar.**
  - **Escolha da cadeia na rota:**
    - se `wakeChainOf` devolve um valor: irmã da tarefa indicada;
    - senão, se `inProgressFor` devolve uma tarefa: filha dela;
    - senão: cadeia nova.
  - **Depois:** monta a entrada do `decideDispatch` com as funções de `tasks.ts`. Se recusar, responde 200 com o objeto de recusa. Se aceitar, faz `tasks.create(..., chain)`.
  - **Contrato:** o `drain` acrescenta `TASK_CONTRACT` à descrição no `dispatchTask`.
  - **Hermes:**
    - `dispatch_task` trata o campo `refused`;
    - `list_tasks` acrescenta ` ← #<parentTaskId>` depois de `#id`;
    - a descrição da ferramenta `dispatch_task` ganha uma frase: "Refused when it would loop, go deeper than 4 levels, exceed 20 tasks in one chain, or follow 3 recent failures; the refusal explains what to do."
- [ ] **Passo 4:** rodar os testes da tarefa, a suíte do servidor (`npx vitest run`) e `npx tsc --noEmit -p .`. Esperado: PASS. Os testes de tempo conhecidos (`history-search`, `hermes-mode`, `undo-rewind`) podem falhar sob carga; se falharem, rode-os isolados.
- [ ] **Passo 5: commit** `feat(delegação): recusas na cadeia, contrato da tarefa e cadeia no list_tasks`.

---

### Task 3: web — a cadeia no painel de tarefas

**Arquivos:**
- Modificar: `web/src/api.ts:271-284` (tipo `Task`)
- Modificar: `web/src/components/TasksPanel.tsx` (cabeçalho do cartão, perto das linhas 63-66)
- Modificar: i18n (`tasks.parentOf`)
- Testar: o teste existente do `TasksPanel` (ou criar `web/src/test/tasks-panel-chain.test.tsx`)

**Interfaces:**
- Consome: `parentTaskId`, `rootTaskId` e `depth`, que chegam do servidor no `GET /api/orchestrator/tasks` e no WS `task_update`.

- [ ] **Passo 1: testes que falham**
  - Um cartão com `parentTaskId 9` mostra o rótulo `#12 ← #9`, com o `title` traduzido "criada pela tarefa #9" / "created by task #9" / "creada por la tarea #9".
  - Um cartão com `parentTaskId` nulo não mostra seta.
- [ ] **Passo 2:** rodar `cd web && npx vitest run <arquivo>`. Esperado: FAIL.
- [ ] **Passo 3: implementar.** Só tokens de tema, sem animação.
- [ ] **Passo 4:** rodar `cd web && npx vitest run && npx tsc --noEmit -p .`. Esperado: PASS.
- [ ] **Passo 5: commit** `feat(delegação): a cadeia no painel de tarefas`.

---

### Task 4: o pacote do turno e a cópia escondida

**Arquivos:**
- Criar: `server/src/delegate/turn-packet.ts`
- Modificar: `server/src/branch/side.ts` (a vaga escondida) e `server/src/branch/service.ts` (expor ao app)
- Testar: `server/test/turn-packet.test.ts` (novo) e `server/test/side-copy.test.ts` (novo, com o `SideFake` de `branch-side.test.ts`)

**Interfaces:**
- Produz, em `turn-packet.ts`:
  ```ts
  export const PACKET_MAX_CHARS = 20_000
  export const PACKET_TOOL_RESULT_MAX = 400
  export function buildTurnPacket(events: AgentEvent[]): string | null   // null = nada do turno
  export async function readTurnPacket(engine: Engine, projectPath: string, engineSessionId: string, turnStartedAt: number): Promise<string | null>
  ```
  O pacote, em inglês:
  ```
  === the turn in progress (not finished yet) ===
  Started with: <a mensagem que abriu o turno>
  Tool: <nome> <input resumido em 1 linha> → <resultado cortado em 400>
  …
  Last text from the assistant: <último texto>
  ```
  Quando passa de `PACKET_MAX_CHARS`, tira as linhas de ferramenta mais antigas primeiro. A linha "Started with" e o último texto nunca saem. `readTurnPacket` lê com `readPage` (`server/src/history-page.ts:33`) e filtra os eventos com timestamp maior ou igual a `turnStartedAt`.
- Produz, em `SideService`:
  ```ts
  answerAsCopy(projectId: number, engine: string, question: string, opts: { packet: string | null; timeoutMs: number }): Promise<{ answer: string; takenAt: string }>
  ```
  - **Vaga própria:** um segundo `Map` com chave `${projectId}:${engine}`, sem `side_state` nem `side_event` na rede e sem coluna.
  - **Recusas:** lança `UserError('copy_busy')` se a vaga escondida já está ocupada, e `UserError('copy_unsupported')` para Kimi.
  - **Escolha do modo:** nativa quando há corte. Quando não há corte (primeiro turno), em vez do `no_conversation` de hoje, abre em `seed` com o pacote como contexto.
  - **Primeira mensagem:** `preâmbulo + "\n\n" + (packet ?? '') + "\n\n=== question ===\n" + question`, com o preâmbulo exato do design.
  - **Resposta:** espera o `result` do turno da cópia e devolve `resultText`, com `takenAt` = hora da pergunta em ISO.
  - **Fechamento:** sempre fecha (`closeSide` + `cleanupSideTrace` + `removeSideThread`) no fim, no erro e no prazo. Ao estourar o prazo, lança `Error('timed out waiting for the copy to answer')`.

- [ ] **Passo 1: testes que falham**
  - **`turn-packet`:**
    - a ordem das linhas;
    - o corte de 400 no resultado;
    - estouro dos 20 000 tirando as linhas de ferramenta mais antigas e mantendo "Started with" e o último texto;
    - lista vazia dá `null`.
  - **`side-copy`:**
    - responde e fecha: sem thread sobrando, e `snapshot` da vaga da `/side` continua `null`;
    - a cópia abre mesmo com a `/side` do operador aberta, e a `/side` continua viva;
    - uma segunda pergunta com a vaga ocupada dá `copy_busy`;
    - Kimi dá `copy_unsupported`;
    - sem corte, abre em `seed` e a primeira mensagem contém o pacote;
    - **o prazo** (`timeoutMs: 50`, com o fake sem resposta): a promessa rejeita com o texto do prazo, e a sessão da cópia recebe `stop` e é limpa;
    - as opções da sessão da cópia não têm `hermes` e têm `readOnly: true`.
- [ ] **Passo 2:** rodar `cd server && npx vitest run test/turn-packet.test.ts test/side-copy.test.ts`. Esperado: FAIL.
- [ ] **Passo 3: implementar.** Reaproveitar `launch`, `base`, `cutFn`, `collect` e `closeSide` do `side.ts`, sem mudar o comportamento da `/side` (os testes atuais de `branch-side` têm de continuar verdes).
- [ ] **Passo 4:** rodar os testes da tarefa, mais `test/branch-side.test.ts`, `test/branch-routes.test.ts` e `npx tsc --noEmit -p .`. Esperado: PASS.
- [ ] **Passo 5: commit** `feat(perguntas): cópia escondida com o pacote do turno em andamento`.

---

### Task 5: a pergunta ao ocupado, o aviso ao principal e a profundidade das perguntas

**Arquivos:**
- Modificar: `server/src/routes/hermes.ts` (`POST /api/hermes/ask`)
- Modificar: `server/src/claude/manager.ts` (um acessor público para saber se o alvo está ocupado e qual é a sessão dele; não muda o `askAgent` existente)
- Criar: `server/src/delegate/copy-notice.ts` (fila em memória dos avisos e o provedor do próximo envio)
- Modificar: `server/src/delegate/texts.ts`, `server/src/hermes/run-hermes.ts` (`ask_agent` envia `fromEngine` e trata o `refused`; a descrição da ferramenta muda) e `server/src/app.ts` (ligações, incluindo a referência tardia ao serviço de ramos, como o `goal`)
- Testar: `server/test/routes-hermes.test.ts`, `server/test/copy-notice.test.ts` (novo) e o teste de texto do hermes

**Interfaces:**
- Consome: `answerAsCopy` e `readTurnPacket` (Task 4).
- Produz:
  - `ASK_MAX_DEPTH = 4`, em `delegate/chain.ts`. Um mapa em memória `answering: Map<localId, level>` grava o nível enquanto o turno da pergunta dura. É preenchido quando a pergunta é entregue à sessão principal e apagado no fim do turno dela.
  - **A rota `/api/hermes/ask`** ganha `fromEngine` no corpo. Ela calcula o nível da nova pergunta: o nível do terminal que pergunta, se ele está respondendo a uma pergunta, mais 1. Se passar de `ASK_MAX_DEPTH`, responde 200 com `{ refused: true, reason: 'depth', message: 'Refused: this chain of questions is already 4 levels deep. Answer with what you know or use dispatch_task.' }`.
  - **Fluxo da rota:**
    - **alvo ocioso:** o `askAgent` de hoje;
    - **alvo ocupado** (há sessão viva e todas as que o `accept` aceita estão `working`):
      1. `readTurnPacket`;
      2. `answerAsCopy(..., { timeoutMs: 120_000 })`;
      3. responde `{ answer: '[Answered by a copy of <Projeto>\'s conversation taken at HH:MM]\n' + resposta }`;
      4. enfileira o aviso.
    - **`copy_busy`:** responde 400 com `'busy answering another question; retry later or use dispatch_task'`.
    - **`copy_unsupported`:** responde 400 com o texto de busy de hoje (`'target agent is busy; try again shortly'`).
  - **Em `copy-notice.ts`:**
    - `createCopyNotices(deps: { manager; nextSend: () => NextSend | undefined; holds })` com `add(projectId, engine, item: { from: string; question: string; answer: string })` e um provedor `{ name: 'copy-answers', slot: 4, offer(ctx) }`.
    - O provedor entrega com `manager.sendAsClaudinei` o texto `copyNoticeText(items)` de `texts.ts`, com cada item no formato exato do design e pergunta e resposta cortadas em 4000.
    - O `add` chama `nextSend.poke(projectId, engine)`.

- [ ] **Passo 1: testes que falham**
  - **Alvo ocupado** (fake `demorada` na principal) e cópia falsa respondendo "x": a resposta começa com `[Answered by a copy of B's conversation taken at ` e contém `x`.
  - **Fim do turno principal:** o terminal B recebe `[Claudinei: question answered by a copy] A asked: "…". A copy of your conversation answered: "x". If this is wrong or out of date given what you are doing now, send the correction to A with dispatch_task.`
  - **Turno principal que termina antes de a cópia responder:** o aviso sai mesmo assim, porque o `add` cutuca e o terminal já está livre.
  - **Resultado de tarefa e aviso da cópia pendentes juntos:** os dois chegam, um sem apagar o outro.
  - **Pergunta de nível 5:** recebe o texto de recusa de profundidade.
  - **Alvo ocioso:** continua como hoje (`eco: …`), sem cópia e sem aviso.
  - **Ferramenta `ask_agent` diante de `{ refused: true }`:** devolve a `message` como texto.
- [ ] **Passo 2:** rodar `cd server && npx vitest run test/routes-hermes.test.ts test/copy-notice.test.ts`. Esperado: FAIL.
- [ ] **Passo 3: implementar.** A descrição nova do `ask_agent` troca a frase do "busy" por: "When the target is in the middle of a turn, a read-only copy of its conversation answers instead, and the original is told afterwards."
- [ ] **Passo 4:** rodar `cd server && npx vitest run` e `npx tsc --noEmit -p .`. Esperado: a suíte inteira verde, com a mesma ressalva dos testes de tempo.
- [ ] **Passo 5: commit** `feat(perguntas): cópia responde ao ocupado, aviso ao principal e profundidade`.

---

### Task 6: verificação de ponta a ponta

- [ ] **Passo 1:** rodar as duas suítes inteiras e os `tsc` do servidor e do web.
- [ ] **Passo 2: sonda na CLI real**, numa pasta temporária, com o `claude` instalado e `--model haiku`. Duas sessões de teste via `buildClaudeArgs`:
  - a principal recebe um pedido longo (por exemplo, "rode `sleep 20` e depois diga ok");
  - durante esse turno, `answerAsCopy` pergunta "what are you doing right now?".

  Confirmar:
  - a resposta cita o `sleep 20`, o que mostra que o pacote do turno chegou;
  - a cópia foi fechada, sem processo `claude` sobrando dela.
- [ ] **Passo 3:** relatar ao controlador. O merge, o build e o reinício só acontecem com a decisão do Danilo.
