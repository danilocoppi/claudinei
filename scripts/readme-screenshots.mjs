#!/usr/bin/env node
// Capturas do README (docs/assets/*.png) a partir de uma instância de teste com
// dados fictícios. Nada aqui lê ou escreve dados do operador:
//
//  - a instância sobe na porta 9197 (DEMO_PORT) com HOME, banco, páginas,
//    acompanhamento e pastas de projeto dentro de /tmp/readme-demo (DEMO_DIR).
//    Com a HOME falsa, o cartão de uso não acha conta nenhuma (Claude, Codex,
//    Kimi) e os transcripts ficam em /tmp/readme-demo/home/.claude;
//  - o PATH só tem o Node 24 e /usr/bin:/bin. O Claude é um CLI falso que este
//    roteiro grava em /tmp/readme-demo/bin/claude: fala stream-json, escreve o
//    transcript e conversa em inglês sobre projetos inventados (SCENES abaixo).
//    Codex, Kimi e OpenCode apontam para um executável vazio, só para aparecerem
//    no seletor de motores;
//  - o seed cria usuário, setores, grupos, terminais, sessões, agendamentos e
//    ações pela API (header Origin obrigatório) e manda as mensagens pelo
//    WebSocket, como a interface faz.
//
// Pré-requisitos: web/dist (cd web && npx vite build), Node 24 em NODE24_BIN,
// Playwright (PLAYWRIGHT_MODULE, caminho absoluto do index.mjs) com o Chromium
// em ~/.cache/ms-playwright e, para reduzir os PNGs, python3 com Pillow.
//
// Uso (da raiz do repositório):
//   node scripts/readme-screenshots.mjs           prepara, sobe, semeia, captura e desliga
//   node scripts/readme-screenshots.mjs --keep    idem, mas deixa a instância no ar
//   node scripts/readme-screenshots.mjs --capture só captura (instância já semeada)
//   node scripts/readme-screenshots.mjs --stop    desliga a instância (pelo PID) e apaga DEMO_DIR
//
// A instância é desligada só pelo PID gravado em DEMO_DIR/server.pid.
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const DEMO = resolve(process.env.DEMO_DIR ?? '/tmp/readme-demo')
const PORT = Number(process.env.DEMO_PORT ?? 9197)
// Travas antes de qualquer rmSync ou servidor: DEMO_DIR é apagado inteiro no
// --stop e no fim da captura, então só vale uma pasta dentro de /tmp/; e a
// porta 9105 é a do Claudinei real (e 9100 a do Vite em modo dev).
if (!DEMO.startsWith('/tmp/') || DEMO === '/tmp/') {
  console.error(`✘ DEMO_DIR precisa ficar dentro de /tmp/ (recebido: ${DEMO}); o roteiro apaga essa pasta inteira.`)
  process.exit(1)
}
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535 || PORT === 9105 || PORT === 9100) {
  console.error(`✘ DEMO_PORT inválida: ${process.env.DEMO_PORT}. Use uma porta livre de 1024 a 65535, fora de 9105 (o Claudinei real) e 9100 (o Vite).`)
  process.exit(1)
}
const BASE = `http://127.0.0.1:${PORT}`
const NODE24_BIN = process.env.NODE24_BIN ?? '/usr/local/n/versions/node/24.15.0/bin'
const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE ?? 'playwright'
const OUT = join(repo, 'docs', 'assets')
const HOME = join(DEMO, 'home')
const CODE = join(DEMO, 'code')
const PID_FILE = join(DEMO, 'server.pid')
const USER = { username: 'alex', password: 'demo-password-2026' }
const flags = new Set(process.argv.slice(2))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------------------
// Mundo fictício
// ---------------------------------------------------------------------------

const SECTORS = [
  { name: 'Product', icon: '🧭', groups: [
    { name: 'Storefront', icon: '🛍️', projects: ['web-shop', 'mobile-app', 'design-system'] },
    { name: 'Payments API', icon: '💳', projects: ['payments-api', 'ledger-service', 'fraud-rules'] },
  ] },
  { name: 'Platform', icon: '🏗️', groups: [], projects: ['infra', 'observability', 'auth-service'] },
  { name: 'Labs', icon: '🧪', groups: [], projects: ['docs-site', 'data-pipeline', 'search-prototype'] },
]
const PROJECT_ICONS = {
  'web-shop': '🛒', 'mobile-app': '📱', 'design-system': '🎨', 'payments-api': '💳', 'ledger-service': '📒',
  'fraud-rules': '🛡️', infra: '☁️', observability: '📈', 'auth-service': '🔐', 'docs-site': '📚',
  'data-pipeline': '🔀', 'search-prototype': '🔎',
}
const ENGINES = {
  'docs-site': ['claude', 'codex', 'opencode'], 'web-shop': ['claude', 'codex'], 'data-pipeline': ['claude', 'kimi'],
}

// Mensagens do operador, por terminal, na ordem. `mode` é o modo de permissão da sessão.
const CONVERSATIONS = [
  { project: 'docs-site', messages: ['Write the migration guide from v2 to v3 of the SDK.'] },
  { project: 'observability', messages: ['Add an alert when checkout p99 latency stays over 800 ms for 5 minutes.'] },
  { project: 'data-pipeline', messages: ['Chart the nightly ETL duration for the last 14 days and tell me what changed.'] },
  { project: 'ledger-service', messages: ['The nightly reconciliation reports 3 mismatched entries since Friday. Find out why.'] },
  { project: 'fraud-rules', messages: ['Tune the velocity rule: too many false positives on returning customers.'] },
  { project: 'design-system', messages: ['Rename the color tokens to the new semantic names and update every component.'] },
  { project: 'mobile-app', messages: ['Add offline mode to the cart: people should be able to add items without a connection.'] },
  { project: 'web-shop', mode: 'default', messages: ['Ship the new product filters: add the facets table migration and seed it with the current categories.'] },
  { project: 'payments-api', messages: [
    'Add rate limiting to the checkout endpoint: 20 requests per minute per API key, and return 429 with a Retry-After header.',
    'Looks good. Load-test it with 50 concurrent keys before I merge, and keep an eye on p99.',
  ] },
]

