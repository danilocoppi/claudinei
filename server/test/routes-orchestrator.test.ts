import { fakeProbes } from './fake-probes.js'
import { denyLimits } from './denied-limits.js'
import { onTestFinished, describe, it, expect, beforeEach, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { goalContinueText } from '../src/goal/texts.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { setImmediate as afterDispatch } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrchestratorHooks } from '../src/routes/orchestrator.js'
import type { NextSend } from '../src/queue/next-send.js'
import type { OperatorQueueService } from '../src/queue/operator-queue.js'
import { createTasksService } from '../src/tasks.js'
import { createTerminalStateStore } from '../src/restart/terminal-state.js'
import { offlineQuestionText, offlineTaskNote, TASK_CONTRACT } from '../src/delegate/texts.js'

fakeProbes('metadata')

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const FAKE_CODEX = join(__dirname, 'fake-codex.mjs')
/** Com `--init-tardio`, o CLI falso só manda o init junto da 1ª mensagem: a sessão fica em `starting`, como a revivida na CLI real. */
let cliArgs = [FAKE]
/** A próxima sessão nasce com o Codex falso. */
let codex = false
/** Quantas sessões subiram. */
let subidas = 0
const fakeFactory = (opts: SessionOptions) => {
  subidas++
  if (codex) return new CodexSession({ ...opts, binOverride: process.execPath, extraArgsOverride: [FAKE_CODEX,...(opts.terminalMarker?.split(':').length===4?['--thread='+opts.terminalMarker.split(':')[3]]:[])] })
  return new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: cliArgs })
}

const waitUntil = (cond: () => boolean) => vi.waitUntil(cond, { timeout: 5000, interval: 20 })

function holdSlowTurn() {
  const release = join(mkdtempSync(join(tmpdir(), 'turn-')), 'release')
  cliArgs.push('--release-file=' + release)
  return () => writeFileSync(release, '')
}

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let fromId: number
let toId: number
let broadcasts: object[]
let manager: ReturnType<typeof createSessionManager>
let orchestrator: OrchestratorHooks | undefined
let mgrBroadcasts: any[]

beforeEach(async () => {
  cliArgs = [FAKE]
  codex = false
  subidas = 0
  db = openDb(':memory:')
  broadcasts = []
  mgrBroadcasts = []
  // Mesma amarração de index.ts: o manager nasce antes do orchestrator, da fila
  // e do árbitro existirem, então os ganchos leem referências mutáveis que os
  // on…Ready preenchem assim que buildApp registra as rotas.
  orchestrator = undefined
  let nextSend: NextSend | undefined
  let queue: OperatorQueueService | undefined
  manager = createSessionManager({
    db, sessionFactory: fakeFactory, broadcast: (m) => mgrBroadcasts.push(m),
    onSessionAvailable: (projectId, ctx) => {
      if (ctx && nextSend) nextSend.onSessionAvailable({ projectId, ...ctx })
      else orchestrator?.drain(projectId)
    },
    onTurnResult: (projectId, engine, info) => queue?.onTurnResult(projectId, engine, info),
    onSessionDied: (projectId, engine) => queue?.onSessionDied(projectId, engine),
  })
  app = await buildApp({
    config: loadConfig({}), db, manager,
    wsHub: { broadcast: (m: object) => broadcasts.push(m), register: () => {} } as any,
    onOrchestratorReady: (o) => { orchestrator = o },
    onNextSendReady: (n) => { nextSend = n },
    onQueueReady: (q) => { queue = q },
  })

  onTestFinished(async () => {
    await manager.stopAll()
    // onStarted e o novo dreno depois de uma falha usam setImmediate.
    await afterDispatch()
    await app.close()
    db.close()
  })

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

describe('rotas orchestrator', () => {
  it('orçamento de uma cadeia soma as filhas uma vez e pode ser ampliado', async () => {
    const tasks = createTasksService(db)
    const root = tasks.create(null, fromId, 'raiz', 'in_progress').id
    tasks.setToEngine(root, 'claude')
    const child = tasks.create(fromId, toId, 'anterior', 'in_progress', 'claude', { rootTaskId: root, parentTaskId: root, depth: 1 })
    tasks.setResult(child.id, 'completed', 'feito', 100)
    const url = '/api/task-cost/' + root
    const limit = (n:number) => app.inject({ method:'PUT', url, payload:{limit:n} })
    expect((await limit(-1)).statusCode).toBe(400)
    expect((await limit(100)).json().limit).toBe(100)
    const costs = (await app.inject({ method:'GET', url })).json()
    expect(costs.rows.map((r:{tokens:number}) => r.tokens)).toEqual([null,100])
    const send = () => app.inject({method:'POST',url:'/api/orchestrator/dispatch',payload:{
      fromProjectId:fromId,fromEngine:'claude',toProjectName:'Destino',description:'nova'}})
    expect((await send()).json().reason).toBe('budget')
    await limit(200)
    expect((await send()).json().id).toBeTruthy()
  })
  it('orçamento recusa nova delegação após o limite sem parar a tarefa atual', async () => {
    const prev = process.env.CLAUDINEI_CHAIN_TOKEN_BUDGET
    process.env.CLAUDINEI_CHAIN_TOKEN_BUDGET = '100'
    try {
      const isolated = await buildApp({ config: loadConfig({}), db, manager })
      const tasks = createTasksService(db)
      const root = tasks.create(null, fromId, 'raiz', 'in_progress').id
      tasks.setToEngine(root, 'claude')
      const child = tasks.create(fromId, toId, 'anterior', 'in_progress', 'claude', { rootTaskId: root, parentTaskId: root, depth: 1 })
      tasks.setResult(child.id, 'completed', 'feito', 100)
      const result = await isolated.inject({ method: 'POST', url: '/api/orchestrator/dispatch',
        payload: { fromProjectId: fromId, fromEngine: 'claude', toProjectName: 'Destino', description: 'nova' } })
      expect(result.json()).toMatchObject({ refused: true, reason: 'budget' })
      expect(tasks.get(root)?.status).toBe('in_progress')
      await isolated.close()
    } finally {
      if (prev === undefined) delete process.env.CLAUDINEI_CHAIN_TOKEN_BUDGET
      else process.env.CLAUDINEI_CHAIN_TOKEN_BUDGET = prev
    }
  })
  it('não repete uma tarefa pendente e busca só resultados do projeto de destino', async () => {
    const payload = { fromProjectId: fromId, fromEngine: 'claude', toProjectName: 'Destino', description: 'Conferir cache' }
    const dispatch = () => app.inject({ method: 'POST', url: '/api/orchestrator/dispatch', payload })
    const { id } = (await dispatch()).json()
    expect((await dispatch()).json()).toMatchObject({ refused: true, reason: 'duplicate' })
    const tasks = createTasksService(db)
    tasks.setResult(id, 'completed', 'feito', 51)
    expect(tasks.spentInRoot(id)).toBe(51)
    const memory = async (p: number) => (await app.inject({ method: 'GET', url: '/api/orchestrator/memory?projectId=' + p + '&query=cache' })).json()
    expect(await memory(fromId)).toEqual([])
    expect(await memory(toId)).toMatchObject([{ id, summary: 'feito' }])
    expect((await dispatch()).json().id).toBeGreaterThan(id)
  })
  it('POST /api/orchestrator/dispatch happy path: cria tarefa e, após resposta do alvo, ela fica completed', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })

    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'faça algo' },
    })
    expect(res.statusCode).toBe(200)
    const { id } = res.json()
    expect(typeof id).toBe('number')

    // logo após o dispatch a tarefa está in_progress
    const rowNow = db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any
    expect(rowNow.status).toBe('in_progress')
    expect(broadcasts.some((b: any) => b.type === 'task_update' && b.task.id === id && b.task.status === 'in_progress')).toBe(true)

    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any
      return row?.status === 'completed'
    })
    const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any
    expect(row.result).toMatch(/eco: \[Task from Origem\]: faça algo/)
    expect(broadcasts.some((b: any) => b.type === 'task_update' && b.task.id === id && b.task.status === 'completed')).toBe(true)

    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('POST /api/orchestrator/dispatch com projeto alvo desconhecido retorna 404', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Não Existe', description: 'faça algo' },
    })
    expect(res.statusCode).toBe(404)
    expect(res.json().error).toBeTruthy()
  })

  it('POST /api/orchestrator/dispatch sem sessão ativa no alvo: cria a tarefa como queued (não falha)', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'faça algo' },
    })
    expect(res.statusCode).toBe(200)
    const { id } = res.json()
    const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any
    expect(row.status).toBe('queued')
    expect(row.result).toBeNull()
    expect(broadcasts.some((b: any) => b.type === 'task_update' && b.task.id === id && b.task.status === 'queued')).toBe(true)
  })

  it('POST /api/orchestrator/dispatch com alvo ocupado (working): cria a tarefa como queued', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'idle')

    // ocupa o alvo com um turno "demorada" (nunca emite result sozinho, só via interrupt)
    manager.send(localId, 'tarefa demorada')
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'working')

    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'faça algo' },
    })
    expect(res.statusCode).toBe(200)
    const { id } = res.json()
    const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any
    expect(row.status).toBe('queued')

    await manager.interrupt(localId)
    await manager.stop(localId)
  })

  it('fila: alvo ocupado libera (interrupt) → a queued é entregue automaticamente e conclui', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'idle')

    manager.send(localId, 'tarefa demorada')
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'working')

    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'faça algo' },
    })
    const { id } = res.json()
    expect((db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any).status).toBe('queued')

    await manager.interrupt(localId)

    // o fake responde em eco quase instantaneamente: a transição queued→in_progress→completed
    // pode acontecer inteira entre dois polls do waitUntil, então em vez de tentar flagrar o
    // estado transiente in_progress via polling, esperamos o estado final e conferimos pelo
    // histórico de broadcasts (que registra as transições na ordem em que aconteceram) que
    // a entrega passou por in_progress antes de completar.
    await waitUntil(() => (db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any)?.status === 'completed')
    const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any
    expect(row.result).toMatch(/eco: \[Task from Origem\]: faça algo/)
    expect(broadcasts.some((b: any) => b.type === 'task_update' && b.task.id === id && b.task.status === 'in_progress')).toBe(true)
    expect(broadcasts.some((b: any) => b.type === 'task_update' && b.task.id === id && b.task.status === 'completed')).toBe(true)

    await manager.stop(localId)
  })

  it('fila: duas tarefas para o mesmo alvo drenam em sequência (FIFO), a 2ª só entrega após a 1ª concluir', async () => {
    const release = holdSlowTurn()
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'idle')

    manager.send(localId, 'tarefa demorada')
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'working')

    // A primeira só termina quando já observamos a segunda na fila.
    const res1 = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'devagar primeira' },
    })
    const res2 = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'segunda' },
    })
    const id1 = res1.json().id
    const id2 = res2.json().id
    expect((db.prepare('SELECT status FROM tasks WHERE id=?').get(id1) as any).status).toBe('queued')
    expect((db.prepare('SELECT status FROM tasks WHERE id=?').get(id2) as any).status).toBe('queued')

    await manager.interrupt(localId)

    // a 1ª é entregue (in_progress) enquanto ainda está "devagar"; a 2ª segue queued
    await waitUntil(() => (db.prepare('SELECT status FROM tasks WHERE id=?').get(id1) as any)?.status === 'in_progress')
    expect((db.prepare('SELECT status FROM tasks WHERE id=?').get(id2) as any).status).toBe('queued')

    release()
    await waitUntil(() => (db.prepare('SELECT status FROM tasks WHERE id=?').get(id1) as any)?.status === 'completed')

    // agora a 2ª é entregue sozinha (encadeado pelo status do alvo) e completa
    await waitUntil(() => (db.prepare('SELECT status FROM tasks WHERE id=?').get(id2) as any)?.status === 'completed')
    const row2 = db.prepare('SELECT * FROM tasks WHERE id=?').get(id2) as any
    expect(row2.result).toMatch(/eco: \[Task from Origem\]: segunda/)

    await manager.stop(localId)
  })

  it('GET /api/orchestrator/tasks lista tarefas, mais novas primeiro', async () => {
    await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'primeira' },
    })
    await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: toId, toProjectName: 'Origem', description: 'segunda' },
    })
    const res = await app.inject({ method: 'GET', url: '/api/orchestrator/tasks' })
    expect(res.statusCode).toBe(200)
    const list = res.json()
    expect(list).toHaveLength(2)
    expect(list[0].description).toBe('segunda')
    expect(list[0].fromProjectName).toBe('Destino')
    expect(list[0].toProjectName).toBe('Origem')
  })
})

