import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { engineUses, isOffline } from '../src/delegate/offline.js'

const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url))
const waitFor = (cond: () => boolean) => expect.poll(cond, { timeout: 5000, interval: 10 }).toBe(true)
const all = () => true

let db: Db
let projects: ReturnType<typeof createProjectsService>
let b: number
let seq = 0

/** Sessão gravada direto na tabela: só as datas (e o status) importam aqui. */
function session(projectId: number, engine: string, ended: string | null, updated: string, status = 'stopped'): void {
  db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, turn_ended_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(`s${++seq}`, projectId, engine, status, ended, updated)
}

const terminal = (name: string, engines: string[]): Project =>
  projects.create({ name, path: mkdtempSync(join(tmpdir(), 'off-')), engines })

beforeEach(() => {
  db = openDb(':memory:')
  projects = createProjectsService(db)
  b = terminal('B', ['claude', 'codex']).id
})

describe('engineUses', () => {
  it('sugere o motor do turn_ended_at mais recente, e não o da updated_at', () => {
    session(b, 'claude', '2026-12-01 10:00:00', '2026-12-22 10:00:00')
    session(b, 'codex', '2026-12-19 10:00:00', '2026-12-19 10:00:00')
    expect(engineUses(db, b, all)).toEqual({
      engines: [{ id: 'claude', lastUsedAt: '2026-12-01 10:00:00' }, { id: 'codex', lastUsedAt: '2026-12-19 10:00:00' }],
      suggested: 'codex', used: true,
    })
  })

  it('lastUsedAt é o turno mais recente entre as sessões do motor, só deste terminal', () => {
    const outro = terminal('C', ['claude', 'codex']).id
    session(b, 'claude', '2026-12-10 10:00:00', '2026-12-10 10:00:00')
    session(b, 'claude', '2026-12-03 10:00:00', '2026-12-20 10:00:00')
    session(b, 'claude', null, '2026-12-21 10:00:00')
    session(outro, 'codex', '2026-12-22 10:00:00', '2026-12-22 10:00:00')
    expect(engineUses(db, b, all)).toEqual({
      engines: [{ id: 'claude', lastUsedAt: '2026-12-10 10:00:00' }, { id: 'codex', lastUsedAt: null }],
      suggested: 'claude', used: true,
    })
  })

  it('sessão sem turno fechado só vale quando não há outra', () => {
    session(b, 'claude', null, '2026-12-22 10:00:00')
    expect(engineUses(db, b, all)).toMatchObject({
      engines: [{ id: 'claude', lastUsedAt: null }, { id: 'codex', lastUsedAt: null }], suggested: 'claude', used: true,
    })
    session(b, 'codex', '2026-12-01 10:00:00', '2026-12-01 10:00:00')
    expect(engineUses(db, b, all)).toMatchObject({ suggested: 'codex', used: true })
  })

  it('só sessões sem turno fechado: vale a updated_at mais recente', () => {
    session(b, 'claude', null, '2026-12-20 10:00:00')
    session(b, 'codex', null, '2026-12-21 10:00:00')
    expect(engineUses(db, b, all)).toMatchObject({ suggested: 'codex', used: true })
  })

  it('ignora motor fora da lista do terminal ou não instalado', () => {
    session(b, 'claude', '2026-12-01 10:00:00', '2026-12-01 10:00:00')
    session(b, 'codex', '2026-12-19 10:00:00', '2026-12-19 10:00:00')
    session(b, 'kimi', '2026-12-22 10:00:00', '2026-12-22 10:00:00')
    expect(engineUses(db, b, all).suggested).toBe('codex')
    expect(engineUses(db, b, (id) => id !== 'codex')).toEqual({
      engines: [{ id: 'claude', lastUsedAt: '2026-12-01 10:00:00' }], suggested: 'claude', used: true,
    })
  })

  it('sem sessão: o primeiro instalado da lista, used=false; nada instalado: suggested null, engines []', () => {
    expect(engineUses(db, b, all)).toMatchObject({ suggested: 'claude', used: false })
    expect(engineUses(db, b, (id) => id === 'codex')).toEqual({
      engines: [{ id: 'codex', lastUsedAt: null }], suggested: 'codex', used: false,
    })
    session(b, 'claude', '2026-12-01 10:00:00', '2026-12-01 10:00:00')
    expect(engineUses(db, b, () => false)).toEqual({ engines: [], suggested: null, used: false })
  })

  it('installed padrão: motor que esta versão não conhece não derruba nem entra', () => {
    const x = terminal('X', ['motor-do-futuro']).id
    expect(engineUses(db, x)).toEqual({ engines: [], suggested: null, used: false })
  })
})

describe('isOffline', () => {
  let codex: CodexSession
  let mgr: ReturnType<typeof createSessionManager>

  beforeEach(() => {
    mgr = createSessionManager({
      db, broadcast: () => {},
      sessionFactory: (opts) => (codex = new CodexSession({ ...opts, binOverride: process.execPath, extraArgsOverride: [FAKE_CODEX] })),
    })
  })
  afterEach(() => mgr.stopAll())

  it('offline: sem sessão viva; in_terminal não é offline; Codex em repouso (idle) não é offline', async () => {
    expect(isOffline(db, mgr, b)).toBe(true)

    const { localId } = mgr.start(projects.get(b)!, { engine: 'codex' })
    expect(isOffline(db, mgr, b)).toBe(false)
    mgr.send(localId, 'oi')
    await waitFor(() => codex.status === 'needs_attention')
    codex.markRead()
    await codex.rest()
    expect(codex.resting).toBe(true)
    expect(isOffline(db, mgr, b)).toBe(false)

    await mgr.stop(localId)
    expect(isOffline(db, mgr, b)).toBe(true)

    // A sessão aberta no terminal embutido é a do próprio projeto: a de outro não conta.
    const outro = terminal('C', ['claude']).id
    session(outro, 'claude', null, '2026-12-22 10:00:00', 'in_terminal')
    expect(isOffline(db, mgr, b)).toBe(true)
    expect(isOffline(db, mgr, outro)).toBe(false)
  })
})
