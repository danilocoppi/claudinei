import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import '../src/engine/index.js'

/**
 * Carimbos do aviso de cache frio: o fim do último turno (`turn_ended_at`) só
 * anda quando o status SAI de `working` (ou volta do terminal) — abrir a
 * conversa (needs_attention → idle), reviver ou trocar opções não mexem nele — e
 * o último contexto medido (`context_tokens`) sobrevive ao reinício.
 */

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

const waitUntil = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout esperando condição')
    await new Promise((r) => setTimeout(r, 20))
  }
}

let db: Db
let project: Project
let broadcasts: any[]
const VELHO = '2026-12-10 08:00:00'

beforeEach(() => {
  db = openDb(':memory:')
  project = createProjectsService(db).create({ name: 'P1', path: mkdtempSync(join(tmpdir(), 'tm-')) })
  broadcasts = []
})
const makeManager = () => createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
const row = (localId: string) => db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
const envelhece = (localId: string) => db.prepare('UPDATE sessions SET turn_ended_at=? WHERE local_id=?').run(VELHO, localId)
const ultimoStatus = (localId: string) => broadcasts.filter((b) => b.type === 'session_status' && b.localId === localId).at(-1)

describe('fim do último turno (turn_ended_at)', () => {
  it('nasce vazio; o fim do turno grava e vai no SessionInfo e no session_status', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    expect(mgr.get(localId)?.turnEndedAt).toBeNull()
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    const fim = mgr.get(localId)?.turnEndedAt
    expect(fim).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    expect(row(localId).turn_ended_at).toBe(fim)
    expect(ultimoStatus(localId)).toMatchObject({ status: 'needs_attention', turnEndedAt: fim })
    await mgr.stopAll()
  })

  it('abrir a conversa (mark_read: needs_attention → idle) não mexe no carimbo', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    envelhece(localId)
    mgr.markRead(localId)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    expect(row(localId).turn_ended_at).toBe(VELHO)
    expect(ultimoStatus(localId)).toMatchObject({ status: 'idle', turnEndedAt: VELHO })
    await mgr.stopAll()
  })

  it('trocar o effort também não', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    envelhece(localId)
    await mgr.setSessionOptions(localId, { effort: 'high' })
    expect(row(localId).turn_ended_at).toBe(VELHO)
    await mgr.stopAll()
  })

  it('reinício: o boot e o revive (starting → idle) não mexem no carimbo de uma sessão parada', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    await mgr.stopAll()
    envelhece(localId)
    const mgr2 = makeManager()
    expect(mgr2.list().find((s) => s.localId === localId)?.turnEndedAt).toBe(VELHO)
    mgr2.revive(localId)
    await waitUntil(() => mgr2.get(localId)?.status === 'idle')
    expect(row(localId).turn_ended_at).toBe(VELHO)
    expect(mgr2.get(localId)?.turnEndedAt).toBe(VELHO)
    await mgr2.stopAll()
  })

  it('boot com sessão que estava trabalhando ou no terminal: o turno acabou agora', () => {
    db.prepare(`INSERT INTO sessions (local_id, project_id, status, turn_ended_at) VALUES ('w1', ?, 'working', ?), ('t1', ?, 'in_terminal', ?), ('i1', ?, 'idle', ?)`)
      .run(project.id, VELHO, project.id, VELHO, project.id, VELHO)
    makeManager()
    expect(row('w1').turn_ended_at).not.toBe(VELHO)
    expect(row('t1').turn_ended_at).not.toBe(VELHO)
    expect(row('i1').turn_ended_at).toBe(VELHO)
  })
})

describe('último contexto medido (context_tokens)', () => {
  it('grava o contexto do turno e o devolve em lastContextTokens', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    expect(mgr.get(localId)?.lastContextTokens).toBeNull()
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    // fake: input 10 + cache_read 100
    expect(row(localId).context_tokens).toBe(110)
    expect(mgr.get(localId)?.lastContextTokens).toBe(110)
    expect(ultimoStatus(localId)).toMatchObject({ lastContextTokens: 110 })
    await mgr.stopAll()
  })

  it('sobrevive ao reinício: a sessão revivida, ainda sem medição viva, traz o último contexto', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    await mgr.stopAll()
    const mgr2 = makeManager()
    expect(mgr2.list().find((s) => s.localId === localId)?.lastContextTokens).toBe(110)
    mgr2.revive(localId)
    await waitUntil(() => mgr2.get(localId)?.status === 'idle')
    expect(mgr2.get(localId)?.contextTokens).toBeUndefined()
    expect(mgr2.get(localId)?.lastContextTokens).toBe(110)
    await mgr2.stopAll()
  })

  it('a compactação apaga o número velho (o tamanho novo só vem no turno seguinte)', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    mgr.send(localId, 'compact-real')
    await waitUntil(() => row(localId).context_tokens === null)
    expect(mgr.get(localId)?.lastContextTokens).toBeNull()
    await mgr.stopAll()
  })
})

describe('migração', () => {
  it('banco antigo ganha as colunas; turn_ended_at começa no updated_at', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tm-db-')), 'old.db')
    const raw = new Database(file)
    raw.exec(`CREATE TABLE sessions (local_id TEXT PRIMARY KEY, claude_session_id TEXT, project_id INTEGER NOT NULL,
      status TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`)
    raw.prepare(`INSERT INTO sessions (local_id, project_id, status, updated_at) VALUES ('a', 1, 'stopped', ?)`).run(VELHO)
    raw.close()
    const novo = openDb(file)
    const r = novo.prepare(`SELECT turn_ended_at, context_tokens FROM sessions WHERE local_id='a'`).get() as any
    expect(r).toEqual({ turn_ended_at: VELHO, context_tokens: null })
    novo.close()
  })
})
