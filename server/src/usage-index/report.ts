import { engineLedger } from './engines.js'
import { reportedSince,dailyFallback } from './reported.js'
import { localClock } from '../usage-zone.js'
import { portions } from './attribution.js'
import { cacheReuse, type NormalizedUsage, type UsageEngine, type UsageOrigin } from '../../../shared/usage-tokens.js'
import { incompleteInput, quality } from './quality.js'
import { cacheDrops } from './cache-health.js'
import type { Db } from '../db.js'
import type { AgentUsage } from '../../../shared/agent-usage.js'
import type { Project } from '../projects.js'
import { readTariffs, type Catalog } from './prices.js'
import { createPricing, emptyCoverage, addCoverage } from './pricing.js'
import type { UsagePricing, CostCoverage } from '../../../shared/usage-pricing.js'

export type UsagePeriod = '24h' | '7d' | '30d' | '90d'

export interface UsageTotals { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number; spent: number }

/** Custo equivalente em US$ (preço de API) por parte. `cold` = só a gravação dos pedidos frios. */
export interface UsageCost { total: number; main: number; sub: number; cold: number; unassigned?: number }

export interface UsageReport {
  engines?:import('../../../shared/usage-engines.js').EngineBreakdown
  reported?:import('../../../shared/usage-pricing.js').EngineCharge[]
  byTab: import('../../../shared/usage-tabs.js').TabConsumption[]
  cacheDrops: ReturnType<typeof cacheDrops>
  agents: AgentUsage[]
  topAgents: Array<{ file: number; spent: number; cacheWrite: number; models: string; cwd: string }>
  period: UsagePeriod
  totals: UsageTotals
  cost: UsageCost & { byType: { read: number; write: number; output: number; input: number } }
  pricing: UsagePricing
  /** Categorias sem preço, excluídas do total em dólares. */
  unpriced: { tokens: number; models: string[] }
  normalized: NormalizedUsage[]
  cacheReuse: number | null // fração sem arredondamento
  cachePct: number | null // espelho para a tela atual, uma casa decimal
  terminals: Array<{
    projectIds: number[] // vazio = "Fora do Claudinei"; vários = pasta compartilhada
    names: string[]
    path: string | null
    byEngine: Record<string, UsageTotals>
    engineCoverage: Record<string, CostCoverage>
    totals: UsageTotals
    cost: UsageCost
    coverage: CostCoverage
  }> // ordenado por cost.total desc (empate: tokens)
  models: Array<{ model: string; engine: string; totals: UsageTotals; coverage: CostCoverage; cost: number | null }> // idem
  series: Array<{ bucket: string; input: number; output: number; cacheWrite: number; spent: number; cacheRead: number; coverage: CostCoverage; cost: number }> // horas (24h) ou dias locais
  oldestHour: string | null // hora mais antiga indexada
}

type ProjectRef = Pick<Project, 'id' | 'name' | 'path'>

const PERIOD_DAYS: Record<UsagePeriod, number> = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 }
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** Tira as barras do fim; a raiz '/' vira '' para que `'' + '/'` case com qualquer caminho absoluto. */
const trimSlashes = (p: string): string => p.replace(/\/+$/, '')

/**
 * Projetos donos de um `cwd`: vence a pasta igual ou a mais específica que o contém, sempre
 * por fronteira de diretório (`/a/proj2/x` não é de `/a/proj`). Devolve todos os projetos
 * daquela pasta (pasta compartilhada), na ordem da lista, ou `[]` sem casamento.
 */
export function matchProject(cwd: string, projects: ProjectRef[]): ProjectRef[] {
  if (!cwd) return []
  const dir = trimSlashes(cwd)
  let best: string | null = null
  let owners: ProjectRef[] = []
  for (const p of projects) {
    if (!p.path || !p.path.trim()) continue
    const path = trimSlashes(p.path)
    if (dir !== path && !dir.startsWith(path + '/')) continue
    if (best === null || path.length > best.length) {
      best = path
      owners = [p]
    } else if (path === best) {
      owners.push(p)
    }
  }
  return owners
}

