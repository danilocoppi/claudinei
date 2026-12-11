# Ações sobre o trecho e pendências — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Selecionar um trecho da conversa e agir sobre ele (citar, conversar sobre, explicar, escolher, sim/não, feito), com marcas de pendência/feito guardadas no servidor e reunidas no cartão "Esperando você".

**Architecture:** Entrega 1 é só web: helpers puros de seleção, um canal no store pelo qual o menu pede ao `ChatInput` para citar ou enviar (o `ChatInput` continua dono do envio: fila, cache frio, entrada no meio do turno), etiquetas de "Conversar sobre" e o menu/barrinha. Entrega 2 acrescenta a tabela `operator_marks` com rotas e difusão por websocket, a pintura pela CSS Custom Highlight API e o cartão "Esperando você" com os itens do operador.

**Tech Stack:** React + TypeScript + zustand + vitest/testing-library (web); Fastify + better-sqlite3 + vitest (server).

**Spec:** `docs/superpowers/specs/2026-12-11-acoes-sobre-trecho-e-pendencias-design.md`

## Global Constraints

- Desempenho sem GPU: nada de redesenhar markdown para pintar marcas; pintura agendada (uma por vez), nunca a cada evento de streaming.
- Textos de interface em pt-BR, en e es; `web/src/test/i18n.test.tsx` precisa passar.
- Trecho acima de **4.000** caracteres: ações que enviam ficam desligadas com o motivo; Copiar, Citar e responder e Conversar sobre seguem.
- Mensagens enviadas (pt-BR; en/es pela interface): `<citação>\n\nExplique melhor este trecho.` · `<citação>\n\nDetalhe este trecho.` · `<citação>\n\nDê um exemplo concreto deste trecho.` · `<citação>\n\nPor quê?` · `Vou de (b): <resto>` / `Vou de: <trecho>` · `<citação>\n\nSim.` / `<citação>\n\nNão.` · `Feito: <trecho>`. Citação = cada linha prefixada com `> `.
- Meio do turno: Sim, Não, Escolher e Feito e avisar seguem o Enter (entram no turno se o motor tem `midTurnInput`, senão fila); Explicar, Detalhar, Exemplo e Por quê? vão sempre para a fila.
- Ações que enviam nunca tocam no rascunho do campo nem nas etiquetas.
- Sem seleção na conversa, o clique direito é nativo (sem `preventDefault`).
- Servidor: Node 24 (`PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH`). Web: Node padrão.
- Nunca reiniciar o serviço. Commits só com os arquivos da tarefa.

## Review Focus

1. Seleção que pega texto de uma mensagem e de um cartão de ferramenta, ou de duas mensagens: só Copiar, Citar e Conversar sobre; nenhuma ação de marca. (Teste na Tarefa 1.)
2. Rascunho digitado + ação que envia + cache frio: o aviso segura a **ação**; "Enviar assim" manda a ação, e o rascunho continua intacto no campo. (Teste na Tarefa 2.)
3. Trecho com negrito, código inline e quebra de parágrafo, repetido duas vezes na mensagem: a marca acha o trecho certo pelo contexto antes/depois. (Teste na Tarefa 8.)
4. Agente manda de novo o mesmo "Esperando você" com o item já marcado como feito: continua marcado; tira o item: a marca some do cartão; "Descartar" o Acompanhamento não apaga itens do operador. (Teste na Tarefa 10.)
5. Kimi trabalhando + "Sim": vai para a fila; Claude trabalhando + "Explicar melhor": vai para a fila, não entra no turno. (Teste na Tarefa 2.)

## Comandos

- Web, um arquivo: `cd web && npx vitest run src/test/<arquivo>`
- Server, um arquivo: `cd server && PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH npx vitest run test/<arquivo>`
- Tipos: `cd web && npx tsc --noEmit -p .` · `cd server && PATH=…24…:$PATH npx tsc --noEmit -p .`

