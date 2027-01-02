import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Todo `spawn` devolve um filho falso com pid próprio, que não roda nada. O
// binário "inexistente" vai ao spawn de verdade: é o caso do pid undefined.
const spawns: Array<{ file: string; child: any }> = []
let nextPid = 50_000
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const spawn = (file: string, args: string[], opts: any) => {
    if (file.includes('inexistente')) {
      const child = real.spawn(file, args, opts)
      spawns.push({ file, child })
      return child
    }
    const child: any = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.pid = ++nextPid
    child.exitCode = null
    child.signalCode = null
    child.kill = (signal: string = 'SIGTERM') => {
      if (child.signalCode !== null) return true
      child.signalCode = signal
      setImmediate(() => { child.emit('exit', null, signal); child.emit('close', null, signal) })
      return true
    }
    child.stdin.on('finish', () => child.kill('SIGTERM'))
    spawns.push({ file, child })
    return child
  }
  return { ...real, spawn, default: { ...real, spawn } }
})

// O node-pty de mentira: um pty com pid próprio que não abre nada.
const ptySpawns: Array<{ file: string; pid: number }> = []
vi.mock('node-pty', () => ({
  spawn: (file: string) => {
    const pid = ++nextPid
    ptySpawns.push({ file, pid })
    return { pid, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }
  },
}))

// O módulo de cgroups de verdade, com espiões por cima: os testes conferem a
// chamada e, com uma raiz falsa em memória, o que chegaria ao /sys/fs/cgroup.
vi.mock('../src/cgroup/terminal-cgroups.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/cgroup/terminal-cgroups.js')>()
  return {
    ...real,
    placeTerminal: vi.fn(real.placeTerminal),
    placeInLeaf: vi.fn(real.placeInLeaf),
    removeLeafIfEmpty: vi.fn(real.removeLeafIfEmpty),
  }
})

const cg = await import('../src/cgroup/terminal-cgroups.js')
const { claudeEngine } = await import('../src/engine/claude-engine.js')
const { CodexSession } = await import('../src/engine/codex/codex-session.js')
const { KimiSession } = await import('./legacy-kimi.js')
const { OpenCodeSession } = await import('../src/engine/opencode/opencode-session.js')
const { createSpeechService } = await import('../src/speech/transcriber.js')
const { placeChromium } = await import('../src/browser/chromium-cgroup.js')
const { nodePtyFactory } = await import('../src/terminal/pty.js')
const { readFileSync, readdirSync } = await import('node:fs')
const { openDb } = await import('../src/db.js')
const { createProjectsService } = await import('../src/projects.js')
const { createSessionManager } = await import('../src/claude/manager.js')
const { markerInstance } = await import('../src/local-servers/marker.js')
await import('../src/engine/index.js')
type CgroupFs = import('../src/cgroup/terminal-cgroups.js').CgroupFs
type EngineSession = import('../src/engine/types.js').EngineSession
type EngineSessionOptions = import('../src/engine/types.js').EngineSessionOptions
type SessionStatus = import('../src/claude/session.js').SessionStatus

const ROOT = '/cg/claudinei.service'

/** Raiz delegada em memória: só anota as escritas; nada vai ao /sys/fs/cgroup. */
function fakeRoot() {
  const writes: Array<[string, string]> = []
  const mkdirs: string[] = []
  const fs: CgroupFs = {
    readFile: () => '',
    writeFile: (p, data) => { writes.push([p, data]) },
    mkdir: (p) => { mkdirs.push(p) },
    rmdir: () => {},
    readdir: () => [],
    access: () => {},
  }
  cg.initTerminalCgroups(ROOT, fs)
  writes.length = 0
  return { writes, mkdirs }
}

const ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CLAUDINEI_KIMI_HOMES', 'CODEX_HOME'] as const
let envAntes: Record<string, string | undefined>
let tmp: string
const vivas: Array<{ stop(): Promise<void> }> = []
const marker = (engine: string, projectId = 7) => `${markerInstance()}:${projectId}:${engine}`

beforeEach(() => {
  envAntes = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  tmp = mkdtempSync(join(tmpdir(), 'cgroup-hooks-'))
  process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude')
  process.env.CLAUDINEI_KIMI_HOMES = join(tmp, 'kimi-homes')
  process.env.CODEX_HOME = join(tmp, 'codex')
  spawns.length = 0
  ptySpawns.length = 0
  vi.mocked(cg.placeTerminal).mockClear()
  vi.mocked(cg.placeInLeaf).mockClear()
  vi.mocked(cg.removeLeafIfEmpty).mockClear()
  cg.initTerminalCgroups(null)
})

