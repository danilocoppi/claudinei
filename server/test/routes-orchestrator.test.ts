import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { goalContinueText } from '../src/goal/texts.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrchestratorHooks } from '../src/routes/orchestrator.js'
import type { NextSend } from '../src/queue/next-send.js'
import type { OperatorQueueService } from '../src/queue/operator-queue.js'
import { createTasksService } from '../src/tasks.js'
import { createTerminalStateStore } from '../src/restart/terminal-state.js'
import { offlineQuestionText, offlineTaskNote, TASK_CONTRACT } from '../src/delegate/texts.js'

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
  if (codex) return new CodexSession({ ...opts, binOverride: process.execPath, extraArgsOverride: [FAKE_CODEX] })
  return new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: cliArgs })
}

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
    const sessionRes = await app.inject({ method: 'POST', url: `/api/projects/${toId}/sessions` })
    const { localId } = sessionRes.json()
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'idle')

    manager.send(localId, 'tarefa demorada')
    await waitUntil(() => (db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any)?.status === 'working')

    // a 1ª usa "devagar" (fake responde só depois de 300ms) — abre uma janela
    // observável em que ela está in_progress e a 2ª ainda precisa estar queued,
    // provando que o dreno não entrega as duas de uma vez.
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

    // a 1ª conclui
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
    await new Promise((r) => setTimeout(r, 20))
    return localId as string
  }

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
    await new Promise((r) => setTimeout(r, 50))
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
    await new Promise((r) => setTimeout(r, 50))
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
  afterEach(async () => { await manager.stopAll() })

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
    expect((await revive(localId)).statusCode).toBe(200)
    await new Promise((r) => setTimeout(r, 80))
    expect(statusOfTask(id)).toBe('queued')
    expect(userTexts()).toEqual([])
    expect(manager.get(localId)?.status).toBe('starting')
  })

  it('goal ativo: o Claude revivido recebe um continue só; pausado, nada', async () => {
    // "demorada": o turno do CLI falso não fecha, e o goal não gira para o seguinte.
    const goal = createTerminalStateStore(db)
    goal.startGoal(toId, 'claude', 'a tarefa demorada')
    goal.setGoalStatus(toId, 'claude', 'paused', 'operator')
    const localId = stopped()
    expect((await revive(localId)).json().status).toBe('starting')
    await new Promise((r) => setTimeout(r, 150))
    expect(userTexts()).toEqual([])
    expect(manager.get(localId)?.status).toBe('starting')

    await manager.stopAll()
    await waitUntil(() => manager.get(localId)?.status === 'stopped')
    goal.setGoalStatus(toId, 'claude', 'active')
    expect((await revive(localId)).json().status).toBe('starting')
    await waitUntil(() => manager.get(localId)?.status === 'working' && userTexts().length > 0)
    await new Promise((r) => setTimeout(r, 150))
    expect(userTexts()).toEqual([goalContinueText('a tarefa demorada', 1)])
  })

  it('Codex com conversa guardada: revivido, retoma a conversa e recebe o pedido uma vez só', async () => {
    const home = process.env.CODEX_HOME
    process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), 'codexhome-'))
    try {
      codex = true
      db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, claude_session_id) VALUES ('cx', ?, 'codex', 'stopped', 'THREAD-SALVA')`).run(toId)
      const id = queued('pedido guardado')
      expect((await revive('cx')).statusCode).toBe(200)
      await waitUntil(() => statusOfTask(id) === 'completed')
      await new Promise((r) => setTimeout(r, 150))
      expect(userTexts()).toEqual([`[Task from Origem]: pedido guardado${TASK_CONTRACT}`])
      expect(manager.get('cx')?.engineSessionId).toBe('THREAD-SALVA')
      expect(subidas).toBe(1)
    } finally {
      if (home === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = home
    }
  })

  it('sessão que morre com o pedido, sem responder: ele volta à fila e nada sobe de novo sozinho', async () => {
    cliArgs = ['-e', `process.stdin.once('data', () => { console.error('conversa inválida'); process.exit(1) })`]
    const localId = stopped()
    const id = queued('tarefa')
    expect((await revive(localId)).statusCode).toBe(200)
    await waitUntil(() => manager.get(localId)?.status === 'dead')
    await new Promise((r) => setTimeout(r, 80))
    expect(createTasksService(db).get(id)).toMatchObject({ status: 'queued', wakeError: expect.stringContaining('conversa inválida') })
    expect(userTexts()).toHaveLength(1)
    expect(subidas).toBe(1)
  })
})

describe('pergunta guardada e a profundidade das perguntas', () => {
  it('a pergunta em andamento conta para a profundidade até o turno acabar', async () => {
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
      await new Promise((r) => setTimeout(r, 5))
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