describe('engine de quem despachou → quem executou', () => {
  it('dispatch com fromEngine válido grava; a entrega grava a engine da sessão que recebeu', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })

    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'quem executa?', fromEngine: 'codex' },
    })
    const { id } = res.json()
    // fromEngine persistido; toEngine = engine da sessão entregue (fakeFactory nasce como claude)
    const row = db.prepare('SELECT from_engine, to_engine FROM tasks WHERE id=?').get(id) as any
    expect(row.from_engine).toBe('codex')
    expect(row.to_engine).toBe('claude')
    // e o GET expõe no shape camelCase
    const list = (await app.inject({ method: 'GET', url: '/api/orchestrator/tasks' })).json() as any[]
    const task = list.find((t) => t.id === id)
    expect(task).toMatchObject({ fromEngine: 'codex', toEngine: 'claude' })

    await waitUntil(() => (db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any)?.status === 'completed')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('fromEngine desconhecido (não registrado) é descartado → null', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'x', fromEngine: 'engine-fake' },
    })
    const { id } = res.json()
    const row = db.prepare('SELECT from_engine FROM tasks WHERE id=?').get(id) as any
    expect(row.from_engine).toBeNull()
  })

  it('task ainda na fila (sem sessão ativa) não tem toEngine até ser entregue', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'espera', fromEngine: 'claude' },
    })
    const { id } = res.json()
    const row = db.prepare('SELECT status, from_engine, to_engine FROM tasks WHERE id=?').get(id) as any
    expect(row).toMatchObject({ status: 'queued', from_engine: 'claude', to_engine: null })
  })
})

describe('drain e o árbitro do próximo envio', () => {
  /** Textos que entraram no chat do alvo, na ordem (eco do usuário). */
  const userTexts = (localId: string) => mgrBroadcasts
    .filter((b) => b.type === 'session_event' && b.localId === localId && b.event?.kind === 'user')
    .map((b) => String(b.event.message?.content?.[0]?.text ?? ''))
    .filter((t) => t)
  const statusOf = (localId: string) => manager.get(localId)?.status

  const startIdle = async () => {
    const { localId } = (await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })).json()
    await waitUntil(() => statusOf(localId) === 'idle')
    // O "livre" do arranque já passou pelo árbitro.
    await afterDispatch()
    return localId as string
  }

  it('uma recusa passageira antes do envio conserva a tarefa sem repetir o despacho',async()=>{
    const {UserError}=await import('../src/user-error.js')
    const id=await startIdle()
    const send=vi.spyOn(manager.liveSession(id)!,'send').mockImplementation(()=>{throw new UserError('engine_missing','temporário')})
    const tasks=createTasksService(db)
    const task=tasks.create(fromId,toId,'aguarda','queued',null)
    expect(orchestrator!.drain(toId)).toBe(false)
    await afterDispatch()
    expect(tasks.get(task.id)?.status).toBe('queued')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('drain devolve true quando entrega e false quando não há nada', async () => {
    expect(orchestrator).toBeDefined()
    // Sem sessão.
    expect(orchestrator!.drain(toId)).toBe(false)
    const localId = await startIdle()
    // Sessão livre, nada na fila.
    expect(orchestrator!.drain(toId)).toBe(false)
    const tasks = createTasksService(db)
    const { id } = tasks.create(fromId, toId, 'direto', 'queued', null)
    expect(orchestrator!.drain(toId)).toBe(true)
    expect(tasks.get(id)?.status).toBe('in_progress')
    // A sessão está ocupada com a tarefa: a próxima espera.
    const { id: id2 } = tasks.create(fromId, toId, 'depois', 'queued', null)
    expect(orchestrator!.drain(toId)).toBe(false)
    expect(tasks.get(id2)?.status).not.toBe('failed')
    // Com o local id de outra sessão (ou de nenhuma), não entrega.
    await waitUntil(() => tasks.get(id2)?.status === 'completed')
    expect(orchestrator!.drain(toId, 'nao-existe')).toBe(false)
    await manager.stop(localId)
  })

  it('tarefa de outro agente espera a fila do operador (lugar 3 antes do 5)', async () => {
    const release = holdSlowTurn()
    const localId = await startIdle()
    manager.send(localId, 'devagar primeiro')
    expect(statusOf(localId)).toBe('working')
    // Um item na fila do operador e uma tarefa de outro agente, os dois esperando.
    const q = await app.inject({ method: 'POST', url: `/api/projects/${toId}/terminals/claude/queue`, payload: { text: 'da fila' } })
    expect(q.statusCode).toBe(201)
    const { id } = (await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'tarefa' },
    })).json()
    expect((db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any).status).toBe('queued')

    release()
    await waitUntil(() => (db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any)?.status === 'completed')
    const texts = userTexts(localId)
    expect(texts.indexOf('da fila')).toBeGreaterThan(-1)
    expect(texts.indexOf('da fila')).toBeLessThan(texts.indexOf(`[Task from Origem]: tarefa${TASK_CONTRACT}`))
    await manager.stop(localId)
  })

  it('com o aviso do limite de uso aberto, a tarefa de outro agente espera (drain pula a sessão livre)', async () => {
    const localId = await startIdle()
    createTerminalStateStore(db).recordUsageLimit(toId, 'claude', { resetsAt: Math.floor(Date.now() / 1000) + 3600, origin: 'operator' })
    const { id } = (await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'tarefa' },
    })).json()
    await afterDispatch()
    expect((db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any).status).toBe('queued')
    expect(statusOf(localId)).toBe('idle')
    expect(userTexts(localId)).toEqual([])
    await manager.stop(localId)
  })

  it('com o aviso aberto, a tarefa de outro agente espera; fechar o aviso entrega', async () => {
    const localId = await startIdle()
    createTerminalStateStore(db).markInterrupted(toId, 'claude', localId, null)
    const { id } = (await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: fromId, toProjectName: 'Destino', description: 'tarefa' },
    })).json()
    await afterDispatch()
    expect((db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any).status).toBe('queued')
    expect(statusOf(localId)).toBe('idle')

    const res = await app.inject({ method: 'DELETE', url: `/api/projects/${toId}/terminals/claude/interruption` })
    expect(res.statusCode).toBe(200)
    await waitUntil(() => (db.prepare('SELECT status FROM tasks WHERE id=?').get(id) as any)?.status === 'completed')
    await manager.stop(localId)
  })
})

