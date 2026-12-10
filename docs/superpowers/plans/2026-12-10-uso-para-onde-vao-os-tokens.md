# Página Uso: para onde vão os tokens — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A página Uso mostra o custo equivalente em US$ (preço de API) dividido em conversa principal, subagentes e regravação após pausa, por terminal e no total, e por tipo no total.

**Architecture:** O indexador grava, por pedido do Claude, uma tabela nova com tipo de sessão (principal/subagente), marca de frio e a gravação de cache separada em 5 min e 1 h; o histórico entra pela releitura única já existente (versão de extras 2). Um módulo de preços converte tokens em US$. O relatório tira os números do Claude da tabela nova e os do Codex da tabela atual. A tela troca o "gasto" pelo custo.

**Tech Stack:** Fastify + better-sqlite3, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-uso-para-onde-vao-os-tokens-design.md`

## Global Constraints

- Frio = não é o primeiro pedido do arquivo, arquivo de sessão principal (caminho sem `/subagents/`), gravação ≥ 30 000 e gravação > leitura de cache. Num pedido frio, só a gravação conta como "regravação"; o resto fica em "principal".
- Gravação: `usage.cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`; sem a divisão, tudo é 5 min.
- Preços (US$/milhão; entrada / saída / leitura de cache; gravação 5 min = 1,25 × entrada, 1 h = 2 × entrada): Opus 5.5 4/20/0,20 · Opus 5 e 4.x 5/25/0,50 · Sonnet 5.5 2/10/0,10 · Sonnet 5 2/10/0,20 · Sonnet 4.6 3/15/0,30 · Haiku 5.5 0,10/0,50/0,01 · Haiku 4.5 1/5/0,10 · Fable 5.2 8/40/0,20 · Fable 5 e 5.1 10/50/1,00. Casamento pelo prefixo mais longo do id normalizado.
- Percentuais sobre o custo total do período. Codex e modelos sem preço: em tokens, fora do US$.
- Tokens do Claude na página vêm só da tabela nova. Enquanto a releitura não termina: "índice sendo completado (X%)" e custo provisório. No período de 90 dias, nota de que conversas apagadas pelo Claude Code não contam.
- A análise de plugins não pode voltar a mostrar "indexando" por causa desta releitura: o andamento dela passa a contar `plugin_v >= 1`; o desta página, `plugin_v >= 2`.
- Aviso fixo na tela: "estimativa pelo preço de API; com assinatura, vale como proporção". Sem animação; celular ok; pt-BR, en, es.
- Servidor e testes do servidor com `PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH`; suítes inteiras uma de cada vez. Commits com arquivos explícitos e `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A releitura (versão 2) não dobra tokens, usos de plugin nem linhas da tabela nova, inclusive numa passada interrompida e retomada.
2. Arquivo que cresce depois de lido: o pedido seguinte não pode ser marcado "primeiro do arquivo".
3. Id de modelo com sufixo (`claude-haiku-4-5-20251001`, `claude-opus-5-5[1m]`) e prefixos que se sobrepõem (`claude-opus-5` × `claude-opus-5-5`).
4. Período sem dados, só Codex, ou só modelos sem preço: nada de divisão por zero nem NaN na tela.
5. A tela da análise de plugins continua sem "indexando" durante a releitura v2.

---

### Task 1: Tabela de detalhe do Claude no índice

**Files:** Modify `server/src/usage-index/readers.ts`, `store.ts`, `indexer.ts`; Modify `server/src/routes/plugins.ts` (andamento `plugin_v >= 1`); Test `server/test/usage-index-claude-detail.test.ts` (novo) e os testes de `usage-index*`/`plugins-*` continuam passando.

**Interfaces:**
- Produces: tabela `usage_index_claude (file, hour, cwd, model, kind TEXT 'main'|'sub', cold INTEGER, input, output, cache_read, write_5m, write_1h, PRIMARY KEY(file, hour, cwd, model, kind, cold)) WITHOUT ROWID`; `ClaudeHit` ganha `write5m: number; write1h: number`; `export const INDEX_EXTRAS_VERSION = 2` (o `PLUGIN_INDEX_VERSION` passa a valer 2 ou é substituído; `PLUGIN_USES_SINCE = 1`); `store.claudeDetailProgress(): { done; total }` (`plugin_v >= 2`); `IndexStatus.claudeDetail: { done; total }`.
- Dedupe da tabela nova com o hash de `'claude:' + key` na `usage_index_keys`; `resetFile` apaga também as linhas dela.

