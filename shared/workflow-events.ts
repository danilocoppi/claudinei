export const githubTypes=['issue.opened','issue.labeled','pr.opened','pr.updated','pr.ready','pr.merged','check.failed'] as const
export const localTypes=['task.completed','task.failed','terminal.waiting','limit.hit','limit.released','race.finished','flow.finished'] as const
export const triggerTypes=['webhook',...githubTypes,...localTypes] as const
export type TriggerType=typeof triggerTypes[number]
export type TriggerSpec={
  type:TriggerType
  fields:string[]
  hourly:number
  repo?:string
  outsiders?:boolean
  trustedLabel?:string
  pinned?:boolean
  signed?:boolean
  trustSigned?:boolean
  group?:string
  signal?:string
  key?:string
  project?:number
  engine?:string
  result?:string
}
export type EventReason='archived'|'financeLimit'|'pending'|'started'|'queued'|'signal'|'joined'|'hourly'|'disabled'|'access'|'version'|'cycle'|'unmatched'|'filtered'|'author'|'invalid'
export type EventSummary={at:number;reason:EventReason;run:string|null}
export type TriggerView={id:string;revision:number;active:boolean;flow:string;spec:TriggerSpec;events:EventSummary[];poll?:'baseline'|'ready'|'backoff'}
export type TriggerList={enabled:boolean;items:TriggerView[]}
export type NewTrigger={id:string;path?:string;signingKey?:string}