---

# Entrega 1 — Menu sobre a seleção

### Task 1: Helpers puros de seleção e das mensagens

**Files:**
- Create: `web/src/chat/selection.ts`
- Test: `web/src/test/selection.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const QUOTE_LIMIT = 4000
  export interface ChatSelection {
    text: string            // Selection.toString(), trim
    entryKeys: string[]     // data-key das .chat-entry tocadas, em ordem
    single: boolean         // uma mensagem só e tudo dentro de [data-msg-text]
    prefix: string          // até 32 caracteres antes, no texto da mensagem (só se single)
    suffix: string          // até 32 depois (só se single)
  }
  export function readChatSelection(root: HTMLElement, sel: Selection | null): ChatSelection | null
  export function toQuote(text: string): string
  export function optionLabel(text: string): { label: string; rest: string } | null
  export function isQuestion(text: string): boolean
  export type SendActionId = 'explain' | 'detail' | 'example' | 'why' | 'choose' | 'yes' | 'no' | 'doneNotify'
  export function actionMessage(id: SendActionId, text: string, t: TFunction): string
  export function actionMode(id: SendActionId): 'enter' | 'queue'
  ```
- Elegível = os dois extremos da seleção dentro de algum `[data-msg-text]` que está dentro de `root`. `null` quando vazia ou quando nenhum extremo está em `[data-msg-text]`. Extremos em mensagens diferentes, ou um fora de `[data-msg-text]`: `single: false`.

- [ ] **Step 1: Testes que falham**
  - `toQuote('a\nb')` → `'> a\n> b'`.
  - `optionLabel`: `'(b) Só marca'` → `{label:'(b)', rest:'Só marca'}`; também `'b) x'`, `'b. x'`, `'B) x'`, `'1. x'`, `'1) x'`, `'(1) x'`, `'Opção 2: x'`, `'Option 2 x'`, `'Opción 2 x'`; `'banana'` → `null`.
  - `isQuestion('Faço o merge?')` true; `'Faço.'` false; `'Faço?  '` true.
  - `actionMessage('choose', '(b) Só marca', t)` → `'Vou de (b): Só marca'`; sem rótulo → `'Vou de: banana'`; `'explain'` → `'> x\n\nExplique melhor este trecho.'`; `'doneNotify'` → `'Feito: x'`.
  - `actionMode`: yes/no/choose/doneNotify → `'enter'`; explain/detail/example/why → `'queue'`.
  - `readChatSelection` (DOM montado à mão com duas `.chat-entry[data-key]`, cada uma com `[data-msg-text]`, e um cartão de ferramenta sem o atributo): seleção dentro de uma mensagem → `single: true`, `entryKeys` com uma chave, `prefix`/`suffix` certos; seleção atravessando duas mensagens → `single:false` e duas chaves; um extremo no cartão de ferramenta → `single:false`; seleção fora de `root` → `null`.
- [ ] **Step 2:** Rodar `npx vitest run src/test/selection.test.ts` → FAIL (módulo não existe).
- [ ] **Step 3:** Implementar. Textos das mensagens vêm de chaves i18n novas `selection.msg.*` nos três idiomas.
- [ ] **Step 4:** Rodar → PASS. Rodar `src/test/i18n.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat: helpers da seleção na conversa e textos das ações`.

### Task 2: Canal do store para citar e enviar pelo ChatInput

**Files:**
- Modify: `web/src/store.ts` (estado + ações novas)
- Modify: `web/src/components/ChatInput.tsx` (extrair o despacho; consumir pedidos; aviso de cache frio com texto retido)
- Test: `web/src/test/chatinput-actions.test.tsx`

