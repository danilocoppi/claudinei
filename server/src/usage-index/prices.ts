import { createHash } from 'node:crypto'
import type { Db } from '../db.js'
import type { RateCategory, UsageTariff } from '../../../shared/usage-pricing.js'
import type { UsageEngine } from '../../../shared/usage-tokens.js'

export interface Price { input: number; output: number; cacheRead: number }
const categories: RateCategory[] = ['input', 'output', 'cacheRead', 'write5m', 'write1h']
const claudeSource = 'https://platform.claude.com/docs/en/about-claude/pricing'
const openaiSource = 'https://developers.openai.com/api/docs/pricing.md'
const consultedOn = '2026-12-31'
const correction = 'retificacao-2026-12-31'
// A primeira publicação de preços longos não recalcula dias anteriores.
// Em bancos existentes, ensureTariffs também respeita a próxima hora cheia.
const longFrom = '2026-12-31T00:00:00Z'
const longRevision = { longFrom, consultedOn:'2026-12-31', revision:'standard-context-2026-12-31' }

// A vigência inicial é do catálogo local. O índice anterior usava estes valores
// do Claude em todo o histórico, inclusive antes do instantâneo de 10/12.
function claude(model: string, input: number, output: number, cacheRead: number,
  legacyEstimates?: RateCategory[], maxInput?: number): UsageTariff {
  return {
    provider: 'anthropic', model: 'claude-' + model, revision: ['fable-5-1','mythos-5-1','opus-4','opus-4-1'].includes(model) ? correction : 'claude-compat-2026-12-10',
    effectiveFrom: '1970-01-01T00:00:00Z', unit: 'USD/1M', source: claudeSource, consultedOn,
    fallback: true, prices: { input, output, cacheRead, write5m: input * 1.25, write1h: input * 2 },
    legacyEstimates, maxInput,
  }
}

// Standard, faixas por pedido. A tabela da OpenAI discrimina 30 min e 12 h.
// O histórico do Codex não indica qual das duas foi usada.
function codex(model: string, input: number, output: number, cacheRead: number,
  long?: [number, number, number]): UsageTariff {
  return {
    provider: 'openai', model, revision: 'openai-standard-2026-12-30', fallback: true,
    effectiveFrom: '2026-12-30T00:00:00Z', unit: 'USD/1M', source: openaiSource, consultedOn,
    prices: { input, output, cacheRead },
    ...(long && {...longRevision, maxInput:272000, longPrices:{input:long[0],output:long[1],cacheRead:long[2]}}),
  }
}

const builtins: UsageTariff[] = [
  claude('fable-5-2', 8, 40, 0.2), claude('fable-5-1', 10, 50, 0.25), claude('fable-5', 10, 50, 1),
  claude('mythos-5-2', 8, 40, 0.2), claude('mythos-5-1', 10, 50, 0.25),
  claude('opus-5-6', 4, 20, 0.2), claude('opus-5-5', 4, 20, 0.2), claude('opus-5', 5, 25, 0.5),
  claude('opus-4', 15, 75, 1.5), claude('opus-4-1', 15, 75, 1.5),
  ...[5, 6, 7, 8].map(v => claude('opus-4-' + v, 5, 25, 0.5)),
  claude('sonnet-5-6', 2, 10, 0.1), claude('sonnet-5-5', 2, 10, 0.1),
  claude('sonnet-5', 2, 10, 0.2), claude('sonnet-4-6', 3, 15, 0.3),
  { ...claude('haiku-5-5', 0.1, 0.5, 0.01, undefined, 100000), ...longRevision,
    longPrices:{input:0.5,output:2.5,cacheRead:0.05,write5m:0.625,write1h:1} }, claude('haiku-4-5', 1, 5, 0.1),
  codex('gpt-6.3-astra', 8, 40, 0.4, [16,60,0.8]), codex('gpt-6.2-astra', 8, 40, 0.4, [16,60,0.8]),
  codex('gpt-6.2-sol', 2, 10, 0.1, [4,15,0.2]), codex('gpt-6.1-sol', 2, 10, 0.1, [4,15,0.2]),
  codex('gpt-6.1-terra', 1, 5, 0.05, [2,7.5,0.1]), codex('gpt-6-astra', 10, 50, 1, [20,75,2]),
  codex('gpt-6-sol', 2, 10, 0.2, [4,15,0.4]), codex('gpt-6-luna', 0.1, 0.5, 0.01, [0.2,0.75,0.02]),
  codex('gpt-5.6-sol', 5, 30, 0.5, [10,45,1]), codex('gpt-5.6-terra', 2, 12, 0.2, [4,18,0.4]),
  codex('gpt-5.6-luna', 0.2, 1.2, 0.02, [0.4,1.8,0.04]),
  { ...codex('gpt-5.3-codex', 1.75, 14, 0.175), maxInput: undefined,
    source: 'https://developers.openai.com/api/docs/models/gpt-5.3-codex' },
]

