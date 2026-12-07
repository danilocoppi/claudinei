# Análise de plugins por projeto — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Item "Analisar plugins" no ⋯ do terminal que mostra, para cada plugin ligado no global, o uso real naquele projeto, uma sugestão por regra e (sob demanda) a opinião de um agente barato, e grava o desligamento no `.claude/settings.local.json` do projeto.

**Architecture:** O indexador incremental de uso (`server/src/usage-index/`) passa a gravar usos de plugin por (arquivo, dia, cwd, plugin, origem), com um backfill único dos históricos antigos. Um módulo novo `server/src/plugins/` monta o catálogo (via `claude plugin list --json` + manifestos), agrega o uso do projeto, classifica por regras puras, chama o agente avulso (`claude -p`), aplica e guarda a última análise. O front ganha um diálogo aberto pelo `TerminalMenu`.

**Tech Stack:** Fastify + better-sqlite3, React + Zustand + i18next, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-analise-plugins-design.md`

## Global Constraints

- Janela de 90 dias; **manter** = uso `user` ≥ 1 ou uso `model` em ≥ 3 sessões distintas; **esporádico** = `model` em 1–2 sessões; **desligar?** = nunca usado, com algo mensurável, e projeto com ≥ 5 sessões Claude na janela; senão **pouco histórico**. Só hooks → **não medível**. Constantes: `WINDOW_DAYS = 90`, `KEEP_MODEL_SESSIONS = 3`, `MIN_PROJECT_SESSIONS = 5`.
- Plugins `@builtin` e `cc-plugin-you-should-know` são protegidos: nunca sugeridos para desligar.
- Só plugins **ligados no global**; esta entrega só **desliga** (grava `false`); "voltar a ligar" remove a chave do override. Nunca grava `true`.
- Escreve só em `<projeto>/.claude/settings.local.json`; JSON inválido existente → erro, sem sobrescrever. Não toca `~/.claude/settings.json` nem `.claude/settings.json`.
- Precedência confirmada (docs + `claude plugin list --json` numa pasta de teste): `false` no `settings.local.json` desliga plugin ligado no `user`.
- Agente: `claude -p` avulso com `--model haiku --effort low --output-format json --tools "" --strict-mcp-config --disable-slash-commands`, sem plugins/hooks do usuário, cwd temporário, prompt pelo stdin, tempo-limite 90 s, uma análise por projeto de cada vez. Sem chave de API.
- Nada lê os históricos na hora da análise: tudo sai do índice. O backfill segue o regime fatiado do indexador.
- Sem reinício de terminal ou serviço. Sem animação nova (front sem GPU). Textos em pt-BR, en, es.
- Servidor/testes do servidor com `PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH`. Commits com arquivos explícitos e `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Nunca imprimir args/env de processos (chaves) nem o `~/.claude.json`.

## Review Focus

1. Backfill relê arquivos já indexados: os tokens da página Uso **não** podem dobrar (dedupe por chave já existente) e os usos de plugin não podem contar duas vezes numa passada interrompida e retomada.
2. Projeto aninhado em outro (`/a/proj` e `/a/proj/sub`): o uso de `sub` não conta para `proj` (mesma regra de `matchProject`).
3. `settings.local.json` inexistente, sem pasta `.claude`, com outras chaves, ou com JSON inválido.
4. `claude` ausente do PATH, `plugin list` falhando, agente devolvendo JSON inválido, faltando plugin, ou estourando o tempo.
5. Plugin listado como ligado mas sem pasta (`installPath` sumiu) ou sem `.claude-plugin/plugin.json`.

---

### Task 1: Uso de plugins no índice, com backfill

**Files:**
- Modify: `server/src/usage-index/readers.ts` (novo leitor), `server/src/usage-index/store.ts` (tabela, coluna, commit, reset), `server/src/usage-index/indexer.ts` (filtro de linhas, backfill, status)
- Test: `server/test/usage-index-plugins.test.ts` (novo); os testes existentes de `usage-index` continuam passando