const SCHEDULES = [
  { project: 'payments-api', name: 'Dependency audit', task: 'Run npm audit and open a PR for any high or critical advisory, with the changelog of each bump.', cadence: { kind: 'weekly', weekdays: [1], at: '08:00' }, model: 'sonnet' },
  { project: 'payments-api', name: 'Flaky test report', task: 'Re-run the integration suite 5 times and list tests that failed at least once, with the error of each.', cadence: { kind: 'daily', at: '06:30', weekdays: [1, 2, 3, 4, 5] } },
  { project: 'payments-api', name: 'Webhook retries', task: 'Check the webhook dead-letter queue and summarize failures by merchant and status code.', cadence: { kind: 'every', n: 2, unit: 'hours', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' } },
]
const ACTIONS = [
  { project: 'docs-site', name: 'Build docs', command: 'npm run build' },
  { project: 'docs-site', name: 'Preview docs', command: 'npm run preview' },
  { project: 'docs-site', name: 'Publish', command: 'npm run publish -- --channel stable' },
]

// Gráfico do data-pipeline (show_page).
const ETL = [21.8, 22.4, 21.5, 22.9, 22.1, 21.7, 23.0, 40.2, 41.5, 39.8, 42.3, 41.1, 40.6, 41.9]
function etlChart() {
  const w = 1200, h = 250, left = 44, bottom = 34, top = 18
  const bw = (w - left - 12) / ETL.length
  const y = (v) => top + (h - top - bottom) * (1 - v / 50)
  const bars = ETL.map((v, i) => {
    const x = left + i * bw + 5
    const day = 17 + i
    const color = i >= 7 ? '#f5a524' : '#4f8cff'
    return `<rect x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${(bw - 10).toFixed(1)}" height="${(y(0) - y(v)).toFixed(1)}" rx="3" fill="${color}"/>`
      + `<text x="${(x + (bw - 10) / 2).toFixed(1)}" y="${h - 14}" text-anchor="middle">${day}</text>`
  }).join('')
  const grid = [0, 10, 20, 30, 40, 50].map((v) =>
    `<line x1="${left}" x2="${w - 8}" y1="${y(v)}" y2="${y(v)}" stroke="#2a3140"/><text x="${left - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')
  const mark = left + 7 * bw
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:18px 20px;background:#141821;color:#d8dee9;font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
h1{font-size:15px;margin:0 0 2px;font-weight:600}.sub{color:#8b95a7;margin:0 0 10px}
svg text{fill:#8b95a7;font-size:11px}.legend{display:flex;gap:18px;color:#8b95a7;margin-top:6px}
.dot{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
.kpis{display:flex;gap:12px;margin:8px 0 4px}.kpi{background:#1b2130;border:1px solid #2a3140;border-radius:8px;padding:8px 12px}
.kpi b{display:block;font-size:18px;color:#fff}.kpi span{color:#8b95a7;font-size:12px}
</style></head><body>
<h1>nightly_etl — duration per run (minutes)</h1><p class="sub">Nov 17 – Nov 30, 2026 · 14 runs</p>
<div class="kpis"><div class="kpi"><b>22.2 min</b><span>median before Nov 24</span></div><div class="kpi"><b>41.1 min</b><span>median since Nov 24</span></div><div class="kpi"><b>+85%</b><span>all in <code>enrich_orders</code></span></div></div>
<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${grid}${bars}
<line x1="${mark}" x2="${mark}" y1="${top - 6}" y2="${y(0)}" stroke="#f5a524" stroke-dasharray="4 4"/>
<text x="${mark + 6}" y="${top + 4}" style="fill:#f5a524">orders_enriched → full refresh (a41c9e2)</text></svg>
<div class="legend"><span><i class="dot" style="background:#4f8cff"></i>incremental</span><span><i class="dot" style="background:#f5a524"></i>full refresh</span></div>
</body></html>`
}

const RATE_LIMIT_TS = `import type { FastifyReply, FastifyRequest } from 'fastify'
import { redis } from '../lib/redis.js'

export interface RateLimitOptions {
  limit: number
  windowMs: number
}

/** Sliding window per API key, shared by every replica through Redis. */
export function rateLimit({ limit, windowMs }: RateLimitOptions) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const key = \`rl:checkout:\${req.apiKey.id}\`
    const now = Date.now()
    const [, , count, oldest] = await redis.multi()
      .zremrangebyscore(key, 0, now - windowMs)
      .zadd(key, now, \`\${now}:\${req.id}\`)
      .zcard(key)
      .zrange(key, 0, 0, 'WITHSCORES')
      .pexpire(key, windowMs)
      .exec()
    if (Number(count) > limit) {
      const retryAfter = Math.ceil((Number(oldest[1]) + windowMs - now) / 1000)
      return reply.code(429).header('Retry-After', retryAfter).send({ error: 'rate_limited', retryAfter })
    }
  }
}
`

const CHECKOUT_TS = `     1	import type { FastifyInstance } from 'fastify'
     2	import { requireApiKey } from '../auth/api-key.js'
     3	import { createCheckout } from '../checkout/create.js'
     4
     5	export async function checkoutRoutes(app: FastifyInstance) {
     6	  app.post('/v1/checkout', { preHandler: [requireApiKey] }, createCheckout)
     7	}`

// Arquivos de partida de cada repositório fictício (além do README).
const SEED_FILES = {
  'payments-api': {
    'package.json': '{\n  "name": "payments-api",\n  "private": true,\n  "type": "module",\n  "scripts": { "dev": "tsx watch src/server.ts", "test": "vitest run" }\n}\n',
    'src/routes/checkout.ts': CHECKOUT_TS.split('\n').map((l) => l.replace(/^ *\d+\t/, '')).join('\n') + '\n',
    'src/lib/redis.ts': "import Redis from 'ioredis'\n\nexport const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379')\n",
  },
  // As ações "Build docs" e "Preview docs" rodam `npm run …` de verdade: a saída é deste roteiro.
  'docs-site': {
    'package.json': '{\n  "name": "docs-site",\n  "version": "3.0.0",\n  "private": true,\n  "scripts": { "build": "node scripts/build.mjs", "preview": "node scripts/build.mjs --serve" }\n}\n',
    'scripts/build.mjs': `const steps = [
  ['guides/', '42 pages', '1.8s'],
  ['api-reference/', '61 pages', '2.4s'],
  ['migration/', '3 pages', '0.2s'],
  ['search index', '18,420 terms', '0.9s'],
]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
console.log('Building 106 pages with docs-kit 4.2.1')
for (const [dir, what, time] of steps) {
  await sleep(350)
  console.log(\`  \\u2713 \${dir.padEnd(16)} \${what.padEnd(14)} \${time}\`)
}
await sleep(300)
console.log('  \\u2713 link check      0 broken links')
console.log('Done in 5.6s. Output: dist/ (12.4 MB)')
if (process.argv.includes('--serve')) {
  await sleep(200)
  console.log('')
  console.log('  Preview ready at http://localhost:4321/')
  console.log('  Watching docs/ for changes…')
  setInterval(() => {}, 60_000)
}
`,
  },
  'web-shop': {
    'src/components/FilterPanel.tsx': "export function FilterPanel({ categoryId }: { categoryId: number }) {\n  const filters = useStaticFilters()\n  return <Filters items={filters} />\n}\n",
  },
}

// Cenas do CLI falso: a primeira cujo `match` aparece na mensagem responde.
// `open: true` deixa o turno aberto (o terminal fica "working").
const SCENES = [
  { match: 'rate limiting', ctx: 38_000, steps: [
    { text: "I'll find where `POST /v1/checkout` is registered and how the API key is resolved, then put a per-key limiter in front of it." },
    { progress: { title: 'Rate limiting on /v1/checkout', now: { title: 'Reading the checkout route' }, tasks: [
      { name: 'Find the route and the API key lookup', status: 'in_progress' },
      { name: 'Sliding-window limiter in Redis', status: 'pending' },
      { name: 'Wire it into /v1/checkout', status: 'pending' },
      { name: 'Tests for 429 and Retry-After', status: 'pending' },
      { name: 'Load test with 50 concurrent keys', status: 'pending' },
    ], waiting: [] } },
    { tool: 'Grep', input: { pattern: 'v1/checkout', path: 'src', output_mode: 'content' },
      result: "src/routes/checkout.ts:6:  app.post('/v1/checkout', { preHandler: [requireApiKey] }, createCheckout)\nsrc/routes/index.ts:4:import { checkoutRoutes } from './checkout.js'" },
    { tool: 'Read', input: { file_path: 'src/routes/checkout.ts' }, result: CHECKOUT_TS },
    { tool: 'Read', input: { file_path: 'src/lib/redis.ts' }, result: "     1\timport Redis from 'ioredis'\n     2\t\n     3\texport const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379')" },
    { text: '`requireApiKey` already sets `req.apiKey`, and the service shares one Redis client, so a sliding window in Redis holds across every replica. I\'ll write the limiter as a reusable `preHandler`.' },
    { tool: 'Write', input: { file_path: 'src/middleware/rate-limit.ts', content: RATE_LIMIT_TS }, result: 'File created successfully at: src/middleware/rate-limit.ts' },
    { tool: 'Edit', input: { file_path: 'src/routes/checkout.ts',
      old_string: "  app.post('/v1/checkout', { preHandler: [requireApiKey] }, createCheckout)",
      new_string: "  app.post('/v1/checkout', {\n    preHandler: [requireApiKey, rateLimit({ limit: 20, windowMs: 60_000 })],\n  }, createCheckout)" },
      result: 'The file src/routes/checkout.ts has been updated successfully.' },
    { tool: 'Bash', input: { command: 'npm test -- rate-limit', description: 'Run the rate limiter tests' },
      result: ' ✓ test/rate-limit.test.ts (4 tests) 212ms\n   ✓ allows 20 requests per minute per key\n   ✓ returns 429 with Retry-After on the 21st request\n   ✓ keeps keys isolated from each other\n   ✓ frees the slot once the window slides\n\n Test Files  1 passed (1)\n      Tests  4 passed (4)' },
    { progress: { title: 'Rate limiting on /v1/checkout', now: { title: 'Waiting for the go-ahead to load-test' }, tasks: [
      { name: 'Find the route and the API key lookup', status: 'done' },
      { name: 'Sliding-window limiter in Redis', status: 'done', note: 'src/middleware/rate-limit.ts' },
      { name: 'Wire it into /v1/checkout', status: 'done' },
      { name: 'Tests for 429 and Retry-After', status: 'done', note: '4 passing' },
      { name: 'Load test with 50 concurrent keys', status: 'pending' },
    ], waiting: ['Go-ahead for the load test'] } },
    { text: 'Done. `POST /v1/checkout` now allows **20 requests per minute per API key**:\n\n| Case | Response |\n|---|---|\n| 1st–20th request in a minute | `201 Created` |\n| 21st request | `429 Too Many Requests` with `Retry-After: 37` |\n| Another key, same minute | unaffected |\n\nThe window lives in Redis (`ZADD` + `ZREMRANGEBYSCORE` in one `MULTI`), so it holds across replicas. Want me to load-test it with 50 concurrent keys before you merge?' },
  ] },
  { match: 'load-test it', ctx: 52_000, open: true, steps: [
    { progress: { title: 'Rate limiting on /v1/checkout', now: { title: 'Load-testing the limiter', detail: 'A subagent drives 50 API keys against a local instance; p99 must stay under 250 ms.' }, tasks: [
      { name: 'Find the route and the API key lookup', status: 'done' },
      { name: 'Sliding-window limiter in Redis', status: 'done', note: 'src/middleware/rate-limit.ts' },
      { name: 'Wire it into /v1/checkout', status: 'done' },
      { name: 'Tests for 429 and Retry-After', status: 'done', note: '5 passing' },
      { name: 'Load test with 50 concurrent keys', status: 'in_progress', note: 'p99 budget: 250 ms' },
      { name: 'Summary for the PR', status: 'pending' },
    ], waiting: [] } },
    { text: 'One fix before the load test: a rejected request still takes a slot in the window, so a client retrying in a tight loop would never get back under the limit. Rejected requests now leave the window.' },
    { tool: 'Edit', input: { file_path: 'src/middleware/rate-limit.ts',
      old_string: '    if (Number(count) > limit) {\n      const retryAfter',
      new_string: '    if (Number(count) > limit) {\n      // A rejected request must not hold a slot in the window.\n      await redis.zrem(key, `${now}:${req.id}`)\n      const retryAfter' },
      result: 'The file src/middleware/rate-limit.ts has been updated successfully.' },
    { tool: 'Bash', input: { command: 'npm test -- rate-limit', description: 'Run the rate limiter tests' },
      result: ' ✓ test/rate-limit.test.ts (5 tests) 236ms\n\n Test Files  1 passed (1)\n      Tests  5 passed (5)' },
    { text: 'Tests pass. A subagent is running the load test now; I\'ll report p50/p95/p99 and the 429 rate per key when it finishes.' },
    { tool: 'Agent', id: 'toolu_demo_agent_load', input: { description: 'Load-test the checkout limiter', subagent_type: 'general-purpose',
      prompt: 'Start the API locally on port 4010 and run autocannon with 50 distinct API keys at 30 req/s each against POST /v1/checkout for 60 s. Report p50/p95/p99 latency, the 429 rate per key, and any key throttled below 20 req/min.' } },
    { parent: 'toolu_demo_agent_load', tool: 'Bash', input: { command: 'npm run dev -- --port 4010', description: 'Start the API on port 4010', run_in_background: true }, result: 'Command running in background with ID: b7k2q' },
    { parent: 'toolu_demo_agent_load', tool: 'Bash', input: { command: 'node scripts/load/checkout.mjs --keys 50 --rate 30 --duration 60s', description: 'Run the load test' } },
  ] },
  { match: 'migration guide', ctx: 61_000, steps: [
    { text: "I'll compare the public API of both versions first." },
    { tool: 'Bash', input: { command: 'git diff v2.9.0 v3.0.0 --stat -- packages/sdk/src/index.ts packages/sdk/src/client.ts', description: 'Compare the public API between versions' },
      result: ' packages/sdk/src/client.ts | 148 ++++++++++++++++++-------------\n packages/sdk/src/index.ts  |  31 ++++---\n 2 files changed, 102 insertions(+), 77 deletions(-)' },
    { tool: 'Write', input: { file_path: 'docs/migration/v2-to-v3.md', content: '# Migrating from v2 to v3\n\n## Breaking changes\n\n- `new Client(key)` is now `createClient({ apiKey })`.\n- Callbacks are gone: every method returns a promise.\n- `client.charges` is renamed to `client.payments`.\n' }, result: 'File created successfully at: docs/migration/v2-to-v3.md' },
    { text: 'The guide is in `docs/migration/v2-to-v3.md`: three breaking changes, each with a before/after snippet, plus a codemod section for the `charges` → `payments` rename.' },
  ] },
  { match: 'p99 latency stays over', ctx: 24_000, steps: [
    { tool: 'Write', input: { file_path: 'alerts/checkout.yaml', content: 'groups:\n  - name: checkout\n    rules:\n      - alert: CheckoutLatencyHigh\n        expr: histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{route="/v1/checkout"}[5m]))) > 0.8\n        for: 5m\n        labels:\n          severity: page\n' }, result: 'File created successfully at: alerts/checkout.yaml' },
    { tool: 'Bash', input: { command: 'promtool check rules alerts/checkout.yaml', description: 'Validate the alert rules' }, result: 'Checking alerts/checkout.yaml\n  SUCCESS: 1 rules found' },
    { text: 'Added `CheckoutLatencyHigh` in `alerts/checkout.yaml`: it pages when p99 of `/v1/checkout` stays above 800 ms for 5 minutes. `promtool` validates it.' },
  ] },
  { match: 'nightly etl duration', ctx: 33_000, steps: [
    { tool: 'Bash', input: { command: 'python scripts/job_stats.py --job nightly_etl --days 14 --format csv', description: 'Fetch the last 14 runs' },
      result: 'date,duration_min,slowest_step\n2026-11-17,21.8,load_events\n2026-11-18,22.4,load_events\n…\n2026-11-24,40.2,enrich_orders\n…\n2026-11-30,41.9,enrich_orders' },
    { page: { title: 'Nightly ETL duration, last 14 days', height: 420, html: etlChart() } },
    { text: 'The job went from **~22 min to ~41 min on Nov 24**, the day `orders_enriched` switched to a full refresh (commit `a41c9e2`). All the extra time is in the `enrich_orders` step.\n\nMaking it incremental again, with an `updated_at` watermark, should bring the run back to about 20 minutes. Want me to do it?' },
  ] },
  { match: 'reconciliation', ctx: 47_000, open: true, steps: [
    { text: 'Let me pull the mismatches from the reconciliation log first.' },
    { tool: 'Bash', input: { command: 'grep -n MISMATCH logs/reconcile-2026-11-29.log', description: 'List the mismatches' },
      result: '112: MISMATCH entry=le_8f21 charge=EUR 120.00 refund=USD 129.84 delta=0.62\n348: MISMATCH entry=le_90c4 charge=EUR 75.50 refund=USD 81.69 delta=0.41\n503: MISMATCH entry=le_93aa charge=GBP 42.00 refund=USD 53.12 delta=0.27' },
    { tool: 'Read', input: { file_path: 'src/reconcile/compare.ts' }, result: '    40\t  const rate = await fx.rateOn(refund.createdAt, refund.currency, charge.currency)\n    41\t  const expected = refund.amount * rate' },
    { text: 'All three are refunds in a different currency from the original charge. `compare.ts` converts with the rate of the **refund date**, but the ledger books it with the rate of the **charge date**. Checking when that changed.' },
    { tool: 'Bash', input: { command: 'git log -L 38,44:src/reconcile/compare.ts --oneline', description: 'History of the conversion line' } },
  ] },
  { match: 'velocity rule', ctx: 29_000, open: true, steps: [
    { tool: 'Read', input: { file_path: 'rules/velocity.yaml' }, result: '     1\tname: velocity\n     2\twindow: 10m\n     3\tmax_attempts: 3\n     4\tscope: card' },
    { text: 'The rule counts attempts per card with no history of the customer. Backtesting a version that relaxes the limit for customers with 3+ settled orders.' },
    { tool: 'Bash', input: { command: 'python -m backtest --rule velocity --variant returning-customers --since 2026-11-01', description: 'Backtest the new variant' } },
  ] },
  { match: 'color tokens', ctx: 71_000, open: true, steps: [
    { tool: 'Bash', input: { command: "grep -rl 'color-blue-' src | wc -l", description: 'Count files using the old tokens' }, result: '57' },
    { text: '57 files use the old names. Renaming with the mapping in `tokens/semantic.json`, one component folder at a time.' },
    { tool: 'Bash', input: { command: 'node scripts/rename-tokens.mjs --map tokens/semantic.json src/components/Button', description: 'Rename tokens in Button' } },
  ] },
  { match: 'offline mode', ctx: 18_000, steps: [
    { tool: 'Read', input: { file_path: 'src/cart/useCart.ts' }, result: '     1\texport function useCart() {\n     2\t  const query = useQuery({ queryKey: ["cart"], queryFn: api.getCart })' },
    { text: 'The cart is read straight from the API today. Two decisions change the design, so I\'ll ask before writing code:' },
    { ask: [
      { question: 'When the app comes back online and the server cart changed too, which version wins?', header: 'Conflicts', multiSelect: false, options: [
        { label: 'Merge quantities', description: 'Sum both sides per product; nothing the user added is lost.' },
        { label: 'Server wins', description: 'Simplest; offline additions are dropped on conflict.' },
        { label: 'Last write wins', description: 'Compare timestamps per line item.' },
      ] },
      { question: 'Where should the offline cart be stored?', header: 'Storage', multiSelect: false, options: [
        { label: 'SQLite (expo-sqlite)', description: 'Queryable, safe for large carts.' },
        { label: 'AsyncStorage', description: 'Already in the project; one JSON blob.' },
      ] },
    ], after: [{ text: 'Got it. Starting with the local store and the sync queue.' }] },
  ] },
  { match: 'product filters', ctx: 56_000, steps: [
    { text: "I'll add the migration, the seed and the filter panel, then run them." },
    { tool: 'Write', input: { file_path: 'db/migrations/20261130_create_facets.sql', content: 'CREATE TABLE facets (\n  id          serial PRIMARY KEY,\n  category_id int NOT NULL REFERENCES categories(id),\n  name        text NOT NULL,\n  kind        text NOT NULL CHECK (kind IN (\'range\', \'choice\')),\n  position    int NOT NULL DEFAULT 0\n);\n\nCREATE INDEX facets_category_idx ON facets (category_id, position);\n' }, result: 'File created successfully at: db/migrations/20261130_create_facets.sql' },
    { tool: 'Edit', input: { file_path: 'src/components/FilterPanel.tsx', old_string: '  const filters = useStaticFilters()', new_string: '  const { data: facets = [] } = useFacets(categoryId)\n  const filters = facets.map(toFilter)' }, result: 'The file src/components/FilterPanel.tsx has been updated successfully.' },
    { text: 'The migration and the seed are ready. Running them changes your local database, so I need your OK.' },
    { permission: { tool: 'Bash', input: { command: 'npm run db:migrate && npm run db:seed -- --only facets', description: 'Apply pending migrations and seed the facets table' },
      description: 'Apply pending migrations and seed the facets table',
      suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run db:*' }], behavior: 'allow', destination: 'localSettings' }],
      result: 'Migrated 20261130_create_facets.sql\nSeeded 42 facets' },
    after: [{ text: 'Migration applied and 42 facets seeded. The filter panel now reads them from the API.' }] },
  ] },
]

// ---------------------------------------------------------------------------
// CLI falso (serializado para DEMO_DIR/bin/claude)
// ---------------------------------------------------------------------------

function fakeClaude({ readline, fs, path, os, crypto, child }, SCENES) {
  const argv = process.argv
  const argOf = (f) => { const i = argv.indexOf(f); return i === -1 ? undefined : argv[i + 1] }
  const sid = argOf('--session-id') ?? argOf('--resume') ?? crypto.randomUUID()
  const MODELS = { opus: 'claude-opus-4-6', sonnet: 'claude-sonnet-4-6', haiku: 'claude-haiku-4-5' }
  const model = MODELS[argOf('--model')] ?? argOf('--model') ?? 'claude-opus-4-6'
  let hermes = null
  try { hermes = JSON.parse(argOf('--mcp-config')).mcpServers.hermes.env } catch { /* sem hermes */ }
  const api = async (p, body) => {
    if (!hermes) throw new Error('hermes not configured')
    const token = hermes.CLAUDINEI_SERVICE_TOKEN_FILE
      ? fs.readFileSync(hermes.CLAUDINEI_SERVICE_TOKEN_FILE, 'utf8').trim() : hermes.CLAUDINEI_SERVICE_TOKEN
    const r = await fetch(hermes.CLAUDINEI_API + p, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error || r.statusText)
    return j
  }
  const projectId = () => Number(hermes?.CLAUDINEI_PROJECT_ID)

  // Transcript no formato da CLI: o histórico do Claudinei sai dele.
  const confDir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
  const tDir = path.join(confDir, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(tDir, { recursive: true })
  const tFile = path.join(tDir, `${sid}.jsonl`)
  let parent = null
  const record = (o) => {
    const uuid = crypto.randomUUID()
    fs.appendFileSync(tFile, JSON.stringify({ ...o, parentUuid: parent, uuid, timestamp: new Date().toISOString(), sessionId: sid, cwd: process.cwd() }) + '\n')
    parent = uuid
  }
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
  const emit = (o) => { out(o); if (o.type === 'assistant' || o.type === 'user') record(o) }

  let ctx = 20_000
  const usage = () => ({ input_tokens: 6, cache_read_input_tokens: ctx, cache_creation_input_tokens: 900, output_tokens: 420 })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let seq = 0
  const newId = () => `toolu_demo_${Date.now().toString(36)}${++seq}`
  const assistant = (content, extra = {}) => {
    ctx += 1_400
    emit({ type: 'assistant', session_id: sid, ...extra, message: { id: `msg_demo_${Date.now().toString(36)}${++seq}`, type: 'message', role: 'assistant', model, content, usage: usage() } })
  }
  const toolResult = (tid, content, extra = {}, isError = false) =>
    emit({ type: 'user', session_id: sid, ...extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content, ...(isError ? { is_error: true } : {}) }] } })
  const finish = () => out({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: sid, num_turns: 1, total_cost_usd: 0, usage: usage() })

  out({ type: 'system', subtype: 'init', session_id: sid, model, cwd: process.cwd(), tools: [], slash_commands: ['compact', 'review', 'init'] })

  // Write e Edit mudam a pasta de verdade, mas só depois do marco de início do
  // turno (um ref novo em refs/claudinei/): antes dele, a mudança cairia no
  // retrato de início e o desfazer não a veria.
  const refs = () => {
    try {
      return child.execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/claudinei/'],
        { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean)
    } catch { return null }
  }
  let refsAtTurnStart = null
  let markSeen = false
  const waitMark = async () => {
    if (markSeen || !refsAtTurnStart) return
    const t0 = Date.now()
    while (Date.now() - t0 < 4000) {
      const now = refs()
      if (!now || now.some((r) => !refsAtTurnStart.includes(r))) break
      await sleep(25)
    }
    await sleep(80)
    markSeen = true
  }
  const applyEdit = async (tool, input) => {
    await waitMark()
    const abs = path.resolve(process.cwd(), input.file_path)
    if (tool === 'Write') {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, input.content)
    } else if (fs.existsSync(abs)) {
      fs.writeFileSync(abs, fs.readFileSync(abs, 'utf8').replace(input.old_string, input.new_string))
    }
  }

  let pending = null
  let scene = null
  const run = async (steps) => {
    for (const s of steps) {
      await sleep(s.wait ?? 200)
      const extra = s.parent ? { parent_tool_use_id: s.parent } : {}
      if (s.text) assistant([{ type: 'text', text: s.text }], extra)
      else if (s.tool) {
        const tid = s.id ?? newId()
        if (s.tool === 'Write' || s.tool === 'Edit') await applyEdit(s.tool, s.input)
        assistant([{ type: 'tool_use', id: tid, name: s.tool, input: s.input }], extra)
        if (s.result !== undefined) { await sleep(120); toolResult(tid, s.result, extra) }
      } else if (s.progress) {
        const tid = newId()
        assistant([{ type: 'tool_use', id: tid, name: 'mcp__hermes__update_progress', input: s.progress }])
        let res = 'Progress updated.'
        try { await api('/api/hermes/progress', { projectId: projectId(), engine: 'claude', state: s.progress }) } catch (e) { res = `update_progress rejected: ${e.message}` }
        toolResult(tid, res)
      } else if (s.page) {
        const tid = newId()
        assistant([{ type: 'tool_use', id: tid, name: 'mcp__hermes__show_page', input: { title: s.page.title, html: s.page.html, height: s.page.height } }])
        let res
        try {
          const r = await api('/api/hermes/pages', { projectId: projectId(), engine: 'claude', ...s.page })
          res = `page shown to the operator (id ${r.id}, ${Math.max(1, Math.round(r.bytes / 1024))} KB)`
        } catch (e) { res = `show_page rejected: ${e.message}` }
        toolResult(tid, res)
      } else if (s.ask) {
        const tid = newId(); const rid = `q-${tid}`
        assistant([{ type: 'tool_use', id: tid, name: 'AskUserQuestion', input: { questions: s.ask } }])
        out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', display_name: 'AskUserQuestion', input: { questions: s.ask }, tool_use_id: tid, requires_user_interaction: true } })
        pending = { rid, tid, kind: 'ask', after: s.after ?? [] }
        return 'pending'
      } else if (s.permission) {
        const p = s.permission; const tid = newId(); const rid = `p-${tid}`
        assistant([{ type: 'tool_use', id: tid, name: p.tool, input: p.input }])
        out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: p.tool, display_name: p.tool, tool_use_id: tid, input: p.input, description: p.description, permission_suggestions: p.suggestions ?? [] } })
        pending = { rid, tid, kind: 'perm', result: p.result ?? 'ok', after: s.after ?? [] }
        return 'pending'
      }
    }
    return 'done'
  }
  const play = async (steps) => { if (await run(steps) === 'done' && !scene?.open) finish() }

  const rl = readline.createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'control_response') {
      const rid = msg.response?.request_id
      if (!pending || rid !== pending.rid) return
      const p = pending; pending = null
      const r = msg.response?.response ?? {}
      if (r.behavior === 'allow') {
        if (p.kind === 'ask') {
          const pairs = Object.entries(r.updatedInput?.answers ?? {}).map(([q, a]) => `"${q}"="${a}"`).join(', ')
          toolResult(p.tid, `Your questions have been answered: ${pairs}. You can now continue with these answers in mind.`)
        } else toolResult(p.tid, p.result)
        void play(p.after)
      } else {
        toolResult(p.tid, r.message ?? 'The user denied this request.', {}, true)
        assistant([{ type: 'text', text: "Understood, I won't run it." }])
        finish()
      }
      return
    }
    if (msg.type === 'control_request') {
      const r = msg.request ?? {}
      const ok = (response = {}) => out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } })
      if (r.subtype === 'interrupt') {
        if (pending) { out({ type: 'control_cancel_request', request_id: pending.rid }); pending = null }
        ok()
        out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '', session_id: sid, num_turns: 1, total_cost_usd: 0 })
        return
      }
      if (r.subtype === 'ui_attach') return ok({ surfaces: [r.surface] })
      if (r.subtype === 'ui_detach') return ok({ wasAttached: true, surfaces: [] })
      if (r.subtype === 'ui_render') return ok({ tree: { type: 'engine', ref: 2 }, props: r.props ?? {}, rewritten: false, hooked: false, drawn_by: [] })
      return ok(r.mode ? { mode: r.mode } : {})
    }
    if (msg.type !== 'user') return
    const content = msg.message?.content
    const text = typeof content === 'string' ? content : (Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '')
    refsAtTurnStart = refs(); markSeen = false
    record({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })
    scene = SCENES.find((s) => text.toLowerCase().includes(s.match.toLowerCase())) ?? null
    if (scene?.ctx) ctx = scene.ctx
    void play(scene ? scene.steps : [{ text: 'On it.' }])
  })
  rl.on('close', () => process.exit(0))
}

