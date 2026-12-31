import { fakeProbes } from './fake-probes.js'
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager, type SessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { createTerminalStateStore, type TerminalStateDto, type TerminalStateStore } from '../src/restart/terminal-state.js'
import { createRestartService, type RestartService } from '../src/restart/boot.js'
import { registerOrchestratorRoutes, type OrchestratorHooks } from '../src/routes/orchestrator.js'
import { createNextSend, holdsForNotice, type NextSend } from '../src/queue/next-send.js'
import { createOperatorQueueService, createOperatorQueueStore, type OperatorQueueService } from '../src/queue/operator-queue.js'
import { createTasksService, type TaskKind } from '../src/tasks.js'
import { createTaskWake, type TaskWake } from '../src/delegate/task-wake.js'
import { createWakeOffline, type WakeOffline } from '../src/delegate/wake-offline.js'
import { CANCELLED_TEXT } from '../src/delegate/chain.js'
import { TASK_RESULT_PREFIX } from '../src/delegate/texts.js'
import type { EngineSession } from '../src/engine/index.js'
import { UserError } from '../src/user-error.js'
import '../src/engine/index.js'

fakeProbes('help')

/**
 * O cartão "B está offline, posso acordar?": calculado da fila de pedidos e da
 * presença do B, publicado no estado do terminal que pediu. Mesma amarração do
 * app.ts e do index.ts, com a CLI falsa: orchestrator, árbitro, reinício, aviso
 * de tarefa e este serviço.
 */

const FAKE = join(fileURLToPath(new URL('.', import.meta.url)), 'fake-claude.mjs')
const FAKE_CODEX = join(fileURLToPath(new URL('.', import.meta.url)), 'fake-codex.mjs')
/** Sessões criadas, na ordem, pela pasta do projeto. */
let created: string[]
/** Como a próxima sessão nasce: a CLI falsa, uma CLI que não existe, um motor que recusa subir, ou o Codex falso. */
let cli: 'ok' | 'ausente' | 'recusa' | 'codex'
/** A última sessão de Codex de verdade (`cli = 'codex'`), a única que entra em repouso. */
let codex: CodexSession
const fakeFactory = (opts: SessionOptions): EngineSession => {
  if (cli === 'recusa') throw new Error('motor recusou')
  created.push(opts.projectPath)
  if (cli === 'codex') return codex = new CodexSession({ ...opts, binOverride: process.execPath, extraArgsOverride: [FAKE_CODEX] })
  return new ClaudeSession({ ...opts, claudeBin: cli === 'ausente' ? '/nao/existe/cli' : process.execPath, extraArgsOverride: [FAKE] })
}

const waitUntil = (cond: () => boolean) => expect.poll(cond, { timeout: 5000, interval: 10 }).toBe(true)
const pause = (ms = 100) => new Promise((r) => setTimeout(r, ms))
/** A publicação junta as chamadas do tique e sai logo depois dele. */
const flushed = () => new Promise((r) => setTimeout(r, 5))
const ACTIVE = new Set(['starting', 'idle', 'working', 'needs_attention'])

let db: Db
let projects: ReturnType<typeof createProjectsService>
let mgr: SessionManager
let store: TerminalStateStore
let restart: RestartService
let nextSend: NextSend
let orch: OrchestratorHooks
let app: FastifyInstance
let taskWake: TaskWake
let queue: OperatorQueueService
let wake: WakeOffline
let a: Project
let b: Project
let states: TerminalStateDto[]
let sent: string[]
let updates: { id: number; status: string }[]
let triaged: [number, string][]
let logs: string[]
let installed: (id: string) => boolean
let closeTui: () => void

const tasks = () => createTasksService(db)
const A = () => ({ projectId: a.id, engine: 'claude' })
const cards = (t = A()) => wake.cardsFor(t.projectId, t.engine)
/** O último estado publicado do terminal. */
const shown = (projectId: number, engine = 'claude') =>
  states.filter((s) => s.projectId === projectId && s.engine === engine).at(-1)?.wakeRequests
const starts = (p: Project) => created.filter((path) => path === p.path).length
const liveOf = (p: Project) => mgr.list().filter((s) => s.projectId === p.id && ACTIVE.has(s.status))
const codeOf = (fn: () => unknown): string | undefined => {
  try { fn() } catch (err) { return err instanceof UserError ? err.code : `sem código: ${(err as Error).message}` }
  return undefined
}

const project = (name: string, engines = ['claude']): Project =>
  projects.create({ name, path: mkdtempSync(join(tmpdir(), 'wo-')), engines })

