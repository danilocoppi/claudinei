import { it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.js'
import { createReportReader } from '../src/usage-index/report-reader.js'
import { buildUsageReport } from '../src/usage-index/report.js'
import { createUsageIndexStore } from '../src/usage-index/store.js'

it('reutiliza consultas, isola período e fuso, invalida com índice, relógio e projetos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-reader-'))
  const db = openDb(join(dir, 'db'))
  const store = createUsageIndexStore(db)
  const reader = createReportReader(db)
  const now = new Date('2026-12-23T12:00:00Z')
  const read = () => reader.read('90d', 180, now)
  try {
    const initial = read()
    expect(read()).toBe(initial)
    expect((await initial).totals.spent).toBe(0)
    store.commitSlice({ path: '/f', size: 1, mtimeMs: 1, offset: 1, engine: 'codex', parser: null }, [
      { row: { hour: '2026-12-23T11', cwd: dir, model: 'm', engine: 'codex', input: 5, output: 7, reasoning: 1, cacheRead: 1, cacheWrite: 0 } },
    ])
    const current = read()
    expect((await current).totals.spent).toBe(12)
    expect(await current).toEqual(buildUsageReport(db, { period: '90d', tzOffsetMin: 180, now, projects: [] }))
    expect(read()).toBe(current)
    expect(await reader.read('30d', 180, now)).toMatchObject({ period: '30d' })
    expect(await reader.read('90d', 0, now)).toEqual(buildUsageReport(db, { period: '90d', tzOffsetMin: 0, now, projects: [] }))
    expect(reader.read('90d', 180, new Date(+now + 3600000))).not.toBe(current)
    db.prepare('INSERT INTO projects (name,path) VALUES (?,?)').run('P', dir)
    expect((await read()).terminals[0].names).toEqual(['P'])
    store.resetFile('/f')
    expect((await read()).totals.spent).toBe(0)
  } finally {
    reader.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
