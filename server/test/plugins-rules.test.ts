import { describe, it, expect, beforeEach } from 'vitest'
import { openDb, type Db } from '../src/db.js'
import { createUsageIndexStore } from '../src/usage-index/store.js'
import { classifyPlugin, projectPluginUsage, KEEP_MODEL_SESSIONS, MIN_PROJECT_SESSIONS, WINDOW_DAYS } from '../src/plugins/rules.js'
import type { PluginInfo } from '../src/plugins/catalog.js'

const plugin = (o: Partial<PluginInfo> = {}): PluginInfo => ({
  id: 'p@m', name: 'p', marketplace: 'm', builtin: false, enabledInProject: true, description: '',
  skills: [{ name: 's', description: '' }], agents: [], commands: [], mcpServers: [], hooks: [], missing: false, ...o,
})
const use = (o: Partial<{ userUses: number; modelUses: number; modelSessions: number }> = {}) =>
  ({ userUses: 0, modelUses: 0, modelSessions: 0, lastAt: null, ...o })

describe('constantes', () => {
  it('valores da decisão', () => {
    expect([WINDOW_DAYS, KEEP_MODEL_SESSIONS, MIN_PROJECT_SESSIONS]).toEqual([90, 3, 5])
  })
})

describe('classifyPlugin', () => {
  it('desligado no global: rótulo próprio, sem regra de uso (nem a do índice pendente)', () => {
    expect(classifyPlugin(plugin({ enabledGlobally: false }), use({ userUses: 5 }), 10, true)).toBe('globally_off')
    expect(classifyPlugin(plugin({ enabledGlobally: false }), undefined, 10, false)).toBe('globally_off')
    expect(classifyPlugin(plugin({ enabledGlobally: false, skills: [], hooks: ['Stop'] }), undefined, 10, true)).toBe('globally_off')
    // Protegido continua protegido.
    expect(classifyPlugin(plugin({ enabledGlobally: false, builtin: true }), undefined, 10, true)).toBe('protected')
    // Análise antiga, sem o campo: era só dos ligados no global.
    expect(classifyPlugin(plugin(), undefined, 5, true)).toBe('disable')
  })
  it('embutido e you-should-know são protegidos', () => {
    expect(classifyPlugin(plugin({ builtin: true }), undefined, 10, true)).toBe('protected')
    expect(classifyPlugin(plugin({ name: 'cc-plugin-you-should-know' }), undefined, 10, true)).toBe('protected')
  })
  it('backfill incompleto → pending', () => {
    expect(classifyPlugin(plugin(), use({ userUses: 5 }), 10, false)).toBe('pending')
  })
  it('só hooks → unmeasurable', () => {
    expect(classifyPlugin(plugin({ skills: [], hooks: ['Stop'] }), undefined, 10, true)).toBe('unmeasurable')
  })
  it('uso da pessoa ou do modelo em 3+ sessões → keep; 1–2 sessões → sporadic', () => {
    expect(classifyPlugin(plugin(), use({ userUses: 1 }), 10, true)).toBe('keep')
    expect(classifyPlugin(plugin(), use({ modelUses: 9, modelSessions: 3 }), 10, true)).toBe('keep')
    expect(classifyPlugin(plugin(), use({ modelUses: 9, modelSessions: 2 }), 10, true)).toBe('sporadic')
  })
  it('sem uso: disable com 5+ sessões no projeto, little_history com menos', () => {
    expect(classifyPlugin(plugin(), undefined, 5, true)).toBe('disable')
    expect(classifyPlugin(plugin(), use(), 4, true)).toBe('little_history')
  })
})

describe('projectPluginUsage', () => {
  let db: Db
  const now = new Date('2026-12-07T12:00:00Z')
  const projects = [{ id: 1, name: 'proj', path: '/a/proj' }, { id: 2, name: 'sub', path: '/a/proj/sub' }]
  beforeEach(() => {
    db = openDb(':memory:')
    createUsageIndexStore(db)
    const file = db.prepare("INSERT INTO usage_index_files (path, engine, size, mtime_ms, offset) VALUES (?, 'claude', 0, 0, 0) RETURNING id")
    const ids = ['/h/s1.jsonl', '/h/s2.jsonl', '/h/s1/subagents/a.jsonl', '/h/old.jsonl'].map((p) => (file.get(p) as { id: number }).id)
    const plug = db.prepare('INSERT INTO usage_index_plugins (file, day, cwd, session, plugin, origin, uses, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    plug.run(ids[0], '2026-12-01', '/a/proj', 's1', 'superpowers', 'model', 2, '2026-12-01T10:00:00.000Z')
    plug.run(ids[2], '2026-12-01', '/a/proj', 's1', 'superpowers', 'model', 1, '2026-12-01T11:00:00.000Z')
    plug.run(ids[1], '2026-12-02', '/a/proj/x', 's2', 'superpowers', 'model', 1, '2026-12-02T09:00:00.000Z')
    plug.run(ids[1], '2026-12-02', '/a/proj', 's2', 'code-review', 'user', 1, '2026-12-02T09:30:00.000Z')
    plug.run(ids[1], '2026-12-02', '/a/proj/sub', 's2', 'grill', 'model', 4, '2026-12-02T09:00:00.000Z')
    plug.run(ids[3], '2026-08-01', '/a/proj', 's9', 'taste-skill', 'model', 3, '2026-08-01T09:00:00.000Z')
    const hour = db.prepare("INSERT INTO usage_index_hourly (file, hour, engine, model, cwd, input) VALUES (?, ?, 'claude', 'm', ?, 1)")
    hour.run(ids[0], '2026-12-01T10', '/a/proj')
    hour.run(ids[1], '2026-12-02T09', '/a/proj/x')
    hour.run(ids[2], '2026-12-01T11', '/a/proj')
    hour.run(ids[3], '2026-08-01T09', '/a/proj')
  })

  it('soma por plugin, sessões distintas, só na janela e só das pastas do projeto', () => {
    const r = projectPluginUsage(db, projects[0], projects, now)
    expect(r.sessions).toBe(2) // s1 e s2; o subagente não é sessão nova; o de agosto está fora
    expect(r.byPlugin.superpowers).toEqual({ userUses: 0, modelUses: 4, modelSessions: 2, lastAt: '2026-12-02T09:00:00.000Z' })
    expect(r.byPlugin['code-review']).toEqual({ userUses: 1, modelUses: 0, modelSessions: 0, lastAt: '2026-12-02T09:30:00.000Z' })
    expect(r.byPlugin.grill).toBeUndefined() // é do projeto sub
    expect(r.byPlugin['taste-skill']).toBeUndefined() // fora dos 90 dias
  })
})
