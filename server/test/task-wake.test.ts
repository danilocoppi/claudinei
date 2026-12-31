import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager, type SessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { createTerminalStateStore, type TerminalStateDto, type TerminalStateStore } from '../src/restart/terminal-state.js'
import { createRestartService, type RestartService } from '../src/restart/boot.js'
import { registerOrchestratorRoutes, type OrchestratorHooks } from '../src/routes/orchestrator.js'
import { createNextSend, holdsForNotice, type NextSend } from '../src/queue/next-send.js'
import { createTasksService } from '../src/tasks.js'
import { createTaskWake } from '../src/delegate/task-wake.js'
import { createUsageLimitService, type UsageLimitService } from '../src/limit/usage-limit.js'
import { TASK_RESULT_PREFIX, TASK_RESULT_MAX, taskResultText } from '../src/delegate/texts.js'
import '../src/engine/index.js'

/**
 * O aviso de resultado (lugar 4 do árbitro): a tarefa encaminhada termina e o
 * terminal que a encaminhou é acordado com o resultado, na hora certa. Monta só
 * o necessário, com a mesma amarração do app.ts (holds, isFree, liveLocalId e o
 * cutucão do árbitro quando o estado do terminal é publicado): o CLI falso, o
 * orchestrator num Fastify próprio, o reinício e um árbitro real com o lugar 4
 * (este serviço) e o lugar 5 (as tarefas de outros agentes, o drain).
 */

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
/** Com `tardio`, o CLI falso só manda o init junto da 1ª mensagem: a sessão fica em `starting`, como a revivida na subida. */
let tardio = false
/** Com `semCli`, a sessão morre ao subir, sem o agente responder. */
let semCli = false
/** Quantas sessões subiram. */
let subidas = 0
/** Quantas vezes o aviso disse ao goal que saiu. */
let entregues = 0
/** Com `compactando`, o fim de turno chega ao aviso de tarefa como de compactação (o Esc no meio de uma). */
let compactando = false
const fakeFactory = (opts: SessionOptions) => {
  subidas++
  return new ClaudeSession({ ...opts, claudeBin: semCli ? '/nao/existe/cli' : process.execPath, extraArgsOverride: tardio ? [FAKE, '--init-tardio'] : [FAKE] })
}

const waitUntil = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms))

const ACTIVE = new Set(['starting', 'idle', 'working', 'needs_attention'])

let db: Db
let mgr: SessionManager
let store: TerminalStateStore
let restart: RestartService
let nextSend: NextSend
let orch: OrchestratorHooks
let app: FastifyInstance
let wake: ReturnType<typeof createTaskWake>
let origem: Project
let destino: Project
/** O que o Claudinei mandou (sendAsClaudinei), por sessão. */
let sent: { localId: string; text: string }[]
/** Estados publicados (`terminal_state`). */
let states: TerminalStateDto[]
let logs: string[]
/** O que o manager publica (eventos das sessões): prova que a mensagem chegou ao agente. */
let mgrEvents: any[]
let limit: UsageLimitService
/** Relógio e timers falsos do serviço do limite (a reabertura é disparada à mão). */
let clock: number
let timers: { fn: () => unknown; ms: number; cleared: boolean }[]

const tasks = () => createTasksService(db)
const notices = () => sent.filter((s) => s.text.startsWith(TASK_RESULT_PREFIX))
const lastState = (projectId: number, engine = 'claude') =>
  [...states].reverse().find((s) => s.projectId === projectId && s.engine === engine)

beforeEach(async () => {
  db = openDb(':memory:')
  sent = []
  states = []
  logs = []
  mgrEvents = []
  clock = Date.now()
  timers = []
  tardio = false
  compactando = false
  semCli = false
  subidas = 0
  entregues = 0
  const projects = createProjectsService(db)
  origem = projects.create({ name: 'Origem', path: mkdtempSync(join(tmpdir(), 'tw-o-')) })
  destino = projects.create({ name: 'Destino', path: mkdtempSync(join(tmpdir(), 'tw-d-')) })
  store = createTerminalStateStore(db)
  build()
})

/**
 * Monta o serviço sobre o banco atual: manager, orchestrator, árbitro, reinício,
 * limite e o aviso de tarefa. Chamar de novo simula o Claudinei subindo outra vez.
 */
