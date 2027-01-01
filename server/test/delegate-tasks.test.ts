import { fakeProbes } from './fake-probes.js'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Fastify from 'fastify'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager, STILLBORN_GRACE_MS, TASK_INTERRUPTED_TEXT } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { registerOrchestratorRoutes, type OrchestratorHooks } from '../src/routes/orchestrator.js'
import { createTasksService, type TasksService } from '../src/tasks.js'
import { TASK_CONTRACT } from '../src/delegate/texts.js'
import { createAnswering } from '../src/delegate/answering.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { createNextSend } from '../src/queue/next-send.js'
import { createOperatorQueueService, createOperatorQueueStore } from '../src/queue/operator-queue.js'
import '../src/engine/index.js'
import type { EngineSessionOptions } from '../src/engine/index.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { OpenCodeSession } from '../src/engine/opencode/opencode-session.js'
import { KimiSession as PrintSession } from './legacy-kimi.js'
import { KimiSession } from '../src/engine/kimi/kimi-session.js'
import { kimiHomeFor } from '../src/engine/kimi/kimi-home.js'

fakeProbes('models')

// Tarefa delegada sem prazo e o estado do aviso de resultado na linha da tarefa
// (trilha "Delegar e ser acordado + Goals", tarefa 1).

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

// setInterval fica de verdade: só setTimeout/clearTimeout são falsos nos testes
// com relógio, então esta espera continua andando.
const waitUntil = (cond: () => boolean, ms = 5000) => new Promise<void>((res, rej) => {
  const t0 = Date.now()
  const i = setInterval(() => {
    if (cond()) { clearInterval(i); res() } else if (Date.now() - t0 > ms) { clearInterval(i); rej(new Error('timeout')) }
  }, 10)
})

let db: Db
let origem: Project
let destino: Project
let tasks: TasksService
let mgr: ReturnType<typeof createSessionManager>
let orchestrator: OrchestratorHooks

beforeEach(async () => {
  // As sessões de verdade do Kimi preparam o data root: nunca o do usuário.
  vi.stubEnv('KIMI_CODE_HOME', mkdtempSync(join(tmpdir(), 'kimi-user-')))
  vi.stubEnv('CLAUDINEI_KIMI_HOMES', mkdtempSync(join(tmpdir(), 'kimi-homes-')))
  db = openDb(':memory:')
  const projects = createProjectsService(db)
  origem = projects.create({ name: 'Origem', path: mkdtempSync(join(tmpdir(), 'tm-')) })
  destino = projects.create({ name: 'Destino', path: mkdtempSync(join(tmpdir(), 'tm-')) })
  tasks = createTasksService(db)
  mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
  const app = Fastify()
  orchestrator = registerOrchestratorRoutes(app, { db, manager: mgr })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await mgr.stopAll()
})

const startIdle = async (project: Project) => {
  const { localId } = mgr.start(project, {})
  await waitUntil(() => mgr.get(localId)?.status === 'idle')
  return localId
}

describe('tarefa delegada sem prazo', () => {
  it('tarefa sem prazo: o turno longo do destino não fecha a tarefa sozinho', async () => {
    const localId = await startIdle(destino)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // "demorada": o fake responde mas nunca emite o result; o turno segue aberto.
    const { id } = tasks.create(origem.id, destino.id, 'demorada', 'queued', 'claude')
    expect(orchestrator.drain(destino.id)).toBe(true)
    await waitUntil(() => mgr.get(localId)?.status === 'working')
    vi.advanceTimersByTime(11 * 60_000)
    await new Promise((r) => setImmediate(r))
    expect(tasks.get(id)?.status).toBe('in_progress')
    expect(tasks.get(id)?.result).toBeNull()
  })

  it('tarefa religada (watchTurn) também não tem prazo', async () => {
    const localId = await startIdle(destino)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const cb = vi.fn()
    expect(mgr.watchTurn(localId, cb)).toBe(true)
    mgr.sendAsClaudinei(localId, 'demorada')
    await waitUntil(() => mgr.get(localId)?.status === 'working')
    vi.advanceTimersByTime(11 * 60_000)
    expect(cb).not.toHaveBeenCalled()
  })

  it('destino que morre depois de já ter respondido fecha a tarefa como failed', async () => {
    const localId = await startIdle(destino)
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    const { id } = tasks.create(origem.id, destino.id, 'crash', 'queued', 'claude')
    expect(orchestrator.drain(destino.id)).toBe(true)
    await waitUntil(() => tasks.get(id)?.status === 'failed')
    expect(tasks.get(id)?.result).toBe('target agent exited')
  })

  it('quem passa um prazo explícito ainda tem o prazo', async () => {
    const localId = await startIdle(destino)
    const calls: [string, string][] = []
    mgr.dispatchTask(destino.id, 'Origem', 'devagar', (s, r) => calls.push([s, r]), 50)
    await waitUntil(() => calls.length > 0)
    expect(calls[0]).toEqual(['failed', 'timed out'])
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
  })
})

