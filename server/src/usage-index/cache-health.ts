import type { CacheDrop } from '../../../shared/cache-health.js'

type Row = Omit<CacheDrop, 'folder' | 'before' | 'after'> & { cwd: string }

// Compare adjacent hours within one directory, engine and model. A change in
// task mix can lower reuse too, so never infer a cache eviction or dollar loss.
export function cacheDrops(rows: Row[], now: number): CacheDrop[] {
  const hours = new Map<string, Row>()
  const key = (r: Row, hour: string) => JSON.stringify([r.cwd, r.engine, r.model, hour])
  for (const row of rows) {
    if (!row.cwd || !row.model || !(Date.parse(row.hour + ':00:00Z') <= now)) continue
    const k = key(row, row.hour)
    const old = hours.get(k)
    if (!old) hours.set(k, { ...row })
    else for (const field of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) old[field] += row[field]
  }
  const pct = (r: Row) => {
    const total = r.input + r.cacheRead + r.cacheWrite
    return total >= 4096 ? (100 * r.cacheRead) / total : undefined
  }
  const drops: CacheDrop[] = []
  for (const r of hours.values()) {
    const prevHour = new Date(Date.parse(r.hour + ':00:00Z') - 3600000).toISOString().slice(0, 13)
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
