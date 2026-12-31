import { fakeProbes } from './fake-probes.js'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager, type SessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions, type SessionStatus } from '../src/claude/session.js'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTerminalStateStore } from '../src/restart/terminal-state.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createTasksService } from '../src/tasks.js'
import type { AgentEvent, EngineSession, EngineSessionOptions } from '../src/engine/types.js'
import type { NextSend } from '../src/queue/next-send.js'
import type { TaskWake } from '../src/delegate/task-wake.js'
import { offlineQuestionText, TASK_RESULT_PREFIX } from '../src/delegate/texts.js'
import Fastify from 'fastify'
import { registerHermesRoutes } from '../src/routes/hermes.js'
import { COPY_EMPTY_MESSAGE } from '../src/branch/side.js'

fakeProbes('metadata')

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

const waitUntil = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let fromId: number
let toId: number

describe('rotas hermes', () => {
  beforeEach(async () => {
    db = openDb(':memory:')
    const manager = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
    app = await buildApp({ config: loadConfig({}), db, manager })

    const from = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'Origem', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    fromId = from.json().id

    const to = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'Destino', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    toId = to.json().id
  })

  it('GET /api/hermes/projects lista projetos com hasActiveSession', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/hermes/projects' })
    expect(res.statusCode).toBe(200)
    const list = res.json()
    expect(list).toHaveLength(2)
    expect(list.every((p: any) => p.hasActiveSession === false)).toBe(true)

    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })

    const res2 = await app.inject({ method: 'GET', url: '/api/hermes/projects' })
    const destino = res2.json().find((p: any) => p.id === toId)
    expect(destino.hasActiveSession).toBe(true)
    expect(destino.activeEngines).toEqual(['claude'])
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('GET /api/hermes/projects traz grupo e setor, e o setor herdado do grupo', async () => {
    const sector = (await app.inject({ method: 'POST', url: '/api/sectors', payload: { name: 'Interno' } })).json()
    const group = (await app.inject({ method: 'POST', url: '/api/groups', payload: { name: 'Ferramentas' } })).json()
    await app.inject({ method: 'PATCH', url: `/api/groups/${group.id}/sector`, payload: { sectorId: sector.id } })
    await app.inject({ method: 'PATCH', url: `/api/projects/${fromId}/group`, payload: { groupId: group.id } })
    const list = (await app.inject({ method: 'GET', url: '/api/hermes/projects' })).json()
    const origem = list.find((p: any) => p.id === fromId)
    const destino = list.find((p: any) => p.id === toId)
    expect(origem).toMatchObject({ name: 'Origem', group: 'Ferramentas', sector: 'Interno' })
    expect(destino.group).toBeUndefined()
    expect(destino.sector).toBeUndefined()
  })

  it('POST /api/hermes/board cria post, GET lista newest-first', async () => {
    const post1 = await app.inject({
      method: 'POST', url: '/api/hermes/board',
      payload: { projectId: fromId, title: 'Primeiro', content: 'conteúdo 1' },
    })
    expect(post1.statusCode).toBe(201)
    expect(typeof post1.json().id).toBe('number')

    const post2 = await app.inject({
      method: 'POST', url: '/api/hermes/board',
      payload: { projectId: toId, title: 'Segundo', content: 'conteúdo 2' },
    })
    expect(post2.statusCode).toBe(201)

    const list = await app.inject({ method: 'GET', url: '/api/hermes/board' })
    expect(list.statusCode).toBe(200)
    const body = list.json()
    expect(body).toHaveLength(2)
    expect(body[0].title).toBe('Segundo')
    expect(body[0].projectName).toBe('Destino')
  })

  it('POST /api/hermes/board com campos faltando retorna 400', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/hermes/board',
      payload: { projectId: fromId, title: 'Só título' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBeTruthy()
  })

  it('POST /api/hermes/board com projeto inexistente retorna 400', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/hermes/board',
      payload: { projectId: 999999, title: 'T', content: 'C' },
    })
    expect(res.statusCode).toBe(400)
  })

  it('POST /api/hermes/ask happy path: agente alvo idle responde', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })

    const res = await app.inject({
      method: 'POST', url: '/api/hermes/ask',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', question: 'como vai?' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().answer).toMatch(/eco: \[Question from agent of Origem\]: como vai\?/)

    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('POST /api/hermes/ask com projeto alvo desconhecido retorna 404', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/hermes/ask',
      payload: { fromProjectId: fromId, toProjectName: 'Não Existe', question: 'oi?' },
    })
    expect(res.statusCode).toBe(404)
    expect(res.json().error).toBeTruthy()
  })

  it('POST /api/hermes/ask sem sessão ativa no alvo e sem projeto de origem retorna 400 e não guarda nada', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/hermes/ask',
      payload: { toProjectName: 'Destino', question: 'oi?' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('target project has no active session')
    expect(createTasksService(db).list()).toEqual([])
  })

  it('POST /api/hermes/ask é case-insensitive no nome do projeto alvo', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })

    const res = await app.inject({
      method: 'POST', url: '/api/hermes/ask',
      payload: { fromProjectId: fromId, toProjectName: 'destino', question: 'oi?' },
    })
    expect(res.statusCode).toBe(200)

    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('POST /api/hermes/ask com o aviso aberto no terminal alvo falha na hora, sem injetar a pergunta', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'idle')
    createTerminalStateStore(db).markInterrupted(toId, 'claude', localId, null)

    const t0 = Date.now()
    const res = await app.inject({
      method: 'POST', url: '/api/hermes/ask',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', question: 'como vai?' },
    })
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toMatch(/notice open waiting for the operator/)
    // Nada foi à sessão: ela segue livre.
    await new Promise((r) => setTimeout(r, 50))
    expect((db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any).status).toBe('idle')

    // Fechado o aviso, a pergunta vai.
    await app.inject({ method: 'DELETE', url: `/api/projects/${toId}/terminals/claude/interruption` })
    const ok = await app.inject({
      method: 'POST', url: '/api/hermes/ask',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', question: 'e agora?' },
    })
    expect(ok.statusCode).toBe(200)

    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })
})

