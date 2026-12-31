import { cacheReuse } from '../../../shared/usage-tokens.js'
import { incompleteInput } from './quality.js'
import type { CacheDrop } from '../../../shared/cache-health.js'

type Row = Omit<CacheDrop, 'folder' | 'before' | 'after'> & { cwd: string; flags?: number }

// Compare adjacent hours within one directory, engine and model. A change in
// task mix can lower reuse too, so never infer a cache eviction or dollar loss.
export function cacheDrops(rows: Row[], now: number): CacheDrop[] {
  const hours = new Map<string, Row>()
  const times = new Map<string, number>()
  const time = (hour: string) => {
    let ms = times.get(hour)
    if (ms === undefined) times.set(hour, ms = Date.parse(hour + ':00:00Z'))
    return ms
  }
  const key = (r: Row, ms: number) => ms + '/' + r.engine + '/' + r.cwd.length + '/' + r.cwd + r.model
  for (const row of rows) {
    if (!row.cwd || !row.model || !(time(row.hour) <= now)) continue
    const k = key(row, time(row.hour))
    const old = hours.get(k)
    if (!old) hours.set(k, { ...row })
    else {
      old.flags = (old.flags ?? 0) | (row.flags ?? 0)
      for (const field of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) old[field] += row[field]
    }
  }
  const pct = (r: Row) => {
    const total = r.input + r.cacheRead + r.cacheWrite
    const reuse = cacheReuse(r, !((r.flags ?? 0) & incompleteInput))
    return total >= 4096 && reuse !== null ? 100 * reuse : undefined
  }
  const drops: CacheDrop[] = []
  for (const r of hours.values()) {
    const prevHour = time(r.hour) - 3600000
    const previous = hours.get(key(r, prevHour))
    if (!previous) continue
    const before = pct(previous),
      after = pct(r)
    if (before == null || after == null || before - after < 25) continue
    const { hour, cwd, model, engine, input, cacheRead, cacheWrite, output } = r
    drops.push({
      hour,
      folder: cwd,
      model,
      engine,
      input,
      cacheRead,
      cacheWrite,
      output,
      before: Math.round(before),
      after: Math.round(after),
    })
  }
  return drops.sort((a, b) => b.hour.localeCompare(a.hour) || b.input - a.input).slice(0, 20)
}
