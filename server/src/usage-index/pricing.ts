import type { CostCoverage, PricePart, UsagePricing, ChargeCategory } from '../../../shared/usage-pricing.js'
import type { UsageEngine, UsageOrigin } from '../../../shared/usage-tokens.js'
import { contextBand, gap, incompleteInput } from './quality.js'
import { tariffResolver, type Catalog } from './prices.js'

type Quantities = Record<ChargeCategory, number>
interface Row extends Quantities {
  flags: number
  model: string
  engine: UsageEngine
  kind: UsageOrigin
  cold: number
}
const categories: ChargeCategory[] = ['input', 'output', 'cacheRead', 'write5m', 'write1h', 'writeUnknown']

export const emptyCoverage = (): CostCoverage => ({
  knownUsd: 0, estimatedUsd: 0, knownTokens: 0, estimatedTokens: 0, unpricedTokens: 0,
  zeroTokens: 0, partial: false, incompleteCounters: false, coverage: null, rateIds: [],
})

export function addCoverage(to: CostCoverage, from: CostCoverage) {
  for (const id of from.rateIds) if (!to.rateIds.includes(id)) to.rateIds.push(id)
  to.knownUsd += from.knownUsd
  to.estimatedUsd += from.estimatedUsd
  to.knownTokens += from.knownTokens
  to.estimatedTokens += from.estimatedTokens
  to.unpricedTokens += from.unpricedTokens
  to.zeroTokens += from.zeroTokens
  to.incompleteCounters ||= from.incompleteCounters
  to.partial = to.incompleteCounters || to.unpricedTokens > 0
  const covered = to.knownTokens + to.estimatedTokens
  const measured = covered + to.unpricedTokens
  to.coverage = measured ? covered / measured : null
}

/** A mesma conta alimenta o total legado, a cobertura e a comparação de cache.
 * A saída já traz o raciocínio. A escrita entra somente pelas suas três parcelas. */
