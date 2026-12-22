import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { createWsHub } from '../src/routes/ws.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService } from '../src/projects.js'
import { createProgressStore, type ProgressStore } from '../src/progress.js'
import { createMarksService } from '../src/operator-marks.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let auth: AuthService
let hub: ReturnType<typeof createWsHub>
let baseUrl: string
let progress: ProgressStore
let p1: { id: number }, p2: { id: number }

const loginCookie = async (username: string) => {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'abcd1234' } })
  const c = res.cookies.find((x: any) => x.name === COOKIE_NAME) as any
  return `${COOKIE_NAME}=${c.value}`
}

// Fila de mensagens por socket: o listener é anexado no MOMENTO da criação
// do WebSocket (aqui em openWs), nunca depois de um `await opened(ws)`.
// Isso evita a race em que o 1o frame (sessions_snapshot, hoje síncrono no
// handler de conexão) chega antes de o teste registrar um listener via
// `ws.once('message', ...)`. `nextMsg` só consome dessa fila.
//
// O mesmo cuidado vale para o evento 'open': a promise é criada e os
// listeners são anexados AQUI, não dentro de `opened()`. Login agora é
// assíncrono (scrypt roda na threadpool sem bloquear o event loop), então
// o handshake do 1º socket pode completar enquanto o teste ainda está
// dando `await` no login do 2º usuário — se `opened()` só registrasse o
// listener depois desse await, o evento 'open' já teria disparado e ficaria
// perdido para sempre (o socket nunca seria considerado "aberto").
const queues = new WeakMap<WebSocket, any[]>()
const openPromises = new WeakMap<WebSocket, Promise<void>>()

const openWs = (cookie?: string) => {
  const ws = new WebSocket(`${baseUrl}/ws`, cookie ? { headers: { cookie } } : {})
  const queue: any[] = []
  queues.set(ws, queue)
  ws.on('message', (d) => queue.push(JSON.parse(d.toString())))
  openPromises.set(ws, new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  }))
  return ws
}

const nextMsg = async (ws: WebSocket, ms = 3000): Promise<any> => {
  const queue = queues.get(ws)
  if (!queue) throw new Error('socket não foi criado via openWs()')
  const start = Date.now()
  while (queue.length === 0) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
  return queue.shift()
}

const opened = (ws: WebSocket): Promise<void> => {
  const p = openPromises.get(ws)
  if (!p) throw new Error('socket não foi criado via openWs()')
  return p
}

beforeEach(async () => {
  db = openDb(':memory:')
  auth = createAuthService({ db })
  hub = createWsHub()
  const manager = createSessionManager({ db, broadcast: (m) => hub.broadcast(m), sessionFactory: fakeFactory })
  const dir = mkdtempSync(join(tmpdir(), 'ws-progress-'))
  progress = createProgressStore({ dir })
  app = await buildApp({
    config: loadConfig({ CLAUDINEI_PROGRESS: dir }), db, manager, auth, wsHub: hub,
    onRevokeAll: () => hub.closeAll(), onUserInvalidated: (id) => hub.closeUser(id),
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  const addr = app.server.address() as { port: number }
  baseUrl = `ws://127.0.0.1:${addr.port}`
  const projects = createProjectsService(db)
  p1 = projects.create({ name: 'Alfa', path: mkdtempSync(join(tmpdir(), 'p1-')) })
  p2 = projects.create({ name: 'Beta', path: mkdtempSync(join(tmpdir(), 'p2-')) })
  auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
  auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [p1.id] })
})

afterEach(async () => { await app.close() })

