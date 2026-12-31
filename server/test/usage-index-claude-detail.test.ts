import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createUsageIndexStore, INDEX_EXTRAS_VERSION, usageKeyHash, type UsageIndexStore } from '../src/usage-index/store.js'
import { createUsageIndexer } from '../src/usage-index/indexer.js'

// Históricos falsos; o texto é fictício.
const line = (id: string, u: { cw?: number; cr?: number; w1h?: number; w5m?: number; split?: boolean; input?: number; output?: number }, ts = '2026-12-01T10:00:00.000Z'): string =>
  JSON.stringify({
    isSidechain: false, cwd: '/p/a', sessionId: 's1', timestamp: ts, type: 'assistant', requestId: `req_${id}`,
    message: {
      id, model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text: 'x' }],
      usage: {
        input_tokens: u.input ?? 1, output_tokens: u.output ?? 2, cache_read_input_tokens: u.cr ?? 0, cache_creation_input_tokens: u.cw ?? 0,
        ...(u.split === false ? {} : { cache_creation: { ephemeral_1h_input_tokens: u.w1h ?? (u.cw ?? 0), ephemeral_5m_input_tokens: u.w5m ?? 0 } }),
      },
    },
  })

let dir: string, claudeDir: string, db: Db, store: UsageIndexStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'usage-claude-detail-'))
  claudeDir = join(dir, 'claude', 'projects')
  db = openDb(':memory:')
  store = createUsageIndexStore(db)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const write = (path: string, lines: string[]): string => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, lines.map((l) => l + '\n').join(''))
  return path
}
const indexer = (o: { sliceBytes?: number } = {}) =>
  createUsageIndexer({ store, claudeProjectsDir: claudeDir, codexSessionsDir: join(dir, 'codex'), sliceBytes: o.sliceBytes, log: () => {} })
const rows = () => db.prepare(`SELECT kind, cold, SUM(input) i, SUM(output) o, SUM(cache_read) cr, SUM(write_5m) w5, SUM(write_1h) w1
  FROM usage_v2_claude GROUP BY kind, cold ORDER BY kind, cold`).all()

const THREE = [
  line('m1', { cw: 40_000 }), // primeiro do arquivo: não é frio
  line('m2', { cw: 50_000, cr: 10_000 }, '2026-12-01T12:00:00.000Z'), // frio
  line('m3', { cw: 1_000, cr: 60_000 }, '2026-12-01T12:01:00.000Z'),
]