/** A cópia escondida falsa (a mesma SideFake da side-copy.test.ts): o teste decide quando ela responde. */
class SideFake extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  lastStderr = ''
  sends: string[] = []
  stopped = false
  constructor(readonly engine: string, readonly opts: EngineSessionOptions) { super() }
  set(s: SessionStatus) { if (this.status !== s) { this.status = s; this.emit('status', s) } }
  ev(e: AgentEvent) { this.emit('event', e) }
  start(): void { this.set('idle') }
  send(text: string): void {
    if (this.status === 'dead' || this.status === 'stopped') throw new Error('sessão encerrada')
    this.sends.push(text)
    this.set('working')
  }
  markRead(): void {}
  async interrupt(): Promise<void> {}
  async setModel(): Promise<void> {}
  async setPermissionMode(): Promise<void> {}
  async setEffort(): Promise<void> {}
  async stop(): Promise<void> { this.stopped = true; this.set('stopped') }
  /** A resposta da cópia: o result do turno dela. */
  answer(text: string) {
    this.ev({ kind: 'result', subtype: 'success', isError: false, resultText: text, costUsd: 0, raw: {} } as AgentEvent)
  }
}

/** O aviso que o terminal copiado recebe, no formato exato do design. */
const avisoDe = (from: string, q: string, a: string) =>
  `[Claudinei: question answered by a copy] ${from} asked: "${q}". A copy of your conversation answered: "${a}". `
  + `If this is wrong or out of date given what you are doing now, send the correction to ${from} with dispatch_task.`

/**
 * A pergunta a um terminal ocupado, o aviso ao principal e a profundidade: o
 * app real com o manager e o CLI falso, os ganchos do manager ligados como em
 * index.ts (o "livre" vai ao árbitro do próximo envio) e a cópia escondida
 * falsa pelos ganchos de teste da lateral.
 */