/** Sessão parada de antes, com o fim do último turno. */
function used(p: Project, engine: string, endedAt: string | null, updatedAt = endedAt ?? '2026-12-01 00:00:00'): void {
  db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, turn_ended_at, updated_at) VALUES (?, ?, ?, 'stopped', ?, ?)`)
    .run(randomUUID(), p.id, engine, endedAt, updatedAt)
}

/** Um pedido na fila, com o aviso de mudança que o orchestrator dá. */
function ask(description: string, o: { from?: Project | null; engine?: string | null; to?: Project; kind?: TaskKind } = {}): number {
  const from = o.from === undefined ? a : o.from
  const to = o.to ?? b
  const { id } = tasks().create(from?.id ?? null, to.id, description, 'queued', o.engine === undefined ? 'claude' : o.engine, undefined, { kind: o.kind })
  wake.refresh(to.id)
  return id
}

beforeAll(() => {
  // As engines leem as conversas do storage das CLIs: nunca o do usuário.
  const home = mkdtempSync(join(tmpdir(), 'wo-home-'))
  process.env.CLAUDE_CONFIG_DIR = join(home, 'claude')
  process.env.CODEX_HOME = join(home, 'codex')
})

beforeEach(() => {
  db = openDb(':memory:')
  projects = createProjectsService(db)
  created = []; states = []; sent = []; updates = []; triaged = []; logs = []
  cli = 'ok'
  installed = () => true
  a = project('A')
  b = project('B', ['claude', 'codex'])
  store = createTerminalStateStore(db)
  build()
})

/** Monta os serviços sobre o banco atual; chamar de novo simula o Claudinei subindo outra vez. */
function build(): void {
  let arbiter: NextSend | undefined
  let card: WakeOffline | undefined
  mgr = createSessionManager({
    db, sessionFactory: fakeFactory, broadcast: () => {},
    onSessionAvailable: (projectId, ctx) => { if (ctx) arbiter?.onSessionAvailable({ projectId, ...ctx }) },
    onPresenceChanged: (projectId) => card?.refresh(projectId),
    onAgentAnswered: (projectId, engine) => card?.onAgentAnswered(projectId, engine),
    onTurnResult: (projectId, engine, info) => queue.onTurnResult(projectId, engine, info),
    onSessionDied: (projectId, engine) => queue.onSessionDied(projectId, engine),
    terminalLauncher: (opts) => { closeTui = opts.onExit; return 'token' },
  })
  const original = mgr.sendAsClaudinei.bind(mgr)
  mgr.sendAsClaudinei = (localId: string, text: string) => { sent.push(text); original(localId, text) }
  const holds = (projectId: number, engine: string) => mgr.isShuttingDown() || holdsForNotice(store.get(projectId, engine))
  app = Fastify({ logger: false })
  orch = registerOrchestratorRoutes(app, {
    db, manager: mgr, broadcast: (m) => updates.push((m as { task: { id: number; status: string } }).task),
    canTake: (projectId, engine) => !holds(projectId, engine),
    onTaskEnded: (id) => taskWake.onTaskEnded(id),
    onQueueChanged: (projectId) => card?.refresh(projectId),
  })
  const liveLocalId = (projectId: number, engine: string) =>
    mgr.list().find((s) => s.projectId === projectId && s.engine === engine && ACTIVE.has(s.status))?.localId ?? null
  queue = createOperatorQueueService({
    store: createOperatorQueueStore(db), manager: mgr, holds, liveLocalId,
    broadcast: (m) => card?.refresh((m as { projectId: number }).projectId),
    acceptsMidTurn: () => true, isShuttingDown: () => mgr.isShuttingDown(),
  })
  nextSend = arbiter = createNextSend({
    providers: [
      { name: 'operator-queue', slot: 3, offer: (ctx) => queue.offer(ctx) },
      { name: 'agent-tasks', slot: 5, offer: (ctx) => orch.drain(ctx.projectId, ctx.localId) },
    ],
    holds,
    isFree: (localId) => { const s = mgr.get(localId); return !!s && mgr.hasFreeSession(s.projectId, { localId }) },
    liveLocalId,
    log: (m) => logs.push(m),
  })
  restart = createRestartService({
    db, manager: mgr, store, orchestrator: () => orch,
    broadcast: (m) => {
      const { state } = m as { state: TerminalStateDto }
      states.push(state)
      queueMicrotask(() => nextSend.poke(state.projectId, state.engine))
    },
    closeInterruptedRuns: () => 0,
    log: (m) => logs.push(m),
    withList: (read) => wake.withCards(read),
    decorate: (projectId, engine) => ({ ...taskWake.decorate(projectId, engine), wakeRequests: wake.cardsFor(projectId, engine) }),
    decoratedTerminals: () => [...taskWake.terminals(), ...wake.terminals()],
  })
  taskWake = createTaskWake({ db, manager: mgr, store, restart, nextSend: () => nextSend, holds, log: (m) => logs.push(m) })
  nextSend.register(taskWake.provider)
  wake = card = createWakeOffline({
    db, manager: mgr, store, restart, nextSend: () => nextSend,
    onTaskEnded: (id) => taskWake.onTaskEnded(id),
    resultsOnStart: (projectId, engine) => taskWake.resultsOnStart(projectId, engine),
    broadcast: (m) => updates.push((m as { task: { id: number; status: string } }).task),
    triageWaker: { wake: (projectId, reason) => triaged.push([projectId, reason]) },
    installed: (id) => installed(id),
    log: (m) => logs.push(m),
  })
}

afterEach(async () => {
  await mgr.stopAll()
  await app.close()
  await flushed() // a última publicação é deste teste, e não do seguinte
  expect(logs).toEqual([])
})

/** Sobe uma sessão do terminal e espera ficar livre. */
async function up(p: Project, engine = 'claude'): Promise<string> {
  const { localId } = mgr.start(p, { engine })
  await waitUntil(() => mgr.get(localId)?.status === 'idle')
  return localId
}

describe('o cartão', () => {
  it('o motor parado do próprio projeto pede confirmação e só ele recebe a tarefa', async () => {
    await up(b, 'codex')
    const source = { projectId: b.id, engine: 'codex' }
    const { id } = (await app.inject({ method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: b.id, fromEngine: 'codex', toProjectName: '@[B]#claude', description: 'revisar' } })).json()
    const [card] = cards(source)
    expect(card).toMatchObject({ suggested: 'claude', requestedEngine: 'claude', engines: [{ id: 'claude' }], requests: [{ id }] })
    expect(tasks().get(id)).toMatchObject({ status: 'queued', requestedEngine: 'claude', toEngine: null })
    expect(codeOf(() => wake.wake(source, b.id, [id], 'codex', card.revision))).toBe('wake_gone')
    expect(starts(b)).toBe(1)
    wake.wake(source, b.id, [id], undefined, card.revision)
    await waitUntil(() => tasks().get(id)?.status === 'completed')
    expect(tasks().get(id)?.toEngine).toBe('claude')
    expect(cards(source)).toEqual([])
  })

  it('separa cartões por motor, recusa misturar pedidos e preserva o destino na fila', async () => {
    const request = (toEngine: string) => app.inject({ method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: a.id, fromEngine: 'claude', toProjectName: 'B', toEngine, description: 'revisar' } })
    const first = (await request('claude')).json().id
    const second = (await request('codex')).json().id
    expect((await request('codex')).json()).toMatchObject({ reason: 'duplicate' })
    const [one, two] = cards()
    expect(one).toMatchObject({ requestedEngine: 'claude', requests: [{ id: first }], otherRequests: 0 })
    expect(two).toMatchObject({ requestedEngine: 'codex', requests: [{ id: second }], otherRequests: 0 })
    expect(codeOf(() => wake.leave(A(), b.id, [first, second]))).toBe('wake_gone')
    wake.leave(A(), b.id, [first], one.revision)
    wake.wake(A(), b.id, [second], 'codex', two.revision)
    await waitUntil(() => tasks().get(second)?.status === 'completed')
    expect(tasks().get(second)?.toEngine).toBe('codex')
    expect(tasks().get(first)).toMatchObject({ status: 'queued', parked: 1 })
    mgr.start(b, { engine: 'claude' })
    await waitUntil(() => tasks().get(first)?.status === 'completed')
    expect(tasks().get(first)?.toEngine).toBe('claude')
  })

  it('a confirmação inclui os outros pedidos compatíveis com cada escolha', async () => {
    const id = ask('pedido geral')
    const [before] = cards()
    await app.inject({ method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: a.id, fromEngine: 'claude', toProjectName: '@[B]#codex', description: 'pedido fixo' } })
    const [general, pinned] = cards()
    expect(general.otherRequests).toBe(0)
    expect(general.engines.find(e => e.id === 'codex')?.otherRequests).toBe(1)
    expect(pinned.otherRequests).toBe(1)
    expect(codeOf(() => wake.wake(A(), b.id, [id], 'codex', before.revision))).toBe('wake_gone')
  })

  it('sugere o motor da origem, com alternativa quando ele não está instalado', () => {
    const id = ask('revisar', { engine: 'codex' })
    const from = { projectId: a.id, engine: 'codex' }
    expect(cards(from)[0].suggested).toBe('codex')
    installed = e => e === 'claude'
    const [card] = cards(from)
    expect(card.suggested).toBe('claude')
    wake.wake(from, b.id, [id], undefined, card.revision)
    expect(liveOf(b)[0].engine).toBe('claude')
  })

  it('um pedido fixado no motor ocupado espera sem prender a fila do outro', async () => {
    const first = await up(b, 'claude')
    await up(b, 'codex')
    mgr.send(first, 'demorada')
    const send = (text: string, requestedEngine?: string) => {
      const result = orch.enqueue({
        target: b, fromProjectId: a.id, fromEngine: 'claude', text, requestedEngine, kind: 'task',
      })
      if (result.refused) throw new Error(result.message)
      return result.id
    }
    const held = send('uma', 'claude')
    const free = send('outra')
    await waitUntil(() => tasks().get(free)?.status === 'completed')
    expect(tasks().get(free)?.toEngine).toBe('codex')
    expect(tasks().get(held)?.status).toBe('queued')
    expect(cards()).toEqual([])
    await mgr.interrupt(first)
    await waitUntil(() => tasks().get(held)?.status === 'completed')
    expect(tasks().get(held)?.toEngine).toBe('claude')
  })
  it('uma consulta de motores por destino no lote e nenhuma decisão em cache entre listas', () => {
    const c = project('C')
    const first = ask('um')
    const second = ask('dois', { from: c })
    let checks = 0
    installed = () => { checks++; return true }
    const list = () => restart.list().flatMap((s) => s.wakeRequests)
    expect(list().map((card) => card.requests[0].id)).toEqual([first, second])
    expect(checks).toBe(2) // dois motores em B compartilhados por ambas as origens
    wake.leave(A(), b.id, [first])
    expect(list()).toMatchObject([{ requests: [{ id: second }], otherRequests: 1 }])
    expect(checks).toBe(4)
    expect(() => wake.withCards(() => { throw new Error('falha') })).toThrow('falha')
    tasks().park([second])
    expect(list()).toEqual([])
    expect(wake.terminals()).toEqual([])
  })

  it('tarefa a um B offline: cartão no terminal de origem, com o motor da origem mesmo que outro tenha sido usado por último', async () => {
    used(b, 'claude', '2026-12-01 10:00:00', '2026-12-22 10:00:00')
    used(b, 'codex', '2026-12-19 10:00:00')
    const id = ask('Revise o contrato')
    const outra = ask('de ninguém', { from: null })
    const card = {
      revision: expect.any(String),
      projectId: b.id, projectName: 'B', suggested: 'claude',
      engines: [
        { id: 'claude', lastUsedAt: '2026-12-01 10:00:00', blocked: null, operatorMessages: 0, goal: false, taskResults: 0 },
        { id: 'codex', lastUsedAt: '2026-12-19 10:00:00', blocked: null, operatorMessages: 0, goal: false, taskResults: 0 },
      ],
      requests: [{ id, kind: 'task', excerpt: 'Revise o contrato' }],
      otherRequests: 1, error: null,
    }
    expect(cards()).toEqual([card])
    await flushed()
    // Duas mudanças no mesmo tique: uma publicação só.
    expect(states).toHaveLength(1)
    expect(states[0]).toMatchObject({ projectId: a.id, engine: 'claude', wakeRequests: [card] })
    // A lista que a tela lê ao abrir traz o terminal mesmo sem linha de estado.
    expect(restart.list().map((s) => [s.projectId, s.wakeRequests.length])).toEqual([[a.id, 1]])
    expect(wake.hasCard(id)).toBe(true)
    expect(wake.hasCard(outra)).toBe(false)
    expect(starts(b)).toBe(0)
  })

  it('encerrando, nenhum pedido tem cartão: todo terminal parece offline e ninguém foi consultado', async () => {
    await up(b)
    const id = ask('trabalho')
    mgr.beginShutdown()
    await mgr.stopAll()
    expect(wake.hasCard(id)).toBe(false)
  })

  it('vários pedidos ao mesmo B num cartão só; outro destino tem o seu', () => {
    const c = project('C')
    const t = ask('um')
    const q = ask('dois?', { kind: 'question' })
    ask('três', { to: c })
    expect(cards().map((k) => [k.projectName, k.requests.map((r) => [r.id, r.kind]).slice(0, 2)])).toEqual([
      ['B', [[t, 'task'], [q, 'question']]], ['C', [[expect.any(Number), 'task']]],
    ])
  })

  it('B ligado, em repouso ou in_terminal: sem cartão', async () => {
    store.recordUsageLimit(b.id, 'claude', { resetsAt: null, origin: 'operator' }) // segura a entrega
    const localId = await up(b)
    const id = ask('trabalho')
    expect(cards()).toEqual([])
    expect(wake.hasCard(id)).toBe(false)
    expect(wake.terminals()).toEqual([])
    await mgr.openInTerminal(localId)
    expect(cards()).toEqual([])
    await flushed()
    expect(states).toEqual([])
    expect(triaged).toEqual([])

    // O Codex em repouso solta o processo, mas segue ligado.
    const c = project('C', ['codex'])
    cli = 'codex'
    const { localId: emRepouso } = mgr.start(c, { engine: 'codex' })
    mgr.send(emRepouso, 'oi')
    await waitUntil(() => codex.status === 'needs_attention')
    codex.markRead()
    await codex.rest()
    expect(codex.resting).toBe(true)
    store.recordUsageLimit(c.id, 'codex', { resetsAt: null, origin: 'operator' })
    ask('trabalho', { to: c })
    expect(cards()).toEqual([])
  })

  it('cartão some quando o B sobe por fora ou abre no terminal embutido, e volta quando ele fica offline sem receber', async () => {
    for (const engine of ['claude', 'codex']) store.recordUsageLimit(b.id, engine, { resetsAt: null, origin: 'operator' })
    ask('trabalho')
    await flushed()
    expect(shown(a.id)).toHaveLength(1)
    const localId = await up(b)
    expect(shown(a.id)).toEqual([])
    await mgr.stop(localId)
    await flushed()
    expect(shown(a.id)).toHaveLength(1)
    // Do chat ao terminal embutido a sessão para e reabre: o cartão não pisca no meio.
    const outra = await up(b, 'codex')
    await flushed()
    states = []; triaged = []
    await mgr.openInTerminal(outra)
    await flushed()
    expect(states.filter((s) => s.wakeRequests.length > 0)).toEqual([])
    expect(triaged).toEqual([])
    closeTui()
    await flushed()
    expect(shown(a.id)).toHaveLength(1)
  })

  it('B excluído com pedido na fila: o estado de A é republicado sem cartão', async () => {
    ask('trabalho')
    await flushed()
    expect(shown(a.id)).toHaveLength(1)
    projects.remove(b.id)
    wake.refresh(b.id)
    await flushed()
    expect(states).toHaveLength(2)
    expect(shown(a.id)).toEqual([])
  })

  it('A excluído: nada é publicado para um terminal que não existe', async () => {
    ask('trabalho')
    await flushed()
    states = []
    projects.remove(a.id)
    wake.refresh()
    await flushed()
    expect(states).toEqual([])
  })

  it('fila do operador pausada não conta em operatorMessages', () => {
    const queue = createOperatorQueueStore(db)
    queue.add(b.id, 'claude', 'um'); queue.add(b.id, 'claude', 'dois'); queue.add(b.id, 'codex', 'três')
    queue.setPaused(b.id, 'codex', 'manual')
    ask('trabalho')
    expect(cards()[0].engines.map((e) => [e.id, e.operatorMessages])).toEqual([['claude', 2], ['codex', 0]])
  })

  it('o /goal que a subida continuaria, por motor: só o ativo ou o que espera tarefas', () => {
    ask('trabalho')
    const goals = () => cards()[0].engines.map((e) => [e.id, e.goal])
    expect(goals()).toEqual([['claude', false], ['codex', false]])
    store.startGoal(b.id, 'codex', 'testes verdes')
    expect(goals()).toEqual([['claude', false], ['codex', true]])
    for (const [status, runs] of [['waiting', true], ['paused', false], ['cap', false], ['done', false]] as const) {
      store.setGoalStatus(b.id, 'codex', status, status === 'paused' ? 'operator' : null)
      expect(goals()).toEqual([['claude', false], ['codex', runs]])
    }
  })

  it('os resultados das tarefas do B que a subida entregaria, por motor', () => {
    const c = project('C')
    /** Uma tarefa do B a C que já terminou, com o aviso por entregar. */
    const feita = (engine: string | null) => {
      const { id } = tasks().create(b.id, c.id, 'x', 'in_progress', engine)
      tasks().setResult(id, 'completed', 'ok')
      tasks().setNotify([id], 'pending')
      return id
    }
    ask('trabalho')
    const results = () => cards()[0].engines.map((e) => [e.id, e.taskResults])
    expect(results()).toEqual([['claude', 0], ['codex', 0]])
    const doClaude = feita('claude')
    feita('claude'); feita('codex')
    expect(results()).toEqual([['claude', 2], ['codex', 1]])
    tasks().setNotify([doClaude], 'delivered')
    // Sem motor de origem, vai ao motor que subir, seja qual for.
    used(b, 'claude', '2026-12-20 10:00:00')
    feita(null)
    expect(results()).toEqual([['claude', 2], ['codex', 2]])
    // Segurados pelo Esc, não saem na subida: como a fila pausada, não contam.
    taskWake.onTurnResult(b.id, 'claude', { isError: false, interrupted: true, limited: false, origin: 'operator' })
    expect(results()).toEqual([['claude', 0], ['codex', 2]])
    // Limite adiado que já reabriu: o motor está livre, e os resultados seguem segurados.
    store.recordUsageLimit(b.id, 'codex', { resetsAt: 1, origin: 'operator' })
    store.setLimitAction(b.id, 'codex', 'snoozed')
    expect(cards()[0].engines[1]).toMatchObject({ blocked: null, taskResults: 0 })
  })

  it('o que o cartão anuncia é o que a subida entrega: resultado, pedido e goal, no motor escolhido', async () => {
    const c = project('C')
    store.startGoal(b.id, 'claude', 'testes verdes')
    const { id: feita } = tasks().create(b.id, c.id, 'x', 'in_progress', null)
    tasks().setResult(feita, 'completed', 'ok')
    tasks().setNotify([feita], 'pending')
    used(b, 'codex', '2026-12-20 10:00:00')
    const id = ask('trabalho')
    expect(cards()[0].engines).toMatchObject([{ id: 'claude', goal: true, taskResults: 1 }, { id: 'codex', goal: false, taskResults: 1 }])
    wake.wake(A(), b.id, [id], 'claude')
    await waitUntil(() => tasks().get(id)?.status === 'completed')
    expect(sent).toEqual([expect.stringContaining(`Task #${feita} sent to C completed.`)])
    expect(tasks().get(feita)?.notify).toBe('delivered')
  })

  it('trecho em uma linha, 200 caracteres, sem partir emoji', () => {
    ask('  um\n\n dois\t três  ')
    ask('x'.repeat(200))
    ask('y'.repeat(199) + '😀z')
    expect(cards()[0].requests.map((r) => r.excerpt)).toEqual(['um dois três', 'x'.repeat(200), 'y'.repeat(199) + '…'])
  })

  it('tarefa antiga sem motor de origem aparece no motor mais recente de A; sem projeto de origem, em lugar nenhum', async () => {
    used(a, 'claude', '2026-12-10 10:00:00')
    used(a, 'codex', '2026-12-20 10:00:00')
    const id = ask('antiga', { engine: null })
    ask('órfã', { from: null, engine: null })
    expect(wake.terminals()).toEqual([{ projectId: a.id, engine: 'codex' }])
    expect(cards({ projectId: a.id, engine: 'codex' })[0]).toMatchObject({ requests: [{ id }], otherRequests: 1 })
    expect(cards()).toEqual([])
    await flushed()
    // A sessão que sobe em A muda o motor do cartão: os dois terminais são republicados.
    await up(a)
    await flushed()
    expect(shown(a.id, 'codex')).toEqual([])
    expect(shown(a.id)).toHaveLength(1)
  })

  it('nenhum motor instalado: suggested nulo', () => {
    installed = () => false
    ask('trabalho')
    expect(cards()[0]).toMatchObject({ suggested: null, engines: [] })
    expect(codeOf(() => wake.wake(A(), b.id, cards()[0].requests.map((r) => r.id), 'claude'))).toBe('wake_engine_unavailable')
  })
})

