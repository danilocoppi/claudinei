// Dados inventados de Uso, Automações e Configurações, no mesmo dia do palco de uso diário
// (ver daily-use-fixtures.mjs). Cobrem o comum e o difícil: nomes longos, limite estourado,
// limite sem medida, motor sem preço, e uma automação em cada estado.
import { NOW } from './daily-use-fixtures.mjs'

const HOUR = 3_600_000, DAY = 24 * HOUR
const day = n => new Date(NOW - n * DAY).toISOString().slice(0, 10)
const totals = (spent, read = spent * 6) => ({ input: Math.round(spent * .55), output: Math.round(spent * .3), cacheWrite: Math.round(spent * .15), cacheRead: read, reasoning: Math.round(spent * .08), spent })
const coverage = (usd, tokens, unpriced = 0) => ({ rateIds: ['r1'], knownUsd: usd, estimatedUsd: 0, knownTokens: tokens, estimatedTokens: 0, zeroTokens: 0, unpricedTokens: unpriced,
  incompleteCounters: false, partial: unpriced > 0, coverage: tokens / (tokens + unpriced) })
const terminal = (id, name, path, usd, spent, engine, more = {}) => ({ projectIds: [id], names: [name], path, byEngine: { [engine]: totals(spent) }, totals: totals(spent), coverage: coverage(usd, spent),
  cost: { total: usd, main: usd * .62, sub: usd * .26, cold: usd * .12 }, ...more })
const limits = [['claude', 'session', 'session', 62, 300, 95], ['claude', 'weekly', 'weekly_all', 41, 10_080, 4000], ['codex', 'session', 'session', 28, 300, 140], ['codex', 'weekly', 'weekly_all', 55, 10_080, 5200]]
  .map(([provider, group, kind, percent, windowMinutes, reset]) => ({ provider, group, kind, percent, windowMinutes, resetsAt: new Date(NOW + reset * 60_000).toISOString(), updatedAt: new Date(NOW - 120_000).toISOString() }))

const part = (engine, model, category, tokens, usd, more = {}) => ({ engine, model, origin: 'main', cold: false, category, rateId: 'r1', status: usd == null ? 'unpriced' : 'known', tokens, usd, ...(usd == null && { rateId: null, reason: 'missingModel' }), ...more })
const rate = { id: 'r1', provider: 'anthropic', model: 'claude-demo', revision: 'demo-2026-12', effectiveFrom: '2026-12-01T00:00:00Z', unit: 'USD/1M', source: 'https://exemplo.test/precos', consultedOn: '2026-12-20', fallback: false,
  prices: { input: 5, output: 25, cacheRead: .5, write5m: 6.25, write1h: 10 } }
