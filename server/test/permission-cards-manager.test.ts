import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
import { encodeCwd } from '../src/history.js'
import type { ForkSource } from '../src/branch/fork-source.js'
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

// O revive e a reabertura conferem que a conversa existe no disco antes do
// --resume: cada teste tem o próprio CLAUDE_CONFIG_DIR, vazio até o `transcript`.
let cfgDir: string
let prevCfg: string | undefined
const transcript = (id: string) => {
  const dir = join(cfgDir, 'projects', encodeCwd(project.path))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.jsonl`), '{"type":"user"}\n')
}

beforeEach(() => {
  prevCfg = process.env.CLAUDE_CONFIG_DIR
  cfgDir = mkdtempSync(join(tmpdir(), 'pcm-cfg-'))
  process.env.CLAUDE_CONFIG_DIR = cfgDir
  db = openDb(':memory:')
  project = createProjectsService(db).create({ name: 'P1', path: mkdtempSync(join(tmpdir(), 'pcm-')) })
  msgs = []
  criadas = []
  fakeExtra = []
  onNeedsOperator = vi.fn()
  mgr = novoManager()
})

afterEach(async () => {
  await mgr.stopAll()
  if (prevCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prevCfg
})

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
    transcript(engineSessionId!)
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
    transcript('conv-antiga')
    expect(criadas[0].session.sessionId).toBeUndefined()
    await mgr.setSessionOptions(localId, { permissionMode: 'default' })
    expect(criadas).toHaveLength(2)
    expect(criadas[1].opts).toMatchObject({ permissionMode: 'default', resumeSessionId: 'conv-antiga' })
  })

  it('sessão de "continuar" antes do init reabre continuando, não em branco', async () => {
    fakeExtra = ['--init-tardio']
    const { localId } = mgr.start(project, { permissionMode: 'bypassPermissions', continueLatest: true })
    await waitUntil(() => criadas.length === 1 && (criadas[0].session as any).proc)
    await mgr.setSessionOptions(localId, { permissionMode: 'default' })
    expect(criadas).toHaveLength(2)
    expect(criadas[1].opts).toMatchObject({ permissionMode: 'default', continueLatest: true })
    expect(criadas[1].opts.resumeSessionId).toBeUndefined()
  })

  it('ramo antes do 1º turno reabre copiando de novo da origem, sem --resume do id que ainda não existe', async () => {
    const SRC: ForkSource = {
      engine: 'claude', sourceId: '11111111-1111-4111-8111-111111111111', cut: 'aaaaaaaa-0000-4000-8000-000000000003',
      cutAt: '2026-11-20T10:00:00.000Z', previewBefore: 1234, sessionId: '22222222-2222-4222-8222-222222222222',
    }
    const { localId } = mgr.start(project, { permissionMode: 'bypassPermissions', forkSource: SRC })
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    await mgr.setSessionOptions(localId, { permissionMode: 'default' })
    expect(criadas).toHaveLength(2)
    expect(criadas[1].opts).toMatchObject({
      permissionMode: 'default', sessionId: SRC.sessionId, forkFrom: { sourceId: SRC.sourceId, cut: SRC.cut },
    })
    expect(criadas[1].opts.resumeSessionId).toBeUndefined()
    expect(criadas[1].opts.continueLatest).toBeFalsy()
  })

  it('duas trocas de modo ao mesmo tempo: a 2ª é recusada e não sobra processo órfão', async () => {
    const localId = await startIdle('bypassPermissions')
    transcript(mgr.get(localId)!.engineSessionId!)
    // Sem await: a 2ª chega enquanto o processo antigo ainda está parando.
    const a = mgr.setSessionOptions(localId, { permissionMode: 'default' })
    const b = mgr.setSessionOptions(localId, { permissionMode: 'acceptEdits' })
    await expect(b).rejects.toMatchObject({ code: 'session_busy' })
    await a
    expect(criadas).toHaveLength(2)
    expect(mgr.get(localId)?.permissionMode).toBe('default')
    expect(mgr.liveSession(localId)).toBe(criadas[1].session)
    // Nenhum processo fora do mapa: o stopAll alcança todos.
    await mgr.stopAll()
    expect(criadas.every((c) => c.session.status === 'stopped')).toBe(true)
  })

  it('relaunch no meio de uma reabertura também é recusado', async () => {
    const localId = await startIdle('bypassPermissions')
    const a = mgr.setSessionOptions(localId, { permissionMode: 'default' })
    await expect(mgr.relaunch(localId, { resumeSessionId: null })).rejects.toMatchObject({ code: 'session_busy' })
    await a
    expect(criadas).toHaveLength(2)
  })

  // Revisão final do ramo: a volta da conversa segura o id novo até o 1º result;
  // o banco ainda tem o id de antes da volta, e reabrir por ele desfaria a volta.
  it('trocar de bypass para "default" logo depois de voltar a conversa → rewind_pending, sem reabrir', async () => {
    const localId = await startIdle('bypassPermissions')
    const antigo = mgr.get(localId)!.engineSessionId!
    transcript(antigo)
    await mgr.relaunch(localId, { resumeSessionId: antigo, holdEngineId: true })
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    expect(mgr.rewindPending(localId)).toBe(true)
    expect(criadas).toHaveLength(2)
    await expect(mgr.setSessionOptions(localId, { permissionMode: 'default' })).rejects.toMatchObject({ code: 'rewind_pending' })
    expect(criadas).toHaveLength(2)
    expect((db.prepare('SELECT permission_mode FROM sessions WHERE local_id=?').get(localId) as any).permission_mode).toBe('bypassPermissions')
    // Só a reabertura é recusada: o effort (que o /effort manda logo em seguida) continua valendo.
    await mgr.setSessionOptions(localId, { effort: 'high' })
    expect((db.prepare('SELECT effort FROM sessions WHERE local_id=?').get(localId) as any).effort).toBe('high')
  })

  it('mensagem durante a reabertura → session_busy, e nada vai ao processo que está saindo', async () => {
    const localId = await startIdle('bypassPermissions')
    transcript(mgr.get(localId)!.engineSessionId!)
    const velho = criadas[0].session
    const spy = vi.spyOn(velho, 'send')
    const a = mgr.setSessionOptions(localId, { permissionMode: 'default' })
    expect(() => mgr.send(localId, 'oi')).toThrow(expect.objectContaining({ code: 'session_busy' }))
    expect(() => mgr.send(localId, '/compact')).toThrow(expect.objectContaining({ code: 'session_busy' }))
    expect(() => mgr.sendAsClaudinei(localId, 'retomando')).toThrow(expect.objectContaining({ code: 'session_busy' }))
    await expect(mgr.sendAndWait(localId, 'agendado', { wait: false })).rejects.toMatchObject({ code: 'session_busy' })
    expect(spy).not.toHaveBeenCalled()
    await a
    // Depois da reabertura, a mensagem vai ao processo novo.
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    expect(spy).not.toHaveBeenCalled()
  })

  it('abrir no terminal durante a reabertura → session_busy', async () => {
    const localId = await startIdle('bypassPermissions')
    transcript(mgr.get(localId)!.engineSessionId!)
    const a = mgr.setSessionOptions(localId, { permissionMode: 'default' })
    await expect(mgr.openInTerminal(localId)).rejects.toMatchObject({ code: 'session_busy' })
    await a
    expect(mgr.liveSession(localId)).toBe(criadas[1].session)
  })

  it('projeto apagado: a troca que reabriria é recusada antes de gravar o modo', async () => {
    const localId = await startIdle('bypassPermissions')
    db.pragma('foreign_keys = OFF')
    db.prepare('DELETE FROM projects WHERE id=?').run(project.id)
    await expect(mgr.setSessionOptions(localId, { permissionMode: 'default' })).rejects.toMatchObject({ code: 'session_project_gone' })
    expect((db.prepare('SELECT permission_mode FROM sessions WHERE local_id=?').get(localId) as any).permission_mode).toBe('bypassPermissions')
    expect(criadas).toHaveLength(1)
  })

  it('modo desconhecido vindo da CLI é ignorado: nem banco, nem engrenagem', async () => {
    const localId = await startIdle('default')
    mgr.send(localId, 'muda-modo:inventado')
    await waitUntil(() => statusesOf(localId).at(-1)?.status === 'needs_attention')
    expect((db.prepare('SELECT permission_mode FROM sessions WHERE local_id=?').get(localId) as any).permission_mode).toBe('default')
    expect(msgs.some((m) => m.permissionMode === 'inventado')).toBe(false)
    expect(criadas[0].opts.permissionMode).toBe('default')
    // Um modo conhecido continua valendo.
    mgr.send(localId, 'muda-modo:acceptEdits')
    await waitUntil(() => (db.prepare('SELECT permission_mode FROM sessions WHERE local_id=?').get(localId) as any).permission_mode === 'acceptEdits')
  })

  it('trocar de bypass para "default" com tarefa em segundo plano é recusado (session_has_background) e não reabre', async () => {
    const localId = await startIdle('bypassPermissions')
    // Um servidor de dev em background: o turno fecha e o processo segue rodando.
    mgr.send(localId, 'bg-livre')
    await waitUntil(() => mgr.get(localId)?.status === 'needs_attention')
    expect(mgr.get(localId)?.backgroundTasks).toHaveLength(1)
    expect(statusesOf(localId).at(-1).backgroundOnly).toBe(true)
    expect(mgr.list().find(s => s.localId === localId)?.backgroundOnly).toBe(true)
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

  // O front tira o cartão velho pelo status: sem republicar, um pedido já
  // respondido em outra aba (ou vencido) ficava na tela até o próximo status.
  it('answerPermission de pedido que não está pendente: erro, e o status atual é republicado', async () => {
    const localId = await startIdle()
    mgr.send(localId, 'pede-bash')
    await waitUntil(() => mgr.get(localId)?.pendingPermissions?.length === 1)
    mgr.answerPermission(localId, 'p-req-1', 'once')
    await waitUntil(() => statusesOf(localId).at(-1)?.status === 'needs_attention')
    const antes = statusesOf(localId).length
    expect(() => mgr.answerPermission(localId, 'p-req-1', 'once')).toThrow(/não está pendente/)
    expect(statusesOf(localId)).toHaveLength(antes + 1)
    expect(statusesOf(localId).at(-1)).toMatchObject({ status: 'needs_attention', pendingPermissions: undefined })
    expect(() => mgr.answerPermission(localId, 'p-req-1', 'once')).toThrow(expect.objectContaining({ code: 'permission_not_pending' }))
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
