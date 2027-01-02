/** node --import tsx server/scripts/verify-usage-migration.ts [--2gb] • exige 499b9db. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import Database from 'better-sqlite3'
import { createUsageIndexStore } from '../src/usage-index/store.js'
import { createUsageIndexer } from '../src/usage-index/indexer.js'
import { buildUsageReport } from '../src/usage-index/report.js'

const root = resolve(import.meta.dirname, '../..')
const dir = mkdtempSync(join(tmpdir(), 'volta-uso-'))
const file = join(dir, 'index.db')
const dirs = { claudeProjectsDir: join(dir, 'c'), codexSessionsDir: join(dir, 'x'), log: () => {} }
const opts = { period: '7d' as const, now: new Date('2026-12-30T14:00Z'), tzOffsetMin: 0, projects: [] }
const current = { createUsageIndexStore, createUsageIndexer, buildUsageReport }
const project = join(dir, 'c/p')
const sub = join(project, 's/subagents')
const history = join(project, 's.jsonl')
const child = join(sub, 'a.jsonl')
const gone = join(project, 'gone.jsonl')
const large = process.argv.includes('--2gb')
let seq = 0
function line(side: boolean, padding = '') {
  return JSON.stringify({ type: 'assistant', isSidechain: side, timestamp: '2026-12-28T08:22:15Z', cwd: '/synthetic', sessionId: 's',
    message: { id: 'm' + ++seq, model: 'claude-opus-5-5', content: [{ type: 'text', text: padding }],
      usage: { input_tokens: 100, output_tokens: 30, cache_read_input_tokens: 1000, cache_creation_input_tokens: 40000,
        cache_creation: { ephemeral_5m_input_tokens: 20000, ephemeral_1h_input_tokens: 20000 } } } }) + '\n'
}
function open(version: typeof current) {
  const db = new Database(file)
  db.pragma('journal_mode=WAL')
  const store = version.createUsageIndexStore(db)
  const index = version.createUsageIndexer({ ...dirs, store })
  return { db, store, index, report: () => version.buildUsageReport(db, opts) }
}
function costs(r: ReturnType<typeof buildUsageReport>) {
  return (['total', 'main', 'sub', 'cold'] as const).map(k => Math.round(r.cost[k] * 100))
}

try {
  const input = execFileSync('git', ['archive', '499b9db', 'server/src/usage-index', 'server/package.json', 'shared', 'package.json'],
    { cwd: root, maxBuffer: 16 * 1024 * 1024 })
  execFileSync('tar', ['-xf', '-'], { cwd: dir, input })
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir')
  const legacy = Object.assign({}, ...await Promise.all(['store', 'indexer', 'report'].map(m =>
    import(join(dir, 'server/src/usage-index', m + '.ts'))))) as typeof current
  mkdirSync(sub, { recursive: true })
  appendFileSync(history, line(false) + line(false))
  appendFileSync(child, line(true))
  if (large) {
    const pad = 's'.repeat(16000)
    while (statSync(history).size < 2_000_000_000) appendFileSync(history, Array.from({ length: 64 }, () => line(false, pad)).join(''))
  }
  const old = open(legacy)
  await old.index.runPass()
  const before = old.report()
  assert(costs(before).every(n => n > 0))
  const oldOffset = old.store.file(history)!.offset
  old.db.close()
  const bytes = statSync(file).size
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  const start = performance.now()
  const next = open(current)
  const during = costs(next.report())
  console.log("Custos 499b9db e ao abrir", costs(before), during)
  if (!large) {
    let stopping: Promise<void> | undefined
    const small = createUsageIndexer({ ...dirs, store: next.store, sliceBytes: Math.round(oldOffset / 2),
      yieldNow: async () => {
        const offset = next.store.file(history)?.offset
        if (offset && offset < oldOffset) stopping = small.stop()
      } })
    await small.runPass()
    await stopping
    const partial = next.store.file(history)?.offset
    const mid = costs(next.report())
    next.db.close()
    const resumed = open(current)
    assert.equal(resumed.store.file(history)?.offset, partial)
    await resumed.index.runPass()
    const after = costs(resumed.report())
    appendFileSync(history, line(false))
    await resumed.index.runPass()
    assert.equal(resumed.report().totals.input, 400)
    resumed.db.close()
    appendFileSync(history, line(false))
    const back = open(legacy)
    assert.equal(back.store.file(history)?.offset, oldOffset)
    await back.index.runPass()
    assert.equal(back.report().totals.input, 500)
    back.db.close()
    appendFileSync(history, line(false))
    const again = open(current)
    await again.index.runPass()
    await again.index.runPass()
    assert.equal(again.report().totals.input, 600)
    again.db.close()
    assert(partial && partial < oldOffset)
    for (const snapshot of [during, mid, after]) assert.deepEqual(snapshot, costs(before))
    console.log('499b9db → nova com interrupção → 499b9db → nova OK. Centavos antes, durante e depois', after)
    const historySize = statSync(history).size
    for (const knownOrigin of [true, false]) {
      truncateSync(history, historySize)
      unlinkSync(file)
      appendFileSync(gone, line(false))
      const original = open(legacy)
      await original.index.runPass()
      if (!knownOrigin) {
        // Simula uma linha antiga que não distinguia o agente principal de um filho.
        const changed = original.db.prepare(`UPDATE usage_index_claude SET kind='unknown'
          WHERE file=(SELECT id FROM usage_index_files WHERE path=?)`).run(gone)
        assert.equal(changed.changes, 1)
      }
      const withGone = original.report().cost.total
      original.db.close()
      unlinkSync(gone)
      const recovered = open(current)
      appendFileSync(history, line(false))
      // Erro na descoberta de uma pasta. O relatório ainda deve apontar para a base antiga.
      const failed = createUsageIndexer({ ...dirs, store: recovered.store, codexSessionsDir: history })
      await failed.runPass()
      assert.equal(recovered.report().totals.input, 700)
      await recovered.index.runPass()
      await recovered.index.runPass()
      assert.equal(recovered.report().totals.input, 800)
      assert(Math.abs(recovered.report().cost.total - withGone - before.cost.sub) < 1e-10)
      const rows = recovered.report().normalized
      assert.equal(rows.reduce((n, r) => n + r.details.writeUnknown, 0), 20000)
      assert.equal(rows.find(r => r.origin === (knownOrigin ? 'main' : 'unknown'))?.details.writeUnknown, 20000)
      recovered.db.close()
      console.log('Arquivo ausente preservado uma vez OK, origem', knownOrigin ? 'conhecida' : 'desconhecida')
    }
  } else {
    await next.index.runPass()
    const elapsed = performance.now() - start
    await new Promise(r => setTimeout(r, 5))
    delay.disable()
    assert.deepEqual(costs(next.report()), costs(before))
    next.db.close()
    console.log({ jsonl: statSync(history).size + statSync(child).size, requests: seq, bytes, extra: statSync(file).size - bytes,
      firstPassMs: Math.round(elapsed), p99Ms: delay.percentile(99) / 1e6, maxMs: delay.max / 1e6 })
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
