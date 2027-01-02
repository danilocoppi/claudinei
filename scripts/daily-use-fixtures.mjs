// Um dia de trabalho inventado: doze terminais do Claude e do Codex, três abas
// no terminal aberto e um exemplo de cada estado que pede atenção. Tudo fixo
// (horários, ids e textos), para comparar duas versões da interface com os
// mesmos dados. Nada aqui vem de uma conta, de um banco ou de uma conversa real.
export const NOW = Date.parse('2027-01-04T14:30:00Z')
const at = minutes => new Date(NOW + minutes * 60_000).toISOString()

const sectors = [{ id: 1, name: 'Produto', icon: '🧭', color: '#7c5cff', sortOrder: 1 }, { id: 2, name: 'Plataforma', icon: '🏗️', color: '#22c3d0', sortOrder: 2 }]
const groups = [
  { id: 1, name: 'Loja', icon: '🛍️', color: '#f0a531', sortOrder: 1, sectorId: 1 },
  { id: 2, name: 'Pagamentos', icon: '💳', color: '#34d07a', sortOrder: 2, sectorId: 1 },
]
const list = [
  [1, 'API de pagamentos', '💳', '#34d07a', 2, null, ['codex', 'claude']],
  [2, 'Conciliação bancária', '📒', '#a3e635', 2, null, ['claude', 'codex']],
  [3, 'Loja web', '🛒', '#f0a531', 1, null, ['claude', 'codex']],
  [4, 'App móvel', '📱', '#f0559b', 1, null, ['claude']],
  [5, 'Design system', '🎨', '#c084fc', 1, null, ['codex']],
  [6, 'Infraestrutura', '☁️', '#60a5fa', null, 2, ['codex']],
  [7, 'Observabilidade', '📈', '#22c3d0', null, 2, ['claude']],
  [8, 'Login único', '🔐', '#f87171', null, 2, ['claude']],
  [9, 'Site de documentação', '📚', '#9a7bff', null, null, ['claude', 'codex']],
  [10, 'Relatórios mensais', '📊', '#2dd4bf', null, null, ['codex']],
  [11, 'Protótipo de busca', '🔎', '#94a3b8', null, null, ['claude']],
  [12, 'Migração antiga', '🗄️', '#64748b', null, null, ['claude']],
]
const projects = list.map(([id, name, icon, color, groupId, sectorId, engines], i) =>
  ({ id, name, icon, color, groupId, sectorId, engines, path: '/trabalho/projeto-' + id, sortOrder: i + 1 }))

const tab = (projectId, engine, name, n, extra = false) => ({ projectId, engine, name, extra, tabId: `00000000-0000-4000-8000-${String(projectId * 100 + n).padStart(12, '0')}` })
const tabs = {
  1: [tab(1, 'codex', 'Gestor', 1), tab(1, 'codex', 'Executor', 2, true), tab(1, 'claude', 'Revisão', 3)],
  ...Object.fromEntries(list.slice(1).map(([id, , , , , , engines]) => [id, engines.map((e, n) => tab(id, e, e, n + 1))])),
}
const tabOf = (p, n) => tabs[p][n - 1]
const session = (localId, projectId, n, status, more = {}) => {
  const t = tabOf(projectId, n)
  return { localId, projectId, engine: t.engine, tabId: t.tabId, extraTab: t.extra, generation: 'g-' + localId,
    engineSessionId: 'e-' + localId, status, model: t.engine === 'codex' ? 'gpt-demo' : 'claude-demo', updatedAt: at(-5), ...more }
}
const permission = (requestId, toolName, description, input) => ({ requestId, toolUseId: requestId + '-uso', toolName, description, input, rules: [],
  createdAt: NOW - 120_000, expiresAt: NOW + 480_000 })
const question = (toolUseId, question, options) => ({ toolUseId, questions: [{ question, header: 'Escolha', multiSelect: false,
  options: options.map(label => ({ label, description: '' })) }], transport: true, capabilities: { freeText: true } })