function build(): void {
  let arbiter: NextSend | undefined
  mgr = createSessionManager({
    db, sessionFactory: fakeFactory, broadcast: (m) => mgrEvents.push(m),
    onSessionAvailable: (projectId, ctx) => { if (ctx) arbiter?.onSessionAvailable({ projectId, ...ctx }) },
    // Os ganchos como o index.ts os amarra (o do aviso de tarefa entra na Task 5).
    onTurnResult: (projectId, engine, info) => {
      restart?.onTurnResult(projectId, engine)
      limit?.onTurnResult(projectId, engine, info)
      wake?.onTurnResult(projectId, engine, compactando ? { ...info, compaction: true } : info)
    },
    onOperatorMessage: (projectId, engine) => {
      restart?.onOperatorMessage(projectId, engine)
      limit?.onOperatorMessage(projectId, engine)
    },
    onUsageLimit: (projectId, engine, p) => limit?.onUsageLimit(projectId, engine, p),
  })
  // Registra o que o Claudinei manda, sem mudar o envio.
  const original = mgr.sendAsClaudinei.bind(mgr)
  mgr.sendAsClaudinei = (localId: string, text: string) => { sent.push({ localId, text }); original(localId, text) }

  // A mesma amarração do app.ts.
  const holds = (projectId: number, engine: string): boolean =>
    mgr.isShuttingDown() || holdsForNotice(store.get(projectId, engine))
  const liveLocalId = (projectId: number, engine: string): string | null =>
    mgr.list().find((s) => s.projectId === projectId && s.engine === engine && ACTIVE.has(s.status))?.localId ?? null

  app = Fastify({ logger: false })
  orch = registerOrchestratorRoutes(app, {
    db, manager: mgr,
    canTake: (projectId, engine) => !holds(projectId, engine),
    onTaskEnded: (id) => wake.onTaskEnded(id),
  })
  nextSend = arbiter = createNextSend({
    providers: [{ name: 'agent-tasks', slot: 5, offer: (ctx) => orch.drain(ctx.projectId, ctx.localId) }],
    holds,
    isFree: (localId) => {
      const s = mgr.get(localId)
      return !!s && mgr.hasFreeSession(s.projectId, { localId })
    },
    liveLocalId,
    log: (m) => logs.push(m),
  })
  restart = createRestartService({
    db, manager: mgr, store,
    orchestrator: () => orch,
    // Como o publishTerminalState do app.ts: publica e cutuca o árbitro na microtask.
    broadcast: (m) => {
      const state = (m as { type?: string; state?: TerminalStateDto }).state
      if (!state) return
      states.push(state)
      queueMicrotask(() => nextSend.poke(state.projectId, state.engine))
    },
    closeInterruptedRuns: () => 0,
    log: (m) => logs.push(m),
    decorate: (projectId, engine) => wake.decorate(projectId, engine),
    decoratedTerminals: () => wake.terminals(),
  })
  limit = createUsageLimitService({
    manager: mgr, store, restart,
    now: () => clock,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false }
      timers.push(t)
      return { clear() { t.cleared = true } }
    },
    sleep: async () => {},
    log: (m) => logs.push(m),
  })
  wake = createTaskWake({ db, manager: mgr, store, restart, nextSend: () => nextSend, holds, onDelivered: () => { entregues++ }, log: (m) => logs.push(m) })
  nextSend.register(wake.provider)
}

/** Derruba o serviço montado (o encerramento antes de uma nova subida). */
async function teardown(): Promise<void> {
  limit.dispose()
  await mgr.stopAll()
  await app.close()
}

/** A reabertura do limite: avança o relógio até o timer pendente e o dispara. */
async function reopen(): Promise<void> {
  const live = timers.filter((t) => !t.cleared)
  expect(live).toHaveLength(1)
  live[0].cleared = true
  clock += live[0].ms
  await live[0].fn()
}

afterEach(async () => {
  await teardown()
})

/** Sobe uma sessão do terminal e espera ficar livre. */
async function up(project: Project): Promise<string> {
  const { localId } = mgr.start(project, { engine: 'claude' })
  await waitUntil(() => mgr.get(localId)?.status === 'idle')
  return localId
}

/** Encaminha uma tarefa pela rota, como o Hermes faz. */
async function dispatch(description: string, from: { fromProjectId?: number; fromEngine?: string } = { fromProjectId: origem.id, fromEngine: 'claude' }): Promise<number> {
  const res = await app.inject({
    method: 'POST', url: '/api/orchestrator/dispatch',
    payload: { ...from, toProjectName: 'Destino', description },
  })
  expect(res.statusCode).toBe(200)
  return res.json().id as number
}

const ended = (id: number) => () => ['completed', 'failed'].includes(tasks().get(id)?.status ?? '')

/**
 * Turno do operador que fica aberto até a pergunta (AskUserQuestion) ser
 * respondida, e então fecha BEM: o jeito de acabar um turno longo sem Esc
 * (o Esc no terminal que delegou segura o aviso, R19).
 */
async function openTurn(localId: string, text = 'faz-pergunta'): Promise<void> {
  mgr.send(localId, text)
  await waitUntil(() => mgr.get(localId)?.pendingQuestion !== undefined)
}
const closeTurn = (localId: string) => mgr.dismissQuestion(localId)