**Interfaces:**
- Consumes: `actionMode` (Task 1).
- Produces (store):
  ```ts
  export type FieldRequest =
    | { id: number; kind: 'quote'; text: string }                       // insere citação no campo
    | { id: number; kind: 'send'; text: string; mode: 'enter' | 'queue' } // envia sem tocar no campo
  fieldRequests: Record<string /*localId*/, FieldRequest | undefined>
  requestField(localId: string, req: Omit<FieldRequest, 'id'>): void
  consumeFieldRequest(localId: string, id: number): void
  ```
- No `ChatInput`: extrair de `send()` uma `dispatchText(out: string, opts: { viaQueue: boolean; fromField: boolean })` com a parte de cache frio → fila → `send_message`. Com `fromField: false` ela não limpa `text`, `attachments` nem `histIdx`, e numa falha da fila não devolve nada ao campo (mostra `queueError`). O estado `coldAsk` ganha `held?: string`: quando presente, "Enviar assim" manda `held`, e não o campo. `mode: 'queue'` → `viaQueue: true`; `mode: 'enter'` → `viaQueue: false` (o `enterQueues` de hoje decide).
- `kind: 'quote'`: campo vazio → `toQuote(t) + '\n\n'`; com texto → `texto + '\n\n' + toQuote(t) + '\n\n'`; foco no campo com o cursor no fim.

- [ ] **Step 1: Testes que falham** (no estilo de `chatinput-queue.test.tsx` / `chatinput-cold-cache.test.tsx`):
  - `quote` com campo vazio e com rascunho "oi" → valores exatos acima; nada é enviado.
  - `send` mode `enter`, sessão Claude ociosa, rascunho "rascunho" → `ws.send` com o texto da ação; o campo continua "rascunho"; aparece o balão otimista.
  - Claude trabalhando: `send` mode `enter` ("Sim") → `send_message` (entra no turno); `send` mode `queue` → `addToQueue` com via `'alt-enter'`; campo intacto nos dois.
  - Kimi trabalhando (`midTurnInput` falso): `send` mode `enter` → `addToQueue` com via `'enter-busy'`.
  - Cache frio com rascunho "rascunho": `send` → aparece o aviso; "Enviar assim" manda o texto da ação; o campo continua "rascunho".
  - Falha do `addToQueue` num `send`: campo intacto e o erro da fila aparece.
  - Pedido consumido não roda duas vezes (re-render).
- [ ] **Step 2:** Rodar `npx vitest run src/test/chatinput-actions.test.tsx` → FAIL.
- [ ] **Step 3:** Implementar store + `dispatchText` + efeito que consome `fieldRequests[localId]`.
- [ ] **Step 4:** Rodar o arquivo novo e todos os `src/test/chatinput-*.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat: ChatInput atende pedidos de citar e enviar vindos do menu`.

### Task 3: Etiquetas de "Conversar sobre"

**Files:**
- Create: `web/src/chat/refChips.ts`, `web/src/components/RefChips.tsx`
- Modify: `web/src/components/ChatInput.tsx`, `web/src/styles.css`
- Test: `web/src/test/ref-chips.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface RefChip { id: string; text: string }
  export const useRefChips: UseBoundStore<…>  // { chips: Record<localId, RefChip[]>; add(localId, text); remove(localId, id); clear(localId) }
  export function expandRefs(chips: RefChip[], typed: string): string
  ```
- Persistência em `localStorage` na chave `claudinei.refChips`, gravada a cada mudança e lida na carga (mesmo tempo de vida do rascunho).
- `expandRefs`: citações (`toQuote`) na ordem de adição, separadas por `\n\n`, depois `\n\n` + texto digitado (sem o texto: só as citações).
- No `ChatInput`: etiquetas acima do campo, com as primeiras palavras (até 40 caracteres + `…`), um × e o trecho inteiro no `title`; clique (ou toque) na etiqueta abre um balão com o trecho inteiro, porque no celular não há `title`. Enviar com etiquetas e campo vazio é permitido. Enviar (Enter, botão, fila) expande e limpa as etiquetas. Comando `!` e `/side`/`/fork` ignoram as etiquetas e as mantêm.

