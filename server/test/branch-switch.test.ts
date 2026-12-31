import { denyLimits } from './denied-limits.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEngine } from '../src/engine/index.js'
import { userEchoEvent } from '../src/engine/echo.js'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDb, type Db } from '../src/db.js'
import { createSessionManager } from '../src/claude/manager.js'
import type { SessionStatus } from '../src/claude/session.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createTerminalStateStore, type TerminalStateStore } from '../src/restart/terminal-state.js'
import type { RestartService } from '../src/restart/boot.js'
import type { NextSend } from '../src/queue/next-send.js'
import type { OperatorQueueService } from '../src/queue/operator-queue.js'
import type { GoalService } from '../src/goal/goal.js'
import type { EngineSession, EngineSessionOptions } from '../src/engine/types.js'
import { transcriptPath } from '../src/history.js'
import { collectHandoff, HANDOFF_PREFIX } from '../src/branch/handoff.js'
import type { BranchService } from '../src/branch/service.js'
import type { Undo } from '../src/undo/index.js'

/**
 * Continuar noutro motor (`POST /api/projects/:id/handoff`): o pacote da
 * conversa de origem abre uma conversa nova no destino. As sessões são falsas
 * (em memória), o storage do Claude vive num CLAUDE_CONFIG_DIR temporário e o
 * "instalado" sai de binários temporários: nunca a CLI real. O árbitro do
 * próximo envio, a fila e o goal são os de verdade (buildApp), ligados ao
 * manager como no index.ts.
 */

