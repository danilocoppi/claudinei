import { effortsForModel, type ModelCatalog, type PermissionMode } from './engine-options.js'

export const MAX_RACERS = 4
export const MAX_RACE_PROMPT = 16000
export interface Racer {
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
export interface RaceAnswer {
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
}
export interface RaceLane extends Racer {
  /** Modo no início da corrida. Ausente em históricos antigos e motores sem seletor. */
  permissionMode?: PermissionMode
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
  files?: number
  added?: number
  removed?: number
  digest?: string
  permission?: { requestId: string; tool: string; detail: string }
  question?: { toolUseId: string; questions: { question: string; options: { label: string }[] }[] }
}
export interface Race {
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