afterEach(async () => {
  await Promise.all(vivas.splice(0).map((s) => s.stop().catch(() => {})))
  cg.initTerminalCgroups(null)
  for (const k of ENV_KEYS) {
    if (envAntes[k] === undefined) delete process.env[k]
    else process.env[k] = envAntes[k]
  }
  rmSync(tmp, { recursive: true, force: true })
})

/** Fecha o processo do turno (Kimi, OpenCode) como a CLI que terminou. */
function fecharTurno(child: any): void {
  child.stdout.end()
  child.stderr.end()
  child.exitCode = 0
  child.emit('exit', 0, null)
  child.emit('close', 0, null)
}

describe('ganchos de cgroup nos spawns dos motores', () => {
  it('Claude: placeTerminal recebe o pid do CLI e o marcador da sessão', () => {
    const s = claudeEngine.createSession({ projectPath: tmp, bin: 'claude-falso', terminalMarker: marker('claude') })
    vivas.push(s); s.start()
    // Síncrono: já na volta do start, antes de qualquer await.
    expect(spawns).toHaveLength(1)
    expect(cg.placeTerminal).toHaveBeenCalledTimes(1)
    expect(cg.placeTerminal).toHaveBeenCalledWith(spawns[0].child.pid, marker('claude'))
  })

  it('Codex: placeTerminal recebe o pid do app-server e o marcador', () => {
    // Com conversa para retomar, o app-server sobe já no start().
    const s = new CodexSession({ projectPath: tmp, resumeSessionId: 'thread-1', binOverride: 'codex-falso', terminalMarker: marker('codex') })
    vivas.push(s); s.start()
    expect(spawns).toHaveLength(1)
    expect(cg.placeTerminal).toHaveBeenCalledTimes(1)
    expect(cg.placeTerminal).toHaveBeenCalledWith(spawns[0].child.pid, marker('codex'))
  })

  it('placeTerminal por processo do Kimi e do servidor OpenCode', async () => {
    const kimi = new KimiSession({ projectPath: tmp, dataRoot: join(tmp, 'kimi-root'), binOverride: 'kimi-falso', terminalMarker: marker('kimi') })
    const oc = new OpenCodeSession({ projectPath: tmp, binOverride: 'opencode-falso', terminalMarker: marker('opencode') })
    for (const [s, engine] of [[kimi, 'kimi'], [oc, 'opencode']] as const) {
      vivas.push(s); s.start()
      spawns.length = 0
      vi.mocked(cg.placeTerminal).mockClear()
      s.send('um')
      await vi.waitFor(()=>expect(spawns).toHaveLength(1))
      expect(cg.placeTerminal).toHaveBeenLastCalledWith(spawns[0].child.pid, marker(engine))
      if(engine==='opencode'){await oc.stop();continue}
      fecharTurno(spawns[0].child)
      await vi.waitFor(() => expect(s.status).not.toBe('working'))
      s.send('dois')
      expect(spawns).toHaveLength(2)
      expect(cg.placeTerminal).toHaveBeenCalledTimes(2)
      expect(cg.placeTerminal).toHaveBeenLastCalledWith(spawns[1].child.pid, marker(engine))
      expect(spawns[1].child.pid).not.toBe(spawns[0].child.pid)
      fecharTurno(spawns[1].child)
      await vi.waitFor(() => expect(s.status).not.toBe('working'))
    }
  })

  it('com a raiz ligada, o pid do CLI vai para a folha do terminal', () => {
    const { writes } = fakeRoot()
    const s = claudeEngine.createSession({ projectPath: tmp, bin: 'claude-falso', terminalMarker: marker('claude', 12) })
    vivas.push(s); s.start()
    // Depois da folha, o oom_score_adj sobe para 500 (o fs falso só anota: o /proc de verdade fica intacto).
    expect(writes).toEqual([
      [`${ROOT}/t-12-claude/cgroup.procs`, String(spawns[0].child.pid)],
      [`/proc/${spawns[0].child.pid}/oom_score_adj`, '500'],
    ])
  })

  it('spawn que falha (bin inexistente) não lança por causa do cgroup', async () => {
    const { writes } = fakeRoot()
    const bin = join(tmp, 'claude-inexistente')
    const claude = claudeEngine.createSession({ projectPath: tmp, bin, terminalMarker: marker('claude') })
    vivas.push(claude)
    expect(() => claude.start()).not.toThrow()
    const kimi = new KimiSession({ projectPath: tmp, dataRoot: join(tmp, 'kimi-root'), binOverride: join(tmp, 'kimi-inexistente'), terminalMarker: marker('kimi') })
    vivas.push(kimi); kimi.start()
    expect(() => kimi.send('oi')).not.toThrow()
    // O pid undefined chega ao place, que o ignora: nada é gravado.
    expect(cg.placeTerminal).toHaveBeenCalledWith(undefined, marker('claude'))
    expect(cg.placeTerminal).toHaveBeenCalledWith(undefined, marker('kimi'))
    expect(writes).toEqual([])
    // A falha segue o caminho de sempre: a sessão morre, sem exceção perdida.
    await vi.waitFor(() => expect(claude.status).toBe('dead'))
  })

  it('a falha ao gravar no cgroup não impede o spawn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cg.initTerminalCgroups(ROOT, {
      readFile: () => '', mkdir: () => {}, rmdir: () => {}, readdir: () => [], access: () => {},
      writeFile: (p) => { if (p.includes('/t-')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) },
    })
    const s = claudeEngine.createSession({ projectPath: tmp, bin: 'claude-falso', terminalMarker: marker('claude') })
    vivas.push(s)
    expect(() => s.start()).not.toThrow()
    expect(s.status).not.toBe('dead')
    // Um aviso só, com o motivo; o processo fica onde nasceu.
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] .*t-7-claude.*\(EACCES\)/)
    warn.mockRestore()
  })
})