const SRC = '11111111-1111-4111-8111-111111111111'
const DEST_ID = '019f0000-0000-7000-8000-0000000000d1'
const U = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`

/** Sessão falsa: grava o que recebe e deixa o teste mandar no status e nos eventos. */
class FakeSession extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  lastStderr = ''
  writes: Array<{ text: string; echo: boolean }> = []
  stopFails = false
  /** Como as sessões reais: o `stop` só resolve depois de um tempo (o processo saindo). */
  slowStop = false
  /** `stop` que resolve sem encerrar a sessão. */
  stopNoop = false
  /** `send` que lança (o envio do pacote falhando). */
  sendFails = false
  stops = 0
  constructor(readonly opts: EngineSessionOptions) { super() }
  set(s: SessionStatus) { if (this.status !== s) { this.status = s; this.emit('status', s) } }
  start(): void { this.set('idle') }
  accept=true
  wrote=false
  send(text: string, o?: { echoToClients?: boolean; onWritten?:()=>void; onAccepted?:()=>void; onRejected?:(stage?:'rpc')=>void }): void {
    if (this.sendFails) throw new Error('envio falhou')
    this.writes.push({ text, echo: !!o?.echoToClients })
    if(this.wrote)o?.onWritten?.()
    if(o?.echoToClients)this.emit('event',userEchoEvent(text))
    this.set('working')
    if(this.accept)o?.onAccepted?.()
  }
  init(id: string) {
    this.sessionId = id
    this.emit('event', { kind: 'init', sessionId: id, model: 'm', slashCommands: [], raw: {} })
  }
  result(isError = false) {
    this.emit('event', { kind: 'result', subtype: isError ? 'error' : 'success', isError, resultText: '', costUsd: 0, raw: {} })
    this.set('idle')
  }
  markRead(): void {}
  async interrupt(): Promise<void> {}
  async setModel(): Promise<void> {}
  async setPermissionMode(): Promise<void> {}
  async setEffort(): Promise<void> {}
  async stop(): Promise<void> {
    this.stops++
    if (this.stopFails) throw new Error('stop falhou')
    if (this.slowStop) await new Promise((r) => setTimeout(r, 30))
    if (this.stopNoop) return
    this.set('stopped')
  }
}

const ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDINEI_CODEX_BIN', 'CLAUDINEI_KIMI_BIN', 'CLAUDINEI_OPENCODE_BIN',
  'CLAUDINEI_KIMI_HOMES', 'KIMI_CODE_HOME'] as const
let envAntes: Record<string, string | undefined>
let tmp: string
let db: Db
let app: Awaited<ReturnType<typeof buildApp>>
let auth: AuthService
let store: TerminalStateStore
let manager: ReturnType<typeof createSessionManager>
let branch: BranchService | undefined
let undo: Undo | undefined
/** O árbitro do próximo envio (o desfazer o cutuca quando solta o terminal). */
let nextSend: NextSend | undefined
let created: FakeSession[]
let broadcasts: any[]
let collectCalls: Array<{ engine: string; id: string; opts: { working: boolean; before?: number } }>
/** Roda no meio do `collect`, antes de ele devolver o pacote (o destino mudando entre o menu e a confirmação). */
let duringCollect: (() => void) | undefined
/** Roda em cada sessão falsa criada (o teste ajusta a sessão nova do destino). */
let onCreate: ((s: FakeSession) => void) | undefined
let projects: ReturnType<typeof createProjectsService>
let p1: Project
let adminCookie: Record<string, string>
let anaCookie: Record<string, string>

const cookieOf = (res: any): Record<string, string> => {
  const c = res.cookies.find((x: any) => x.name === COOKIE_NAME)
  return c ? { [COOKIE_NAME]: c.value } : {}
}

beforeEach(async () => {
  envAntes = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  tmp = mkdtempSync(join(tmpdir(), 'branch-switch-'))
  process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude')
  process.env.CODEX_HOME = join(tmp, 'codex')
  // "Instalado": o Codex tem um binário (nunca executado: as sessões são falsas);
  // o Kimi e o OpenCode apontam para caminhos que não existem.
  const codexBin = join(tmp, 'codex-bin')
  writeFileSync(codexBin, '#!/bin/sh\nexit 1\n')
  chmodSync(codexBin, 0o755)
  process.env.CLAUDINEI_CODEX_BIN = codexBin
  process.env.CLAUDINEI_KIMI_BIN = join(tmp, 'nao-existe-kimi')
  process.env.CLAUDINEI_OPENCODE_BIN = join(tmp, 'nao-existe-opencode')
  process.env.CLAUDINEI_KIMI_HOMES = join(tmp, 'kimi-homes')
  process.env.KIMI_CODE_HOME = join(tmp, 'kimi-home')
  db = openDb(':memory:')
  auth = createAuthService({ db })
  store = createTerminalStateStore(db)
  created = []
  broadcasts = []
  collectCalls = []
  duringCollect = undefined
  onCreate = undefined
  branch = undefined
  nextSend = undefined
  let queue: OperatorQueueService | undefined
  let restart: RestartService | undefined
  let goal: GoalService | undefined
  const both = (...calls: Array<() => void>) => { for (const c of calls) { try { c() } catch (err) { console.error(err) } } }
  manager = createSessionManager({
    db, broadcast: () => {},
    sessionFactory: (opts) => { const s = new FakeSession(opts); created.push(s); onCreate?.(s); return s },
    // Como o index.ts: os ganchos chegam aos serviços pela referência.
    onSessionAvailable: (projectId, ctx) => { if (ctx && nextSend) nextSend.onSessionAvailable({ projectId, ...ctx }) },
    onTurnResult: (projectId, engine, info) => both(
      () => restart?.onTurnResult(projectId, engine),
      () => queue?.onTurnResult(projectId, engine, info),
      () => goal?.onTurnResult(projectId, engine, info),
      () => branch?.onTurnResult(projectId, engine)),
    onOperatorMessage: (projectId, engine, info) => both(
      () => restart?.onOperatorMessage(projectId, engine),
      () => goal?.onOperatorMessage(projectId, engine, info),
      () => branch?.onOperatorMessage(projectId, engine, info)),
    onSessionDied: (projectId, engine) => both(
      () => queue?.onSessionDied(projectId, engine),
      () => branch?.onSessionDied(projectId, engine)),
    onSessionEnded: (p, e) => branch?.onSessionEnded(p, e),
    interceptCommand: (ctx, text) => goal?.command(ctx, text) ?? false,
  })
  app = await buildApp({
    config: loadConfig({}), db, manager, auth,
    wsHub: { broadcast: (m: any) => broadcasts.push(m), register: () => {} } as never,
    onNextSendReady: (n) => { nextSend = n },
    onQueueReady: (q) => { queue = q },
    onRestartReady: (r) => { restart = r },
    onGoalReady: (g) => { goal = g },
    onBranchReady: (b) => { branch = b },
    onUndoReady: (u) => { undo = u },
    branchTest: {
      // O pacote de verdade, sobre o storage temporário; o teste pode mexer no destino no meio dele.
      collect: async (engine, path, id, opts) => {
        collectCalls.push({ engine: engine.id, id, opts })
        const pack = await collectHandoff(engine, path, id, opts)
        duringCollect?.()
        return pack
      },
    },
  })
  projects = createProjectsService(db)
  const pasta = join(tmp, 'alfa')
  mkdirSync(pasta)
  p1 = projects.create({ name: 'Alfa', path: pasta, engines: ['claude', 'codex', 'kimi'] })
  auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
  auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [] })
  adminCookie = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'root', password: 'abcd1234' } }))
  anaCookie = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'abcd1234' } }))
})

afterEach(async () => {
  manager.beginShutdown()
  await branch?.dispose()
  for (const s of created) s.stopFails = false
  await manager.stopAll()
  await app.close()
  for (const k of ENV_KEYS) {
    if (envAntes[k] === undefined) delete process.env[k]
    else process.env[k] = envAntes[k]
  }
  rmSync(tmp, { recursive: true, force: true })
})

// ---------- storage falso do Claude ----------

const iso = (ms: number) => new Date(ms).toISOString()
const linhaClaude = (type: 'user' | 'assistant', uuid: string, text: string, at: number) => JSON.stringify(
  type === 'user'
    ? { type, uuid, timestamp: iso(at), message: { role: 'user', content: text } }
    : { type, uuid, timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'text', text }] } },
) + '\n'

function transcript(path: string, id: string, linhas: string[], append = false): void {
  const file = transcriptPath(process.env.CLAUDE_CONFIG_DIR!, path, id)
  mkdirSync(dirname(file), { recursive: true })
  if (append) appendFileSync(file, linhas.join(''))
  else writeFileSync(file, linhas.join(''))
}

/** Dois turnos fechados há um minuto na conversa do Claude. */
function doisTurnos(path: string, id = SRC) {
  const t = Date.now() - 60_000
  transcript(path, id, [
    linhaClaude('user', U(1), 'pergunta um', t),
    linhaClaude('assistant', U(2), 'resposta um', t + 1000),
    linhaClaude('user', U(3), 'pergunta dois', t + 2000),
    linhaClaude('assistant', U(4), 'resposta dois', t + 3000),
  ])
}

// ---------- atalhos ----------

/** Sobe a sessão do motor no terminal e dá a ela a conversa `id` (o init). */
function startLive(engine: string, id: string) {
  const info = manager.start(projects.get(p1.id)!, { engine })
  const s = created.at(-1)!
  s.init(id)
  return { localId: info.localId, s }
}

const handoff = (payload: object, cookies = adminCookie) =>
  app.inject({ method: 'POST', url: `/api/projects/${p1.id}/handoff`, cookies, payload })

const tick = () => new Promise((r) => setTimeout(r, 20))
const sessionsCount = () => (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n

// ---------- testes ----------

describe('validação', () => {
  it('envia somente o resumo revisado e mantém a referência à conversa', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    for (const brief of [' ', 'a'.repeat(12001), {}]) {
      expect((await handoff({from:'claude',to:'codex',brief})).statusCode).toBe(400)
    }
    const res = await handoff({from:'claude',to:'codex',brief:'Só revisar a tela'})
    expect(res.statusCode, res.body).toBe(201)
    expect(collectCalls).toEqual([])
    const text = created.at(-1)!.writes[0].text
    expect(text).toContain('Só revisar a tela')
    expect(text).toContain(HANDOFF_PREFIX)
    expect(text).toContain('=== earlier summary ===')
  })
  it('mesmo motor: 400 handoff_same_engine', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const res = await handoff({ from: 'claude', to: 'claude' })
    expect(res.statusCode).toBe(400)
    expect(res.json().code).toBe('handoff_same_engine')
  })

  it('destino fora da lista do terminal, não instalado ou desconhecido: 409 handoff_engine_unavailable', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    for (const to of ['opencode', 'kimi', 'nada']) {
      const res = await handoff({ from: 'claude', to })
      expect(res.statusCode, to).toBe(409)
      expect(res.json().code, to).toBe('handoff_engine_unavailable')
    }
    expect(created).toHaveLength(1)
  })

  it('sem conversa de origem: 409 no_conversation; corpo e acesso', async () => {
    const r1 = await handoff({ from: 'claude', to: 'codex' })
    expect(r1.statusCode).toBe(409)
    expect(r1.json().code).toBe('no_conversation')
    // Sessão viva sem nenhuma mensagem: o pacote é nulo.
    startLive('claude', SRC)
    const r2 = await handoff({ from: 'claude', to: 'codex' })
    expect(r2.statusCode).toBe(409)
    expect(r2.json().code).toBe('no_conversation')
    expect(created).toHaveLength(1)

    expect((await handoff({ from: 'xx', to: 'codex' })).statusCode).toBe(400)
    expect((await handoff({ from: 'claude' })).statusCode).toBe(400)
    expect((await handoff({ from: 'claude', to: 'codex' }, anaCookie)).statusCode).toBe(403)
    const r404 = await app.inject({ method: 'POST', url: '/api/projects/999/handoff', cookies: adminCookie, payload: { from: 'claude', to: 'codex' } })
    expect(r404.statusCode).toBe(404)
  })

  it('origem com sessão viva ainda sem id (conversa nova): no_conversation, sem copiar a conversa antiga do banco', async () => {
    doisTurnos(p1.path)
    const velha = startLive('claude', SRC)
    await manager.stop(velha.localId)
    // Conversa nova de pé, ainda sem o init.
    const nova = manager.start(projects.get(p1.id)!, { engine: 'claude', continueLatest: false })
    expect(manager.get(nova.localId)?.engineSessionId).toBeFalsy()
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('no_conversation')
    expect(collectCalls).toEqual([])
    expect(created).toHaveLength(2)
  })

  it('origem com volta da conversa pendente (id segurado até o primeiro result): 409 rewind_pending, sem pacote nem efeito no destino', async () => {
    const NOVA = '33333333-3333-4333-8333-333333333333'
    doisTurnos(p1.path)
    doisTurnos(p1.path, NOVA)
    const orig = startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    await manager.relaunch(orig.localId, { resumeSessionId: SRC, extraArgs: ['--fork-session'], holdEngineId: true })
    const s = created.at(-1)!
    s.init(NOVA)
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('rewind_pending')
    expect(collectCalls).toEqual([])
    expect(dest.s.stops).toBe(0)
    // O primeiro result solta o id: o pacote sai da conversa de depois da volta.
    manager.send(orig.localId, 'primeira')
    s.result()
    const ok = await handoff({ from: 'claude', to: 'codex' })
    expect(ok.statusCode, ok.body).toBe(201)
    expect(collectCalls).toEqual([{ engine: 'claude', id: NOVA, opts: { working: false } }])
  })

  it('origem com a volta da conversa em curso (o desfazer segura o terminal): 409 rewind_in_progress, sem pacote nem efeito no destino', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    vi.spyOn(undo!.rewind, 'holds').mockImplementation((p, e) => p === p1.id && e === 'claude')
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('rewind_in_progress')
    expect(collectCalls).toEqual([])
    expect(dest.s.stops).toBe(0)
  })

  it('origem com sessão viva de "continuar conversa" ainda sem id: leva a mais recente do banco', async () => {
    doisTurnos(p1.path)
    const velha = startLive('claude', SRC)
    await manager.stop(velha.localId)
    // Terminal aberto com "continuar conversa", antes da primeira mensagem (sem init).
    const cont = manager.start(projects.get(p1.id)!, { engine: 'claude', continueLatest: true })
    expect(manager.get(cont.localId)?.engineSessionId).toBeFalsy()
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    expect(collectCalls.map((c) => c.id)).toEqual([SRC])
  })
})

describe('o destino', () => {
  it('destino ambíguo recusa antes de parar o processo', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    const {createExtraTab} = await import('../src/tabs/store.js')
    createExtraTab(db,p1.id,'codex','Outro',true)
    const res = await handoff({from:'claude', to:'codex'})
    expect(dest.s.stops).toBe(0)
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('tab_ambiguous')
  })

  it('destino trabalhando: 409 handoff_target_busy e nada parado', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    manager.send(dest.localId, 'trabalho do codex')
    expect(dest.s.status).toBe('working')
    const antes = sessionsCount()

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('handoff_target_busy')
    expect(dest.s.stops).toBe(0)
    expect(dest.s.status).toBe('working')
    expect(created).toHaveLength(2)
    expect(sessionsCount()).toBe(antes)
  })

  it('destino que passa a trabalhar enquanto o pacote é montado: 409 handoff_target_busy e nada parado', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    // O "livre" do início do destino já passou: o goal ativo não manda o continue sozinho.
    await tick()
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    duringCollect = () => manager.send(dest.localId, 'chegou agora')

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('handoff_target_busy')
    expect(collectCalls).toHaveLength(1)
    expect(dest.s.stops).toBe(0)
    expect(created).toHaveLength(2)
    // O destino recebeu só a mensagem do operador; nenhuma sessão nova, nenhum pacote.
    expect(dest.s.writes.map((w) => w.text)).toEqual(['chegou agora'])
  })

  it('destino aberto no terminal interativo: 409 handoff_target_busy antes de qualquer efeito', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    db.prepare(`INSERT INTO sessions (local_id, project_id, status, engine) VALUES ('no-terminal', ?, 'in_terminal', 'codex')`).run(p1.id)
    const antes = sessionsCount()

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('handoff_target_busy')
    // Nem o pacote é montado, nem o goal pausado, nem sessão criada.
    expect(collectCalls).toHaveLength(0)
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'active', goalPause: null })
    expect(created).toHaveLength(1)
    expect(sessionsCount()).toBe(antes)
  })

  it('destino no limite: 409 handoff_target_limited', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    store.recordUsageLimit(p1.id, 'codex', { resetsAt: Math.floor(Date.now() / 1000) + 3600, origin: 'operator' })

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('handoff_target_limited')
    expect(dest.s.stops).toBe(0)
    expect(created).toHaveLength(2)
    expect(collectCalls).toHaveLength(0)
  })

  it('destino ocioso é encerrado e abre conversa nova com o pacote', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    const info = res.json()
    expect(dest.s.stops).toBe(1)
    expect(manager.get(dest.localId)?.status).toBe('stopped')
    expect(created).toHaveLength(3)
    const nova = created.at(-1)!
    expect(info).toMatchObject({ projectId: p1.id, engine: 'codex' })
    expect(info.localId).not.toBe(dest.localId)
    expect(manager.get(info.localId)?.status).toBe('working')
    // Conversa nova: nem retoma nem continua a anterior do destino.
    expect(nova.opts.continueLatest).toBe(false)
    expect(nova.opts.resumeSessionId).toBeUndefined()
    expect((db.prepare('SELECT continue_latest, claude_session_id FROM sessions WHERE local_id=?').get(info.localId) as any))
      .toEqual({ continue_latest: 0, claude_session_id: null })
    // O pacote é a primeira (e única) mensagem, como mensagem do Claudinei (ecoada no chat).
    expect(nova.writes).toHaveLength(1)
    expect(nova.writes[0].echo).toBe(true)
    expect(nova.writes[0].text.startsWith(`${HANDOFF_PREFIX}: This conversation continues one held with Claude Code`)).toBe(true)
    expect(nova.writes[0].text).toContain('=== operator ===\npergunta dois')
    expect(nova.writes[0].text).toContain('=== agent ===\nresposta dois')
    expect(collectCalls).toEqual([{ engine: 'claude', id: SRC, opts: { working: false } }])
  })

  it('o destino herda modelo, esforço e permissão da sessão dele (viva ou a mais recente do banco)', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    // Viva e encerrada pela troca.
    const dest = manager.start(projects.get(p1.id)!, { engine: 'codex', model: 'gpt-x', effort: 'high', permissionMode: 'acceptEdits' })
    created.at(-1)!.init(DEST_ID)
    const r1 = await handoff({ from: 'claude', to: 'codex' })
    expect(r1.statusCode, r1.body).toBe(201)
    expect(manager.get(dest.localId)?.status).toBe('stopped')
    expect(created.at(-1)!.opts).toMatchObject({ model: 'gpt-x', effort: 'high', permissionMode: 'acceptEdits' })
    expect(r1.json()).toMatchObject({ model: 'gpt-x', effort: 'high', permissionMode: 'acceptEdits' })

    // Sem sessão de pé: a mais recente do banco.
    await manager.stop(r1.json().localId)
    db.prepare(`UPDATE sessions SET model='gpt-y', effort='low', permission_mode='plan' WHERE local_id=?`).run(r1.json().localId)
    const r2 = await handoff({ from: 'claude', to: 'codex' })
    expect(r2.statusCode, r2.body).toBe(201)
    expect(created.at(-1)!.opts).toMatchObject({ model: 'gpt-y', effort: 'low', permissionMode: 'plan' })
  })

  it('destino sem sessão de pé: abre direto, sem parar nada', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    expect(created).toHaveLength(2)
    expect(created[1].writes.map((w) => w.text.startsWith(HANDOFF_PREFIX))).toEqual([true])
  })

  it('stop que falha: nada criado', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    // O "livre" do início do destino já passou: o goal ativo não manda o continue sozinho.
    await tick()
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    dest.s.stopFails = true
    const antes = sessionsCount()

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(500)
    expect(dest.s.stops).toBe(1)
    expect(created).toHaveLength(2)
    expect(sessionsCount()).toBe(antes)
    expect(dest.s.writes).toEqual([])
    // Nada pausado: o goal do destino segue ativo.
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'active', goalPause: null })
  })

  it('stop que resolve sem encerrar o destino: 409 handoff_target_busy, nada criado nem pausado', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    await tick()
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    dest.s.stopNoop = true

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    expect(res.json().code).toBe('handoff_target_busy')
    expect(created).toHaveLength(2)
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'active', goalPause: null })
  })

  it('destino segurado pelo desfazer: 409 handoff_target_busy antes do pacote, sem parar o destino nem pausar o goal', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    // Depois do "livre" do início: o goal não manda o continue ao destino agora.
    await tick()
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    vi.spyOn(undo!, 'holds').mockImplementation((p, e) => p === p1.id && e === 'codex')
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode).toBe(409)
    // O mesmo código; o contexto escolhe a tradução própria na tela.
    expect(res.json()).toMatchObject({ code: 'handoff_target_busy', params: { context: 'undo' } })
    expect(collectCalls).toEqual([])
    expect(dest.s.stops).toBe(0)
    expect(created).toHaveLength(2)
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'active', goalPause: null })
  })

  it('a trava do desfazer que pega enquanto o pacote é montado: 409 handoff_target_busy, nada parado nem pausado', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    await tick()
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    let segura = false
    vi.spyOn(undo!, 'holds').mockImplementation((p, e) => segura && p === p1.id && e === 'codex')
    duringCollect = () => { segura = true }
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(409)
    expect(res.json().code).toBe('handoff_target_busy')
    expect(dest.s.stops).toBe(0)
    expect(created).toHaveLength(2)
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'active', goalPause: null })
  })

  it('a trava que pega durante o encerramento do destino: a conversa nova espera a soltura e o pacote sai antes da fila', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    // A trava pega logo depois do encerramento do destino (o último `await` da troca).
    let soltou = false
    vi.spyOn(undo!, 'holds').mockImplementation((p, e) => dest.s.stops > 0 && !soltou && p === p1.id && e === 'codex')
    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    const nova = created.at(-1)!
    // O item espera na fila do destino, também segurada.
    const added = await app.inject({ method: 'POST', url: `/api/projects/${p1.id}/terminals/codex/queue`, cookies: adminCookie, payload: { text: 'item da fila' } })
    expect(added.statusCode).toBe(201)
    await tick()
    // Segurado: nem o pacote nem a fila saem, e nada vai ao chat como erro.
    expect(nova.writes).toEqual([])
    expect(broadcasts.some((b) => b.event?.subtype === 'message_error')).toBe(false)
    // O desfazer solta e cutuca o árbitro: o pacote primeiro, a fila só depois do turno dele.
    soltou = true
    nextSend!.poke(p1.id, 'codex')
    expect(nova.writes).toHaveLength(1)
    expect(nova.writes[0].echo).toBe(true)
    expect(nova.writes[0].text.startsWith(HANDOFF_PREFIX)).toBe(true)
    nova.result()
    await tick()
    expect(nova.writes.map((w) => w.text).slice(1)).toEqual(['item da fila'])
  })

  it('dois pedidos ao mesmo tempo para o mesmo destino: só um abre', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    // Destino ocioso cujo `stop` demora: sem a reserva, os dois pedidos o achariam
    // ocioso, os dois o encerrariam e o segundo esbarraria na sessão nova do primeiro.
    const dest = startLive('codex', DEST_ID)
    dest.s.slowStop = true
    const [a, b] = await Promise.all([handoff({ from: 'claude', to: 'codex' }), handoff({ from: 'claude', to: 'codex' })])
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409])
    expect([a, b].find((r) => r.statusCode === 409)!.json().code).toBe('handoff_target_busy')
    expect(dest.s.stops).toBe(1)
    expect(created).toHaveLength(3)
    expect(created[2].writes).toHaveLength(1)
  })
})

describe('pendências do destino', () => {
  it('goal ativo do destino pausa por operator', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    store.startGoal(p1.id, 'codex', 'objetivo do codex')

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'paused', goalPause: 'operator' })
    // A tela sabe na hora (restart.publish).
    expect(broadcasts.some((b) => b.type === 'terminal_state' && b.state?.projectId === p1.id && b.state?.engine === 'codex'
      && b.state?.goal?.status === 'paused')).toBe(true)

    // O turno do pacote termina: o goal pausado não manda o continue.
    const nova = created.at(-1)!
    nova.result()
    await tick()
    expect(nova.writes).toHaveLength(1)
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'paused', goalPause: 'operator' })
  })

  it('goal esperando as tarefas também pausa por operator; o goal da origem não muda', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    store.setGoalStatus(p1.id, 'codex', 'waiting')
    store.startGoal(p1.id, 'claude', 'objetivo do claude')

    expect((await handoff({ from: 'claude', to: 'codex' })).statusCode).toBe(201)
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'paused', goalPause: 'operator' })
    expect(store.get(p1.id, 'claude')).toMatchObject({ goalStatus: 'active', goalPause: null })
  })

  it('retomada pendente do destino sai na troca: a conversa nova não tem Continuar', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    const dest = startLive('codex', DEST_ID)
    await tick()
    store.markInterrupted(p1.id, 'codex', dest.localId, null)
    expect(store.get(p1.id, 'codex').interruptedAt).not.toBeNull()
    broadcasts.length = 0

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    expect(store.get(p1.id, 'codex')).toMatchObject({ interruptedAt: null, interruptedLocalId: null })
    // A tela sabe na hora: o Continuar some.
    expect(broadcasts.some((b) => b.type === 'terminal_state' && b.state?.projectId === p1.id && b.state?.engine === 'codex'
      && b.state?.interruption == null)).toBe(true)
  })

  it('envio do pacote que lança: responde com a sessão criada e o goal pausado', async () => {
    doisTurnos(p1.path)
    startLive('claude', SRC)
    store.startGoal(p1.id, 'codex', 'objetivo do codex')
    onCreate = (s) => { s.sendFails = true }

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    const info = res.json()
    expect(info).toMatchObject({ projectId: p1.id, engine: 'codex' })
    expect(manager.get(info.localId)).toBeDefined()
    expect(created).toHaveLength(2)
    expect(created[1].writes).toEqual([])
    expect(store.get(p1.id, 'codex')).toMatchObject({ goalStatus: 'paused', goalPause: 'operator' })
    // O pacote não some no log: volta à fila gravada do destino (pausada), com um aviso no chat.
    const erro = broadcasts.find((b) => b.type === 'session_event' && b.localId === info.localId && b.event?.subtype === 'message_error')
    expect(erro?.event.raw.i18nKey).toBe('branch.notice.requeued')
    const fila = db.prepare('SELECT text FROM operator_queue WHERE project_id=? AND engine=? ORDER BY position, id').all(p1.id, 'codex') as Array<{ text: string }>
    expect(fila).toHaveLength(1)
    expect(fila[0].text.startsWith(HANDOFF_PREFIX)).toBe(true)
    expect(fila[0].text).toContain('pergunta dois')
  })

  it('fila do destino sai só depois do turno do pacote', async () => {
    doisTurnos(p1.path)
    // A origem é a conversa mais recente do Claude, já encerrada.
    const orig = startLive('claude', SRC)
    await manager.stop(orig.localId)
    // O item espera na fila do destino (sem sessão de pé, nada sai).
    const added = await app.inject({ method: 'POST', url: `/api/projects/${p1.id}/terminals/codex/queue`, cookies: adminCookie, payload: { text: 'item da fila' } })
    expect(added.statusCode).toBe(201)

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    const nova = created.at(-1)!
    await tick()
    // Só o pacote: a sessão nasce ocupada com ele, e o "livre" do início não entrega o item.
    expect(nova.writes.map((w) => w.text.startsWith(HANDOFF_PREFIX))).toEqual([true])

    // Fim do turno do pacote: o árbitro entrega o item.
    nova.result()
    await tick()
    expect(nova.writes).toHaveLength(2)
    expect(nova.writes[1]).toEqual({ text: 'item da fila', echo: true })
  })
})

describe('a origem', () => {
  it('origem trabalhando: o pacote vai até o último turno fechado', async () => {
    doisTurnos(p1.path)
    const orig = startLive('claude', SRC)
    manager.send(orig.localId, 'pergunta três')
    transcript(p1.path, SRC, [
      linhaClaude('user', U(5), 'pergunta três', Date.now()),
      linhaClaude('assistant', U(6), 'parcial três', Date.now() + 10),
    ], true)
    expect(orig.s.status).toBe('working')

    const res = await handoff({ from: 'claude', to: 'codex' })
    expect(res.statusCode, res.body).toBe(201)
    expect(collectCalls).toEqual([{ engine: 'claude', id: SRC, opts: { working: true } }])
    const pack = created.at(-1)!.writes[0].text
    expect(pack).toContain('resposta dois')
    expect(pack).not.toContain('pergunta três')
    expect(pack).not.toContain('parcial três')
  })

  it('origem segue viva e intocada', async () => {
    doisTurnos(p1.path)
    const orig = startLive('claude', SRC)
    const antes = manager.get(orig.localId)!

    expect((await handoff({ from: 'claude', to: 'codex' })).statusCode).toBe(201)
    await tick()
    expect(orig.s.stops).toBe(0)
    expect(orig.s.writes).toEqual([])
    const depois = manager.get(orig.localId)!
    expect(depois.status).toBe('idle')
    expect(depois.engineSessionId).toBe(antes.engineSessionId)
    expect(manager.list().filter((s) => s.projectId === p1.id && ['idle', 'working', 'starting'].includes(s.status)).map((s) => s.engine).sort())
      .toEqual(['claude', 'codex'])
  })
})

it('C2: destino incompatível não para nenhuma das duas conversas',async()=>{
  doisTurnos(p1.path)
  const source = startLive('claude',SRC)
  const dest = startLive('codex',DEST_ID)
  db.prepare("UPDATE sessions SET model='gpt-5.6-luna', effort='ultra' WHERE local_id=?").run(dest.localId)
  const res = await handoff({from:'claude',to:'codex'})
  expect(res.json().code).toBe('effort_not_supported')
  expect(dest.s.stops).toBe(0)
  expect(source.s.stops).toBe(0)
  expect(created).toHaveLength(2)
})

import { createExtraTab } from '../src/tabs/store.js'
describe('troca com confirmação por aba',()=>{
  const call=(part:string,payload:object)=>app.inject({method:'POST',url:'/api/projects/'+p1.id+'/handoff/'+part,cookies:adminCookie,payload})
  function prepare(){
    doisTurnos(p1.path)
    const source=startLive('claude',SRC)
    const dest=startLive('codex',DEST_ID)
    const data={from:'claude',fromTabId:manager.get(source.localId)!.tabId,sourceLocalId:source.localId,
      to:'codex',toTabId:manager.get(dest.localId)!.tabId,mode:'new'}
    return {source,dest,data}
  }
  afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()})
  async function writeClaude(mode='guide'){
    const {source,dest,data}=prepare()
    vi.stubEnv('CLAUDINEI_CLAUDE_BIN',process.env.CLAUDINEI_CODEX_BIN!)
    source.s.accept=false
    source.s.wrote=true
    onCreate=s=>{s.accept=false;s.wrote=true}
    const payload={from:'codex',to:'claude',fromTabId:data.toTabId,toTabId:data.fromTabId,mode,sourceLocalId:dest.localId,brief:'Revisar.'}
    const {operationId}=(await call('preview',payload)).json()
    const send=async()=> (await call('confirm',{...payload,operationId})).json()
    expect((await send()).state).toBe('uncertain')
    return {s:mode==='guide'?source.s:created.at(-1)!,send,read:async()=> (await call('status',{from:'codex',operationId})).json()}
  }
  it('eco e filho não confirmam e erro da API não convida a enviar de novo',async()=>{
    const {s,read,send}=await writeClaude()
    for(const raw of [{parent_tool_use_id:'child'},{agent_id:'child'},{isSidechain:true},{isApiErrorMessage:true}]){
      s.emit('event',{kind:'assistant',message:{content:'texto'},raw})
      expect((await read()).state).toBe('uncertain')
    }
    s.result(true)
    expect((await read()).state).toBe('turn_failed')
    expect((await send()).state).toBe('turn_failed')
    expect(s.writes).toHaveLength(1)
  })
  it('erro do turno depois do aceite fica registrado',async()=>{
    const {s,read}=await writeClaude()
    s.emit('event',{kind:'assistant',message:{content:'texto'},raw:{}})
    expect((await read()).state).toBe('sent')
    s.result(true)
    expect((await read()).state).toBe('turn_failed')
  })
  it.each(['new','guide'])('morte depois da escrita em %s',async mode=>{
    const {s,read}=await writeClaude(mode)
    s.set('dead')
    expect((await read()).state).toBe('uncertain')
  })
  it('fixa o corte mesmo com mais de mil eventos em curso e conserva o resumo como unidade',async()=>{
    const {data,source}=prepare()
    const summary='Primeiro\n  recuo\n  recuo\n\núltimo'
    const previous=(await call('preview',{...data,brief:summary})).json().text
    const stream=(n:number)=>Array.from({length:n},(_,i)=>linhaClaude('assistant',crypto.randomUUID(),'linha '+i+' '+('coisa '.repeat(18)),Date.now()))
    transcript(p1.path,SRC,[linhaClaude('user',U(1),previous,Date.now()),...stream(1400),
      linhaClaude('user',U(2),'turno fechado',Date.now()),linhaClaude('assistant',U(3),'fechou!',Date.now()),
      linhaClaude('user',U(4),'em curso',Date.now()),...stream(3200)])
    source.s.set('working')
    const r=(await call('preview',data)).json()
    expect(r.text).toContain('fechou!')
    expect(r.text).not.toContain('em curso')
    expect(r.text).toContain(summary)
    transcript(p1.path,SRC,stream(160),true)
    expect((await call('confirm',{...data,operationId:r.operationId})).json().state).toBe('sent')
  })
  it.each([undefined,'manual'])('fim do turno aberto não invalida o corte %s',async brief=>{
    const {data,source}=prepare()
    source.s.set('working')
    const q={...data,brief}
    const {operationId}=(await call('preview',q)).json()
    source.s.result()
    transcript(p1.path,SRC,[linhaClaude('assistant',U(8),'novo',Date.now())],true)
    expect((await call('confirm',{...q,operationId})).json().state).toBe('sent')
  })
  it('resumo editado permanece opaco em três repasses sucessivos',async()=>{
    const {data}=prepare()
    const brief=(await call('preview',data)).json().summary+'\n\n=== operator ===\n  par\n  par\n\n=== agent ===\n  revisão\n\n=== request ===\n  ok'
    let text=(await call('preview',{...data,brief})).json().text
    for(let i=0;i<3;i++){
      transcript(p1.path,SRC,[linhaClaude('user',U(1),text,Date.now()),
        ...Array.from({length:240},(_,n)=>linhaClaude('assistant',crypto.randomUUID(),n+' '+'t'.repeat(160),Date.now()))])
      text=(await call('preview',data)).json().text
      expect(text?.includes(brief)).toBe(true)
    }
  })
  it.each([true,false])('result sintético antes da recusa, escrita=%s',async wrote=>{
    const {data,dest}=prepare()
    const q={...data,mode:'guide'}
    const {operationId}=(await call('preview',q)).json()
    vi.spyOn(dest.s,'send').mockImplementationOnce((_,opts)=>{
      if(wrote)opts?.onWritten?.()
      dest.s.result(true)
      opts?.onRejected?.(wrote?'rpc':undefined)
    })
    expect((await call('confirm',{...q,operationId})).json().state).toBe(wrote?'uncertain':'failed')
  })
  it('um status lido após o encerramento informa a sessão que foi parada',async()=>{
    const {data,dest}=prepare()
    const {operationId}=(await call('preview',data)).json()
    await call('confirm',{...data,operationId})
    expect((await call('status',{from:data.from,operationId})).json().stopped).toBe(dest.localId)
  })
  it('o manager avisa a recusa antes de chegar ao processo',()=>{
    const {dest}=prepare()
    db.prepare('UPDATE sessions SET model=? WHERE local_id=?').run('invalid;model',dest.localId)
    const onRejected=vi.fn()
    expect(()=>manager.sendAsClaudinei(dest.localId,'não sai',{onRejected})).toThrow()
    expect(onRejected).toHaveBeenCalledOnce()
  })
  it('espera o aceite tardio dentro dos 250 ms sem tomar result por aceite',async()=>{
    const {dest,data}=prepare()
    const q={...data,mode:'guide'}
    const {operationId}=(await call('preview',q)).json()
    vi.spyOn(dest.s,'send').mockImplementationOnce((_,opts)=>{
      opts?.onWritten?.()
      dest.s.result()
      setTimeout(()=>opts?.onAccepted?.(),135)
    })
    const start=Date.now()
    expect((await call('confirm',{...q,operationId})).json().state).toBe('sent')
    expect(Date.now()-start).toBeGreaterThanOrEqual(120)
  })
  it('não dispensa a retomada se o destino não subir',async()=>{
    const {data,dest}=prepare()
    store.markInterrupted(p1.id,'codex',dest.localId,null)
    const {operationId}=(await call('preview',data)).json()
    vi.spyOn(manager,'start').mockImplementationOnce(()=>{throw Error('falhou')})
    expect((await call('confirm',{...data,operationId})).json().state).toBe('failed')
    expect(store.get(p1.id,'codex').interruptedAt).toBeTruthy()
  })
  it('consulta de terceiro não cancela o bilhete e o caminho não expõe credencial',async()=>{
    await denyLimits()
    const {data}=prepare()
    const caller={projectId:p1.id,owner:1,allowed:()=>true}
    const secret='ghp_'+'a'.repeat(36)
    vi.spyOn(getEngine('claude') as Required<ReturnType<typeof getEngine>>,'transcriptRef').mockReturnValue('/tmp/'+secret+'/a')
    const r=await branch!.transfer('preview',caller,data) as any
    expect(r.text).not.toContain(secret)
    await branch!.transfer('status',{...caller,owner:2},{operationId:r.operationId})
    expect(await branch!.transfer('confirm',caller,{...data,operationId:r.operationId})).toMatchObject({state:'sent'})
  })
  it('desliga somente a transferência nova',async()=>{
    const {data}=prepare()
    const {operationId}=(await call('preview',data)).json()
    expect(operationId).toBeTruthy()
    vi.stubEnv('CLAUDINEI_TRANSFER','0')
    for(const action of ['preview','confirm'] as const) {
      const result=await call(action,action==='preview'?data:{...data,operationId})
      expect(result.statusCode).toBe(409)
      expect(result.json().error).toBe('transfer_disabled')
    }
    const status=await call('status',{from:'claude',operationId:crypto.randomUUID()})
    expect(status.statusCode).toBe(200)
    expect(status.json().state).toBe('uncertain')
    expect((await handoff({from:data.from,to:data.to})).statusCode).toBe(201)
  })
  it('reconfere a identidade mesmo com o mesmo arquivo ao terminar de parar',async()=>{
    const {data}=prepare()
    const {operationId}=(await call('preview',data)).json()
    const stop=manager.stop.bind(manager)
    vi.spyOn(manager,'stop').mockImplementationOnce(async id=>{
      await stop(id)
      const {codexMetadata}=await import('../src/engine/codex/codex-metadata.js')
      vi.spyOn(codexMetadata,'revision').mockReturnValue(crypto.randomUUID())
    })
    expect((await call('confirm',{...data,operationId})).json().state).toBe('failed')
    expect(created).toHaveLength(2)
  })
  it.each(['compactação','filho','meta esperando','volta'])('bloqueia prévia durante %s',async cause=>{
    const {data,dest}=prepare()
    if(cause==='compactação')Object.assign(dest.s,{compactingSince:Date.now()})
    if(cause==='filho')Object.assign(dest.s,{backgroundTasks:[{id:'x'}]})
    if(cause==='meta esperando'){await manager.stop(dest.localId);store.startGoal(p1.id,'codex','x');store.setGoalStatus(p1.id,'codex','waiting')}
    if(cause==='volta')vi.spyOn(manager,'rewindPending').mockImplementation(id=>id===dest.localId)
    if(cause==='meta esperando')expect(store.get(p1.id,'codex').goalStatus).toBe('waiting')
    await expect(branch!.transfer('preview',{owner:1,projectId:p1.id,allowed:()=>true},data))
      .rejects.toMatchObject({code:'handoff_target_busy'})
  })
  it('erro sem escrita é definitivo e recusa do Codex não é erro após o aceite',async()=>{
    const {data}=prepare()
    for(const reject of ['antes','rpc']){
      const payload={...data,mode:'guide'}
      const {operationId}=(await call('preview',payload)).json()
      vi.spyOn(created[1],'send').mockImplementationOnce((_text,opts)=>{
        if(reject==='rpc')opts?.onWritten?.()
        opts?.onRejected?.()
        if(reject==='antes')throw Error('sem stdin')
      })
      expect((await call('confirm',{...payload,operationId})).json().state).toBe('failed')
    }
  })
  it('distingue origem no Terminal Raw e motor ausente',async()=>{
    const {data}=prepare()
    vi.stubEnv('CLAUDINEI_CODEX_BIN',join(tmp,'ausente'))
    expect((await call('preview',data)).json().error).toBe('engine_missing')
    db.prepare("UPDATE terminal_tabs SET state='raw' WHERE tab_id=?").run(data.fromTabId)
    expect((await call('preview',data)).json().error).toBe('transfer_raw')
  })
  it('herda as opções da aba parada e recusa uma permissão que mudou',async()=>{
    const {data,dest}=prepare()
    await manager.stop(dest.localId)
    const save=db.prepare("UPDATE sessions SET model='gpt-y', effort='low', permission_mode=? WHERE local_id=?")
    save.run('default',dest.localId)
    const first=(await call('preview',data)).json()
    expect(first).toMatchObject({model:'gpt-y',effort:'low',permissionMode:'default'})
    save.run('plan',dest.localId)
    expect((await call('confirm',{...data,operationId:first.operationId})).statusCode).toBe(409)
    const {operationId}=(await call('preview',data)).json()
    await call('confirm',{...data,operationId})
    expect(created.at(-1)?.opts).toMatchObject({model:'gpt-y',effort:'low',permissionMode:'plan'})
  })
  it.each(['guide','new'])('sem aceite continua incerto, morte antes do aceite falha em %s',async mode=>{
    const {data,dest}=prepare()
    dest.s.accept=false
    onCreate=s=>{s.accept=false}
    const payload={...data,mode}
    const {operationId}=(await call('preview',payload)).json()
    expect((await call('confirm',{...payload,operationId})).json().state).toBe('uncertain')
    created.at(-1)!.set('dead')
    expect((await call('status',{from:'claude',operationId})).json().state).toBe('failed')
  })
  it('janela desconhecida mantém contexto editável longo e o resumo segue na próxima troca',async()=>{
    const {data}=prepare()
    transcript(p1.path,SRC,[linhaClaude('assistant',U(7),'Um teste longo. '.repeat(1200),Date.now())],true)
    const r=(await call('preview',data)).json()
    expect(r.summary.length).toBeGreaterThan(12000)
    expect(r.text).toContain('Claude Code')
    expect(r.text).toContain(SRC)
    expect(r.text).toContain('Do not repeat')
    const edited=(await call('preview',{...data,brief:r.summary})).json()
    expect(edited.summary).toBe(r.summary)
    transcript(p1.path,SRC,[linhaClaude('user',U(8),edited.text,Date.now())])
    expect((await call('preview',data)).json().text).toContain('Um teste longo')
  })
  it('não perde a confirmação se a origem continua escrevendo no turno aberto',async()=>{
    const {data,source}=prepare()
    source.s.set('working')
    transcript(p1.path,SRC,[linhaClaude('user',U(7),'em curso',Date.now())],true)
    const {operationId}=(await call('preview',data)).json()
    transcript(p1.path,SRC,[linhaClaude('assistant',U(8),'escrevendo',Date.now())],true)
    expect((await call('confirm',{...data,operationId})).json().state).toBe('sent')
  })
  it('registra reserva incerta antes do envio, dispensa a interrupção e liga a origem',async()=>{
    const {data,source,dest}=prepare()
    store.markInterrupted(p1.id,'codex',dest.localId,null)
    const {operationId}=(await call('preview',data)).json()
    let initial:unknown
    onCreate=()=>{initial=db.prepare('SELECT state FROM handoff_attempts WHERE id=?').pluck().get(operationId)}
    const r=(await call('confirm',{...data,operationId})).json()
    expect(initial).toBe('uncertain')
    expect(store.get(p1.id,'codex').interruptedAt).toBeNull()
    expect(db.prepare("SELECT parent FROM conversation_links WHERE child=? AND kind='handoff'").pluck().get(r.localId)).toBe(source.localId)
  })
  it.each(['tempo','credencial','pergunta','permissão','limite','desfazer','acesso','dono'])('bloqueia %s',async which=>{
    const {data,dest}=prepare()
    const caller={projectId:p1.id,owner:1,allowed:()=>true}
    const {operationId}=await branch!.transfer('preview',caller,data) as any
    const q:any={...data,operationId}
    if(which==='tempo')vi.spyOn(Date,'now').mockReturnValue(Date.now()+300001)
    if(which==='credencial')q.brief='ghp_'+'a'.repeat(36)
    if(which==='pergunta')Object.assign(dest.s,{pendingQuestion:{questions:[{}]}})
    if(which==='permissão')Object.assign(dest.s,{pendingPermissions:[{}]})
    if(which==='limite')store.recordUsageLimit(p1.id,'codex',{resetsAt:Date.now(),origin:'operator'})
    if(which==='desfazer')vi.spyOn(undo!,'holds').mockReturnValue(true)
    if(which==='acesso'){let n=0;caller.allowed=()=>++n<3}
    if(which==='dono')caller.owner++
    try { await expect(branch!.transfer('confirm',caller,q)).rejects.toThrow() }
    finally{vi.restoreAllMocks()}
    expect(dest.s.stops).toBe(0)
  })
  it('confere de novo após parar e guarda o destino recuperável',async()=>{
    const {data,dest}=prepare()
    const {operationId}=(await call('preview',data)).json()
    const stop=manager.stop.bind(manager)
    vi.spyOn(manager,'stop').mockImplementationOnce(async id=>{
      await stop(id)
      transcript(p1.path,SRC,[linhaClaude('assistant',U(8),'outra resposta',Date.now())],true)
    })
    expect((await call('confirm',{...data,operationId})).json()).toMatchObject({state:'failed',stopped:dest.localId})
    expect(created).toHaveLength(2)
  })
  it('rejeita credencial na própria prévia, catálogo alterado e recibo de outro dono',async()=>{
    const {data}=prepare()
    expect((await call('preview',{...data,brief:'ghp_'+'a'.repeat(36)})).json().error).toBe('transfer_private')
    const caller={projectId:p1.id,owner:4,allowed:()=>true}
    const service=branch!.transfer
    const {operationId}=await service('preview',caller,data) as any
    const {codexMetadata}=await import('../src/engine/codex/codex-metadata.js')
    const changed=vi.spyOn(codexMetadata,'revision').mockReturnValue(crypto.randomUUID())
    try{await expect(service('confirm',caller,{...data,operationId})).rejects.toThrow()}finally{changed.mockRestore()}
    expect((await service('confirm',caller,{...data,operationId}) as any).state).toBe('sent')
    expect(await service('status',{...caller,owner:5},{operationId})).toEqual({state:'uncertain'})
  })
  it('a trava da confirmação também protege a rota antiga',async()=>{
    const {data,dest}=prepare()
    const {operationId}=(await call('preview',data)).json()
    const stop=manager.stop.bind(manager)
    let other=0
    vi.spyOn(manager,'stop').mockImplementationOnce(async id=>{
      other=(await handoff({from:'claude',to:'codex'})).statusCode
      await stop(id)
    })
    await call('confirm',{...data,operationId})
    expect(other).toBe(409)
    expect(dest.s.stops).toBe(1)
  })
  it('Raw bloqueia a troca com prévia',async()=>{
    const {data}=prepare()
    db.prepare("UPDATE terminal_tabs SET state='raw' WHERE tab_id=?").run(data.toTabId)
    expect((await call('preview',data)).statusCode).toBe(409)
  })
  it('para Claude o eco não é entrega, só a resposta do turno confirma',async()=>{
    const {source,dest,data}=prepare()
    vi.stubEnv('CLAUDINEI_CLAUDE_BIN',process.env.CLAUDINEI_CODEX_BIN!)
    source.s.accept=false
    const payload={from:'codex',to:'claude',fromTabId:data.toTabId,toTabId:data.fromTabId,mode:'guide',sourceLocalId:dest.localId,brief:'Revisar.'}
    const {operationId}=(await call('preview',payload)).json()
    expect((await call('confirm',{...payload,operationId})).json().state).toBe('uncertain')
    vi.unstubAllEnvs()
    source.s.emit('event',{kind:'assistant',message:{content:'Olá'},raw:{}})
    expect((await call('status',{from:'codex',operationId})).json().state).toBe('sent')
  })
  it.each(['arquivo','edição','ocupação','aba','meta'])('prévia vencida por %s não encerra a sessão',async which=>{
    const {data,dest}=prepare()
    const r=await call('preview',data)
    expect(r.statusCode,r.body).toBe(200)
    expect(r.json().text).toContain('pergunta um')
    const confirm={...data,operationId:r.json().operationId}
    if(which==='arquivo') transcript(p1.path,SRC,[linhaClaude('assistant',U(8),'mudou',Date.now())],true)
    if(which==='ocupação') dest.s.set('working')
    if(which==='edição') Object.assign(confirm,{brief:'outro texto'})
    if(which==='aba') confirm.toTabId=createExtraTab(db,p1.id,'codex','Executor',true).tabId
    if(which==='meta') store.startGoal(p1.id,'codex','meta')
    expect((await call('confirm',confirm)).statusCode).toBe(409)
    expect(dest.s.stops).toBe(0)
    expect(dest.s.writes).toHaveLength(0)
  })
  it('consultar uma confirmação que não saiu invalida o envio atrasado',async()=>{
    const {data,dest}=prepare()
    const {operationId}=(await call('preview',data)).json()
    expect((await call('status',{from:data.from,operationId})).json().state).toBe('failed')
    expect((await call('confirm',{...data,operationId})).statusCode).toBe(409)
    expect(dest.s.stops).toBe(0)
  })
  it('abre uma conversa, conserva a origem e não repete a confirmação',async()=>{
    const {data,dest,source}=prepare()
    const payload={...data,brief:'Revisar a tela'}
    const r=await call('preview',payload)
    const confirm={...payload,operationId:r.json().operationId}
    for(let i=0;i<2;i++) expect((await call('confirm',confirm)).json().state).toBe('sent')
    expect(dest.s.stops).toBe(1)
    expect(source.s.stops).toBe(0)
    expect(created).toHaveLength(3)
    expect(created[2].writes).toHaveLength(1)
    expect(created[2].writes[0].text).toBe(r.json().text)
  })
  it('morte após aceite preserva a entrega e registra o encerramento',async()=>{
    const {data}=prepare()
    const {operationId}=(await call('preview',data)).json()
    expect((await call('confirm',{...data,operationId})).json().state).toBe('sent')
    created.at(-1)!.set('dead')
    expect((await call('status',{from:data.from,operationId})).json().state).toBe('received_closed')
    expect((await call('confirm',{...data,operationId})).json().state).toBe('received_closed')
    expect(created).toHaveLength(3)
  })

  it('orienta outra aba Codex sem substituir e conserva o estado incerto',async()=>{
    const {dest,data}=prepare()
    const tab=createExtraTab(db,p1.id,'codex','Executor',true)
    manager.start(projects.get(p1.id)!,{engine:'codex',tabId:tab.tabId})
    const s=created.at(-1)!
    s.init(U(9))
    const payload={...data,from:'codex',fromTabId:data.toTabId,sourceLocalId:dest.localId,toTabId:tab.tabId,mode:'guide',brief:'Confira os testes'}
    const r=await call('preview',payload)
    expect(r.statusCode,r.body).toBe(200)
    expect(r.json().budget.window.value).toBeNull()
    s.sendFails=true
    const operationId=r.json().operationId
    expect((await call('confirm',{...payload,operationId})).json().state).toBe('uncertain')
    s.sendFails=false
    expect((await call('confirm',{...payload,operationId})).json().state).toBe('uncertain')
    expect((await call('status',{from:'codex',operationId})).json().state).toBe('uncertain')
    expect(s.writes).toHaveLength(0)
    expect(s.stops).toBe(0)
  })
})
