import type {RateCategory,UsageTariff} from './usage-pricing.js'
export interface Candidate {
  provider:UsageTariff['provider']
  model:string
  rate:string
  field:RateCategory
  long?:number
  old:number|null
  value:number
  other:number|null
  warning:boolean
}
export interface CandidateView {
  enabled:boolean
  id:string
  checked:number|null
  next:number
  failed:boolean
  reason?:'offline'|'large'|'format'
  secondaryReason?:'offline'|'large'|'format'
  comparing:boolean
  items:Candidate[]
  source:string
  secondary:string
}
