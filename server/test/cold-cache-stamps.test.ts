import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import type { EngineSession } from '../src/engine/index.js'
import { EventEmitter } from 'node:events'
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

beforeAll(() => {
  // O revive procura a conversa no storage da CLI: nunca no do usuário.
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'tm-home-'))
})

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

/**
 * A CLI que morre sem o agente responder não foi usada: o fim do último turno
 * fica como estava, e a hora da morte vai para `stillborn_at`, que só o resumo
 * de quando o operador volta (web/src/away.ts) lê.
 */
describe('morte sem resposta', () => {
  const DATA = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

  it('terminal já usado, retomado e morto antes de responder: o carimbo fica no turno de antes', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    await mgr.stop(localId)
    envelhece(localId)
    mgr.revive(localId)
    mgr.send(localId, 'crash')
    await waitUntil(() => mgr.get(localId)?.status === 'dead')
    expect(row(localId)).toMatchObject({ turn_ended_at: VELHO, stillborn_at: expect.stringMatching(DATA) })
    expect(ultimoStatus(localId)).toMatchObject({ status: 'dead', turnEndedAt: VELHO, stillbornAt: row(localId).stillborn_at })
    expect(mgr.get(localId)).toMatchObject({ turnEndedAt: VELHO, stillbornAt: row(localId).stillborn_at })
  })

  it('primeira conversa do motor: segue sem turno nenhum', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    mgr.send(localId, 'crash')
    await waitUntil(() => mgr.get(localId)?.status === 'dead')
    expect(row(localId)).toMatchObject({ turn_ended_at: null, stillborn_at: expect.stringMatching(DATA) })
  })

  it('quem já respondeu neste processo e morre num turno seguinte: o carimbo anda', async () => {
    const mgr = makeManager()
    const { localId } = mgr.start(project)
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    envelhece(localId)
    mgr.send(localId, 'crash')
    await waitUntil(() => mgr.get(localId)?.status === 'dead')
    expect(row(localId).turn_ended_at).not.toBe(VELHO)
    expect(row(localId)).toMatchObject({ turn_ended_at: expect.stringMatching(DATA), stillborn_at: null })
  })

  /** Sessão sem processo: o teste dita os eventos e os status. */
  class Stub extends EventEmitter {
    status = 'idle'; sessionId = null; model = null; backgroundTasks = []; authExpired = false; lastStderr = ''
    start() {}
    send() { this.set('working') }
    stop() { this.set('stopped'); return Promise.resolve() }
    set(s: string) { if (s !== this.status) { this.status = s; this.emit('status', s) } }
    result(isError: boolean) {
      this.emit('event', { kind: 'result', subtype: isError ? 'error' : 'success', isError, resultText: 'x', costUsd: 0, raw: {} })
      this.set('needs_attention')
    }
  }
  const comStub = () => {
    const stubs: Stub[] = []
    const mgr = createSessionManager({
      db, broadcast: (m) => broadcasts.push(m),
      sessionFactory: () => { const s = new Stub(); stubs.push(s); return s as unknown as EngineSession },
    })
    const { localId } = mgr.start(project)
    mgr.send(localId, 'oi')
    stubs[0].result(false)
    return { mgr, localId, stubs }
  }

  it('result com erro e a morte logo atrás: o fim que o result gravou é desfeito', async () => {
    const { mgr, localId, stubs } = comStub()
    await mgr.stop(localId)
    envelhece(localId)
    mgr.revive(localId)
    mgr.send(localId, 'oi')
    stubs[1].result(true)
    expect(row(localId).turn_ended_at).not.toBe(VELHO) // sessão viva: o turno acabou, com erro
    stubs[1].set('dead')
    expect(row(localId)).toMatchObject({ turn_ended_at: VELHO, stillborn_at: expect.stringMatching(DATA) })
  })

  it('morte sem ninguém ter mandado nada: nenhum carimbo muda, como antes', async () => {
    const { mgr, localId, stubs } = comStub()
    await mgr.stop(localId)
    envelhece(localId)
    mgr.revive(localId)
    stubs[1].set('dead')
    expect(row(localId)).toMatchObject({ status: 'dead', turn_ended_at: VELHO, stillborn_at: null })
  })

  it('parada pelo operador ou derrubada pelo encerramento, sem resposta: o carimbo anda, como antes', async () => {
    const { mgr, localId, stubs } = comStub()
    await mgr.stop(localId)
    for (const fim of ['stopped', 'dead']) {
      envelhece(localId)
      mgr.revive(localId)
      mgr.send(localId, 'oi')
      if (fim === 'dead') mgr.beginShutdown()
      stubs.at(-1)!.set(fim)
      expect(row(localId)).toMatchObject({ status: fim, stillborn_at: null })
      expect(row(localId).turn_ended_at).not.toBe(VELHO)
    }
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
    const r = novo.prepare(`SELECT turn_ended_at, context_tokens, stillborn_at FROM sessions WHERE local_id='a'`).get() as any
    expect(r).toEqual({ turn_ended_at: VELHO, context_tokens: null, stillborn_at: null })
    novo.close()
  })
})
