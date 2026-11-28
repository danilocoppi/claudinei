import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createAuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import '../src/engine/index.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')

const waitUntil = (cond: () => boolean, ms = 5000) => new Promise<void>((res, rej) => {
  const t0 = Date.now()
  const i = setInterval(() => {
    if (cond()) { clearInterval(i); res() } else if (Date.now() - t0 > ms) { clearInterval(i); rej(new Error('timeout')) }
  }, 10)
})

let db: Db
let project: Project
let msgs: any[]
let onNeedsOperator: ReturnType<typeof vi.fn>
/** As opções de cada sessão criada, e as sessões, na ordem. */
let criadas: Array<{ opts: SessionOptions; session: ClaudeSession }>
/** Argumentos a mais para o fake (ex.: --init-tardio). */
let fakeExtra: string[]
let mgr: ReturnType<typeof createSessionManager>

const fakeFactory = (opts: SessionOptions) => {
  const session = new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE, ...fakeExtra] })
  criadas.push({ opts, session })
  return session
}

const novoManager = (extra: Partial<Parameters<typeof createSessionManager>[0]> = {}) =>
  createSessionManager({ db, sessionFactory: fakeFactory as never, broadcast: (m) => msgs.push(m), onNeedsOperator, ...extra })

beforeEach(() => {
  db = openDb(':memory:')
  project = createProjectsService(db).create({ name: 'P1', path: mkdtempSync(join(tmpdir(), 'pcm-')) })
  msgs = []
  criadas = []
  fakeExtra = []
  onNeedsOperator = vi.fn()
  mgr = novoManager()
})

afterEach(async () => { await mgr.stopAll() })

const statusesOf = (localId: string) => msgs.filter((m) => m.type === 'session_status' && m.localId === localId)
const startIdle = async (permissionMode: 'default' | 'bypassPermissions' | 'plan' = 'default') => {
  const { localId } = mgr.start(project, { permissionMode })
  await waitUntil(() => mgr.get(localId)?.status === 'idle')
  return localId
}