/**
 * Sessão como a do Kimi e a do OpenCode: o interrupt() resolve na hora, e o
 * turno interrompido fecha DEPOIS, indo a idle sem nenhum result.
 */
class TurnBasedStub extends EventEmitter {
  status = 'starting'
  sessionId?: string
  lastStderr = ''
  sent: string[] = []
  start() { this.set('idle') }
  send(text: string) { this.sent.push(text); this.set('working') }
  markRead() {}
  interrupt() { return Promise.resolve() }
  /** O processo do turno interrompido saiu: idle, sem result. */
  closeInterrupted() { this.set('idle') }
  finish() {
    this.emit('event', { kind: 'result', subtype: 'success', isError: false, resultText: 'feito', costUsd: 0, raw: {} })
    this.set('needs_attention')
  }
  setModel() { return Promise.resolve() }
  setPermissionMode() { return Promise.resolve() }
  setEffort() { return Promise.resolve() }
  stop() { this.set('stopped'); return Promise.resolve() }
  set(s: string) { if (s !== this.status) { this.status = s; this.emit('status', s) } }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('destino que morre antes de responder', () => {
  let ended: number[]
  let changed: number[]
  let updates: { id: number; status: string; result: string | null }[]
  let stubs: { stub: TurnBasedStub; localId: string }[]
  let m: ReturnType<typeof createSessionManager>
  let orch: OrchestratorHooks

  /** Manager de dublês: cada start abre um, e o teste emite o que o motor emitiria. */
  const mount = (n = 1) => {
    ended = []; changed = []; stubs = []; updates = []
    const fila: TurnBasedStub[] = []
    m = createSessionManager({ db, sessionFactory: () => { const s = new TurnBasedStub(); fila.push(s); return s as never }, broadcast: () => {} })
    orch = registerOrchestratorRoutes(Fastify(), {
      db, manager: m, onTaskEnded: (id) => ended.push(id), onQueueChanged: (p) => changed.push(p),
      broadcast: (msg) => updates.push((msg as { task: (typeof updates)[number] }).task),
    })
    for (const engine of ['kimi', 'opencode'].slice(0, n)) {
      const { localId } = m.start(destino, { engine: engine as 'kimi' })
      stubs.push({ stub: fila.at(-1)!, localId })
    }
    return stubs[0]
  }
  const pedido = (description = 'trabalho') => tasks.create(origem.id, destino.id, description, 'queued', 'claude').id
  const errorResult = { kind: 'result', subtype: 'error', isError: true, resultText: 'quebrou', costUsd: 0, raw: {} }
  const assistant = { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'oi' }] }, raw: {} }

  afterEach(async () => { await m?.stopAll() })

  it('uma conclusão repetida não publica nem acorda a origem novamente',()=>{
    const {stub}=mount()
    const send=vi.spyOn(m,'dispatchTask')
    const id=pedido()
    expect(orch.drain(destino.id)).toBe(true)
    stub.finish()
    const before=updates.length
    send.mock.calls[0][3]('failed','tardia')
    expect(ended).toEqual([id])
    expect(updates).toHaveLength(before)
    expect(tasks.get(id)).toMatchObject({status:'completed',result:'feito'})
  })

  it('sessão que morre sem responder devolve a tarefa à fila com o motivo', async () => {
    ended = []; changed = []
    m = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
    const updates: { id: number; status: string; wakeError: string | null }[] = []
    orch = registerOrchestratorRoutes(Fastify(), {
      db, manager: m, onTaskEnded: (id) => ended.push(id), onQueueChanged: (p) => changed.push(p),
      broadcast: (msg) => updates.push((msg as { task: (typeof updates)[number] }).task),
    })
    const { localId } = m.start(destino, {})
    await waitUntil(() => m.get(localId)?.status === 'idle')
    const id = pedido('crash')
    expect(orch.drain(destino.id)).toBe(true)
    expect(changed).toEqual([destino.id])
    await waitUntil(() => tasks.get(id)?.status !== 'in_progress')
    expect(tasks.get(id)).toMatchObject({ status: 'queued', wakeError: 'target agent exited', toEngine: null, result: null })
    expect(ended).toEqual([])
    expect(changed).toEqual([destino.id, destino.id])
    expect(updates.at(-1)).toMatchObject({ id, status: 'queued', wakeError: 'target agent exited' })
    // Sem outra sessão viva, nada é reenviado sozinho.
    await new Promise((r) => setTimeout(r, 50))
    expect(tasks.get(id)?.status).toBe('queued')
  })

  it('o motivo é o stderr da sessão, quando há', () => {
    const { stub } = mount()
    const id = pedido()
    orch.drain(destino.id)
    stub.lastStderr = 'No conversation found'
    stub.set('dead')
    expect(tasks.get(id)).toMatchObject({ status: 'queued', wakeError: 'No conversation found' })
  })

  it('result com erro e morte no mesmo instante: devolve, sem fechar', () => {
    const { stub } = mount()
    const id = pedido()
    orch.drain(destino.id)
    stub.emit('event', errorResult)
    stub.set('needs_attention')
    stub.set('dead')
    expect(tasks.get(id)).toMatchObject({ status: 'queued', result: null })
    expect(ended).toEqual([])
  })

  it('result com erro seguido de morte também devolve; seguido de sessão viva fecha como falha uma só vez', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { stub } = mount()
    const morre = pedido()
    orch.drain(destino.id)
    stub.emit('event', errorResult)
    vi.advanceTimersByTime(STILLBORN_GRACE_MS - 1)
    expect(tasks.get(morre)?.status).toBe('in_progress')
    stub.set('dead')
    expect(tasks.get(morre)?.status).toBe('queued')
    // O relógio da espera saiu junto: nada fecha a que voltou à fila.
    vi.advanceTimersByTime(STILLBORN_GRACE_MS * 2)
    expect(tasks.get(morre)?.status).toBe('queued')
    expect(ended).toEqual([])

    tasks.cancelQueued(morre)
    const outro = mount()
    const vive = pedido()
    orch.drain(destino.id)
    outro.stub.emit('event', errorResult)
    outro.stub.set('needs_attention')
    vi.advanceTimersByTime(STILLBORN_GRACE_MS)
    expect(tasks.get(vive)).toMatchObject({ status: 'failed', result: 'quebrou' })
    expect(ended).toEqual([vive])
    outro.stub.set('dead')
    expect(tasks.get(vive)?.status).toBe('failed')
    expect(ended).toEqual([vive])
  })

  it('na espera depois do result com erro, a resposta a outro pedido prova que a sessão vive', () => {
    const { stub } = mount()
    const primeiro = pedido('um')
    orch.drain(destino.id)
    stub.emit('event', errorResult)
    stub.set('needs_attention')
    const segundo = pedido('dois')
    expect(orch.drain(destino.id)).toBe(true)
    stub.emit('event', assistant)
    expect(tasks.get(primeiro)).toMatchObject({ status: 'failed', result: 'quebrou' })
    expect(tasks.get(segundo)?.status).toBe('in_progress')
  })

  it('dois pedidos abertos na espera e o processo morre: os dois voltam à fila, em ordem e uma vez cada', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { stub } = mount()
    const primeiro = pedido('um')
    orch.drain(destino.id)
    stub.emit('event', errorResult)
    stub.set('needs_attention')
    const segundo = pedido('dois')
    expect(orch.drain(destino.id)).toBe(true)
    updates.length = 0
    stub.set('dead')
    vi.advanceTimersByTime(STILLBORN_GRACE_MS * 2)
    expect(updates.map((t) => [t.id, t.status])).toEqual([[primeiro, 'queued'], [segundo, 'queued']])
    expect(tasks.queuedTo(destino.id).map((t) => t.id)).toEqual([primeiro, segundo])
    expect(ended).toEqual([])
  })

  it('dois turnos com erro numa sessão que segue viva: cada pedido fecha com o próprio texto', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { stub } = mount()
    const primeiro = pedido('um')
    orch.drain(destino.id)
    stub.emit('event', { ...errorResult, resultText: 'erro do um' })
    stub.set('needs_attention')
    const segundo = pedido('dois')
    orch.drain(destino.id)
    vi.advanceTimersByTime(STILLBORN_GRACE_MS / 2)
    stub.emit('event', { ...errorResult, resultText: 'erro do dois' })
    stub.set('needs_attention')
    vi.advanceTimersByTime(STILLBORN_GRACE_MS)
    expect(tasks.get(primeiro)).toMatchObject({ status: 'failed', result: 'erro do um' })
    expect(tasks.get(segundo)).toMatchObject({ status: 'failed', result: 'erro do dois' })
    expect(ended).toEqual([primeiro, segundo])
  })

  it('o motivo guarda só o fim do stderr, sem partir um emoji', () => {
    const { stub } = mount()
    const id = pedido()
    orch.drain(destino.id)
    // O corte de 500 cai no meio do emoji: a metade solta sai.
    stub.lastStderr = `${'x'.repeat(9000)}😀${'y'.repeat(499)}`
    stub.set('dead')
    expect(tasks.get(id)).toMatchObject({ status: 'queued', wakeError: 'y'.repeat(499) })
  })

  /** Sessão de verdade do motor, com a CLI falsa: `text` escolhe como ela morre. */
  const morreNoMotor = async (engine: string, make: (opts: EngineSessionOptions) => unknown, text: string) => {
    ended = []; changed = []
    m = createSessionManager({ db, sessionFactory: make as never, broadcast: () => {} })
    orch = registerOrchestratorRoutes(Fastify(), { db, manager: m, onTaskEnded: (id) => ended.push(id) })
    m.start(destino, { engine })
    const id = pedido(text)
    expect(orch.drain(destino.id)).toBe(true)
    await waitUntil(() => tasks.get(id)?.status !== 'in_progress')
    return tasks.get(id)!
  }
  const fake = (name: string) => ({ binOverride: process.execPath, extraArgsOverride: [join(__dirname, name)] })

  it('Codex que cai com a primeira ferramenta rodando é falha comum: ela pode já ter tido efeito', async () => {
    const t = await morreNoMotor('codex', (o) => new CodexSession({ ...o, ...fake('fake-codex.mjs') }), '__crash_in_tool__')
    expect(t).toMatchObject({ status: 'failed', wakeError: null, toEngine: 'codex' })
    expect(t.result).toBeTruthy()
    expect(ended).toEqual([t.id])
  })

  it('Codex que cai na compactação que abre o turno devolve o pedido: o agente não fez nada', async () => {
    const t = await morreNoMotor('codex', (o) => new CodexSession({ ...o, ...fake('fake-codex.mjs') }), '__crash_in_compaction__')
    expect(t.status).toBe('queued')
    expect(ended).toEqual([])
  })

  it('OpenCode que cai depois do step_start é falha comum', async () => {
    process.env.OPENCODE_FAKE_CRASH = '1'
    try {
      const t = await morreNoMotor('opencode', (o) => new OpenCodeSession({ ...o, ...fake('fake-opencode.mjs') }), 'trabalho')
      expect(t).toMatchObject({ status: 'failed', wakeError: null, toEngine: 'opencode' })
      expect(ended).toEqual([t.id])
    } finally { delete process.env.OPENCODE_FAKE_CRASH }
  })

  /** Conversa do Kimi de um turno antigo, com uma ferramenta chamada há uma hora. */
  const conversaAntiga = () => {
    const home = kimiHomeFor(destino.path)
    const sessionDir = join(home, 'sessions', 'wd', 'session_velha')
    mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true })
    writeFileSync(join(home, 'session_index.jsonl'), JSON.stringify({ sessionId: 'session_velha', sessionDir, workDir: destino.path }) + '\n')
    writeFileSync(join(sessionDir, 'agents', 'main', 'wire.jsonl'),
      JSON.stringify({ type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 't0', name: 'Bash', args: {} }, time: Date.now() - 3_600_000 }) + '\n')
  }

  // O Kimi só escreve a chamada no stdout junto do resultado dela, e trata os
  // sinais: sai com 128+n, sem `signal`.
  it.each([
    ['SIGHUP tratado', { KIMI_FAKE_EXIT: '129' }, undefined, 'failed'],
    ['SIGINT tratado', { KIMI_FAKE_EXIT: '130' }, undefined, 'failed'],
    ['SIGTERM tratado', { KIMI_FAKE_EXIT: '143' }, undefined, 'failed'],
    ['SIGKILL', { KIMI_FAKE_KILLED: '1' }, undefined, 'failed'],
    ['erro com ferramenta deste turno no wire', { KIMI_FAKE_EXIT: '1', KIMI_FAKE_WIRE_CALL: '1' }, undefined, 'failed'],
    ['erro na conversa retomada com ferramenta deste turno', { KIMI_FAKE_EXIT: '1', KIMI_FAKE_WIRE_CALL: '1' }, 'session_velha', 'failed'],
    ['erro na conversa retomada só com ferramenta antiga', { KIMI_FAKE_EXIT: '1' }, 'session_velha', 'queued'],
    ['erro na conversa nova, com outra antiga na pasta', { KIMI_FAKE_EXIT: '1' }, 'nova', 'failed'],
    ['erro sem conversa nem wire', { KIMI_FAKE_EXIT: '1' }, undefined, 'failed'],
  ] as const)('Kimi que sai sem dizer nada (%s)', async (_caso, env, conversa, status) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
    if (conversa) conversaAntiga()
    const resumeSessionId = conversa === 'session_velha' ? conversa : undefined
    const t = await morreNoMotor('kimi', (o) => new PrintSession({ ...o, ...fake('fake-kimi.mjs'), resumeSessionId }), 'trabalho')
    expect(t.status).toBe(status)
    if (!resumeSessionId) expect(t.result).toContain('Confira os efeitos')
    expect(ended).toEqual(status === 'failed' ? [t.id] : [])
  })

  it('morte depois do primeiro evento do agente é falha comum', () => {
    for (const evento of [assistant, { kind: 'stream', text: 'o', raw: {} }]) {
      const { stub } = mount()
      const id = pedido()
      orch.drain(destino.id)
      stub.emit('event', evento)
      stub.set('dead')
      expect(tasks.get(id)).toMatchObject({ status: 'failed', result: 'target agent exited' })
      expect(ended).toEqual([id])
    }
  })

  it('sessão parada pelo operador antes de responder é falha comum', async () => {
    const { localId } = mount()
    const id = pedido()
    orch.drain(destino.id)
    await m.stop(localId)
    expect(tasks.get(id)).toMatchObject({ status: 'failed', result: 'target agent was stopped' })
    expect(ended).toEqual([id])
  })

  it('processo que morre depois do Esc do operador é falha comum, não volta à fila', async () => {
    const { stub, localId } = mount()
    await tick() // o "livre" do arranque passa antes do turno
    const id = pedido()
    orch.drain(destino.id)
    await m.interrupt(localId)
    stub.set('dead')
    expect(tasks.get(id)).toMatchObject({ status: 'failed', result: 'target agent exited' })
  })

  it('morte no encerramento do serviço, com ou sem result de erro antes: segue em andamento para a subida', () => {
    for (const comResult of [false, true]) {
      const { stub } = mount()
      const id = pedido()
      orch.drain(destino.id)
      m.beginShutdown()
      if (comResult) stub.emit('event', errorResult)
      stub.set('dead')
      expect(tasks.get(id)).toMatchObject({ status: 'in_progress', wakeError: null })
      expect(ended).toEqual([])
      tasks.setResult(id, 'failed', 'fim do caso')
    }
  })

  it.each([
    ['codex', (opts: EngineSessionOptions) => new CodexSession({ ...opts, binOverride: '/nao/existe/cli' })],
    ['opencode', (opts: EngineSessionOptions) => new OpenCodeSession({ ...opts, binOverride: '/nao/existe/cli' })],
    ['kimi', (opts: EngineSessionOptions) => new KimiSession({ ...opts, binOverride: '/nao/existe/cli' })],
    ['claude', (opts: EngineSessionOptions) => new ClaudeSession({ ...opts, claudeBin: '/nao/existe/cli' } as SessionOptions)],
  ] as const)('CLI ausente de verdade (%s): o pedido volta à fila com o motivo', async (engine, make) => {
    ended = []; changed = []
    m = createSessionManager({ db, sessionFactory: make, broadcast: () => {} })
    orch = registerOrchestratorRoutes(Fastify(), { db, manager: m, onTaskEnded: (id) => ended.push(id) })
    m.start(destino, { engine })
    const id = pedido()
    expect(orch.drain(destino.id)).toBe(true)
    await waitUntil(() => tasks.get(id)?.status !== 'in_progress')
    expect(tasks.get(id)?.status).toBe('queued')
    expect(tasks.get(id)?.wakeError).toContain('/nao/existe/cli')
    // O close do processo vem depois do erro: nada fecha a que já voltou.
    await new Promise((r) => setTimeout(r, 100))
    expect(tasks.get(id)).toMatchObject({ status: 'queued', result: null })
    expect(ended).toEqual([])
  })

  it('o pedido que entra na fila de um destino offline avisa a mudança', async () => {
    ended = []; changed = []
    m = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
    const app = Fastify()
    registerOrchestratorRoutes(app, { db, manager: m, onQueueChanged: (p) => changed.push(p) })
    const res = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch',
      payload: { fromProjectId: origem.id, fromEngine: 'claude', toProjectName: 'Destino', description: 'x' },
    })
    expect(tasks.get(res.json().id)?.status).toBe('queued')
    expect(changed).toEqual([destino.id])
    await app.close()
  })

  it('com outra sessão viva no destino, o pedido devolvido vai para ela', async () => {
    mount(2)
    const id = pedido()
    orch.drain(destino.id)
    expect(tasks.get(id)?.toEngine).toBe('kimi')
    stubs[0].stub.set('dead')
    expect(tasks.get(id)?.status).toBe('queued')
    await new Promise((r) => setImmediate(r))
    expect(tasks.get(id)).toMatchObject({ status: 'in_progress', toEngine: 'opencode', wakeError: null })
    expect(stubs[1].stub.sent).toHaveLength(1)
  })
})

