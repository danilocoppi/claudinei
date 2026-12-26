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
export type RaceMode = 'resume' | 'test'
export interface RaceTurn {
  dictated?: true
  mode: RaceMode
  prompt: string
  started: number
  ended?: number
  tokens?: number
  costUsd?: number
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