describe('acordar', () => {
  it('acordar sobe o motor escolhido, entrega o pedido e o cartão some', async () => {
    used(b, 'claude', '2026-12-20 10:00:00')
    const id = ask('trabalho')
    await flushed()
    wake.wake(A(), b.id, [id], 'codex')
    expect(liveOf(b).map((s) => s.engine)).toEqual(['codex'])
    expect(tasks().get(id)).toMatchObject({ status: 'in_progress', toEngine: 'codex' })
    await flushed()
    expect(shown(a.id)).toEqual([])
    await waitUntil(() => tasks().get(id)?.status === 'completed')
    expect(liveOf(b)).toHaveLength(1)
  })

  it('acordar duas vezes no mesmo tique: uma sessão só, sem erro', async () => {
    const id = ask('trabalho')
    wake.wake(A(), b.id, [id], 'claude')
    wake.wake(A(), b.id, [id], 'codex')
    expect(starts(b)).toBe(1)
    expect(liveOf(b).map((s) => s.engine)).toEqual(['claude'])
    await waitUntil(() => tasks().get(id)?.status === 'completed')
  })

  it('sem motor informado, usa o da origem quando disponível', () => {
    used(b, 'codex', '2026-12-20 10:00:00')
    const id = ask('trabalho')
    wake.wake(A(), b.id, [id])
    expect(liveOf(b).map((s) => s.engine)).toEqual(['claude'])
  })

  it('bringUp que lança: o cartão fica com o motivo e nada foi entregue', async () => {
    const id = ask('trabalho')
    cli = 'recusa'
    expect(() => wake.wake(A(), b.id, [id], 'claude')).toThrow('motor recusou')
    expect(tasks().get(id)).toMatchObject({ status: 'queued', wakeError: 'motor recusou' })
    await flushed()
    expect(shown(a.id)).toMatchObject([{ error: 'motor recusou', requests: [{ id }] }])
    cli = 'ok'
    wake.wake(A(), b.id, [id], 'claude')
    expect(tasks().get(id)).toMatchObject({ status: 'in_progress', wakeError: null })
  })

  it('B que morre ao subir: o cartão volta com o motivo e nada é reenviado sozinho', async () => {
    const id = ask('trabalho')
    ask('outro')
    cli = 'ausente'
    wake.wake(A(), b.id, [id], 'claude')
    await waitUntil(() => tasks().get(id)?.status === 'queued')
    await flushed()
    expect(shown(a.id)).toMatchObject([{ error: expect.stringContaining('/nao/existe/cli'), requests: [{ id }, {}] }])
    await pause()
    expect(starts(b)).toBe(1)
    expect(tasks().get(id)?.status).toBe('queued')
    expect(sent).toEqual([])
  })

  it('quem perguntou é excluído enquanto o B sobe e morre: a pergunta fecha em vez de voltar à fila', async () => {
    const pergunta = ask('crash', { kind: 'question' })
    wake.wake(A(), b.id, [pergunta], 'claude')
    expect(tasks().get(pergunta)?.status).toBe('in_progress')
    projects.remove(a.id)
    await waitUntil(() => liveOf(b).length === 0)
    await flushed()
    expect(tasks().get(pergunta)).toMatchObject({ status: 'failed', result: CANCELLED_TEXT, notify: 'none' })
  })

  it('motor escolhido à mão que morre ao subir não vira o último usado', async () => {
    used(b, 'claude', '2026-12-01 10:00:00')
    used(b, 'codex', '2026-12-19 10:00:00')
    const id = ask('trabalho')
    const antes = cards()[0].engines
    cli = 'ausente'
    wake.wake(A(), b.id, [id], 'claude')
    await waitUntil(() => liveOf(b).length === 0)
    await flushed()
    expect(shown(a.id)).toMatchObject([{ suggested: 'claude', engines: antes, error: expect.stringContaining('/nao/existe/cli') }])
    // O motor que responde e depois morre foi usado.
    cli = 'ok'
    wake.wake(A(), b.id, [id], 'claude')
    await waitUntil(() => tasks().get(id)?.status === 'completed')
    mgr.send(liveOf(b)[0].localId, 'crash')
    await waitUntil(() => liveOf(b).length === 0)
    ask('outro')
    expect(cards()[0]).toMatchObject({ suggested: 'claude' })
    expect(cards()[0].engines[0].lastUsedAt! > '2026-12-19 10:00:00').toBe(true)
  })

  it('B que morre com a mensagem da fila do operador: ela volta à frente, pausada, e o cartão mostra o motivo', async () => {
    const id = ask('trabalho')
    queue.add(b.id, 'claude', 'primeira'); queue.add(b.id, 'claude', 'segunda')
    cli = 'ausente'
    wake.wake(A(), b.id, [id], 'claude')
    expect(queue.dto(b.id, 'claude').items.map((i) => i.text)).toEqual(['segunda'])
    await waitUntil(() => liveOf(b).length === 0)
    await flushed()
    expect(tasks().get(id)).toMatchObject({ status: 'queued', toEngine: null })
    expect(queue.dto(b.id, 'claude')).toMatchObject({ items: [{ text: 'primeira' }, { text: 'segunda' }], paused: true })
    expect(shown(a.id)).toMatchObject([{ error: expect.stringContaining('/nao/existe/cli'), requests: [{ id }] }])
    await pause()
    expect(starts(b)).toBe(1)
    expect(queue.dto(b.id, 'claude').items).toHaveLength(2)
  })

  it('dois terminais de origem: o clique em C entrega o pedido de A, o B morre, e os dois cartões voltam com o motivo', async () => {
    const c = project('C')
    ask('de A')
    const deC = ask('de C', { from: c })
    cli = 'ausente'
    wake.wake({ projectId: c.id, engine: 'claude' }, b.id, [deC], 'claude')
    await waitUntil(() => liveOf(b).length === 0)
    await flushed()
    const card = [{ error: expect.stringContaining('/nao/existe/cli') }]
    expect([shown(a.id), shown(c.id)]).toMatchObject([card, card])
  })

  it('o motivo de uma falha antiga sai de todos os pedidos quando o agente do B responde, e só então', async () => {
    const c = project('C')
    const deA = ask('demorada')
    const deC = ask('de C', { from: c })
    const erros = () => [deA, deC].map((id) => tasks().get(id)?.wakeError)
    const falha = expect.stringContaining('/nao/existe/cli')
    cli = 'ausente'
    wake.wake({ projectId: c.id, engine: 'claude' }, b.id, [deC], 'claude')
    await waitUntil(() => liveOf(b).length === 0)
    expect(erros()).toEqual([falha, falha])

    // O processo sobe e morre logo depois, sem resposta: o motivo do pedido de C fica.
    cli = 'ok'
    queue.add(b.id, 'claude', 'crash')
    wake.wake(A(), b.id, [deA], 'claude')
    await waitUntil(() => liveOf(b).length === 0)
    expect(erros()).toEqual([expect.any(String), falha])

    // O agente responde o pedido de A (a mensagem do operador ficou pausada); o de C segue na fila, e o B para sem recebê-lo.
    wake.wake(A(), b.id, [deA], 'claude')
    expect(tasks().get(deC)?.wakeError).toEqual(falha)
    await waitUntil(() => tasks().get(deC)?.wakeError === null)
    expect(tasks().get(deC)?.status).toBe('queued')
    await mgr.stop(liveOf(b)[0].localId)
    await flushed()
    expect(shown(c.id)).toMatchObject([{ error: null, requests: [{ id: deC }] }])
  })

  it('o agente já tinha respondido: a morte não devolve a mensagem do operador nem marca o pedido', async () => {
    queue.add(b.id, 'claude', 'oi'); queue.add(b.id, 'claude', 'crash')
    const id = ask('trabalho')
    wake.wake(A(), b.id, [id], 'claude')
    await waitUntil(() => liveOf(b).length === 0)
    await flushed()
    expect(queue.dto(b.id, 'claude')).toMatchObject({ items: [], paused: false })
    expect(tasks().get(id)).toMatchObject({ status: 'queued', wakeError: null })
    expect(shown(a.id)).toMatchObject([{ error: null, requests: [{ id }] }])
  })

  it('B parado antes de responder: a tentativa é esquecida, sem motivo no cartão', async () => {
    const id = ask('trabalho')
    queue.add(b.id, 'claude', 'demorada')
    wake.wake(A(), b.id, [id], 'claude')
    await mgr.stop(liveOf(b)[0].localId)
    expect(tasks().get(id)).toMatchObject({ status: 'queued', wakeError: null })
    expect(queue.dto(b.id, 'claude').items).toEqual([])
  })

  it('motor com limite ou interrompido: blocked, e acordar por ele recusa wake_engine_blocked; outro motor sobe', () => {
    b = project('B2', ['claude', 'codex', 'kimi'])
    store.recordUsageLimit(b.id, 'claude', { resetsAt: null, origin: 'operator' })
    store.recordUsageLimit(b.id, 'codex', { resetsAt: null, origin: 'operator' })
    store.markInterrupted(b.id, 'codex', 'x', null)
    const id = ask('trabalho')
    expect(cards()[0].engines.map((e) => [e.id, e.blocked])).toEqual([['claude', 'usage_limit'], ['codex', 'interrupted'], ['kimi', null]])
    expect(codeOf(() => wake.wake(A(), b.id, [id], 'claude'))).toBe('wake_engine_blocked')
    expect(codeOf(() => wake.wake(A(), b.id, [id], 'codex'))).toBe('wake_engine_blocked')
    expect(starts(b)).toBe(0)
    wake.wake(A(), b.id, [id], 'kimi')
    expect(tasks().get(id)).toMatchObject({ status: 'in_progress', toEngine: 'kimi' })
  })

  it('motor fora da lista ou não instalado: wake_engine_unavailable', () => {
    const id = ask('trabalho')
    expect(codeOf(() => wake.wake(A(), b.id, [id], 'kimi'))).toBe('wake_engine_unavailable')
    installed = (engine) => engine === 'claude'
    expect(codeOf(() => wake.wake(A(), b.id, [id], 'codex'))).toBe('wake_engine_unavailable')
    expect(starts(b)).toBe(0)
  })

  it('ids de outro terminal ou já fora da fila: wake_gone, e nada sobe', () => {
    const c = project('C')
    const alheia = ask('de C', { from: c })
    const outroMotor = ask('do codex de A', { engine: 'codex' })
    const cancelada = ask('cancelada')
    tasks().cancelQueued(cancelada)
    expect(codeOf(() => wake.wake(A(), b.id, [alheia, outroMotor, cancelada, 999], 'claude'))).toBe('wake_gone')
    expect(starts(b)).toBe(0)
  })

  it('dois terminais de origem: acordar por um entrega os dois e os dois cartões somem', async () => {
    const c = project('C')
    const deA = ask('de A')
    const deC = ask('de C', { from: c })
    await flushed()
    expect([shown(a.id), shown(c.id)]).toMatchObject([[{ otherRequests: 1 }], [{ otherRequests: 1 }]])
    wake.wake(A(), b.id, [deA], 'claude')
    await flushed()
    expect([shown(a.id), shown(c.id)]).toEqual([[], []])
    await waitUntil(() => [deA, deC].every((id) => tasks().get(id)?.status === 'completed'))
    expect(starts(b)).toBe(1)
  })
})