export const sessions = [
  session('gestor', 1, 1, 'working', { contextTokens: 128_000, contextWindow: 400_000 }),
  session('executor', 1, 2, 'working', { contextTokens: 61_000, contextWindow: 400_000,
    pendingPermissions: [permission('p1', 'shell', 'npm run test:integration -- --runInBand', { command: 'npm run test:integration -- --runInBand' })] }),
  session('revisao', 1, 3, 'idle', { contextTokens: 42_000, contextWindow: 200_000 }),
  session('conciliacao', 2, 1, 'dead', { detail: 'O processo do agente encerrou (código 1).' }),
  session('loja', 3, 1, 'working', { contextTokens: 90_000, contextWindow: 200_000 }),
  session('loja-codex', 3, 2, 'starting'),
  session('movel', 4, 1, 'working', { pendingQuestion: question('q1', 'O carrinho offline deve expirar depois de quanto tempo?', ['1 dia', '7 dias', 'Nunca']) }),
  session('design', 5, 1, 'idle'),
  session('infra', 6, 1, 'needs_attention'),
  session('observa', 7, 1, 'working', { compactingSince: NOW - 40_000 }),
  session('login', 8, 1, 'idle'),
  session('docs', 9, 1, 'idle', { backgroundOnly: true, backgroundTasks: [{ id: 'b1', type: 'shell', taskType: 'local_bash', prompt: '', description: 'npm run build -- --watch' }] }),
  session('relatorios', 10, 1, 'stopped'),
  session('antiga', 12, 1, 'stopped'),
]

const user = (min, text) => ({ kind: 'user', at: NOW + min * 60_000, message: { role: 'user', content: [{ type: 'text', text }] }, raw: {} })
const say = (min, text) => ({ kind: 'assistant', at: NOW + min * 60_000, message: { role: 'assistant', content: [{ type: 'text', text }] }, raw: {} })
const call = (min, id, name, input) => ({ kind: 'assistant', at: NOW + min * 60_000, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, raw: {} })
const back = (min, id, content) => ({ kind: 'user', at: NOW + min * 60_000, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, raw: {} })
// Uma conversa feita de encomenda: 'ok' e 'falha' são comandos que rodaram; os outros, falas.
export const talk = steps => steps.flatMap((step, i) => {
  if (step[0] === 'diga') return [user(i - 60, step[1])]
  if (step[0] === 'fala') return [say(i - 60, step[1])]
  const reply = back(i - 60, 'c' + i, step === 'ok' ? 'pronto' : 'exit 1')
  if (step === 'falha') reply.message.content[0].is_error = true
  return [call(i - 60, 'c' + i, 'shell', { command: 'renice 19 $$ >/dev/null; cd projeto && npm run etapa-' + i }), reply]
}).map((e, i) => ({ ...e, pos: i * 500 }))
const conversation = [
  user(-96, 'Coordene o limite de requisições do checkout: 20 por minuto por chave, com 429 e Retry-After. O Executor implementa e a Revisão confere.'),
  say(-95, 'Vou dividir em três partes e acompanhar cada uma.\n\n1. **Executor** escreve o limitador e os testes.\n2. **Revisão** lê o diff e procura corrida entre processos.\n3. Eu rodo a carga e comparo o p99 com o da semana passada.'),
  call(-94, 't1', 'shell', { command: 'git log --oneline -5' }), back(-94, 't1', 'a41c9e2 checkout: valida a moeda\n77d01ab recibos em lote'),
  call(-93, 't2', 'shell', { command: 'rg -n "rateLimit" src' }), back(-93, 't2', 'src/http/server.ts:41'),
  say(-90, 'O servidor já tem um gancho antes de cada rota, então o limite entra sem mexer no checkout:\n\n```ts\napp.addHook("preHandler", async (req, reply) => {\n  const { allowed, retryAfter } = await limiter.take(req.apiKey)\n  if (!allowed) return reply.code(429).header("Retry-After", retryAfter).send()\n})\n```\n\nO contador fica no Redis, com a janela deslizante de 60 segundos.'),
  user(-40, 'Perfeito. Antes de fechar, rode a carga com 50 chaves ao mesmo tempo e me diga se o p99 mudou.'),
  call(-39, 't3', 'shell', { command: 'k6 run --vus 50 carga/checkout.js' }), back(-31, 't3', 'http_req_duration p(99)=212ms'),
  say(-30, 'A carga terminou e o p99 ficou estável.\n\n| Medida | Semana passada | Agora |\n|---|---:|---:|\n| p50 | 48 ms | 49 ms |\n| p99 | 208 ms | 212 ms |\n| Respostas 429 | 0 | 1.140 |\n\nFalta o teste de integração, que o **Executor** está esperando a sua autorização para rodar. A Revisão não achou corrida entre processos, mas pediu um teste com o Redis fora do ar: veja `test/limiter.redis.test.ts`.'),
  user(-4, 'Pode incluir esse teste. Enquanto isso, escreva a nota para o changelog em português e inglês.'),
  say(-3, 'Incluído na lista do Executor. Estou escrevendo a nota agora e já volto com os dois textos para você revisar.'),
].map((e, i) => ({ ...e, pos: i * 500 }))