describe('terminal que sobe recebe o que espera por ele', () => {
  /** Textos que entraram no chat; só o Destino sobe nestes testes. */
  const userTexts = () => mgrBroadcasts
    .filter((b) => b.type === 'session_event' && b.event?.kind === 'user')
    .map((b) => String(b.event.message?.content?.[0]?.text ?? ''))
    .filter((t) => t)
  const queued = (description: string) => createTasksService(db).create(fromId, toId, description, 'queued', 'claude').id
  const statusOfTask = (id: number) => createTasksService(db).get(id)?.status
  /** A sessão anterior do Destino, parada. */
  const stopped = () => {
    db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status) VALUES ('ant', ?, 'claude', 'stopped')`).run(toId)
    return 'ant'
  }
  const revive = (localId: string) => app.inject({ method: 'POST', url: `/api/sessions/${localId}/revive` })

  beforeEach(() => { cliArgs = [FAKE, '--init-tardio'] })

  it('revive entrega o pedido deixado na fila sem ninguém escrever', async () => {
    const localId = stopped()
    const id = queued('pedido guardado')
    createTasksService(db).park([id])
    const res = await revive(localId)
    expect([res.statusCode, res.json().status]).toEqual([200, 'starting'])
    await waitUntil(() => statusOfTask(id) === 'completed')
    expect(userTexts()).toEqual([`[Task from Origem]: pedido guardado${TASK_CONTRACT}`])
  })

  it('start entrega a fila do operador antes do pedido de outro agente', async () => {
    const id = queued('tarefa')
    const q = await app.inject({ method: 'POST', url: `/api/projects/${toId}/terminals/claude/queue`, payload: { text: 'da fila' } })
    expect(q.statusCode).toBe(201)
    const res = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    expect(res.statusCode).toBe(201)
    await waitUntil(() => statusOfTask(id) === 'completed')
    expect(userTexts()).toEqual(['da fila', `[Task from Origem]: tarefa${TASK_CONTRACT}`])
  })

  it('com aviso de limite aberto, subir não entrega', async () => {
    const localId = stopped()
    const id = queued('tarefa')
    createTerminalStateStore(db).recordUsageLimit(toId, 'claude', { resetsAt: Math.floor(Date.now() / 1000) + 3600, origin: 'operator' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect((await revive(localId)).statusCode).toBe(200)
      await afterDispatch()
      // Inclui as entregas que a subida pode agendar para depois do primeiro ciclo.
      await vi.advanceTimersByTimeAsync(1000)
      expect(statusOfTask(id)).toBe('queued')
      expect(userTexts()).toEqual([])
      expect(manager.get(localId)?.status).toBe('starting')
    } finally {
      vi.useRealTimers()
    }
  })

  it('goal ativo: o Claude revivido recebe um continue só; pausado, nada', async () => {
    // "demorada": o turno do CLI falso não fecha, e o goal não gira para o seguinte.
    const goal = createTerminalStateStore(db)
    goal.startGoal(toId, 'claude', 'a tarefa demorada')
    goal.setGoalStatus(toId, 'claude', 'paused', 'operator')
    const localId = stopped()
    expect((await revive(localId)).json().status).toBe('starting')
    await afterDispatch()
    expect(userTexts()).toEqual([])
    expect(manager.get(localId)?.status).toBe('starting')

    await manager.stopAll()
    await waitUntil(() => manager.get(localId)?.status === 'stopped')
    goal.setGoalStatus(toId, 'claude', 'active')
    expect((await revive(localId)).json().status).toBe('starting')
    await waitUntil(() => manager.get(localId)?.status === 'working' && userTexts().length > 0)
    await afterDispatch()
    expect(userTexts()).toEqual([goalContinueText('a tarefa demorada', 1)])
  })

  it('Codex com conversa guardada: revivido, retoma a conversa e recebe o pedido uma vez só', async () => {
    await denyLimits()
    const home = process.env.CODEX_HOME
    process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), 'codexhome-'))
    try {
      codex = true
      db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, claude_session_id) VALUES ('cx', ?, 'codex', 'stopped', 'THREAD-SALVA')`).run(toId)
      const id = queued('pedido guardado')
      expect((await revive('cx')).statusCode).toBe(200)
      await waitUntil(() => statusOfTask(id) === 'completed')
      await afterDispatch()
      expect(userTexts()).toEqual([`[Task from Origem]: pedido guardado${TASK_CONTRACT}`])
      expect(manager.get('cx')?.engineSessionId).toBe('THREAD-SALVA')
      expect(subidas).toBe(1)
    } finally {
      if (home === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = home
    }
  })

  it.each([1,3])('401 em tarefa, %i vez(es): guarda as duas em ordem, sem navegador', async count=>{
    codex=true
    const {codexMetadata}=await import('../src/engine/codex/codex-metadata.js')
    const read=vi.spyOn(codexMetadata,'afterRefusal').mockResolvedValue()
    vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
    try {
      const a=queued(count===1?'__once401__':'__three401__'), b=queued('seguinte')
      const start=await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions',payload:{engine:'codex'}})
      expect(start.statusCode).toBe(201)
      const {localId}=start.json()
      for(let n=0;n<count;n++){
        await waitUntil(()=>userTexts().length===n+1 && manager.get(localId)?.status==='needs_attention')
        const retry=manager.get(localId)?.codexWait
        expect(retry?.reason).toBe('refused')
        expect(retry!.until-Date.now()).toBeGreaterThan(60000*2**n-5000)
        await vi.advanceTimersByTimeAsync(retry!.until-Date.now()-1)
        expect(statusOfTask(a)).toBe('queued')
        expect(statusOfTask(b)).toBe('queued')
        expect(userTexts()).toHaveLength(n+1)
        await vi.advanceTimersByTimeAsync(1)
      }
      await waitUntil(()=>statusOfTask(b)==='completed')
      expect(statusOfTask(a)).toBe('completed')
      expect(userTexts()).toHaveLength(count+2)
      expect(userTexts().filter(t=>t.includes('seguinte'))).toHaveLength(1)
      expect(manager.get(localId)?.codexWait).toBeUndefined()
    } finally {read.mockRestore(); vi.useRealTimers()}
  })

  it.each(['agora','reabrir','relógio'])('401: fila e pergunta esperam sem duplicar, saída via %s',async mode=>{
    codex=true
    vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
    try {
      const start=await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions',payload:{engine:'codex'}})
      const {localId}=start.json()
      manager.send(localId,'__login__')
      await waitUntil(()=>manager.get(localId)?.status==='needs_attention')
      const deadline=manager.get(localId)!.codexWait!.until
      const url='/api/projects/'+toId+'/terminals/codex/queue'
      const item=(await app.inject({method:'POST',url,payload:{text:'da fila'}})).json().items[0]
      const ask=await app.inject({method:'POST',url:'/api/hermes/ask',payload:{
        fromProjectId:fromId,fromEngine:'claude',toProjectName:'Destino',toEngine:'codex',question:'recebeu?'}})
      expect(ask.statusCode).toBe(200)
      const task=createTasksService(db).list()[0]
      expect(task).toMatchObject({kind:'question',status:'queued'})
      expect(userTexts()).toHaveLength(0)
      if(mode==='agora') expect((await app.inject({method:'POST',url:url+'/'+item.id+'/send-now'})).statusCode).toBe(200)
      if(mode==='reabrir'){
        await manager.stop(localId)
        expect((await revive(localId)).statusCode).toBe(200)
      }
      if(mode==='relógio'){
        await vi.advanceTimersByTimeAsync(deadline-Date.now()-1)
        expect(userTexts()).toHaveLength(0)
        await vi.advanceTimersByTimeAsync(1)
      }
      await waitUntil(()=>statusOfTask(task.id)==='completed')
      await vi.advanceTimersByTimeAsync(120000)
      expect(userTexts()).toEqual(['da fila',expect.stringContaining('recebeu?')])
    } finally { vi.useRealTimers() }
  })

  it('401 libera a continuação do objetivo uma vez só no horário previsto',async()=>{
    codex=true
    vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
    try {
      const start=await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions',payload:{engine:'codex'}})
      const {localId}=start.json()
      const goals=createTerminalStateStore(db)
      manager.send(localId,'__login__')
      goals.startGoal(toId,'codex','__goalhang__')
      await waitUntil(()=>manager.get(localId)?.status==='needs_attention')
      await vi.advanceTimersByTimeAsync(manager.get(localId)!.codexWait!.until-Date.now()-1)
      expect(userTexts()).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(userTexts()).toEqual([goalContinueText('__goalhang__',1)])
      goals.setGoalStatus(toId,'codex','paused','operator')
    } finally {vi.useRealTimers()}
  })

  it('401 não barra uma mensagem de orientação durante o turno seguinte',async()=>{
    codex=true
    const start=await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions',payload:{engine:'codex'}})
    const {localId}=start.json()
    manager.send(localId,'__login__')
    await waitUntil(()=>manager.get(localId)?.status==='needs_attention')
    const steer=vi.fn()
    manager.send(localId,'__wait_for_steer__')
    await waitUntil(()=>!!manager.get(localId)?.engineSessionId)
    await waitUntil(()=>{
      if(!steer.mock.calls.length || steer.mock.lastCall?.[0]==='wait')manager.send(localId,'instrução',{onSteer:steer})
      return steer.mock.lastCall?.[0]==='confirmed'
    })
    expect(steer.mock.calls.filter(c=>c[0]==='confirmed')).toHaveLength(1)
  })

  it('401 depois de uma ação não duplica o que já rodou', async()=>{
    codex=true
    const id=queued('__worked401__')
    const start=await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions',payload:{engine:'codex'}})
    await waitUntil(()=>statusOfTask(id)==='failed')
    expect(manager.get(start.json().localId)?.codexWait?.reason).toBe('refused')
    expect(userTexts()).toHaveLength(1)
  })

  it('401 na fila conserva o item, sem pausa por erro, e o operador pode mandar agora',async()=>{
    codex=true
    const start=await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions',payload:{engine:'codex'}})
    const {localId}=start.json()
    const url='/api/projects/'+toId+'/terminals/codex/queue'
    await app.inject({method:'POST',url,payload:{text:'__once401__'}})
    await waitUntil(()=>manager.get(localId)?.status==='needs_attention')
    const queue=(await app.inject({method:'GET',url})).json()
    expect(queue.paused).toBe(false)
    expect(queue.items.map((x:any)=>x.text)).toEqual(['__once401__'])
    await app.inject({method:'POST',url,payload:{text:'depois'}})
    expect(userTexts()).toHaveLength(1)
    manager.send(localId,'envio humano')
    await waitUntil(()=>userTexts().includes('depois'))
    expect(userTexts().filter(t=>t==='__once401__')).toHaveLength(2)
  })

  it('sessão que morre com o pedido, sem responder: ele volta à fila e nada sobe de novo sozinho', async () => {
    cliArgs = ['-e', `process.stdin.once('data', () => { console.error('conversa inválida'); process.exit(1) })`]
    const localId = stopped()
    const id = queued('tarefa')
    expect((await revive(localId)).statusCode).toBe(200)
    await waitUntil(() => manager.get(localId)?.status === 'dead')
    await waitUntil(() => statusOfTask(id) === 'queued')
    expect(createTasksService(db).get(id)).toMatchObject({ status: 'queued', wakeError: expect.stringContaining('conversa inválida') })
    expect(userTexts()).toHaveLength(1)
    expect(subidas).toBe(1)
  })
})

