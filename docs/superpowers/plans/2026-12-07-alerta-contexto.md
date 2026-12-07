# Alerta de contexto por tokens — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Avisar, por tamanho absoluto do contexto (padrão 200k/400k), que uma conversa Claude ou Codex ficou cara de manter, no medidor da aba e numa faixa acima do campo de digitação com "Compactar agora".

**Architecture:** O servidor guarda dois limites globais em `settings` e os expõe em `/api/context-alert`; o front os carrega no início para o store. Uma função pura (`web/src/contextAlert.ts`) decide o nível e o tom; o `ContextMeter` e uma faixa nova (`ContextAlertBanner`) a usam. O envio de `/compact` sai de um hook compartilhado com o ⚙ da sessão.

**Tech Stack:** Fastify + better-sqlite3 (server), React + Zustand + i18next (web), Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-07-alerta-contexto-design.md`

## Global Constraints

- Padrões: `warn = 200000`, `danger = 400000`; `0` desliga aquele degrau; com os dois > 0, `danger > warn`.
- Nada compacta sozinho; nenhum `/compact` sai sem clique.
- Sem valor em dinheiro; só tokens.
- Só sessões cujo engine informa contexto (Claude, Codex); Kimi/OpenCode não mostram nada novo.
- Sem animação nem transição nova (front sem GPU — AGENTS.md).
- Textos em pt-BR, en e es (`web/src/i18n/{pt-BR,en,es}.ts`), todas as chaves nos três.
- Servidor e testes do servidor com Node 24: `PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH`.
- Commits com arquivos explícitos (nada de `git add -A`), terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Limites desligados (`warn = 0` e/ou `danger = 0`): o medidor volta a usar só %; sem faixa quando os dois são 0.
2. Depois de compactar o contexto cai abaixo de `warn`: o "dispensado" zera e a faixa pode voltar ao recruzar.
3. Sessão trabalhando (`working`) ou Codex sem `engineSessionId`: botão "Compactar agora" desabilitado com a dica, nenhum `/compact` enviado.
4. `localStorage` ausente, cheio ou com lixo: trata como não dispensado, sem quebrar a tela.
5. Usuário não admin: controles dos limites ocultos no ⚙ e `PUT` recusado (403).

---

### Task 1: Limites no servidor e no store

**Files:**
- Modify: `server/src/routes/sessions.ts` (junto de `/api/auto-compact`, ~linha 142)
- Modify: `web/src/api.ts` (junto de `fetchAutoCompact`, ~linha 108)
- Modify: `web/src/store.ts` (estado + setter)
- Modify: `web/src/App.tsx` (carregar no início, junto de `fetchSlashCommands`, ~linha 165)
- Test: `server/test/routes-sessions.test.ts`, `web/src/test/store.test.ts`

**Interfaces:**
- Produces: `GET /api/context-alert → { warn: number; danger: number }`; `PUT /api/context-alert` body `{ warn, danger }` → mesmo formato (admin).
- Produces (web): `export interface ContextAlertLimits { warn: number; danger: number }` em `web/src/types.ts`; `fetchContextAlert(): Promise<ContextAlertLimits>`, `putContextAlert(l: ContextAlertLimits): Promise<ContextAlertLimits>` em `api.ts`; no store `contextAlert: ContextAlertLimits` (inicial `{ warn: 200000, danger: 400000 }`) e `setContextAlert(l: ContextAlertLimits): void`.

- [ ] **Step 1: Teste do servidor** em `routes-sessions.test.ts`, novo `describe('context-alert (limites globais)')`:
  - GET sem nada salvo → `{ warn: 200000, danger: 400000 }`.
  - PUT `{ warn: 150000, danger: 300000 }` → devolve isso; GET seguinte também.
  - PUT `{ warn: 0, danger: 0 }` → aceito (os dois desligados); PUT `{ warn: 0, danger: 300000 }` → aceito.
  - 400 para: `{ warn: 300000, danger: 200000 }`, `{ warn: 200000, danger: 200000 }`, `{ warn: -1, danger: 0 }`, `{ warn: 1.5, danger: 0 }`, `{ warn: 'alto', danger: 0 }`, corpo sem `danger`.
  - Se o arquivo já tem um app com usuário não admin (procure como os outros PUTs admin-only são testados), PUT como não admin → 403; se não houver esse padrão, pule este item.
- [ ] **Step 2:** Rodar `cd server && PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH npx vitest run test/routes-sessions.test.ts` → FAIL (404).
- [ ] **Step 3: Implementar as rotas** com chaves `ctxWarnTokens` e `ctxDangerTokens` em `settings`. Ausente → padrão; salvo como string, inclusive `'0'` (diferente do auto-compact, `0` aqui precisa persistir, senão volta ao padrão). PUT com `requireAdmin` e erro via `fail('context_alert_invalid', …)` como o `permission-timeout`. Comentário no mesmo estilo dos vizinhos.
- [ ] **Step 4:** Rodar de novo → PASS.
- [ ] **Step 5: Web:** tipos, `api.ts`, store e carga no `App.tsx` (`fetchContextAlert().then(setContextAlert).catch(() => {})` — sem rede fica o padrão). Teste em `store.test.ts`: estado inicial `{ warn: 200000, danger: 400000 }` e `setContextAlert` troca. `cd web && npx vitest run src/test/store.test.ts` → PASS.
- [ ] **Step 6: Commit** `feat: limites globais do alerta de contexto (/api/context-alert)`.

### Task 2: Regras puras do alerta

**Files:**
- Create: `web/src/contextAlert.ts`
- Test: `web/src/test/context-alert.test.ts`

**Interfaces:**
- Consumes: `ContextAlertLimits` (Task 1).
- Produces:
  - `export type AlertLevel = 'none' | 'warn' | 'danger'`
  - `tokenLevel(tokens: number | undefined, limits: ContextAlertLimits): AlertLevel` — `danger` se `danger > 0 && tokens >= danger`; senão `warn` se `warn > 0 && tokens >= warn`; senão `none` (inclui `undefined`, NaN, negativo).
  - `meterTone(pct: number, tokens: number, limits: ContextAlertLimits): 'ok' | 'warn' | 'danger'` — o mais grave entre o tom por % (≥ 85 danger, ≥ 60 warn) e `tokenLevel`.
  - `readDismissed(localId: string): AlertLevel` e `writeDismissed(localId: string, level: AlertLevel): void` — `localStorage` na chave `claudinei.ctxAlert.<localId>`; `'none'` remove a chave; qualquer erro ou valor desconhecido → `'none'`, sem lançar.
  - `bannerLevel(current: AlertLevel, dismissed: AlertLevel): AlertLevel` — devolve `current` se ele for mais grave que `dismissed`, senão `'none'`.

- [ ] **Step 1: Testes** (valores exatos):
  - `tokenLevel(199_999, {200000,400000})` → `none`; `200_000` → `warn`; `400_000` → `danger`; `undefined` → `none`.
  - `tokenLevel(500_000, { warn: 0, danger: 0 })` → `none`; `tokenLevel(250_000, { warn: 0, danger: 300000 })` → `none`; `tokenLevel(350_000, { warn: 0, danger: 300000 })` → `danger`.
  - `meterTone(20, 200_000, padrão)` → `warn`; `meterTone(90, 10_000, padrão)` → `danger`; `meterTone(70, 450_000, padrão)` → `danger`; `meterTone(30, 100_000, padrão)` → `ok`.
  - `bannerLevel('warn','none')` → `warn`; `('warn','warn')` → `none`; `('danger','warn')` → `danger`; `('warn','danger')` → `none`.
  - `writeDismissed('s1','warn')` e depois `readDismissed('s1')` → `warn`; `writeDismissed('s1','none')` remove a chave; valor lixo gravado à mão → `none`; com `localStorage.getItem` lançando (spy) → `none` sem exceção.
- [ ] **Step 2:** `cd web && npx vitest run src/test/context-alert.test.ts` → FAIL (módulo não existe).
- [ ] **Step 3:** Implementar `web/src/contextAlert.ts`.
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5: Commit** `feat: regras puras do alerta de contexto`.

### Task 3: Medidor da aba por tokens

**Files:**
- Modify: `web/src/components/ContextMeter.tsx`
- Modify: `web/src/i18n/{pt-BR,en,es}.ts` (chave nova `chat.ctxTipCost`)
- Test: `web/src/test/context-meter.test.tsx`

**Interfaces:**
- Consumes: `meterTone`, `tokenLevel` (Task 2); `contextAlert` do store (Task 1).

- [ ] **Step 1: Testes** (com o store no padrão 200k/400k):
  - Ajustar o teste existente "200k de contexto num modelo de 1M é 20%": continua `20%`, mas o tom passa a `ctx-meter--warn` (era `ok`; é a mudança pedida).
  - `sess(450_000, 1_000_000)` → `ctx-meter--danger`, texto `45%`.
  - `sess(150_000, 1_000_000)` → `ctx-meter--ok` e `title` igual ao de hoje (`ctxTip`).
  - `sess(312_000, 1_000_000)` → `title` contém `312k` e o texto de releitura (pt-BR: `cada chamada do agente relê isso`).
  - Store com `{ warn: 0, danger: 0 }`: `sess(450_000, 1_000_000)` → `ok` (só %).
  - Os testes de % existentes (janela 200k) continuam passando.
- [ ] **Step 2:** `cd web && npx vitest run src/test/context-meter.test.tsx src/test/ctx-meter-na-aba.test.tsx` → FAIL nos novos.
- [ ] **Step 3: Implementar:** tom via `meterTone`; com `tokenLevel !== 'none'`, `title` usa `chat.ctxTipCost`. Textos:
  - pt-BR: `'Contexto ~{{used}} tokens — cada chamada do agente relê isso. Compacte (⚙ → Compactar agora) ou comece uma conversa nova.'`
  - en: `'Context ~{{used}} tokens — every agent call rereads it. Compact (⚙ → Compact now) or start a new conversation.'`
  - es: `'Contexto ~{{used}} tokens — cada llamada del agente lo relee. Compacta (⚙ → Compactar ahora) o empieza una conversación nueva.'`
- [ ] **Step 4:** Rodar os dois arquivos → PASS.
- [ ] **Step 5: Commit** `feat: medidor de contexto avisa por tokens absolutos`.

### Task 4: Faixa na conversa e "Compactar agora" compartilhado

**Files:**
- Create: `web/src/components/useCompactNow.ts`
- Create: `web/src/components/ContextAlertBanner.tsx`
- Modify: `web/src/components/SessionControls.tsx` (usar o hook no lugar de `canCompact`/`compactNow` locais, ~linhas 63 e 105)
- Modify: `web/src/components/ChatView.tsx` (renderizar a faixa logo antes de `<QueuePanel …/>`, ~linha 697)
- Modify: `web/src/styles.css`, `web/src/i18n/{pt-BR,en,es}.ts`
- Test: `web/src/test/context-alert-banner.test.tsx`; `web/src/test/session-controls.test.tsx` continua passando

**Interfaces:**
- Consumes: `tokenLevel`, `readDismissed`, `writeDismissed`, `bannerLevel` (Task 2); `contextAlert` do store.
- Produces: `useCompactNow(session: SessionInfo): { canCompact: boolean; compactNow: () => void }` — mesma regra de hoje (`idle`/`needs_attention`, e Codex só com `engineSessionId`), envia `/compact` pelo `WsContext` e chama `addLocalUserText`. `ContextAlertBanner({ session }: { session: SessionInfo })`.

- [ ] **Step 1: Testes** da faixa (store padrão, `WsContext` com `send` espião, `localStorage` limpo):
  - `contextTokens: 250_000`, Claude, `idle` → mostra a faixa (`data-testid="ctx-alert"`) com `200k` no texto.
  - `contextTokens: 150_000` → nada.
  - `contextTokens: 450_000` → texto com `400k`.
  - Clicar "Dispensar" → some; re-render com 260k → continua oculta; com 410k → volta (degrau `danger`).
  - Dispensada em `warn`; re-render com 120k (compactou) → `readDismissed` volta a `none`; depois 210k → aparece de novo.
  - "Compactar agora" com `idle` → `send` chamado com `{ type: 'send_message', localId, text: '/compact' }` e a faixa some.
  - Com `status: 'working'` → botão `disabled`, clique não chama `send`.
  - Codex sem `engineSessionId` → botão desabilitado.
  - Engine sem `contextManagement` (ex.: `kimi`) ou `status: 'in_terminal'` → nada.
  - Store `{ warn: 0, danger: 0 }` com 500k → nada.
- [ ] **Step 2:** `cd web && npx vitest run src/test/context-alert-banner.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** o hook, a faixa e o refactor do `SessionControls`. A faixa:
  - só renderiza se `useEngineFor(session)?.contextManagement === true` e `status !== 'in_terminal'`;
  - nível exibido é `bannerLevel(tokenLevel(...), dismissed)`; quando `tokenLevel` é `none` **com `contextTokens` medido (número) e os limites já carregados do servidor** (`contextAlertLoaded`), chama `writeDismissed(localId, 'none')` — contexto desconhecido não zera o visto;
  - "Dispensar" e "Compactar agora" gravam o degrau atual como dispensado (o compactar também chama `compactNow`);
  - botão desabilitado usa o `title` existente `controls.workingHint`;
  - estado local reativo ao `localStorage` (ex.: `useState` inicializado de `readDismissed`, re-lido quando `localId` muda).

  Textos (`chat.ctxAlertTitle` com `{{limit}}`, `chat.ctxAlertBody`, `chat.ctxAlertDismiss`; reaproveite `controls.compactNow` no botão):
  - pt-BR: `'Esta conversa passou de {{limit}} tokens de contexto.'` / `'Cada chamada do agente relê tudo isso.'` / `'Dispensar'`
  - en: `'This conversation is over {{limit}} tokens of context.'` / `'Every agent call rereads all of it.'` / `'Dismiss'`
  - es: `'Esta conversación pasó de {{limit}} tokens de contexto.'` / `'Cada llamada del agente lo relee todo.'` / `'Descartar'`

  `{{limit}}` formatado com `fmtK`. CSS `.ctx-alert`: faixa estática no padrão dos outros avisos acima do campo (veja `.notice-info`), cor de borda `--warn` ou `--err` conforme o degrau, `flex-wrap: wrap` para não estourar no celular, sem `transition`/`animation`.