**Interfaces:**
- Produces:
  - `export interface PluginUse { key: string; day: string /* YYYY-MM-DD UTC */; at: string /* ISO */; cwd: string; plugin: string /* nome, sem @marketplace */; origin: 'user' | 'model' }`
  - `readClaudePluginUses(line: string): PluginUse[]` em `readers.ts`. `key` = `tool:<tool_use.id>` ou, para comando digitado, `cmd:<uuid da linha>:<plugin>`.
  - Tabela `usage_index_plugins (file, day, cwd, plugin, origin, uses, last_at, PRIMARY KEY(file, day, cwd, plugin, origin))`; coluna `plugin_v INTEGER NOT NULL DEFAULT 0` em `usage_index_files`; dedupe dos usos reaproveitando `usage_index_keys` com o hash de `'plugin:' + key`.
  - `export const PLUGIN_INDEX_VERSION = 1`
  - `IndexStatus` ganha `pluginBackfill: { done: number; total: number }` (arquivos Claude com `plugin_v >= PLUGIN_INDEX_VERSION` / arquivos Claude).

- [ ] **Step 1: Testes do leitor** (linhas JSONL montadas no teste):
  - assistant com `tool_use` `{name:'Skill', id:'t1', input:{skill:'superpowers:brainstorming'}}` → `[{ key:'tool:t1', plugin:'superpowers', origin:'model', cwd, day, at }]`.
  - `{name:'Agent', id:'t2', input:{subagent_type:'grill:recon'}}` → plugin `grill`; `subagent_type:'Explore'` (sem `:`) → nada.
  - `{name:'mcp__plugin_context7_context7__query-docs', id:'t3'}` → plugin `context7`.
  - `Skill` com `input.skill:'run'` (sem `:`) → nada; tool `Read` → nada.
  - user com `<command-name>/code-review:code-review</command-name>` → `origin:'user'`, plugin `code-review`; `<command-name>/compact</command-name>` → nada.
  - Duas `tool_use` na mesma linha → dois usos; linha inválida → `[]`.
- [ ] **Step 2: Testes do indexador** (pasta temporária com JSONL, banco `:memory:`, mesmo estilo dos testes atuais de `usage-index`):
  - Passada nova: um arquivo com 2 `Skill` de `superpowers` e 1 comando `code-review` → linhas em `usage_index_plugins` com `uses` 2 (`model`) e 1 (`user`); `last_at` é o maior horário.
  - **Backfill:** indexe um arquivo com o código sem plugins simulando estado antigo (grave `plugin_v = 0` e offset no fim manualmente após a 1ª passada e apague as linhas de plugin), rode outra passada → as linhas de plugin aparecem e `SUM(input)` em `usage_index_hourly` é **igual** ao de antes.
  - Passada interrompida no meio (fatia pequena: `sliceBytes` baixo) e retomada → `uses` igual ao de uma passada única.
  - Arquivo reescrito (encolheu) → `resetFile` apaga também as linhas de plugin.
  - `status().pluginBackfill` vai de `{done:0,total:1}` a `{done:1,total:1}`.
- [ ] **Step 3:** Rodar `cd server && npx vitest run test/usage-index-plugins.test.ts` → FAIL.
- [ ] **Step 4: Implementar.** No `handle` do Claude: linha com `"type":"assistant"` → `readClaudeLine` **e** `readClaudePluginUses`; senão, linha com `<command-name>` e `"type":"user"` → só `readClaudePluginUses`. Em `indexFile`, para Claude com `saved.pluginV < PLUGIN_INDEX_VERSION`: não sair pelo atalho "inalterado", ler desde o byte 0 (sem `resetFile`); os tokens já vistos caem no dedupe por chave. O `commit` grava `plugin_v` = versão só no commit final. Migração da coluna com `ALTER TABLE … ADD COLUMN` em `try` (padrão do `db.ts`).
- [ ] **Step 5:** Rodar o novo teste e `npx vitest run test/usage-index*.test.ts test/usage-report*.test.ts` → PASS.
- [ ] **Step 6: Commit** `feat: índice de uso grava usos de plugin por projeto, com backfill`.

### Task 2: Catálogo de plugins do projeto

**Files:**
- Create: `server/src/plugins/catalog.ts`
- Test: `server/test/plugins-catalog.test.ts`

**Interfaces:**
- Produces:
  - `export interface PluginInfo { id: string; name: string; marketplace: string; builtin: boolean; enabledInProject: boolean; description: string; skills: Array<{ name: string; description: string }>; agents: Array<{ name: string; description: string }>; commands: string[]; mcpServers: string[]; hooks: string[] /* eventos */; missing: boolean }`
  - `listProjectPlugins(projectPath: string, deps: { claudeBin: string; globalSettingsPath: string; run?: (bin: string, args: string[], cwd: string) => Promise<string> }): Promise<PluginInfo[]>` — devolve só os ligados no global (`enabledPlugins[id] === true` em `globalSettingsPath`), com `enabledInProject` vindo de `claude plugin list --json` rodado com `cwd = projectPath`. `builtin` = id termina em `@builtin`.

