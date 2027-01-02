import {registerCandidates} from '../price-candidates.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { UsageTariff, UsagePricing, CostCoverage } from '../../../shared/usage-pricing.js'
import { publishTariff, readTariffs, simulateTariff, tariffResolver } from '../usage-index/prices.js'
import { usageRevision } from '../usage-index/store.js'
import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.js'
import { requireAdmin } from '../auth/guards.js'
import { createReportReader } from '../usage-index/report-reader.js'
import type { UsagePeriod } from '../usage-index/report.js'
import { ensureUsageSchema } from '../usage-index/store.js'
import type { IndexStatus, UsageIndexer } from '../usage-index/indexer.js'

export interface UsageReportRouteDeps {
  db: Db
  reader?: ReturnType<typeof createReportReader>
  /** Ausente (testes, ou servidor sem indexador) → `index` sai parado e zerado. */
  usageIndexer?: Pick<UsageIndexer, 'status'> & Partial<Pick<UsageIndexer, 'audit'>>
}

const PERIODS: readonly UsagePeriod[] = ['24h', '7d', '30d', '90d']
const IDLE: IndexStatus = { running: false, filesDone: 0, filesTotal: 0, lastPassAt: null, pluginBackfill: { done: 0, total: 0 }, claudeDetail: { done: 0, total: 0 } }

/** Minutos do `Date.getTimezoneOffset()` do navegador; ausente, inválido ou fora de −840..840 vale 0. */
function parseTz(raw: unknown): number {
  const tz = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : 0
  return Number.isFinite(tz) && tz >= -840 && tz <= 840 ? tz : 0
}

const amount = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
const draft = z.lazy(() => z.object({
  timeZone:z.string().max(100).optional(),
  period: z.enum(['24h', '7d', '30d', '90d']), tz: z.number().int().min(-840).max(840),
  revision: z.string().max(100),
  rate: z.object({
    provider: z.enum(['anthropic', 'openai']), model: z.string().max(120), revision: z.string().trim().min(1).max(100),
    effectiveFrom: z.string().max(32), source: z.string().url().max(1024), consultedOn: z.string().length(10),
    maxInput: z.number().int().positive().safe().optional(),
    prices: z.object({ input: amount, output: amount, cacheRead: amount, write5m: amount, write1h: amount }).strict(),
  }).strict(),
}).strict())
const confirmation = z.lazy(() => z.object({ token: z.string().uuid(), confirmPast: z.boolean().optional() }).strict())

function coverage({ parts, rates, revision, grossReadUsd, writeUsd, hypothesis, netUsd, ...rest }: UsagePricing): CostCoverage {
  return rest
}

export function registerUsageReportRoutes(app: FastifyInstance, deps: UsageReportRouteDeps): void {
  // As tabelas do índice são criadas uma vez aqui, mesmo que o indexador ainda não tenha rodado.
  ensureUsageSchema(deps.db)
  const reports = deps.reader ?? createReportReader(deps.db)
  registerCandidates(app,deps.db,reports.prices)
  if(!deps.reader)app.addHook('onClose', async () => { reports.close() })
  // Só lê o índice: nunca dispara nem espera uma passada, que roda sozinha no indexador.
  app.get('/api/usage/audit', async (req,reply)=>{
    if(!requireAdmin(req,reply))return
    if(!deps.usageIndexer?.audit)return reply.code(503).send({error:'unavailable'})
    return deps.usageIndexer.audit()
  })
  app.get('/api/usage/report', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const q = req.query as { period?: string; tz?: string }
    const period = PERIODS.find((p) => p === q.period)
    if (!period) return reply.code(400).send({ error: 'invalid_period' })
    const owner=req.authUser?.kind==='user'?req.authUser.id:undefined
    reply.header('Cache-Control','no-store')
    const report = await reports.read(period, parseTz(q.tz), new Date(), String(req.headers['x-time-zone']??''),owner)
    return { ...report, index: deps.usageIndexer?.status() ?? { ...IDLE } }
  })

  // A confirmação aponta para a cópia validada, nunca para novos preços do formulário.
  const pending = new Map<string, { user: number; revision: string; rate: UsageTariff; expires: number }>()
  app.get('/api/usage/tariffs', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    return readTariffs(deps.db)
  })
  app.post('/api/usage/tariffs/preview', { bodyLimit: 16384 }, async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const data = draft.safeParse(req.body)
    if (!data.success) return reply.code(400).send({ error: 'invalid_rate' })
    const { revision, period, tz } = data.data
    const base = readTariffs(deps.db)
    if (revision !== base.revision) return reply.code(409).send({ error: 'rates_changed' })
    const rate: UsageTariff = { ...data.data.rate, fallback: false, unit: 'USD/1M' }
    const user = req.authUser?.kind === 'user' ? req.authUser.id : 0
    const engine = rate.provider === 'openai' ? 'codex' : 'claude'
    const from = Date.parse(rate.effectiveFrom)
    const previous = tariffResolver(base)(engine, rate.model, from).rate
    if (previous?.model === rate.model && previous.aliases) rate.aliases = previous.aliases
    let tariffs
    try { tariffs = simulateTariff(base, rate) }
    catch { return reply.code(400).send({ error:'invalid_rate' }) }
    const now = new Date()
    const index = usageRevision(deps.db)
    const [before, after] = await Promise.all([
      reports.read(period, tz, now, data.data.timeZone), reports.preview({ timeZone:data.data.timeZone, period, tzOffsetMin: tz, now, tariffs }),
    ])
    if (index !== usageRevision(deps.db) || readTariffs(deps.db).revision !== revision)
      return reply.code(409).send({ error: 'rates_changed' })
    const token = randomUUID()
    if (pending.size >= 64) pending.delete(pending.keys().next().value!)
    pending.set(token, { user, revision, rate, expires: Date.now() + 600000 })
    return { token, past: from <= Date.now(), previous, before: coverage(before.pricing), after: coverage(after.pricing) }
  })
  app.post('/api/usage/tariffs/publish', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const result = confirmation.safeParse(req.body)
    if (!result.success) return reply.code(400).send({ error:'preview_required' })
    const { token, confirmPast } = result.data
    const item = pending.get(token)
    const publishedBy = req.authUser?.kind === 'user'
      ? { id: req.authUser.id, username: req.authUser.username } : { id: 0, username: 'loopback' }
    if (!item || item.user !== publishedBy.id || item.expires <= Date.now())
      return reply.code(409).send({ error:'preview_required' })
    const saved = deps.db.transaction(() => {
      const now = new Date()
      if (readTariffs(deps.db).revision !== item.revision ||
          (!confirmPast && Date.parse(item.rate.effectiveFrom) <= +now)) return false
      publishTariff(deps.db, { ...item.rate, publishedBy, publishedAt: now.toISOString() }, { now, repriceHistory: confirmPast })
      return true
    }).immediate()
    if (!saved) return reply.code(409).send({ error:'preview_required' })
    pending.delete(token)
    return readTariffs(deps.db)
  })
}