describe('pergunta guardada e a profundidade das perguntas', () => {
  it('a pergunta em andamento conta para a profundidade até o turno acabar', async () => {
    const release = holdSlowTurn()
    const { localId } = (await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })).json()
    await waitUntil(() => manager.get(localId)?.status === 'idle')
    const tasks = createTasksService(db)
    const { id } = tasks.create(fromId, toId, 'devagar: qual a porta?', 'queued', 'claude', undefined, { kind: 'question', askLevel: 4 })
    expect(orchestrator!.drain(toId)).toBe(true)
    const ask = () => app.inject({
      method: 'POST', url: '/api/hermes/ask',
      payload: { fromProjectId: toId, fromEngine: 'claude', toProjectName: 'Origem', question: 'e você?' },
    })
    expect((await ask()).json()).toMatchObject({ refused: true, reason: 'depth' })
    release()
    await waitUntil(() => tasks.get(id)?.status === 'completed')
    // Origem está offline: a pergunta fica guardada no nível 1, e não é recusada por profundidade.
    const depois = await ask()
    expect(depois.statusCode).toBe(200)
    const guardada = tasks.list()[0]
    expect(guardada).toMatchObject({ kind: 'question', status: 'queued', askLevel: 1 })
    expect(depois.json()).toEqual({ answer: offlineQuestionText('Origem', guardada.id) })
    await manager.stop(localId)
  })
})