const zero = (): UsageTotals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, spent: 0 })

interface AggRow {
  hour: string; engine: UsageEngine; model: string; cwd: string; kind: UsageOrigin; cold: number; flags: number
  input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number
  write5m: number; write1h: number; writeUnknown: number
}

function normalizedUsage(rows: AggRow[]): NormalizedUsage[] {
  const parts = new Map<string, { usage: NormalizedUsage; flags: number }>()
  for (const r of rows) {
    const key = r.engine + '/' + r.kind + '/' + r.model
    let part = parts.get(key)
    if (!part) {
      part = { flags: 0, usage: {
        engine: r.engine, model: r.model, origin: r.kind,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        details: { reasoning: 0, write5m: 0, write1h: 0, writeUnknown: 0 },
        quality: quality(0, 0),
      } }
      parts.set(key, part)
    }
    const { tokens, details } = part.usage
    tokens.input += r.input
    tokens.output += r.output
    tokens.cacheRead += r.cacheRead
    tokens.cacheWrite += r.cacheWrite
    details.reasoning += r.reasoning
    details.write5m += r.write5m
    details.write1h += r.write1h
    details.writeUnknown += r.writeUnknown
    part.flags |= r.flags
  }
  return Array.from(parts.values(), ({ usage, flags }) => ({ ...usage, quality: quality(flags, usage.details.writeUnknown) }))
}

const zeroCost = (): UsageCost => ({ total: 0, main: 0, sub: 0, cold: 0 })
function addCost(c: UsageCost, part: UsageCost): void {
  if (part.unassigned) c.unassigned = (c.unassigned ?? 0) + part.unassigned
  c.total += part.total; c.main += part.main; c.sub += part.sub; c.cold += part.cold
}