function series(period) {
  const hourly = period === '24h', count = hourly ? 24 : Number.parseInt(period)
  return Array.from({ length: count }, (_, i) => {
    const usd = 14 + 11 * Math.abs(Math.sin(i * 1.7)), spent = Math.round(usd * 230_000)
    return { bucket: new Date(NOW - (count - 1 - i) * (hourly ? HOUR : DAY)).toISOString().slice(0, hourly ? 13 : 10), ...totals(spent), cost: usd, coverage: coverage(usd, spent) }
  })
}
export const report = period => ({
  period, totals: totals(41_800_000, 260_000_000), cost: { total: 184.36, main: 112.4, sub: 48.1, cold: 23.86, byType: { read: 71, write: 52, output: 41, input: 20.36 } },
  pricing: { ...coverage(184.36, 36_200_000, 5_600_000), revision: 'demo', rates: [rate], parts: [part('claude', 'claude-demo', 'cacheRead', 142_000_000, 71), part('claude', 'claude-demo', 'output', 1_640_000, 41), part('codex', 'gpt-demo', 'input', 9_000_000, 20.36),
    part('codex', 'gpt-demo', 'cacheRead', 88_000_000, 52), part('kimi', 'kimi-demo', 'input', 5_600_000, null)], grossReadUsd: 123, writeUsd: 52, hypothesis: 'all-input-fresh-same-output', netUsd: null },
  unpriced: { tokens: 5_600_000, models: ['kimi-demo'] }, cachePct: 86.2,
  engines: { measured: 3, used: 4, targets: { 'task/214': { title: 'Limite de requisições do checkout', projectId: 1 } }, rows: [
    { engine: 'claude', tokens: 24_300_000, api: 112, subagent: 6_200_000, days: [0, 1, 2].map(n => ({ date: day(n), tokens: 3_400_000 - n * 400_000 })), groups: [{ kind: 'task', id: '214', spent: 2_100_000 }, { kind: 'project', id: '', spent: 800_000 }] },
    { engine: 'codex', tokens: 11_900_000, api: 72.36, subagent: null, days: [], groups: [] },
    { engine: 'kimi', tokens: 5_600_000, api: null, subagent: null, days: [], groups: [] },
    { engine: 'cursor', tokens: null, api: null, subagent: null, days: [], groups: [] }] },
  terminals: [terminal(1, 'API de pagamentos', '/trabalho/projeto-1', 71.2, 15_200_000, 'claude'), terminal(3, 'Loja web', '/trabalho/projeto-3', 44.9, 9_800_000, 'codex'),
    terminal(6, 'Infraestrutura', '/trabalho/projeto-6', 31.4, 6_100_000, 'codex'), terminal(4, 'App móvel', '/trabalho/projeto-4', 22.6, 4_300_000, 'claude'),
    terminal(9, 'Site de documentação com um nome comprido para conferir a quebra de linha', '/trabalho/projeto-9', 9.7, 2_400_000, 'claude'),
    { projectIds: [], names: [], path: null, byEngine: { kimi: totals(5_600_000, 0) }, totals: totals(5_600_000, 0), coverage: coverage(0, 0, 5_600_000), cost: { total: 0, main: 0, sub: 0, cold: 0 } }],
  models: [{ model: 'claude-demo', engine: 'claude', totals: totals(21_000_000), cost: 102.4, coverage: coverage(102.4, 21_000_000) }, { model: 'gpt-demo', engine: 'codex', totals: totals(11_900_000), cost: 72.36, coverage: coverage(72.36, 11_900_000) },
    { model: 'claude-demo-mini', engine: 'claude', totals: totals(3_300_000), cost: 9.6, coverage: coverage(9.6, 3_300_000) }, { model: 'kimi-demo', engine: 'kimi', totals: totals(5_600_000, 0), cost: null, coverage: coverage(0, 0, 5_600_000) }],
  series: series(period),
  byTab: [{ tabId: '00000000-0000-4000-8000-000000000102', name: 'Executor', project: 'API de pagamentos', engine: 'codex', totals: totals(6_000_000), coverage: coverage(31, 6_000_000), usd: 31, parts: [{ kind: 'conversation', spent: 3_900_000, usd: 20, unpriced: 0 }, { kind: 'task', task: 214, chain: 9, attempt: 'a1b2c3d4', spent: 2_100_000, usd: 11, unpriced: 0 }] }],
  agents: [{ role: 'main', engine: 'claude', model: 'claude-demo', sessions: 41, spent: 15_100_000, cacheWrite: 2_000_000, cacheRead: 91_000_000 }, { role: 'sub', engine: 'claude', model: 'claude-demo-mini', sessions: 118, spent: 6_200_000, cacheWrite: 900_000, cacheRead: 22_000_000 }],
  cacheDrops: [{ hour: day(1) + 'T14', folder: '/trabalho/projeto-3', engine: 'claude', model: 'claude-demo', before: 91, after: 40, input: 800_000, cacheWrite: 300_000, cacheRead: 900_000, output: 40_000 }],
  oldestHour: '2026-11-01T00', index: { running: false, filesDone: 412, filesTotal: 412, lastPassAt: new Date(NOW - 60_000).toISOString(), claudeDetail: { done: 300, total: 300 } },
})

