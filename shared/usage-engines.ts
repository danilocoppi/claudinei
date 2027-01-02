import type {ReportedCharge} from './usage-pricing.js'
export interface UsageAudit {engine:string;files:number;changed?:number;copies?:number;delta:number|null}
export interface UsageGroup {
  kind:'task'|'workflow'|'race'|'side'|'tab'|'project'
  id:string
  spent:number|null
  charges?:ReportedCharge[]
}
export interface EngineMeter {
  engine:string
  tokens:number|null
  api:number|null
  subagent:number|null
  days:{date:string;tokens:number|null;charges?:ReportedCharge[]}[]
  groups:UsageGroup[]
}
export type UsageTarget={title:string;projectId:number}
export interface EngineBreakdown {targets?:Record<string,UsageTarget>;measured:number;used:number;rows:EngineMeter[]}
