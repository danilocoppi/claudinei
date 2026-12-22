# Horário nas mensagens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** mostrar no chat a hora de cada mensagem, a troca de dia e a duração de cada turno.

**Architecture:** o servidor preenche `at` (ms) em cada evento, no leitor de histórico de cada motor e no envio ao vivo. A tela leva `at` para o item do chat e calcula dias e durações com uma função pura sobre a lista.

**Tech Stack:** TypeScript, Fastify, React, zustand, react-virtuoso, vitest, Intl.

**Spec:** docs/superpowers/specs/2026-12-22-horario-nas-mensagens-design.md

## Global Constraints

- Sem GPU: nenhum timer, nenhuma animação; o `memo` de `MessageBlock` e `ActionGroup` continua valendo (props novas só primitivas).
- Textos da tela em pt-BR, en e es; comentários em português com acentos.
- `at` ausente nunca quebra nem mostra texto vazio.
- Hora no fuso do aparelho; `Intl.DateTimeFormat` guardado por idioma, não criado a cada render.

## Review Focus

- Mensagem ao vivo confirmada pelo histórico: a hora troca de origem sem duplicar o item nem piscar.
- Página antiga carregada no topo: a linha de dia da antiga primeira mensagem some se o dia for o mesmo, e a rolagem não salta.
- Grupo de ações que atravessa a meia-noite: a linha de dia sai antes do nó seguinte.
- Turno interrompido, ou resposta em várias partes: uma duração só, na última parte.
- Busca por "14" (Ctrl+F) e seleção arrastada sobre duas mensagens: a hora não é pintada nem copiada.

---

### Task 1: O servidor informa a hora

**Files:**
- Create: `server/src/engine/event-time.ts`
- Modify: `server/src/claude/events.ts`, `server/src/claude/parser.ts`, `server/src/engine/codex/rollout.ts`, `server/src/engine/kimi/kimi-history.ts`, `server/src/engine/opencode/opencode-engine.ts` (`parseExport`), `server/src/delegate/turn-packet.ts` (`horaDe` passa a usar o módulo novo), `server/src/claude/manager.ts` (os dois `session_event`), `server/src/branch/deliver.ts` (`notice`), `server/src/branch/side.ts` (`pushEvent`)
- Test: `server/test/event-time.test.ts` (novo), os testes de histórico de cada motor, `server/test/manager.test.ts`

**Interfaces — Produces:**

```ts
// events.ts: `at?: number` (epoch em ms) nos tipos 'assistant', 'user' e 'system'
eventTime(raw: unknown): number | undefined            // timestamp ISO; time numérico; time.start; time.created; state.time.start. Segundos viram ms.
withTime<E extends AgentEvent>(event: E, at?: number): E   // devolve o MESMO objeto se já tem `at`, se `at` falta ou se o tipo não leva hora
```

- [ ] **Step 1: testes que falham**
  - `eventTime`: ISO, ms, segundos, `time` numérico (Kimi), as três formas do OpenCode, lixo → `undefined`.
  - Histórico: uma linha real de cada motor dá o `at` esperado. No OpenCode, a parte de texto do operador sem hora usa `info.time.created`, e a do assistente usa a hora da parte. `compacted` do Codex leva hora.
  - Ao vivo: evento sem hora sai do `manager` com `at` igual ao relógio; com hora, sai como veio; `stream` e `result` não ganham o campo.
  - A lateral guarda o evento com a hora com que o publicou.
- [ ] **Step 2:** rode; esperado: FAIL.
- [ ] **Step 3:** implemente. `at` só entra no objeto quando existe, para não mudar os `toEqual` de linhas sem data.
- [ ] **Step 4:** rode os arquivos tocados e mais `history-page`, `history-routes`, `history-tail`, `history-search`, os de `turn-packet`, `side` e `branch-deliver`; esperado: PASS, e `tsc` limpo.
- [ ] **Step 5:** commit `feat: cada evento da conversa leva a hora em que aconteceu`.

### Task 2: A tela mostra