describe('cartões de permissão no manager', () => {
  it('a pendência chega no session_status e no list(); some quando respondida', async () => {
    const localId = await startIdle()
    mgr.send(localId, 'pede-bash')
    await waitUntil(() => statusesOf(localId).at(-1)?.pendingPermissions?.length === 1)
    expect(statusesOf(localId).at(-1).pendingPermissions[0].requestId).toBe('p-req-1')
    expect(mgr.list().find((s) => s.localId === localId)?.pendingPermissions?.[0]).toMatchObject({ requestId: 'p-req-1', toolName: 'Bash' })
    expect(mgr.get(localId)?.pendingPermissions).toHaveLength(1)

    mgr.answerPermission(localId, 'p-req-1', 'once')
    await waitUntil(() => statusesOf(localId).at(-1)?.status === 'needs_attention')
    expect(statusesOf(localId).at(-1).pendingPermissions).toBeUndefined()
    expect(mgr.get(localId)?.pendingPermissions).toBeUndefined()
  })

  it('sem pendência o campo fica ausente (nunca uma lista vazia)', async () => {
    const localId = await startIdle()
    expect(statusesOf(localId).every((m) => m.pendingPermissions === undefined)).toBe(true)
    expect(mgr.get(localId)?.pendingPermissions).toBeUndefined()
  })

  it('a 1ª pendência acorda a triagem com motivo "permission"', async () => {
    const localId = await startIdle()
    mgr.send(localId, 'pede-dois')
    await waitUntil(() => mgr.get(localId)?.pendingPermissions?.length === 2)
    expect(onNeedsOperator.mock.calls).toEqual([[project.id, 'permission']])
    // Responder um deles deixa outro aberto: não é borda nova.
    mgr.answerPermission(localId, 'p-req-1', 'once')
    await waitUntil(() => mgr.get(localId)?.pendingPermissions?.length === 1)
    expect(onNeedsOperator.mock.calls).toEqual([[project.id, 'permission']])
  })

  it('permissionMode vindo da CLI é gravado no banco e publicado', async () => {
    const localId = await startIdle('plan')
    mgr.send(localId, 'pede-plano')
    await waitUntil(() => mgr.get(localId)?.pendingPermissions?.length === 1)
    mgr.answerPermission(localId, 'p-req-7', 'once')
    await waitUntil(() => (db.prepare('SELECT permission_mode FROM sessions WHERE local_id=?').get(localId) as any).permission_mode === 'default')
    await waitUntil(() => statusesOf(localId).at(-1)?.permissionMode === 'default')
    expect(mgr.get(localId)?.permissionMode).toBe('default')
  })

  it('trocar de bypass para "default" com sessão parada reabre a sessão com --resume e o modo novo', async () => {
    const localId = await startIdle('bypassPermissions')
    const engineSessionId = mgr.get(localId)!.engineSessionId
    expect(engineSessionId).toBeTruthy()
    const info = await mgr.setSessionOptions(localId, { permissionMode: 'default' })
    expect(info.permissionMode).toBe('default')
    expect(criadas).toHaveLength(2)
    expect(criadas[1].opts).toMatchObject({ permissionMode: 'default', resumeSessionId: engineSessionId })
    expect(criadas[0].session.status).toBe('stopped')
    expect(criadas[1].session.spawnedInBypass).toBe(false)
    // O processo novo pede licença: o pedido vira cartão.
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'pede-bash')
    await waitUntil(() => mgr.get(localId)?.pendingPermissions?.length === 1)
  })

  it('sem o init ainda (conversa retomada antes da 1ª mensagem), reabre com o id do banco', async () => {
    fakeExtra = ['--init-tardio']
    const { localId } = mgr.start(project, { permissionMode: 'bypassPermissions' })
    await waitUntil(() => criadas.length === 1 && (criadas[0].session as any).proc)
    db.prepare('UPDATE sessions SET claude_session_id=? WHERE local_id=?').run('conv-antiga', localId)
    expect(criadas[0].session.sessionId).toBeUndefined()
    await mgr.setSessionOptions(localId, { permissionMode: 'default' })
    expect(criadas).toHaveLength(2)
    expect(criadas[1].opts).toMatchObject({ permissionMode: 'default', resumeSessionId: 'conv-antiga' })
  })

  it('trocar de bypass para "default" com tarefa em segundo plano é recusado (session_has_background) e não reabre', async () => {
    const localId = await startIdle('bypassPermissions')
    // Um servidor de dev em background: o turno fecha e o processo segue rodando.
    mgr.send(localId, 'bg-livre')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    expect(mgr.get(localId)?.backgroundTasks).toHaveLength(1)
    await expect(mgr.setSessionOptions(localId, { permissionMode: 'default' })).rejects.toMatchObject({ code: 'session_has_background' })
    expect(criadas).toHaveLength(1)
    // Nada mudou: nem o banco nem o processo.
    expect(mgr.get(localId)?.permissionMode).toBe('bypassPermissions')
    expect(criadas[0].session.status).toBe('needs_attention')
    expect(mgr.get(localId)?.backgroundTasks).toHaveLength(1)
  })

  it('trocar entre modos que perguntam não reabre (set_permission_mode)', async () => {
    const localId = await startIdle('default')
    const spy = vi.spyOn(criadas[0].session, 'setPermissionMode')
    await mgr.setSessionOptions(localId, { permissionMode: 'acceptEdits' })
    expect(criadas).toHaveLength(1)
    expect(spy).toHaveBeenCalledWith('acceptEdits')
    expect(mgr.get(localId)?.permissionMode).toBe('acceptEdits')
  })

  it('o prazo global chega a cada sessão, lido a cada pedido', async () => {
    let min = 2
    await mgr.stopAll()
    mgr = novoManager({ permissionTimeoutMin: () => min })
    const localId = await startIdle()
    mgr.send(localId, 'pede-bash')
    await waitUntil(() => mgr.get(localId)?.pendingPermissions?.length === 1)
    const p = mgr.get(localId)!.pendingPermissions![0]
    expect(p.expiresAt - p.createdAt).toBe(2 * 60_000)
    min = 7
    expect(criadas[0].opts.permissionTimeoutMs?.()).toBe(7 * 60_000)
  })

  it('answerPermission em motor sem cartões → engine_no_permissions', async () => {
    const localId = await startIdle()
    ;(criadas[0].session as any).answerPermission = undefined
    expect(() => mgr.answerPermission(localId, 'p-req-1', 'once')).toThrow(expect.objectContaining({ code: 'engine_no_permissions' }))
  })

  it('answerPermission em sessão parada → session_not_active', () => {
    expect(() => mgr.answerPermission('nao-existe', 'p-req-1', 'once')).toThrow(expect.objectContaining({ code: 'session_not_active' }))
  })
})

describe('prazo global dos cartões (rotas)', () => {
  it('PUT /api/permission-timeout: admin 1..120; 0, 121 e 2.5 → 400; não admin → 403; GET padrão 15', async () => {
    const auth = createAuthService({ db })
    const app = await buildApp({ config: loadConfig({}), db, manager: mgr, auth })
    try {
      auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
      auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [project.id] })
      const cookieOf = async (username: string) => {
        const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'abcd1234' } })
        const c = res.cookies.find((x: any) => x.name === COOKIE_NAME) as any
        return { [COOKIE_NAME]: c.value }
      }
      const root = await cookieOf('root')
      const ana = await cookieOf('ana')
      const put = (cookies: Record<string, string>, minutes: unknown) =>
        app.inject({ method: 'PUT', url: '/api/permission-timeout', cookies, payload: { minutes } })

      expect((await app.inject({ method: 'GET', url: '/api/permission-timeout', cookies: ana })).json()).toEqual({ minutes: 15 })
      expect((await put(root, 30)).json()).toEqual({ minutes: 30 })
      expect((await app.inject({ method: 'GET', url: '/api/permission-timeout', cookies: ana })).json()).toEqual({ minutes: 30 })
      expect((await put(root, 1)).statusCode).toBe(200)
      expect((await put(root, 120)).statusCode).toBe(200)
      for (const minutes of [0, 121, 2.5, -5, '30', null]) {
        expect((await put(root, minutes)).statusCode).toBe(400)
      }
      expect((await put(ana, 20)).statusCode).toBe(403)
      expect((await app.inject({ method: 'GET', url: '/api/permission-timeout', cookies: ana })).json()).toEqual({ minutes: 120 })
      expect((db.prepare(`SELECT value FROM settings WHERE key='permissionTimeoutMinutes'`).get() as any).value).toBe('120')
    } finally {
      await app.close()
    }
  })
})
