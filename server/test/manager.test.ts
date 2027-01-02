import { fakeProbes } from './fake-probes.js'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { claudeModelArgs } from '../src/claude/models.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import '../src/engine/index.js' // registra claude + codex (getEngine no openInTerminal)

fakeProbes('metadata', 'models')

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')

const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

let db: Db
let project: Project
let broadcasts: object[]

beforeEach(() => {
  db = openDb(':memory:')
  const projects = createProjectsService(db)
  project = projects.create({ name: 'P1', path: mkdtempSync(join(tmpdir(), 'tm-')) })
  broadcasts = []
})

function makeManager() {
  return createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
}

const waitUntil = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout esperando condição')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('SessionManager', () => {
  it('start cria sessão, persiste e broadcast de status flui', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    expect(info.projectId).toBe(project.id)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    expect(mgr.get(info.localId)?.engineSessionId).toBe('fake-session-0001')
    const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.claude_session_id).toBe('fake-session-0001')
    expect(broadcasts.some((b: any) => b.type === 'session_status' && b.status === 'idle')).toBe(true)
    await mgr.stop(info.localId)
  })

  it('não permite 2 sessões ativas do mesmo projeto', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    expect(() => mgr.start(project)).toThrow(/já possui sessão ativa/)
    await mgr.stop(info.localId)
  })

  it('interrupt delega à sessão viva e rejeita para localId desconhecido', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    mgr.send(info.localId, 'tarefa demorada')
    await waitUntil(() => mgr.get(info.localId)?.status === 'working')
    await mgr.interrupt(info.localId)
    await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
    await mgr.stop(info.localId)

    await expect(mgr.interrupt('nao-existe')).rejects.toThrow()
  })

  it('send flui e eventos são broadcast', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    mgr.send(info.localId, 'olá')
    await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
    expect(broadcasts.some((b: any) => b.type === 'session_event' && b.event.kind === 'result')).toBe(true)
    await mgr.stop(info.localId)
  })

  it('o evento sai com a hora de chegada; o que já tem hora, como veio; stream e result, sem o campo', async () => {
    const stub = Object.assign(new EventEmitter(), {
      status: 'idle', lastStderr: '', start() {}, send() {}, markRead() {}, interrupt: async () => {}, setModel: async () => {},
      setPermissionMode: async () => {}, setEffort: async () => {}, stop: async () => {},
    })
    const mgr = createSessionManager({ db, sessionFactory: () => stub as never, broadcast: (m) => broadcasts.push(m) })
    mgr.start(project)
    const relogio = vi.spyOn(Date, 'now').mockReturnValue(1787351639000)
    try {
      const fala = { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'oi' }] }, raw: {} }
      stub.emit('event', fala)
      stub.emit('event', { ...fala, at: 1787000000000 })
      stub.emit('event', { kind: 'system', subtype: 'message_error', raw: { message: 'x' } })
      stub.emit('event', { kind: 'stream', text: 'o', raw: {} })
      stub.emit('event', { kind: 'result', subtype: 'success', isError: false, resultText: '', costUsd: 0, raw: {} })
    } finally { relogio.mockRestore() }
    const eventos = broadcasts.filter((b: any) => b.type === 'session_event').map((b: any) => b.event)
    expect(eventos.map((e) => [e.kind, e.at])).toEqual([
      ['assistant', 1787351639000], ['assistant', 1787000000000], ['system', 1787351639000], ['stream', undefined], ['result', undefined],
    ])
    expect(eventos[3]).not.toHaveProperty('at')
    expect(eventos[4]).not.toHaveProperty('at')
  })

  it('revive após morte respawna com resume', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    mgr.send(info.localId, 'crash')
    await waitUntil(() => mgr.get(info.localId)?.status === 'dead')
    const revived = mgr.revive(info.localId)
    expect(revived.localId).toBe(info.localId)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    await mgr.stop(info.localId)
  })

  it('list inclui sessões persistidas de execuções anteriores', () => {
    db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('old-1','sid-old',?, 'stopped')`).run(project.id)
    const mgr = makeManager()
    expect(mgr.list().find((s) => s.localId === 'old-1')?.status).toBe('stopped')
  })

  it('linhas ativas órfãs viram dead na criação do manager (varredura pós-restart)', () => {
    db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('orfa-1','sid-x',?, 'working')`).run(project.id)
    const mgr = makeManager()
    expect(mgr.get('orfa-1')?.status).toBe('dead')
  })

  it('revive de linha órfã funciona após a varredura', async () => {
    db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('orfa-2','sid-y',?, 'idle')`).run(project.id)
    const mgr = makeManager()
    const revived = mgr.revive('orfa-2')
    expect(revived.localId).toBe('orfa-2')
    await waitUntil(() => mgr.get('orfa-2')?.status === 'idle')
    await mgr.stop('orfa-2')
  })

  it('revive grava no banco que a sessão voltou, antes da primeira mensagem', async () => {
    // Ao retomar, a CLI só emite o init junto da 1ª mensagem: sem um status gravado
    // aqui, a linha seguia "stopped" com o processo rodando — e quem consulta o
    // banco (excluir o terminal) não via sessão nenhuma para finalizar.
    db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('parada-1','sid-p',?, 'stopped')`).run(project.id)
    const mgr = makeManager()
    mgr.revive('parada-1')
    expect((db.prepare('SELECT status FROM sessions WHERE local_id=?').get('parada-1') as any).status).toBe('starting')
    await mgr.stop('parada-1')
  })

  it('revive é bloqueado se o projeto tem outra sessão ativa', async () => {
    const mgr = makeManager()
    const a = mgr.start(project)
    await waitUntil(() => mgr.get(a.localId)?.status === 'idle')
    db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('dead-1','sid-z',?, 'dead')`).run(project.id)
    expect(() => mgr.revive('dead-1')).toThrow(/sessão ativa/)
    await mgr.stop(a.localId)
  })

  it('start faz broadcast imediato do status inicial (sessão visível antes de qualquer evento)', () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    expect(
      broadcasts.some((b: any) => b.type === 'session_status' && b.localId === info.localId),
    ).toBe(true)
    return mgr.stop(info.localId)
  })

  it('broadcast de session_status carrega projectId', () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    const statusMsgs = broadcasts.filter((b: any) => b.type === 'session_status')
    expect(statusMsgs.length).toBeGreaterThan(0)
    expect(statusMsgs.every((b: any) => b.projectId === project.id)).toBe(true)
    return mgr.stop(info.localId)
  })

  it('sessões terminais saem do mapa vivo: stopAll não rejeita e novo start funciona', async () => {
    const mgr = makeManager()
    const a = mgr.start(project)
    await waitUntil(() => mgr.get(a.localId)?.status === 'idle')
    await mgr.stop(a.localId)
    await expect(mgr.stopAll()).resolves.toBeUndefined()
    const b = mgr.start(project)
    await waitUntil(() => mgr.get(b.localId)?.status === 'idle')
    await mgr.stop(b.localId)
  })

  it('list retorna só a sessão mais recente por projeto (não cresce sem limite)', () => {
    for (const sid of ['s1','s2','s3']) {
      db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status, updated_at) VALUES (?, ?, ?, 'stopped', datetime('now','+' || ? || ' seconds'))`).run(sid, sid, project.id, String(['s1','s2','s3'].indexOf(sid)))
    }
    const mgr = makeManager()
    const forProject = mgr.list().filter((s) => s.projectId === project.id)
    expect(forProject).toHaveLength(1)
    expect(forProject[0].localId).toBe('s3') // a mais recente
  })

  it('list mantém uma sessão POR ENGINE no mesmo projeto (1 Claude + 1 Codex não somem)', () => {
    // Regressão: as duas fora do `live` (ex.: ambas in_terminal/stopped) e o codex
    // mais recente — o dedup por PROJETO sumia com a do claude → a aba dela virava
    // "No Session" e o ▶ tentava iniciar e falhava calado (a engine já estava in_terminal).
    db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, updated_at) VALUES ('cl', ?, 'claude', 'stopped', datetime('now','-10 seconds'))`).run(project.id)
    db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, updated_at) VALUES ('cx', ?, 'codex', 'stopped', datetime('now'))`).run(project.id)
    const mgr = makeManager()
    const engines = mgr.list().filter((s) => s.projectId === project.id).map((s) => s.engine).sort()
    expect(engines).toEqual(['claude', 'codex'])
  })

  it('start repassa continueLatest/permissionMode à factory e persiste permission_mode', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => {
      seen.push(opts)
      return fakeFactory(opts)
    }
    const mgr = createSessionManager({ db, sessionFactory: spyFactory, broadcast: (m) => broadcasts.push(m) })
    const info = mgr.start(project, { continueLatest: false, permissionMode: 'default' })
    expect(seen.at(-1)?.continueLatest).toBe(false)
    expect(seen.at(-1)?.permissionMode).toBe('default')
    const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.permission_mode).toBe('default')
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    await mgr.stop(info.localId)
  })

  it('setSessionOptions persiste effort; "auto" limpa; revive relança com o effort salvo', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => { seen.push(opts); return fakeFactory(opts) }
    const mgr = createSessionManager({ db, sessionFactory: spyFactory, broadcast: (m) => broadcasts.push(m) })
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    mgr.send(info.localId, 'oi') // ganha engineSessionId p/ reviver depois
    await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')

    await mgr.setSessionOptions(info.localId, { effort: 'max' })
    let row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.effort).toBe('max')
    expect(mgr.get(info.localId)?.effort).toBe('max')

    await mgr.stop(info.localId)
    mgr.revive(info.localId)
    expect(seen.at(-1)?.effort).toBe('max') // --effort volta no relaunch
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')

    await mgr.setSessionOptions(info.localId, { effort: 'auto' })
    row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.effort).toBeNull() // auto = padrão (limpa)
    await mgr.stop(info.localId)
  })

  it('start repassa hermes (com projectId) à factory quando deps.hermes está configurado', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => {
      seen.push(opts)
      return fakeFactory(opts)
    }
    const mgr = createSessionManager({
      db,
      sessionFactory: spyFactory,
      broadcast: (m) => broadcasts.push(m),
      hermes: { command: 'node', args: ['/x/hermes-mcp.mjs'], apiUrl: 'http://127.0.0.1:4832' },
    })
    const info = mgr.start(project)
    expect(seen.at(-1)?.hermes).toEqual({ command: 'node', args: ['/x/hermes-mcp.mjs'], apiUrl: 'http://127.0.0.1:4832', projectId: project.id, engine: 'claude', tabId: info.tabId })
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    await mgr.stop(info.localId)
  })

  it('start sem deps.hermes não passa hermes à factory', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => {
      seen.push(opts)
      return fakeFactory(opts)
    }
    const mgr = createSessionManager({ db, sessionFactory: spyFactory, broadcast: (m) => broadcasts.push(m) })
    const info = mgr.start(project)
    expect(seen.at(-1)?.hermes).toBeUndefined()
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    await mgr.stop(info.localId)
  })

  it('start sem opts persiste permission_mode=bypassPermissions (default)', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    expect(info.permissionMode).toBe('bypassPermissions')
    const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.permission_mode).toBe('bypassPermissions')
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    await mgr.stop(info.localId)
  })

  it('start com model:"sonnet" persiste model e repassa à factory', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => {
      seen.push(opts)
      return fakeFactory(opts)
    }
    const mgr = createSessionManager({ db, sessionFactory: spyFactory, broadcast: (m) => broadcasts.push(m) })
    const info = mgr.start(project, { model: 'sonnet' })
    expect(seen.at(-1)?.model).toBe('sonnet')
    const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.model).toBe('sonnet')
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    await mgr.stop(info.localId)
  })

  it('start sem model persiste model NULL', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.model == null).toBe(true)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    await mgr.stop(info.localId)
  })

  it('revive de row com model preserva o model na factory', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => {
      seen.push(opts)
      return fakeFactory(opts)
    }
    db.prepare(
      `INSERT INTO sessions (local_id, claude_session_id, project_id, status, model) VALUES ('orfa-model','sid-model',?, 'idle', 'haiku')`,
    ).run(project.id)
    const mgr = createSessionManager({ db, sessionFactory: spyFactory, broadcast: (m) => broadcasts.push(m) })
    mgr.revive('orfa-model')
    expect(seen.at(-1)?.model).toBe('haiku')
    await waitUntil(() => mgr.get('orfa-model')?.status === 'idle')
    await mgr.stop('orfa-model')
  })

  it('revive de row com permission_mode=default passa permissionMode:default à factory (continueLatest false)', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => {
      seen.push(opts)
      return fakeFactory(opts)
    }
    db.prepare(
      `INSERT INTO sessions (local_id, claude_session_id, project_id, status, permission_mode) VALUES ('orfa-noperm','sid-noperm',?, 'idle', 'default')`,
    ).run(project.id)
    const mgr = createSessionManager({ db, sessionFactory: spyFactory, broadcast: (m) => broadcasts.push(m) })
    mgr.revive('orfa-noperm')
    expect(seen.at(-1)?.permissionMode).toBe('default')
    expect(seen.at(-1)?.continueLatest).toBeFalsy()
    await waitUntil(() => mgr.get('orfa-noperm')?.status === 'idle')
    await mgr.stop('orfa-noperm')
  })

  it('revive repassa hermes (com projectId) à factory quando deps.hermes está configurado', async () => {
    const seen: SessionOptions[] = []
    const spyFactory = (opts: SessionOptions) => {
      seen.push(opts)
      return fakeFactory(opts)
    }
    db.prepare(
      `INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('orfa-hermes','sid-hermes',?, 'idle')`,
    ).run(project.id)
    const mgr = createSessionManager({
      db,
      sessionFactory: spyFactory,
      broadcast: (m) => broadcasts.push(m),
      hermes: { command: 'node', args: ['/x/hermes-mcp.mjs'], apiUrl: 'http://127.0.0.1:4832' },
    })
    const info = mgr.revive('orfa-hermes')
    expect(seen.at(-1)?.hermes).toEqual({ command: 'node', args: ['/x/hermes-mcp.mjs'], apiUrl: 'http://127.0.0.1:4832', projectId: project.id, engine: 'claude', tabId: info.tabId })
    await waitUntil(() => mgr.get('orfa-hermes')?.status === 'idle')
    await mgr.stop('orfa-hermes')
  })

  it('broadcast de start carrega model e permissionMode (pill não mente)', async () => {
    const mgr = makeManager()
    const info = mgr.start(project, { permissionMode: 'plan' })
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    const withFields = broadcasts.filter((b: any) => b.type === 'session_status' && b.localId === info.localId && b.permissionMode !== undefined)
    expect(withFields.length).toBeGreaterThan(0)
    expect((withFields[withFields.length - 1] as any).permissionMode).toBe('plan')
    await mgr.stop(info.localId)
  })

  it('broadcast de status dead inclui detail diagnóstico', async () => {
    const mgr = makeManager()
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
    mgr.send(info.localId, 'crash')
    await waitUntil(() => mgr.get(info.localId)?.status === 'dead')
    const deadMsg = broadcasts.filter((b: any) => b.type === 'session_status' && b.status === 'dead').at(-1) as any
    expect(deadMsg).toBeTruthy()
    expect(typeof deadMsg.detail).toBe('string')
    expect(deadMsg.detail.length).toBeGreaterThan(0)
  })

  describe('openInTerminal', () => {
    function makeManagerWithLauncher() {
      const launches: any[] = []
      let lastOnExit: (() => void) | undefined
      const terminalLauncher = (opts: any) => {
        launches.push(opts)
        lastOnExit = opts.onExit
        return 'fake-token'
      }
      const mgr = createSessionManager({
        db,
        sessionFactory: fakeFactory,
        broadcast: (m) => broadcasts.push(m),
        terminalLauncher,
      })
      return { mgr, launches, triggerExit: () => lastOnExit?.() }
    }

    it('para sessão idle: para o processo headless, marca in_terminal, chama o launcher e faz broadcast', async () => {
      const { mgr, launches } = makeManagerWithLauncher()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      const engineSessionId = mgr.get(info.localId)?.engineSessionId
      expect(engineSessionId).toBeTruthy()

      // Em produção o claude escreve o transcript ao rodar; o fake não, então
      // criamos o `.jsonl` para o resume encontrá-lo (senão é descartado como
      // fantasma — ver o teste "claude_session_id fantasma").
      const cfg1 = mkdtempSync(join(tmpdir(), 'claude-cfg-'))
      const pd1 = join(cfg1, 'projects', project.path.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(pd1, { recursive: true })
      writeFileSync(join(pd1, `${engineSessionId}.jsonl`), '{"type":"user"}\n')
      process.env.CLAUDE_CONFIG_DIR = cfg1

      const result = await mgr.openInTerminal(info.localId)

      expect(result.status).toBe('in_terminal')
      expect(result.token).toBe('fake-token')
      expect(launches[0].localId).toBe(info.localId)
      expect(launches[0].file).toBeTruthy()
      expect(mgr.get(info.localId)?.status).toBe('in_terminal')
      const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
      expect(row.status).toBe('in_terminal')

      expect(launches).toHaveLength(1)
      expect(launches[0].cwd).toBe(project.path)
      // Toda sessão agora nasce com --dangerously-skip-permissions (Task 1); o
      // terminal interativo replica a mesma flag sempre — a engine.terminalCommand
      // do Claude monta exatamente esses args (resume + skip permissions).
      expect(launches[0].args).toEqual(['--resume', engineSessionId, '--dangerously-skip-permissions', ...claudeModelArgs()])

      expect(
        broadcasts.some((b: any) => b.type === 'session_status' && b.localId === info.localId && b.status === 'in_terminal'),
      ).toBe(true)
    })

    it('quando o launcher chama onExit, status vira stopped e broadcast é emitido', async () => {
      const { mgr, triggerExit } = makeManagerWithLauncher()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      await mgr.openInTerminal(info.localId)
      broadcasts.length = 0

      triggerExit()

      expect(mgr.get(info.localId)?.status).toBe('stopped')
      const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
      expect(row.status).toBe('stopped')
      expect(
        broadcasts.some((b: any) => b.type === 'session_status' && b.localId === info.localId && b.status === 'stopped'),
      ).toBe(true)
    })

    it('onExit re-resolve o último thread da pasta: o transcript NOVO do TUI vira o id da sessão', async () => {
      const { mgr, triggerExit } = makeManagerWithLauncher()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      await mgr.openInTerminal(info.localId)

      // o TUI (claude --resume) grava a conversa continuada num transcript NOVO
      const cfgDir = mkdtempSync(join(tmpdir(), 'claude-cfg-'))
      const projDir = join(cfgDir, 'projects', project.path.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(projDir, { recursive: true })
      writeFileSync(join(projDir, 'thread-do-tui.jsonl'), '{"type":"user"}\n')
      const prevCfg = process.env.CLAUDE_CONFIG_DIR
      process.env.CLAUDE_CONFIG_DIR = cfgDir
      broadcasts.length = 0
      try {
        triggerExit()
      } finally {
        if (prevCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = prevCfg
      }

      const row = db.prepare('SELECT * FROM sessions WHERE local_id=?').get(info.localId) as any
      expect(row.claude_session_id).toBe('thread-do-tui')
      const b = broadcasts.filter((x: any) => x.type === 'session_status' && x.status === 'stopped').at(-1) as any
      expect(b.engineSessionId).toBe('thread-do-tui')
    })

    it('se o launcher lança, a sessão volta para stopped (não fica presa em in_terminal)', async () => {
      const boom = () => {
        throw new Error('spawn falhou')
      }
      const mgr = createSessionManager({
        db,
        sessionFactory: fakeFactory,
        broadcast: (m) => broadcasts.push(m),
        terminalLauncher: boom,
      })
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      await expect(mgr.openInTerminal(info.localId)).rejects.toThrow(/spawn falhou/)
      expect(mgr.get(info.localId)?.status).toBe('stopped')
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(info.localId) as any
      expect(row.status).toBe('stopped')
      expect(
        broadcasts.some((b: any) => b.type === 'session_status' && b.localId === info.localId && b.status === 'stopped'),
      ).toBe(true)
    })

    /**
     * O bug do "No conversation found with session ID".
     *
     * O banco guarda um claude_session_id cujo transcript NÃO existe mais (limpeza
     * do ~/.claude, máquina trocada, migração). Passar `--resume <id-fantasma>`
     * fazia o `claude` morrer com "No conversation found" — e como o id vinha do
     * banco e nunca era descartado, chat E terminal ficavam bloqueados PARA SEMPRE.
     *
     * A defesa: só retoma um transcript que existe. O fantasma é descartado (e
     * limpo do banco, senão o COALESCE do persist o preservaria à toa) e a sessão
     * abre fresh — ou retoma o último thread real da pasta, se houver.
     */
    it('claude_session_id fantasma (transcript sumiu) não vira --resume: abre fresh e limpa o banco', async () => {
      // um CLAUDE_CONFIG_DIR vazio: a pasta do projeto não tem transcript nenhum
      const cfgDir = mkdtempSync(join(tmpdir(), 'claude-cfg-vazio-'))
      const prevCfg = process.env.CLAUDE_CONFIG_DIR
      process.env.CLAUDE_CONFIG_DIR = cfgDir
      try {
        const { mgr, launches } = makeManagerWithLauncher()
        db.prepare(
          `INSERT INTO sessions (local_id, project_id, status, claude_session_id) VALUES ('fantasma', ?, 'stopped', 'id-que-nao-existe')`,
        ).run(project.id)

        await mgr.openInTerminal('fantasma')

        // sem --resume: o id fantasma foi descartado antes de virar argv
        expect(launches).toHaveLength(1)
        expect(launches[0].args).toEqual(['--dangerously-skip-permissions', ...claudeModelArgs()])
        // e some do banco, senão a próxima abertura tentaria o mesmo fantasma
        const row = db.prepare('SELECT claude_session_id FROM sessions WHERE local_id=?').get('fantasma') as any
        expect(row.claude_session_id).toBeNull()
      } finally {
        if (prevCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = prevCfg
      }
    })

    it('claude_session_id fantasma, MAS há um thread real na pasta: retoma o real', async () => {
      const cfgDir = mkdtempSync(join(tmpdir(), 'claude-cfg-real-'))
      const projDir = join(cfgDir, 'projects', project.path.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(projDir, { recursive: true })
      writeFileSync(join(projDir, 'thread-real.jsonl'), '{"type":"user"}\n')
      const prevCfg = process.env.CLAUDE_CONFIG_DIR
      process.env.CLAUDE_CONFIG_DIR = cfgDir
      try {
        const { mgr, launches } = makeManagerWithLauncher()
        db.prepare(
          `INSERT INTO sessions (local_id, project_id, status, claude_session_id) VALUES ('fantasma2', ?, 'stopped', 'id-que-nao-existe')`,
        ).run(project.id)

        await mgr.openInTerminal('fantasma2')

        expect(launches[0].args).toEqual(['--resume', 'thread-real', '--dangerously-skip-permissions', ...claudeModelArgs()])
        const row = db.prepare('SELECT claude_session_id FROM sessions WHERE local_id=?').get('fantasma2') as any
        expect(row.claude_session_id).toBe('thread-real')
      } finally {
        if (prevCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = prevCfg
      }
    })

    it('sem claude_session_id: abre uma sessão NOVA no terminal (fresh, sem --resume)', async () => {
      const { mgr, launches } = makeManagerWithLauncher()
      db.prepare(
        `INSERT INTO sessions (local_id, project_id, status) VALUES ('sem-conversa', ?, 'stopped')`,
      ).run(project.id)
      await mgr.openInTerminal('sem-conversa')
      // engine default 'claude' → terminalCommand sem resumeSessionId = fresh (sem --resume)
      expect(launches).toHaveLength(1)
      expect(launches[0].args).toEqual(['--dangerously-skip-permissions', ...claudeModelArgs()])
    })

    it('Codex sem claude_session_id no banco: retoma o último thread da pasta (rollout) em vez de abrir fresh', async () => {
      const codexHome = mkdtempSync(join(tmpdir(), 'codexhome-'))
      const prev = process.env.CODEX_HOME
      const prevBin = process.env.CLAUDINEI_CODEX_BIN
      process.env.CODEX_HOME = codexHome
      // A CLI instalada na máquina decide se o terminal aceita --no-daemon; a
      // falsa deixa o resultado igual em qualquer máquina.
      process.env.CLAUDINEI_CODEX_BIN = fileURLToPath(new URL('./fake-codex-cli.mjs', import.meta.url))
      try {
        const uuid = '019f5c1c-1cf7-75b0-9cbc-cecf17c3a8db'
        const dir = join(codexHome, 'sessions', '2026', '07', '13')
        mkdirSync(dir, { recursive: true })
        // Rollout do Codex cujo cwd bate com o projeto (like uma conversa anterior
        // cujo thread_id nunca foi gravado no banco — servidor antigo/crash).
        writeFileSync(
          join(dir, `rollout-2026-07-13T12-00-00-${uuid}.jsonl`),
          JSON.stringify({ type: 'session_meta', payload: { id: uuid, cwd: project.path } }) + '\n',
        )
        const { mgr, launches } = makeManagerWithLauncher()
        db.prepare(
          `INSERT INTO sessions (local_id, project_id, status, engine) VALUES ('cx-noid', ?, 'stopped', 'codex')`,
        ).run(project.id)

        await mgr.openInTerminal('cx-noid')

        // Retomou o thread do rollout (não abriu fresh)
        expect(launches).toHaveLength(1)
        expect(launches[0].args).toEqual(['resume', uuid, '--dangerously-bypass-approvals-and-sandbox', '--no-daemon'])
        // E persistiu o id recuperado para as próximas aberturas
        const row = db.prepare('SELECT claude_session_id FROM sessions WHERE local_id=?').get('cx-noid') as any
        expect(row.claude_session_id).toBe(uuid)
      } finally {
        if (prev === undefined) delete process.env.CODEX_HOME
        else process.env.CODEX_HOME = prev
        if (prevBin === undefined) delete process.env.CLAUDINEI_CODEX_BIN
        else process.env.CLAUDINEI_CODEX_BIN = prevBin
      }
    })

    it('lança erro se a sessão não existe', async () => {
      const { mgr } = makeManagerWithLauncher()
      await expect(mgr.openInTerminal('nao-existe')).rejects.toThrow(/não existe/)
    })

    it('send em sessão in_terminal lança erro (input bloqueado)', async () => {
      const { mgr } = makeManagerWithLauncher()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      await mgr.openInTerminal(info.localId)
      expect(() => mgr.send(info.localId, 'oi')).toThrow(/não está ativa/)
    })

    it('openInTerminal em sessão já in_terminal lança erro (evita duplo terminal)', async () => {
      const { mgr } = makeManagerWithLauncher()
      db.prepare(
        `INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('t1','sid-1',?, 'in_terminal')`,
      ).run(project.id)
      await expect(mgr.openInTerminal('t1')).rejects.toThrow(/já está aberta no terminal/)
    })

    it('openInTerminal rejeita session id inválido (defesa argv)', async () => {
      const { mgr } = makeManagerWithLauncher()
      db.prepare(
        `INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('t4','-x; rm',?, 'stopped')`,
      ).run(project.id)
      await expect(mgr.openInTerminal('t4')).rejects.toThrow(/inválido/)
    })
  })

  it('revive de sessão in_terminal é bloqueado', () => {
    // in_terminal criada DEPOIS da construção do manager (simula uma sessão viva
    // na execução atual — o boot normaliza só as órfãs de execuções anteriores).
    const mgr = makeManager()
    db.prepare(
      `INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('t2','sid-2',?, 'in_terminal')`,
    ).run(project.id)
    expect(() => mgr.revive('t2')).toThrow()
  })

  it('start é bloqueado quando o projeto tem sessão in_terminal', () => {
    const mgr = makeManager()
    db.prepare(
      `INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('t3','sid-3',?, 'in_terminal')`,
    ).run(project.id)
    expect(() => mgr.start(project)).toThrow(/aberta no terminal/)
  })

  describe('askAgent', () => {
    it('sem sessão ativa no projeto alvo, rejeita', async () => {
      const mgr = makeManager()
      await expect(mgr.askAgent(project.id, 'Outro Projeto', 'oi?')).rejects.toThrow(/has no active session/)
    })

    it('sessão alvo idle: envia a pergunta e resolve com o resultText da resposta', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')

      const answer = await mgr.askAgent(project.id, 'Projeto Origem', 'qual a boa?')

      expect(answer).toMatch(/eco: \[Question from agent of Projeto Origem\]: qual a boa\?/)
      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await mgr.stop(info.localId)
    })

    it('sessão alvo ocupada (working): rejeita sem enviar', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      mgr.send(info.localId, 'demora um pouco')
      // status agora é 'working' (fake responde rápido, mas checamos síncrono após o send)
      await expect(mgr.askAgent(project.id, 'X', 'pergunta?')).rejects.toThrow(/busy/)
      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await mgr.stop(info.localId)
    })

    it('sessão alvo morre antes de responder: rejeita', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      const p = mgr.askAgent(project.id, 'X', 'crash')
      await expect(p).rejects.toThrow()
      await waitUntil(() => mgr.get(info.localId)?.status === 'dead')
    })

    it('timeout: rejeita se a resposta não chega a tempo', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      // o fake demora 300ms para responder a "devagar"; com timeoutMs=50 o
      // askAgent deve rejeitar por timeout antes do eco chegar.
      const p = mgr.askAgent(project.id, 'X', 'devagar', 50)
      await expect(p).rejects.toThrow(/timed out/)
      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await mgr.stop(info.localId)
    })
  })

  describe('dispatchTask', () => {
    it('sem sessão ativa no projeto alvo: onComplete("failed", ...) é chamado sincronamente', () => {
      const mgr = makeManager()
      const calls: [string, string][] = []
      mgr.dispatchTask(project.id, 'Origem', 'faça algo', (status, result) => calls.push([status, result]))
      expect(calls).toHaveLength(1)
      expect(calls[0][0]).toBe('failed')
      expect(calls[0][1]).toMatch(/has no active session/)
    })

    it('sessão alvo idle: envia a tarefa e chama onComplete("completed", resultText) quando o alvo responde', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')

      const calls: [string, string][] = []
      mgr.dispatchTask(project.id, 'Origem', 'qual a boa?', (status, result) => calls.push([status, result]))
      // dispatchTask não bloqueia: nada chamado ainda de imediato (a resposta é async)
      expect(calls).toHaveLength(0)

      await waitUntil(() => calls.length > 0)
      expect(calls[0][0]).toBe('completed')
      expect(calls[0][1]).toMatch(/eco: \[Task from Origem\]: qual a boa\?/)
      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await mgr.stop(info.localId)
    })

    it('sessão alvo ocupada (working): onComplete("failed", ...) é chamado sincronamente sem enviar', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      mgr.send(info.localId, 'demora um pouco')

      const calls: [string, string][] = []
      mgr.dispatchTask(project.id, 'X', 'tarefa?', (status, result) => calls.push([status, result]))
      expect(calls).toHaveLength(1)
      expect(calls[0][0]).toBe('failed')
      expect(calls[0][1]).toMatch(/busy/)

      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await mgr.stop(info.localId)
    })

    it('sessão alvo morre antes de responder: onComplete("failed", ...) é chamado e os listeners são removidos', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')

      const calls: [string, string][] = []
      mgr.dispatchTask(project.id, 'X', 'crash', (status, result) => calls.push([status, result]))
      await waitUntil(() => calls.length > 0)
      expect(calls[0][0]).toBe('failed')
      await waitUntil(() => mgr.get(info.localId)?.status === 'dead')
      // não deve haver double-call se o processo já morreu (listener hygiene)
      await new Promise((r) => setTimeout(r, 50))
      expect(calls).toHaveLength(1)
    })

    it('timeout: onComplete("failed", "timed out") e listeners removidos (sem double-call)', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')

      const calls: [string, string][] = []
      mgr.dispatchTask(project.id, 'X', 'devagar', (status, result) => calls.push([status, result]), 50)
      await waitUntil(() => calls.length > 0)
      expect(calls[0][0]).toBe('failed')
      expect(calls[0][1]).toMatch(/timed out/)

      // o fake ainda responde 250ms depois (300ms total); garante que o onComplete
      // não é chamado de novo (listener foi removido no timeout).
      await new Promise((r) => setTimeout(r, 300))
      expect(calls).toHaveLength(1)

      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await mgr.stop(info.localId)
    })
  })

  describe('onSessionAvailable hook (fila)', () => {
    it('dispara ao ficar idle após o init', async () => {
      const calls: number[] = []
      const mgr = createSessionManager({
        db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
        onSessionAvailable: (projectId) => calls.push(projectId),
      })
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      await waitUntil(() => calls.includes(project.id))
      await mgr.stop(info.localId)
    })

    it('dispara ao virar needs_attention após uma resposta (não dispara em working)', async () => {
      const calls: string[] = []
      const mgr = createSessionManager({
        db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
        onSessionAvailable: (projectId) => calls.push(`available:${projectId}`),
      })
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      calls.length = 0
      mgr.send(info.localId, 'oi')
      // logo após o send, status é 'working' — não deve disparar o hook
      expect(calls).toHaveLength(0)
      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await waitUntil(() => calls.includes(`available:${project.id}`))
      await mgr.stop(info.localId)
    })

    it('hasFreeSession: true quando idle/needs_attention, false quando working ou sem sessão', async () => {
      const mgr = makeManager()
      expect(mgr.hasFreeSession(project.id)).toBe(false)
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      expect(mgr.hasFreeSession(project.id)).toBe(true)
      mgr.send(info.localId, 'demora um pouco')
      expect(mgr.hasFreeSession(project.id)).toBe(false)
      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      expect(mgr.hasFreeSession(project.id)).toBe(true)
      await mgr.stop(info.localId)
    })
  })

  it('prune no arranque mantém só as N sessões terminais mais recentes por projeto', () => {
    // insere 4 sessões stopped para o mesmo projeto
    for (const [lid, up] of [['old-1', '1'], ['old-2', '2'], ['old-3', '3'], ['old-4', '4']]) {
      db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status, updated_at) VALUES (?, ?, ?, 'stopped', datetime('now','+' || ? || ' seconds'))`).run(lid, 'sid-' + lid, project.id, up)
    }
    // cria o manager com keep=2 → deve sobrar só old-4 e old-3
    createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {}, keepSessionsPerProject: 2 })
    const rows = db.prepare(`SELECT local_id FROM sessions WHERE project_id=? ORDER BY local_id`).all(project.id) as any[]
    const ids = rows.map((r) => r.local_id)
    expect(ids).toContain('old-4')
    expect(ids).toContain('old-3')
    expect(ids).not.toContain('old-1')
    expect(ids).not.toContain('old-2')
  })


  it('normaliza sessões in_terminal órfãs para stopped no arranque (evita dead-end pós-restart)', () => {
    db.prepare(`INSERT INTO sessions (local_id, claude_session_id, project_id, status) VALUES ('it-1','sid-it',?, 'in_terminal')`).run(project.id)
    createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
    const row = db.prepare(`SELECT status FROM sessions WHERE local_id='it-1'`).get() as any
    expect(row.status).toBe('stopped')
  })

  describe('setSessionOptions (hot-swap)', () => {
    it('sessão viva: aplica no processo e persiste model + permission_mode', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      const out = await mgr.setSessionOptions(info.localId, { model: 'haiku', permissionMode: 'plan' })
      expect(out.model).toBe('haiku')
      expect(out.permissionMode).toBe('plan')
      const row = db.prepare('SELECT model, permission_mode FROM sessions WHERE local_id=?').get(info.localId) as any
      expect(row.model).toBe('haiku'); expect(row.permission_mode).toBe('plan')
      await mgr.stop(info.localId)
    })

    it('sessão parada: só persiste (não lança)', async () => {
      const mgr = makeManager()
      db.prepare(`INSERT INTO sessions (local_id, project_id, status) VALUES ('s-parada', ?, 'stopped')`).run(project.id)
      const out = await mgr.setSessionOptions('s-parada', { permissionMode: 'auto' })
      expect(out.permissionMode).toBe('auto')
    })

    it('start persiste o permissionMode escolhido', async () => {
      const mgr = makeManager()
      const info = mgr.start(project, { permissionMode: 'acceptEdits' })
      const row = db.prepare('SELECT permission_mode FROM sessions WHERE local_id=?').get(info.localId) as any
      expect(row.permission_mode).toBe('acceptEdits')
      await mgr.stop(info.localId)
    })

    it('sessão viva ocupada (working): lança e não aplica/persiste', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      mgr.send(info.localId, 'demora um pouco')
      await expect(mgr.setSessionOptions(info.localId, { model: 'haiku' })).rejects.toThrow(/trabalhando/)
      await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
      await mgr.stop(info.localId)
    })

    it('sessão inexistente: lança', async () => {
      const mgr = makeManager()
      await expect(mgr.setSessionOptions('nao-existe', { model: 'haiku' })).rejects.toThrow(/não existe/)
    })

    it('broadcast de session_status carrega model e permissionMode', async () => {
      const mgr = makeManager()
      const info = mgr.start(project)
      await waitUntil(() => mgr.get(info.localId)?.status === 'idle')
      await mgr.setSessionOptions(info.localId, { model: 'opus', permissionMode: 'default' })
      const last = broadcasts.filter((b: any) => b.type === 'session_status' && b.localId === info.localId).at(-1) as any
      expect(last.model).toBe('opus')
      expect(last.permissionMode).toBe('default')
      await mgr.stop(info.localId)
    })
  })

})

describe('revive preserva a intenção de --continue', () => {
  const capturing = () => {
    const captured: SessionOptions[] = []
    const factory = (opts: SessionOptions) => {
      captured.push(opts)
      return new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })
    }
    return { captured, factory }
  }

  it('sessão sem claude_session_id nascida com continue revive com continueLatest', async () => {
    const { captured, factory } = capturing()
    const mgr = createSessionManager({ db, sessionFactory: factory, broadcast: () => {} })
    db.prepare(
      `INSERT INTO sessions (local_id, project_id, status, continue_latest) VALUES ('cont-1', ?, 'stopped', 1)`,
    ).run(project.id)
    mgr.revive('cont-1')
    expect(captured[0].resumeSessionId).toBeUndefined()
    expect(captured[0].continueLatest).toBe(true)
    await mgr.stop('cont-1')
  })

  it('sessão sem claude_session_id nascida SEM continue revive sem continueLatest', async () => {
    const { captured, factory } = capturing()
    const mgr = createSessionManager({ db, sessionFactory: factory, broadcast: () => {} })
    db.prepare(
      `INSERT INTO sessions (local_id, project_id, status, continue_latest) VALUES ('cont-0', ?, 'stopped', 0)`,
    ).run(project.id)
    mgr.revive('cont-0')
    expect(captured[0].continueLatest).toBe(false)
    await mgr.stop('cont-0')
  })

  it('sessão COM claude_session_id revive com resume (continue irrelevante)', async () => {
    const { captured, factory } = capturing()
    const mgr = createSessionManager({ db, sessionFactory: factory, broadcast: () => {} })
    // O transcript de sid-x existe — senão o revive o trata como fantasma e cai
    // para continue (ver "claude_session_id fantasma... retoma o real").
    const cfg = mkdtempSync(join(tmpdir(), 'claude-cfg-'))
    const pd = join(cfg, 'projects', project.path.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(pd, { recursive: true })
    writeFileSync(join(pd, 'sid-x.jsonl'), '{"type":"user"}\n')
    const prev = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = cfg
    db.prepare(
      `INSERT INTO sessions (local_id, project_id, status, claude_session_id, continue_latest) VALUES ('res-1', ?, 'stopped', 'sid-x', 1)`,
    ).run(project.id)
    try {
      mgr.revive('res-1')
      expect(captured[0].resumeSessionId).toBe('sid-x')
      expect(captured[0].continueLatest).toBeUndefined()
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prev
    }
    await mgr.stop('res-1')
  })
})

describe('persistência de model/effort', () => {
  class StubSession extends (require('node:events').EventEmitter as any) {
    status = 'idle'
    sessionId?: string
    lastStderr = ''
    effortApplied?: string
    start() {}
    send() {}
    markRead() {}
    interrupt() { return Promise.resolve() }
    setModel() { return Promise.resolve() }
    setPermissionMode() { return Promise.resolve() }
    setEffort(e: string) { this.effortApplied = e; return Promise.resolve() }
    stop() { return Promise.resolve() }
  }

  it('effort persiste MESMO com a sessão working (o /effort vira mensagem e põe a sessão em working um instante antes do PATCH)', async () => {
    const stub = new StubSession()
    const mgr = createSessionManager({ db, broadcast: (m) => broadcasts.push(m), sessionFactory: () => stub as never })
    const info = mgr.start(project)
    stub.status = 'working'
    const updated = await mgr.setSessionOptions(info.localId, { effort: 'xhigh' })
    expect(updated.effort).toBe('xhigh')
    const row = db.prepare('SELECT effort FROM sessions WHERE local_id=?').get(info.localId) as any
    expect(row.effort).toBe('xhigh')
    expect(stub.effortApplied).toBe('xhigh') // campo p/ próximo turno (no-op no Claude)
  })

  it('model/permissionMode durante working continuam recusados (hot-swap no meio do turno)', async () => {
    const stub = new StubSession()
    const mgr = createSessionManager({ db, broadcast: () => {}, sessionFactory: () => stub as never })
    const info = mgr.start(project)
    stub.status = 'working'
    await expect(mgr.setSessionOptions(info.localId, { model: 'opus' })).rejects.toThrow(/trabalhando/)
  })
})

describe('ganchos do árbitro do próximo envio', () => {
  /**
   * Sessão como a do Kimi e a do OpenCode: o interrupt() resolve na hora, e o
   * turno interrompido fecha DEPOIS, indo a idle sem nenhum result.
   */
  class TurnBasedStub extends EventEmitter {
    status = 'starting'
    sessionId?: string
    lastStderr = ''
    start() { this.set('idle') }
    send() { this.set('working') }
    markRead() {}
    interrupt() { return Promise.resolve() }
    /** O processo do turno interrompido saiu: idle, sem result. */
    closeInterrupted() { this.set('idle') }
    finish(isError = false) {
      this.emit('event', { kind: 'result', subtype: isError ? 'error' : 'success', isError, resultText: '', costUsd: 0, raw: {} })
      this.set(isError ? 'dead' : 'needs_attention')
    }
    die() { this.set('dead') }
    setModel() { return Promise.resolve() }
    setPermissionMode() { return Promise.resolve() }
    setEffort() { return Promise.resolve() }
    stop() { this.set('stopped'); return Promise.resolve() }
    set(s: string) { if (s !== this.status) { this.status = s; this.emit('status', s) } }
  }

  const tick = () => new Promise((r) => setTimeout(r, 0))

  it('onSessionAvailable recebe localId e engine', async () => {
    const calls: Array<[number, unknown]> = []
    const mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: () => {},
      onSessionAvailable: (projectId, ctx) => calls.push([projectId, ctx]),
    })
    const info = mgr.start(project)
    await waitUntil(() => calls.length > 0)
    expect(calls[0]).toEqual([project.id, { localId: info.localId, engine: 'claude' }])
    await mgr.stop(info.localId)
  })

  it('onTurnResult informa interrupted e limited', async () => {
    const order: string[] = []
    const results: Array<{ isError: boolean; interrupted: boolean; limited: boolean }> = []
    const mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: () => {},
      onTurnResult: (_p, _e, info) => { results.push(info); order.push(`result:${info.interrupted}`) },
      onSessionAvailable: () => order.push('livre'),
    })
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')

    // Turno comum.
    mgr.send(info.localId, 'oi')
    await waitUntil(() => results.length === 1)
    expect(results[0]).toEqual({ isError: false, interrupted: false, limited: false, origin: 'operator' })

    // Interrompido pelo operador, com o result chegando antes de o interrupt resolver.
    await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
    mgr.send(info.localId, 'demorada-junto')
    await new Promise((r) => setTimeout(r, 50))
    order.length = 0
    await mgr.interrupt(info.localId)
    await waitUntil(() => results.length === 2 && order.includes('livre'))
    expect(results[1]).toMatchObject({ interrupted: true, limited: false })
    // O fim do turno vem antes do "livre" da mesma transição.
    expect(order.slice(0, 2)).toEqual(['result:true', 'livre'])

    // De novo, com o result num pedaço separado do stdout: o status chega antes
    // do result do mesmo turno, e o fim do turno sai uma vez só, antes do "livre".
    mgr.send(info.localId, 'demorada')
    await new Promise((r) => setTimeout(r, 50))
    order.length = 0
    await mgr.interrupt(info.localId)
    await waitUntil(() => order.includes('livre'))
    await new Promise((r) => setTimeout(r, 100))
    expect(results).toHaveLength(3)
    expect(results[2]).toMatchObject({ interrupted: true, limited: false })
    expect(order).toEqual(['result:true', 'livre'])

    // Limite de uso.
    mgr.send(info.localId, 'limite')
    await waitUntil(() => results.length === 4)
    expect(results[3]).toMatchObject({ isError: true, interrupted: false, limited: true })

    // O turno seguinte, sem interrupção, não herda a marca.
    await waitUntil(() => mgr.get(info.localId)?.status !== 'working')
    mgr.send(info.localId, 'oi de novo')
    await waitUntil(() => results.length === 5)
    expect(results[4]).toEqual({ isError: false, interrupted: false, limited: false, origin: 'operator' })
    await mgr.stop(info.localId)
  })

  it('turno interrompido sem result (Kimi, OpenCode): o manager sintetiza o fim, antes do livre e uma vez só', async () => {
    const stub = new TurnBasedStub()
    const order: string[] = []
    const results: unknown[] = []
    const mgr = createSessionManager({
      db, sessionFactory: () => stub as never, broadcast: () => {},
      onTurnResult: (_p, engine, info) => { results.push(info); order.push(`result:${engine}`) },
      onSessionAvailable: (_p, ctx) => order.push(`livre:${ctx?.engine}`),
    })
    const info = mgr.start(project, { engine: 'kimi' })
    await tick()
    order.length = 0
    mgr.send(info.localId, 'trabalho longo')
    await mgr.interrupt(info.localId)
    // O interrupt já resolveu e o processo ainda não saiu: nada de fim de turno ainda.
    await tick()
    expect(results).toEqual([])
    stub.closeInterrupted()
    await tick()
    expect(results).toEqual([{ isError: false, interrupted: true, limited: false, origin: 'operator' }])
    expect(order).toEqual(['result:kimi', 'livre:kimi'])

    // Um turno normal depois: o result da engine é o único fim, sem marca de interrupção.
    order.length = 0
    mgr.send(info.localId, 'outro')
    stub.finish()
    await tick()
    expect(results[1]).toEqual({ isError: false, interrupted: false, limited: false, origin: 'operator' })
    expect(order).toEqual(['result:kimi', 'livre:kimi'])

    // Livre sem interrupção (markRead, init) não sintetiza nada.
    stub.set('idle')
    await tick()
    expect(results).toHaveLength(2)
  })

  it('interrupt fora de um turno não marca o turno seguinte', async () => {
    const stub = new TurnBasedStub()
    const results: Array<{ interrupted: boolean }> = []
    const mgr = createSessionManager({
      db, sessionFactory: () => stub as never, broadcast: () => {},
      onTurnResult: (_p, _e, info) => results.push(info),
    })
    const info = mgr.start(project, { engine: 'opencode' })
    await tick()
    await mgr.interrupt(info.localId) // idle: nada a interromper
    mgr.send(info.localId, 'turno')
    stub.finish()
    await tick()
    expect(results).toEqual([{ isError: false, interrupted: false, limited: false, origin: 'operator' }])
  })

  it('onStillborn: só na morte sem resposta, com o motivo, do registro mais novo para o mais antigo', async () => {
    const stubs: InstanceType<typeof TurnBasedStub>[] = []
    const mgr = createSessionManager({
      db, broadcast: () => {}, sessionFactory: () => { const s = new TurnBasedStub(); stubs.push(s); return s as never },
    })
    const calls: string[] = []
    const open = () => {
      const { localId } = mgr.start(project, { engine: 'kimi' })
      mgr.onStillborn(localId, (reason) => calls.push(`1 ${reason}`))
      mgr.onStillborn(localId, () => { throw new Error('ouvinte quebrado') })
      mgr.onStillborn(localId, (reason) => calls.push(`2 ${reason}`))
      return { localId, stub: stubs.at(-1)! }
    }
    const erros = vi.spyOn(console, 'error').mockImplementation(() => {})
    const morta = open()
    morta.stub.lastStderr = 'CLI ausente'
    morta.stub.die()
    expect(calls).toEqual(['2 CLI ausente', '1 CLI ausente'])
    expect(erros).toHaveBeenCalledTimes(1)
    erros.mockRestore()
    calls.length = 0

    // Respondeu antes de morrer: nem os já registrados nem um novo.
    const viva = open()
    viva.stub.emit('event', { kind: 'result', subtype: 'success', isError: false, resultText: '', costUsd: 0, raw: {} })
    mgr.onStillborn(viva.localId, () => calls.push('tarde'))
    viva.stub.die()
    // Parada não é morte, e o processo seguinte do mesmo terminal não herda o registro.
    const parada = open()
    await mgr.stop(parada.localId)
    mgr.revive(parada.localId)
    stubs.at(-1)!.die()
    expect(calls).toEqual([])
    // No encerramento, quem derrubou a sessão foi o Claudinei.
    const fim = open()
    mgr.beginShutdown()
    fim.stub.die()
    expect(calls).toEqual([])
  })

  it('onSessionDied não dispara no encerramento', async () => {
    const died: Array<[number, string]> = []
    const results: Array<{ interrupted: boolean }> = []
    const stubs: InstanceType<typeof TurnBasedStub>[] = []
    const mk = () => createSessionManager({
      db, broadcast: () => {},
      sessionFactory: () => { const s = new TurnBasedStub(); stubs.push(s); return s as never },
      onSessionDied: (projectId, engine) => died.push([projectId, engine]),
      onTurnResult: (_p, _e, info) => results.push(info),
    })

    // Morte de verdade: avisa uma vez, com o terminal.
    const mgr = mk()
    const a = mgr.start(project, { engine: 'kimi' })
    await tick()
    mgr.send(a.localId, 'turno')
    stubs[0].die()
    await tick()
    expect(died).toEqual([[project.id, 'kimi']])
    // Parar não é morrer.
    const b = mgr.start(project, { engine: 'kimi' })
    await tick()
    await mgr.stop(b.localId)
    expect(died).toHaveLength(1)

    // No encerramento do serviço: nem a morte, nem a interrupção chegam aos ganchos.
    const mgr2 = mk()
    const c = mgr2.start(project, { engine: 'kimi' })
    await tick()
    mgr2.send(c.localId, 'turno')
    void mgr2.interrupt(c.localId)
    mgr2.beginShutdown()
    stubs[stubs.length - 1].closeInterrupted()
    await tick()
    expect(results.at(-1)).toEqual({ isError: false, interrupted: false, limited: false, origin: 'operator' })
    mgr2.send(c.localId, 'outro')
    stubs[stubs.length - 1].die()
    await tick()
    expect(died).toHaveLength(1)
  })

  it('onTurnResult traz origin', async () => {
    const results: Array<{ origin: string; interrupted: boolean }> = []
    const mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: () => {},
      onTurnResult: (_p, _e, info) => results.push(info),
    })
    const info = mgr.start(project)
    await waitUntil(() => mgr.get(info.localId)?.status === 'idle')

    // O operador, pelo send.
    mgr.send(info.localId, 'oi')
    await waitUntil(() => results.length === 1)
    expect(results[0]).toMatchObject({ origin: 'operator', interrupted: false })

    // O próprio Claudinei.
    await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
    mgr.sendAsClaudinei(info.localId, 'oi do Claudinei')
    await waitUntil(() => results.length === 2)
    expect(results[1]).toMatchObject({ origin: 'claudinei', interrupted: false })

    // Tarefa de outro agente.
    await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
    const done: string[] = []
    expect(mgr.dispatchTask(project.id, 'Outro', 'faça algo', (st) => done.push(st))).toBe('claude')
    await waitUntil(() => results.length === 3)
    expect(results[2]).toMatchObject({ origin: 'task', interrupted: false })
    await waitUntil(() => done.length === 1)

    // Esc no meio de um turno do Claudinei: o fim é do turno interrompido.
    await waitUntil(() => mgr.get(info.localId)?.status === 'needs_attention')
    mgr.sendAsClaudinei(info.localId, 'demorada-junto')
    await new Promise((r) => setTimeout(r, 50))
    await mgr.interrupt(info.localId)
    await waitUntil(() => results.length === 4)
    expect(results[3]).toMatchObject({ origin: 'claudinei', interrupted: true })
    await mgr.stop(info.localId)
  })

  it('turno interrompido sem result guarda a origem dele, mesmo com um envio logo depois do Esc', async () => {
    const stub = new TurnBasedStub()
    const results: Array<{ origin: string; interrupted: boolean }> = []
    const mgr = createSessionManager({
      db, sessionFactory: () => stub as never, broadcast: () => {},
      onTurnResult: (_p, _e, info) => results.push(info),
    })
    const info = mgr.start(project, { engine: 'kimi' })
    await tick()
    mgr.sendAsClaudinei(info.localId, 'continue')
    // "Enviar agora": o interrupt do Kimi resolve na hora e a mensagem do operador
    // sai antes de o processo do turno interrompido sair.
    await mgr.interrupt(info.localId)
    mgr.send(info.localId, 'agora')
    stub.closeInterrupted()
    await tick()
    expect(results[0]).toMatchObject({ origin: 'claudinei', interrupted: true })
  })

  it('/goal é interceptado e não conta como mensagem do operador quando tratado', async () => {
    const stub = new TurnBasedStub()
    const sent: string[] = []
    const origSend = stub.send.bind(stub)
    stub.send = ((text: string) => { sent.push(text); origSend() }) as typeof stub.send
    const intercepted: Array<[unknown, string]> = []
    const operator: number[] = []
    const results: Array<{ origin: string }> = []
    const mgr = createSessionManager({
      db, sessionFactory: () => stub as never, broadcast: () => {},
      interceptCommand: (ctx, text) => { intercepted.push([ctx, text]); return true },
      onOperatorMessage: (projectId) => operator.push(projectId),
      onTurnResult: (_p, _e, info) => results.push(info),
    })
    const info = mgr.start(project, { engine: 'kimi' })
    await tick()

    // Um turno do Claudinei em curso: o /goal tratado não troca a origem dele.
    mgr.sendAsClaudinei(info.localId, 'continue')
    mgr.send(info.localId, '/goal testes verdes')
    mgr.send(info.localId, '  /goal  ')
    expect(intercepted).toEqual([
      [{ projectId: project.id, engine: 'kimi', localId: info.localId }, '/goal testes verdes'],
      [{ projectId: project.id, engine: 'kimi', localId: info.localId }, '  /goal  '],
    ])
    expect(sent).toEqual(['continue'])
    expect(operator).toEqual([])
    stub.finish()
    await tick()
    expect(results[0]).toMatchObject({ origin: 'claudinei' })

    // Só a palavra /goal: /goalx e um texto que só cita /goal seguem o envio normal.
    mgr.send(info.localId, '/goalx')
    mgr.send(info.localId, 'veja o /goal')
    expect(intercepted).toHaveLength(2)
    expect(sent).toEqual(['continue', '/goalx', 'veja o /goal'])
    expect(operator).toEqual([project.id, project.id])
  })

  it('interceptCommand false → envio normal; o que ele lança chega a quem enviou, sem enviar', async () => {
    const stub = new TurnBasedStub()
    const sent: string[] = []
    const origSend = stub.send.bind(stub)
    stub.send = ((text: string) => { sent.push(text); origSend() }) as typeof stub.send
    const operator: number[] = []
    const results: Array<{ origin: string }> = []
    let mode: 'pass' | 'throw' = 'pass'
    const mgr = createSessionManager({
      db, sessionFactory: () => stub as never, broadcast: () => {},
      interceptCommand: () => { if (mode === 'throw') throw new Error('goal_invalid'); return false },
      onOperatorMessage: (projectId) => operator.push(projectId),
      onTurnResult: (_p, _e, info) => results.push(info),
    })
    const info = mgr.start(project, { engine: 'kimi' })
    await tick()

    mgr.sendAsClaudinei(info.localId, 'continue')
    stub.finish()
    await tick()
    mgr.send(info.localId, '/goal testes verdes')
    expect(sent).toEqual(['continue', '/goal testes verdes'])
    expect(operator).toEqual([project.id])
    stub.finish()
    await tick()
    expect(results[1]).toMatchObject({ origin: 'operator' })

    mode = 'throw'
    expect(() => mgr.send(info.localId, '/goal')).toThrow('goal_invalid')
    expect(sent).toHaveLength(2)
    expect(operator).toEqual([project.id])
  })
})

it('consolida mudanças dos subagentes sem republicar status e restaura no snapshot', async () => {
  const stub = Object.assign(new EventEmitter(), {
    status: 'working', lastStderr: '', start() {}, send() {}, stop: async () => {},
    subagentProgress: [{ id: 'child', steps: [], recent: [] }],
  })
  const mgr = createSessionManager({ db, sessionFactory: () => stub as never, broadcast: (m) => broadcasts.push(m) })
  const { localId } = mgr.start(project)
  broadcasts.length = 0
  stub.emit('subagentProgress')
  stub.emit('subagentProgress')
  await waitUntil(() => broadcasts.length > 0)
  expect(broadcasts).toEqual([{ type: 'subagent_progress', localId, projectId: project.id, agents: stub.subagentProgress }])
  expect(mgr.list().find(x => x.localId === localId)?.subagentProgress).toEqual(stub.subagentProgress)
})