describe('dispatch a um terminal offline', () => {
  const dispatch = (description: string, fromProjectId: number | undefined = fromId) => app.inject({
    method: 'POST', url: '/api/orchestrator/dispatch',
    payload: { fromProjectId, fromEngine: 'claude', toProjectName: 'Destino', description },
  })

  it('traz a nota; a um B ligado, não', async () => {
    const offline = (await dispatch('com o B offline')).json()
    expect(offline).toEqual({ id: expect.any(Number), note: offlineTaskNote('Destino') })
    expect(offline.note).toBe(
      'Destino is offline. Claudinei has already asked the operator for permission to wake it; do not ask again. '
      + 'The task starts once the terminal is on, and the result reaches you in a Claudinei message.',
    )
    createTasksService(db).cancelQueued(offline.id)

    const { localId } = (await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })).json()
    await waitUntil(() => manager.get(localId)?.status === 'idle')
    // Entregue na hora, e depois na fila de um B ocupado: ninguém precisa acordá-lo.
    expect((await dispatch('demorada')).json()).toEqual({ id: expect.any(Number) })
    expect((await dispatch('na fila')).json()).toEqual({ id: expect.any(Number) })
    await manager.stop(localId)
  })

  it('sem cartão (projeto de origem desconhecido, ou B in_terminal), sem nota', async () => {
    expect((await dispatch('sem origem', 9999)).json()).toEqual({ id: expect.any(Number) })
    db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status) VALUES ('t', ?, 'claude', 'in_terminal')`).run(toId)
    expect((await dispatch('embutido')).json()).toEqual({ id: expect.any(Number) })
  })

  it('uma falha ao avisar a tela não vira erro de um pedido que já foi guardado', async () => {
    const isolated = await buildApp({
      config: loadConfig({}), db, manager,
      wsHub: { broadcast: () => { throw new Error('tela quebrada') }, register: () => {} } as any,
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await isolated.inject({
        method: 'POST', url: '/api/hermes/ask',
        payload: { fromProjectId: fromId, fromEngine: 'claude', toProjectName: 'Destino', question: 'oi?' },
      })
      const [q] = createTasksService(db).list()
      expect([res.statusCode, res.json()]).toEqual([200, { answer: offlineQuestionText('Destino', q.id) }])
      await waitUntil(() => errors.mock.calls.length > 0)
      expect(errors).toHaveBeenCalled()
    } finally {
      errors.mockRestore()
      await isolated.close()
    }
  })
})

describe('cadeia de tarefas no dispatch', () => {
  const dispatchFrom = (from: number, toName: string, description: string, fromEngine?: string) => app.inject({
    method: 'POST', url: '/api/orchestrator/dispatch',
    payload: { fromProjectId: from, toProjectName: toName, description, ...(fromEngine ? { fromEngine } : {}) },
  })
  const chainOf = (id: number) => {
    const t = createTasksService(db).get(id)!
    return { parentTaskId: t.parentTaskId, rootTaskId: t.rootTaskId, depth: t.depth }
  }
  const countTasks = () => (db.prepare('SELECT COUNT(*) as n FROM tasks').get() as { n: number }).n

  it('terminal executando a tarefa #M: a nova é filha dela (mãe M, raiz M, nível 1)', async () => {
    const { localId } = (await app.inject({ method: 'POST', url: `/api/projects/${fromId}/sessions` })).json()
    await waitUntil(() => manager.get(localId)?.status === 'idle')
    // Destino delega a Origem uma tarefa "demorada": o turno dela não fecha sozinho.
    const mother = (await dispatchFrom(toId, 'Origem', 'demorada tarefa mãe', 'claude')).json().id as number
    await waitUntil(() => createTasksService(db).get(mother)?.status === 'in_progress')
    expect(createTasksService(db).get(mother)?.toEngine).toBe('claude')

    // Para um terceiro: devolver a Destino, que espera por esta cadeia, seria recusado.
    await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Terceiro', path: mkdtempSync(join(tmpdir(), 'tm-')) } })
    const res = await dispatchFrom(fromId, 'Terceiro', 'parte da tarefa', 'claude')
    expect(res.statusCode).toBe(200)
    expect(chainOf(res.json().id)).toEqual({ parentTaskId: mother, rootTaskId: mother, depth: 1 })

    await manager.interrupt(localId)
    await manager.stop(localId)
  })

  it('turno do operador (sem tarefa em andamento): a nova abre uma cadeia (raiz = ela, nível 0)', async () => {
    const { id } = (await dispatchFrom(fromId, 'Destino', 'do operador', 'claude')).json()
    expect(chainOf(id)).toEqual({ parentTaskId: null, rootTaskId: id, depth: 0 })
    // Sem motor de origem também.
    const { id: id2 } = (await dispatchFrom(fromId, 'Destino', 'sem motor')).json()
    expect(chainOf(id2)).toEqual({ parentTaskId: null, rootTaskId: id2, depth: 0 })
  })

  it('recusa por profundidade: 200 com { refused, reason, message } e nenhuma tarefa criada', async () => {
    const tasks = createTasksService(db)
    // Destino executa (só no banco) uma tarefa que já está no nível 4. Sem origem:
    // a recusa tem de vir da profundidade, não do ancestral em aberto.
    const { id: deep } = tasks.create(null, toId, 'funda', 'in_progress', 'claude', { parentTaskId: null, rootTaskId: null, depth: 4 })
    tasks.setToEngine(deep, 'claude')
    const before = countTasks()
    broadcasts.length = 0

    const res = await dispatchFrom(toId, 'Origem', 'mais fundo', 'claude')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      refused: true, reason: 'depth',
      message: 'Refused: this chain of tasks is already 4 levels deep. Do the work yourself or report back what is missing.',
    })
    expect(countTasks()).toBe(before)
    expect(broadcasts.some((b: any) => b.type === 'task_update')).toBe(false)
  })

  it('recusa pelo teto: a cadeia já criou 20 tarefas', async () => {
    const tasks = createTasksService(db)
    // Destino executa a raiz R (sem origem, para não cair no ancestral) e a cadeia dela soma 20.
    const { id: r } = tasks.create(null, toId, 'raiz', 'in_progress', null)
    tasks.setToEngine(r, 'claude')
    for (let i = 0; i < 19; i++) tasks.create(null, fromId, `parte ${i}`, 'completed', null, { parentTaskId: r, rootTaskId: r, depth: 1 })
    expect(tasks.countInRoot(r)).toBe(20)
    const before = countTasks()

    const res = await dispatchFrom(toId, 'Origem', 'a 21ª', 'claude')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      refused: true, reason: 'cap',
      message: 'Refused: this chain of tasks already created 20 tasks. Stop delegating and report back to whoever asked.',
    })
    expect(countTasks()).toBe(before)

    // Com 19, a 20ª passa e entra na cadeia de R.
    db.prepare('DELETE FROM tasks WHERE id = (SELECT MAX(id) FROM tasks)').run()
    const ok = await dispatchFrom(toId, 'Origem', 'a 20ª', 'claude')
    expect(chainOf(ok.json().id)).toEqual({ parentTaskId: r, rootTaskId: r, depth: 1 })
  })

  it('recusa por ancestral em aberto: delegar de volta a quem espera por esta cadeia', async () => {
    const tasks = createTasksService(db)
    const { id: mother } = tasks.create(fromId, toId, 'de Origem para Destino', 'in_progress', 'claude')
    tasks.setToEngine(mother, 'claude')
    const before = countTasks()

    const res = await dispatchFrom(toId, 'Origem', 'de volta', 'claude')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      refused: true, reason: 'ancestor',
      message: 'Refused: Origem is still working on a task above you in this chain. Finish your part; your result reaches whoever asked you automatically.',
    })
    expect(countTasks()).toBe(before)
  })

  it('entrega: o alvo recebe a descrição com o contrato; o banco guarda a descrição sem ele', async () => {
    const { localId } = (await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })).json()
    await waitUntil(() => manager.get(localId)?.status === 'idle')
    const { id } = (await dispatchFrom(fromId, 'Destino', 'faça algo', 'claude')).json()
    await waitUntil(() => createTasksService(db).get(id)?.status === 'completed')
    const sent = mgrBroadcasts
      .filter((b) => b.type === 'session_event' && b.localId === localId && b.event?.kind === 'user')
      .map((b) => String(b.event.message?.content?.[0]?.text ?? ''))
    expect(sent).toEqual([`[Task from Origem]: faça algo${TASK_CONTRACT}`])
    expect(TASK_CONTRACT).toBe(
      '\n---\n'
      + 'When you finish, end your reply with a three-sentence summary: what you did, what you found, what is left.\n'
      + '"Failed" means you could not finish; a test that came out bad still counts as done.\n'
      + 'This task came from another agent: do not ask the operator questions (no question cards); if you are blocked, end your turn saying what is missing.',
    )
    expect(createTasksService(db).get(id)?.description).toBe('faça algo')
    await manager.stop(localId)
  })
})

it.each([false,true])('uma tarefa não muda de aba e o retorno não acorda a vizinha (inverso=%s)',async (reverse)=>{
  const {createExtraTab,resolveDefault}=await import('../src/tabs/store.js')
  const {createProjectsService}=await import('../src/projects.js')
  db.prepare('UPDATE projects SET engines=? WHERE id=?').run('["claude","codex"]',toId)
  const p=createProjectsService(db).get(toId)!
  const a=resolveDefault(db,toId,'codex')!
  const b=createExtraTab(db,toId,'codex','Executor',true).tabId
  const c=resolveDefault(db,toId,'claude')!
  const tasks=createTasksService(db)
  const send=(fromTabId:string|undefined,toTabId:string|undefined,description:string,toProjectName='Destino',toEngine='codex')=>
    app.inject({method:'POST',url:'/api/orchestrator/dispatch',payload:{fromProjectId:toId,fromEngine:'codex',fromTabId,toProjectName,toEngine,toTabId,description}})
  const ids=new Map<string,string>()
  codex=true
  for (const tabId of reverse?[b,a]:[a,b]) ids.set(tabId,manager.start(p,{engine:'codex',tabId}).localId)
  codex=false
  const claude=manager.start(p,{engine:'claude'})
  const first=ids.get(a)!, second=ids.get(b)!
  manager.send(first,'__hang__')
  await waitUntil(() => manager.get(claude.localId)?.status === 'idle' &&
    mgrBroadcasts.some(m => m.localId === first && m.event?.subtype === 'turn_started'))
  const legacy=tasks.create(fromId,toId,'fixada na padrão','queued','claude',undefined,{requestedEngine:'codex'})
  expect(orchestrator!.drain(toId)).toBe(false)
  const freeExtra = [{tabId:b,engine:'codex',extra:true}]
  expect(tasks.nextForTabs(toId,freeExtra)).toBeUndefined()
  const own=tasks.create(fromId,toId,'da extra','queued','claude',undefined,{requestedEngine:'codex',requestedTabId:b})
  expect(tasks.nextForTabs(toId,freeExtra)?.id).toBe(own.id)
  tasks.cancelQueued(own.id)
  expect(tasks.markInProgress(legacy.id,'codex',b)).toBe(false)
  expect(tasks.get(legacy.id)?.status).toBe('queued')
  tasks.cancelQueued(legacy.id)
  const ambiguous=await send(a,undefined,'escolha')
  expect(ambiguous.statusCode).toBe(409)
  expect(ambiguous.body).toContain('Executor')
  expect((await send(b,b,'auto')).statusCode).toBe(400)
  const received=vi.spyOn(manager,'sendAsClaudinei')
  const root=(await send(b,a,'faça')).json()
  expect(tasks.get(root.id)).toMatchObject({fromTabId:b,requestedTabId:a,status:'queued'})
  db.prepare("UPDATE terminal_tabs SET name='Gestor' WHERE tab_id=?").run(a)
  await manager.interrupt(first)
  await waitUntil(()=>tasks.get(root.id)?.status==='completed')
  expect(tasks.get(root.id)).toMatchObject({toTabId:a,notify:'delivered'})
  expect(received.mock.calls.map(args=>args[0])).toEqual([second])
  await waitUntil(()=>manager.get(second)?.status!=='working')
  const askStart=mgrBroadcasts.length
  const ask=await app.inject({method:'POST',url:'/api/hermes/ask',payload:{fromProjectId:toId,fromEngine:'codex',fromTabId:a,toProjectName:'@[Destino]#codex[Executor]',question:'como?'}})
  expect(ask.json().answer).toBeTruthy()
  expect(mgrBroadcasts.slice(askStart).filter(m=>m.event?.kind==='result').map(m=>m.localId)).toEqual([second])
  const mother=tasks.create(toId,toId,'mãe','in_progress','codex',undefined,{fromTabId:a,requestedEngine:'codex',requestedTabId:b})
  tasks.setToEngine(mother.id,'codex',b)
  expect((await send(b,a,'voltar')).json().reason).toBe('ancestor')
  const back=await app.inject({method:'POST',url:'/api/hermes/ask',payload:{
    fromProjectId:toId,fromEngine:'codex',fromTabId:b,toProjectName:'Destino',toEngine:'codex',toTabId:a,question:'voltar?'}})
  expect(back.json().answer).toBeTruthy()
  const child=(await send(b,c,'continuar','Destino','claude')).json()
  expect(tasks.get(child.id)).toMatchObject({parentTaskId:mother.id,requestedTabId:c})
  await waitUntil(()=>tasks.get(child.id)?.status==='completed')
  tasks.setResult(mother.id,'completed','ok')
  await manager.stop(first)
  const offline=(await send(b,a,'offline')).json()
  expect(tasks.get(offline.id)?.status).toBe('queued')
  const q=await app.inject({method:'POST',url:'/api/hermes/ask',payload:{fromProjectId:toId,fromEngine:'codex',fromTabId:b,toProjectName:'Destino',toEngine:'codex',toTabId:a,question:'offline?'}})
  expect(q.json().answer).toBeTruthy()
  expect(tasks.queuedTo(toId).map(t=>t.requestedTabId)).toEqual([a,a])
  const spare=createExtraTab(db,toId,'codex','Executor',true).tabId
  const pending=(await send(b,spare,'offline')).json()
  expect(pending.id).not.toBe(offline.id)
  const states=(await app.inject({method:'GET',url:'/api/terminals/state'})).json()
  const cards=states.find((s:any)=>s.tabId===b).wakeRequests
  expect(cards.map((card:any)=>card.requests.length)).toEqual([2,1])
  expect(cards[1].requestedTabId).toBe(spare)
  expect((await app.inject({method:'DELETE',url:`/api/projects/${toId}/tabs/${spare}`})).statusCode).toBe(204)
  expect(tasks.get(pending.id)).toMatchObject({status:'failed',result:expect.stringMatching(/removed/)})
  expect((await send(b,spare,'nova')).statusCode).toBe(409)
  expect(tasks.get(offline.id)?.status).toBe('queued')
})

it('vincula o envio à tentativa exata e mantém histórico se a aba desaparecer',async()=>{
  const {localId}=(await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions'})).json()
  await waitUntil(()=>manager.get(localId)?.status==='idle')
  const {id}=(await app.inject({method:'POST',url:'/api/orchestrator/dispatch',
    payload:{fromProjectId:fromId,toProjectName:'Destino',description:'conferir'}})).json()
  const url='/api/orchestrator/tasks?id='+id
  const task=(await app.inject({url})).json()[0]
  expect(task.executor).toMatchObject({localId,tabId:task.toTabId,generation:manager.get(localId)!.generation})
  const open='/api/orchestrator/tasks/'+id+'/execution?attempt='
  expect((await app.inject({url:open+'antiga'})).statusCode).toBe(404)
  await waitUntil(()=>createTasksService(db).get(id)?.status==='completed')
  const link=open+task.executor.attempt
  expect((await app.inject({url:link})).json()).toMatchObject({kind:'live',localId,tabId:task.toTabId})
  const native=manager.get(localId)!.engineSessionId
  await app.inject({method:'POST',url:'/api/sessions/'+localId+'/stop'})
  const {getEngine}=await import('../src/engine/index.js')
  const read=vi.spyOn(getEngine('claude') as Required<ReturnType<typeof getEngine>>,'readHistoryPage').mockResolvedValue({events:[],start:0,atStart:true})
  try {
    expect((await app.inject({url:link})).json()).toMatchObject({kind:'archive',page:{events:[]}})
    expect(read).toHaveBeenCalledWith(expect.any(String),native,expect.any(Object))
  } finally {read.mockRestore()}
})

it.each(['fim','natimorta'])('o %s de uma tentativa velha não altera a entrega nova',async kind=>{
  const {localId}=(await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions'})).json()
  await waitUntil(()=>manager.get(localId)?.status==='idle')
  const spy=vi.spyOn(manager,'dispatchTask').mockReturnValue('claude')
  try{
    const {id}=(await app.inject({method:'POST',url:'/api/orchestrator/dispatch',
      payload:{fromProjectId:fromId,toProjectName:'Destino',description:'provar'}})).json()
    const call=spy.mock.calls[0]!
    const tasks=createTasksService(db)
    const {executionLinks}=await import('../src/routes/execution-links.js')
    const links=executionLinks(db)
    expect(links.get(id)).toBeTruthy()
    links.start(tasks.get(id)!,manager.get(localId))
    if(kind==='fim') call[3]('completed','antiga')
    else call[5]!.onStillborn!('antiga')
    expect(tasks.get(id)).toMatchObject({status:'in_progress',result:null})
  } finally {spy.mockRestore()}
})
it('distingue conversa indisponível e revalida a tentativa após ler o histórico',async()=>{
  const {localId}=(await app.inject({method:'POST',url:'/api/projects/'+toId+'/sessions'})).json()
  await waitUntil(()=>manager.get(localId)?.status==='idle')
  const {id}=(await app.inject({method:'POST',url:'/api/orchestrator/dispatch',
    payload:{fromProjectId:fromId,toProjectName:'Destino',description:'provar'}})).json()
  await waitUntil(()=>createTasksService(db).get(id)?.status==='completed')
  const {executionLinks}=await import('../src/routes/execution-links.js')
  const links=executionLinks(db)
  const link=links.get(id)!
  const url='/api/orchestrator/tasks/'+id+'/execution?attempt='+link.attempt
  const {getEngine}=await import('../src/engine/index.js')
  const read=vi.spyOn(getEngine('claude') as Required<ReturnType<typeof getEngine>>,'readHistoryPage')
  const live=manager.get(localId)!
  const get=vi.spyOn(manager,'get')
  try {
    read.mockRejectedValue(Error('ausente'))
    for(const patch of [{generation:'trocada'},{engineSessionId:'outra'}]){
      get.mockReturnValue({...live,...patch})
      expect((await app.inject({url})).json()).toEqual({kind:'unavailable',attempt:link.attempt})
    }
    read.mockImplementation(async()=>{
      links.start(createTasksService(db).get(id)!,live)
      return {events:[],start:0,atStart:true}
    })
    expect((await app.inject({url})).statusCode).toBe(404)
  }finally{read.mockRestore();get.mockRestore()}
})

const guide=(payload:object)=>app.inject({method:'POST',url:'/api/orchestrator/guidance',payload})
async function guidedTask(){
  async function start(id:number){
    const {localId}=(await app.inject({method:'POST',url:'/api/projects/'+id+'/sessions'})).json()
    await waitUntil(()=>manager.get(localId)?.status==='idle')
    return localId as string
  }
  const managerId=await start(fromId), localId=await start(toId)
  const dispatch=vi.spyOn(manager,'dispatchTask').mockReturnValue('claude')
  const {id}=(await app.inject({method:'POST',url:'/api/orchestrator/dispatch',
    payload:{fromProjectId:fromId,fromEngine:'claude',toProjectName:'Destino',description:'pedido original'}})).json()
  const {executionLinks}=await import('../src/routes/execution-links.js')
  const links=executionLinks(db), tasks=createTasksService(db)
  // O dispatch simulado acima não inicia a CLI. Reproduza o turno que o vínculo representa.
  Object.assign(manager.liveSession(localId)!,{status:'working'})
  const source={task:id,attempt:links.get(id)!.attempt}
  const result=await guide({action:'resolve',source})
  expect(result.statusCode).toBe(200)
  const targets=result.json()
  const send=vi.spyOn(manager,'send').mockReturnValue(true)
  const command={action:'send',source,target:'executor',binding:targets.executor.binding,text:'validar também a versão anterior',operationId:crypto.randomUUID()}
  return {source,id,dispatch,links,localId,managerId,targets,send,tasks,command}
}
it('F2a uma intervenção, nenhuma delegação nova, somente um resultado final',async()=>{
  const {source,id,dispatch,localId,targets,send,tasks,command}=await guidedTask()
  expect(targets.executor.capability).toBe('send_executor')
  expect(targets.manager.capability).toBe('guide_manager')
  const replies=await Promise.all([guide(command),guide(command)])
  for(const r of replies) expect(r.json()).toEqual({operationId:command.operationId,state:'confirmed'})
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(localId,expect.stringContaining(command.text),{echo:true})
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(tasks.get(id)).toMatchObject({status:'in_progress',result:null,description:'pedido original'})
  expect((await guide({...command,text:'outro'})).statusCode).toBe(409)
  expect((await guide({...command,target:'manager',binding:targets.manager.binding})).statusCode).toBe(409)
  const done=dispatch.mock.calls[0]![3]
  done('completed','resultado oficial')
  done('completed','repetido')
  expect(tasks.get(id)?.result).toBe('resultado oficial')
  expect(broadcasts.filter((x:any)=>x.type==='task_update' && x.task.status==='completed')).toHaveLength(1)
  expect((await guide(command)).json().state).toBe('confirmed')
  expect((await guide({...command,operationId:crypto.randomUUID()})).statusCode).toBe(409)
  expect((await guide({action:'resolve',source})).json().executor).toMatchObject({capability:'view',reason:'finished'})
  expect(send).toHaveBeenCalledTimes(1)
})
it.each(['tentativa','geração','conversa','pausa','ordem'])('F2a revalida %s ao retirar da fila',async kind=>{
  const {id,links,localId,send,tasks,command}=await guidedTask()
  const base='/api/projects/'+toId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:base+'/pause'})
  if(kind==='ordem') await app.inject({method:'POST',url:base,payload:{text:'primeiro'}})
  expect((await guide({...command,binding:'x'.repeat(64)})).statusCode).toBe(409)
  expect((await guide(command)).json().state).toBe('accepted')
  expect((await guide(command)).json().state).toBe('accepted')
  expect(send).not.toHaveBeenCalled()
  if(kind==='tentativa')links.start(tasks.get(id)!,manager.get(localId))
  if(kind==='geração'||kind==='conversa'){
    const get=manager.get.bind(manager)
    vi.spyOn(manager,'get').mockImplementation(id=>id!==localId?get(id):{...get(id)!,[kind==='geração'?'generation':'engineSessionId']:'outra'})
  }
  if(kind==='ordem')Object.assign(manager.liveSession(localId)!,{status:'idle'})
  await app.inject({method:'POST',url:base+'/resume'})
  if(kind==='ordem')expect(send.mock.calls.map(c=>c[1])).toEqual(['primeiro'])
  else if(kind==='pausa')expect(send).toHaveBeenCalledTimes(1)
  else expect(send).not.toHaveBeenCalled()
})
it('F2a só orienta o gestor escolhido e uma falha depois do envio não repete',async()=>{
  const {managerId,targets,send,command,source}=await guidedTask()
  send.mockImplementation((_id,_text,opts)=>{opts?.delivery?.written();throw Error('queda')})
  const payload={...command,target:'manager',binding:targets.manager.binding}
  expect((await guide(payload)).json().state).toBe('uncertain')
  expect((await guide(payload)).json().state).toBe('uncertain')
  expect((await guide({action:'receipt',target:'manager',source,operationId:command.operationId})).json().state).toBe('uncertain')
  expect(send.mock.calls.map(c=>c[0])).toEqual([managerId])
})
it('F2a filho nativo só permite orientar o pai da geração atual',async()=>{
  const {localId,send}=await guidedTask()
  const get=manager.get.bind(manager)
  let runId='1'
  vi.spyOn(manager,'get').mockImplementation(id=>id!==localId?get(id):{...get(id)!,subagentProgress:[{id:'filho',runId,steps:[],recent:[]}]})
  const source={localId,generation:get(localId)!.generation,childId:'filho'}
  const targets=(await guide({action:'resolve',source})).json()
  expect(targets.executor).toMatchObject({capability:'view',reason:'native'})
  const payload={source,action:'send',target:'manager',binding:targets.manager.binding,text:'verifique',operationId:crypto.randomUUID()}
  expect((await guide({...payload,target:'executor'})).statusCode).toBe(409)
  expect((await guide(payload)).json().state).toBe('confirmed')
  runId='2'
  expect((await guide({...payload,operationId:crypto.randomUUID()})).statusCode).toBe(409)
  expect(send.mock.calls.map(c=>c[0])).toEqual([localId])
})

it('F2a intervenção na segunda aba durante o turno chega uma vez e só o resultado do pedido fecha a tarefa',async()=>{
  const {createExtraTab}=await import('../src/tabs/store.js')
  const {createProjectsService}=await import('../src/projects.js')
  const {executionLinks}=await import('../src/routes/execution-links.js')
  const project=createProjectsService(db).get(toId)!
  const tabId=createExtraTab(db,toId,'claude','Segunda',true).tabId
  const {resolveDefault}=await import('../src/tabs/store.js')
  const first=manager.start(project,{engine:'claude',tabId:resolveDefault(db,toId,'claude')!}).localId
  cliArgs=[FAKE,'--session-id','sessao-secundaria']
  const release = holdSlowTurn()
  const second=manager.start(project,{engine:'claude',tabId}).localId
  await waitUntil(()=>[first,second].every(id=>manager.get(id)?.status==='idle'))
  const {id}=(await app.inject({method:'POST',url:'/api/orchestrator/dispatch',payload:{
    fromProjectId:fromId,fromEngine:'claude',toProjectName:'Destino',toEngine:'claude',toTabId:tabId,description:'pedido devagar'}})).json()
  const tasks=createTasksService(db)
  const source={task:id,attempt:executionLinks(db).get(id)!.attempt}
  const binding=(await guide({action:'resolve',source})).json().executor.binding
  // A CLI sintética emite atividade sem um segundo result quando lê "demorada".
  const text='verificação demorada'
  const send={source,action:'send',target:'executor',binding,operationId:crypto.randomUUID(),text}
  for(let i=0;i<2;i++)expect((await guide(send)).json().state).toBe('confirmed')
  expect(mgrBroadcasts.filter(m=>m.type==='session_event' && m.event?.kind==='user' &&
    JSON.stringify(m.event).includes(text)).map(m=>m.localId)).toEqual([second])
  expect(tasks.get(id)?.status).toBe('in_progress')
  release()
  await waitUntil(()=>tasks.get(id)?.status==='completed')
  expect(tasks.get(id)?.result).toContain('pedido devagar')
  expect(tasks.get(id)?.result).not.toContain(text)
  expect(broadcasts.filter((x:any)=>x.type==='task_update' && x.task.status==='completed')).toHaveLength(1)
})

it('F2a retém por tentativa e oferece a próxima mensagem',async()=>{
  const {command,send,id,tasks,links,localId}=await guidedTask()
  const url='/api/projects/'+toId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  expect((await guide(command)).json()).toMatchObject({state:'accepted',paused:true})
  await app.inject({method:'POST',url,payload:{text:'seguinte'}})
  links.start(tasks.get(id)!,manager.get(localId))
  Object.assign(manager.liveSession(localId)!,{status:'idle'})
  const q=(await app.inject({method:'POST',url:url+'/resume'})).json()
  expect(send.mock.calls.map(c=>c[1])).toEqual(['seguinte'])
  expect(q.items).toMatchObject([{text:expect.stringContaining(command.text),guidance:{state:'held',reason:'changed'}}])
  const {operationId,source,target}=command
  expect((await guide({operationId,source,target,action:'receipt'})).json()).toMatchObject({state:'rejected',reason:'changed'})
})
it('F2a fila cheia dá 409 sem reservar o id',async()=>{
  const {command}=await guidedTask()
  const url='/api/projects/'+toId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  for(let i=0;i<20;i++) await app.inject({method:'POST',url,payload:{text:'item '+i}})
  const full=await guide(command)
  expect(full.statusCode).toBe(409)
  expect(full.json().reason).toBe('queue_full')
  expect(full.json().code).toBe('queue_full')
  expect(db.prepare('SELECT id FROM operation_receipts WHERE id=?').get(command.operationId)).toBeUndefined()
})
it('F2a orientações do turno preservam ordem e passam à frente de mensagens comuns',async()=>{
  const {command,localId,send}=await guidedTask()
  const real=manager.get.bind(manager)
  vi.spyOn(manager,'get').mockImplementation(id=>id!==localId?real(id):{...real(id)!,status:'working'})
  const url='/api/projects/'+toId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  await app.inject({method:'POST',url,payload:{text:'espera'}})
  for(const text of ['agora 1','agora 2'])expect((await guide({...command,text,operationId:crypto.randomUUID()})).json().state).toBe('accepted')
  await app.inject({method:'POST',url:url+'/resume'})
  await waitUntil(()=>send.mock.calls.length===2)
  expect(send.mock.calls.map(c=>c[1].split('\n').at(-1))).toEqual(['agora 1','agora 2'])
  expect((await app.inject(url)).json().items.map((i:any)=>i.text)).toEqual(['espera'])
})
it.each(['pendingQuestion','pendingPermissions','compactingSince'])('F2a espera %s sem consumir o texto',async kind=>{
  const {command,send,localId}=await guidedTask()
  const real=manager.get.bind(manager)
  let blocked=true
  vi.spyOn(manager,'get').mockImplementation(id=>id!==localId||!blocked?real(id):{...real(id)!,[kind]:kind==='pendingPermissions'?[{}]:1})
  expect((await guide(command)).json().state).toBe('accepted')
  expect(send).not.toHaveBeenCalled()
  blocked=false
  await waitUntil(()=>send.mock.calls.length===1)
})
it('F2a desliga antes do envio e rejeita a geração alheia do pai',async()=>{
  const {command,localId,send}=await guidedTask()
  expect((await guide({action:'resolve',source:{localId,generation:'errada',childId:'f'}})).statusCode).toBe(404)
  vi.stubEnv('CLAUDINEI_GUIDANCE_DISABLED','1')
  try {
    const options = await guide({action:'resolve',source:command.source})
    expect(options.statusCode).toBe(200)
    expect(options.json().executor).toMatchObject({capability:'view',reason:'disabled'})
    const rejected = await guide(command)
    expect(rejected.statusCode).toBe(409)
    expect(rejected.json().reason).toBe('disabled')
    expect(send).not.toHaveBeenCalled()
  }
  finally{vi.unstubAllEnvs()}
})

it('F2a reabre o vínculo da mesma tentativa, preserva a orientação e espera o aviso fechar',async()=>{
  const {command,localId,send,id,links}=await guidedTask()
  const url='/api/projects/'+toId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  expect((await guide(command)).json().state).toBe('accepted')
  expect(JSON.stringify(db.prepare('SELECT * FROM queued_guidance').all())).not.toContain(command.text)
  const old=manager.get(localId)!
  const get=manager.get.bind(manager)
  vi.spyOn(manager,'get').mockImplementation(key=>key===localId?{...old,generation:'nova'}:get(key))
  vi.spyOn(manager,'watchTurn').mockReturnValue(true)
  expect(orchestrator!.reattach(id,localId)).toBe(true)
  expect(links.get(id)).toMatchObject({generation:'nova',attempt:command.source.attempt})
  const {createOperatorQueueService,createOperatorQueueStore}=await import('../src/queue/operator-queue.js')
  const {registerGuidance}=await import('../src/routes/guidance.js')
  const temp=(await import('fastify')).default()
  let blocked=true
  const validate=registerGuidance(temp,{db,manager},()=>queue)
  const queue=createOperatorQueueService({store:createOperatorQueueStore(db),manager,liveLocalId:()=>localId,
    holds:()=>blocked,broadcast:()=>{},acceptsMidTurn:()=>true,checkGuidance:validate})
  try{
    queue.resume(toId,'claude')
    expect(send).not.toHaveBeenCalled()
    blocked=false
    queue.retryGuidance(toId,'claude')
    expect(send).toHaveBeenCalledOnce()
  }finally{await temp.close()}
})
it('F2a usa a aba exata do gestor, mesmo com outra aba do mesmo motor',async()=>{
  const {managerId,send,command,targets}=await guidedTask()
  const list=manager.list.bind(manager)
  const original=manager.get(managerId)!
  vi.spyOn(manager,'list').mockImplementation(()=>[{...original,tabId:'outra',localId:'outra'},...list()])
  expect((await guide({...command,target:'manager',binding:targets.manager.binding})).json().state).toBe('confirmed')
  expect(send.mock.calls[0][0]).toBe(managerId)
})

it.each(['starting','idle','working'])('F2a gestor Codex em %s recebe uma mensagem normal, sem steer restrito',async status=>{
  const {managerId,send}=await guidedTask()
  const real=manager.get.bind(manager)
  const source={localId:managerId,generation:real(managerId)!.generation,childId:'nativo'}
  vi.spyOn(manager,'get').mockImplementation(id=>id===managerId?{...real(id)!,status,engine:'codex',
    subagentProgress:[{id:'nativo',runId:'filho',steps:[],recent:[]}]} as never:real(id))
  const {manager:choice}=(await guide({action:'resolve',source})).json()
  const result=await guide({action:'send',source,target:'manager',binding:choice.binding,text:'gerir',operationId:crypto.randomUUID()})
  expect(result.json().state).toBe('confirmed')
  expect(send).toHaveBeenCalledWith(managerId,expect.stringContaining('gerir'),{echo:true})
})
it('F2a um filho trocado durante a pausa retém o texto, sem prender as mensagens seguintes',async()=>{
  const {managerId,send}=await guidedTask()
  const real=manager.get.bind(manager)
  const source={localId:managerId,generation:real(managerId)!.generation,childId:'nativo'}
  let runId='primeira'
  vi.spyOn(manager,'get').mockImplementation(id=>id===managerId?{...real(id)!,subagentProgress:[{id:'nativo',runId,steps:[],recent:[]}]}:real(id))
  const {manager:choice}=(await guide({action:'resolve',source})).json()
  const url='/api/projects/'+fromId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  const payload={action:'send',source,target:'manager',binding:choice.binding,text:'não encaminhar',operationId:crypto.randomUUID()}
  expect((await guide(payload)).json().state).toBe('accepted')
  runId='outra'
  await app.inject({method:'POST',url:url+'/resume'})
  expect((await guide({action:'receipt',source,target:'manager',operationId:payload.operationId})).json()).toMatchObject({state:'rejected',held:true,reason:'changed'})
  await app.inject({method:'POST',url,payload:{text:'só esta'}})
  expect(send.mock.calls.map(c=>c[1])).toEqual(['só esta'])
})
it('F2a um turno trocado antes da retirada não recebe a orientação',async()=>{
  const {localId,send,command,source}=await guidedTask()
  const real=manager.get.bind(manager)
  vi.spyOn(manager,'get').mockImplementation(id=>id===localId?{...real(id)!,status:'working'}:real(id))
  const turn=vi.spyOn(manager,'turnStartedAt').mockReturnValue(33)
  const {executor}=(await guide({action:'resolve',source})).json()
  const url='/api/projects/'+toId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  await guide({...command,binding:executor.binding})
  turn.mockReturnValue(34)
  const q=(await app.inject({method:'POST',url:url+'/resume'})).json()
  expect(q.items[0].guidance).toEqual({state:'held',reason:'finished'})
  expect(send).not.toHaveBeenCalled()
})
it('F2a filho já terminado só envia ao principal com ação nova e na geração original',async()=>{
  const {managerId,send}=await guidedTask()
  const source={localId:managerId,generation:manager.get(managerId)!.generation,childId:'antigo',parentMessage:true}
  const {manager:choice}=(await guide({action:'resolve',source})).json()
  expect(choice?.capability).toBe('guide_manager')
  const payload={action:'send',source,target:'manager',binding:choice.binding,text:'para o principal',operationId:crypto.randomUUID()}
  expect((await guide({...payload,source:{...source,generation:'outra'}})).statusCode).toBe(404)
  expect((await guide(payload)).json().state).toBe('confirmed')
  expect(send.mock.calls.map(c=>c[0])).toEqual([managerId])
})

it('F2a a escolha do executor vale só para o turno observado no formulário',async()=>{
  const {localId,send,command,source}=await guidedTask()
  const turn=vi.spyOn(manager,'turnStartedAt').mockReturnValue(11)
  const {executor}=(await guide({action:'resolve',source})).json()
  turn.mockReturnValue(12)
  expect((await guide({...command,binding:executor.binding})).statusCode).toBe(409)
  Object.assign(manager.liveSession(localId)!,{status:'idle'})
  expect((await guide({action:'resolve',source})).json().executor.reason).toBe('finished')
  expect(send).not.toHaveBeenCalled()
})

it('F2a mensagem comum ao gestor sobrevive à conclusão da tarefa',async()=>{
  const {managerId,send,command,targets,dispatch,id}=await guidedTask()
  const url='/api/projects/'+fromId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  const payload={...command,target:'manager',binding:targets.manager.binding}
  expect((await guide(payload)).json().state).toBe('accepted')
  expect((await app.inject(url)).json().items[0].guidance).toBeUndefined()
  dispatch.mock.calls[0]![3]('completed','resposta')
  // O gestor já pode estar trabalhando sobre o resultado. Simule a liberação.
  Object.assign(manager.liveSession(managerId)!,{status:'idle'})
  await app.inject({method:'POST',url:url+'/resume'})
  expect(send.mock.calls.filter(c=>c[0]===managerId&&c[1].includes('tarefa #'+id)&&c[1].includes(command.text))).toHaveLength(1)
})
it('F2a conversa do pai aceita nova geração com vínculo comprovado',async()=>{
  const {managerId,send}=await guidedTask()
  const get=manager.get.bind(manager)
  const before=get(managerId)!
  const source={localId:managerId,generation:before.generation,childId:'f',parentMessage:true,tabId:before.tabId,conversation:before.engineSessionId}
  const {manager:choice}=(await guide({action:'resolve',source})).json()
  expect(choice?.binding).toBeTruthy()
  vi.spyOn(manager,'get').mockImplementation(id=>id===managerId?{...before,generation:'nova'}:get(id))
  const cmd={action:'send',source,target:'manager',binding:choice.binding,text:'sobre f',operationId:crypto.randomUUID()}
  expect((await guide(cmd)).json().state).toBe('confirmed')
  expect(send).toHaveBeenCalledOnce()
  expect((await guide({action:'resolve',source:{...source,conversation:'outra'}})).statusCode).toBe(404)
  expect((await guide({action:'resolve',source:{...source,conversation:undefined}})).statusCode).toBe(404)
})

it('gestor reaberto que morre sem resposta deixa a orientação na frente da fila',async()=>{
  const {managerId,send,command,targets}=await guidedTask()
  send.mockRestore()
  const payload={...command,text:'crash',target:'manager',binding:targets.manager.binding}
  expect((await guide(payload)).json().state).not.toBe('confirmed')
  await waitUntil(()=>manager.get(managerId)?.status==='dead')
  const queue=(await app.inject('/api/projects/'+fromId+'/terminals/claude/queue')).json()
  expect(queue).toMatchObject({paused:true,items:[{text:expect.stringContaining('crash')}]})
  expect((await guide({source:command.source,target:'manager',action:'receipt',operationId:command.operationId})).json().state).toBe('accepted')
})

it('não exibe o protocolo do ditado no texto da fila do gestor',async()=>{
  const {targets,command}=await guidedTask()
  const {withDictation}=await import('../../shared/speech.js')
  const url='/api/projects/'+fromId+'/terminals/claude/queue'
  await app.inject({method:'POST',url:url+'/pause'})
  await guide({...command,text:withDictation('ditado',true),target:'manager',binding:targets.manager.binding})
  expect((await app.inject(url)).json().items[0]).toMatchObject({dictated:true,text:expect.stringMatching(/#.+\]\nditado$/)})
})

it('F2a espera o pai sem entrada durante o turno e conserva a conversa',async()=>{
  const {managerId,send}=await guidedTask()
  const get=manager.get.bind(manager)
  const s=get(managerId)!
  vi.spyOn(manager,'get').mockImplementation(id=>id!==managerId?get(id):{...s,status:'working',engine:'kimi'})
  const source={localId:managerId,generation:s.generation,childId:'filho',parentMessage:true,tabId:s.tabId,conversation:s.engineSessionId}
  const {manager:choice}=(await guide({action:'resolve',source})).json()
  const command={source,action:'send',target:'manager',binding:choice.binding,text:'esperar',operationId:crypto.randomUUID()}
  expect((await guide(command)).json().state).toBe('accepted')
  expect(send).not.toHaveBeenCalled()
  expect(db.prepare('SELECT text FROM operator_queue WHERE project_id=?').pluck().get(fromId)).toContain('esperar')
  const child={...source,parentMessage:undefined}
  vi.spyOn(manager,'get').mockImplementation(id=>id!==managerId?get(id):{...s,status:'working',engine:'kimi',
    subagentProgress:[{id:'filho',runId:'atual',recent:[],steps:[]}]} as never)
  const binding=(await guide({action:'resolve',source:child})).json().manager.binding
  expect((await guide({...command,source:child,binding,operationId:crypto.randomUUID()})).json().state).toBe('accepted')
  expect(send).not.toHaveBeenCalled()
})

it('gestor Claude entrega na escrita e confirma na primeira resposta',async()=>{
  const {managerId,send,command,targets}=await guidedTask()
  send.mockRestore()
  const payload={...command,target:'manager',text:'devagar',binding:targets.manager.binding}
  const consult=async()=> (await guide({action:'receipt',operationId:command.operationId,source:command.source,target:'manager'})).json()
  expect((await guide(payload)).json()).toMatchObject({delivered:true})
  expect(await consult()).toMatchObject({delivered:true})
  await waitUntil(()=>manager.get(managerId)?.status==='needs_attention')
  expect(await consult()).toEqual({operationId:command.operationId,state:'confirmed'})
})

it.each([false,true])('o término da orientação devolve o lugar à tarefa seguinte na aba (extra=%s)',async extra=>{
  await denyLimits()
  onTestFinished(async()=>{await manager.stopAll();await app.close()})
  const {createExtraTab,resolveDefault}=await import('../src/tabs/store.js')
  const {createProjectsService}=await import('../src/projects.js')
  const {executionLinks}=await import('../src/routes/execution-links.js')
  db.prepare("UPDATE projects SET engines=? WHERE id=?").run(JSON.stringify(["codex"]),toId)
  const tabId=extra?createExtraTab(db,toId,'codex','Executor',true).tabId:resolveDefault(db,toId,'codex')!
  codex=true
  const {localId}=manager.start(createProjectsService(db).get(toId)!,{engine:'codex',tabId})
  const live=manager.liveSession(localId)!
  const tasks=createTasksService(db)
  Object.assign(live,{status:'working'})
  const {id}=tasks.create(fromId,toId,'primeira','in_progress','claude')
  tasks.setToEngine(id,'codex',tabId)
  const {attempt}=executionLinks(db).start(tasks.get(id)!,manager.get(localId))!
  const source={task:id,attempt}
  const binding=(await guide({action:'resolve',source})).json().executor.binding
  let done!:(state:'rejected')=>void
  vi.spyOn(manager,'send').mockImplementation((_id,_text,opts)=>{done=opts!.onSteer!;return true})
  const r=await guide({action:'send',source,target:'executor',binding,operationId:crypto.randomUUID(),text:'chegou no final'})
  expect(r.json()).toMatchObject({sending:true})
  tasks.setResult(id,'completed','fim')
  const second=tasks.create(null,toId,'segunda','queued',null,undefined,{requestedEngine:'codex',requestedTabId:tabId})
  const dispatch=vi.spyOn(manager,'dispatchTask').mockReturnValue('codex')
  Object.assign(live,{status:'idle'})
  expect(tasks.get(second.id)?.status).toBe('queued')
  done('rejected')
  expect(dispatch).toHaveBeenCalledOnce()
  expect(tasks.get(second.id)).toMatchObject({status:'in_progress',toTabId:tabId})
})
it('gestor Claude não confunde a escrita no processo com a primeira resposta',async()=>{
  const {send,command,targets,managerId}=await guidedTask()
  send.mockRestore()
  const cli=manager.liveSession(managerId)!
  const sendCli=vi.spyOn(cli,'send').mockImplementation((_text,opts)=>opts?.onWritten?.())
  const response=await guide({...command,target:'manager',binding:targets.manager.binding})
  expect(response.json()).toMatchObject({delivered:true})
  expect(sendCli).toHaveBeenCalledOnce()
})

it('gestor sem conversa aceita o primeiro ID só na mesma execução',async()=>{
  const {managerId,source,command,send}=await guidedTask()
  const s=manager.get(managerId)!
  const list=manager.list.bind(manager)
  let conversation:string|null=null
  let generation=s.generation
  vi.spyOn(manager,'list').mockImplementation(()=>list().map(x=>x.localId===managerId?
    {...x,engineSessionId:conversation,generation}:x))
  const resolve=async()=> (await guide({action:'resolve',source})).json().manager.binding
  const initial=await resolve()
  const submit=(binding:string)=>guide({...command,target:'manager',binding,operationId:crypto.randomUUID()})
  conversation='nova'
  expect((await submit(initial)).statusCode).toBe(200)
  const bound=await resolve()
  conversation='outra'
  expect((await submit(bound)).statusCode).toBe(409)
  generation='substituida'
  expect((await submit(initial)).statusCode).toBe(409)
  expect(send).toHaveBeenCalledOnce()
})