describe('ask_agent: a cópia responde ao ocupado', () => {
  const ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDINEI_KIMI_HOMES', 'CLAUDINEI_OPENCODE_BIN'] as const
  let envAntes: Record<string, string | undefined>
  let tmp: string
  let mgr: SessionManager
  let mgrBroadcasts: any[]
  let fakes: SideFake[]
  let projects: ReturnType<typeof createProjectsService>
  let a: Project, b: Project
  let pendentes: Array<Promise<unknown>>

  beforeEach(async () => {
    envAntes = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
    tmp = mkdtempSync(join(tmpdir(), 'ask-copia-'))
    // Nunca os dados reais: o pacote do turno e a limpeza da cópia leem daqui.
    process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude')
    process.env.CODEX_HOME = join(tmp, 'codex')
    process.env.CLAUDINEI_KIMI_HOMES = join(tmp, 'kimi-homes')
    process.env.CLAUDINEI_OPENCODE_BIN = join(tmp, 'nao-existe-opencode')
    db = openDb(':memory:')
    mgrBroadcasts = []
    fakes = []
    pendentes = []
    let nextSend: NextSend | undefined
    let taskWake: TaskWake | undefined
    mgr = createSessionManager({
      db, sessionFactory: (opts:SessionOptions) => new ClaudeSession({...opts,claudeBin:process.execPath,
        extraArgsOverride:[FAKE,'--session-id',opts.terminalMarker!.split(':')[3]]}), broadcast: (m) => mgrBroadcasts.push(m),
      onSessionAvailable: (projectId, ctx) => { if (ctx && nextSend) nextSend.onSessionAvailable({ projectId, ...ctx }) },
      onTurnResult: (projectId, engine, info) => taskWake?.onTurnResult(projectId, engine, info),
      onSessionEnded: (projectId, engine) => taskWake?.onSessionEnded(projectId, engine),
    })
    app = await buildApp({
      config: loadConfig({}), db, manager: mgr,
      onNextSendReady: (n) => { nextSend = n },
      onTaskWakeReady: (w) => { taskWake = w },
      branchTest: {
        makeSession: (engine, opts) => { const s = new SideFake(engine, opts); fakes.push(s); return s },
        cutFor: async () => ({ cut: 'turn-1', at: '2026-11-29T10:00:00.000Z', previewBefore: 100 }),
        collect: async () => ({ text: 'PACOTE', messages: 1, tokens: 1 }),
        cleanup: { claudeConfigDir: join(tmp, 'claude'), run: async () => ({ stdout: '' }) },
      },
    })
    projects = createProjectsService(db)
    a = projects.create({ name: 'A', path: pasta('a') })
    b = projects.create({ name: 'B', path: pasta('b') })
  })

  afterEach(async () => {
    await mgr.stopAll()
    await Promise.allSettled(pendentes)
    await app.close()
    for (const k of ENV_KEYS) {
      if (envAntes[k] === undefined) delete process.env[k]
      else process.env[k] = envAntes[k]
    }
    rmSync(tmp, { recursive: true, force: true })
  })

  const pasta = (n: string) => { const p = join(tmp, n); mkdirSync(p); return p }
  const startIdle = async (p: Project): Promise<string> => {
    const { localId } = mgr.start(p)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    await new Promise((r) => setTimeout(r, 20))
    return localId
  }
  /** Um terminal no meio de um turno que só fecha quando o teste manda outra mensagem. */
  const startBusy = async (p: Project): Promise<string> => {
    const localId = await startIdle(p)
    mgr.send(localId, 'demorada')
    await waitUntil(() => mgr.get(localId)?.status === 'working')
    return localId
  }
  /** Textos que entraram no chat da sessão, na ordem (todo envio do Claudinei ecoa como `user`). */
  const userTexts = (localId: string) => mgrBroadcasts
    .filter((m) => m.type === 'session_event' && m.localId === localId && m.event?.kind === 'user')
    .map((m) => String(m.event.message?.content?.[0]?.text ?? ''))
    .filter((t) => t)
  /** Fecha o turno em andamento: a mensagem no meio dele sai com um result, como na CLI real. */
  const endTurn = async (localId: string) => {
    mgr.send(localId, 'encerra', { echo: true })
    await waitUntil(() => mgr.get(localId)?.status !== 'working')
  }
  const ask = (from: Project, to: string, question: string, extra: object = {}) => app.inject({
    method: 'POST', url: '/api/hermes/ask',
    payload: { fromProjectId: from.id, toProjectName: to, question, ...extra },
  })
  const temAviso = (localId: string) => userTexts(localId).some((t) => t.startsWith('[Claudinei: question answered by a copy]'))

  it('ao perguntar à extra ocupada, a cópia usa a conversa dela mesmo com a padrão livre',async()=>{
    const {createExtraTab}=await import('../src/tabs/store.js')
    const normal=await startIdle(b)
    const tabId=createExtraTab(db,b.id,'claude','Executor',true).tabId
    const extra=mgr.start(b,{engine:'claude',tabId}).localId
    await waitUntil(()=>mgr.get(extra)?.status==='idle')
    mgr.send(extra,'demorada')
    await waitUntil(()=>mgr.get(extra)?.status==='working')
    const response=ask(a,'@[B]#claude[Executor]','qual porta?',{fromEngine:'claude'})
    await waitUntil(()=>fakes[0]?.sends.length===1)
    const source=fakes[0].opts.forkFrom?.sourceId
    fakes[0].answer('8080')
    expect((await response).json().answer).toContain('8080')
    expect(source).toBe(mgr.get(extra)?.engineSessionId)
    expect(source).not.toBe(mgr.get(normal)?.engineSessionId)
  })

  it('alvo ocupado: a cópia responde com o selo e a hora da pergunta', async () => {
    await startBusy(b)
    const antes = new Date()
    const res = ask(a, 'B', 'qual a porta?', { fromEngine: 'claude' })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    // O preâmbulo, o pacote do turno (aqui sem histórico gravado) e a pergunta crua.
    expect(fakes[0].sends[0]).toMatch(/^You are a read-only copy of this conversation/)
    expect(fakes[0].sends[0]).toMatch(/=== question ===\nqual a porta\?$/)
    fakes[0].answer('x')
    const r = await res
    expect(r.statusCode).toBe(200)
    const answer: string = r.json().answer
    expect(answer.startsWith("[Answered by a copy of B's conversation taken at ")).toBe(true)
    expect(answer).toMatch(/^\[Answered by a copy of B's conversation taken at \d\d:\d\d\]\nx$/)
    // A hora local da pergunta.
    const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    expect([hhmm(antes), hhmm(new Date())]).toContain(answer.match(/at (\d\d:\d\d)\]/)![1])
  }, 20000)

  it('fim do turno principal: o terminal copiado recebe o aviso', async () => {
    const lb = await startBusy(b)
    const res = ask(a, 'B', 'qual a porta?')
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].answer('x')
    expect((await res).statusCode).toBe(200)
    // Trabalhando: o aviso espera o fim do turno.
    await new Promise((r) => setTimeout(r, 50))
    expect(temAviso(lb)).toBe(false)
    await endTurn(lb)
    await waitUntil(() => userTexts(lb).includes(avisoDe('A', 'qual a porta?', 'x')))
  }, 20000)

  it('turno principal que termina antes de a cópia responder: o aviso sai mesmo assim', async () => {
    const lb = await startBusy(b)
    const res = ask(a, 'B', 'qual a porta?')
    await waitUntil(() => fakes[0]?.sends.length === 1)
    await endTurn(lb)
    await new Promise((r) => setTimeout(r, 50))
    // Livre (o fim do turno do operador deixa a sessão em needs_attention, que também é livre).
    expect(['idle', 'needs_attention']).toContain(mgr.get(lb)?.status)
    fakes[0].answer('x')
    expect((await res).statusCode).toBe(200)
    await waitUntil(() => userTexts(lb).includes(avisoDe('A', 'qual a porta?', 'x')))
  }, 20000)

  it('resultado de tarefa e aviso da cópia pendentes juntos: os dois chegam', async () => {
    const lb = await startBusy(b)
    const res = ask(a, 'B', 'qual a porta?')
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].answer('x')
    expect((await res).statusCode).toBe(200)
    // Uma tarefa que B delegou terminou enquanto ele trabalhava.
    const tasks = createTasksService(db)
    const { id } = tasks.create(b.id, a.id, 'trabalho de A', 'in_progress', 'claude')
    tasks.setResult(id, 'completed', 'feito')
    tasks.setNotify([id], 'pending')
    await endTurn(lb)
    await waitUntil(() => userTexts(lb).some((t) => t.startsWith(TASK_RESULT_PREFIX)))
    await waitUntil(() => userTexts(lb).includes(avisoDe('A', 'qual a porta?', 'x')))
  }, 20000)

  it('a vaga da cópia ocupada: a segunda pergunta recebe o texto claro', async () => {
    await startBusy(b)
    const primeira = ask(a, 'B', 'um')
    pendentes.push(primeira)
    await waitUntil(() => fakes[0]?.sends.length === 1)
    const r = await ask(a, 'B', 'dois')
    expect(r.statusCode).toBe(400)
    expect(r.json().error).toBe('busy answering another question; retry later or use dispatch_task')
    fakes[0].answer('x')
    expect((await primeira).statusCode).toBe(200)
  }, 20000)

  it('o único terminal ocupado é o próprio que pergunta: recusa sem cópia', async () => {
    await startBusy(b)
    const r = await ask(b, 'B', 'eu mesmo?', { fromEngine: 'claude' })
    expect(r.statusCode).toBe(400)
    expect(r.json().error).toMatch(/no other engine or tab/i)
    expect(fakes).toHaveLength(0)
  }, 20000)

  it('quem pergunta é desconhecido (sem projeto de origem): a resposta volta, o aviso não sai', async () => {
    const lb = await startBusy(b)
    const res = app.inject({ method: 'POST', url: '/api/hermes/ask', payload: { toProjectName: 'B', question: 'qual a porta?' } })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].answer('x')
    const r = await res
    expect(r.statusCode).toBe(200)
    expect(r.json().answer).toMatch(/\]\nx$/)
    await endTurn(lb)
    await new Promise((res2) => setTimeout(res2, 100))
    expect(temAviso(lb)).toBe(false)
  }, 20000)

  it('alvo ocioso: como hoje, sem cópia e sem aviso', async () => {
    const lb = await startIdle(b)
    const r = await ask(a, 'B', 'como vai?', { fromEngine: 'claude' })
    expect(r.statusCode).toBe(200)
    expect(r.json().answer).toMatch(/^eco: \[Question from agent of A\]: como vai\?/)
    await new Promise((res) => setTimeout(res, 50))
    expect(fakes).toHaveLength(0)
    expect(temAviso(lb)).toBe(false)
  }, 20000)

  it('a pergunta offline feita durante outra guarda o nível seguinte', async()=>{
    const id=await startIdle(b)
    pendentes.push(ask(a,b.name,'demorada',{fromEngine:'claude'}))
    await waitUntil(()=>mgr.get(id)?.status==='working')
    const c=projects.create({name:'C',path:pasta('c')})
    const response=await ask(b,c.name,'pendente?',{fromEngine:'claude'})
    expect(response.json().answer).toContain('offline')
    expect(createTasksService(db).list()).toMatchObject([{kind:'question',askLevel:2,status:'queued'}])
    await endTurn(id)
  })

  it('pergunta de nível 5: recusada com o texto de profundidade', async () => {
    // P1 → P2 → P3 → P4 → P5 em cadeia (níveis 1 a 4): cada um responde num turno
    // que fica aberto ("demorada") e, enquanto isso, pergunta ao seguinte.
    const ps = [1, 2, 3, 4, 5, 6].map((n) => projects.create({ name: `P${n}`, path: pasta(`p${n}`) }))
    const ids: string[] = []
    for (const p of ps.slice(1, 5)) ids.push(await startIdle(p))
    for (let i = 0; i < 4; i++) {
      pendentes.push(ask(ps[i], ps[i + 1].name, `demorada ${i + 1}`, { fromEngine: 'claude' }))
      await waitUntil(() => mgr.get(ids[i])?.status === 'working')
    }
    const r = await ask(ps[4], 'P6', 'mais uma?', { fromEngine: 'claude' })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({
      refused: true, reason: 'depth',
      message: 'Refused: this chain of questions is already 4 levels deep. Answer with what you know or use dispatch_task.',
    })
    // O nível 4 passou (P5 está trabalhando na pergunta de P4), e o nível 5 não foi a lugar nenhum.
    expect(mgr.get(ids[3])?.status).toBe('working')
    // Um motor que não existe não fura a profundidade: vale o maior nível do projeto.
    const bogus = await ask(ps[4], 'P6', 'mais uma?', { fromEngine: 'bogus' })
    expect(bogus.statusCode).toBe(200)
    expect(bogus.json()).toMatchObject({ refused: true, reason: 'depth' })

    // Acabou o turno da pergunta de nível 4: P5 já não responde a nada, e a
    // próxima pergunta dele abre cadeia nova (P6 está offline: fica guardada, no nível 1).
    await endTurn(ids[3])
    expect((await pendentes[3] as { statusCode: number }).statusCode).toBe(200)
    const nova = await ask(ps[4], 'P6', 'mais uma?', { fromEngine: 'claude' })
    expect(nova.statusCode).toBe(200)
    const guardadas = createTasksService(db).list()
    expect(guardadas).toMatchObject([{ kind: 'question', status: 'queued', askLevel: 1 }])
    expect(nova.json()).toEqual({ answer: offlineQuestionText('P6', guardadas[0].id) })
  }, 30000)
})