describe('handshake', () => {
  it('inclui apenas pendências de sessões vivas autorizadas, sem o histórico de tarefas', async () => {
    const insert = db.prepare('INSERT INTO sessions (local_id, project_id, engine, status) VALUES (?, ?, ?, ?)')
    for (const [id, engine, status] of [[p1.id, 'codex', 'idle'], [p1.id, 'claude', 'stopped'], [p2.id, 'codex', 'working']] as const) {
      insert.run(id + engine, id, engine, status)
      progress.set(id, engine, { title: 'Interno', now: { title: 'Agora' }, tasks: [], waiting: ['Confirmar', 'Revisar'] })
    }
    for (const quote of ['Confirmar', 'Pedido anterior']) {
      createMarksService(db).create({ projectId: p1.id, engine: 'codex', engineSessionId: null,
        pos: null, prefix: '', suffix: '', quote, origin: 'agent_waiting', state: 'done' })
    }
    const ws = openWs(await loginCookie('ana'))
    try {
      await opened(ws)
      const snap = await nextMsg(ws)
      expect(snap.decisions).toEqual([{ projectId: p1.id, engine: 'codex', waiting: ['Confirmar', 'Revisar'], done: ['Confirmar'] }])
    } finally { ws.close() }
  })

  it('sem cookie → conexão rejeitada (401 no upgrade)', async () => {
    const ws = openWs()
    await expect(opened(ws)).rejects.toThrow()
  })

  it('com cookie → conecta e recebe snapshot filtrado', async () => {
    const ws = openWs(await loginCookie('ana'))
    await opened(ws)
    const snap = await nextMsg(ws)
    expect(snap.type).toBe('sessions_snapshot')
    ws.close()
  })
})

describe('broadcast filtrado', () => {
  it('evento de projeto alheio não chega ao não-admin; chega ao admin', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    const rootWs = openWs(await loginCookie('root'))
    await Promise.all([opened(anaWs), opened(rootWs)])
    await Promise.all([nextMsg(anaWs), nextMsg(rootWs)]) // snapshots
    const rootPromise = nextMsg(rootWs)
    const anaPromise = nextMsg(anaWs, 500)
    hub.broadcast({ type: 'board_post', projectId: p2.id, title: 'secreto' })
    await expect(rootPromise).resolves.toMatchObject({ title: 'secreto' })
    await expect(anaPromise).rejects.toThrow('timeout') // ana não recebe
    anaWs.close(); rootWs.close()
  })

  it('filtra os cartões por conexão, inclusive após reconectar, sem mudar a publicação', async () => {
    auth.users.create({ username: 'bia', password: 'abcd1234', projectIds: [p1.id, p2.id] })
    const users = await Promise.all(['ana', 'bia'].map(loginCookie))
    const card = { projectId: p2.id, projectName: 'Beta', error: 'diagnóstico', engines: [{ id: 'kimi' }],
      suggested: 'kimi', otherRequests: 4, revision: 'v', requests: [{ id: 1 }] }
    const msg = { type: 'terminal_state', state: { projectId: p1.id, wakeRequests: [card] } }
    for (let i = 0; i < 2; i++) {
      const [ana, bia] = users.map(openWs)
      try {
        await Promise.all([nextMsg(ana), nextMsg(bia)])
        hub.broadcast(msg)
        expect((await nextMsg(ana)).state.wakeRequests).toEqual([{ projectId: p2.id, projectName: 'Beta',
          requests: [{ id: 1 }], restricted: true, engines: [], suggested: null, otherRequests: 0, error: null }])
        expect((await nextMsg(bia)).state.wakeRequests).toEqual([card])
        expect(card.error).toBe('diagnóstico')
      } finally { ana.close(); bia.close() }
    }
  })

  it('terminal_state chega a quem tem acesso ao projeto do estado', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const estado = (projectId: number) =>
      ({ type: 'terminal_state', state: { projectId, engine: 'claude', autostart: true, autoResume: false, interruption: null } })
    hub.broadcast(estado(p2.id))
    hub.broadcast(estado(p1.id))
    // Só o do projeto dela chega; o alheio ficou para trás.
    await expect(nextMsg(anaWs)).resolves.toMatchObject({ type: 'terminal_state', state: { projectId: p1.id } })
    await expect(nextMsg(anaWs, 300)).rejects.toThrow('timeout')
    anaWs.close()
  })

  it('evento sem projeto resolvível é admin-only', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const anaPromise = nextMsg(anaWs, 500)
    hub.broadcast({ type: 'global_thing' })
    await expect(anaPromise).rejects.toThrow('timeout')
    anaWs.close()
  })
})

