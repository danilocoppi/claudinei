import type {CodeCard,Issue} from './workflow-code.js'
// Numeração do editor a partir de 1. Zero encerra. Planos antigos usam #1, #2 etc.
export type ResultSchema = Record<string, 'string'|'number'|'boolean'>
export type Shape = {type:'string'|'number'|'boolean'} | {type:'array';items:Shape} |
  {type:'object';properties:Record<string,Shape>;required?:string[]}
export type SecretMap=Record<string,string|{credential:string;delivery:'stdin'|'file'|'env'}>
export type HttpSpec={method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE';url:string;fields:{
  name:string;label?:string;delivery:'header'|'body';target:string;credential:string;prefix?:'Basic '|'Bearer '}[]}
export type PrivateSpec=HttpSpec|{argv:string[];cwd?:string;secrets:SecretMap}
export type GrantOptions={days:number;daily:number;internal?:boolean}
export type GrantInfo={name:string;flow:string;revision:number;until:number;daily:number;revoked:number;uses:{at:number;name:string;state:string;operation:string;http:number}[]}
type Base = {name?:string; text:string; timeoutMs?:number}
type Effect = {repeatable?:boolean; retries?:number; intervalMs?:number}
export type FlowMember = Base & (
  | ({kind:'agent';tabId:string;projectId?:number;returns?:ResultSchema;schema?:Shape} & Effect)
  | ({kind:'http'} & HttpSpec)
  | ({kind:'command';argv:string[];cwd?:string;secrets?:SecretMap} & Effect)
  | {kind:'invoke';flowId:string}
  | {kind:'approval'}
  | {kind:'ask';choices:string[]}
  | {kind:'wait';ms:number}
  | {kind:'signal';signal:string;correlation?:string}
)
export type FlowUnit = FlowMember | Base & (
  | {kind:'code'} | ({kind:'get';url:string} & Effect)
  | {kind:'condition';field?:string;equals:string}
  | {kind:'stop'}
  | {kind:'parallel';members:FlowMember[]}
)
export type FlowStep = FlowUnit & {success:number;failure:number}
export type Plan = {
  code?:{hash:string;version:number;interval?:number;tabId?:string}
  name:string;steps:FlowStep[];budget:number;cron:string
  timeoutMs?:number;concurrency?:number;queue?:{name:string;limit:number}
}
export type Flow = Plan & {id:string;revision:number;enabled:boolean;nextAt:number|null}
export type FlowState = 'ready'|'queued'|'waiting'|'approval'|'paused'|'uncertain'|'failed'|'completed'|'cancelled'
export type VaultWait={credential:string;reason:'locked'|'missing'|'denied'|'program'|'renew'}
export type CredentialReview={version:number;credentials:string[];operation:PrivateSpec;proof:string;until:number;daily:number}
export type FlowEntry = {
  vault?:VaultWait
  at?:string;name:string;kind:FlowUnit['kind'];step:number;summary:string;state:FlowState|'intent'|'retry'
  decision?:{by:number;at:number;action:FlowChoice|'trigger'}
  tokens?:number;costUsd?:number;partial?:boolean
  truncated?:boolean;attempt:number;started:number;finished?:number;result?:string;error?:string
  task?:number;child?:string;corrections?:number
  attempts?:{at:number;error:string;task?:number;result?:string}[]
}
export type FlowRun = {
  retryStep?:string
  logs?:string[]
  issue?:Issue
  id:string;flow:string;plan:Plan;revision:number;step:number;state:FlowState;task:number|null
  spent:number;started:number;updated:number;reason:string;evidence?:string;parent?:string
  journal?:FlowEntry[]
  history:{step:number;at:number;event:string;task:number|null}[]
}
export type FlowList={codes?:CodeCard[];flows:Flow[];runs:FlowRun[];enabled:boolean;more?:boolean}
export type FlowChoice='approve'|'deny'|'cancel'|'pause'|'resume'|'answer'|'signal'|'confirm'|'reject'|'retry'
export type FlowAnswer={name?:string;signal?:string;value?:string}

export type RunSummary=Pick<FlowRun,'id'|'flow'|'started'|'state'|'spent'|'updated'|'revision'>&{name:string}
export type FlowStat={active:number;failed:number;finished:number;count:number;tokens:number;last?:number;state?:FlowState}
export type Overview={id:string;name:string;project:number;nextAt:number|null;enabled:number}
export type FlowPage=FlowList&{faults?:number;cursor?:string;stats?:Record<string,FlowStat>;recent?:RunSummary[];overview?:Overview[];keepDays?:number}

export type FlowDecision={
  vault?:VaultWait
  run:string;name:string;label:string;title:string;revision:number;
  kind:'approval'|'ask'|'signal'|'uncertain'|'vault';choices?:string[];signal?:string;json?:boolean
}
export type FlowNotice={project:number;key:string;label:string}&(
  {draft:string;hash:string}|{decision:FlowDecision}
)