- [ ] **Step 4:** `cd web && npx vitest run src/test/context-alert-banner.test.tsx src/test/session-controls.test.tsx src/test/chatview.test.tsx` → PASS.
- [ ] **Step 5: Commit** `feat: faixa de alerta de contexto com Compactar agora`.

### Task 5: Limites no ⚙ da sessão (admin)

**Files:**
- Modify: `web/src/components/SessionControls.tsx` (logo abaixo do select do Auto-compactar, ~linha 196)
- Modify: `web/src/i18n/{pt-BR,en,es}.ts`
- Test: `web/src/test/session-controls.test.tsx`

**Interfaces:**
- Consumes: `putContextAlert`, `contextAlert`/`setContextAlert` (Task 1).

- [ ] **Step 1: Testes:**
  - Admin, sessão Claude: o ⚙ mostra `data-testid="ctx-warn-select"` e `ctx-danger-select` com os valores do store (`200000`, `400000`).
  - Trocar o amarelo para `150000` → `putContextAlert` chamado com `{ warn: 150000, danger: 400000 }`; o store recebe o que o PUT devolveu.
  - PUT rejeitado (ex.: amarelo ≥ vermelho) → mensagem de erro do ⚙ aparece e o store volta ao valor anterior.
  - Não admin (`me.isAdmin === false`) → nenhum dos dois selects.