describe('revogação derruba sockets', () => {
  it('revoke-all fecha todas as conexões', async () => {
    const cookie = await loginCookie('root')
    const ws = openWs(cookie)
    await opened(ws); await nextMsg(ws)
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)))
    await app.inject({ method: 'POST', url: '/api/auth/revoke-all', headers: { cookie } })
    expect(await closed).toBe(1008)
  })

  it('PATCH num usuário fecha só os sockets dele', async () => {
    const rootCookie = await loginCookie('root')
    const anaId = auth.users.getByUsername('ana')!.id
    const anaWs = openWs(await loginCookie('ana'))
    const rootWs = openWs(rootCookie)
    await Promise.all([opened(anaWs), opened(rootWs)])
    await Promise.all([nextMsg(anaWs), nextMsg(rootWs)])
    const anaClosed = new Promise<number>((r) => anaWs.once('close', (code) => r(code)))
    await app.inject({ method: 'PATCH', url: `/api/auth/users/${anaId}`, headers: { cookie: rootCookie }, payload: { projectIds: [] } })
    expect(await anaClosed).toBe(1008)
    expect(rootWs.readyState).toBe(rootWs.OPEN)
    rootWs.close()
  })
})

describe('comandos do WS respeitam RBAC', () => {
  it('frame com localId não-string não derruba o servidor', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    // better-sqlite3 lança sincronamente ao receber boolean no bind — o guard
    // do não-admin precisa estar protegido, senão vira uncaughtException.
    anaWs.send(JSON.stringify({ type: 'mark_read', localId: true }))
    await expect(err).resolves.toMatchObject({ type: 'error' })
    // servidor (e o próprio socket) continuam vivos após o frame malformado
    const err2 = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'interrupt', localId: 'nao-existe' }))
    await expect(err2).resolves.toMatchObject({ type: 'error' })
    anaWs.close()
  })

  it('frame com corpo `null` não derruba o servidor', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    // `null` é JSON válido: o handler desreferencia msg.localId (inclusive no
    // catch), então sem guarda vira uncaughtException e mata o processo.
    anaWs.send('null')
    const err = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'interrupt', localId: 'nao-existe' }))
    await expect(err).resolves.toMatchObject({ type: 'error' })
    anaWs.close()
  })

  it('send_message em sessão de projeto alheio → erro forbidden', async () => {
    const start = await app.inject({ method: 'POST', url: `/api/projects/${p2.id}/sessions`, headers: { cookie: await loginCookie('root') }, payload: {} })
    const localId = start.json().localId
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'send_message', localId, text: 'oi' }))
    await expect(err).resolves.toMatchObject({ type: 'error', message: 'forbidden' })
    anaWs.close()
  })

  // Minor 8 do review final: a guarda por projeto (mesmo bloco do send_message
  // acima) roda ANTES do dispatch por `msg.type` em routes/ws.ts — cobre
  // answer_question/dismiss_question igual a qualquer outro comando.
  it('answer_question em sessão de projeto alheio → erro forbidden', async () => {
    const start = await app.inject({ method: 'POST', url: `/api/projects/${p2.id}/sessions`, headers: { cookie: await loginCookie('root') }, payload: {} })
    const localId = start.json().localId
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'answer_question', localId, answers: { x: 'y' } }))
    await expect(err).resolves.toMatchObject({ type: 'error', message: 'forbidden' })
    anaWs.close()
  })

  it('ws answer_permission de usuário sem acesso ao projeto → forbidden', async () => {
    const start = await app.inject({ method: 'POST', url: `/api/projects/${p2.id}/sessions`, headers: { cookie: await loginCookie('root') }, payload: { permissionMode: 'default' } })
    const localId = start.json().localId
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'answer_permission', localId, requestId: 'p-req-1', decision: 'once' }))
    await expect(err).resolves.toMatchObject({ type: 'error', message: 'forbidden' })
    anaWs.close()
  })
})