describe('índice: detalhe do Claude', () => {
  it('sessão principal: só o 2º pedido é frio; gravação 1 h separada', async () => {
    write(join(claudeDir, 'p-a', 's1.jsonl'), THREE)
    await indexer().runPass()
    expect(rows()).toEqual([
      { kind: 'main', cold: 0, i: 2, o: 4, cr: 60_000, w5: 0, w1: 41_000 },
      { kind: 'main', cold: 1, i: 1, o: 2, cr: 10_000, w5: 0, w1: 50_000 },
    ])
  })

  it('subagente: tipo sub e nunca frio', async () => {
    write(join(claudeDir, 'p-a', 's1', 'subagents', 'a.jsonl'), THREE.map(l => JSON.stringify({ ...JSON.parse(l), isSidechain: true })))
    await indexer().runPass()
    expect(rows()).toEqual([{ kind: 'sub', cold: 0, i: 3, o: 6, cr: 70_000, w5: 0, w1: 91_000 }])
  })

  it('sem a divisão do cache_creation, a gravação tem validade desconhecida', async () => {
    write(join(claudeDir, 'p-a', 's1.jsonl'), [line('m1', { cw: 500, split: false })])
    await indexer().runPass()
    expect(rows()).toEqual([{ kind: 'main', cold: 0, i: 1, o: 2, cr: 0, w5: 0, w1: 0 }])
    expect(db.prepare('SELECT write_unknown FROM usage_v2_claude').pluck().get()).toBe(500)
  })

  it('arquivo que cresce: o pedido novo não é o primeiro do arquivo', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), [line('m1', { cw: 100 })])
    await indexer().runPass()
    appendFileSync(f, line('m2', { cw: 50_000 }, '2026-12-01T14:00:00.000Z') + '\n')
    await indexer().runPass()
    expect(rows()).toEqual([
      { kind: 'main', cold: 0, i: 1, o: 2, cr: 0, w5: 0, w1: 100 },
      { kind: 'main', cold: 1, i: 1, o: 2, cr: 0, w5: 0, w1: 50_000 },
    ])
  })

  it('releitura (plugin_v antigo) preenche a tabela sem dobrar tokens nem usos de plugin', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), THREE)
    await indexer().runPass()
    const tokens = (db.prepare('SELECT SUM(input) n FROM usage_v2_hourly').get() as { n: number }).n
    const plugins = db.prepare('SELECT COUNT(*) n FROM usage_v2_plugins').get()
    const antes = rows()
    // Estado de antes desta versão: sem o detalhe (nem as chaves dele) e com plugin_v 1.
    db.prepare('DELETE FROM usage_v2_claude').run()
    for (const k of ['m1:req_m1', 'm2:req_m2', 'm3:req_m3']) db.prepare('DELETE FROM usage_v2_keys WHERE key = ?').run(usageKeyHash(`claude:${k}`))
    db.prepare('UPDATE usage_v2_files SET plugin_v = 1 WHERE path = ?').run(f)
    await indexer().runPass()
    expect(rows()).toEqual(antes)
    expect((db.prepare('SELECT SUM(input) n FROM usage_v2_hourly').get() as { n: number }).n).toBe(tokens)
    expect(db.prepare('SELECT COUNT(*) n FROM usage_v2_plugins').get()).toEqual(plugins)
    expect((db.prepare('SELECT plugin_v v FROM usage_v2_files WHERE path = ?').get(f) as { v: number }).v).toBe(INDEX_EXTRAS_VERSION)
    expect(tokens).toBeGreaterThan(0)
  })

  it('passada fatiada conta o mesmo que a única', async () => {
    const many = Array.from({ length: 30 }, (_, i) => line(`m${i}`, { cw: i === 0 ? 100 : 40_000 }, `2026-12-01T1${i % 10}:00:00.000Z`))
    write(join(claudeDir, 'p-a', 's1.jsonl'), many)
    const ix = indexer({ sliceBytes: 400 })
    await ix.runPass()
    await ix.runPass()
    expect(rows()).toEqual([
      { kind: 'main', cold: 0, i: 1, o: 2, cr: 0, w5: 0, w1: 100 },
      { kind: 'main', cold: 1, i: 29, o: 58, cr: 0, w5: 0, w1: 29 * 40_000 },
    ])
  })

  it('status: claudeDetail chega a n/n; plugins contam como prontos com plugin_v 1', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), THREE)
    const ix = indexer()
    await ix.runPass()
    expect(ix.status().claudeDetail).toEqual({ done: 1, total: 1 })
    db.prepare('UPDATE usage_v2_files SET plugin_v = 1 WHERE path = ?').run(f)
    expect(store.claudeDetailProgress()).toEqual({ done: 0, total: 1 })
    expect(store.pluginBackfill()).toEqual({ done: 1, total: 1 })
  })

  it('erro passageiro de leitura não fecha a releitura do arquivo (só sumido do disco fecha)', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), THREE)
    await indexer().runPass()
    db.prepare('DELETE FROM usage_v2_claude').run()
    for (const k of ['m1:req_m1', 'm2:req_m2', 'm3:req_m3']) db.prepare('DELETE FROM usage_v2_keys WHERE key = ?').run(usageKeyHash(`claude:${k}`))
    db.prepare('UPDATE usage_v2_files SET plugin_v = 1 WHERE path = ?').run(f)
    chmodSync(f, 0o000) // EACCES nesta passada
    try {
      await indexer().runPass()
    } finally {
      chmodSync(f, 0o644)
    }
    expect((db.prepare('SELECT plugin_v v FROM usage_v2_files WHERE path = ?').get(f) as { v: number }).v).toBe(1)
    await indexer().runPass()
    expect(rows()).toHaveLength(2)
  })
})