- [ ] **Step 1: Testes** (mesmo estilo de `usage-index-plugins.test.ts`):
  - arquivo principal com 3 pedidos: o 1º grava 40k (não é frio: é o primeiro), o 2º grava 50k e lê 10k (frio), o 3º grava 1k e lê 60k → `usage_index_claude` com `cold=1` só no 2º (`write_1h`/`write_5m` conforme o `cache_creation` da linha), `kind='main'`.
  - o mesmo conteúdo em `<sessão>/subagents/a.jsonl` → `kind='sub'`, nenhum `cold=1`.
  - pedido sem `cache_creation` → tudo em `write_5m`.
  - arquivo que cresce: 1ª passada lê 1 pedido; anexar um pedido com gravação 50k e leitura 0 → marcado frio (não é o primeiro do arquivo).
  - releitura: estado antigo simulado (`plugin_v = 1`, tabela nova vazia) → depois da passada, a tabela nova é preenchida, `SUM(input)` da `usage_index_hourly` e as linhas de `usage_index_plugins` ficam iguais.
  - passada fatiada (`sliceBytes` baixo) = passada única.
  - `status().claudeDetail` vai a `{done:n,total:n}`; com `plugin_v = 1`, a rota de plugins conta o arquivo como pronto.
- [ ] **Step 2:** rodar → FAIL. **Step 3:** implementar (o "primeiro pedido" vale enquanto o arquivo não tem pedido anterior lido: na releitura do zero e em arquivo novo; numa continuação a partir de offset > 0 sem releitura, já não é o primeiro). **Step 4:** rodar este e `usage-index*` + `plugins-*` → PASS. **Step 5: Commit** `feat: índice grava detalhe do Claude (subagente, frio, gravação 5 min/1 h)`.

### Task 2: Preços

**Files:** Create `server/src/usage-index/prices.ts`; Test `server/test/usage-prices.test.ts`.

**Interfaces:** `export interface Price { input: number; output: number; cacheRead: number }` (US$/milhão); `priceFor(model: string): Price | null`; `costUsd(t: { input: number; output: number; cacheRead: number; write5m: number; write1h: number }, p: Price): { input: number; output: number; read: number; write: number; total: number }`.

- [ ] **Step 1: Testes:** `priceFor('claude-opus-5-5')` = 4/20/0,20; `'claude-opus-5'` = 5/25/0,50; `'claude-opus-5-5[1m]'` e `'claude-opus-5-5-20261101'` casam Opus 5.5; `'claude-haiku-4-5-20251001'` = Haiku 4.5; `'claude-opus-4-8'` = 5/25/0,50; todos os ids listados no spec casam; `'gpt-6-astra'`, `'desconhecido'`, `''` → null. `costUsd` com 1M de cada em Opus 5.5 → input 4, output 20, read 0,2, write 5 (5 min) + 8 (1 h) quando `write5m = write1h = 1M`.
- [ ] **Step 2–4:** FAIL → implementar → PASS. **Step 5: Commit** `feat: tabela de preços dos modelos Claude`.

### Task 3: Relatório com custo

**Files:** Modify `server/src/usage-index/report.ts`, `server/src/routes/usage-report.ts`; Test `server/test/usage-index-report.test.ts`, `server/test/usage-report-routes.test.ts`.

**Interfaces:**
- `UsageCost { total: number; main: number; sub: number; cold: number }` (US$).
- `UsageReport` ganha: `cost: UsageCost & { byType: { read: number; write: number; output: number; input: number } }`, `unpriced: { tokens: number; models: string[] }`, `terminals[].cost: UsageCost`, `models[].cost: number | null`, `series[].cost: number`, `claudeDetail: { done: number; total: number }`.
- Linhas do Claude vêm de `usage_index_claude` (tokens: `cacheWrite = write_5m + write_1h`); linhas do Codex de `usage_index_hourly WHERE engine='codex'`. `terminals` e `models` ordenados por `cost.total` (empate: tokens como hoje).

- [ ] **Step 1: Testes** (banco `:memory:` com linhas inseridas à mão; 2 projetos, um aninhado): totais de custo e divisão principal/sub/frio batem com a conta à mão (frio só a gravação); `byType` soma `total`; modelo sem preço vai para `unpriced` e fica fora do US$; Codex aparece em tokens e com `cost` 0 / `null`; período vazio → zeros, sem NaN; ordenação por custo; série com `cost` por balde; `claudeDetail` vem do índice; a rota devolve os campos novos.
- [ ] **Step 2–4:** FAIL → implementar → PASS (também `usage-index*`, `usage-report*`). **Step 5: Commit** `feat: relatório de uso com custo por parte e por tipo`.

### Task 4: Tela

**Files:** Modify `web/src/components/UsagePage.tsx`, `web/src/api.ts`/tipos do relatório, CSS da página, `web/src/i18n/{pt-BR,en,es}.ts`; Test `web/src/test/usage-page.test.tsx`.

- [ ] **Step 1: Testes:** número principal em US$ (`≈ US$ 7.278`) com o aviso de estimativa; linha "subagentes X% · regravação após pausa Y% · conversa Z%"; quebra por tipo (leitura, gravação, saída, entrada); barra de cada terminal com três segmentos (`data-testid` por parte) proporcionais; "sem preço" com os tokens do Codex; aviso "índice sendo completado (40%)" quando `claudeDetail.done < total`; nota de conversas apagadas só no período 90d; período vazio sem NaN.
- [ ] **Step 2–4:** FAIL → implementar (sem transição/animação; layout que quebra linha no celular) → PASS; suíte web inteira, depois a do servidor, uma de cada vez; `tsc` nos dois. **Step 5: Commit** `feat: página Uso mostra para onde vão os tokens`.