- [ ] **Step 1: Testes** com `run` falso devolvendo JSON de `plugin list` e uma pasta temporária com plugins de mentira:
  - plugin com `.claude-plugin/plugin.json` (`description`), `skills/a/SKILL.md` (frontmatter `name`/`description`), `agents/b.md`, `commands/c.md`, `.mcp.json` com servidor `x`, `hooks/hooks.json` com `PreToolUse` → todos os campos preenchidos.
  - plugin ligado no global mas `enabled:false` no `plugin list` → `enabledInProject:false`.
  - plugin desligado no global → fora da lista.
  - `installPath` inexistente → `missing:true`, listas vazias.
  - `@builtin` → `builtin:true`, sem leitura de pasta.
  - `run` rejeitando → a função rejeita com erro `plugin_list_failed`.
- [ ] **Step 2:** `npx vitest run test/plugins-catalog.test.ts` → FAIL.
- [ ] **Step 3: Implementar** (frontmatter simples por regex, sem dependência nova; `run` padrão via `execFile` com tempo-limite de 20 s).
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5: Commit** `feat: catálogo dos plugins ligados no global por projeto`.

### Task 3: Uso do projeto e regras

**Files:**
- Create: `server/src/plugins/rules.ts`, `server/src/plugins/usage.ts`
- Test: `server/test/plugins-rules.test.ts`

**Interfaces:**
- Consumes: tabela `usage_index_plugins` (Task 1); `matchProject` de `server/src/usage-index/report.ts`; `PluginInfo` (Task 2).
- Produces:
  - `export interface PluginUsage { userUses: number; modelUses: number; modelSessions: number; lastAt: string | null }`
  - `projectPluginUsage(db: Db, project: ProjectRef, all: ProjectRef[], now: Date): { sessions: number; byPlugin: Record<string /* nome */, PluginUsage> }` — `sessions` = arquivos Claude distintos com tokens do projeto na janela (`usage_index_hourly`); só conta `cwd` cujo dono por `matchProject` é este projeto.
  - `export type RuleVerdict = 'keep' | 'sporadic' | 'disable' | 'little_history' | 'unmeasurable' | 'protected' | 'pending'`
  - `classifyPlugin(p: PluginInfo, u: PluginUsage | undefined, projectSessions: number, backfillDone: boolean): RuleVerdict`
  - constantes `WINDOW_DAYS`, `KEEP_MODEL_SESSIONS`, `MIN_PROJECT_SESSIONS`, `PROTECTED_PLUGINS = ['cc-plugin-you-should-know']`.

- [ ] **Step 1: Testes** de `classifyPlugin` (ordem de precedência: protected > pending > unmeasurable > keep > sporadic > disable/little_history):
  - builtin ou `cc-plugin-you-should-know` → `protected`; backfill incompleto → `pending`.
  - só hooks (sem skills/agents/commands/mcp) → `unmeasurable`.
  - `userUses:1` → `keep`; `modelSessions:3` → `keep`; `modelSessions:2` → `sporadic`.
  - sem uso, `projectSessions:5` → `disable`; `projectSessions:4` → `little_history`.
  
  E de `projectPluginUsage` (banco `:memory:` com linhas inseridas à mão): usos de 100 dias atrás não contam; `cwd` em `/a/proj/sub` com projeto `sub` cadastrado não conta para `/a/proj`; `modelSessions` conta arquivos distintos.
- [ ] **Step 2:** `npx vitest run test/plugins-rules.test.ts` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5: Commit** `feat: uso por projeto e regras da análise de plugins`.

### Task 4: Registro, rotas de análise e aplicar