const limits = [['claude', 'session', 'session', 62, 300, 95], ['claude', 'weekly', 'weekly_all', 41, 10_080, 4000],
  ['codex', 'session', 'session', 28, 300, 140], ['codex', 'weekly', 'weekly_all', 55, 10_080, 5200]]
  .map(([provider, group, kind, percent, windowMinutes, reset]) => ({ provider, group, kind, percent, windowMinutes, resetsAt: at(reset), updatedAt: at(-2) }))
const engine = (id, label, more = {}) => ({ id, label, icon: id === 'codex' ? 'openai' : 'claude', models: [id === 'codex' ? 'gpt-demo' : 'claude-demo'], efforts: ['auto', 'high'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [], available: true, midTurnInput: true, ...more })
const state = (projectId, engineId, more) => ({ projectId, engine: engineId, autostart: false, autoResume: false, interruption: null,
  autoResumeLimit: false, usageLimit: null, taskResults: [], taskResultsHeld: false, wakeRequests: [], goal: null, ...more })
const triage = (projectId, more) => ({ projectId, pinned: false, settled: false, snoozedUntil: null, pinOrder: null, ...more })

const states = [
  state(8, 'claude', { usageLimit: { hitAt: at(-20), resetsAt: Math.floor(NOW / 1000) + 5400, action: 'none', origin: 'operator' } }),
  state(10, 'codex', { interruption: { at: at(-50), reason: 'off' } }),
]

// O mesmo dia, cheio: quarenta terminais, seis fixados, vinte pendências (licenças,
// perguntas e pendências do agente), cinco turnos terminados e oito trabalhando.
const more = ['Portal do cliente', 'Assinaturas', 'Notificações', 'Catálogo', 'Estoque', 'Entregas', 'Frete', 'Cupons', 'Atendimento', 'Painel interno',
  'Faturamento', 'Antifraude', 'Webhooks', 'Importador', 'Exportador', 'Busca', 'Recomendações', 'Avaliações', 'Cache de borda', 'Filas', 'Backups', 'Alertas',
  'Certificados', 'Testes de carga', 'Glossário', 'Guia da marca', 'Blog', 'Landing de verão']
  .map((name, i) => ({ id: 13 + i, name, icon: ['📦', '🧾', '🔔', '🗃️', '🚚', '🎟️', '🛟'][i % 7], color: ['#34d07a', '#f0a531', '#60a5fa', '#f0559b'][i % 4],
    groupId: i < 8 ? 3 : i < 14 ? 2 : null, sectorId: i >= 14 && i < 24 ? 2 : null, engines: [i % 3 ? 'claude' : 'codex'], path: '/trabalho/projeto-' + (13 + i), sortOrder: 13 + i }))
const moreTabs = Object.fromEntries(more.map(p => [p.id, [tab(p.id, p.engines[0], p.engines[0], 1)]]))
const first = p => ({ engine: p.engines[0], tabId: moreTabs[p.id][0].tabId })
const moreSessions = more.map((p, i) => ({ ...session('t' + p.id, 1, 1, i < 12 || (i >= 23 && i < 27) ? 'working' : i < 18 ? 'idle' : i < 22 ? 'needs_attention' : 'stopped'), ...first(p), projectId: p.id,
  ...(i < 6 && { pendingPermissions: [{ ...permission('m' + i, 'shell', ['npm run deploy -- --preview', 'docker compose up -d', 'rm -rf dist', 'git push origin revisao', 'npx playwright test', 'psql -f migracao.sql'][i], {}), expiresAt: NOW + (i + 2) * 150_000 }] }),
  ...(i >= 6 && i < 12 && { pendingQuestion: question('mq' + i, ['Qual fuso vale para o fechamento?', 'O frete grátis vale para o interior?', 'Cupom acumula com desconto à vista?', 'Quem recebe o aviso fora do horário?', 'Qual coluna identifica a filial?', 'O relatório sai por dia ou por semana?'][i - 6], ['Primeira opção', 'Segunda opção']) }) }))
const asked = more.slice(12, 18).map((p, i) => ({ projectId: p.id, engine: p.engines[0], done: [],
  waiting: [['Aprovar o texto do aviso', 'Conferir a conta de testes', 'Escolher o nome do plano', 'Liberar o acesso à homologação', 'Revisar a política de retenção', 'Confirmar a data da virada'][i]] }))

// O dia dos pedidos: cada aba aberta tem cartões sobre o campo, sozinhos ou juntos.
//   Executor    licença e fila           App móvel    pergunta com opções e fila
//   Gestor      pergunta (para dividir a tela com o Executor, do mesmo motor)
//   Login único credencial, limite e fila segurada
//   Revisão     tudo de uma vez: pergunta, duas licenças, credencial, interrompido, limite, goal, contexto e fila
const ask = (id, text, labels, more = {}) => { const q = question(id, text, labels); q.questions[0].options = labels.map(([label, description]) => ({ label, description })); return { ...q, ...more } }
const upd = { executor: {}, gestor: { pendingQuestion: ask('qg', 'O changelog em inglês segue o tom do português ou o do site?', [['Tom do português', 'Mais direto, frases curtas.'], ['Tom do site', 'Mais institucional.']]) },
  movel: { pendingQuestion: ask('q1', 'O carrinho offline deve expirar depois de quanto tempo?', [['1 dia', 'Evita preço velho, mas perde compra de fim de semana.'], ['7 dias', 'Cobre a maior parte das voltas ao carrinho.'], ['Nunca', 'Confere preço e estoque só na hora de pagar.']]) },
  login: { authExpired: true, contextTokens: 88_000, contextWindow: 200_000 },
  revisao: { status: 'working', authExpired: true, contextTokens: 182_000, contextWindow: 200_000,
    pendingQuestion: ask('qr', 'Encontrei dois caminhos para o teste com o Redis fora do ar. Qual deles vale?', [['Derrubar o contêiner', 'Mais fiel, leva 40 s a mais.'], ['Simular a queda', 'Rápido, não cobre a reconexão.']]),
    pendingPermissions: [
      permission('r1', 'Bash', 'Derruba o Redis de teste', { command: 'docker compose -f compose.test.yml stop redis && npm run test:limiter -- --runInBand', description: 'Derruba o Redis de teste' }),
      { ...permission('r2', 'Edit', 'Ajusta o limite', { file_path: '/trabalho/projeto-1/test/limiter.redis.test.ts', old_string: 'const limit = 20\nconst windowMs = 60_000', new_string: 'const limit = 20\nconst windowMs = 1_000\nconst grace = 50' }),
        rules: [{ toolName: 'Edit', ruleContent: '/test/**' }], expiresAt: NOW + 90_000 }] } }
const queued = (id, text) => ({ id, text, createdAt: at(-3), via: 'chat' })
const queues = {
  '1:codex:executor': { tabId: tabOf(1, 2).tabId, items: [queued(1, 'Depois do teste, atualize o README com o novo cabeçalho Retry-After.'), queued(2, 'E abra o rascunho do PR.')], paused: false, pauseReason: null },
  '1:claude': { items: [queued(3, 'Confira também o teste de carga.'), queued(4, 'Compare com a versão de dezembro.'), queued(5, 'Resuma em três linhas.')], paused: true, pauseReason: 'manual' },
  '4:claude': { items: [queued(6, 'Use a mesma regra no app do tablet.')], paused: false, pauseReason: null },
  '8:claude': { items: [queued(7, 'Continue de onde parou.')], paused: false, pauseReason: null },
}
const cardStates = [
  state(8, 'claude', { usageLimit: { hitAt: at(-20), resetsAt: Math.floor(NOW / 1000) + 5400, action: 'none', origin: 'operator' } }),
  state(1, 'claude', { usageLimit: { hitAt: at(-9), resetsAt: Math.floor(NOW / 1000) + 7800, action: 'none', origin: 'operator' }, interruption: { at: at(-50), reason: 'off' },
    goal: { criterion: 'Testes verdes', status: 'paused', pause: 'limit', turns: 6, max: 20, evidence: null } }),
]

// Os pedidos que não vêm na sessão, todos no Login único: entrar num site, entregar uma
// credencial e acordar um terminal offline. Só os ensaios que pedem recebem estes.
export const outside = {
  login: { id: 'l1', projectId: 8, engine: 'claude', origin: 'https://homologacao.exemplo', display: 'homologacao.exemplo', fields: ['username', 'password'], submit: true, source: 'agent', vault: 'off', choices: [] },
  credential: { id: 'c1', localId: 'login', tabId: tabOf(8, 1).tabId, generation: 'g-login', expires: NOW + 600_000, vault: false, state: 'pending', operation: 'command', purpose: 'Renovar o certificado de teste',
    argv: ['./renovar.sh', '--ambiente', 'teste'], cwd: '/trabalho/projeto-8', timeout: 60, fields: [{ name: 'TOKEN_TESTE', label: 'Token de teste', delivery: 'env' }] },
  wake: { type: 'terminal_state', state: state(8, 'claude', { wakeRequests: [{ projectId: 7, projectName: 'Observabilidade', revision: 'v1', suggested: 'claude', otherRequests: 0, error: null,
    engines: [{ id: 'claude', lastUsedAt: at(-600), blocked: null, operatorMessages: 0, taskResults: 0, goal: false }], requests: [{ id: 41, kind: 'task', excerpt: 'Confira se o painel de erros do login mostra a versão nova.' }] }] }) },
  // Só em Precisa de mim: usar um site, aprovar um passo de automação e liberar um limite de gasto.
  site: { id: 's1', projectId: 3, origin: 'https://loja.exemplo', callers: [{ engine: 'claude' }] },
  flow: { project: 6, key: '6/e1/publicar', label: 'Publicar a versão', decision: { run: 'e1', name: 'publicar', label: 'Publicar a versão', title: 'Publicar a versão 4.2 na homologação?', revision: 1, kind: 'approval' } },
  budget: { id: 'b1', name: 'Limite do mês', cycle: '2027-01', unit: 'tokens', level: 100, value: 1_000_000, at: NOW - 60_000, decision: true },
}
export const licence = permission

export const day = scene => scene === 'cards'
  ? { projects, groups, tabs, decisions: [], pins: [1, 6], sessions: sessions.map(s => ({ ...s, ...upd[s.localId] })) }
  : scene
  ? { projects: [...projects, ...more], groups: [...groups, { id: 3, name: 'Operação', icon: '🚚', color: '#60a5fa', sortOrder: 3, sectorId: 1 }], sessions: [...sessions, ...moreSessions], tabs: { ...tabs, ...moreTabs }, decisions: asked, pins: [1, 6, 13, 19, 32, 35] }
  : { projects, groups, sessions, tabs, decisions: [], pins: [1, 6] }

export function responses(full = false) {
  const { projects, groups, sessions, tabs, pins } = day(full)
  const panel = { projects, groups, sectors, schedules: [], 'slash-commands': ['/compact', '/model'], 'context-alert': { steps: full === 'cards' ? [150_000] : [] } }
  return {
    '/api/auth/me': { id: 1, setupRequired: false, username: 'demo', isAdmin: true, projectIds: [] },
    '/api/initial-panel': panel, '/api/projects': projects, '/api/groups': groups, '/api/sectors': sectors, '/api/schedules': [],
    '/api/sessions': sessions, '/api/engines': full === 'cards' ? [engine('claude', 'Claude Code', { models: ['', 'opus', 'sonnet', 'haiku', 'claude-demo'], efforts: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], permissions: ['default', 'acceptEdits', 'plan', 'bypassPermissions'], contextManagement: true, chat: { rest: true } }),
      engine('codex', 'Codex', { models: ['', 'gpt-demo', 'gpt-demo-mini'], efforts: ['low', 'medium', 'high', 'max'], permissions: [], contextManagement: true })] : [engine('claude', 'Claude Code'), engine('codex', 'Codex')],
    '/api/prefs': {}, '/api/terminals/state': states, '/api/browser/tabs': { tabs: [] }, '/api/local-apps/terminals': { options: [], chosen: null },
    '/api/usage': { limits, codexCredits: { balance: 19 }, active: ['claude', 'codex'] },
    '/api/triage': [...pins.map((id, i) => triage(id, { pinned: true, pinOrder: i + 1 })), triage(12, { settled: true })],
    ...(full === 'cards' && {
      '/api/context-alert': { steps: [150_000] }, '/api/auto-compact': { pct: 80, native: false }, '/api/permission-timeout': { minutes: 15 }, '/api/codex-auto-rest': { minutes: 30 },
      '/api/local-apps': { local: true, folder: true, vscode: true, terminal: true }, '/api/projects/1/plugin-analysis': { analysis: null, backfill: { done: 0, total: 0 } },
      '/api/projects/1/actions': [{ id: 1, projectId: 1, name: 'Publicar homologação', command: 'npm run deploy', autoClose: false, running: false }, { id: 2, projectId: 1, name: 'Testes de carga', command: 'k6 run', autoClose: false, running: true }],
      ...Object.fromEntries(['1:codex', '1:claude', '4:claude', '8:claude'].map(key => [`/api/projects/${key.replace(':', '/terminals/')}/queue`,
        url => queues[key + (url.includes(tabOf(1, 2).tabId) ? ':executor' : '')] ?? { items: [], paused: false, pauseReason: null }])),
    }),
    ...Object.fromEntries(Object.entries(tabs).map(([id, rows]) => [`/api/projects/${id}/tabs`, rows])),
    ...Object.fromEntries(sessions.map(s => [`/api/sessions/${s.localId}/history`, { events: s.localId === 'gestor' || full === 'cards' ? conversation : [], before: 0, atStart: true }])),
  }
}

// O que o servidor mandaria pelo WebSocket ao abrir a página.
export const wire = (full = false) => [
  (({ sessions, tabs, decisions }) => ({ type: 'sessions_snapshot', sessions, tabs, extraTabs: true, decisions }))(day(full)),
  ...(full === 'cards' ? cardStates : states).map(state => ({ type: 'terminal_state', state })),
  ...['O token novo já está nos botões.', 'Atualizei os campos de formulário.', 'Faltam só os avisos.'].map(text =>
    ({ type: 'session_event', localId: 'design', generation: 'g-design', event: say(-10, text) })),
]