const budget = (id, name, period, unit, limit, value, more = {}) => ({ kind: 'budget', id, version: 1, name, zone: 'America/Sao_Paulo', period, unit, limit, block: false, cycle: period === 'month' ? '2027-01' : '2026-12-28', value, partial: false, held: false, ...more })
export const finance = {
  plans: [{ kind: 'plan', id: 'p1', version: 1, name: 'Claude Max', zone: 'America/Sao_Paulo', amount: 200, currency: 'USD', renew: 5, engines: ['claude'], account: 'equipe', from: '2026-10-05', fee: 46.67, api: 112, coverage: 1, partial: false },
    { kind: 'plan', id: 'p2', version: 1, name: 'ChatGPT Pro', zone: 'America/Sao_Paulo', amount: 1100, currency: 'BRL', renew: 18, engines: ['codex'], from: '2026-11-18', fee: 256.6, api: 72.36, coverage: 1, partial: false }],
  budgets: [budget('b1', 'Limite do mês', 'month', 'USD', 400, 212.4), budget('b2', 'API de pagamentos', 'week', 'USD', 60, 71.2, { project: 1, block: true, held: true }),
    budget('b3', 'Codex da semana', 'week', 'tokens', 14_000_000, 11_900_000, { engine: 'codex' }), budget('b4', 'Motores sem preço', 'month', 'USD', 50, null, { partial: true })],
  alerts: [{ scope: 1, id: 'b2', name: 'API de pagamentos', cycle: '2026-12-28', unit: 'USD', level: 100, value: 60.2, at: NOW - 5 * HOUR, decision: true }, { id: 'b3', name: 'Codex da semana', cycle: '2026-12-28', unit: 'tokens', level: 80, value: 11_300_000, at: NOW - 20 * HOUR, decision: false }],
  compare: [{ engine: 'claude', model: null, tokens: 24_300_000, api: 112, cache: .88, coverage: 1, tasks: 41, priced: 41, perTask: 2.73, sources: ['demo'], partial: false }, { engine: 'claude', model: 'claude-demo', tokens: 21_000_000, api: 102.4, cache: .89, coverage: 1, tasks: 33, priced: 33, perTask: 3.1, sources: ['demo'], partial: false },
    { engine: 'codex', model: null, tokens: 11_900_000, api: 72.36, cache: .84, coverage: 1, tasks: 28, priced: 28, perTask: 2.58, sources: ['demo'], partial: false }, { engine: 'kimi', model: 'kimi-demo', tokens: 5_600_000, api: null, cache: null, coverage: 0, tasks: 4, priced: 0, perTask: null, sources: [], partial: true }],
  forecast: { low: 690, high: 870 }, forecastMissing: ['kimi'], forecastGapDays: 2, days: 14, coverage: .87, zone: 'America/Sao_Paulo', since: day(6), until: day(0), revision: 'demo',
}
export const notice = { id: 'b2', scope: 1, name: 'API de pagamentos', cycle: '2026-12-28', unit: 'USD', level: 100, value: 60.2, at: NOW - 5 * HOUR, decision: true }