**Files:**
- Create: `server/src/plugins/store.ts`, `server/src/plugins/apply.ts`, `server/src/routes/plugins.ts`
- Modify: `server/src/app.ts` (registrar), `server/src/index.ts` só se precisar passar o indexador/config
- Test: `server/test/plugins-routes.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3; `requireProjectAccess`; `config.claudeBin`, `config.claudeConfigDir`; `usageIndexer.status()`.
- Produces:
  - Tabela `plugin_analyses (project_id INTEGER PRIMARY KEY, analyzed_at TEXT NOT NULL, result TEXT NOT NULL, agent TEXT, applied_at TEXT, applied TEXT)`.
  - `export interface PluginAnalysisItem { plugin: PluginInfo; usage: PluginUsage | null; rule: RuleVerdict; agent?: { verdict: 'keep' | 'disable'; reason: string } }`
  - `export interface PluginAnalysis { analyzedAt: string; projectSessions: number; backfill: { done: number; total: number }; items: PluginAnalysisItem[]; agentAskedAt?: string; agentTokens?: number; appliedAt?: string; gitignoreWarning?: boolean }`
  - `GET /api/projects/:id/plugin-analysis` → `{ analysis: PluginAnalysis | null; backfill }` (não roda nada).
  - `POST /api/projects/:id/plugin-analysis` → roda catálogo + uso + regras, grava, devolve `PluginAnalysis` (apaga a opinião anterior do agente).
  - `POST /api/projects/:id/plugin-analysis/apply` body `{ disabled: string[] /* ids */ }` → `applyPluginOverrides(projectPath, globallyEnabled: string[], disabled: string[])`: para cada id ligado no global, `false` se está em `disabled`, senão remove a chave; preserva outras chaves; cria `.claude/`; JSON inválido → 409 `settings_local_invalid`. Grava `applied_at`/`applied`. Resposta inclui `gitignoreWarning` (projeto git cujo `git check-ignore .claude/settings.local.json` não ignora).
  - Todas com `requireProjectAccess`; projeto inexistente → 404.

- [ ] **Step 1: Testes** (estilo de `routes-sessions.test.ts`, com catálogo e `run` falsos injetados via deps; pasta de projeto temporária):
  - GET sem análise → `{ analysis: null }`.
  - POST → itens com `rule` coerente; GET seguinte devolve a mesma `analyzedAt`.
  - apply `{ disabled:['design-skills@design-skills'] }` sem arquivo → cria `.claude/settings.local.json` com `{"enabledPlugins":{"design-skills@design-skills":false}}`.
  - arquivo existente com `{"permissions":{"allow":["x"]}}` → preservado.
  - apply posterior com `disabled: []` → remove a chave (não grava `true`); `enabledPlugins` vazio é removido.
  - arquivo com JSON inválido → 409 e conteúdo intacto.
  - id que não está ligado no global em `disabled` → 400.
  - projeto num repositório git temporário sem `.gitignore` → `gitignoreWarning: true`; com `.claude/settings.local.json` no `.gitignore` → `false`.
- [ ] **Step 2:** `npx vitest run test/plugins-routes.test.ts` → FAIL.
- [ ] **Step 3:** Implementar e registrar.
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5: Commit** `feat: rotas da análise de plugins e aplicar no settings.local.json`.

### Task 5: Opinião do agente

**Files:**
- Create: `server/src/plugins/agent.ts`
- Modify: `server/src/routes/plugins.ts`
- Test: `server/test/plugins-agent.test.ts`, com binário falso `server/test/fake-claude-plugins.mjs`

**Interfaces:**
- Consumes: `PluginAnalysis` (Task 4).
- Produces:
  - `buildAgentPrompt(project: { name: string; group?: string; path: string }, analysis: PluginAnalysis, lang: 'pt-BR' | 'en' | 'es'): string` — resumo do projeto (README ≤ 60 linhas; dependências de `package.json`; presença de `pyproject.toml`/`go.mod`/`Cargo.toml`/`pom.xml`/`composer.json`; contagem de arquivos por extensão até 2 níveis, ignorando `node_modules`, `.git`, `dist`); por plugin: id, descrição e skills/agentes cortados a 200 caracteres cada, MCP, hooks, uso e `rule`. Pede só o JSON `{"plugins":[{"id","verdict":"keep"|"disable","reason"}]}` com `reason` no idioma pedido. Limite total do prompt: 24 000 caracteres (corta descrições primeiro).
  - `askAgent(prompt: string, deps: { claudeBin: string; timeoutMs?: number; spawnFn?: typeof spawn }): Promise<{ verdicts: Array<{ id: string; verdict: 'keep' | 'disable'; reason: string }>; tokens: number }>` — args fixos da Global Constraints mais a opção que impede plugins/hooks (ver Step 4); cwd `mkdtemp`; lê `result` e `usage` do JSON do `--output-format json`; extrai o JSON da resposta (aceitando bloco ```json).
  - `POST /api/projects/:id/plugin-analysis/agent` body `{ lang }` → exige análise existente (409 `analysis_missing` sem ela), grava `agent`, `agentAskedAt`, `agentTokens`; 409 `agent_busy` se já há uma rodando para o projeto; 502 `agent_failed` com mensagem curta em erro/tempo/JSON inválido/plugin faltando.