- [ ] **Step 1: Testes que falham:** `expandRefs` com 0, 1 e 2 etiquetas, com e sem texto; add + reload (novo módulo lendo o localStorage) mantém; × remove; Enter com uma etiqueta e "e isto?" manda `'> a\n\ne isto?'` e limpa as etiquetas; Enter com etiqueta e campo vazio manda só a citação; trocar de terminal e voltar mantém as etiquetas do primeiro; clique na etiqueta mostra o trecho inteiro.
- [ ] **Step 2:** Rodar → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar o arquivo e `src/test/chatinput-*.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat: etiquetas de Conversar sobre no campo`.

### Task 4: Enviar "à parte" para a conversa lateral

**Files:**
- Create: `web/src/branch/aside.ts`
- Test: `web/src/test/aside.test.ts`

**Interfaces:**
- Consumes: `openSide`, `sendSide` (`web/src/branch/api.ts`), `useSideStore` (`web/src/branch/sideStore.ts`), `progressKey`, `useColumnStore.getState().selectView('side')`.
- Produces:
  ```ts
  export type AsideState = 'none' | 'idle' | 'busy'
  export function asideState(view: SideView | undefined): AsideState  // busy = status 'working'
  export async function sendAside(projectId: number, engine: string, text: string): Promise<void>
  ```
- `none` → `openSide(projectId, engine, text)` e registra a lateral no `useSideStore`, como `runBranchCommand` faz; `idle` → `sendSide`; `busy` → lança erro (o menu não deixa chegar aqui). Nos dois casos de envio, `selectView('side')`.

