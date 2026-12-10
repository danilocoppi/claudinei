import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createUsageIndexStore, INDEX_EXTRAS_VERSION, type UsageIndexStore } from '../src/usage-index/store.js'
import { createUsageIndexer } from '../src/usage-index/indexer.js'
import { readClaudePluginUses } from '../src/usage-index/readers.js'

// Históricos falsos; o texto é fictício.
const TS = '2026-12-01T10:00:00.000Z'
const assistant = (id: string, tools: Array<Record<string, unknown>>, o: { cwd?: string; ts?: string; input?: number } = {}): string =>
  JSON.stringify({
    cwd: o.cwd ?? '/p/a', sessionId: 's1', timestamp: o.ts ?? TS, type: 'assistant', requestId: `req_${id}`,
    message: {
      id, model: 'claude-opus-5-5', role: 'assistant',
      content: tools.map((t) => ({ type: 'tool_use', ...t })),
      usage: { input_tokens: o.input ?? 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  })
const userCmd = (uuid: string, cmd: string, o: { cwd?: string; ts?: string } = {}): string =>
  JSON.stringify({
    cwd: o.cwd ?? '/p/a', sessionId: 's1', timestamp: o.ts ?? TS, type: 'user', uuid,
    message: { role: 'user', content: `<command-message>x</command-message>\n<command-name>${cmd}</command-name>` },
  })

describe('readClaudePluginUses', () => {
  it('Skill com plugin:skill conta como uso do modelo', () => {
    const uses = readClaudePluginUses(assistant('m1', [{ name: 'Skill', id: 't1', input: { skill: 'superpowers:brainstorming' } }]))
    expect(uses).toEqual([{ key: 'tool:t1', day: '2026-12-01', at: TS, cwd: '/p/a', session: 's1', plugin: 'superpowers', origin: 'model' }])
  })
  it('Agent com subagent_type de plugin conta; agente embutido não', () => {
    expect(readClaudePluginUses(assistant('m1', [{ name: 'Agent', id: 't2', input: { subagent_type: 'grill:recon' } }]))[0]?.plugin).toBe('grill')
    expect(readClaudePluginUses(assistant('m1', [{ name: 'Agent', id: 't2', input: { subagent_type: 'Explore' } }]))).toEqual([])
  })
  it('MCP trazido por plugin conta pelo nome do plugin', () => {
    expect(readClaudePluginUses(assistant('m1', [{ name: 'mcp__plugin_context7_context7__query-docs', id: 't3', input: {} }]))[0]?.plugin).toBe('context7')
  })
  it('skill sem plugin e ferramentas comuns não contam', () => {
    expect(readClaudePluginUses(assistant('m1', [{ name: 'Skill', id: 't4', input: { skill: 'run' } }, { name: 'Read', id: 't5', input: {} }]))).toEqual([])
  })
  it('comando de plugin digitado conta como uso da pessoa; comando embutido não', () => {
    expect(readClaudePluginUses(userCmd('u1', '/code-review:code-review'))).toEqual([
      { key: 'cmd:u1:code-review', day: '2026-12-01', at: TS, cwd: '/p/a', session: 's1', plugin: 'code-review', origin: 'user' },
    ])
    expect(readClaudePluginUses(userCmd('u2', '/compact'))).toEqual([])
  })
  it('duas chamadas na mesma linha dão dois usos; linha inválida dá nada', () => {
    expect(readClaudePluginUses(assistant('m1', [
      { name: 'Skill', id: 'a', input: { skill: 'superpowers:x' } }, { name: 'Skill', id: 'b', input: { skill: 'superpowers:y' } },
    ]))).toHaveLength(2)
    expect(readClaudePluginUses('{lixo')).toEqual([])
  })
})

describe('indexador: usos de plugin', () => {
  let dir: string, claudeDir: string, db: Db, store: UsageIndexStore
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'usage-plugins-'))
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
  const rows = () => db.prepare('SELECT plugin, origin, SUM(uses) AS uses, MAX(last_at) AS last FROM usage_index_plugins GROUP BY plugin, origin ORDER BY plugin, origin').all()
  const tokens = () => (db.prepare('SELECT SUM(input) AS n FROM usage_index_hourly').get() as { n: number }).n

  const LINES = [
    assistant('m1', [{ name: 'Skill', id: 't1', input: { skill: 'superpowers:a' } }]),
    assistant('m2', [{ name: 'Skill', id: 't2', input: { skill: 'superpowers:b' } }], { ts: '2026-12-01T11:00:00.000Z' }),
    userCmd('u1', '/code-review:code-review'),
  ]

  it('passada nova grava usos por origem com o último horário', async () => {
    write(join(claudeDir, 'p-a', 's1.jsonl'), LINES)
    await indexer().runPass()
    expect(rows()).toEqual([
      { plugin: 'code-review', origin: 'user', uses: 1, last: TS },
      { plugin: 'superpowers', origin: 'model', uses: 2, last: '2026-12-01T11:00:00.000Z' },
    ])
  })

  it('backfill: arquivo indexado antes dos plugins ganha os usos sem dobrar os tokens', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), LINES)
    await indexer().runPass()
    const antes = tokens()
    // Simula o estado de antes desta versão: sem usos de plugin e com plugin_v 0.
    db.prepare('DELETE FROM usage_index_plugins').run()
    db.prepare('UPDATE usage_index_files SET plugin_v = 0 WHERE path = ?').run(f)
    for (const k of ['tool:t1', 'tool:t2', 'cmd:u1:code-review']) store.forgetPluginKey(k)
    expect(indexer().status().pluginBackfill).toEqual({ done: 0, total: 1 })
    const ix = indexer()
    await ix.runPass()
    expect(tokens()).toBe(antes)
    expect(rows()).toHaveLength(2)
    expect(ix.status().pluginBackfill).toEqual({ done: 1, total: 1 })
    expect((db.prepare('SELECT plugin_v FROM usage_index_files WHERE path = ?').get(f) as { plugin_v: number }).plugin_v).toBe(INDEX_EXTRAS_VERSION)
  })

  it('passada fatiada e retomada conta o mesmo que uma passada única', async () => {
    const many = Array.from({ length: 40 }, (_, i) => assistant(`m${i}`, [{ name: 'Skill', id: `t${i}`, input: { skill: 'superpowers:a' } }]))
    write(join(claudeDir, 'p-a', 's1.jsonl'), many)
    const ix = indexer({ sliceBytes: 500 })
    await ix.runPass()
    await ix.runPass()
    expect(rows()).toEqual([{ plugin: 'superpowers', origin: 'model', uses: 40, last: TS }])
  })

  it('crescimento do arquivo soma só o que é novo', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), LINES)
    await indexer().runPass()
    appendFileSync(f, assistant('m9', [{ name: 'Skill', id: 't9', input: { skill: 'superpowers:c' } }]) + '\n')
    await indexer().runPass()
    expect(rows()).toContainEqual({ plugin: 'superpowers', origin: 'model', uses: 3, last: '2026-12-01T11:00:00.000Z' })
  })

  it('arquivo indexado que sumiu do disco não trava o backfill', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), LINES)
    write(join(claudeDir, 'p-a', 's2.jsonl'), [assistant('m7', [], { input: 4 })])
    await indexer().runPass()
    db.prepare('UPDATE usage_index_files SET plugin_v = 0').run()
    rmSync(f)
    const ix = indexer()
    await ix.runPass()
    expect(ix.status().pluginBackfill).toEqual({ done: 2, total: 2 })
    // os tokens do arquivo sumido continuam na página Uso
    expect(tokens()).toBe(10 + 10 + 4)
  })

  it('arquivo reescrito apaga os usos de plugin que vieram dele', async () => {
    const f = write(join(claudeDir, 'p-a', 's1.jsonl'), LINES)
    await indexer().runPass()
    write(f, [assistant('m5', [], { input: 3 })])
    await indexer().runPass()
    expect(rows()).toEqual([])
  })
})