const validDate = (date: string) => /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) &&
  new Date(date).toISOString().slice(0, 10) === date
const idPattern = /^[a-z0-9][a-z0-9_.-]{0,119}$/
function validate(t: UsageTariff) {
  if (!['anthropic', 'openai'].includes(t.provider) || !idPattern.test(t.model) || !t.revision?.trim() ||
    typeof t.fallback !== 'boolean' || t.unit !== 'USD/1M' || new URL(t.source).protocol !== 'https:' ||
    !validDate(t.consultedOn) || !/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(t.effectiveFrom) ||
    !validDate(t.effectiveFrom.slice(0, 10)) || !t.prices || !Object.keys(t.prices).length ||
    (t.maxInput !== undefined && (!Number.isSafeInteger(t.maxInput) || t.maxInput <= 0))) throw new Error('Tarifa inválida')
  if (t.longPrices && (!t.maxInput || !Object.keys(t.longPrices).length) ||
      t.longFrom && (!t.longPrices || !/^\d{4}-\d\d-\d\dT\d\d:00:00Z$/.test(t.longFrom) || !Number.isFinite(Date.parse(t.longFrom))))
    throw new Error('Faixa longa inválida')
  for (const [key, price] of [...Object.entries(t.prices),...Object.entries(t.longPrices ?? {})]) {
    if (!categories.includes(key as RateCategory) || !Number.isFinite(price) || price < 0) throw new Error('Preço inválido')
  }
  if (t.aliases !== undefined && !Array.isArray(t.aliases)) throw new Error('Aliases inválidos')
  if (t.legacyEstimates !== undefined && (!t.fallback || !Array.isArray(t.legacyEstimates) ||
    t.legacyEstimates.some(c => !categories.includes(c)))) throw new Error('Estimativa de contingência inválida')
  const names = [t.model, ...(t.aliases ?? [])]
  if (names.some(n => typeof n !== 'string' || !idPattern.test(n)) || new Set(names).size !== names.length)
    throw new Error('Identificador de modelo inválido')
}

type Rate = UsageTariff & { id: string }
export interface Catalog { revision: string; rates: Rate[] }
function indexRates(rates: Rate[]) {
  const byName = new Map<string, Rate[]>()
  for (const r of rates) {
    validate(r)
    for (const name of [r.model, ...(r.aliases ?? [])]) {
      const key = r.provider + '/' + name
      const entries = byName.get(key) ?? []
      if (entries.some(e => e.model !== r.model)) throw new Error('Alias ambíguo')
      entries.push(r)
      byName.set(key, entries)
    }
  }
  // Na mesma vigência, uma retificação explícita mais recente ganha.
  for (const list of byName.values()) list.reverse().sort((a, b) => Number(a.fallback) - Number(b.fallback) ||
    Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom))
  return byName
}

/** O primeiro catálogo é persistido. Atualizar o binário não substitui preços históricos. */
export function ensureTariffs(db: Db) {
  db.exec('CREATE TABLE IF NOT EXISTS usage_tariffs (id INTEGER PRIMARY KEY, data TEXT NOT NULL)')
  db.transaction(() => {
    const { rates } = readTariffs(db)
    const insert = db.prepare('INSERT INTO usage_tariffs(data) VALUES (?)')
    const nextHour = (Math.floor(Date.now() / 3600000) + 1) * 3600000
    for (const t of builtins) {
      const same = rates.filter(r => r.provider === t.provider && r.model === t.model)
      if (same.some(r => r.revision === t.revision)) continue
      // Um nome já atribuído pelo operador continua sendo dele.
      if (rates.some(r => r.provider === t.provider && r.aliases?.includes(t.model))) continue
      const from = Date.parse(t.effectiveFrom)
      const newRevision = same.some(r => Date.parse(r.effectiveFrom) <= nextHour)
      // Erro de transcrição, não reajuste. Mantém a linha antiga para auditoria.
      const row = t.revision !== correction && newRevision && from < nextHour ? { ...t, effectiveFrom: new Date(nextHour).toISOString() } : t
      validate(row)
      insert.run(JSON.stringify(row))
    }
  }).immediate()
}

