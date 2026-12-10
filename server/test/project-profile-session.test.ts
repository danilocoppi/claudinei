import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Perfil (Claude) do terminal aplicado às sessões: modelo/effort padrão nas conversas novas e
 * CLAUDE_CODE_SUBAGENT_MODEL no ambiente do `claude` (só quando o perfil define).
 */

// Captura o env de todo `spawn`, devolvendo um filho falso que não roda nada.
const spawns: Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv }> = []
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const spawn = (file: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) => {
    spawns.push({ file, args, env: opts?.env ?? process.env })
    const child: any = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.pid = 424243
    child.exitCode = null
    child.signalCode = null
    child.kill = (signal: string = 'SIGTERM') => {
      if (child.signalCode !== null) return true
      child.signalCode = signal
      setImmediate(() => { child.emit('exit', null, signal); child.emit('close', null, signal) })
      return true
    }
    child.stdin.on('finish', () => child.kill('SIGTERM'))
    return child
  }
  return { ...real, spawn, default: { ...real, spawn } }
})

const { ClaudeSession } = await import('../src/claude/session.js')
const { claudeEngine } = await import('../src/engine/claude-engine.js')
const { openDb } = await import('../src/db.js')
const { createProjectsService } = await import('../src/projects.js')
const { createSessionManager } = await import('../src/claude/manager.js')
const { createSideService } = await import('../src/branch/side.js')
await import('../src/engine/index.js')
type EngineSession = import('../src/engine/types.js').EngineSession
type EngineSessionOptions = import('../src/engine/types.js').EngineSessionOptions
type SessionStatus = import('../src/claude/session.js').SessionStatus

const VAR = 'CLAUDE_CODE_SUBAGENT_MODEL'
let envAntes: string | undefined
let cfgAntes: string | undefined
let tmp: string
const vivas: Array<{ stop(): Promise<void> }> = []

beforeEach(() => {
  envAntes = process.env[VAR]
  cfgAntes = process.env.CLAUDE_CONFIG_DIR
  delete process.env[VAR]
  tmp = mkdtempSync(join(tmpdir(), 'perfil-sessao-'))
  process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude')
  spawns.length = 0
})

afterEach(async () => {
  await Promise.all(vivas.splice(0).map((s) => s.stop().catch(() => {})))
  if (envAntes === undefined) delete process.env[VAR]
  else process.env[VAR] = envAntes
  if (cfgAntes === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = cfgAntes
  rmSync(tmp, { recursive: true, force: true })
})

describe('ambiente do processo claude', () => {
  it('com subagentModel, o env leva CLAUDE_CODE_SUBAGENT_MODEL', () => {
    const s = new ClaudeSession({ projectPath: tmp, claudeBin: 'claude-falso', subagentModel: 'haiku' })
    vivas.push(s); s.start()
    expect(spawns[0].env[VAR]).toBe('haiku')
  })

  it('sem subagentModel, a chave não é acrescentada', () => {
    const s = new ClaudeSession({ projectPath: tmp, claudeBin: 'claude-falso' })
    vivas.push(s); s.start()
    expect(VAR in spawns[0].env).toBe(false)
  })

  it('herdar: a variável que o serviço tenha no ambiente não passa para o claude', () => {
    process.env[VAR] = 'opus'
    const s = new ClaudeSession({ projectPath: tmp, claudeBin: 'claude-falso' })
    vivas.push(s); s.start()
    expect(VAR in spawns[0].env).toBe(false)
  })

  it('a engine repassa subagentModel à sessão', () => {
    const s = claudeEngine.createSession({ projectPath: tmp, bin: 'claude-falso', subagentModel: 'sonnet' })
    vivas.push(s); s.start()
    expect(spawns[0].env[VAR]).toBe('sonnet')
  })
})

/** Sessão falsa: só grava as opções com que nasceu. */
class Fake extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  lastStderr = ''
  /** Subiu em bypass: passar a pedir licença reabre o processo (setSessionOptions). */
  spawnedInBypass = true
  constructor(readonly opts: EngineSessionOptions) { super() }
  set(s: SessionStatus) { if (this.status !== s) { this.status = s; this.emit('status', s) } }
  start(): void { this.set('idle') }
  send(): void { this.set('working') }
  markRead(): void {}
  async interrupt(): Promise<void> {}
  async setModel(): Promise<void> {}
  async setPermissionMode(): Promise<void> {}
  async setEffort(): Promise<void> {}
  async stop(): Promise<void> { this.set('stopped') }
}

function montar() {
  const db = openDb(':memory:')
  const projects = createProjectsService(db)
  const project = projects.create({ name: 'P1', path: tmp, engines: ['claude', 'codex'] })
  const fakes: Fake[] = []
  const launches: any[] = []
  const mgr = createSessionManager({
    db,
    sessionFactory: (opts) => { const f = new Fake(opts); fakes.push(f); return f },
    broadcast: () => {},
    terminalLauncher: (opts) => { launches.push(opts); return 'token' },
  })
  return { db, projects, project, fakes, launches, mgr }
}

