import { cacheDrops } from './cache-health.js'
import type { Db } from '../db.js'
import type { AgentUsage } from '../../../shared/agent-usage.js'
import type { Project } from '../projects.js'
import { costUsd, priceFor } from './prices.js'

export type UsagePeriod = '24h' | '7d' | '30d' | '90d'

export interface UsageTotals { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number; spent: number }

/** Custo equivalente em US$ (preço de API) por parte. `cold` = só a gravação dos pedidos frios. */
export interface UsageCost { total: number; main: number; sub: number; cold: number }

export interface UsageReport {
  cacheDrops: ReturnType<typeof cacheDrops>
  agents: AgentUsage[]
  topAgents: Array<{ file: number; spent: number; cacheWrite: number; models: string; cwd: string }>
  period: UsagePeriod
  totals: UsageTotals
  cost: UsageCost & { byType: { read: number; write: number; output: number; input: number } }
  /** Tokens de modelos sem preço (Codex, Claude desconhecido), fora do US$. */
  unpriced: { tokens: number; models: string[] }
  cachePct: number // 0..100, uma casa decimal; 0 sem entrada
  terminals: Array<{
    projectIds: number[] // vazio = "Fora do Claudinei"; vários = pasta compartilhada
    names: string[]
    path: string | null
    byEngine: Record<string, UsageTotals>
    totals: UsageTotals
    cost: UsageCost
  }> // ordenado por cost.total desc (empate: tokens)
  models: Array<{ model: string; engine: string; totals: UsageTotals; cost: number | null }> // idem
  series: Array<{ bucket: string; input: number; output: number; cacheWrite: number; spent: number; cacheRead: number; cost: number }> // horas (24h) ou dias locais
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

interface AggRow { hour: string; engine: string; model: string; cwd: string; input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number }
/** Linha do Claude (usage_index_claude) já agregada; `cacheWrite` = 5 min + 1 h. */
interface ClaudeAgg extends AggRow { kind: 'main' | 'sub'; cold: number; write5m: number; write1h: number }

const zeroCost = (): UsageCost => ({ total: 0, main: 0, sub: 0, cold: 0 })
function addCost(c: UsageCost, part: UsageCost): void {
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
  opts: { period: UsagePeriod; now: Date; tzOffsetMin: number; projects: ProjectRef[] },
): UsageReport {
  const { period, now, projects } = opts

  // Início do período: agora menos N dias, arredondado para baixo na hora UTC.
  const startMs = Math.floor((now.getTime() - PERIOD_DAYS[period] * DAY_MS) / HOUR_MS) * HOUR_MS
  const start = new Date(startMs).toISOString().slice(0, 13)

  // Claude: só do detalhe (principal/subagente, frio, gravação por validade), para os totais
  // baterem com o custo. Os demais motores (Codex) seguem da tabela por hora.
  const claudeRows = db.prepare(`
    SELECT hour, 'claude' AS engine, model, cwd, kind, cold,
      SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cacheRead,
      SUM(write_5m) AS write5m, SUM(write_1h) AS write1h, SUM(write_5m) + SUM(write_1h) AS cacheWrite, 0 AS reasoning
    FROM usage_index_claude WHERE hour >= ?
    GROUP BY hour, model, cwd, kind, cold
  `).all(start) as ClaudeAgg[]
  const otherRows = db.prepare(`
    SELECT hour, engine, model, cwd,
      SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cacheRead,
      SUM(cache_write) AS cacheWrite, SUM(reasoning) AS reasoning
    FROM usage_index_hourly WHERE hour >= ? AND engine <> 'claude'
    GROUP BY hour, engine, model, cwd
  `).all(start) as AggRow[]
  const rows: Array<AggRow | ClaudeAgg> = [...claudeRows, ...otherRows]
  const agents = db.prepare(`
    SELECT kind AS role, 'claude' AS engine, model, COUNT(DISTINCT file) AS sessions,
      SUM(input+output+write_5m+write_1h) AS spent, SUM(write_5m+write_1h) AS cacheWrite, SUM(cache_read) AS cacheRead
    FROM usage_index_claude WHERE hour >= ? GROUP BY kind, model
    UNION ALL
    SELECT 'unknown', engine, model, COUNT(DISTINCT file), SUM(input+output+cache_write), SUM(cache_write), SUM(cache_read)
    FROM usage_index_hourly WHERE hour >= ? AND engine <> 'claude' GROUP BY engine, model
    ORDER BY spent DESC
  `).all(start, start) as AgentUsage[]
  const topAgents = db.prepare(`
    SELECT file, SUM(input+output+write_5m+write_1h) AS spent, SUM(write_5m+write_1h) AS cacheWrite,
      GROUP_CONCAT(DISTINCT model) AS models, MIN(cwd) AS cwd
    FROM usage_index_claude WHERE hour >= ? AND kind = 'sub'
    GROUP BY file ORDER BY spent DESC, file LIMIT 10
  `).all(start) as UsageReport['topAgents']
  const oldest = db.prepare(`SELECT MIN(h) AS h FROM (SELECT MIN(hour) AS h FROM usage_index_claude
    UNION ALL SELECT MIN(hour) FROM usage_index_hourly WHERE engine <> 'claude')`).get() as { h: string | null }

  // Série local, crescente e preenchida com zero do balde do início até o balde de agora.
  const hourly = period === '24h'
  const tzMs = (Number.isFinite(opts.tzOffsetMin) ? opts.tzOffsetMin : 0) * 60_000
  const step = hourly ? HOUR_MS : DAY_MS
  const series: UsageReport['series'] = []
  const seriesAt = new Map<string, UsageReport['series'][number]>()
  const lastBucket = bucketStart(now.getTime() - tzMs, hourly)
  for (let b = bucketStart(startMs - tzMs, hourly); b <= lastBucket; b += step) {
    const point = { bucket: label(b, hourly), input: 0, output: 0, cacheWrite: 0, spent: 0, cacheRead: 0, cost: 0 }
    series.push(point)
    seriesAt.set(point.bucket, point)
  }

  const totals = zero()
  const cost: UsageReport['cost'] = { ...zeroCost(), byType: { read: 0, write: 0, output: 0, input: 0 } }
  const unpricedModels = new Set<string>()
  let unpricedTokens = 0
  const terminals = new Map<string | null, UsageReport['terminals'][number]>()
  const models = new Map<string, UsageReport['models'][number]>()
  const matchCache = new Map<string, ProjectRef[]>()

  for (const r of rows) {
    add(totals, r)

    // Custo da linha: só Claude com preço conhecido; o resto conta em tokens, fora do US$.
    const price = r.engine === 'claude' ? priceFor(r.model) : null
    let part: UsageCost | null = null
    if (price && 'kind' in r) {
      const c = costUsd({ input: r.input, output: r.output, cacheRead: r.cacheRead, write5m: r.write5m, write1h: r.write1h }, price)
      part = r.kind === 'sub' ? { total: c.total, main: 0, sub: c.total, cold: 0 }
        : r.cold ? { total: c.total, main: c.total - c.write, sub: 0, cold: c.write }
        : { total: c.total, main: c.total, sub: 0, cold: 0 }
      addCost(cost, part)
      cost.byType.read += c.read; cost.byType.write += c.write; cost.byType.output += c.output; cost.byType.input += c.input
    } else {
      unpricedTokens += r.input + r.output + r.cacheRead + r.cacheWrite
      unpricedModels.add(r.model)
    }

    let owners = matchCache.get(r.cwd)
    if (!owners) {
      owners = matchProject(r.cwd, projects)
      matchCache.set(r.cwd, owners)
    }
    const key = owners.length ? trimSlashes(owners[0].path) || '/' : null
    let term = terminals.get(key)
    if (!term) {
      term = { projectIds: owners.map(p => p.id), names: owners.map(p => p.name), path: key, byEngine: {}, totals: zero(), cost: zeroCost() }
      terminals.set(key, term)
    }
    add(term.totals, r)
    add(term.byEngine[r.engine] ??= zero(), r)
    if (part) addCost(term.cost, part)

    const modelKey = `${r.engine}\u0000${r.model}`
    let model = models.get(modelKey)
    if (!model) {
      model = { model: r.model, engine: r.engine, totals: zero(), cost: null }
      models.set(modelKey, model)
    }
    add(model.totals, r)
    if (part) model.cost = (model.cost ?? 0) + part.total

    // Linhas além de agora (relógio adiantado) ficam fora da série, mas contam nos totais.
    const point = seriesAt.get(label(hourMs(r.hour) - tzMs, hourly))
    if (point) {
      point.spent += r.input + r.output + r.cacheWrite
      point.input += r.input
      point.output += r.output
      point.cacheWrite += r.cacheWrite
      point.cacheRead += r.cacheRead
      if (part) point.cost += part.total
    }
  }

  const cacheBase = totals.input + totals.cacheRead + totals.cacheWrite
  return {
    period,
    agents, topAgents,
    totals,
    cost,
    unpriced: { tokens: unpricedTokens, models: [...unpricedModels].sort() },
    cacheDrops: cacheDrops(rows, now.getTime()),
    cachePct: cacheBase ? Math.round((totals.cacheRead / cacheBase) * 1000) / 10 : 0,
    terminals: [...terminals.values()].filter(t => t.totals.spent > 0 || t.totals.cacheRead > 0).sort(byCost),
    models: [...models.values()].sort(byCost),
    series,
    oldestHour: oldest.h,
  }
}
