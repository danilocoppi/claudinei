import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as poll, setImmediate as nextTurn } from 'node:timers/promises'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import type { SessionStatus } from '../src/claude/session.js'
import type { AgentEvent, EngineSession, EngineSessionOptions } from '../src/engine/types.js'
import type { CutPoint, ExecLike } from '../src/branch/cut.js'
import type { Handoff } from '../src/branch/handoff.js'
import { createSideService, type SideMain } from '../src/branch/side.js'
import * as traces from '../src/branch/side-threads.js'
import { listSideThreads } from '../src/branch/side-threads.js'
import { COPY_PREAMBLE } from '../src/delegate/texts.js'
import '../src/engine/index.js'

const PACOTE = '[Claudinei: context handoff]: PACOTE'
const PREAMBULO = "You are a read-only copy of this conversation, answering a question from another project's agent while the original keeps working. Answer from what is in this conversation and in the files; say so when you cannot know."

/** Sessão falsa (a mesma da branch-side.test.ts): grava as opções e os envios; o teste manda nos eventos e no status. */
class SideFake extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  lastStderr = ''
  sends: string[] = []
  stopped = false
  interrupted = 0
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
  async interrupt(): Promise<void> { this.interrupted++ }
  async setModel(): Promise<void> {}
  async setPermissionMode(): Promise<void> {}
  async setEffort(): Promise<void> {}
  async stop(): Promise<void> { this.stopped = true; this.set('stopped') }
}

const ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CLAUDINEI_KIMI_HOMES', 'CODEX_HOME', 'CLAUDINEI_OPENCODE_BIN'] as const
let envAntes: Record<string, string | undefined>
let tmp: string
let cfg: string
let db: Db
let project: Project
let broadcasts: any[]
let fakes: SideFake[]
let mainState: SideMain | null
let working: Array<[number, string, boolean]>
const run: ExecLike = async () => ({ stdout: '' })

beforeEach(() => {
  envAntes = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  tmp = mkdtempSync(join(tmpdir(), 'side-copy-'))
  cfg = join(tmp, 'claude')
  // Nunca os dados reais: tudo sob o tmp.
  process.env.CLAUDE_CONFIG_DIR = cfg
  process.env.CLAUDINEI_KIMI_HOMES = join(tmp, 'kimi-homes')
  process.env.CODEX_HOME = join(tmp, 'codex')
  process.env.CLAUDINEI_OPENCODE_BIN = join(tmp, 'nao-existe-opencode')
  db = openDb(':memory:')
  mkdirSync(join(tmp, 'projeto'))
  project = createProjectsService(db).create({ name: 'P1', path: join(tmp, 'projeto') })
  broadcasts = []
  fakes = []
  working = []
  mainState = {
    localId: 'main-1', status: 'working', engineSessionId: 'src-1', model: 'modelo-x', effort: 'high',
    turnStartedAt: Date.parse('2026-11-20T10:05:00.000Z'),
  }
})

afterEach(() => {
  vi.useRealTimers()
  for (const k of ENV_KEYS) {
    if (envAntes[k] === undefined) delete process.env[k]
    else process.env[k] = envAntes[k]
  }
  rmSync(tmp, { recursive: true, force: true })
})

const corte = (over: Partial<CutPoint> = {}): CutPoint => ({ cut: 'turn-2', at: '2026-11-20T10:05:11.000Z', previewBefore: 500, ...over })
const pacote = (text = PACOTE): Handoff => ({ text, messages: 2, tokens: 10 })

function service(over: Partial<Parameters<typeof createSideService>[0]> = {}) {
  return createSideService({
    db,
    broadcast: (m) => broadcasts.push(m),
    main: () => mainState,
    projectPath: (id) => (id === project.id ? project.path : null),
    makeSession: (engine, opts) => { const s = new SideFake(engine, opts); fakes.push(s); return s },
    cutFor: async () => corte(),
    collect: async () => pacote(),
    cleanup: { claudeConfigDir: cfg, run },
    onWorking: (projectId, engine, w) => working.push([projectId, engine, w]),
    ...over,
  })
}

const waitUntil = async (cond: () => boolean, ms = 3000) => {
  const inicio = performance.now()
  while (!cond()) {
    if (performance.now() - inicio > ms) throw new Error('timeout esperando condição')
    await poll(5)
  }
}
/**
 * O fechamento da cópia corre em segundo plano, depois da resposta: espera a
 * anotação da limpeza sair e a vaga escondida do motor ficar livre (a do Codex
 * nunca tem anotação, então só a vaga diz que acabou).
 */