describe('"abrir no terminal" (pty)', () => {
  it('o pty com o marcador vai para a folha do terminal', () => {
    const { writes } = fakeRoot()
    nodePtyFactory('claude', ['--resume', 'x'], { cwd: tmp, cols: 80, rows: 24, env: { CLAUDINEI_TERMINAL: marker('claude', 12) } })
    expect(ptySpawns).toHaveLength(1)
    expect(cg.placeTerminal).toHaveBeenCalledWith(ptySpawns[0].pid, marker('claude', 12))
    expect(writes).toEqual([
      [`${ROOT}/t-12-claude/cgroup.procs`, String(ptySpawns[0].pid)],
      [`/proc/${ptySpawns[0].pid}/oom_score_adj`, '500'],
    ])
  })

  it('o pty das ações (sem marcador) vai para a folha acoes e vira vítima preferida do OOM', () => {
    const { writes } = fakeRoot()
    nodePtyFactory('bash', ['-lic', 'npm run dev'], { cwd: tmp, cols: 80, rows: 24, env: { LD_LIBRARY_PATH: '' } })
    expect(ptySpawns).toHaveLength(1)
    expect(cg.placeTerminal).not.toHaveBeenCalled()
    expect(writes).toEqual([
      [`${ROOT}/acoes/cgroup.procs`, String(ptySpawns[0].pid)],
      [`/proc/${ptySpawns[0].pid}/oom_score_adj`, '500'],
    ])
  })
})