describe('pergunta guardada na fila', () => {
  const pergunta = (texto: string, askLevel = 1) =>
    tasks.create(origem.id, destino.id, texto, 'queued', 'claude', undefined, { kind: 'question', askLevel }).id

  it('pergunta na fila vai com o prefixo de pergunta e sem o contrato', async () => {
    const eventos: any[] = []
    const m = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (msg) => eventos.push(msg) })
    const orch = registerOrchestratorRoutes(Fastify(), { db, manager: m })
    const { localId } = m.start(destino, {})
    await waitUntil(() => m.get(localId)?.status === 'idle')
    const id = pergunta('qual a porta?')
    expect(orch.drain(destino.id)).toBe(true)
    await waitUntil(() => tasks.get(id)?.status === 'completed')
    // O eco à tela: sem ele, a pergunta só apareceria no chat depois de recarregar.
    const recebido = eventos.find((e) => e.type === 'session_event' && e.event?.kind === 'user')?.event.message.content[0].text
    expect(recebido).toBe('[Question from agent of Origem]: qual a porta?')
    expect(tasks.get(id)?.result).toBe('eco: [Question from agent of Origem]: qual a porta?')
    await m.stopAll()
  })

  it('o nível fica marcado na sessão que recebeu até o turno acabar, e volta ao religar', async () => {
    const stub = new TurnBasedStub()
    const m = createSessionManager({ db, sessionFactory: () => stub as never, broadcast: () => {} })
    const answering = createAnswering(m)
    const orch = registerOrchestratorRoutes(Fastify(), { db, manager: m, answering })
    const { localId } = m.start(destino, { engine: 'kimi' })
    pergunta('uma', 3)
    orch.drain(destino.id)
    expect(answering.levelOf(destino.id, 'kimi')).toBe(3)
    expect(answering.levelOf(destino.id, undefined)).toBe(3)
    expect(answering.levelOf(destino.id, 'claude')).toBeUndefined()
    expect(answering.levelOf(origem.id, undefined)).toBeUndefined()
    stub.finish()
    expect(answering.levelOf(destino.id, 'kimi')).toBeUndefined()

    // Depois do reinício: a pergunta segue em andamento e a marca (de memória) não existe.
    const outra = pergunta('duas', 2)
    tasks.markInProgress(outra)
    expect(orch.reattach(outra, 'nao-existe')).toBe(false)
    expect(orch.reattach(outra, localId)).toBe(true)
    expect(answering.levelOf(destino.id, 'kimi')).toBe(2)
    stub.finish()
    expect(answering.levelOf(destino.id, 'kimi')).toBeUndefined()
    await m.stopAll()
  })

  it('pergunta ou tarefa com erro na sessão viva fecha como failed com o texto do erro', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stub = new TurnBasedStub()
    const m = createSessionManager({ db, sessionFactory: () => stub as never, broadcast: () => {} })
    const orch = registerOrchestratorRoutes(Fastify(), { db, manager: m })
    const { localId } = m.start(destino, { engine: 'kimi' })
    const erro = (resultText: string) => {
      stub.emit('event', { kind: 'result', subtype: 'error', isError: true, resultText, costUsd: 0, raw: {} })
      stub.set('needs_attention')
      vi.advanceTimersByTime(STILLBORN_GRACE_MS)
    }
    // Sem nada respondido (passa pela espera).
    const nova = pergunta('uma')
    orch.drain(destino.id)
    erro('sem crédito')
    expect(tasks.get(nova)).toMatchObject({ status: 'failed', result: 'sem crédito' })
    // Depois de o agente já ter falado.
    const falou = pergunta('duas')
    orch.drain(destino.id)
    stub.emit('event', { kind: 'stream', text: 'a porta', raw: {} })
    erro('caiu no meio')
    expect(tasks.get(falou)).toMatchObject({ status: 'failed', result: 'caiu no meio' })
    // Religada depois do reinício.
    const religada = pergunta('três')
    tasks.markInProgress(religada)
    expect(orch.reattach(religada, localId)).toBe(true)
    erro('de novo')
    expect(tasks.get(religada)).toMatchObject({ status: 'failed', result: 'de novo' })
    const tarefa = tasks.create(origem.id, destino.id, 'quatro', 'queued', 'claude').id
    orch.drain(destino.id)
    erro('erro da tarefa')
    expect(tasks.get(tarefa)).toMatchObject({ status: 'failed', result: 'erro da tarefa' })
    const recuperada = tasks.create(origem.id, destino.id, 'cinco', 'queued', 'claude').id
    tasks.markInProgress(recuperada)
    expect(orch.reattach(recuperada, localId)).toBe(true)
    erro('erro após reinício')
    expect(tasks.get(recuperada)).toMatchObject({ status: 'failed', result: 'erro após reinício' })
  })

  it('a pergunta devolvida à fila solta a marca, e soltar a antiga não tira a nova', () => {
    const stub = new TurnBasedStub()
    const m = createSessionManager({ db, sessionFactory: () => stub as never, broadcast: () => {} })
    let soltas = 0
    const orch = registerOrchestratorRoutes(Fastify(), {
      db, manager: m, answering: { mark: () => () => { soltas++ }, levelOf: () => undefined },
    })
    m.start(destino, { engine: 'kimi' })
    const id = pergunta('uma')
    orch.drain(destino.id)
    stub.set('dead')
    expect(tasks.get(id)?.status).toBe('queued')
    expect(soltas).toBe(1)

    const answering = createAnswering({ list: () => [{ localId: 'L', projectId: 1, engine: 'claude' }] as never })
    const antiga = answering.mark('L', 1)
    answering.mark('L', 2)
    antiga()
    expect(answering.levelOf(1, 'claude')).toBe(2)
  })
})