/** Soma a linha nos totais; `spent` = entrada + saída + escrito no cache (o raciocínio já está na saída). */
function add(t: UsageTotals, r: AggRow): void {
  t.input += r.input
  t.output += r.output
  t.cacheRead += r.cacheRead
  t.cacheWrite += r.cacheWrite
  t.reasoning += r.reasoning
  t.spent += r.input + r.output + r.cacheWrite
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** Rótulo local ('YYYY-MM-DDTHH' ou 'YYYY-MM-DD') de um instante já deslocado para o fuso local. */
function label(localMs: number, hourly: boolean): string {
  const d = new Date(localMs)
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  return hourly ? `${day}T${pad(d.getUTCHours())}` : day
}

/** Início do balde local que contém o instante (deslocado para o fuso local). */
const bucketStart = (localMs: number, hourly: boolean): number =>
  Math.floor(localMs / (hourly ? HOUR_MS : DAY_MS)) * (hourly ? HOUR_MS : DAY_MS)

/** 'YYYY-MM-DDTHH' em UTC → início daquela hora em ms. */
const hourMs = (hour: string): number => Date.parse(`${hour}:00:00Z`)

const byTotals = (a: { totals: UsageTotals }, b: { totals: UsageTotals }): number =>
  b.totals.spent - a.totals.spent || b.totals.cacheRead - a.totals.cacheRead
const byCost = (a: { totals: UsageTotals; cost: UsageCost | number | null }, b: { totals: UsageTotals; cost: UsageCost | number | null }): number => {
  const v = (c: UsageCost | number | null): number => (c === null ? 0 : typeof c === 'number' ? c : c.total)
  return v(b.cost) - v(a.cost) || byTotals(a, b)
}

/**
 * Relatório de uso do período: um SELECT agrupado por hora, motor, modelo e pasta a partir do
 * início do período; o casamento com os projetos e a montagem ficam em memória. As tabelas
 * precisam existir: quem chama roda `ensureUsageSchema` uma vez antes (a rota faz isso ao registrar).
 */
export function buildUsageReport(
  db: Db,
  opts: { owner?: number; tariffs?: Catalog; period: UsagePeriod; now: Date; tzOffsetMin: number; timeZone?:string; projects: ProjectRef[] },
): UsageReport {
  const { period, now, projects } = opts

  // Início do período: agora menos N dias, arredondado para baixo na hora UTC.
  const startMs = Math.floor((now.getTime() - PERIOD_DAYS[period] * DAY_MS) / HOUR_MS) * HOUR_MS
  const end=now.toISOString().slice(0,13)
  const start = new Date(startMs).toISOString().slice(0, 13)

  // A vista usa uma única fonte por arquivo/hora/modelo/pasta, inclusive em bases
  // antigas que só têm os totais por hora e já perderam o histórico original.
  const rows = db.prepare(`
    SELECT hour, engine, model, cwd, kind, cold, flags,
      SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cacheRead,
      SUM(write_5m) AS write5m, SUM(write_1h) AS write1h, SUM(write_unknown) AS writeUnknown,
      SUM(cache_write) AS cacheWrite, SUM(reasoning) AS reasoning
    FROM usage_live_normalized WHERE hour BETWEEN ? AND ?
    GROUP BY hour, engine, model, cwd, kind, cold, flags
  `).all(start,end) as AggRow[]
  const extra=dailyFallback(db,start,end)
  if(extra.length)rows.push(...extra)
  const agents = db.prepare(`
    SELECT kind AS role, engine, model, COUNT(DISTINCT file) AS sessions,
      SUM(input+output+cache_write) AS spent, SUM(cache_write) AS cacheWrite, SUM(cache_read) AS cacheRead
    FROM usage_live_normalized WHERE hour BETWEEN ? AND ? GROUP BY kind, engine, model ORDER BY spent DESC
  `).all(start,end) as AgentUsage[]
  const topAgents = db.prepare(`
    SELECT file, SUM(input+output+cache_write) AS spent, SUM(cache_write) AS cacheWrite,
      GROUP_CONCAT(DISTINCT model) AS models, MIN(cwd) AS cwd
    FROM usage_live_normalized WHERE hour BETWEEN ? AND ? AND engine = 'claude' AND kind = 'sub'
    GROUP BY file ORDER BY spent DESC, file LIMIT 10
  `).all(start,end) as UsageReport['topAgents']
  const oldest = db.prepare(`SELECT MIN(h) AS h FROM (SELECT MIN(hour) AS h FROM usage_live_claude
    UNION ALL SELECT MIN(hour) FROM usage_live_hourly)`).get() as { h: string | null }

  // Série local, crescente e preenchida com zero do balde do início até o balde de agora.
  const hourly = period === '24h'
  const local = localClock(opts.timeZone, Number.isFinite(opts.tzOffsetMin) ? opts.tzOffsetMin : 0)
  const step = hourly ? HOUR_MS : DAY_MS
  const series: UsageReport['series'] = []
  const seriesAt = new Map<number, UsageReport['series'][number]>()
  const seriesKey = (ms:number)=>hourly ? bucketStart(ms,true) : bucketStart(local(ms),false)
  const lastBucket = seriesKey(+now)
  for (let b = seriesKey(startMs); b <= lastBucket; b += step) {
    const point = { coverage: emptyCoverage(), bucket: label(hourly?local(b):b, hourly), input: 0, output: 0, cacheWrite: 0, spent: 0, cacheRead: 0, cost: 0 }
    series.push(point)
    seriesAt.set(b, point)
  }

  const totals = zero()
  const cost: UsageReport['cost'] = { ...zeroCost(), byType: { read: 0, write: 0, output: 0, input: 0 } }
  const tariffs=opts.tariffs ?? readTariffs(db)
  const pricing = createPricing(tariffs)
  const unpricedModels = new Set<string>()
  let unpricedTokens = 0
  const terminals = new Map<string | null, UsageReport['terminals'][number]>()
  const models = new Map<string, UsageReport['models'][number]>()
  const matchCache = new Map<string, ProjectRef[]>()

  const ledger=engineLedger(db,start,end,h=>label(local(hourMs(h)),false),opts.owner)
  let lastHour = '', ms = NaN
  let point: UsageReport['series'][number] | undefined
  for (const r of rows) {
    if (r.hour !== lastHour) {
      lastHour = r.hour
      ms = hourMs(lastHour)
      point = seriesAt.get(seriesKey(ms))
    }
    add(totals, r)

    const { dollars: c, coverage } = pricing.charge(r, ms)
    ledger.add(r.engine,label(local(ms),false),r.input+r.cacheRead+r.cacheWrite+r.output,
      coverage.knownTokens||coverage.estimatedTokens?c.total:null,r.kind==='sub')
    if (coverage.unpricedTokens) {
      unpricedTokens += coverage.unpricedTokens
      unpricedModels.add(r.model)
    }
    let part: UsageCost | null = null
    if (coverage.knownTokens || coverage.estimatedTokens) {
      part = r.kind === 'sub' ? { total: c.total, main: 0, sub: c.total, cold: 0 }
        : r.kind !== 'main' ? { total: c.total, main: 0, sub: 0, cold: 0, unassigned: c.total }
        : r.cold ? { total: c.total, main: c.total - c.write, sub: 0, cold: c.write }
        : { total: c.total, main: c.total, sub: 0, cold: 0 }
      addCost(cost, part)
      cost.byType.read += c.read; cost.byType.write += c.write; cost.byType.output += c.output; cost.byType.input += c.input
    }

    let owners = matchCache.get(r.cwd)
    if (!owners) {
      owners = matchProject(r.cwd, projects)
      matchCache.set(r.cwd, owners)
    }
    const key = owners.length ? trimSlashes(owners[0].path) || '/' : null
    let term = terminals.get(key)
    if (!term) {
      term = { coverage: emptyCoverage(), projectIds: owners.map(p => p.id), names: owners.map(p => p.name), path: key, byEngine: {}, engineCoverage: {}, totals: zero(), cost: zeroCost() }
      terminals.set(key, term)
    }
    addCoverage(term.coverage, coverage)
    addCoverage(term.engineCoverage[r.engine] ??= emptyCoverage(), coverage)
    add(term.totals, r)
    add(term.byEngine[r.engine] ??= zero(), r)
    if (part) addCost(term.cost, part)

    const modelKey = `${r.engine}\u0000${r.model}`
    let model = models.get(modelKey)
    if (!model) {
      model = { coverage: emptyCoverage(), model: r.model, engine: r.engine, totals: zero(), cost: null }
      models.set(modelKey, model)
    }
    addCoverage(model.coverage, coverage)
    add(model.totals, r)
    if (part) model.cost = (model.cost ?? 0) + part.total

    // Linhas além de agora (relógio adiantado) ficam fora da série, mas contam nos totais.
    if (point) {
      addCoverage(point.coverage, coverage)
      point.spent += r.input + r.output + r.cacheWrite
      point.input += r.input
      point.output += r.output
      point.cacheWrite += r.cacheWrite
      point.cacheRead += r.cacheRead
      if (part) point.cost += part.total
    }
  }

  const coverage=pricing.result()
  const reuse = cacheReuse(totals, !rows.some(r => r.flags & incompleteInput))
  const byTab=process.env.CLAUDINEI_TAB_COST==='0' ? [] : portions(db,start,totals,tariffs,cost.total,coverage,end)
  return {
    period,
    engines:ledger.finish(byTab,[...terminals.values()]),
    ...reportedSince(db,start,end,ledger.hours),
    agents, topAgents,
    totals,
    cost,
    byTab,
    pricing: coverage,
    unpriced: { tokens: unpricedTokens, models: [...unpricedModels].sort() },
    cacheDrops: cacheDrops(rows, now.getTime()),
    normalized: normalizedUsage(rows),
    cacheReuse: reuse,
    cachePct: reuse === null ? null : Math.round(reuse * 1000) / 10,
    terminals: [...terminals.values()].filter(t => t.totals.spent > 0 || t.totals.cacheRead > 0).sort(byCost),
    models: [...models.values()].sort(byCost),
    series,
    oldestHour: oldest.h,
  }
}
