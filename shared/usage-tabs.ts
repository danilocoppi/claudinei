import type { CostCoverage } from './usage-pricing.js'

export interface UsagePart {
  kind:'conversation'|'task'|'side'|'race'|'auxiliary'|'unknown'
  task?:number
  chain?:number
  attempt?:string
  spent:number
  usd:number
  unpriced:number
}
export interface TabConsumption {
  tabId:string|null
  name?:string
  project?:string
  engine?:string
  removed?:boolean
  totals:{input:number;output:number;cacheRead:number;cacheWrite:number;reasoning:number;spent:number}
  coverage:CostCoverage
  usd:number
  parts:UsagePart[]
}
