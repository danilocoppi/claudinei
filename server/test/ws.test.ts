import { DICTATION_NOTE } from '../../shared/speech.js'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager, type SessionManager } from '../src/claude/manager.js'
import { createWsHub } from '../src/routes/ws.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

let app: Awaited<ReturnType<typeof buildApp>>
let manager: SessionManager
let db: Db
let port: number

beforeEach(async () => {
  db = openDb(':memory:')
  const hub = createWsHub()
  manager = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => hub.broadcast(m) })
  app = await buildApp({ config: loadConfig({}), db, manager, wsHub: hub })
  await app.listen({ port: 0, host: '127.0.0.1' })
  port = (app.server.address() as { port: number }).port
})

afterEach(async () => {
  await manager.stopAll()
  await app.close()
})

function collect(ws: WebSocket): object[] {
  const msgs: object[] = []
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())))
  return msgs
}

const waitUntil = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('websocket hub', () => {
  it('rejeita conexão com Origin de terceiro (CSWSH) sem enviar snapshot', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: 'https://evil.example' } })
    const msgs = collect(ws)
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)))
    const gotSnapshot = waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot')).then(() => -1)
    const code = await Promise.race([closed, gotSnapshot])
    expect(code).toBe(1008)
    expect(msgs.some((m: any) => m.type === 'sessions_snapshot')).toBe(false)
  })

  it('aceita conexão com Origin do próprio host', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: `http://127.0.0.1:${port}` } })
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.close()
  })

  it('rejeita Origin de outra porta do localhost (servidor de dev de um projeto)', async () => {
    for (const origin of ['http://localhost:9100', `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`]) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin } })
      const msgs = collect(ws)
      const code = await new Promise<number>((r) => ws.once('close', (c) => r(c)))
      expect(code, origin).toBe(1008)
      expect(msgs.some((m: any) => m.type === 'sessions_snapshot')).toBe(false)
    }
  })

  it('aceita dev via Vite: o proxy preserva o Host do navegador', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host: 'localhost:9100', origin: 'http://localhost:9100' } })
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.close()
  })

  it('envia snapshot ao conectar e retransmite eventos de sessão', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))

    const post = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'P1', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.status === 'idle'))

    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'olá' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_event' && m.event?.kind === 'result'))
    expect(msgs.some((m: any) => m.type === 'session_event' && m.event?.kind === 'assistant')).toBe(true)
    expect(msgs.some((m: any) => m.event?.resultText === 'eco: olá')).toBe(true)
    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'confira o build', dictated: true }))
    await waitUntil(() => msgs.some((m: any) => m.event?.resultText === 'eco: ' + DICTATION_NOTE + '\n\nconfira o build'))
    ws.close()
  })

  it('interrupt pelo socket aborta o turno em andamento (status vira needs_attention)', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))

    const post = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'P2', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))

    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'tarefa demorada' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.localId === localId && m.status === 'working'))

    ws.send(JSON.stringify({ type: 'interrupt', localId }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.localId === localId && m.status === 'needs_attention'))
    ws.close()
  })

  it('interrupt para sessão inexistente devolve erro só ao solicitante', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.send(JSON.stringify({ type: 'interrupt', localId: 'nao-existe' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'error'))
    ws.close()
  })

  it('send_message para sessão inexistente devolve erro só ao solicitante', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.send(JSON.stringify({ type: 'send_message', localId: 'nao-existe', text: 'x' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'error'))
    // O código deixa a interface mostrar a mensagem no idioma da tela.
    expect(msgs.find((m: any) => m.type === 'error')).toMatchObject({ localId: 'nao-existe', code: 'session_not_active' })
    ws.close()
  })

  it('POST /api/hermes/board faz broadcast de board_post para clientes conectados', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))

    const post = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'BoardProj', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    const projectId = post.json().id

    await app.inject({
      method: 'POST', url: '/api/hermes/board',
      payload: { projectId, title: 'Aviso', content: 'texto do board' },
    })

    await waitUntil(() => msgs.some((m: any) => m.type === 'board_post' && m.title === 'Aviso'))
    const msg = msgs.find((m: any) => m.type === 'board_post') as any
    expect(msg.projectName).toBe('BoardProj')
    ws.close()
  })

  const abrirComPergunta = async (ws: WebSocket, msgs: any[]) => {
    await waitUntil(() => msgs.some((m) => m.type === 'sessions_snapshot'))
    const post = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'PQ', path: mkdtempSync(join(tmpdir(), 'tm-')) } })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))
    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'faz-pergunta' }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.pendingQuestion))
    return localId
  }

  it('answer_question pelo socket responde a pergunta pendente e o turno continua', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComPergunta(ws, msgs)
    const { toolUseId } = msgs.find(m => m.pendingQuestion).pendingQuestion
    for (const type of ['answer_question', 'dismiss_question']) {
      const count = msgs.length
      ws.send(JSON.stringify({ type, localId, toolUseId: 'anterior', answers: { 'Qual cor você prefere?': 'Verde', 'Quais frutas você gosta?': 'Banana' } }))
      await waitUntil(() => msgs.slice(count).some(m => m.type === 'error' && /pendente/.test(m.message)))
    }
    ws.send(JSON.stringify({ type: 'answer_question', localId, toolUseId, answers: { 'Qual cor você prefere?': 'Azul', 'Quais frutas você gosta?': 'Maçã' } }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_event' && m.localId === localId && m.event?.kind === 'result' && /"Azul"/.test(m.event.resultText)))
    const ultimo = msgs.filter((m) => m.type === 'session_status' && m.localId === localId).at(-1)
    expect(ultimo.status).toBe('needs_attention')
    expect(ultimo.pendingQuestion).toBeUndefined()
    ws.close()
  })

  it('dismiss_question pelo socket nega a pergunta', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComPergunta(ws, msgs)
    ws.send(JSON.stringify({ type: 'dismiss_question', localId, toolUseId: msgs.find(m => m.pendingQuestion).pendingQuestion.toolUseId }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_event' && m.localId === localId && m.event?.kind === 'result' && /negado/.test(m.event.resultText)))
    ws.close()
  })

  it('answer_question sem pergunta pendente devolve erro só ao solicitante', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    await waitUntil(() => msgs.some((m) => m.type === 'sessions_snapshot'))
    const post = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'PQ2', path: mkdtempSync(join(tmpdir(), 'tm-')) } })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))
    ws.send(JSON.stringify({ type: 'answer_question', localId, answers: { x: 'y' } }))
    await waitUntil(() => msgs.some((m) => m.type === 'error' && /pendente/.test(m.message)))
    ws.close()
  })

  /** Sessão fora do bypass com o cartão p-req-1 (Bash) aberto. */
  const abrirComCartao = async (ws: WebSocket, msgs: any[]): Promise<string> => {
    await waitUntil(() => msgs.some((m) => m.type === 'sessions_snapshot'))
    const post = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'PP', path: mkdtempSync(join(tmpdir(), 'tm-')) } })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions`, payload: { permissionMode: 'default' } })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))
    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'pede-bash' }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.pendingPermissions?.length === 1))
    return localId
  }

  it('answer_permission pelo socket libera a ferramenta e o cartão some', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComCartao(ws, msgs)
    ws.send(JSON.stringify({ type: 'answer_permission', localId, requestId: 'p-req-1', decision: 'deny', message: 'agora não' }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_event' && m.localId === localId && m.event?.kind === 'result'))
    const ultimo = msgs.filter((m) => m.type === 'session_status' && m.localId === localId).at(-1)
    expect(ultimo.pendingPermissions).toBeUndefined()
    expect(msgs.some((m) => m.type === 'error')).toBe(false)
    ws.close()
  })

  it('answer_permission malformado volta como erro e não responde o cartão', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComCartao(ws, msgs)
    const ruins = [
      { requestId: 'p-req-1', decision: 'sempre' },
      { requestId: 'p-req-1' },
      { requestId: 7, decision: 'once' },
      { requestId: 'p-req-1', decision: 'deny', message: 42 },
      { requestId: 'p-req-1', decision: 'deny', message: 'x'.repeat(2001) },
    ]
    for (const r of ruins) ws.send(JSON.stringify({ type: 'answer_permission', localId, ...r }))
    await waitUntil(() => msgs.filter((m) => m.type === 'error').length === ruins.length)
    expect(msgs.filter((m) => m.type === 'error').every((m) => m.code === 'invalid_permission_answer' && m.localId === localId)).toBe(true)
    expect(manager.get(localId)?.pendingPermissions).toHaveLength(1)
    // Pedido que não está pendente: o erro da sessão volta pelo mesmo canal.
    ws.send(JSON.stringify({ type: 'answer_permission', localId, requestId: 'p-req-x', decision: 'once' }))
    await waitUntil(() => msgs.some((m) => m.type === 'error' && /não está pendente/.test(m.message)))
    ws.close()
  })
})
