import { effortsForModel, type ModelCatalog, type PermissionMode } from './engine-options.js'

export const MAX_RACERS = 4
export const MAX_RACE_PROMPT = 16000
export interface RaceRecipe {
  id:string
  head:string
  version:1
  name:string
  executable:'node'|'npm'
  args:string[]
  directory:string
  prerequisites:string[]
  dependencies?:string
  limits:{timeMs:number;bytes:number;memoryMiB:number;processes:number}
  criterion:'exit-0'
  control:boolean
}
export type RacePreparation={
  preview?:string
  head:string
  recipe?:RaceRecipe
  issue?:'npmProcesses'|'node'|'npm'|'missing'|'invalid'|'isolation'|'dependencies'|'lfs'|'busy'|'limits'
  modes:Record<string,PermissionMode|undefined>
}
export interface Racer {
  catalogRevision?:string
  engine: string
  model: string
  effort: string
}

// "auto" deixa a CLI escolher. O /effort ultracode só existe em uma conversa já aberta.
export function raceEfforts(catalog: ModelCatalog, model: string): string[] {
  return [...new Set(['auto', ...effortsForModel(catalog, model)])].filter((e) => e !== 'ultracode')
}
export type RaceStatus = 'preparing' | 'running' | 'ready' | 'applying' | 'applied' | 'discarded' | 'uncertain'
export type LaneStatus = 'preparing' | 'running' | 'waiting' | 'finishing' | 'completed' | 'failed' | 'stopped'
export type RaceMode = 'resume' | 'test'
export interface RaceReview {
  proof:string
  attempt?:string
  status:RaceCheck['status']
  warning:boolean
  validating?:boolean
  references?:boolean
}
export interface RaceApplication {
  id:string
  lane:number
  attempt?:string
  at:number
  confirm:'apply'|'override'
  status:'applying'|'applied'|'uncertain'
  digest:string
  proof?:string
}
export interface RaceTurn {
  retryOf?:string
  retryId?:string
  dictated?: true
  mode: RaceMode
  prompt: string
  started: number
  ended?: number
  tokens?: number
  costUsd?: number
  partialCost?: boolean
  results?: number
  priced?: number
  tools: number
  status: LaneStatus
  error?: string
  quota?: RaceQuota
  digest?: string
}
export interface RaceAnswer {
  turn?: number
  at: number
  text: string
  tokens?: number
  input?: number
  output?: number
  cached?: number
  reasoning?: number
  costUsd?: number
}
export interface RaceArchive {
  answers: RaceAnswer[]
  diff?: string
  truncated?: boolean
  revisions?: string[]
}
export interface RaceLane extends Racer {
  /** Modo no início da corrida. Ausente em históricos antigos e motores sem seletor. */
  permissionMode?: PermissionMode
  sessionId?: string
  head?: string
  tree?: string
  elapsedMs?: number
  turns?: RaceTurn[]
  shellOpen?: boolean
  archived?: boolean
  archiveError?: string
  status: LaneStatus
  path: string
  started?: number
  ended?: number
  actualModel?: string
  tool?: string
  tools: number
  text: string
  error?: string
  tokens?: number
  quotaShare?: number
  costUsd?: number
  partialCost?: boolean
  results?: number
  priced?: number
  files?: number
  added?: number
  removed?: number
  copyRemoved?:boolean
  digest?: string
  permission?: { requestId: string; tool: string; detail: string }
  question?: { toolUseId: string; questions: { question: string; multiSelect?:boolean; options: { label: string }[] }[] }
}
export interface Race {
  parentId?:string
  comparable?:boolean
  recoveryDisabled?:boolean
  application?:RaceApplication
  applicationDecisions?:(RaceApplication & {result:ApplicationFile;resolvedAt:number})[]
  format?: 2
  recipe?:RaceRecipe
  filters?:string
  id: string
  projectId: number
  project: string
  top: string
  head: string
  branch: string
  prompt: string
  created: number
  status: RaceStatus
  lanes: RaceLane[]
  winner?: number
  cleanupError?: string
  quotas?: RaceQuota[]
  ended?: number
  decidedAt?: number
}
export type RaceSummary = Pick<Race, 'id' | 'projectId' | 'project' | 'created' | 'status' | 'prompt'>
export function raceLive(status: RaceStatus) {
  return status === 'preparing' || status === 'running' || status === 'applying'
}

// Percentuais da conta medidos nos dois extremos da execução de um provedor.
export interface QuotaReading {
  percent: number
  at: number
  resetsAt: number
  kind: string
}
export interface QuotaWindow {
  before?: QuotaReading
  after?: QuotaReading
  delta?: number
  issue?: 'missing' | 'reset' | 'stale' | 'account'
}
export interface RaceQuota {
  engine: string
  session: QuotaWindow
  weekly: QuotaWindow
  overlap?: boolean
  finished?: boolean
}

export function laneTime(lane: RaceLane, now = Date.now()) {
  const base = lane.elapsedMs ?? (lane.started == null ? 0 : Math.max(0, (lane.ended ?? now) - lane.started))
  const turn = lane.turns?.at(-1)
  return base + (turn?.mode === 'resume' && turn.ended == null ? Math.max(0, now - turn.started) : 0)
}

// Versões anteriores confundiam o estouro do buffer do patch com falha da CLI.
// Só aceitar a árvore registrada pelo próprio servidor para a mesma base.
export function recoveryTree(race: Race, lane: RaceLane) {
  if (lane.status !== 'failed' || lane.error != null || lane.digest || !lane.archived) return
  const match = lane.archiveError?.match(/diff --binary --full-index .* ([a-f0-9]{40,64}) ([a-f0-9]{40,64}) -- falhou .*saída acima de 8388608 bytes$/)
  return match?.[1] === race.head ? match[2] : undefined
}

export interface RaceCheck {
  status:'pending'|'running'|'passed'|'failed'|'regression'|'preexisting'|'timeout'|'output'|'unavailable'|'cancelled'|'stale'|'skipped'|'inconclusive'|'limits'
  head?:string
  tree?:string
  digest?:string
  turns?:number
  durationMs:number
  output:string
  code?:number|null
  signal?:string|null
  independent:false
  changedReferences?:boolean
  truncated?:boolean
  outputHash?:string
  copyRemoved?:boolean
  reason?:'node'|'npm'|'limits'|'filters'|'busy'|'reference'|'isolation'|'dependencies'|'tree'|'cleanup'|'interrupted'
  previousStatus?:RaceCheck['status']
}

export interface RaceValidation {
  repeatOf?:string
  evidence?: import('./race-comparison.js').RaceEvidence
  id:string
  raceId:string
  recipe:RaceRecipe
  runtime:string
  started:number
  finished?:number
  control?:RaceCheck
  lanes:RaceCheck[]
}

export type ApplicationFile='base'|'solution'|'other'
export type ApplicationEvidence={
  id:string
  counts:Record<ApplicationFile,number>
  files:{path:string;state:ApplicationFile}[]
}

export function retryParticipant(lane:RaceLane,c?:Pick<RaceCheck,'turns'|'status'|'previousStatus'>){
  if(lane.shellOpen||!lane.sessionId)return false
  if(lane.status==='failed'||lane.status==='stopped')return true
  return lane.status==='completed' && !!c && (c.turns==null||c.turns===(lane.turns?.length??0)) &&
    ['failed','limits','regression','preexisting','timeout','output','inconclusive'].includes(
      c.status==='stale'?c.previousStatus??'':c.status)
}