function writeFakeCli() {
  mkdirSync(join(DEMO, 'bin'), { recursive: true })
  const claude = join(DEMO, 'bin', 'claude')
  writeFileSync(claude, `#!/usr/bin/env node
// CLI falso do roteiro scripts/readme-screenshots.mjs (dados fictícios).
import readline from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import child from 'node:child_process'
;(${fakeClaude.toString()})({ readline, fs, path, os, crypto, child }, ${JSON.stringify(SCENES)})
`)
  chmodSync(claude, 0o755)
  // Codex, Kimi e OpenCode: só existem para o seletor de motores; nunca são abertos.
  const noop = join(DEMO, 'bin', 'noop')
  writeFileSync(noop, '#!/bin/sh\nexit 0\n')
  chmodSync(noop, 0o755)
}

// ---------------------------------------------------------------------------
// Instância
// ---------------------------------------------------------------------------

function prepare() {
  if (!existsSync(join(repo, 'web', 'dist', 'index.html'))) throw new Error('web/dist não existe: rode `npx vite build` em web/')
  if (existsSync(PID_FILE)) throw new Error(`já existe ${PID_FILE}: rode --stop antes`)
  rmSync(DEMO, { recursive: true, force: true })
  for (const d of ['pages', 'progress', 'speech/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', 'home/.claude', 'code']) mkdirSync(join(DEMO, d), { recursive: true })
  // Sem o modelo de voz o launcher baixaria ~630 MB; o marcador basta para subir.
  writeFileSync(join(DEMO, 'speech/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/tokens.txt'), '')
  // O bash das ações imprimiria a dica do sudo numa HOME nova.
  writeFileSync(join(HOME, '.sudo_as_admin_successful'), '')
  // Cada projeto é um repositório git com alguns arquivos: o desfazer turno
  // tira o retrato da pasta, e o CLI falso aplica de verdade o Write e o Edit.
  const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'init.defaultBranch=main', ...a],
    { cwd, stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME, GIT_CONFIG_NOSYSTEM: '1' } })
  for (const name of allProjects()) {
    const dir = join(CODE, name)
    mkdirSync(dir, { recursive: true })
    const files = { 'README.md': `# ${name}\n`, ...(SEED_FILES[name] ?? {}) }
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(join(dir, rel, '..'), { recursive: true })
      writeFileSync(join(dir, rel), body)
    }
    git(dir, 'init', '-q')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'Initial commit')
  }
  writeFakeCli()
}

