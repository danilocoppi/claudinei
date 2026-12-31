import type { LaneStatus, RaceCheck, RaceMode, RaceQuota, RaceRecipe, RaceStatus } from './race.js'

export interface RaceUsageSummary {
  tokens: number | null
  costUsd: number | null
  coverage: 'complete' | 'partial' | 'unknown'
  results: number | null
  priced: number | null
}

export interface RaceEvidence {
  // A ordem das raias é imutável. Retomadas já estão incluídas na raia, testes não.
  lanes: (RaceUsageSummary & {
    engine: string
    model: string
    effort: string
    status: LaneStatus
    developmentMs: number | null
    head?: string
    tree?: string
    digest?: string
    revisions: string[]
    turns: (RaceUsageSummary & {
      retryOf?:string
      retryId?:string
      mode: RaceMode
      status: LaneStatus
      durationMs: number | null
      digest?: string
      quota?: RaceQuota
    })[]
  })[]
  quotas: (RaceQuota & {shared: boolean})[]
}

export type CheckSummary = Omit<RaceCheck, 'output'> & {
  exclusion?: RaceCheck['status'] | 'references'
}

export interface RaceAttempt {
  repeatOf?:string
  id: string
  started: number
  finished?: number
  runtime: string
  recipe: Pick<RaceRecipe, 'id'|'head'|'version'|'criterion'|'control'|'limits'|'executable'> & {
    argumentCount: number
    prerequisitesCount: number
    command: 'npm test' | 'node'
  }
  evidence?: RaceEvidence
  lanes: CheckSummary[]
  control?: CheckSummary
}

export interface RaceComparison extends RaceEvidence {
  actionsDisabled?:boolean
  validationDisabled?:boolean
  retryChanges?:Record<number,string>
  parentId?:string
  comparable?:boolean
  version: 2
  id: string
  head: string
  created: number
  status: RaceStatus
  winner?: number
  decidedAt?: number
  attempts: RaceAttempt[]
  limit: number
  exclusion?: 'manual' | 'notRun'
}
