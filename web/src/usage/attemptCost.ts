import type { RaceLane } from '../../../shared/race'

type Attempt = { id: number | string; tokens?: number | null; costUsd?: number; partialCost?: boolean }

export function attemptCost(rows: Attempt[]) {
  const unique = new Map(rows.map(row => [row.id, row]))
  let measured = 0, priced = 0, tokens = 0, usd = 0
  for (const row of unique.values()) {
    if (row.tokens != null && Number.isSafeInteger(row.tokens) && row.tokens >= 0) {
      tokens += row.tokens
      measured++
    }
    if (row.costUsd != null && Number.isFinite(row.costUsd) && row.costUsd >= 0) {
      usd += row.costUsd
      if (!row.partialCost) priced++
    }
  }
  return { parts: unique.size, measured, priced, tokens: measured ? tokens : null, usd: priced || usd ? usd : null }
}

// runLane acumula as retomadas em lane e em turn. Só o teste é independente.
export function raceCost(lanes: RaceLane[]) {
  return attemptCost(lanes.flatMap((lane, index) => [
    { id: String(index), ...lane },
    ...(lane.turns ?? []).flatMap((turn, i) => turn.mode === 'test' ? [{ id: index + '/' + i, ...turn }] : []),
  ]))
}