const allProjects = () => SECTORS.flatMap((s) => [...s.groups.flatMap((g) => g.projects), ...(s.projects ?? [])])

async function startServer() {
  const log = openSync(join(DEMO, 'server.log'), 'a')
  const noop = join(DEMO, 'bin', 'noop')
  const child = spawn(join(NODE24_BIN, 'node'), ['bin/claudinei.mjs', '--port', String(PORT)], {
    cwd: repo, detached: true, stdio: ['ignore', log, log],
    env: {
      PATH: `${NODE24_BIN}:/usr/bin:/bin`, HOME, LANG: 'en_US.UTF-8', npm_config_update_notifier: 'false', npm_config_fund: 'false', TZ: process.env.TZ ?? 'America/Sao_Paulo',
      CLAUDINEI_DB: join(DEMO, 'c.db'), CLAUDINEI_PAGES: join(DEMO, 'pages'), CLAUDINEI_PROGRESS: join(DEMO, 'progress'),
      CLAUDINEI_SPEECH: join(DEMO, 'speech'), CLAUDE_CONFIG_DIR: join(HOME, '.claude'),
      CLAUDINEI_CLAUDE_BIN: join(DEMO, 'bin', 'claude'),
      CLAUDINEI_CODEX_BIN: noop, CLAUDINEI_KIMI_BIN: noop, CLAUDINEI_OPENCODE_BIN: noop,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.HOME ?? '', '.cache', 'ms-playwright'),
    },
  })
  child.unref()
  writeFileSync(PID_FILE, String(child.pid))
  console.log(`instância no ar: PID ${child.pid}, ${BASE}`)
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/api/auth/me`); if (r.status < 500) return } catch { /* subindo */ }
    await sleep(500)
  }
  throw new Error('a instância não respondeu; veja server.log')
}

function stopServer() {
  if (!existsSync(PID_FILE)) return
  const pid = Number(readFileSync(PID_FILE, 'utf8'))
  // Descendentes (CLIs falsos, o shell das ações) pelo PID, de baixo para cima, depois o servidor.
  const descendants = (p) => spawnSync('pgrep', ['-P', String(p)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number)
    .flatMap((k) => [...descendants(k), k])
  const kids = descendants(pid)
  for (const k of kids) { try { process.kill(k, 'SIGTERM') } catch { /* já saiu */ } }
  try { process.kill(pid, 'SIGTERM') } catch { /* já saiu */ }
  rmSync(PID_FILE, { force: true })
  console.log(`instância ${pid} desligada (descendentes: ${kids.join(', ') || 'nenhum'})`)
}

// ---------------------------------------------------------------------------
// Seed pela API
// ---------------------------------------------------------------------------

let cookie = ''
async function call(method, path, body) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { Origin: BASE, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const set = r.headers.get('set-cookie')
  if (set) cookie = set.split(';')[0]
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}

async function seed() {
  await call('POST', '/api/auth/setup', USER)
  const ids = {}
  const entries = []
  for (const s of SECTORS) {
    const sector = await call('POST', '/api/sectors', { name: s.name, icon: s.icon })
    const children = []
    for (const g of s.groups) {
      const group = await call('POST', '/api/groups', { name: g.name, icon: g.icon })
      const kids = []
      for (const name of g.projects) {
        const p = await call('POST', '/api/projects', { name, path: join(CODE, name), icon: PROJECT_ICONS[name], engines: ENGINES[name] ?? ['claude'] })
        ids[name] = p.id; kids.push(p.id)
      }
      children.push({ kind: 'group', id: group.id, children: kids })
    }
    for (const name of s.projects ?? []) {
      const p = await call('POST', '/api/projects', { name, path: join(CODE, name), icon: PROJECT_ICONS[name], engines: ENGINES[name] ?? ['claude'] })
      ids[name] = p.id; children.push({ kind: 'project', id: p.id })
    }
    entries.push({ kind: 'sector', id: sector.id, children })
  }
  await call('PUT', '/api/sidebar-order', { entries })

  for (const s of SCHEDULES) {
    await call('POST', `/api/projects/${ids[s.project]}/schedules`, { name: s.name, task: s.task, cadence: s.cadence, engine: 'claude', model: s.model ?? null })
  }
  for (const a of ACTIONS) await call('POST', `/api/projects/${ids[a.project]}/actions`, { name: a.name, commands: [a.command] })

  // Mensagens pelo WebSocket, como a interface.
  const require = createRequire(join(repo, 'package.json'))
  const WebSocket = require('ws')
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Origin: BASE, Cookie: cookie } })
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej) })
  const statusOf = async (localId) => (await call('GET', '/api/sessions')).find((s) => s.localId === localId)?.status
  for (const c of CONVERSATIONS) {
    const s = await call('POST', `/api/projects/${ids[c.project]}/sessions`, { engine: 'claude', continueConversation: false, permissionMode: c.mode ?? 'bypassPermissions' })
    for (let i = 0; i < 40 && (await statusOf(s.localId)) === 'starting'; i++) await sleep(250)
    for (const text of c.messages) {
      ws.send(JSON.stringify({ type: 'send_message', localId: s.localId, text }))
      await sleep(1_000)
      for (let i = 0; i < 60 && (await statusOf(s.localId)) === 'working'; i++) {
        if (c.messages.indexOf(text) === c.messages.length - 1) break
        await sleep(250)
      }
    }
    await sleep(3_500)
    console.log(`  ${c.project}: ${await statusOf(s.localId)}`)
  }
  ws.close()
  return ids
}

// ---------------------------------------------------------------------------
// Capturas
// ---------------------------------------------------------------------------

async function capture() {
  const { chromium } = await import(PLAYWRIGHT.startsWith('/') ? pathToFileURL(PLAYWRIGHT).href : PLAYWRIGHT)
  const browser = await chromium.launch()
  const options = { viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, locale: 'en-US', colorScheme: 'dark', timezoneId: 'America/Sao_Paulo' }
  // Login uma vez; cada captura abre um contexto com a sessão e o próprio localStorage.
  const login = await browser.newContext(options)
  const lp = await login.newPage()
  await lp.goto(BASE)
  await lp.locator('input[autocomplete="username"]').fill(USER.username)
  await lp.locator('input[type="password"]').fill(USER.password)
  await lp.locator('button[type="submit"]').click()
  await lp.waitForSelector('.term-tree', { timeout: 15_000 })
  const storageState = await login.storageState()
  await login.close()

  const fresh = async (prefs = {}, viewport = options.viewport) => {
    const ctx = await browser.newContext({ ...options, viewport, storageState })
    await ctx.addInitScript((p) => { for (const [k, v] of Object.entries(p)) localStorage.setItem(k, v) },
      { 'claudinei:sidebarWidth': '270', 'claudinei:progressOpen': '0', ...prefs })
    const page = await ctx.newPage()
    await page.goto(BASE)
    await page.waitForSelector('.term-tree', { timeout: 15_000 })
    await sleep(2_000)
    return page
  }
  const open = async (page, name) => {
    await page.locator('.term-tree').getByText(name, { exact: true }).first().click()
    await sleep(2_500)
    // O clique rola a lateral até o terminal; a captura a quer do topo.
    await page.evaluate(() => {
      for (let el = document.querySelector('.term-tree'); el; el = el.parentElement) el.scrollTop = 0
    })
    await sleep(300)
  }
  const box = async (page, selector) => page.locator(selector).first().boundingBox()
  const shot = async (page, file, clip) => {
    await page.screenshot({ path: join(OUT, file), ...(clip ? { clip } : {}) })
    console.log(`  ${file}`)
    await page.context().close()
  }
  mkdirSync(OUT, { recursive: true })
  // Uma ação que ficou rodando de uma captura anterior vira aviso na tela: para.
  await call('POST', '/api/auth/login', USER)
  for (const a of await call('GET', '/api/actions/running')) await call('DELETE', `/api/actions/${a.actionId}/run`)
  const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
  const want = (name) => !only || only.has(name)

  if (want('many-projects')) {
    // O painel inicial: a lateral cheia e um cartão por terminal. Antes das
    // outras, que abrem terminais e apagam o "waiting for you" deles.
    const page = await fresh()
    await sleep(1_000)
    // Só a faixa de cima: abaixo dos 12 cartões a tela fica vazia.
    await shot(page, 'many-projects.png', { x: 0, y: 0, width: 1600, height: 584 })
  }
  if (want('hero')) {
    // Lateral com setores e grupos, chat com tool calls (o diff aberto) e o acompanhamento.
    const page = await fresh({ 'claudinei:progressOpen': '1' })
    await open(page, 'payments-api')
    const scroll = page.locator('.chat-scroll')
    await scroll.getByText('src/middleware/rate-limit.ts', { exact: true }).last().click()
    await sleep(600)
    // No fim da conversa, um pouco acima: a linha "View changes · Undo" do turno anterior entra inteira.
    await page.evaluate(() => { const el = document.querySelector('.chat-scroll'); el.scrollTop = el.scrollHeight - el.clientHeight - 34 })
    await sleep(1_200)
    await shot(page, 'hero.png')
  }
  if (want('see-more')) {
    // A resposta visual (show_page) aberta no chat.
    const page = await fresh()
    await open(page, 'data-pipeline')
    await page.locator('[data-page-view]').first().click()
    await sleep(3_000)
    const m = await box(page, '.main')
    const last = await page.locator('.chat-scroll').getByText(/Want me to do it\?/).last().boundingBox()
    await shot(page, 'see-more.png', { x: m.x, y: 0, width: m.width, height: Math.round(last.y + last.height + 12) })
  }
  if (want('control')) {
    // O cartão de aprovação de um comando, fora do modo bypass.
    const page = await fresh()
    await open(page, 'web-shop')
    await page.locator('.chat-scroll').getByText('src/components/FilterPanel.tsx', { exact: true }).last().click()
    await sleep(800)
    await page.evaluate(() => { const el = document.querySelector('.chat-scroll'); el.scrollTop = el.scrollHeight })
    await sleep(800)
    const m = await box(page, '.main')
    await shot(page, 'control.png', { x: m.x, y: 0, width: m.width, height: m.height })
  }
  if (want('built-in')) {
    // Motores por terminal e uma ação de um clique rodando na janela flutuante.
    // Mais larga: com três abas de motor, o nome do terminal cabe inteiro.
    const page = await fresh({}, { width: 1720, height: 1000 })
    await open(page, 'docs-site')
    await page.locator('button.chat-header__more').click()
    await sleep(800)
    await page.locator('.sess-pop__overlay').getByText('Preview docs', { exact: true }).click()
    await sleep(4_500)
    await shot(page, 'built-in.png')
  }
  await browser.close()
}

function optimize() {
  const files = ['hero.png', 'see-more.png', 'control.png', 'built-in.png', 'many-projects.png'].map((f) => join(OUT, f)).filter(existsSync)
  const py = `
import sys
from PIL import Image
for f in sys.argv[1:]:
    im = Image.open(f).convert('RGB')
    q = im.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    q.save(f, optimize=True)
`
  const r = spawnSync('python3', ['-I', '-c', py, ...files], { stdio: 'inherit' })
  if (r.status !== 0) console.warn('python3/Pillow indisponível: os PNGs ficam sem redução')
  for (const f of files) console.log(`  ${f.slice(repo.length)}: ${Math.round(statSync(f).size / 1024)} KB`)
}

// ---------------------------------------------------------------------------

if (flags.has('--stop')) {
  stopServer()
  rmSync(DEMO, { recursive: true, force: true })
} else if (flags.has('--capture')) {
  await capture()
  optimize()
} else {
  prepare()
  try {
    await startServer()
    await seed()
    await capture()
    optimize()
  } finally {
    if (!flags.has('--keep')) { stopServer(); rmSync(DEMO, { recursive: true, force: true }) }
  }
}