export function readTariffs(db: Db): Catalog {
  const rows = db.prepare('SELECT id, data FROM usage_tariffs ORDER BY id').all() as { id: number; data: string }[]
  const revision = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  return { revision, rates: rows.map(({ id, data }) => ({ ...JSON.parse(data), id: String(id) })) }
}

export function simulateTariff(base: Catalog, tariff: UsageTariff): Catalog {
  validate(tariff)
  if (tariff.fallback) throw new Error('A contingência é reservada à inicialização')
  if (base.rates.some(t => t.provider === tariff.provider && t.model === tariff.model && t.revision === tariff.revision))
    throw new Error('Revisão repetida para o modelo')
  const rates = [...base.rates, { ...tariff, id: 'preview' }]
  indexRates(rates)
  return { rates, revision: 'preview' }
}

/** Publicação local. Histórico só por opção explícita. */
export function publishTariff(db: Db, tariff: UsageTariff, options: { repriceHistory?: boolean; now?: Date } = {}) {
  if (!options.repriceHistory && Date.parse(tariff.effectiveFrom) <= (options.now ?? new Date()).getTime())
    throw new Error('Confirme a alteração do histórico')
  db.transaction(() => {
    simulateTariff(readTariffs(db), tariff)
    db.prepare('INSERT INTO usage_tariffs(data) VALUES (?)').run(JSON.stringify(tariff))
  })()
}

function modelId(engine: UsageEngine, model: string) {
  const id = model.trim().toLowerCase()
  // Apenas variantes de data e janela reconhecidas, nunca prefixos livres.
  if (engine !== 'claude') return id
  const base = id.replace(/\[1m\]$/, '')
  return base.replace(/[-@]((?:19|20)\d{2})(\d{2})(\d{2})$/, (suffix, y, m, d) =>
    validDate([y, m, d].join('-')) ? '' : suffix)
}

export function tariffResolver(catalog: Catalog) {
  const index = indexRates(catalog.rates)
  const from = new Map(catalog.rates.map(t => [t, Date.parse(t.effectiveFrom)]))
  const names = new Map<string, { exact?: Rate[]; canonical?: Rate[] }>()
  return (engine: UsageEngine, model: string, utcHour: number) => {
    const key = engine + '/' + model
    let lists = names.get(key)
    if (!lists) {
      // Provedor declarado pelo modelo tem precedência. Sem qualificador,
      // só os dois leitores nativos conhecem a origem de seus identificadores.
      const id = model.trim().toLowerCase()
      const slash = id.indexOf('/')
      const name = slash < 0 ? id : id.slice(slash+1)
      const provider = slash >= 0 ? id.slice(0,slash) : engine === 'claude' ? 'anthropic' : engine === 'codex' ? 'openai' : ''
      const prefix = provider + '/'
      lists = { exact: index.get(prefix + name), canonical: index.get(prefix + modelId(provider==='anthropic'?'claude':'', name)) }
      names.set(key, lists)
    }
    const { exact, canonical } = lists
    if (!exact && !canonical) return { reason: 'missingModel' as const }
    const at = (ms: number) => {
      const valid = (t: Rate) => from.get(t)! <= ms
      return exact?.find(valid) ?? (canonical !== exact ? canonical?.find(valid) : undefined)
    }
    const rate = at(utcHour)
    if (rate !== at(utcHour + 3599999)) return { reason: 'rateChange' as const }
    if (!rate) return { reason: 'notEffective' as const }
    return { rate }
  }
}

/** Compatibilidade para quem só consulta o catálogo embutido do Claude. */
export function priceFor(model: string): Price | null {
  const id = modelId('claude', model)
  const p = builtins.find(t => t.provider === 'anthropic' && t.model === id)?.prices
  return p ? { input: p.input!, output: p.output!, cacheRead: p.cacheRead! } : null
}

/** Custo em US$ de um conjunto de tokens. */
export function costUsd(
  t: { input: number; output: number; cacheRead: number; write5m: number; write1h: number },
  p: Price,
): { input: number; output: number; read: number; write: number; total: number } {
  const input = (t.input * p.input) / 1e6
  const output = (t.output * p.output) / 1e6
  const read = (t.cacheRead * p.cacheRead) / 1e6
  const write = (t.write5m * p.input * 1.25 + t.write1h * p.input * 2) / 1e6
  return { input, output, read, write, total: input + output + read + write }
}