describe('worker de voz e Chromium', () => {
  it('o worker de voz vai para a folha fala', async () => {
    const { writes } = fakeRoot()
    const svc = createSpeechService({ speechDir: tmp, serverDir: tmp, workerPath: 'worker.mjs', nodeBin: 'node-falso', timeoutMs: 5000 })
    vivas.push(svc)
    svc.transcribe(join(tmp, 'a.wav')).catch(() => {})
    await vi.waitFor(() => expect(spawns).toHaveLength(1))
    expect(cg.placeInLeaf).toHaveBeenCalledWith(spawns[0].child.pid, 'fala')
    expect(writes).toEqual([[`${ROOT}/fala/cgroup.procs`, String(spawns[0].child.pid)]])
  })

  /** /proc falso: `pid → [ppid, cmdline]`. */
  function fakeProc(procs: Record<number, [number, string[]]>): string {
    const dir = join(tmp, 'proc')
    mkdirSync(dir)
    writeFileSync(join(dir, 'self'), '') // entrada que não é pid: ignorada
    for (const [pid, [ppid, argv]] of Object.entries(procs)) {
      mkdirSync(join(dir, pid))
      // O comm pode ter espaço e parêntese: o ppid vem depois do último `)`.
      writeFileSync(join(dir, pid, 'stat'), `${pid} (a (b) c) S ${ppid} 1 1 0 -1\n`)
      writeFileSync(join(dir, pid, 'cmdline'), argv.join('\0') + '\0')
    }
    return dir
  }

  it('o Chromium do Playwright e os descendentes vão para a folha navegador', () => {
    const { writes } = fakeRoot()
    const proc = fakeProc({
      100: [1, ['node', 'server']],
      200: [100, ['/opt/chrome', '--headless', '--remote-debugging-pipe', '--user-data-dir=/tmp/x']],
      201: [200, ['/opt/chrome', '--type=zygote']],
      202: [201, ['/opt/chrome', '--type=renderer']],
      203: [200, ['/opt/chrome', '--type=gpu-process']],
      300: [100, ['claude', '--print']], // outro filho do servidor: fica
      301: [300, ['/opt/chrome', '--remote-debugging-pipe']], // Chromium que o agente subiu: fica
      302: [301, ['/opt/chrome', '--type=renderer']],
      400: [1, ['/opt/chrome', '--remote-debugging-pipe']], // Chromium de outro processo: fica
    })
    placeChromium(100, proc)
    const movidos = [...new Set(writes.map(([p, pid]) => { expect(p).toBe(`${ROOT}/navegador/cgroup.procs`); return Number(pid) }))]
    expect(movidos.sort()).toEqual([200, 201, 202, 203])
  })

  it('sem raiz, o Chromium não lê o /proc', () => {
    const proc = fakeProc({
      100: [1, ['node', 'server']],
      200: [100, ['/opt/chrome', '--remote-debugging-pipe']],
    })
    const lidos: string[] = []
    const pfs = {
      readdir: (p: string) => { lidos.push(p); return readdirSync(p) },
      readFile: (p: string) => { lidos.push(p); return readFileSync(p, 'utf8') },
    }
    placeChromium(100, proc, pfs)
    expect(lidos).toEqual([])
    expect(cg.placeInLeaf).not.toHaveBeenCalled()
    // A mesma árvore, com a raiz ligada, é lida e movida: o teste não passa por acaso.
    fakeRoot()
    placeChromium(100, proc, pfs)
    expect(lidos.length).toBeGreaterThan(0)
    expect(cg.placeInLeaf).toHaveBeenCalledWith(200, 'navegador')
  })

  it('/proc ilegível não lança', () => {
    fakeRoot()
    expect(() => placeChromium(100, join(tmp, 'nao-existe'))).not.toThrow()
  })
})

/** Sessão falsa do manager: só muda de status. */
class Fake extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  lastStderr = ''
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

describe('fim da sessão', () => {
  function montar() {
    const db = openDb(':memory:')
    const project = createProjectsService(db).create({ name: 'P1', path: tmp })
    const fakes: Fake[] = []
    const mgr = createSessionManager({
      db,
      sessionFactory: (opts) => { const f = new Fake(opts); fakes.push(f); return f },
      broadcast: () => {},
    })
    return { project, fakes, mgr }
  }

  it('parada ou morta, a folha do terminal sai se estiver vazia', async () => {
    const { project, fakes, mgr } = montar()
    const info = mgr.start(project, { engine: 'codex' })
    expect(cg.removeLeafIfEmpty).not.toHaveBeenCalled()
    await mgr.stop(info.localId)
    expect(cg.removeLeafIfEmpty).toHaveBeenCalledWith(`t-${project.id}-codex-${info.tabId}`)

    vi.mocked(cg.removeLeafIfEmpty).mockClear()
    mgr.revive(info.localId)
    fakes.at(-1)!.set('dead')
    expect(cg.removeLeafIfEmpty).toHaveBeenCalledWith(`t-${project.id}-codex-${info.tabId}`)
  })

  it('o relaunch troca o processo sem apagar a folha', async () => {
    const { project, mgr } = montar()
    const info = mgr.start(project, { engine: 'claude' })
    await mgr.relaunch(info.localId, { resumeSessionId: null })
    expect(cg.removeLeafIfEmpty).not.toHaveBeenCalled()
  })
})