export function createPricing(catalog: Catalog, collectParts = true) {
  const resolve = tariffResolver(catalog)
  const longStart = new Map(catalog.rates.map(t => [t, t.longFrom ? Date.parse(t.longFrom) : -Infinity]))
  const summary = emptyCoverage()
  const parts: PricePart[] = []
  // ID interno por modelo (inclusive aliases), sem serializar a chave a cada categoria.
  const models = new Map<string, number>()
  const breakdown = new Map<string, PricePart>()
  let gross = 0, write = 0, premium = 0
  let readComplete = true, writeComplete = true, baselineComplete = true

  function charge(row: Row, utcHour: number) {
    const { rate, reason } = resolve(row.engine, row.model, utcHour)
    const coverage = emptyCoverage()
    const dollars = { input: 0, output: 0, read: 0, write: 0, total: 0 }
    coverage.incompleteCounters = !!(row.flags & (incompleteInput | gap.output))
    if (row.flags & gap.cacheRead) readComplete = false
    if (row.flags & gap.cacheWrite) writeComplete = false
    const context = rate?.maxInput === undefined ? undefined :
      contextBand(rate.maxInput,row.flags,rate.provider)
    // flags é parte da chave do agregado e foi medida antes da soma.
    const long = context === 'contextAbove' && rate?.longPrices &&
      utcHour >= longStart.get(rate)! ? rate.longPrices : undefined
    const prices = long ?? rate?.prices
    const mode = row.flags & (gap.fast|gap.us|gap.noSpeed|gap.noRegion|gap.unsupported)
    const fast = !!(mode & gap.fast), us = !!(mode & gap.us)
    const unsupported = !!(mode & gap.unsupported) || (fast && (!rate?.fallback ||
      !/^(?:claude-(?:(?:fable|mythos)-5-2|opus-5(?:-[56])?)|gpt-(?:6.*|5\.6-.*))$/.test(rate.model))) ||
      (us && (rate?.provider!=='anthropic' || !rate.fallback || /^claude-.*-4(?:-[1-5])?$/.test(rate.model)))
    const factor = (fast?2:1)*(us?1.1:1)
    const inputPrice = prices?.input == null || unsupported ? undefined : prices.input*factor
    const band = rate?.maxInput == null ? undefined : long ? 'long' : 'short'
    if (rate) coverage.rateIds.push(rate.id)
    let prefix = ''
    if (collectParts) {
      let model = models.get(row.model)
      if (model === undefined) models.set(row.model, model = models.size)
      prefix = `${row.engine}/${model}/${row.kind}/${row.cold}/${rate?.id}/${band}/${mode}/`
    }
    for (const category of categories) {
      const tokens = row[category]
      if (!tokens) continue
      const unknown = category === 'writeUnknown'
      const writing = category === 'write5m' || category === 'write1h' || unknown
      const key = unknown ? 'write5m' : category
      const base = unsupported || (unknown && rate?.provider !== 'anthropic') ? undefined : prices?.[key]
      const amount = base == null ? undefined : base*factor
      const missing = amount === undefined
      const why = reason ?? (
        missing ? (unknown ? 'unknownLifetime' : 'missingCategory') :
        unknown ? 'assumed5m' : context && !long ? context : rate?.legacyEstimates?.includes(key) ? 'legacyRate' :
        row.flags & gap.estimated ? 'estimatedCount' : mode & (gap.noSpeed|gap.noRegion) ? 'modeUnknown' : undefined)
      const status = missing ? 'unpriced' : why ? 'estimated' : 'known'
      const usd = missing ? null : tokens * amount / 1e6
      if (collectParts) {
        const index = prefix + category + '/' + why
        const prior = breakdown.get(index)
        if (prior) {
          prior.tokens += tokens
          if (prior.usd !== null && usd !== null) prior.usd += usd
        } else {
          const part: PricePart = { engine: row.engine, model: row.model, origin: row.kind, cold: !!row.cold,
            ...(mode ? {speed: fast?'fast' as const:mode&gap.noSpeed?'unknown' as const:'standard' as const,
              region:us?'us' as const:mode&gap.noRegion?'unknown' as const:'global' as const}:{}),
            category, rateId: rate?.id ?? null, status, tokens, usd,
            ...(!missing && {usdPerMillion:amount, band}), ...(why && { reason: why }) }
          breakdown.set(index, part)
          parts.push(part)
        }
      }
      if (category === 'cacheRead') {
        if (missing || inputPrice === undefined) readComplete = false
        else gross += tokens * (inputPrice - amount) / 1e6
      }
      if (writing) {
        if (missing) writeComplete = false
        else if (inputPrice === undefined) baselineComplete = false
        else premium += tokens * (amount - inputPrice) / 1e6
      }
      if (usd === null) {
        coverage.unpricedTokens += tokens
        continue
      }
      if (amount === 0) coverage.zeroTokens += tokens
      if (status === 'estimated') {
        coverage.estimatedUsd += usd
        coverage.estimatedTokens += tokens
      } else {
        coverage.knownUsd += usd
        coverage.knownTokens += tokens
      }
      if (writing) dollars.write += usd
      else if (category === 'cacheRead') dollars.read += usd
      else if (category === 'input') dollars.input += usd
      else dollars.output += usd
    }
    dollars.total = coverage.knownUsd + coverage.estimatedUsd
    write += dollars.write
    addCoverage(summary, coverage)
    return { dollars, coverage }
  }

  function result(): UsagePricing {
    const hasTokens = summary.coverage !== null
    const comparable = hasTokens && !summary.partial && !summary.estimatedTokens && readComplete && writeComplete && baselineComplete
    return {
      ...summary, revision: catalog.revision, rates: catalog.rates.filter(t => summary.rateIds.includes(t.id)),
      parts, hypothesis: 'all-input-fresh-same-output',
      grossReadUsd: hasTokens && readComplete ? gross : null,
      writeUsd: hasTokens && writeComplete ? write : null,
      netUsd: comparable ? gross - premium : null,
    }
  }
  return { charge, result }
}