/**
 * A pergunta a um terminal offline fica guardada, e quem pergunta sabe na hora.
 * O app real com o manager e a CLI falsa, os ganchos ligados como em index.ts.
 */
describe('terminal offline: a pergunta guardada e o último motor', () => {
  const ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDINEI_CLAUDE_BIN', 'CLAUDINEI_CODEX_BIN', 'CLAUDINEI_KIMI_BIN'] as const
  let envAntes: Record<string, string | undefined>
  let tmp: string
  let mgr: SessionManager
  const answers = new Map<string, string>()
  let sent: Array<{ localId: string; text: string }>
  let a: Project, b: Project

  const tasks = () => createTasksService(db)
  const pasta = (n: string) => { const p = join(tmp, n); mkdirSync(p); return p }
  const ask = (question: string, extra: object = {}) => app.inject({
    method: 'POST', url: '/api/hermes/ask',
    payload: { fromProjectId: a.id, fromEngine: 'claude', toProjectName: 'Destino', question, ...extra },
  })
  const dispatch = (description: string) => app.inject({
    method: 'POST', url: '/api/orchestrator/dispatch',
    payload: { fromProjectId: a.id, fromEngine: 'claude', toProjectName: 'Destino', description },
  })
  /** Sessão de antes, sem processo. */
  const session = (p: Project, engine: string, status = 'stopped', endedAt: string | null = '2026-12-01 10:00:00') =>
    db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, turn_ended_at) VALUES (?, ?, ?, ?, ?)`)
      .run(`${p.id}-${engine}`, p.id, engine, status, endedAt)

  beforeEach(async () => {
    envAntes = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
    tmp = mkdtempSync(join(tmpdir(), 'ask-offline-'))
    process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude')
    process.env.CODEX_HOME = join(tmp, 'codex')
    // "Instalado" é o binário existir: aponta para o Node.
    process.env.CLAUDINEI_CLAUDE_BIN = process.execPath
    process.env.CLAUDINEI_CODEX_BIN = process.execPath
    db = openDb(':memory:')
    sent = []
    answers.clear()
    let nextSend: NextSend | undefined
    let taskWake: TaskWake | undefined
    mgr = createSessionManager({
      db, sessionFactory: fakeFactory,
      broadcast: (m: any) => {
        const text = m.type === 'session_event' && m.event?.kind === 'user' ? m.event.message?.content?.[0]?.text : undefined
        if (m.type === 'session_event' && m.event?.kind === 'assistant') answers.set(m.localId, m.event.message.content[0].text)
        if (text) sent.push({ localId: m.localId, text })
      },
      onSessionAvailable: (projectId, ctx) => { if (ctx && nextSend) nextSend.onSessionAvailable({ projectId, ...ctx }) },
      onTurnResult: (projectId, engine, info) => taskWake?.onTurnResult(projectId, engine, info),
      onSessionEnded: (projectId, engine) => taskWake?.onSessionEnded(projectId, engine),
    })
    app = await buildApp({
      config: loadConfig({}), db, manager: mgr,
      onNextSendReady: (n) => { nextSend = n },
      onTaskWakeReady: (w) => { taskWake = w },
    })
    const projects = createProjectsService(db)
    a = projects.create({ name: 'Origem', path: pasta('a') })
    b = projects.create({ name: 'Destino', path: pasta('b'), engines: ['claude', 'codex'] })
  })

  afterEach(async () => {
    await mgr.stopAll()
    await app.close()
    for (const k of ENV_KEYS) {
      if (envAntes[k] === undefined) delete process.env[k]
      else process.env[k] = envAntes[k]
    }
    rmSync(tmp, { recursive: true, force: true })
  })

  it.each([undefined,'claude'])('executor pode perguntar ao solicitante, motor %s', async toEngine=>{
    const mother = tasks().create(b.id,a.id,'pedido','in_progress','claude')
    tasks().setToEngine(mother.id,'claude')
    const q = await ask('esclareça',{toEngine})
    expect(q.json().answer).toContain('offline')
    const target = mgr.start(b,{engine:'claude'}).localId
    await waitUntil(()=>tasks().list().some(t=>t.kind==='question' && t.status==='completed'))
    expect((await ask('agora?',{toEngine})).json().answer).toContain('agora?')
  })

  const sameDispatch = (source: Project, engine='claude') => app.inject({
    method:'POST',url:'/api/orchestrator/dispatch',
    payload:{fromProjectId:source.id,fromEngine:engine,toProjectName:source.name,description:'revisar'},
  })

  it('não delega à própria origem quando não veio motor de destino', async()=>{
    const source=mgr.start(a,{engine:'claude'}).localId
    await waitUntil(()=>mgr.get(source)?.status==='idle')
    const res=await sameDispatch(a)
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toMatch(/no other engine or tab/i)
    expect(tasks().list()).toEqual([])
  })

  it('não enfileira pergunta ao próprio terminal offline sem motor de destino',async()=>{
    const res=await ask('eu?',{toProjectName:a.name})
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toMatch(/no other engine or tab/i)
    expect(tasks().list()).toEqual([])
  })

  it.each([true,false])('escolhe o último outro instalado, Codex ausente=%s',async absent=>{
    process.env.CLAUDINEI_KIMI_BIN=process.execPath
    if(absent) process.env.CLAUDINEI_CODEX_BIN=join(tmp,'sem-codex')
    const p=createProjectsService(db).create({name:'Três',path:pasta('t'),engines:['claude','codex','kimi']})
    session(p,'kimi','stopped','2026-12-02 10:00:00')
    session(p,'codex','stopped',absent?'2026-12-04 10:00:00':'2026-12-01 10:00:00')
    session(p,'claude','stopped','2026-12-05 10:00:00')
    const task=await sameDispatch(p)
    expect(tasks().get(task.json().id)?.requestedEngine).toBe('kimi')
    const q=await ask('aguarde',{fromProjectId:p.id,toProjectName:p.name})
    expect(q.json().answer).toContain('(kimi)')
    expect(tasks().list().every(t=>t.requestedEngine==='kimi')).toBe(true)
  })

  it('motor parado que saiu da lista do projeto não é destino, duas abas do destino exigem escolha',async()=>{
    const {createExtraTab}=await import('../src/tabs/store.js')
    session(b,'codex')
    db.prepare('UPDATE projects SET engines=? WHERE id=?').run('["claude"]',b.id)
    expect((await sameDispatch(b)).statusCode).toBe(400)
    db.prepare('UPDATE projects SET engines=? WHERE id=?').run('["claude","codex"]',b.id)
    createExtraTab(db,b.id,'codex','Outro',true)
    expect((await sameDispatch(b)).statusCode).toBe(409)
    expect(tasks().list()).toEqual([])
  })

  it('pula um livre retido por aviso e prefere um ocupado vivo ao último parado',async()=>{
    process.env.CLAUDINEI_KIMI_BIN=process.execPath
    const p=createProjectsService(db).create({name:'Três',path:pasta('t'),engines:['claude','codex','kimi']})
    const first=mgr.start(p,{engine:'codex'}).localId
    const second=mgr.start(p,{engine:'kimi'}).localId
    await waitUntil(()=>[first,second].every(id=>mgr.get(id)?.status==='idle'))
    createTerminalStateStore(db).recordUsageLimit(p.id,'codex',{resetsAt:null,origin:'operator'})
    const free=await sameDispatch(p)
    expect(tasks().get(free.json().id)?.requestedEngine).toBe('kimi')
    await waitUntil(()=>tasks().get(free.json().id)?.status==='completed')
    await mgr.stop(first)
    db.prepare("UPDATE sessions SET turn_ended_at='2099-12-01' WHERE local_id=?").run(first)
    mgr.send(second,'demorada')
    await waitUntil(()=>mgr.get(second)?.status==='working')
    const busy=await app.inject({method:'POST',url:'/api/orchestrator/dispatch',
      payload:{fromProjectId:p.id,fromEngine:'claude',toProjectName:p.name,description:'outra tarefa'}})
    expect(tasks().get(busy.json().id)).toMatchObject({status:'queued',requestedEngine:'kimi'})
  })

  it('só a origem livre: pergunta e tarefa esperam pelo outro motor',async()=>{
    const source=mgr.start(b,{engine:'codex'}).localId
    await waitUntil(()=>mgr.get(source)?.status==='idle')
    const res=await ask('revisão?',{fromProjectId:b.id,fromEngine:'codex'})
    expect(res.json().answer).toContain('offline')
    expect((await sameDispatch(b,'codex')).statusCode).toBe(200)
    expect(tasks().list()).toMatchObject(Array(2).fill({requestedEngine:'claude',status:'queued'}))
    expect(sent.some(x=>x.localId===source)).toBe(false)
  })

  it('com ambos ocupados, o primeiro a ficar livre é a origem e não recebe nada',async()=>{
    const codex=mgr.start(b,{engine:'codex'}).localId
    const claude=mgr.start(b,{engine:'claude'}).localId
    await waitUntil(()=>[claude,codex].every(id=>mgr.get(id)?.status==='idle'))
    mgr.send(codex,'demorada')
    mgr.send(claude,'demorada')
    await waitUntil(()=>[claude,codex].every(id=>mgr.get(id)?.status==='working'))
    expect((await sameDispatch(b,'codex')).statusCode).toBe(200)
    const res=await ask('revisão?',{fromProjectId:b.id,fromEngine:'codex'})
    expect(res.json().answer).toContain('busy')
    mgr.send(codex,'encerra')
    await waitUntil(()=>mgr.get(codex)?.status!=='working')
    expect(tasks().list()).toMatchObject(Array(2).fill({requestedEngine:'claude',status:'queued'}))
    mgr.send(claude,'encerra')
    await waitUntil(()=>tasks().list().every(t=>t.status==='completed'))
    expect(tasks().list().every(t=>t.toEngine==='claude')).toBe(true)
  })

  it('sem motor, usa o outro motor livre do projeto para pergunta e tarefa', async()=>{
    const target = mgr.start(b,{engine:'claude'}).localId
    await waitUntil(()=>mgr.get(target)?.status==='idle')
    const payload={fromProjectId:b.id,fromEngine:'codex',toProjectName:b.name}
    expect((await ask('outra?',payload)).json().answer).toContain('outra?')
    const res = await app.inject({method:'POST',url:'/api/orchestrator/dispatch',payload:{...payload,description:'teste'}})
    expect(tasks().get(res.json().id)?.toEngine).toBe('claude')
  })

  it('pergunta entre motores do mesmo projeto aguarda o indicado, mesmo com a origem livre', async () => {
    const source = mgr.start(b, { engine: 'codex' }).localId
    await waitUntil(() => mgr.get(source)?.status === 'idle')
    const extra = { fromProjectId: b.id, fromEngine: 'codex', toEngine: 'claude' }
    const res = await ask('pode revisar?', extra)
    expect(res.json().answer).toContain('Destino (claude) is offline')
    const [q] = tasks().list()
    expect(q).toMatchObject({ requestedEngine: 'claude', status: 'queued', kind: 'question' })
    const other = mgr.start(b, { engine: 'claude' }).localId
    await waitUntil(() => tasks().get(q.id)?.status === 'completed')
    expect(tasks().get(q.id)?.toEngine).toBe('claude')
    expect((await ask('qual versão?', extra)).json().answer).toContain('qual versão?')
    expect(answers.get(other)).toContain('qual versão?')
  })

  it('um nome repetido exige o id e não aceita destino renomeado', async () => {
    const other = createProjectsService(db).create({ name: 'Destino', path: pasta('c') })
    expect((await ask('oi?', { toProjectName: '@[Destino]#claude' })).statusCode).toBe(400)
    expect((await ask('oi?', { toProjectName: `@[Origem]:${other.id}#claude` })).statusCode).toBe(404)
    expect((await ask('oi?', { toProjectName: `@[Destino]:${other.id}#claude` })).statusCode).toBe(200)
    expect(tasks().list()).toMatchObject([{ toProjectId: other.id, requestedEngine: 'claude' }])
  })

  it('recusa destino desconhecido, conflitante ou igual à origem, sem tentar a primeira sessão livre', async () => {
    for (const extra of [{ toEngine: 'inventado' }, { toEngine: 'kimi' },
      { toProjectName: '@[Destino]#claude', toEngine: 'codex' },
      { fromProjectId: b.id, toEngine: 'claude' }]) {
      expect((await ask('oi?', extra)).statusCode).toBe(400)
    }
    expect(tasks().list()).toEqual([])
  })

  it('ask a um B offline guarda a pergunta e responde na hora', async () => {
    const res = await ask('qual a porta?')
    expect(res.statusCode).toBe(200)
    const [q, ...outras] = tasks().list()
    expect(outras).toEqual([])
    expect(res.json()).toEqual({ answer: offlineQuestionText('Destino', q.id) })
    expect(q).toMatchObject({
      kind: 'question', status: 'queued', askLevel: 1, description: 'qual a porta?',
      fromProjectId: a.id, fromEngine: 'claude', toProjectId: b.id,
    })
    // O texto diz que o operador já foi consultado: o cartão está mesmo no terminal de quem perguntou.
    const states = (await app.inject({ method: 'GET', url: '/api/terminals/state' })).json()
    expect(states).toMatchObject([{ projectId: a.id, engine: 'claude', wakeRequests: [{ projectId: b.id, requests: [{ id: q.id, kind: 'question' }] }] }])
  })

  it('o texto da pergunta guardada', () => {
    expect(offlineQuestionText('Destino', 7)).toBe(
      'Destino is offline, so there is no answer yet. Claudinei has already asked the operator for permission to wake it; do not ask again. '
      + 'Your question was saved as #7 and the answer will reach you in a Claudinei message. '
      + 'Continue with whatever does not depend on it, or end your turn.',
    )
  })

  it('sem o terminal de origem (projeto ausente, inexistente ou sem motor conhecido): o erro de hoje e nenhuma linha em tasks', async () => {
    for (const extra of [{ fromProjectId: undefined }, { fromProjectId: 9999 }, { fromEngine: undefined }]) {
      const res = await ask('oi?', extra)
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'target project has no active session' }])
    }
    expect(tasks().list()).toEqual([])
  })

  it('sem o motor de quem pergunta: vale o último dele, e com o A fechado a resposta espera por ele', async () => {
    session(a, 'claude')
    expect((await ask('qual a porta?', { fromEngine: undefined })).statusCode).toBe(200)
    const [q] = tasks().list()
    expect(q).toMatchObject({ kind: 'question', status: 'queued', fromEngine: 'claude' })
    await app.inject({ method: 'POST', url: `/api/projects/${b.id}/sessions` })
    await waitUntil(() => tasks().get(q.id)?.status === 'completed')
    expect(tasks().get(q.id)!.notify).toBe('pending')
    const states = (await app.inject({ method: 'GET', url: '/api/terminals/state' })).json()
    expect(states).toMatchObject([{ projectId: a.id, engine: 'claude', taskResults: [{ id: q.id, status: 'completed' }] }])
  })

  it('B in_terminal: o erro de hoje e nenhuma linha em tasks', async () => {
    session(b, 'claude', 'in_terminal')
    const res = await ask('oi?')
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'target project has no active session' }])
    expect(tasks().list()).toEqual([])
  })

  it('B ligado com aviso aberto: o erro de hoje e nenhuma linha em tasks', async () => {
    const { localId } = mgr.start(b)
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    createTerminalStateStore(db).markInterrupted(b.id, 'claude', localId, null)
    const res = await ask('oi?')
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toMatch(/notice open waiting for the operator/)
    expect(tasks().list()).toEqual([])
  })

  it('ask passa pelos freios: a repetição volta como refused, e a tarefa de mesmo texto não conta', async () => {
    await ask('qual a porta?')
    const [{ id }] = tasks().list()
    const res = await ask('qual a porta?')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ refused: true, reason: 'duplicate', message: `Identical question #${id} is already pending. Do not ask it again.` })
    expect(tasks().list()).toHaveLength(1)
    expect((await dispatch('qual a porta?')).json().id).toBeGreaterThan(id)
    expect((await dispatch('qual a porta?')).json()).toMatchObject({ refused: true, reason: 'duplicate' })
  })

  it('ask passa pelos freios: o corte por falhas volta como refused e não guarda nada', async () => {
    for (let i = 0; i < 3; i++) tasks().setResult(tasks().create(a.id, b.id, `t${i}`, 'in_progress', 'claude').id, 'failed', 'quebrou')
    const res = await ask('qual a porta?')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ refused: true, reason: 'breaker' })
    expect(tasks().list()).toHaveLength(3)
  })

  it('list_projects: o último motor só dos offline que já foram usados', async () => {
    const lastEngine = async () => (await app.inject({ method: 'GET', url: '/api/hermes/projects' })).json()
      .find((p: { id: number }) => p.id === b.id).lastEngine
    expect(await lastEngine()).toBeUndefined()
    session(b, 'codex')
    expect(await lastEngine()).toBe('Codex')
    // Aberto no terminal embutido, não está offline.
    session(b, 'claude', 'in_terminal')
    expect(await lastEngine()).toBeUndefined()
    db.prepare(`DELETE FROM sessions WHERE status='in_terminal'`).run()
    mgr.start(b)
    expect(await lastEngine()).toBeUndefined()
  })

  it('list_projects: o motor que morreu ao subir não vira o último usado', async () => {
    session(b, 'codex')
    await ask('crash')
    const [{ id }] = tasks().list()
    const res = await app.inject({
      method: 'POST', url: `/api/projects/${a.id}/terminals/claude/wake-request`,
      payload: { projectId: b.id, action: 'wake', ids: [id], engine: 'claude' },
    })
    expect(res.statusCode).toBe(200)
    await waitUntil(() => !mgr.hasActiveSession(b.id))
    expect(tasks().get(id)).toMatchObject({ status: 'queued' })
    const list = (await app.inject({ method: 'GET', url: '/api/hermes/projects' })).json()
    expect(list.find((p: { id: number }) => p.id === b.id).lastEngine).toBe('Codex')
  })

  it('ponta a ponta: pergunta guardada, acordar, resposta chega ao A como Question #N ... answered', async () => {
    const la = mgr.start(a).localId
    await waitUntil(() => mgr.get(la)?.status === 'idle')
    await ask('qual a porta?')
    const [{ id }] = tasks().list()
    const res = await app.inject({
      method: 'POST', url: `/api/projects/${a.id}/terminals/claude/wake-request`,
      payload: { projectId: b.id, action: 'wake', ids: [id], engine: 'claude' },
    })
    expect(res.statusCode).toBe(200)
    await waitUntil(() => sent.some((s) => s.localId === la && s.text.startsWith(TASK_RESULT_PREFIX)))
    const aviso = sent.find((s) => s.localId === la && s.text.startsWith(TASK_RESULT_PREFIX))!.text
    expect(aviso).toMatch(new RegExp(`Question #${id} sent to Destino answered\\.\\neco: \\[Question from agent of Origem\\]: qual a porta\\?`))
    expect(tasks().get(id)).toMatchObject({ status: 'completed', toEngine: 'claude' })
    // Depois de responder, o B continua ligado.
    expect(mgr.hasActiveSession(b.id)).toBe(true)
  }, 20000)
})

