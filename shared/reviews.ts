export interface Review {
  state: 'open' | 'accepted' | 'reopened'
  criterion: string
  evidence: string
  capture: string
  attempts: number[]
  version: number
}
export interface ReviewResult extends Review {
  tokens: number
  usd: number
  priced: number
  measured: number
  parts: number
  reopened: number
}