const TAB = '00000000-0000-4000-8000-000000000101'
const agent = (text, more = {}) => ({ kind: 'agent', text, tabId: TAB, success: 0, failure: 0, ...more })
const flow = (id, name, steps, more = {}) => ({ id, name, steps, budget: 50_000, cron: '', revision: 1, enabled: true, nextAt: null, ...more })
const flows = [
  flow('f1', 'Revisão noturna', [agent('Revise as mudanças do dia e aponte riscos.')], { cron: '0 2 * * *', nextAt: NOW + 14 * HOUR, revision: 4 }),
  flow('f2', 'Publicar a versão', [agent('Rode os testes.', { success: 2 }), { kind: 'approval', text: 'Publicar na homologação?', success: 3, failure: 0 }, agent('Publique.')], { revision: 7 }),
  flow('f3', 'Atualizar dependências com aprovação', [agent('Liste o que precisa mudar.')], { cron: '0 8 * * 1', nextAt: NOW + 3 * DAY }),
  flow('f4', 'Repetir testes até passar', [{ kind: 'command', text: 'Rodar a suíte', argv: ['npm', 'test'], success: 0, failure: 0 }], {}),
  flow('f5', 'Comparar p99 com a semana passada e avisar quando passar do combinado com a equipe', [agent('Compare as medidas.')], { enabled: false }),
  flow('f6', 'Resumo semanal', [agent('Resuma a semana.')], { cron: '0 18 * * 5', nextAt: NOW + 4 * DAY }),
]
const entry = (name, kind, step, state, more = {}) => ({ name, kind, step, state, summary: '', attempt: 1, started: NOW - 25 * 60_000, ...more })
const run = (id, f, state, started, more = {}) => ({ id, flow: f.id, plan: f, revision: 1, step: 1, state, task: null, spent: 18_400, started, updated: started + 300_000, reason: '', history: [{ step: 1, at: started, event: 'ready', task: null }], journal: [], ...more })
const runs = [
  run('e1', flows[1], 'approval', NOW - 25 * 60_000, { step: 2, journal: [entry('testes', 'agent', 1, 'completed', { summary: 'Rode os testes.', finished: NOW - 12 * 60_000, task: 231, tokens: 18_400, costUsd: .42, result: '4 suítes, 212 testes, nenhuma falha.' }), entry('publicar', 'approval', 2, 'approval', { summary: 'Publicar na homologação?', started: NOW - 12 * 60_000 })] }),
  run('e2', flows[0], 'waiting', NOW - 6 * 60_000, { task: 236, journal: [entry('revisar', 'agent', 1, 'waiting', { summary: 'Revise as mudanças do dia e aponte riscos.', started: NOW - 6 * 60_000, task: 236 })] }),
  run('e3', flows[3], 'failed', NOW - 3 * HOUR, { reason: 'failed', journal: [entry('suíte', 'command', 1, 'failed', { summary: 'npm test', started: NOW - 3 * HOUR, finished: NOW - 3 * HOUR + 240_000, error: 'failed', result: 'limiter.redis.test.ts: 1 falha' })] }),
  run('e4', flows[2], 'paused', NOW - 26 * HOUR, { journal: [entry('listar', 'agent', 1, 'paused', { summary: 'Liste o que precisa mudar.', started: NOW - 26 * HOUR })] }),
  run('e5', flows[5], 'completed', NOW - 3 * DAY, { journal: [entry('resumir', 'agent', 1, 'completed', { summary: 'Resuma a semana.', started: NOW - 3 * DAY, finished: NOW - 3 * DAY + 400_000, result: 'Resumo enviado.' })] }),
]
const stat = (state, active, failed, finished, tokens, last) => ({ state, active, failed, finished, count: finished + active, tokens, last })
export const board = url => {
  const q = new URL(url, 'http://uso.invalid').searchParams, only = q.get('flow'), picked = q.get('run'), all = q.get('all') === '1'
  const list = runs.filter(r => !only || r.flow === only)
  return { enabled: true, cursor: 'c1', keepDays: 90, codes: [], flows, more: false, stats: { f1: stat('waiting', 1, 1, 31, 540_000, NOW - 6 * 60_000), f2: stat('approval', 1, 0, 6, 210_000, NOW - 25 * 60_000), f3: stat('paused', 1, 0, 2, 80_000, NOW - 26 * HOUR), f4: stat('failed', 0, 3, 9, 12_000, NOW - 3 * HOUR), f6: stat('completed', 0, 0, 4, 44_000, NOW - 3 * DAY) },
    recent: list.map(r => ({ id: r.id, flow: r.flow, name: r.plan.name, started: r.started, state: r.state, spent: r.spent, updated: r.updated, revision: 1 })), runs: picked ? list.filter(r => r.id === picked) : list.slice(0, 1),
    ...(all && { overview: flows.map((f, i) => ({ id: f.id, name: f.name, project: [1, 1, 3, 6, 9, 4][i], nextAt: f.nextAt, enabled: f.enabled ? 1 : 0 })) }) }
}
export const screens = ({ empty = false, broken = false } = {}) => ({
  '/api/usage': { limits, codexCredits: { balance: 19 }, active: ['claude', 'codex'], tokens: {} },
  '/api/usage/report': url => report(new URL(url, 'http://uso.invalid').searchParams.get('period')),
  '/api/usage/finance': (url, body) => body ? { ok: true } : empty ? { ...finance, plans: [], budgets: [], alerts: [], compare: [], forecast: null, forecastMissing: [], shortfall: { reason: 'days', count: 5 } } : finance,
  '/api/usage/finance/alerts': [notice], '/api/usage/tariffs': { revision: 'demo', rates: [rate] },
  '/api/usage/candidates': { id: 'c', enabled: false, items: [], source: 'https://exemplo.test/a', secondary: 'https://exemplo.test/b' },
  ...Object.fromEntries([1, 3, 4, 6, 9].map(id => [`/api/projects/${id}/workflows`, url => empty ? { ...board(url), flows: [], runs: [], recent: [], stats: {}, overview: [] } : board(url)])),
  '/api/workflows/pending': { cursor: '1', items: [] },
  '/api/fs/list': { path: '/trabalho', parent: '/', entries: ['loja-web', 'pagamentos', 'um-projeto-com-um-nome-bem-comprido-para-conferir-a-quebra'].map(name => ({ name, path: '/trabalho/' + name })) },
  '/api/settings/default-folder': { path: null, effective: '/trabalho', missing: false }, '/api/local-apps/terminals': { options: [{ id: 'kitty', label: 'kitty' }, { id: 'gnome', label: 'GNOME Terminal' }], chosen: 'kitty' },
  '/api/speech/models': { parakeet: true, turbo: true, tagarela: true }, '/api/speech/music': { available: true }, '/api/dictation/vocabulary': { userId: 1, projectId: null, revision: 2, entries: [{ heard: 'rediz', preferred: 'Redis', mode: 'apply', scope: 'personal', enabled: true }] },
  '/api/engine-diagnostics': [{ id: 'claude', path: '/opt/demo/claude', version: '3.1.0', account: true }], '/api/pages/settings': { network: 'cdn' },
  ...(broken && { '/api/usage/report': { $status: 503 }, '/api/usage/finance': { $status: 503 }, '/api/projects/1/workflows': { $status: 503 } }),
})