- [ ] **Step 1: Testes** com o binário falso (lê stdin, responde conforme variável de ambiente: JSON válido, JSON sem um plugin, texto lixo, dormir além do tempo-limite) e `buildAgentPrompt` sobre uma pasta temporária:
  - prompt contém o nome do projeto, `react` vindo do `package.json` e não passa de 24 000 caracteres com 20 plugins de descrições longas.
  - resposta válida → `verdicts` e `tokens` (soma de `input_tokens + output_tokens + cache_*` do `usage`).
  - faltando plugin, lixo, tempo estourado (`timeoutMs: 200`) → rejeita; rota devolve 502 e não grava opinião.
  - os args passados ao binário incluem `--model`, `haiku`, `--effort`, `low`, `--tools`, `""`, `--strict-mcp-config`.
  - segunda chamada simultânea → 409 `agent_busy`.
- [ ] **Step 2:** `npx vitest run test/plugins-agent.test.ts` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4: Confirmar a opção que impede plugins/hooks** sem chamar o modelo: comparar `claude --help` para `--safe-mode` e `--setting-sources`; escolher `--setting-sources project,local` se `--safe-mode` não existir ou não cobrir plugins (com `user` fora, o `enabledPlugins` do usuário não carrega). Registrar a escolha no ledger. A checagem real, com uma chamada Haiku de centavos usando o login do Danilo, **só com o OK dele** (pedir no fim, junto do smoke).
- [ ] **Step 5:** Rodar → PASS.
- [ ] **Step 6: Commit** `feat: opinião do agente avulso na análise de plugins`.

### Task 6: Tela e item no ⋯

**Files:**
- Create: `web/src/components/PluginAnalysisDialog.tsx`
- Modify: `web/src/components/TerminalMenu.tsx`, `web/src/api.ts`, `web/src/types.ts`, `web/src/styles.css`, `web/src/i18n/{pt-BR,en,es}.ts`
- Test: `web/src/test/plugin-analysis.test.tsx`

**Interfaces:**
- Consumes: rotas das Tasks 4–5 (tipos espelhados em `web/src/types.ts`).

- [ ] **Step 1: Testes** (fetch mockado):
  - ⋯ de projeto com `engines` contendo `claude` mostra "Analisar plugins · nunca analisado"; com análise → "· última em 03/12" (data local dd/mm); sem `claude` nos `engines` → item ausente.
  - Abrir sem análise → botão "Analisar"; clicar faz POST e lista plugins com nome, "N skills · N agentes", "usado X vezes · último em dd/mm" ou "nunca usado aqui", e o rótulo da regra.
  - `pending` → aviso "histórico ainda sendo indexado (X%)".
  - Interruptores começam conforme a sugestão (agente se houver, senão regra: `disable` desligado, demais ligados; `protected` desabilitado e ligado); `enabledInProject:false` começa desligado.
  - "Pedir opinião do agente" → POST, mostra veredito e motivo por plugin e "usou N tokens"; erro 502 mostra a mensagem.
  - "Aplicar" → POST `apply` com os ids desligados; mostra "Vale a partir da próxima conversa deste terminal"; `gitignoreWarning` mostra o aviso.
- [ ] **Step 2:** `cd web && npx vitest run src/test/plugin-analysis.test.tsx` → FAIL.
- [ ] **Step 3: Implementar.** Diálogo no padrão dos diálogos existentes (ex.: `PagesListDialog`), lista rolável, ações alcançáveis no celular, sem transição. Item novo no ⋯ abaixo de "Editar terminal", buscando `GET plugin-analysis` ao abrir o menu (só se `engines` tem `claude`).
- [ ] **Step 4:** Rodar o teste; depois a suíte web inteira e `npx tsc --noEmit -p .` em `web` e `server`, e a suíte do servidor → PASS (a falha intermitente conhecida roda isolada para confirmar).
- [ ] **Step 5: Commit** `feat: tela da análise de plugins no menu do terminal`.
