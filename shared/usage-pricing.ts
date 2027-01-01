import type { UsageEngine, UsageOrigin } from './usage-tokens.js'

export type RateCategory = 'input' | 'cacheRead' | 'write5m' | 'write1h' | 'output'
export type ChargeCategory = RateCategory | 'writeUnknown'
export interface UsageTariff {
  provider: 'anthropic' | 'openai'
  model: string
  aliases?: string[]
  revision: string
  effectiveFrom: string // UTC
  unit: 'USD/1M'
  source: string
  consultedOn: string
  fallback: boolean
  publishedBy?: { id: number; username: string }
  publishedAt?: string
  prices: Partial<Record<RateCategory, number>>
  /** Limite de entrada por pedido, incluindo cache. */
  maxInput?: number
  /** Só onde há uma segunda faixa publicada. A vigência é por hora UTC. */
  longPrices?: Partial<Record<RateCategory, number>>
  longFrom?: string
  /** Valores da contingência histórica que divergem da publicação atual. */
  legacyEstimates?: RateCategory[]
}

export type PriceReason = 'missingModel' | 'missingCategory' | 'notEffective' | 'rateChange' |
  'contextUnknown' | 'contextAbove' | 'unknownLifetime' | 'assumed5m' | 'legacyRate' | 'estimatedCount' | 'modeUnknown'

export interface PricePart {
  engine: UsageEngine
  model: string
  origin: UsageOrigin
  cold: boolean
  category: ChargeCategory
  speed?: 'fast' | 'standard' | 'unknown'
  region?: 'us' | 'global' | 'unknown'
  rateId: string | null
  /** Faixa e preço efetivamente usados, inclusive em uma estimativa. */
  band?: 'short' | 'long'
  usdPerMillion?: number
  status: 'known' | 'estimated' | 'unpriced'
  reason?: PriceReason
  tokens: number
  usd: number | null
}

/** Fração dos tokens medidos com preço, incluindo estimativas. Zero explícito conta como coberto. */
export interface CostCoverage {
  rateIds: string[]
  knownUsd: number
  estimatedUsd: number
  knownTokens: number
  estimatedTokens: number
  zeroTokens: number
  unpricedTokens: number
  incompleteCounters: boolean
  partial: boolean
  coverage: number | null
}

export interface UsagePricing extends CostCoverage {
  revision: string
  rates: Array<UsageTariff & { id: string }>
  parts: PricePart[]
  grossReadUsd: number | null
  writeUsd: number | null
  /** Hipótese para o saldo: todas as leituras e gravações cobradas como entrada nova, saída idêntica. */
  hypothesis: 'all-input-fresh-same-output'
  netUsd: number | null
}

export interface TariffCatalog {
  revision: string
  rates: Array<UsageTariff & { id: string }>
}

export interface TariffPreview {
  token: string
  past: boolean
  before: CostCoverage
  after: CostCoverage
  previous?: UsageTariff
}

/** Medição do motor. Não é parcela adicional nem conversão do custo calculado. */
export interface ReportedCharge {
  source: 'engine' | 'provider'
  unit: 'credits' | 'requests' | (string & {}) // ou moeda ISO 4217
  value: number
}
export type EngineCharge = ReportedCharge & {engine:string}