const fechou = (svc: ReturnType<typeof service>, engine = 'claude') =>
  waitUntil(() => listSideThreads(db).length === 0 && !svc.hasCopy(project.id, engine))
// Só dispara o prazo do pedido. O teto para fechar a sessão é outro timer.
async function expireCopy(svc: ReturnType<typeof service>, question: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const answer = svc.answerAsCopy(project.id, 'claude', question, { packet: null, timeoutMs: 50 })
  const expired = expect(answer).rejects.toThrow('timed out waiting for the copy to answer')
  await vi.advanceTimersByTimeAsync(49)
  expect(svc.hasCopy(project.id, 'claude')).toBe(true)
  await vi.advanceTimersByTimeAsync(1)
  await expired
}

const resultado = (resultText: string, isError = false): AgentEvent =>
  ({ kind: 'result', subtype: isError ? 'error' : 'success', isError, resultText, costUsd: 0, raw: {} }) as AgentEvent
const primeira = (packet: string | null, question: string) => `${PREAMBULO}\n\n${packet ?? ''}\n\n=== question ===\n${question}`
/** O que a cópia manda à rede: nada. */
const daRede = () => broadcasts.filter((b) => b.type === 'side_state' || b.type === 'side_event')

describe('cópia escondida (answerAsCopy)', () => {
  it('o preâmbulo é o texto exato do design', () => {
    expect(COPY_PREAMBLE).toBe(PREAMBULO)
  })

  it('responde e fecha: sem thread sobrando, sem nada na rede, e a vaga da /side continua vazia', async () => {
    const svc = service()
    vi.setSystemTime(new Date('2026-11-20T10:06:00Z'))
    const antes = Date.now()
    const p = svc.answerAsCopy(project.id, 'claude', 'qual o status?', { packet: 'PKT', timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    const o = fakes[0].opts
    // Cópia nativa até o último turno fechado, como a /side, sem hermes e só leitura.
    expect(o.forkFrom).toEqual({ sourceId: 'src-1', cut: 'turn-2' })
    expect(o.hermes).toBeUndefined()
    expect(o.permissionMode).toBeUndefined()
    expect(o.readOnly).toBe(true)
    expect(o.ephemeral).toBe(true)
    expect(o.model).toBe('modelo-x')
    // Sem os servidores MCP do usuário e do projeto (o hermes já não vai).
    expect(o.extraArgs).toEqual(['--strict-mcp-config'])
    expect(fakes[0].sends[0]).toBe(primeira('PKT', 'qual o status?'))
    // Enquanto responde, a anotação da limpeza existe e a /side não vê nada.
    expect(listSideThreads(db)).toHaveLength(1)
    expect(svc.snapshot(project.id, 'claude')).toBeNull()

    fakes[0].ev({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'parcial' }] }, raw: {} } as AgentEvent)
    fakes[0].ev(resultado('está no passo 3'))
    const r = await p
    expect(r.answer).toBe('está no passo 3')
    expect(Date.parse(r.takenAt)).toBeGreaterThanOrEqual(antes)
    expect(Date.parse(r.takenAt)).toBeLessThanOrEqual(Date.now())
    expect(new Date(r.takenAt).toISOString()).toBe(r.takenAt)
    expect(fakes[0].stopped).toBe(true)
    await fechou(svc)
    expect(svc.snapshot(project.id, 'claude')).toBeNull()
    expect(daRede()).toEqual([])
    // O desfazer contou a cópia (ela pode escrever pelo shell) e a soltou.
    expect(working).toEqual([[project.id, 'claude', true], [project.id, 'claude', false]])
    expect(svc.working()).toEqual([])
  })

  it('o resultado sem texto (motor que não o preenche): vale o último texto do assistente', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'codex', 'e aí?', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    expect(fakes[0].sends[0]).toBe(primeira(null, 'e aí?'))
    fakes[0].ev({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'a resposta' }] }, raw: {} } as AgentEvent)
    fakes[0].ev(resultado(''))
    expect((await p).answer).toBe('a resposta')
  })

  it('tarefa em segundo plano na conversa: o result do turno de aviso (vazio) não é a resposta', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    const falso = (raw: object, isError = false): AgentEvent =>
      ({ kind: 'result', subtype: isError ? 'error' : 'success', isError, resultText: '', costUsd: 0, raw: { type: 'result', ...raw } }) as AgentEvent
    // O turno que o Claude reabre sozinho com o aviso da tarefa (medido no CLI real).
    fakes[0].ev({ kind: 'system', subtype: 'task_notification', raw: { task_id: 'b1' } } as AgentEvent)
    fakes[0].ev({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'do aviso' }] }, raw: {} } as AgentEvent)
    fakes[0].ev(falso({ num_turns: 0, origin: { kind: 'task-notification' } }))
    // Também um replay vazio sem a origem.
    fakes[0].ev(falso({ num_turns: 0 }))
    await nextTurn()
    expect(fakes[0].stopped).toBe(false)
    fakes[0].ev(resultado('a resposta real'))
    expect((await p).answer).toBe('a resposta real')
    await fechou(svc)

    // O texto do turno de aviso não vira a resposta quando o result real vem sem texto.
    const q = svc.answerAsCopy(project.id, 'claude', 'q2', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[1]?.sends.length === 1)
    fakes[1].ev({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'do aviso' }] }, raw: {} } as AgentEvent)
    fakes[1].ev(falso({ num_turns: 0, origin: { kind: 'task-notification' } }))
    fakes[1].ev({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'da pergunta' }] }, raw: {} } as AgentEvent)
    fakes[1].ev(falso({ num_turns: 2 }))
    expect((await q).answer).toBe('da pergunta')
  })

  it('tarefa em segundo plano: o result de origem task-notification COM texto é a resposta', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    // A pergunta que entrou no turno de aviso: o result dele traz a resposta.
    fakes[0].ev({ kind: 'result', subtype: 'success', isError: false, resultText: 'a resposta no aviso', costUsd: 0,
      raw: { type: 'result', num_turns: 1, origin: { kind: 'task-notification' } } } as AgentEvent)
    expect((await p).answer).toBe('a resposta no aviso')
  })

  it('o erro vem antes do descarte: um result de erro do turno de aviso rejeita na hora', async () => {
    const svc = service()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].ev({ kind: 'result', subtype: 'error', isError: true, resultText: 'API error', costUsd: 0,
      raw: { type: 'result', num_turns: 0, origin: { kind: 'task-notification' } } } as AgentEvent)
    // Sem adiantar o relógio, o erro já tem de ter chegado.
    await expect(p).rejects.toThrow('API error')
  })

  it('a resposta vazia (sem texto no result nem do assistente) não é resposta: rejeita legível', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'codex', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].ev(resultado('   '))
    await expect(p).rejects.toThrow('the copy could not answer')
    await fechou(svc, 'codex')
  })

  it('abre com a /side do operador aberta, e a /side continua viva', async () => {
    const svc = service()
    const side = await svc.open(project.id, 'claude', 'pergunta do operador')
    // A /side do operador segue com os MCP de sempre: só a cópia escondida leva o --strict-mcp-config.
    expect(fakes[0].opts.extraArgs).toBeUndefined()
    const antesDaCopia = broadcasts.length
    const p = svc.answerAsCopy(project.id, 'claude', 'pergunta do agente', { packet: 'PKT', timeoutMs: 3000 })
    await waitUntil(() => fakes[1]?.sends.length === 1)
    fakes[1].ev(resultado('ok'))
    expect((await p).answer).toBe('ok')
    expect(fakes[0].stopped).toBe(false)
    expect(fakes[1].stopped).toBe(true)
    const snap = svc.snapshot(project.id, 'claude')!
    expect(snap.side.id).toBe(side.id)
    await waitUntil(() => listSideThreads(db).length === 1)
    expect(listSideThreads(db).map((r) => r.id)).toEqual([side.id])
    // Nada da cópia na rede (nem o `side_state` nulo que apagaria a coluna).
    expect(broadcasts.slice(antesDaCopia)).toEqual([])
    // E a /side fecha sozinha, sem levar a cópia junto (outra pergunta abre).
    await svc.close(project.id, 'claude')
    expect(svc.snapshot(project.id, 'claude')).toBeNull()
  })

  it('a /side abre com uma cópia respondendo', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    const side = await svc.open(project.id, 'claude', null)
    expect(svc.snapshot(project.id, 'claude')!.side.id).toBe(side.id)
    fakes[0].ev(resultado('r'))
    await p
    expect(svc.snapshot(project.id, 'claude')!.side.id).toBe(side.id)
    expect(fakes[1].stopped).toBe(false)
  })

  it('com a vaga escondida ocupada, a segunda pergunta dá copy_busy', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'claude', 'um', { packet: null, timeoutMs: 3000 })
    await expect(svc.answerAsCopy(project.id, 'claude', 'dois', { packet: null, timeoutMs: 3000 }))
      .rejects.toMatchObject({ code: 'copy_busy' })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    expect(fakes).toHaveLength(1)
    fakes[0].ev(resultado('r'))
    await p
    // Livre de novo depois da resposta (e do fechamento).
    await fechou(svc)
    const q = svc.answerAsCopy(project.id, 'claude', 'três', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[1]?.sends.length === 1)
    fakes[1].ev(resultado('r3'))
    expect((await q).answer).toBe('r3')
  })

  it('Kimi dá copy_unsupported, sem abrir sessão', async () => {
    const svc = service()
    await expect(svc.answerAsCopy(project.id, 'kimi', 'q', { packet: null, timeoutMs: 3000 }))
      .rejects.toMatchObject({ code: 'copy_unsupported' })
    expect(fakes).toHaveLength(0)
  })

  it('sem corte (o primeiro turno em curso): abre em seed, e a primeira mensagem leva o pacote', async () => {
    const svc = service({ cutFor: async () => null })
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: 'PKT-DO-TURNO', timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    expect(fakes[0].opts.forkFrom).toBeUndefined()
    expect(fakes[0].opts.readOnly).toBe(true)
    expect(fakes[0].sends[0]).toBe(primeira('PKT-DO-TURNO', 'q'))
    fakes[0].ev(resultado('r'))
    await p
  })

  it('OpenCode trabalhando: o pacote da conversa (sem o turno) e, depois, o do turno com a pergunta', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'opencode', 'q', { packet: 'PKT', timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    expect(fakes[0].opts.forkFrom).toBeUndefined()
    expect(fakes[0].sends[0]).toBe(`${PACOTE}\n\n=== request ===\n${primeira('PKT', 'q')}`)
    fakes[0].ev(resultado('r'))
    await p
  })

  it('o prazo: rejeita com o texto do prazo, e a cópia recebe stop e é limpa', async () => {
    const svc = service()
    await expireCopy(svc, 'q')
    expect(fakes).toHaveLength(1)
    expect(fakes[0].stopped).toBe(true)
    await fechou(svc)
    expect(daRede()).toEqual([])
    // Um resultado atrasado não faz nada, e a vaga ficou livre.
    fakes[0].ev(resultado('tarde'))
    const q = svc.answerAsCopy(project.id, 'claude', 'q2', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[1]?.sends.length === 1)
    fakes[1].ev(resultado('r2'))
    expect((await q).answer).toBe('r2')
  })

  it('o prazo vale também enquanto o corte é calculado', async () => {
    const svc = service({ cutFor: () => new Promise(() => {}) })
    await expireCopy(svc, 'q')
    expect(fakes).toHaveLength(0)
    expect(listSideThreads(db)).toEqual([])
  })

  it('a cópia que morre ou devolve erro rejeita e fecha', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'codex', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].ev({ kind: 'init', sessionId: 'x', model: '', slashCommands: [], raw: {} } as AgentEvent)
    fakes[0].lastStderr = 'caiu'
    fakes[0].set('dead')
    await expect(p).rejects.toThrow('caiu')

    const q = svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[1]?.sends.length === 1)
    fakes[1].ev(resultado('API error', true))
    await expect(q).rejects.toThrow('API error')
    expect(fakes[1].stopped).toBe(true)
    await fechou(svc)
    expect(daRede()).toEqual([])
  })

  it('cópia nativa recusada (morre antes do init): recria em seed e reenvia a pergunta, sem nada na rede', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: 'PKT', timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].set('dead')
    await waitUntil(() => fakes[1]?.sends.length === 1)
    expect(fakes[1].opts.forkFrom).toBeUndefined()
    expect(fakes[1].sends[0]).toBe(`${PACOTE}\n\n=== request ===\n${primeira('PKT', 'q')}`)
    fakes[1].ev(resultado('pelo seed'))
    expect((await p).answer).toBe('pelo seed')
    expect(fakes[1].stopped).toBe(true)
    await fechou(svc)
    expect(daRede()).toEqual([])
  })

  it('Codex sem corte (o primeiro turno em curso): copy_unsupported, sem sessão nem rastro', async () => {
    const svc = service({ cutFor: async () => null })
    await expect(svc.answerAsCopy(project.id, 'codex', 'q', { packet: 'PKT', timeoutMs: 3000 }))
      .rejects.toMatchObject({ code: 'copy_unsupported' })
    expect(fakes).toHaveLength(0)
    expect(listSideThreads(db)).toEqual([])
    expect(daRede()).toEqual([])
  })

  it('Codex sem corte recusado: a vaga fica livre, e a pergunta seguinte não é copy_busy', async () => {
    let semCorte = true
    const svc = service({ cutFor: async () => (semCorte ? null : corte()) })
    await expect(svc.answerAsCopy(project.id, 'codex', 'q', { packet: null, timeoutMs: 3000 }))
      .rejects.toMatchObject({ code: 'copy_unsupported' })
    await fechou(svc, 'codex')
    expect(svc.hasCopy(project.id, 'codex')).toBe(false)
    semCorte = false
    const q = svc.answerAsCopy(project.id, 'codex', 'q2', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].ev(resultado('r2'))
    expect((await q).answer).toBe('r2')
  })

  it('stop lento: a resposta e o prazo chegam na hora, e a vaga só fica livre quando o fechamento termina', async () => {
    let soltar!: () => void
    const parado = new Promise<void>((r) => { soltar = r })
    const svc = service({
      makeSession: (engine, opts) => {
        const s = new SideFake(engine, opts)
        s.stop = async () => { s.stopped = true; await parado; s.set('stopped') }
        fakes.push(s)
        return s
      },
    })
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    fakes[0].ev(resultado('na hora'))
    // A resposta não espera o processo parar.
    expect((await p).answer).toBe('na hora')
    expect(fakes[0].stopped).toBe(true)
    // Fechando: a vaga continua ocupada, e a anotação da limpeza ainda existe.
    await expect(svc.answerAsCopy(project.id, 'claude', 'outra', { packet: null, timeoutMs: 3000 }))
      .rejects.toMatchObject({ code: 'copy_busy' })
    expect(listSideThreads(db)).toHaveLength(1)
    soltar()
    await fechou(svc)
    // Livre: outra pergunta abre uma cópia nova (o stop dela também é lento, e o prazo vale).
    await expireCopy(svc, 'q2')
    expect(fakes).toHaveLength(2)
  })

  it('stop que nunca termina: o prazo chega mesmo assim, e a vaga sai depois do teto da espera', async () => {
    const svc = service({
      copyStopCapMs: 150,
      makeSession: (engine, opts) => {
        const s = new SideFake(engine, opts)
        s.stop = () => { s.stopped = true; return new Promise<void>(() => {}) }
        fakes.push(s)
        return s
      },
    })
    await expireCopy(svc, 'q')
    expect(fakes[0].stopped).toBe(true)
    // A limpeza é assíncrona. A vaga ainda pode estar ocupada depois que o teto passou.
    const cleanup = vi.spyOn(traces, 'cleanupSideTrace')
    onTestFinished(() => { cleanup.mockRestore() })
    // Ainda dentro do teto: a vaga segue ocupada.
    await expect(svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 50 }))
      .rejects.toMatchObject({ code: 'copy_busy' })
    // A vaga fica ocupada até completar o teto de 150 ms.
    await vi.advanceTimersByTimeAsync(149)
    expect(svc.hasCopy(project.id, 'claude')).toBe(true)
    expect(cleanup).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(cleanup).toHaveBeenCalledTimes(1)
    await fechou(svc)
    const q = svc.answerAsCopy(project.id, 'claude', 'q2', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[1]?.sends.length === 1)
    fakes[1].ev(resultado('r2'))
    expect((await q).answer).toBe('r2')
  })

  it('sem conversa na principal: no_conversation, sem sessão', async () => {
    mainState = null
    await expect(service().answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 }))
      .rejects.toMatchObject({ code: 'no_conversation' })
    expect(fakes).toHaveLength(0)
  })

  it('o fim da sessão principal e o dispose fecham a cópia', async () => {
    const svc = service()
    const p = svc.answerAsCopy(project.id, 'claude', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[0]?.sends.length === 1)
    svc.onSessionEnded(project.id, 'claude')
    await expect(p).rejects.toThrow('the copy was closed before answering')
    expect(fakes[0].stopped).toBe(true)

    const q = svc.answerAsCopy(project.id, 'codex', 'q', { packet: null, timeoutMs: 3000 })
    await waitUntil(() => fakes[1]?.sends.length === 1)
    // dispose rejeita a resposta antes de terminar de parar a CLI. Forçar a
    // parada a cruzar um turno do Node expõe qualquer observação tardia.
    const stop = fakes[1].stop.bind(fakes[1])
    fakes[1].stop = async () => { await nextTurn(); await stop() }
    const closed = expect(q).rejects.toThrow('the copy was closed before answering')
    await Promise.all([closed, svc.dispose()])
    expect(fakes[1].stopped).toBe(true)
  })
})