- [ ] **Step 1: Testes que falham:** sem lateral → `openSide` com o texto e sem `replace`; lateral parada → `sendSide`, sem `openSide`; lateral trabalhando → rejeita e não chama nenhuma das duas; a coluna vai para a aba Lateral.
- [ ] **Step 2:** FAIL → **Step 3:** implementar → **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: envio à parte para a conversa lateral`.

### Task 5: Menu do clique direito

**Files:**
- Create: `web/src/components/SelectionMenu.tsx`, `web/src/chat/useSelectionMenu.ts`
- Modify: `web/src/components/MessageBlock.tsx` (`data-msg-text` no contêiner do texto do `AssistantMarkdown` e do balão do operador), `web/src/components/ChatView.tsx` (liga o hook ao scroller da conversa principal), `web/src/styles.css`, i18n
- Test: `web/src/test/selection-menu.test.tsx`

**Interfaces:**
- Consumes: Tasks 1–4; `ViewportPopover`; `copyText` de `web/src/clipboard.ts` (ou o helper de cópia que o projeto já usa).
- Produces:
  ```ts
  export interface SelectionMenuState { x: number; y: number; selection: ChatSelection }
  export function useSelectionMenu(scrollerRef: RefObject<HTMLElement | null>, localId: string): { menu: SelectionMenuState | null; open(s: SelectionMenuState): void; close(): void }
  export function SelectionMenu(props: { state: SelectionMenuState; localId: string; onClose(): void }): JSX.Element
  ```
- O `useSelectionMenu` escuta `contextmenu` no scroller: com `readChatSelection` não nulo, `preventDefault` e abre o menu; sem ele, não faz nada. Tecla ContextMenu e Shift+F10 com seleção abrem o menu na posição do fim da seleção. Fecha com Esc, rolagem do scroller, troca de `activeLocalId` e ao acionar.
- Itens, nesta ordem: Copiar · Citar e responder · Conversar sobre · — · Explicar melhor · Explicar à parte · Detalhar · Detalhar à parte · Dar um exemplo · Por quê? · — · Escolher (rótulo) / Escolher esta · Sim · Não (só se `isQuestion`).
- Desligado com motivo (`title` + `aria-disabled`): ações que enviam com texto > `QUOTE_LIMIT`; "à parte" com a lateral `busy`; tudo, menos Copiar, Citar e Conversar sobre, quando `single` é falso.
- Setas percorrem os itens e Enter aciona (role `menu`/`menuitem`).

- [ ] **Step 1: Testes que falham:** clique direito sem seleção → `defaultPrevented` falso e nenhum menu; com seleção numa mensagem → menu com os itens na ordem; seleção atravessando duas mensagens → só Copiar, Citar e Conversar sobre ativos; "Escolher (b)" aparece para `(b) x`; Sim/Não só para pergunta; texto de 4.001 caracteres → Explicar desligado e Citar ativo; Explicar → `requestField` com `kind:'send'`, `mode:'queue'` e o texto exato; Sim → `mode:'enter'`; Citar → `kind:'quote'`; Conversar sobre → `useRefChips.add`; Explicar à parte com lateral `busy` → desligado; Esc fecha; a conversa lateral (`SideColumn`) não abre o menu.
- [ ] **Step 2:** FAIL → **Step 3:** implementar → **Step 4:** PASS; rodar também `src/test/messageblock-*.test.tsx`, `src/test/chat-virtual*.test.tsx` e `src/test/perf-render.test.tsx`.
- [ ] **Step 5:** Commit `feat: menu de ações sobre o trecho selecionado`.

### Task 6: Barrinha de toque

**Files:**
- Create: `web/src/components/SelectionBar.tsx`
- Modify: `web/src/chat/useSelectionMenu.ts`, `web/src/components/ChatView.tsx`, `web/src/styles.css`
- Test: `web/src/test/selection-bar.test.tsx`

**Interfaces:**
- Consumes: Task 5 (`SelectionMenu` reaproveitado para o "Mais").
- Comportamento: em `pointer: coarse` (via `matchMedia`), `selectionchange` com debounce de **300 ms** e seleção elegível → barrinha abaixo do retângulo da seleção (acima se não couber), com Citar · Conversar sobre · Explicar · Mais. "Mais" abre o `SelectionMenu` completo. Some quando a seleção some ou a conversa rola. Em `pointer: fine` nunca aparece.

- [ ] **Step 1: Testes que falham** (fake timers + `matchMedia` simulado): coarse + seleção → barrinha após 300 ms e não antes; fine → nunca; seleção limpa → some; "Mais" abre o menu completo; Explicar na barrinha → mesmo `requestField` da Task 5.
- [ ] **Step 2:** FAIL → **Step 3:** implementar → **Step 4:** PASS; rodar `src/test/mobile-layout.test.ts`.
- [ ] **Step 5:** Commit `feat: barrinha de ações na seleção por toque`.

---

# Entrega 2 — Marcas e pendências

### Task 7: Tabela, serviço e rotas das marcas

**Files:**
- Modify: `server/src/db.ts` (tabela nova), `server/src/app.ts` (registrar rotas)
- Create: `server/src/operator-marks.ts`, `server/src/routes/operator-marks.ts`
- Test: `server/test/operator-marks.test.ts`, `server/test/operator-marks-routes.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface OperatorMark {
    id: number; projectId: number; engine: string
    engineSessionId: string | null; pos: number | null
    quote: string; prefix: string; suffix: string
    origin: 'message' | 'agent_waiting'; state: 'open' | 'done'
    everOpen: boolean          // já foi pendência aberta (decide o Reabrir)
    createdAt: string; doneAt: string | null
  }
  export function createMarksService(db: Db): {
    list(projectId: number, engine: string): OperatorMark[]
    create(input: Omit<OperatorMark, 'id' | 'createdAt' | 'doneAt' | 'everOpen'>): OperatorMark
    setState(id: number, state: 'open' | 'done'): OperatorMark
    reopen(id: number): OperatorMark | null   // everOpen → open; senão apaga e devolve null
    setPos(id: number, pos: number): boolean  // só grava se pos for null
    remove(id: number): void
    clearDone(projectId: number, engine: string): number
  }
  ```
- Tabela `operator_marks` com as colunas acima (`ever_open` INTEGER, `CHECK` nos enums), índice em `(project_id, engine)`, `ON DELETE CASCADE` do projeto.
- Rotas (todas com `requireProjectAccess`; a marca precisa ser do projeto, senão 404):
  - `GET /api/projects/:id/marks?engine=` → `{ marks }`
  - `POST /api/projects/:id/marks` body `{ engine, engineSessionId?, pos?, quote, prefix?, suffix?, origin, state }` → a marca
  - `PATCH /api/projects/:id/marks/:markId` body `{ state }` | `{ reopen: true }` | `{ pos }` → `{ mark | null }`
  - `DELETE /api/projects/:id/marks/:markId`
  - `DELETE /api/projects/:id/marks?engine=&state=done` → `{ removed }`
- Validação: `quote` com 1 a 4.000 caracteres; `prefix`/`suffix` com até 32; `engine` não vazio; `origin`/`state` nos enums; `pos` inteiro ≥ 0. Fora disso, 400.
- Toda mudança difunde `{ type: 'operator_marks', projectId, engine, marks }` (a lista inteira do terminal) por `deps.broadcast`, como `routes/progress.ts`.

- [ ] **Step 1: Testes que falham** (serviço em `openDb(':memory:')`; rotas no molde de `progress-routes.test.ts`):
  - criar/listar por terminal (outro motor não aparece);
  - `setState('done')` preenche `doneAt`;
  - `reopen` de marca com `everOpen` → volta a `open`; sem `everOpen` → apagada e `null`;
  - `setPos` grava uma vez e ignora a segunda;
  - `clearDone` só apaga os feitos;
  - rotas: 400 com quote vazio ou de 4.001 caracteres; 404 com marca de outro projeto; usuário sem acesso ao projeto → 403; cada mudança difunde a lista.
- [ ] **Step 2:** Rodar os dois arquivos → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** PASS + `npx tsc --noEmit -p .` do server.
- [ ] **Step 5:** Commit `feat: marcas do operador no banco, com rotas e difusão`.

### Task 8: Marcas no web — store, sincronia, âncora e pintura

**Files:**
- Create: `web/src/marks/api.ts`, `web/src/marks/useMarks.ts`, `web/src/marks/anchor.ts`, `web/src/marks/paint.ts`
- Modify: `web/src/store.ts` (estado + mensagem `operator_marks` do ws), `web/src/types.ts` (`OperatorMark` espelhando o server), `web/src/components/ChatView.tsx` (agenda a pintura junto da busca no `rangeChanged`), `web/src/styles.css` (`::highlight(op-mark-open)`, `::highlight(op-mark-done)`)
- Test: `web/src/test/marks-anchor.test.ts`, `web/src/test/marks-sync.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  // api.ts
  fetchMarks(projectId, engine): Promise<OperatorMark[]>
  createMark(projectId, body): Promise<OperatorMark>
  patchMark(projectId, id, body: { state } | { reopen: true } | { pos }): Promise<OperatorMark | null>
  deleteMark(projectId, id): Promise<void>
  clearDoneMarks(projectId, engine): Promise<number>
  // store
  marks: Record<string /*progressKey*/, OperatorMark[]>
  setMarks(projectId: number, engine: string, marks: OperatorMark[]): void
  // useMarks.ts
  useMarks(projectId: number, engine: string): OperatorMark[]
  useMarksSync(projectId: number, engine: string): void      // GET na montagem e no reconectar
  useMarksForPos(projectId, engine, engineSessionId, pos: number | undefined): OperatorMark[]
  // anchor.ts
  findQuoteRange(entry: Element, quote: string, prefix: string, suffix: string): Range | null
  // paint.ts
  useMarksHighlight(rootRef: RefObject<HTMLElement | null>, marks: OperatorMark[], engineSessionId: string | null,
                    onAnchor: (id: number, pos: number) => void): () => void
  ```
- `findQuoteRange`: junta os nós de texto de `[data-msg-text]` dentro de `entry` e compara **ignorando todo espaço em branco** (no quote e no texto), mapeando de volta para os offsets dos nós. Com mais de uma ocorrência, escolhe a que tem `prefix` (fim) e `suffix` (começo) iguais, sem espaços; sem desempate, a primeira.
- Pintura: só na `.chat-entry` do scroller principal cuja `keyPos(data-key) === mark.pos` e na mesma `engineSessionId`. Dois highlights por estado. Sem `CSS.highlights`, não pinta. Agendada como `useFindHighlight` (uma pendente por vez, espera de 120 ms), disparada quando mudam as marcas ou pelo `rangeChanged`. Nunca por evento de streaming.
- Âncora tardia: marca com `pos` nulo, `origin:'message'` e a mesma `engineSessionId` → procura nas entradas com `keyPos` definido. Achou em exatamente uma → `onAnchor(id, pos)`, que chama `patchMark({pos})` uma vez por id (em voo deduplicado).

- [ ] **Step 1: Testes que falham:**
  - `findQuoteRange` com `**negrito**`, `` `código` `` e dois parágrafos no DOM, quote vindo de `toString()` → acha;
  - trecho repetido duas vezes, com prefix/suffix da segunda → devolve a segunda;
  - não achou → `null`;
  - mensagem ws `operator_marks` atualiza `useMarks`;
  - pintura chama `CSS.highlights.set('op-mark-open', …)` (API simulada) só para a entrada do `pos` certo;
  - marca sem `pos` achada numa entrada confirmada → `patchMark` com o `pos` uma vez só, mesmo com duas pinturas.
- [ ] **Step 2:** FAIL → **Step 3:** implementar → **Step 4:** PASS + `src/test/chat-find.test.tsx` + `src/test/perf-render.test.tsx`.
- [ ] **Step 5:** Commit `feat: marcas no web, com âncora e pintura`.

### Task 9: Ações de marca no menu e contador na mensagem

**Files:**
- Modify: `web/src/components/SelectionMenu.tsx`, `web/src/chat/useSelectionMenu.ts`, `web/src/components/MessageBlock.tsx` (contador ao lado do Forward), i18n, `web/src/styles.css`
- Test: `web/src/test/selection-marks.test.tsx`

**Interfaces:**
- Consumes: Tasks 5, 7 e 8; `requestField` (Task 2) para o "Feito e avisar".
- Itens novos (só com `single: true`), depois de um separador: Adicionar às pendências · Feito · Feito e avisar, quando o trecho não tem marca. Com o trecho dentro de uma marca: Feito / Feito e avisar (se `open`) · Reabrir (se `done`) · Remover marca.
- Criar marca: `createMark` com `engineSessionId` da sessão, `pos = keyPos(entryKeys[0])` (ou nulo), `quote`, `prefix` e `suffix` da seleção, e `origin:'message'`. Adicionar às pendências → `state:'open'`. Feito → `state:'done'`. "Feito e avisar" = Feito + `requestField({kind:'send', text: actionMessage('doneNotify', …), mode:'enter'})`.
- Clique direito sem seleção sobre um trecho pintado: testar o ponto contra `getClientRects()` dos `Range` das marcas daquela entrada; se cair numa, abre o menu daquela marca. Senão, menu nativo.
- Contador no rodapé da mensagem (`useMarksForPos`): `○ n` abertas e `✓ m` feitas, omitindo o zero; nada sem marcas. Clique → `useColumnStore.getState().selectView('progress')`.

- [ ] **Step 1: Testes que falham:** menu com seleção em mensagem única mostra as três ações de marca; em seleção de duas mensagens, não mostra; Adicionar → `createMark` com `state:'open'` e o `pos` da chave; "Feito e avisar" → `createMark` com done + `requestField` com `'Feito: x'` e `mode:'enter'`; clique direito sem seleção dentro de marca `done` → Reabrir e Remover; contador "○ 1 · ✓ 2"; clique no contador abre o Acompanhamento.
- [ ] **Step 2:** FAIL → **Step 3:** implementar → **Step 4:** PASS + `src/test/messageblock-*.test.tsx`.
- [ ] **Step 5:** Commit `feat: marcar trecho como pendência ou feito pelo menu`.

### Task 10: Cartão "Esperando você" com os itens do operador

**Files:**
- Create: `web/src/components/WaitingCard.tsx`
- Modify: `web/src/components/ProgressColumn.tsx`, `web/src/styles.css`, i18n
- Test: `web/src/test/waiting-card.test.tsx`

**Interfaces:**
- Consumes: Tasks 7–8 (`useMarks`, `createMark`, `patchMark`, `clearDoneMarks`); `requestField` (Task 2); `gotoHit`/`locateHit` da busca (`web/src/chat/findRun.ts`, `web/src/chat/find.ts`) como referência para rolar até uma posição.
- Produces: `WaitingCard({ projectId, engine, localId, agentItems }: { …; agentItems: string[] })`.
- Itens do agente: `agentItems` (de `progress.waiting`, ou `[]`) com caixinha. Feito se existe marca `origin:'agent_waiting'` com `quote` igual ao texto exato. Marca `agent_waiting` cujo texto não está em `agentItems` não aparece.
- Marcar item do agente: popover com "Feito" (`createMark` agent_waiting done) e "Feito e avisar" (o mesmo + `requestField` com `'Feito: <item>'` e `mode:'enter'`). Desmarcar → `deleteMark`.
- Itens do operador (`origin:'message'`): rótulo "seu"; caixinha alterna `setState`, sem perguntar. Clique no texto, se a marca tem `pos` e `engineSessionId` iguais aos da sessão → rola até a mensagem, pelo mesmo caminho do "ir a uma ocorrência" da busca (carrega páginas antigas se preciso). Sem âncora → texto sem link.
- Ordem: abertos (agente, depois operador) e, no fim, uma linha recolhida "Feitos (n)" que expande, com "Limpar feitos" (`clearDoneMarks`).
- `ProgressColumn`: o cartão aparece mesmo com `progress` nulo, quando há marcas; "Descartar" continua apagando só o Acompanhamento.

- [ ] **Step 1: Testes que falham:**
  - item do agente + "Feito" → `createMark` agent_waiting done; nada é enviado;
  - "Feito e avisar" → também `requestField` com `'Feito: Empacotar…'`;
  - progress novo com o mesmo texto → continua marcado;
  - progress sem o item → a marca não aparece;
  - "Descartar" com itens do operador → `clearProgress` chamado, `deleteMark` não, e o cartão continua com os itens do operador;
  - sem progress e com uma marca → o cartão aparece e o texto "vazio" não;
  - "Feitos (2)" recolhido e expandido; "Limpar feitos" chama `clearDoneMarks`.
- [ ] **Step 2:** FAIL → **Step 3:** implementar → **Step 4:** PASS + `src/test/progress-column.test.tsx`.
- [ ] **Step 5:** Commit `feat: pendências do operador no cartão Esperando você`.

### Task 11: Verificação final

- [ ] `cd web && npx tsc --noEmit -p .` e `npx vitest run` → tudo passa (falha por tempo: rodar o arquivo isolado; o que passar isolado é carga).
- [ ] `cd server && PATH=…24…:$PATH npx tsc --noEmit -p . && npx vitest run` → idem.
- [ ] Ensaio de ponta a ponta numa instância isolada (porta 9198, banco/uploads/speech em pasta temporária, ver memória "Verificar de ponta a ponta sem reiniciar"): selecionar, Citar, Conversar sobre, Explicar, Feito e o cartão. Sem reiniciar o serviço real.
