# Enter põe na fila — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** com a sessão em `working`, o Enter puro do campo (e o botão Enviar) põe a mensagem na fila do operador; a combinação de enviar (`chat.send`, Ctrl/⌘+Enter) continua entrando no turno atual.

**Architecture:** só o frontend muda, em `web/src/components/ChatInput.tsx`. O `submit`/`send`/`dispatchText` passam a carregar de onde veio o envio (Enter/botão, combinação de enviar, fila) e o `dispatchText` decide: fila (`alt-enter`), fila (`enter-busy`) ou `send_message`. O servidor e a fila do servidor não mudam.

**Tech Stack:** React + TypeScript, Vitest + Testing Library, i18next (pt-BR, en, es).

**Spec:** `docs/superpowers/specs/2026-12-13-enter-na-fila-design.md`

## Global Constraints

- Textos exatos: os do spec (placeholder trabalhando com e sem atalho, `sendHintEnter`, `sendHintAnywhere`) nos três idiomas.
- Ações do menu do trecho (`FieldRequest` modo `enter`) mantêm o comportamento atual: entram no turno (fila só em motor sem `midTurnInput`).
- Testes do web rodam com o Node padrão: `cd web && npx vitest run <arquivo>`; tipos: `cd web && npx tsc --noEmit -p .`
- Comentários e textos em português com acentos corretos.

## Review Focus

1. Ditado em andamento + Enter: o envio que espera o microfone não pode virar "combinação" (nem o contrário).
2. Cache frio + Enter trabalhando: "Enviar assim" repete o caminho do Enter (fila), e com Ctrl+Enter repete o turno.
3. Ctrl+Enter de fora do campo (ouvinte global) entra no turno, não na fila.
4. Etiquetas de "Conversar sobre" saem junto com a mensagem enfileirada pelo Enter e voltam na recusa (caminho `enqueue` existente).
5. Sessão em `idle`/`needs_attention`/`starting`: Enter manda na hora (sem `addToQueue`).

---

### Task 1: Enter vai para a fila com o agente trabalhando

**Files:**
- Modify: `web/src/components/ChatInput.tsx` (keydown ~801-838, ouvinte global ~560-575, `submit`/ditado ~465-480, `send` ~307, `dispatchText` ~373-397, `coldAsk` ~239 e ~725-745, placeholder ~782, `dicaEnviar` ~118)
- Modify: `web/src/i18n/pt-BR.ts`, `web/src/i18n/en.ts`, `web/src/i18n/es.ts` (`chat.placeholderWorking`, nova `chat.placeholderWorkingNoKey`, `chat.sendHintEnter`, `chat.sendHintAnywhere`)
- Test: `web/src/test/chatinput-queue.test.tsx` (e ajustes onde a suíte quebrar por causa da regra nova, como `chatinput-cold-cache`, `ref-chips`, `shortcuts-chat`)

**Interfaces:**
- Produces: nenhuma interface pública nova; `placeholderWorking` passa a receber `{ combo }`.

- [ ] **Step 1: Testes que falham** em `chatinput-queue.test.tsx` (troque o atual "Enter no Claude trabalhando continua mandando send_message"):
  - `Enter no Claude trabalhando vai para a fila (enter-busy) e limpa o campo`: `enfileirar` chamado com `(1, 'claude', 'e confira o lint também', 'enter-busy')`, `enviadas` vazio, campo `''`.
  - `Ctrl+Enter no Claude trabalhando entra no turno atual`: `keyDown {key:'Enter', ctrlKey:true}` → `enviadas` = `[{ type:'send_message', localId:'c1', text }]`, `enfileirar` não chamado.
  - `Ctrl+Enter de fora do campo no Claude trabalhando entra no turno`: `keyDown` no `document.body` com `ctrlKey` → `send_message`.
  - `botão Enviar no Claude trabalhando vai para a fila`: clique no botão `common.send` → `enfileirar` com `'enter-busy'`.
  - `Enter no Claude livre (idle, needs_attention) manda na hora`: `send_message`, sem `addToQueue`.
  - `placeholder trabalhando cita Enter e a combinação`: placeholder contém `Enter põe na fila` e `Ctrl+Enter` (pt-BR, ou o texto da língua do setup de teste).
  - Cache frio (em `chatinput-cold-cache.test.tsx`): Enter com o Claude trabalhando e frio → faixa; "Enviar assim" chama `addToQueue` com `'enter-busy'`; Ctrl+Enter frio → "Enviar assim" manda `send_message`. (Se o frio não ocorre com a sessão em `working` pela regra de `coldCacheIdleMs`, registre isso no relatório e pule este par.)
  - Ditado: Enter com o microfone ocupado e a sessão trabalhando → depois de o microfone terminar, `addToQueue` `'enter-busy'` (siga o padrão dos testes de ditado existentes; se não houver como simular, diga no relatório).
- [ ] **Step 2: Rodar e ver falhar:** `cd web && npx vitest run src/test/chatinput-queue.test.tsx` — os novos falham pelo comportamento (Enter manda `send_message`).
- [ ] **Step 3: Implementar** em `ChatInput.tsx`: um modo de envio (`'enter' | 'now' | 'queue'`, nome a critério) atravessando `submit` → `send` → `dispatchText`, o `enviarAposDitado` e o `coldAsk`. Regra no `dispatchText`: `queue` → `enqueue(..., 'alt-enter')`; `enter` com `session.status === 'working'` → `enqueue(..., 'enter-busy')`; `now` → como hoje (`enterQueues` → `'enter-busy'`, senão `send_message`). Keydown: `matchShortcut(e,'chat.queue')` → queue; `matchShortcut(e,'chat.send')` → now; Enter puro → enter. Ouvinte global → now. Botão → enter. `FieldRequest` modo `enter` → now; `queue` → queue. Placeholder: `session.status === 'working'` (motor com mid-turn) usa `placeholderWorking` com `{ combo: atalhoEnviar }` ou `placeholderWorkingNoKey` sem atalho. Atualize os comentários que descrevem o Enter no meio do turno (incluindo o cabeçalho do teste).
- [ ] **Step 4: Textos** nos três arquivos de i18n, exatamente como no spec.
- [ ] **Step 5: Verde:** `cd web && npx vitest run` (suíte inteira do web) e `cd web && npx tsc --noEmit -p .`. Esperado: tudo passa. Falha por tempo sob carga: rode o arquivo sozinho e relate.
- [ ] **Step 6: Commit**

```bash
git add web/src/components/ChatInput.tsx web/src/i18n/pt-BR.ts web/src/i18n/en.ts web/src/i18n/es.ts web/src/test/<arquivos tocados>
git commit -m "feat: Enter põe na fila com o agente trabalhando; Ctrl+Enter entra no turno"
```