describe('turno do destino interrompido pelo operador (R18)', () => {
  it('Esc no turno da tarefa (Claude, com result) fecha como failed com o texto da interrupção', async () => {
    const localId = await startIdle(destino)
    const { id } = tasks.create(origem.id, destino.id, 'demorada', 'queued', 'claude')
    expect(orchestrator.drain(destino.id)).toBe(true)
    await waitUntil(() => mgr.get(localId)?.status === 'working')
    await mgr.interrupt(localId)
    await waitUntil(() => tasks.get(id)?.status !== 'in_progress')
    expect(tasks.get(id)).toMatchObject({ status: 'failed', result: TASK_INTERRUPTED_TEXT })
  })

  it('Esc com o serviço encerrando não fecha a tarefa: ela fica para ser religada', async () => {
    const localId = await startIdle(destino)
    const { id } = tasks.create(origem.id, destino.id, 'demorada', 'queued', 'claude')
    expect(orchestrator.drain(destino.id)).toBe(true)
    await waitUntil(() => mgr.get(localId)?.status === 'working')
    mgr.beginShutdown()
    await mgr.interrupt(localId)
    await waitUntil(() => mgr.get(localId)?.status !== 'working')
    await new Promise((r) => setTimeout(r, 100))
    expect(tasks.get(id)).toMatchObject({ status: 'in_progress', result: null })
  })

  it('turno interrompido sem result (Kimi, OpenCode): failed, e o turno seguinte não toca a tarefa', async () => {
    const stub = new TurnBasedStub()
    const m = createSessionManager({ db, sessionFactory: () => stub as never, broadcast: () => {} })
    const { localId } = m.start(destino, { engine: 'kimi' })
    await tick()
    const done: [string, string][] = []
    expect(m.dispatchTask(destino.id, 'Origem', 'trabalho', (s, r) => done.push([s, r]))).toBe('kimi')
    await m.interrupt(localId)
    await tick()
    expect(done).toEqual([])
    stub.closeInterrupted()
    await tick()
    expect(done).toEqual([['failed', TASK_INTERRUPTED_TEXT]])
    // O turno seguinte, sem relação com a tarefa, não a fecha de novo.
    m.send(localId, 'outro')
    stub.finish()
    await tick()
    expect(done).toHaveLength(1)
    await m.stopAll()
  })

  it('encerramento durante a interrupção sem result não fecha a tarefa (religada depois)', async () => {
    const stub = new TurnBasedStub()
    const m = createSessionManager({ db, sessionFactory: () => stub as never, broadcast: () => {} })
    const { localId } = m.start(destino, { engine: 'kimi' })
    await tick()
    const done: [string, string][] = []
    m.dispatchTask(destino.id, 'Origem', 'trabalho', (s, r) => done.push([s, r]))
    m.beginShutdown()
    await m.interrupt(localId)
    stub.closeInterrupted()
    await tick()
    await m.stop(localId)
    await tick()
    expect(done).toEqual([])
  })

  it('enviar agora no destino (motor sem mensagem no meio do turno): o item da fila vai primeiro e a tarefa fecha como failed', async () => {
    const stub = new TurnBasedStub()
    let arbiter: ReturnType<typeof createNextSend> | undefined
    let queue: ReturnType<typeof createOperatorQueueService> | undefined
    const m = createSessionManager({
      db, sessionFactory: () => stub as never, broadcast: () => {},
      onSessionAvailable: (projectId, ctx) => { if (ctx) arbiter?.onSessionAvailable({ projectId, ...ctx }) },
      onTurnResult: (projectId, engine, info) => queue?.onTurnResult(projectId, engine, info),
    })
    const app = Fastify()
    const orch = registerOrchestratorRoutes(app, { db, manager: m })
    const liveLocalId = (projectId: number, engine: string) =>
      m.list().find((s) => s.projectId === projectId && s.engine === engine && ['starting', 'idle', 'working', 'needs_attention'].includes(s.status))?.localId ?? null
    queue = createOperatorQueueService({
      store: createOperatorQueueStore(db), manager: m, broadcast: () => {}, holds: () => false,
      acceptsMidTurn: () => false, liveLocalId, isShuttingDown: () => m.isShuttingDown(),
    })
    arbiter = createNextSend({
      providers: [
        { name: 'operator-queue', slot: 3, offer: (ctx) => queue!.offer(ctx) },
        { name: 'agent-tasks', slot: 5, offer: (ctx) => orch.drain(ctx.projectId, ctx.localId) },
      ],
      holds: () => false,
      isFree: (localId) => { const s = m.get(localId); return !!s && m.hasFreeSession(s.projectId, { localId }) },
      liveLocalId,
      log: () => {},
    })
    const { localId } = m.start(destino, { engine: 'kimi' })
    await tick()
    const { id } = tasks.create(origem.id, destino.id, 'trabalho', 'queued', 'claude')
    expect(orch.drain(destino.id)).toBe(true)
    // Outra tarefa espera na fila do orchestrator: não pode passar na frente do item.
    const outra = tasks.create(origem.id, destino.id, 'outra', 'queued', 'claude').id
    const dto = queue.add(destino.id, 'kimi', 'urgente')
    queue.sendNow(dto.items[0].id)
    await tick()
    stub.closeInterrupted()
    await waitUntil(() => tasks.get(id)?.status !== 'in_progress')
    await new Promise((r) => setImmediate(r))
    expect(tasks.get(id)).toMatchObject({ status: 'failed', result: TASK_INTERRUPTED_TEXT })
    expect(stub.sent).toEqual([`[Task from Origem]: trabalho${TASK_CONTRACT}`, 'urgente'])
    expect(tasks.get(outra)?.status).toBe('queued')
    await m.stopAll()
    await app.close()
  })
})