- [ ] **Step 2:** `cd web && npx vitest run src/test/session-controls.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** duas linhas no mesmo formato da do Auto-compactar (`sess-pop__item--row` + `sess-pop__select`). Opções: amarelo `0 (desligado), 100k, 150k, 200k, 300k`; vermelho `0 (desligado), 200k, 300k, 400k, 600k` (rótulos com `fmtK`, `0` com `controls.autoCompactOff`). Atualização otimista no store, restaurando o valor anterior se o PUT falhar. Textos (`controls.ctxWarn`, `controls.ctxDanger`, `controls.ctxAlertHint`):
  - pt-BR: `'Avisar contexto em'` / `'Alerta forte em'` / `'avisa (sem compactar) quando o contexto da conversa passa destes tokens (global)'`
  - en: `'Warn context at'` / `'Strong alert at'` / `'warns (without compacting) when the conversation context passes these tokens (global)'`
  - es: `'Avisar contexto en'` / `'Alerta fuerte en'` / `'avisa (sin compactar) cuando el contexto de la conversación pasa estos tokens (global)'`
- [ ] **Step 4:** Rodar → PASS. Depois a suíte inteira: `cd web && npx vitest run` e `cd server && PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH npx vitest run` → PASS (a única falha tolerada é a intermitente conhecida do orchestrator; rode-a isolada para confirmar). `cd web && npx tsc --noEmit -p .` e `cd server && npx tsc --noEmit -p .` sem erros.
- [ ] **Step 5: Commit** `feat: limites do alerta de contexto no ⚙ da sessão`.
