// node scripts/mascot-bench/summary.mjs <file.jsonl> ... > medians.csv
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const metrics = [
  'cpu',
  'mainMs',
  'pssMiB',
  'heapMiB',
  'initMs',
  'raf',
  'p95',
  'max',
  'slow',
  'long',
  'minLive',
  'maxLive',
  'drawHz',
]
const groups = new Map()
for (const file of process.argv.slice(2)) {
  for (const line of (await readFile(file, 'utf8')).trim().split('\n')) {
    const row = JSON.parse(line)
    const key = [row.mode, row.gpu, row.count, row.engine].join(',')
    const group = groups.get(key) ?? []
    assert(!group.some((r) => r.round === row.round), 'Duplicate round for ' + key)
    assert(
      metrics.every((k) => Number.isFinite(row[k])),
      'Invalid value for ' + key,
    )
    assert(row.gpu === 'on' ? row.gpu_compositing === 'enabled' : row.gpu_compositing === 'disabled_software')
    if (row.mode !== 'grid') assert(row.verifiedDeltas > 0)
    group.push(row)
    groups.set(key, group)
  }
}
function median(numbers) {
  numbers.sort((a, b) => a - b)
  const mid = Math.floor(numbers.length / 2)
  return numbers.length % 2 ? numbers[mid] : (numbers[mid - 1] + numbers[mid]) / 2
}
console.log(['mode', 'gpu', 'count', 'engine', 'samples', ...metrics, 'cpuLow', 'cpuHigh'].join(','))
for (const [key, rows] of groups) {
  const cpu = rows.map((r) => r.cpu)
  const values = metrics.map((k) => median(rows.map((r) => r[k])))
  // The as-built faces mounted before the instrumented section.
  if (['current','integrated'].includes(rows[0].engine)) values[metrics.indexOf('initMs')] = null
  console.log(
    [key, rows.length, ...[...values, Math.min(...cpu), Math.max(...cpu)].map((x) => x?.toFixed(2))].join(','),
  )
}