describe('deixar na fila e cancelar', () => {
  it('deixar na fila: o cartão some e o pedido segue queued', async () => {
    const id = ask('trabalho')
    const deC = ask('de C', { from: project('C') })
    await flushed()
    wake.leave(A(), b.id, [id, deC])
    expect(cards()).toEqual([])
    await flushed()
    expect(shown(a.id)).toEqual([])
    expect(tasks().get(id)).toMatchObject({ status: 'queued', parked: 1 })
    expect(tasks().get(deC)?.parked).toBe(0) // não é deste A
    mgr.start(b, { engine: 'claude' })
    await waitUntil(() => tasks().get(id)?.status === 'completed')
  })

  it('cancelar fecha só os ids listados, com CANCELLED_TEXT, e avisa a origem', async () => {
    await up(a)
    const id = ask('um')
    const fica = ask('dois')
    const deC = ask('de C', { from: project('C') })
    expect(wake.cancel(A(), b.id, [id, deC])).toEqual({ cancelled: [id], delivered: [] })
    expect(tasks().get(id)).toMatchObject({ status: 'failed', result: CANCELLED_TEXT })
    expect([fica, deC].map((x) => tasks().get(x)?.status)).toEqual(['queued', 'queued'])
    expect(updates).toMatchObject([{ id, status: 'failed' }])
    expect(sent).toEqual([`${TASK_RESULT_PREFIX}: Task #${id} sent to B failed.\n${CANCELLED_TEXT}`])
    await flushed()
    expect(shown(a.id)).toMatchObject([{ requests: [{ id: fica }], otherRequests: 1 }])
    expect(starts(b)).toBe(0)
    // O segundo clique (outro navegador) encontra o pedido já cancelado e não avisa de novo.
    expect(wake.cancel(A(), b.id, [id])).toEqual({ cancelled: [id], delivered: [] })
    expect(sent).toHaveLength(1)
  })

  it('cancelar o que já foi entregue devolve o id em delivered e não mexe na tarefa', () => {
    const id = ask('trabalho')
    const naFila = ask('outro')
    wake.wake(A(), b.id, [id, naFila], 'claude')
    const antes = tasks().get(id)
    expect(wake.cancel(A(), b.id, [id, naFila])).toEqual({ cancelled: [naFila], delivered: [id] })
    expect(tasks().get(id)).toEqual(antes)
  })

  it('encerrando: as três ações recusam com shutting_down', () => {
    const id = ask('trabalho')
    mgr.beginShutdown()
    for (const fn of [() => wake.wake(A(), b.id, [id], 'claude'), () => wake.leave(A(), b.id, [id]), () => wake.cancel(A(), b.id, [id])]) {
      expect(codeOf(fn)).toBe('shutting_down')
    }
    expect(tasks().get(id)).toMatchObject({ status: 'queued', parked: 0 })
    expect(starts(b)).toBe(0)
  })
})

describe('triagem', () => {
  it('o cartão novo acorda a triagem uma vez; o que já existia na subida, não', async () => {
    ask('antiga')
    await flushed()
    expect(triaged).toEqual([[a.id, 'wake_request']])
    await app.close()
    triaged = []
    build()
    wake.refresh()
    await flushed()
    expect(triaged).toEqual([])
    ask('nova')
    await flushed()
    wake.refresh(b.id)
    await flushed()
    expect(triaged).toEqual([[a.id, 'wake_request']])
  })

  it('o encerramento derruba o B com pedido na fila: nem cartão nem triagem', async () => {
    store.recordUsageLimit(b.id, 'claude', { resetsAt: null, origin: 'operator' })
    await up(b)
    ask('trabalho')
    await flushed()
    mgr.beginShutdown()
    await mgr.stopAll()
    await flushed()
    expect(triaged).toEqual([])
    expect(states).toEqual([])
  })
})
