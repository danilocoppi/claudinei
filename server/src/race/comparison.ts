import { detectPasteCredentials } from '../../../shared/pasteCredentials.js'
import { laneTime, type Race, type RaceCheck, type RaceQuota, type RaceTurn, type RaceValidation } from '../../../shared/race.js'
import type { CheckSummary, RaceAttempt, RaceEvidence, RaceUsageSummary } from '../../../shared/race-comparison.js'

// O catálogo pode trazer nomes personalizados. Não exportar caminhos, comandos,
// identificadores da conta, textos do projeto nem mensagens das ferramentas.
function label(value?: string) {
  if (!value || !/^[a-zA-Z0-9_.-]{1,100}$/.test(value)) return ''
  const scan = detectPasteCredentials(value)
  return scan.partial || scan.ranges.length ? '' : value
}

function usage(value: Pick<RaceTurn, 'costUsd'|'tokens'|'priced'|'results'|'partialCost'>): RaceUsageSummary {
  const results = value.results ?? null
  const priced = results == null ? null : value.priced ?? 0
  const costUsd = value.costUsd != null && value.costUsd > 0 && Number.isFinite(value.costUsd) ? value.costUsd : null
  const coverage = costUsd == null || results == null ? 'unknown'
    : value.partialCost || priced !== results ? 'partial' : 'complete'
  return { results, priced, coverage, costUsd, tokens: value.tokens ?? null }
}

function account(q: RaceQuota): RaceQuota {
  function window(w: RaceQuota['session']) {
    function sample(s: typeof w.before) {
      return s && { kind: label(s.kind), percent: s.percent, at: s.at, resetsAt: s.resetsAt }
    }
    return { before: sample(w.before), after: sample(w.after), delta: w.delta, issue: w.issue }
  }
  return { engine: label(q.engine), finished: q.finished, overlap: q.overlap,
    session: window(q.session), weekly: window(q.weekly) }
}

export function evidence(r: Race, revisions: (i: number) => string[]): RaceEvidence {
  const now = Date.now()
  return {
    lanes: r.lanes.map((l,i) => ({
      ...usage(l), engine: label(l.engine), model: label(l.actualModel) || label(l.model), effort: label(l.effort),
      status: l.status, developmentMs: l.started == null && l.elapsedMs == null ? null : laneTime(l, now),
      head: l.head, tree: l.tree, digest: l.digest, revisions: revisions(i),
      turns: (l.turns ?? []).map(t => ({
        ...usage(t), retryOf:t.retryOf,retryId:t.retryId,mode: t.mode, status: t.status, digest: t.digest,
        durationMs: t.ended == null ? null : Math.max(0, t.ended - t.started),
        quota: t.quota && account(t.quota),
      })),
    })),
    quotas: (r.quotas ?? []).map(q => ({
      ...account(q), shared: r.lanes.filter(l => l.engine === q.engine).length > 1,
    })),
  }
}

function check(c: RaceCheck): CheckSummary {
  const {status, head, tree, digest, turns, durationMs, code, signal, changedReferences,
    truncated, outputHash, copyRemoved, reason, previousStatus} = c
  return { status, head, tree, digest, turns, durationMs, code, signal, changedReferences,
    truncated, outputHash, copyRemoved, reason, previousStatus, independent: false,
    exclusion: status !== 'passed' ? status : changedReferences ? 'references' : undefined }
}

export function attempt(v: RaceValidation): RaceAttempt {
  const {id, head, version, criterion, control, executable, args, prerequisites, limits} = v.recipe
  const {timeMs, bytes, memoryMiB, processes} = limits
  return {
    id: v.id, repeatOf:v.repeatOf, started: v.started, finished: v.finished, runtime: label(v.runtime), evidence: v.evidence,
    recipe: {id, head, version, criterion, control, executable, command: executable === 'node' ? 'node' : 'npm test',
      argumentCount: args.length, prerequisitesCount: prerequisites.length, limits: {timeMs, bytes, memoryMiB, processes}},
    control: v.control && check(v.control), lanes: v.lanes.map(check),
  }
}