describe('estado do aviso de resultado na tarefa', () => {
  it('setNotify e pendingNotifyFor por origem e motor', () => {
    const a = tasks.create(origem.id, destino.id, 'a', 'queued', 'claude').id
    const b = tasks.create(origem.id, destino.id, 'b', 'queued', 'codex').id
    const c = tasks.create(origem.id, destino.id, 'c', 'queued', null).id
    const d = tasks.create(origem.id, destino.id, 'd', 'queued', 'claude').id
    const e = tasks.create(destino.id, origem.id, 'e', 'queued', 'claude').id
    const semOrigem = tasks.create(null, destino.id, 'f').id

    // Tarefa nova (ou antiga, de antes da coluna) não tem estado de aviso.
    expect(tasks.get(a)?.notify).toBeNull()
    expect(tasks.get(semOrigem)?.notify).toBeNull()
    expect(tasks.pendingNotifyFor(origem.id, 'claude')).toEqual([])

    tasks.setNotify([d, a, b, c, e], 'pending')
    expect(tasks.get(a)?.notify).toBe('pending')
    // Por origem + motor, na ordem do id.
    expect(tasks.pendingNotifyFor(origem.id, 'claude').map((t) => t.id)).toEqual([a, d])
    expect(tasks.pendingNotifyFor(origem.id, 'codex').map((t) => t.id)).toEqual([b])
    // fromEngine nulo: só as tarefas sem motor de origem.
    expect(tasks.pendingNotifyFor(origem.id, null).map((t) => t.id)).toEqual([c])
    expect(tasks.pendingNotifyFor(destino.id, 'claude').map((t) => t.id)).toEqual([e])
    expect(tasks.allPendingNotify().map((t) => t.id)).toEqual([a, b, c, d, e])

    tasks.setNotify([a], 'delivered')
    tasks.setNotify([d], 'dismissed')
    tasks.setNotify([semOrigem], 'none')
    tasks.setNotify([], 'delivered') // lista vazia não quebra
    expect(tasks.get(a)?.notify).toBe('delivered')
    expect(tasks.get(d)?.notify).toBe('dismissed')
    expect(tasks.get(semOrigem)?.notify).toBe('none')
    expect(tasks.pendingNotifyFor(origem.id, 'claude')).toEqual([])
    expect(tasks.allPendingNotify().map((t) => t.id)).toEqual([b, c, e])
    expect(tasks.list().find((t) => t.id === b)?.notify).toBe('pending')
  })

  it('openFrom conta queued e in_progress da origem', () => {
    expect(tasks.openFrom(origem.id, 'claude')).toBe(0)
    const q = tasks.create(origem.id, destino.id, 'q', 'queued', 'claude').id
    const p = tasks.create(origem.id, destino.id, 'p', 'queued', 'claude').id
    tasks.markInProgress(p)
    const feita = tasks.create(origem.id, destino.id, 'feita', 'queued', 'claude').id
    tasks.setResult(feita, 'completed', 'ok')
    const falha = tasks.create(origem.id, destino.id, 'falha', 'queued', 'claude').id
    tasks.setResult(falha, 'failed', 'x')
    tasks.create(origem.id, destino.id, 'outro motor', 'queued', 'codex')
    tasks.create(origem.id, destino.id, 'sem motor', 'queued', null)
    tasks.create(destino.id, origem.id, 'outra origem', 'queued', 'claude')
    tasks.create(null, destino.id, 'sem origem')
    expect(tasks.openFrom(origem.id, 'claude')).toBe(2)
    expect(tasks.openFrom(origem.id, 'codex')).toBe(1)
    tasks.setResult(q, 'completed', 'ok')
    expect(tasks.openFrom(origem.id, 'claude')).toBe(1)
  })

  it('a coluna notify sobrevive a reabrir o banco (migração idempotente)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tm-db-'))
    const file = join(dir, 'c.db')
    const db1 = openDb(file)
    const p = createProjectsService(db1).create({ name: 'X', path: dir })
    const svc1 = createTasksService(db1)
    const { id } = svc1.create(p.id, p.id, 't', 'queued', 'claude')
    svc1.setNotify([id], 'pending')
    db1.close()
    const db2 = openDb(file)
    expect(createTasksService(db2).get(id)?.notify).toBe('pending')
    db2.close()
  })
})