describe('textos do aviso de resultado', () => {
  it('uma tarefa: selo, cabeçalho e o resultado', () => {
    expect(taskResultText([{ id: 7, toProjectName: 'Destino', status: 'completed', result: 'pronto' }]))
      .toBe('[Claudinei: task result]: Task #7 sent to Destino completed.\npronto')
    expect(taskResultText([{ id: 8, toProjectName: 'Destino', status: 'failed', result: null }]))
      .toBe('[Claudinei: task result]: Task #8 sent to Destino failed.')
  })

  it('o aviso diz que é a resposta da pergunta', () => {
    expect(taskResultText([{ id: 7, kind: 'question', toProjectName: 'B', status: 'completed', result: '9198' }]))
      .toBe('[Claudinei: task result]: Question #7 sent to B answered.\n9198')
    expect(taskResultText([{ id: 8, kind: 'question', toProjectName: 'B', status: 'failed', result: null }]))
      .toBe('[Claudinei: task result]: Question #8 sent to B failed.')
    expect(taskResultText([{ id: 9, kind: 'task', toProjectName: 'B', status: 'completed', result: null }]))
      .toBe('[Claudinei: task result]: Task #9 sent to B completed.')
  })

  it('resultado de 5000 caracteres é cortado em 4000 com o rodapé', () => {
    const longo = 'x'.repeat(5000)
    const text = taskResultText([{ id: 9, toProjectName: 'Destino', status: 'completed', result: longo }])
    expect(TASK_RESULT_MAX).toBe(4000)
    expect(text).toBe(`[Claudinei: task result]: Task #9 sent to Destino completed.\n${'x'.repeat(4000)}\n(full text: list_tasks #9)`)
    // Exatamente 4000: não corta nem põe rodapé.
    const justo = taskResultText([{ id: 10, toProjectName: 'Destino', status: 'completed', result: 'y'.repeat(4000) }])
    expect(justo.endsWith('y'.repeat(4000))).toBe(true)
    expect(justo).not.toContain('full text')
  })
})