**Files:**
- Create: `web/src/chat/times.ts`, `web/src/components/MessageTime.tsx`
- Modify: `web/src/types.ts` (`ClaudeEvent`, `ChatItem`), `web/src/chat/applyEvent.ts` (`keyed`), `web/src/store.ts` (`addLocalUserText`, `addLocalItem`, `shell_result`), `web/src/branch/sideStore.ts` (item de erro), `web/src/components/ChatView.tsx` (`renderNode`), `web/src/components/MessageBlock.tsx`, `web/src/components/HandoffCard.tsx`, `web/src/chat/findHighlight.ts`, `web/src/styles.css`, `web/src/i18n/{pt-BR,en,es}.ts`
- Test: `web/src/test/chat-times.test.ts` (novo), `web/src/test/message-time.test.tsx` (novo), `web/src/test/perf-render.test.tsx`

**Interfaces:**
- Consumes: `at?: number` nos eventos `assistant`, `user` e `system`.
- Produces:

```ts
type ChatItem = ChatItemBody & { key?: string; at?: number }
// times.ts
timeLabel(at: number, lang: string): string        // "14:32" | "2:32 PM"
fullLabel(at: number, lang: string): string        // data e hora com segundos
dayLabel(at: number, lang: string, now: number, t: TFunction): string
durationLabel(ms: number): string                  // "45 s", "9 min", "1 h 12 min"
timeline(nodes: ChatNode[], items: ChatItem[], working: boolean): { days: Map<number, number>; took: Map<number, number> }
// days: índice do nó → `at` do dia que a linha anuncia; took: índice do item → duração em ms
MessageTime({ at, took }: { at?: number; took?: number })
MessageBlock ganha a prop `took?: number`
```

Textos: `chat.took` = "levou {{duration}}" / "took {{duration}}" / "tardó {{duration}}"; `chat.today` = "Hoje, {{date}}" / "Today, {{date}}" / "Hoy, {{date}}"; `chat.yesterday` = "Ontem, {{date}}" / "Yesterday, {{date}}" / "Ayer, {{date}}".

Regras:
- `days` compara o dia de cada nó (primeiro item com hora) com o último dia anunciado, não com o item anterior.
- Abrem trecho, fora os de subagente: `user_text` do operador (nem `fromEngine`, nem marca de interrupção), `local_command`, `task_message`, `scheduled_message`, `system_note` e `claudinei_message`, menos `files_reverted` e `conversation_rewound`. `took` = `at` do último `assistant_text` principal do trecho − `at` de quem o abriu, só com os dois conhecidos e ≥ 1000 ms. O último trecho só conta com `working` falso.
- `MessageTime` é um `<button type="button" class="msg-time">` com `title` e `aria-label` da data completa; o clique alterna entre a hora e a data completa. `user-select: none`.
- Com hora escrita: bolhas de operador, tarefa, agendamento e Claudinei (inclusive o cartão da troca de motor), resposta e erro de API. Só no `title` do invólucro: `tool_call`, `thinking`, `system_note`, `local_command`, `command_output`. Instrução interna recolhida: nada.
- A pintura da busca pula `.msg-time` e a linha de dia.

- [ ] **Step 1: testes que falham**
  - `timeline`: um dia só; dois dias; item sem hora no meio; grupo que atravessa a meia-noite; turno com três textos (só o último leva `took`); aviso de segundo plano abre trecho; mensagem no meio do turno abre trecho; último trecho com `working` verdadeiro; interrupção; subagente ignorado; página antiga do mesmo dia tira a linha da antiga primeira.
  - Rótulos nos três idiomas, inclusive outro ano; `durationLabel` em 999 ms, 59 s, 60 s, 59 min 40 s e 1 h.
  - `MessageBlock`: hora embaixo da bolha; `took` ao lado; clique mostra a data completa; sem `at`, nenhum elemento; `title` na ferramenta.
  - `applyEvent`: `at` chega a todos os itens do evento; ao casar com o histórico, fica o `at` confirmado.
  - `perf-render`: um evento novo não redesenha os blocos anteriores (só o que perde ou ganha `took`).
- [ ] **Step 2:** rode; esperado: FAIL.
- [ ] **Step 3:** implemente.
- [ ] **Step 4:** suíte web inteira e `tsc`; esperado: PASS.
- [ ] **Step 5:** commit `feat: hora de cada mensagem, troca de dia e duração do turno no chat`.

### Task 3: Conferência

- [ ] Servidor inteiro (Node 24) e web inteira, em paralelo; `tsc` nos dois.
- [ ] Instância isolada na porta 9198, com os CLIs falsos e históricos de exemplo dos quatro motores: os 6 itens de "Como saber que ficou pronto", com capturas em 1280 e 390 px, claro e escuro.
- [ ] Merge, push, pacote, instalação e reinício são pedidos à parte ao Danilo.