describe('modelo e effort padrão nas conversas novas', () => {
  it('start sem model/effort usa os do perfil e os grava na sessão', async () => {
    const { db, projects, project, fakes, mgr } = montar()
    const p = projects.setProfile(project.id, { claudeModel: 'sonnet', claudeEffort: 'low' })!
    const info = mgr.start(p)
    expect(fakes[0].opts).toMatchObject({ model: 'sonnet', effort: 'low' })
    const row = db.prepare('SELECT model, effort FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row).toEqual({ model: 'sonnet', effort: 'low' })
    expect(info).toMatchObject({ model: 'sonnet', effort: 'low' })
    await mgr.stop(info.localId)
  })

  it('continuar a conversa da pasta (continueLatest) não é conversa nova: não usa o perfil', async () => {
    const { db, projects, project, fakes, mgr } = montar()
    const p = projects.setProfile(project.id, { claudeModel: 'haiku', claudeEffort: 'low' })!
    const info = mgr.start(p, { continueLatest: true })
    expect(fakes[0].opts.continueLatest).toBe(true)
    expect(fakes[0].opts.model).toBeUndefined()
    expect(fakes[0].opts.effort).toBeUndefined()
    const row = db.prepare('SELECT model, effort FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row).toEqual({ model: null, effort: null })
    await mgr.stop(info.localId)
  })

  it('conversa nova explícita (continueLatest false) usa o perfil', async () => {
    const { projects, project, fakes, mgr } = montar()
    const p = projects.setProfile(project.id, { claudeModel: 'haiku', claudeEffort: 'low' })!
    const info = mgr.start(p, { continueLatest: false })
    expect(fakes[0].opts).toMatchObject({ model: 'haiku', effort: 'low' })
    await mgr.stop(info.localId)
  })

  it('a conversa que pede outro modelo/effort não usa o perfil', async () => {
    const { projects, project, fakes, mgr } = montar()
    const p = projects.setProfile(project.id, { claudeModel: 'sonnet', claudeEffort: 'low' })!
    const info = mgr.start(p, { model: 'opus', effort: 'max' })
    expect(fakes[0].opts).toMatchObject({ model: 'opus', effort: 'max' })
    await mgr.stop(info.localId)
  })

  it('sem perfil, nada muda (padrão do Claude Code)', async () => {
    const { project, fakes, mgr } = montar()
    const info = mgr.start(project)
    expect(fakes[0].opts.model).toBeUndefined()
    expect(fakes[0].opts.effort).toBeUndefined()
    await mgr.stop(info.localId)
  })

  it('o perfil é do Claude: o Codex não o recebe', async () => {
    const { projects, project, fakes, mgr } = montar()
    const p = projects.setProfile(project.id, { claudeModel: 'sonnet', claudeEffort: 'low', subagentModel: 'haiku' })!
    const info = mgr.start(p, { engine: 'codex' })
    expect(fakes[0].opts.model).toBeUndefined()
    expect(fakes[0].opts.effort).toBeUndefined()
    expect(fakes[0].opts.subagentModel).toBeUndefined()
    await mgr.stop(info.localId)
  })
})

describe('modelo dos subagentes', () => {
  it('start, revive e relaunch leem o perfil na hora de subir o processo', async () => {
    const { projects, project, fakes, mgr } = montar()
    projects.setProfile(project.id, { subagentModel: 'haiku' })
    const info = mgr.start(projects.get(project.id)!)
    expect(fakes.at(-1)!.opts.subagentModel).toBe('haiku')

    // Mudança vale para o processo aberto depois.
    projects.setProfile(project.id, { subagentModel: 'sonnet' })
    await mgr.stop(info.localId)
    mgr.revive(info.localId)
    expect(fakes.at(-1)!.opts.subagentModel).toBe('sonnet')

    projects.setProfile(project.id, { subagentModel: null })
    await mgr.relaunch(info.localId, { resumeSessionId: null })
    expect(fakes.at(-1)!.opts.subagentModel).toBeUndefined()
    await mgr.stop(info.localId)
  })

  it('a troca de modo (reabertura) também sobe com o perfil', async () => {
    const { projects, project, fakes, mgr } = montar()
    const info = mgr.start(project)
    projects.setProfile(project.id, { subagentModel: 'opus' })
    await mgr.setSessionOptions(info.localId, { permissionMode: 'default' })
    expect(fakes).toHaveLength(2)
    expect(fakes.at(-1)!.opts.subagentModel).toBe('opus')
    await mgr.stop(info.localId)
  })

  it('openInTerminal: o pty do claude recebe a variável; herdar não a acrescenta', async () => {
    const { projects, project, launches, mgr } = montar()
    projects.setProfile(project.id, { subagentModel: 'haiku' })
    const info = mgr.start(project)
    await mgr.openInTerminal(info.localId)
    expect(launches[0].env[VAR]).toBe('haiku')

    const outro = montar()
    const i2 = outro.mgr.start(outro.project)
    await outro.mgr.openInTerminal(i2.localId)
    expect(VAR in outro.launches[0].env).toBe(false)
  })

  it('conversa lateral do claude também sobe com o modelo dos subagentes', async () => {
    const db = openDb(':memory:')
    const projects = createProjectsService(db)
    const project = projects.create({ name: 'P1', path: tmp })
    projects.setProfile(project.id, { subagentModel: 'haiku' })
    const made: EngineSessionOptions[] = []
    const svc = createSideService({
      db,
      broadcast: () => {},
      main: () => ({ localId: 'main-1', status: 'idle', engineSessionId: 'src-1', model: null, effort: null }),
      projectPath: (id) => (id === project.id ? project.path : null),
      makeSession: (_engine, opts) => { made.push(opts); return new Fake(opts) },
      cutFor: async () => ({ cut: 'turn-2', at: '2026-11-20T10:05:11.000Z', previewBefore: 500 }),
      collect: async () => ({ text: 'PACOTE', messages: 2, tokens: 10 }),
      cleanup: { claudeConfigDir: join(tmp, 'claude'), run: async () => ({ stdout: '' }) },
    })
    await svc.open(project.id, 'claude', null)
    expect(made[0].subagentModel).toBe('haiku')
    await svc.close(project.id, 'claude', { shutdown: true })
  })
})