describe('aviso de resultado ao terminal que delegou', () => {
  it('pergunta guardada que termina: o aviso sai como resposta de pergunta', async () => {
    await up(origem)
    await up(destino)
    const { id } = tasks().create(origem.id, destino.id, 'qual a porta?', 'queued', 'claude', undefined, { kind: 'question', askLevel: 1 })
    expect(orch.drain(destino.id)).toBe(true)
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].text).toBe(
      `${TASK_RESULT_PREFIX}: Question #${id} sent to Destino answered.\neco: [Question from agent of Origem]: qual a porta?`)
  })

  it('tarefa encaminhada que termina acorda o terminal de origem livre com o resultado', async () => {
    const o = await up(origem)
    await up(destino)
    const id = await dispatch('faça algo')
    await waitUntil(() => notices().length === 1)
    const t = tasks().get(id)!
    expect(t.status).toBe('completed')
    expect(notices()[0]).toEqual({
      localId: o,
      text: `${TASK_RESULT_PREFIX}: Task #${id} sent to Destino completed.\n${t.result}`,
    })
    expect(t.result).toMatch(/eco: \[Task from Origem\]: faça algo/)
    expect(tasks().get(id)!.notify).toBe('delivered')
    // A mensagem chegou de fato ao agente de origem (o CLI falso ecoa).
    await waitUntil(() => mgrEvents.some((m) => m.localId === o && m.event?.kind === 'result' &&
      String(m.event.resultText).startsWith(`eco: ${TASK_RESULT_PREFIX}: Task #${id}`)))
    expect(lastState(origem.id)?.taskResults).toEqual([])
  })

  it('origem trabalhando: o aviso sai no fim do turno, não no meio', async () => {
    const o = await up(origem)
    await up(destino)
    await openTurn(o)   // turno que só fecha com a resposta à pergunta
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    expect(lastState(origem.id)?.taskResults).toEqual([{ id, toProjectName: 'Destino', status: 'completed' }])
    // O turno acaba: o aviso sai na folga.
    closeTurn(o)
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('origem parada com retomar ligado: revive e entrega', async () => {
    const o = await up(origem)
    await up(destino)
    await mgr.stop(o)
    await waitUntil(() => !ACTIVE.has(mgr.get(o)?.status ?? 'stopped'))
    store.setPrefs(origem.id, 'claude', { autoResume: true })
    const id = await dispatch('faça algo')
    await waitUntil(() => notices().length === 1)
    // A sessão revivida (a mesma) recebeu o aviso.
    expect(notices()[0].localId).toBe(o)
    expect(ACTIVE.has(mgr.get(o)!.status)).toBe(true)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('origem parada com retomar desligado: taskResults no DTO e nada enviado; continueNow entrega', async () => {
    const o = await up(origem)
    await up(destino)
    await mgr.stop(o)
    await waitUntil(() => !ACTIVE.has(mgr.get(o)?.status ?? 'stopped'))
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    expect(notices()).toEqual([])
    expect(ACTIVE.has(mgr.get(o)!.status)).toBe(false)
    expect(tasks().get(id)!.notify).toBe('pending')
    const want = [{ id, toProjectName: 'Destino', status: 'completed' }]
    expect(lastState(origem.id)?.taskResults).toEqual(want)
    // A lista que a tela lê ao abrir traz o terminal, mesmo sem linha de estado.
    expect(restart.list().find((s) => s.projectId === origem.id && s.engine === 'claude')?.taskResults).toEqual(want)
    expect(wake.decorate(origem.id, 'claude')).toEqual({ taskResults: want, taskResultsHeld: false })

    // O Continuar do aviso: revive e entrega.
    expect(wake.continueNow(origem.id, 'claude')).toBe(true)
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(id)!.notify).toBe('delivered')
    expect(wake.decorate(origem.id, 'claude')).toEqual({ taskResults: [], taskResultsHeld: false })
    // Nada mais pendente: false.
    expect(wake.continueNow(origem.id, 'claude')).toBe(false)
  })

  it('resultado entregue a uma sessão que morre sem responder: volta a pendente e à vista, sem subir outra sessão', async () => {
    // Retomar ligado: é o caso em que reenviar sozinho viraria um laço.
    store.setPrefs(origem.id, 'claude', { autoResume: true })
    await up(destino)
    semCli = true
    const antes = subidas
    const id = await dispatch('faça algo')
    await waitUntil(() => notices().length === 1)
    await waitUntil(() => mgr.get(notices()[0].localId)?.status === 'dead')
    await pause()
    expect(entregues).toBe(1)
    expect(tasks().get(id)!.notify).toBe('pending')
    expect(lastState(origem.id)!.taskResults.map((t) => t.id)).toEqual([id])
    expect(notices()).toHaveLength(1)
    expect(subidas).toBe(antes + 1)

    // O Continuar do aviso entrega de novo, a uma sessão que funciona.
    semCli = false
    expect(wake.continueNow(origem.id, 'claude')).toBe(true)
    await waitUntil(() => notices().length === 2)
    expect(notices()[1].text).toBe(notices()[0].text)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('resultado sem motor de origem entregue a uma sessão que morre sem responder também volta à vista', async () => {
    await up(destino)
    const id = await dispatch('faça algo', { fromProjectId: origem.id })
    await waitUntil(ended(id))
    tasks().setNotify([id], 'pending')
    semCli = true
    const { localId } = mgr.start(origem, { engine: 'claude' })
    nextSend.poke(origem.id, 'claude')
    expect(notices()).toHaveLength(1)
    await waitUntil(() => mgr.get(localId)?.status === 'dead')
    await pause()
    expect(tasks().get(id)!.notify).toBe('pending')
    expect(lastState(origem.id)!.taskResults.map((t) => t.id)).toEqual([id])
  })

  it('envio que falhou: a morte daquela sessão não devolve o resultado entregue depois por outra', async () => {
    await up(destino)
    // Sem motor de origem, o aviso segue a sessão viva mais recente do projeto.
    const id = await dispatch('faça algo', { fromProjectId: origem.id })
    await waitUntil(ended(id))
    tasks().setNotify([id], 'pending')
    tardio = true
    const { localId: recusa } = mgr.start(origem, { engine: 'claude' })
    const enviar = mgr.sendAsClaudinei
    mgr.sendAsClaudinei = () => { throw new Error('envio recusado') }
    nextSend.poke(origem.id, 'claude')
    mgr.sendAsClaudinei = enviar
    expect(tasks().get(id)!.notify).toBe('pending')

    const { localId: recebe } = mgr.start(origem, { engine: 'codex' })
    db.prepare(`UPDATE sessions SET updated_at=datetime('now', '+1 minute') WHERE local_id=?`).run(recebe)
    nextSend.poke(origem.id, 'codex')
    expect(notices().map((n) => n.localId)).toEqual([recebe])
    expect(tasks().get(id)!.notify).toBe('delivered')

    mgr.send(recusa, 'crash')
    await waitUntil(() => mgr.get(recusa)?.status === 'dead')
    await pause()
    expect(tasks().get(id)!.notify).toBe('delivered')
    expect(notices()).toHaveLength(1)
  })

  it('resultado entregue a um agente que já respondeu segue entregue quando a sessão morre', async () => {
    const o = await up(origem)
    await up(destino)
    const id = await dispatch('faça algo')
    await waitUntil(() => notices().length === 1)
    await waitUntil(() => mgr.get(o)?.status === 'idle' || mgr.get(o)?.status === 'needs_attention')
    mgr.send(o, 'crash')
    await waitUntil(() => mgr.get(o)?.status === 'dead')
    await pause()
    expect(tasks().get(id)!.notify).toBe('delivered')
    expect(wake.decorate(origem.id, 'claude').taskResults).toEqual([])
  })

  it('dismiss tira do DTO e o resultado segue em list_tasks', async () => {
    const o = await up(origem)
    await up(destino)
    await mgr.stop(o)
    await waitUntil(() => !ACTIVE.has(mgr.get(o)?.status ?? 'stopped'))
    const id = await dispatch('faça algo')
    await waitUntil(() => tasks().get(id)?.notify === 'pending')
    const result = tasks().get(id)!.result
    wake.dismiss(origem.id, 'claude')
    expect(tasks().get(id)!.notify).toBe('dismissed')
    expect(lastState(origem.id)?.taskResults).toEqual([])
    expect(wake.terminals()).toEqual([])
    // O list_tasks (a rota) segue com o resultado inteiro.
    const res = await app.inject({ method: 'GET', url: '/api/orchestrator/tasks' })
    expect(res.json().find((t: any) => t.id === id)).toMatchObject({ status: 'completed', result })
    await pause()
    expect(notices()).toEqual([])
    expect(wake.continueNow(origem.id, 'claude')).toBe(false)
  })

  // Ajustado pela decisão R11 (linha 178 do desenho): antes, o limite limpo
  // entregava na hora; agora o resultado espera o terminal voltar a trabalhar.
  it('origem em limite: segura; limite limpo sem trabalho não entrega; o turno do operador entrega na folga seguinte', async () => {
    const o = await up(origem)
    await up(destino)
    store.recordUsageLimit(origem.id, 'claude', { resetsAt: Math.floor(Date.now() / 1000) + 3600, origin: 'operator' })
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    expect(lastState(origem.id)?.taskResults).toEqual([{ id, toProjectName: 'Destino', status: 'completed' }])
    // O aviso do limite sai sem ninguém trabalhar: o estado publicado cutuca o
    // árbitro, mas o lugar 4 segura (o Claudinei não gasta tokens sozinho).
    store.clearLimit(origem.id, 'claude')
    restart.publish(origem.id, 'claude')
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    // O operador volta a trabalhar: no fim do turno dele, o aviso sai.
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  /** A origem bate no limite de verdade (o CLI falso) e uma tarefa termina durante ele. */
  async function limitedWithPending(): Promise<{ o: string; id: number }> {
    const o = await up(origem)
    await up(destino)
    mgr.send(o, 'limite')
    await waitUntil(() => store.get(origem.id, 'claude').limitHitAt != null && mgr.get(o)?.status !== 'working')
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    return { o, id }
  }

  it('taskResultsHeld acompanha a marca do limite: ativo, depois do limite e até o terminal voltar a trabalhar', async () => {
    const { o, id } = await limitedWithPending()
    // Limite ativo: segurado (e o estado publicado diz isso à tela).
    expect(wake.decorate(origem.id, 'claude')).toEqual({ taskResults: [{ id, toProjectName: 'Destino', status: 'completed' }], taskResultsHeld: true })
    expect(lastState(origem.id)?.taskResultsHeld).toBe(true)
    // O × do aviso do limite: o limite sai, a marca fica, e a lista que a tela lê também diz.
    limit.cancel(origem.id, 'claude')
    expect(store.get(origem.id, 'claude').limitHitAt).toBeNull()
    expect(wake.decorate(origem.id, 'claude').taskResultsHeld).toBe(true)
    expect(restart.list().find((s) => s.projectId === origem.id && s.engine === 'claude')?.taskResultsHeld).toBe(true)
    // O operador volta a trabalhar: entrega e a marca sai.
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
    expect(wake.decorate(origem.id, 'claude')).toEqual({ taskResults: [], taskResultsHeld: false })
  })

  it('limite adiado que reabre não entrega sozinho; o turno do operador entrega', async () => {
    const { o, id } = await limitedWithPending()
    limit.snooze(origem.id, 'claude')
    await reopen()
    expect(store.get(origem.id, 'claude').limitHitAt).toBeNull()
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('× no aviso do limite não entrega; o turno do operador entrega', async () => {
    const { o, id } = await limitedWithPending()
    limit.cancel(origem.id, 'claude')
    expect(store.get(origem.id, 'claude').limitHitAt).toBeNull()
    await pause()
    expect(notices()).toEqual([])
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('depois do limite, o Continuar do aviso da tarefa é o operador pedindo: entrega', async () => {
    const { o, id } = await limitedWithPending()
    // Com o limite ainda ativo, o Continuar não tira a marca: segue segurado.
    expect(wake.continueNow(origem.id, 'claude')).toBe(true)
    await pause()
    expect(notices()).toEqual([])
    limit.cancel(origem.id, 'claude')
    await pause()
    expect(notices()).toEqual([])
    expect(wake.continueNow(origem.id, 'claude')).toBe(true)
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('retomada armada do limite conta como volta ao trabalho: o aviso sai depois do turno dela', async () => {
    const { o, id } = await limitedWithPending()
    limit.arm(origem.id, 'claude')
    await reopen()
    // A retomada (do Claudinei) saiu primeiro; o aviso, só no fim do turno dela.
    expect(sent.filter((m) => !m.text.startsWith(TASK_RESULT_PREFIX))).toHaveLength(1)
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(sent.findIndex((m) => m.text.startsWith(TASK_RESULT_PREFIX))).toBe(1)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('boot refaz a marca do limite: limite limpo depois da subida não entrega sozinho', async () => {
    const o = await up(origem)
    const { id } = tasks().create(origem.id, destino.id, 'antes do reinício', 'queued', 'claude')
    tasks().setResult(id, 'completed', 'feito')
    tasks().setNotify([id], 'pending')
    store.recordUsageLimit(origem.id, 'claude', { resetsAt: Math.floor(Date.now() / 1000) + 3600, origin: 'operator' })
    await wake.boot()
    store.clearLimit(origem.id, 'claude')
    restart.publish(origem.id, 'claude')
    await pause()
    expect(notices()).toEqual([])
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('origem parada em limite com retomar ligado: não revive, só publica', async () => {
    const o = await up(origem)
    await up(destino)
    await mgr.stop(o)
    await waitUntil(() => !ACTIVE.has(mgr.get(o)?.status ?? 'stopped'))
    store.setPrefs(origem.id, 'claude', { autoResume: true })
    store.recordUsageLimit(origem.id, 'claude', { resetsAt: Math.floor(Date.now() / 1000) + 3600, origin: 'operator' })
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    expect(notices()).toEqual([])
    expect(ACTIVE.has(mgr.get(o)!.status)).toBe(false)
    expect(lastState(origem.id)?.taskResults).toHaveLength(1)
  })

  it('várias pendentes saem numa mensagem só, uma por bloco', async () => {
    const o = await up(origem)
    await up(destino)
    await openTurn(o)
    const a = await dispatch('primeira')
    const b = await dispatch('segunda')
    await waitUntil(() => ended(a)() && ended(b)())
    await pause()
    expect(notices()).toEqual([])
    expect(lastState(origem.id)?.taskResults?.map((t) => t.id)).toEqual([a, b])
    closeTurn(o)
    await waitUntil(() => notices().length === 1)
    await pause()
    expect(notices()).toHaveLength(1)
    const ta = tasks().get(a)!
    const tb = tasks().get(b)!
    expect(notices()[0].text).toBe(
      `${TASK_RESULT_PREFIX}: Task #${a} sent to Destino completed.\n${ta.result}\n\nTask #${b} sent to Destino completed.\n${tb.result}`,
    )
    expect([ta.notify, tb.notify]).toEqual(['delivered', 'delivered'])
  })

  it('resultado de 5000 caracteres chega cortado em 4000 com o rodapé', async () => {
    await up(origem)
    await up(destino)
    const id = await dispatch('z'.repeat(5000))
    await waitUntil(() => notices().length === 1)
    const full = tasks().get(id)!.result!
    expect(full.length).toBeGreaterThan(5000)
    expect(notices()[0].text).toBe(
      `${TASK_RESULT_PREFIX}: Task #${id} sent to Destino completed.\n${full.slice(0, 4000)}\n(full text: list_tasks #${id})`,
    )
    // O banco guarda o resultado inteiro.
    expect(tasks().get(id)!.result).toBe(full)
  })

  it('tarefa sem origem não acorda ninguém; fromEngine nulo usa a sessão viva mais recente', async () => {
    const o = await up(origem)
    await up(destino)
    // Sem origem (o operador): ninguém é acordado.
    const semOrigem = await dispatch('do operador', {})
    await waitUntil(ended(semOrigem))
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(semOrigem)!.notify).toBe('none')

    // Motor de origem desconhecido: a sessão viva mais recente do projeto.
    const semMotor = await dispatch('sem motor', { fromProjectId: origem.id })
    expect(tasks().get(semMotor)!.fromEngine).toBeNull()
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(semMotor)!.notify).toBe('delivered')

    // Sem nenhuma sessão viva no projeto de origem: ninguém é acordado.
    await mgr.stop(o)
    await waitUntil(() => !ACTIVE.has(mgr.get(o)?.status ?? 'stopped'))
    const orfa = await dispatch('ninguém vivo', { fromProjectId: origem.id })
    await waitUntil(ended(orfa))
    await pause()
    expect(tasks().get(orfa)!.notify).toBe('none')
    expect(notices()).toHaveLength(1)
  })

  it('projeto de origem apagado: ninguém é acordado', async () => {
    const d = await up(destino)
    const outro = createProjectsService(db).create({ name: 'Some', path: mkdtempSync(join(tmpdir(), 'tw-s-')) })
    // Destino ocupado: a tarefa fica na fila enquanto o projeto de origem é apagado.
    mgr.send(d, 'demorada')
    await waitUntil(() => mgr.get(d)?.status === 'working')
    const id = await dispatch('faça algo', { fromProjectId: outro.id, fromEngine: 'claude' })
    expect(tasks().get(id)!.status).toBe('queued')
    db.prepare('DELETE FROM projects WHERE id=?').run(outro.id)
    expect(tasks().get(id)!.fromProjectId).toBeNull()
    await mgr.interrupt(d)
    await waitUntil(ended(id))
    await pause()
    expect(tasks().get(id)!.notify).toBe('none')
    expect(notices()).toEqual([])
  })

  it('motor de origem escondido recebe o aviso mesmo assim', async () => {
    const o = await up(origem)
    await up(destino)
    // O Claude sai da lista de motores do terminal (fica só o Codex).
    db.prepare('UPDATE projects SET engines=? WHERE id=?').run(JSON.stringify(['codex']), origem.id)
    const id = await dispatch('faça algo')
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('tarefa que falha também acorda, com o status failed', async () => {
    const o = await up(origem)
    const d = await up(destino)
    await mgr.stop(d)
    await waitUntil(() => !ACTIVE.has(mgr.get(d)?.status ?? 'stopped'))
    // Uma tarefa que o reinício deixou em andamento e a subida fecha como interrompida.
    const id = tasks().create(origem.id, destino.id, 'presa', 'in_progress', 'claude').id
    orch.failInterrupted(id)
    await waitUntil(() => notices().length === 1)
    expect(notices()[0]).toMatchObject({ localId: o })
    expect(notices()[0].text).toContain(`Task #${id} sent to Destino failed.`)
  })

  it('boot: pendentes da vez anterior seguem as mesmas regras', async () => {
    const projects = createProjectsService(db)
    const terceiro = projects.create({ name: 'Terceiro', path: mkdtempSync(join(tmpdir(), 'tw-t-')) })
    const quarto = projects.create({ name: 'Quarto', path: mkdtempSync(join(tmpdir(), 'tw-q-')) })
    // Origem viva e livre; Terceiro parado com retomar ligado; Quarto parado com retomar desligado.
    const o = await up(origem)
    const t3 = await up(terceiro)
    await mgr.stop(t3)
    await waitUntil(() => !ACTIVE.has(mgr.get(t3)?.status ?? 'stopped'))
    store.setPrefs(terceiro.id, 'claude', { autoResume: true })
    const pend = (from: number) => {
      const { id } = tasks().create(from, destino.id, 'antes do reinício', 'queued', 'claude')
      tasks().setResult(id, 'completed', `feito ${id}`)
      tasks().setNotify([id], 'pending')
      return id
    }
    const a = pend(origem.id)
    const b = pend(terceiro.id)
    const c = pend(quarto.id)
    await wake.boot()
    await waitUntil(() => notices().length === 2)
    await pause()
    expect(notices().map((n) => n.localId).sort()).toEqual([o, t3].sort())
    expect(tasks().get(a)!.notify).toBe('delivered')
    expect(tasks().get(b)!.notify).toBe('delivered')
    // Retomar desligado: segue pendente, à vista no aviso.
    expect(tasks().get(c)!.notify).toBe('pending')
    expect(lastState(quarto.id)?.taskResults).toEqual([{ id: c, toProjectName: 'Destino', status: 'completed' }])
    expect(mgr.list().some((s) => s.projectId === quarto.id && ACTIVE.has(s.status))).toBe(false)
  })

  /**
   * O Claudinei sobe de novo com um resultado pendente e um limite adiado que
   * venceu enquanto ele estava fora: a subida do limite (antes da do aviso, como
   * no startAfterListen) limpa o limite e publica. Nada pode sair sozinho.
   */
  async function restartWithOverdueSnooze(): Promise<number> {
    const o = await up(origem)
    await teardown()
    expect(ACTIVE.has(mgr.get(o)?.status ?? 'stopped')).toBe(false)
    store.setPrefs(origem.id, 'claude', { autoResume: true })
    store.recordUsageLimit(origem.id, 'claude', { resetsAt: Math.floor(Date.now() / 1000) - 3600, origin: 'operator' })
    store.setLimitAction(origem.id, 'claude', 'snoozed')
    const { id } = tasks().create(origem.id, destino.id, 'antes do reinício', 'queued', 'claude')
    tasks().setResult(id, 'completed', 'feito')
    tasks().setNotify([id], 'pending')
    build()
    return id
  }

  it('subida: limite adiado vencido fora do ar não faz o aviso sair sozinho (origem parada, retomar ligado)', async () => {
    const id = await restartWithOverdueSnooze()
    await limit.boot()   // processDue: o adiado vencido sai e publica
    expect(store.get(origem.id, 'claude').limitHitAt).toBeNull()
    await wake.boot()
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    expect(mgr.list().some((s) => s.projectId === origem.id && ACTIVE.has(s.status))).toBe(false)
    expect(lastState(origem.id)?.taskResults).toEqual([{ id, toProjectName: 'Destino', status: 'completed' }])
  })

  it('subida: limite adiado vencido fora do ar não faz o aviso sair sozinho (origem já de pé); o turno do operador entrega', async () => {
    const id = await restartWithOverdueSnooze()
    // A origem já subiu pela subida do reinício ("iniciar com o Claudinei") e
    // segue em `starting`: livre para o árbitro, sem fim de turno que a ofereça antes.
    tardio = true
    const { localId: o } = mgr.start(origem, { engine: 'claude' })
    await pause()
    expect(mgr.get(o)?.status).toBe('starting')
    await limit.boot()
    await wake.boot()
    await pause()
    expect(notices()).toEqual([])
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('o provedor é o lugar 4 e cede ao 3 (fila do operador) na mesma folga', async () => {
    expect(wake.provider).toMatchObject({ name: 'task-results', slot: 4 })
    const o = await up(origem)
    await up(destino)
    const calls: string[] = []
    nextSend.register({
      name: 'stub-3', slot: 3,
      // Um item só, e só no terminal de origem.
      offer: (ctx) => {
        if (ctx.projectId !== origem.id || calls.length > 0) return false
        calls.push('3')
        mgr.send(ctx.localId, 'faz-pergunta da fila')   // só fecha com a resposta
        return true
      },
    })
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    // A folga foi do lugar 3: o aviso espera a próxima.
    await waitUntil(() => calls.length === 1)
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    await waitUntil(() => mgr.get(o)?.pendingQuestion !== undefined)
    closeTurn(o)
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
  })

  it('Esc no terminal que delegou segura o aviso (R19): Continuar à vista; o turno bom do operador entrega', async () => {
    const o = await up(origem)
    await up(destino)
    mgr.send(o, 'demorada')   // turno que só fecha com o Esc
    await waitUntil(() => mgr.get(o)?.status === 'working')
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    expect(tasks().get(id)!.notify).toBe('pending')
    // O operador interrompe: a folga que vem não é do aviso.
    await mgr.interrupt(o)
    await waitUntil(() => mgr.get(o)?.status !== 'working')
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    // Segurado como no limite: a tela mostra o Continuar.
    expect(wake.decorate(origem.id, 'claude')).toEqual({ taskResults: [{ id, toProjectName: 'Destino', status: 'completed' }], taskResultsHeld: true })
    // O operador volta a trabalhar: no fim do turno dele, o aviso sai.
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
    expect(notices()[0].localId).toBe(o)
    expect(wake.decorate(origem.id, 'claude')).toEqual({ taskResults: [], taskResultsHeld: false })
  })

  it('Esc no terminal que delegou publica o estado: a tela vê o aviso segurado sem recarregar', async () => {
    const o = await up(origem)
    await up(destino)
    mgr.send(o, 'demorada')
    await waitUntil(() => mgr.get(o)?.status === 'working')
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    const before = states.length
    await mgr.interrupt(o)
    await waitUntil(() => mgr.get(o)?.status !== 'working')
    await pause()
    // O último estado publicado depois do Esc já traz o aviso segurado.
    expect(states.length).toBeGreaterThan(before)
    expect(lastState(origem.id)).toMatchObject({ taskResults: [{ id, toProjectName: 'Destino', status: 'completed' }], taskResultsHeld: true })
    expect(notices()).toEqual([])
  })

  it('Esc no meio de um turno de compactação também segura o aviso (R19)', async () => {
    const o = await up(origem)
    await up(destino)
    mgr.send(o, 'demorada')
    await waitUntil(() => mgr.get(o)?.status === 'working')
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await pause()
    compactando = true
    await mgr.interrupt(o)
    await waitUntil(() => mgr.get(o)?.status !== 'working')
    await pause()
    // A folga que vem não é do aviso: ele fica à vista, com o Continuar.
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    expect(wake.decorate(origem.id, 'claude').taskResultsHeld).toBe(true)
  })

  it('Esc no terminal que delegou: o Continuar do aviso entrega', async () => {
    const o = await up(origem)
    await up(destino)
    mgr.send(o, 'demorada')
    await waitUntil(() => mgr.get(o)?.status === 'working')
    const id = await dispatch('faça algo')
    await waitUntil(ended(id))
    await mgr.interrupt(o)
    await waitUntil(() => mgr.get(o)?.status !== 'working')
    await pause()
    expect(notices()).toEqual([])
    expect(wake.continueNow(origem.id, 'claude')).toBe(true)
    await waitUntil(() => notices().length === 1)
    expect(tasks().get(id)!.notify).toBe('delivered')
  })

  it('o fim de uma compactação (herda a origem do turno anterior) não tira a marca', async () => {
    const { o, id } = await limitedWithPending()
    limit.cancel(origem.id, 'claude')
    expect(wake.decorate(origem.id, 'claude').taskResultsHeld).toBe(true)
    // Compactação que termina bem, com a origem do operador herdada do turno do limite.
    wake.onTurnResult(origem.id, 'claude', { isError: false, interrupted: false, limited: false, origin: 'operator', compaction: true })
    expect(wake.decorate(origem.id, 'claude').taskResultsHeld).toBe(true)
    restart.publish(origem.id, 'claude')
    await pause()
    expect(notices()).toEqual([])
    expect(tasks().get(id)!.notify).toBe('pending')
    // O turno de verdade do operador ainda tira.
    mgr.send(o, 'oi')
    await waitUntil(() => notices().length === 1)
  })
})

it('queda antes do gancho de fim preserva só o aviso novo, na aba certa, inclusive após conclusão dupla',async()=>{
  const {createExtraTab}=await import('../src/tabs/store.js')
  const b=createExtraTab(db,origem.id,'claude','Executor',true).tabId
  const svc=tasks()
  const old=svc.create(origem.id,destino.id,'antiga','completed','claude').id
  const a=svc.create(origem.id,destino.id,'padrão','queued','claude').id
  const extra=svc.create(origem.id,destino.id,'extra','in_progress','claude',undefined,{fromTabId:b}).id
  db.exec(`CREATE TRIGGER exige_aviso AFTER UPDATE OF status ON tasks
    WHEN NEW.status IN ('completed','failed') AND NEW.notify IS NULL
    BEGIN SELECT RAISE(ABORT,'fim sem aviso'); END`)
  svc.setResult(extra,'completed','pronto')
  svc.cancelQueued(a)
  // O processo cai antes de onTaskEnded, só o boot reconstrói os avisos.
  await wake.boot()
  expect(wake.decorate(origem.id,'claude',b).taskResults.map(t=>t.id)).toEqual([extra])
  expect(wake.decorate(origem.id,'claude').taskResults.map(t=>t.id)).toEqual([a])
  expect(svc.get(old)?.notify).toBeNull()
  expect(wake.dismiss(origem.id,'claude',b)).toBe(1)
  svc.setResult(extra,'failed','atrasado')
  wake.onTaskEnded(extra)
  expect(svc.get(extra)).toMatchObject({notify:'dismissed',status:'completed',result:'pronto'})
  expect(svc.get(a)?.notify).toBe('pending')
})

it('retorno cita a aba que executou quando há duas do mesmo motor',async()=>{
  const {createExtraTab}=await import('../src/tabs/store.js')
  const tab=createExtraTab(db,destino.id,'claude','Revisão',true)
  await up(origem)
  const svc=tasks()
  const {id}=svc.create(origem.id,destino.id,'prova','in_progress','claude')
  svc.setToEngine(id,'claude',tab.tabId)
  svc.setResult(id,'completed','feito')
  wake.onTaskEnded(id)
  await waitUntil(()=>notices().length===1)
  expect(notices()[0].text).toContain('sent to Destino (tab: Revisão) completed.')
})