/**
 * O prazo da cópia é um orçamento só: a leitura do pacote do turno gasta dos
 * mesmos 120 s, e a cópia recebe o que sobra. A rota sozinha, com o manager e
 * a cópia falsos (o prazo e a leitura do pacote injetados).
 */
describe('ask_agent: o prazo da cópia conta a leitura do pacote', () => {
  const montar = async (opts: {
    budget: number; readMs: number; engine?: string
    answer?: () => Promise<{ answer: string; takenAt: string }>
  }) => {
    const db2 = openDb(':memory:')
    const ps = createProjectsService(db2)
    const pa = ps.create({ name: 'A', path: mkdtempSync(join(tmpdir(), 'ask-prazo-')) })
    ps.create({ name: 'B', path: mkdtempSync(join(tmpdir(), 'ask-prazo-')) })
    const prazos: number[] = []
    const avisos: unknown[] = []
    let leituras = 0
    const manager = {
      isShuttingDown: () => false,
      list: () => [],
      askTarget: () => ({ busy: true, localId: 'L', engine: opts.engine ?? 'claude', engineSessionId: 'sid', turnStartedAt: 1 }),
      askAgent: async () => { throw new Error('não devia chegar ao principal') },
    } as unknown as SessionManager
    const srv = Fastify()
    registerHermesRoutes(srv, {
      db: db2, manager,
      branch: () => ({
        answerAsCopy: async (_p: number, _e: string, _q: string, o: { timeoutMs: number }) => {
          prazos.push(o.timeoutMs)
          return opts.answer ? opts.answer() : { answer: 'x', takenAt: new Date().toISOString() }
        },
      }),
      copyNotices: { add: (...a: unknown[]) => { avisos.push(a) } },
      copyTimeoutMs: opts.budget,
      readPacket: () => { leituras++; return new Promise((r) => setTimeout(() => r('PKT'), opts.readMs)) },
    })
    await srv.ready()
    const res = await srv.inject({ method: 'POST', url: '/api/hermes/ask', payload: { fromProjectId: pa.id, toProjectName: 'B', question: 'q' } })
    await srv.close()
    return { res, prazos, avisos, leituras }
  }

  it('a cópia recebe o que sobrou do prazo depois do pacote', async () => {
    const { res, prazos } = await montar({ budget: 2000, readMs: 200 })
    expect(res.statusCode).toBe(200)
    expect(prazos).toHaveLength(1)
    expect(prazos[0]).toBeGreaterThan(0)
    expect(prazos[0]).toBeLessThanOrEqual(1800 + 20)
  })

  it('o pacote que estoura o prazo inteiro: falha com o texto do prazo, sem abrir a cópia', async () => {
    const t0 = Date.now()
    const { res, prazos } = await montar({ budget: 100, readMs: 1000 })
    expect(Date.now() - t0).toBeLessThan(900)
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('timed out waiting for the copy to answer')
    expect(prazos).toEqual([])
  })

  it('Kimi ocupado: falha como antes, sem ler o pacote do turno nem abrir a cópia', async () => {
    const { res, prazos, leituras } = await montar({ budget: 2000, readMs: 10, engine: 'kimi' })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('target agent is busy; try again shortly')
    expect(leituras).toBe(0)
    expect(prazos).toEqual([])
  })

  it('a cópia sem resposta (turno sem texto): 400 legível, e o aviso ao principal não sai', async () => {
    const { res, avisos } = await montar({
      budget: 2000, readMs: 10, answer: async () => { throw new Error(COPY_EMPTY_MESSAGE) },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe("the copy of the target's conversation returned no answer; retry later or use dispatch_task")
    expect(avisos).toEqual([])
  })

  it('a cópia que responde: o aviso ao principal sai uma vez', async () => {
    const { res, avisos } = await montar({ budget: 2000, readMs: 10 })
    expect(res.statusCode).toBe(200)
    expect(avisos).toHaveLength(1)
  })
})
