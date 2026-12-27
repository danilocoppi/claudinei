import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createSettingsService } from '../src/settings.js'
import { createAuthService } from '../src/auth/index.js'
import { createProjectsService } from '../src/projects.js'
import { registerRemote } from '../src/remote.js'
import type { SessionManager } from '../src/claude/manager.js'
import { audioBlockBytes } from '../../shared/remote.js'
import { withDictation } from '../../shared/speech.js'

const { openTunnel } = vi.hoisted(() => ({ openTunnel: vi.fn() }))
vi.mock('../src/remote-tunnel.js', async original => ({ ...await original<typeof import('../src/remote-tunnel.js')>(), openTunnel }))
const session = (sessionId: string) => Object.assign(new EventEmitter(), { sessionId, status: 'idle' })
const live = new Map<string, ReturnType<typeof session>>()
let app: FastifyInstance, phone: FastifyInstance, db: Db, dir: string, projectId: number
let shuttingDown = false, thread = 'original'
const revive = vi.fn((id: string, conversation: string) => live.set(id, session(conversation)))
const send = vi.fn()
const interrupt = vi.fn(), answerPermission = vi.fn(), answerQuestion = vi.fn(), dismissQuestion = vi.fn(), setSessionOptions = vi.fn()
const manager = {
  liveSession: (id: string) => live.get(id), isShuttingDown: () => shuttingDown,
  get: (id: string) => ({ projectId, engine: 'codex', engineSessionId: id === 'a' ? thread : 'second' }),
  revive, send, interrupt, answerPermission, answerQuestion, dismissQuestion, setSessionOptions, turnStartedAt: () => 101,
} as unknown as SessionManager
const transcribe = vi.fn(async (file: string) => {
  expect(readFileSync(file).length).toBe(64044)
  return 'voz do celular'
})
const manage = (action: string, extras = {}) => app.inject({ method: 'POST', url: '/api/remote/manage',
  payload: { action, hours: 48, ids: ['a', 'b'], ...extras } })
const post = (token: string, body: object, server = phone) => server.inject({
  method: 'POST', url: '/api/remote/phone', headers: { 'x-remote-token': token }, payload: { id: 'a', ...body },
})
const read = { action: 'read', revision: -1 }
async function pair(tunnel = false) {
  const { invite } = (await manage('start', { tunnel })).json()
  const result = await post(invite, { action: 'pair' })
  expect(result.statusCode).toBe(200)
  return result.json().token as string
}
async function boot(first = false, origin = 'https://phone.example.org') {
  if (!first) {
    shuttingDown = true
    for (const s of live.values()) { s.status = 'stopped'; s.emit('status') }
    await app.close()
    db.close()
    live.clear()
  }
  shuttingDown = false
  const path = join(dir, 'test.db')
  db = openDb(path)
  const auth = createAuthService({ db })
  const projects = createProjectsService(db)
  if (first) {
    auth.users.create({ username: 'admin', password: 'test-password', isAdmin: true })
    projectId = projects.create({ name: 'test', path: join(dir, 'project') }).id
    live.set('a', session(thread))
    live.set('b', session('second'))
  }
  app = phone = Fastify()
  app.addHook('onRequest', async req => {
    req.authUser = { kind: 'user', username: 'admin', id: 1, isAdmin: true, projectIds: [] }
  })
  registerRemote(app, auth, manager, projects, origin, {
    destination: 'phone@example.org', key: '/tmp/key', port: 22, reversePort: 19105,
  }, dir, path, 1, createSettingsService(db), { uploadsDir: join(dir, 'uploads'), speech: { installed: () => true, transcribe } })
  await app.ready()
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'phone-'))
  mkdirSync(join(dir, 'project'))
  openTunnel.mockImplementation((_conf, _origin, _dir, register) => {
    const gateway = phone = Fastify()
    register(gateway)
    return { ready: Promise.resolve(), close: () => void gateway.close() }
  })
  thread = 'original'
  await boot(true)
})
afterEach(async () => {
  await app.close()
  db.close()
  live.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('confere o terminal e o turno antes de compactar ou interromper', async () => {
  const token = await pair(true)
  const s = Object.assign(live.get('a')!, { compact: vi.fn() })
  expect((await post(token, read)).json().controls.canCompact).toBe(true)
  expect((await post(token, { action: 'compact', id: 'c' })).statusCode).toBe(403)
  s.status = 'working'
  expect((await post(token, { action: 'compact' })).statusCode).toBe(409)
  expect((await post(token, { action: 'interrupt', turn: 100 })).statusCode).toBe(409)
  expect(interrupt).not.toHaveBeenCalled()
  expect((await post(token, { action: 'interrupt', turn: 101 })).statusCode).toBe(200)
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('a')
  s.status = 'needs_attention'
  expect((await post(token, { action: 'compact' })).statusCode).toBe(200)
  expect(send).toHaveBeenCalledExactlyOnceWith('a', '/compact', { echo: true })
  await manage('remove', { id: 'a' })
  expect((await post(token, { action: 'interrupt', turn: 101 })).statusCode).toBe(403)
  expect((await post(token, { action: 'compact' })).statusCode).toBe(403)
})

it('revalida a pergunta e restringe as opções ao catálogo do terminal', async () => {
  const token = await pair()
  const s = Object.assign(live.get('a')!, { compact: vi.fn() })
  const controls = (await post(token, read)).json().controls
  expect((await post(token, { action: 'model', model: '--fake' })).statusCode).toBe(409)
  expect((await post(token, { action: 'effort', effort: 'fake' })).statusCode).toBe(409)
  expect((await post(token, { action: 'cap', cap: 5000 })).statusCode).toBe(400)
  expect(setSessionOptions).not.toHaveBeenCalled()
  expect((await post(token, { action: 'model', model: controls.models[0].id })).statusCode).toBe(200)
  expect((await post(token, { action: 'cap', cap: 64000 })).statusCode).toBe(200)
  expect(setSessionOptions).toHaveBeenCalledWith('a', { contextCap: 64000 })
  Object.assign(s, { pendingQuestion: { toolUseId: 'q', questions: [
    { header: 'UI', question: 'Tema?', multiSelect: false, options: [{ label: 'Azul', description: '' }] },
  ] } })
  expect((await post(token, { action: 'compact' })).statusCode).toBe(409)
  expect((await post(token, { action: 'question', toolUseId: 'old' })).statusCode).toBe(409)
  expect(dismissQuestion).not.toHaveBeenCalled()
  const answers = { 'Tema?': 'Azul' }
  expect((await post(token, { action: 'question', toolUseId: 'q', answers })).statusCode).toBe(200)
  expect(answerQuestion).toHaveBeenCalledExactlyOnceWith('a', answers)
})

it('exige autorização explícita no pareamento antes de compartilhar o pedido e aceitar uma decisão única', async () => {
  const pendingPermissions = [{ requestId: 'p', toolName: 'Bash', input: { command: 'echo teste' }, expiresAt: Date.now() + 60000 }]
  const decision = { action: 'permission', requestId: 'p', decision: 'once' }
  const initial = await pair()
  Object.assign(live.get('a')!, { pendingPermissions })
  expect((await post(initial, read)).body).not.toContain('echo teste')
  expect((await post(initial, decision)).statusCode).toBe(403)
  const { invite } = (await manage('start', { decisions: true })).json()
  const { token } = (await post(invite, { action: 'pair' })).json()
  await boot()
  Object.assign(live.get('a')!, { pendingPermissions })
  expect((await post(token, read)).json().controls.permission.input).toContain('echo teste')
  expect((await post(token, { ...decision, decision: 'always' })).statusCode).toBe(400)
  expect((await post(token, { ...decision, requestId: 'stale' })).statusCode).toBe(409)
  expect((await post(token, decision)).statusCode).toBe(200)
  expect(answerPermission).toHaveBeenCalledExactlyOnceWith('a', 'p', 'once')
  pendingPermissions[0].input.command = 'x'.repeat(17000)
  expect((await post(token, decision)).statusCode).toBe(409)
})

it('restores the paired tunnel, not a removed chat, with the same absolute expiry and verifier', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000)
  const token = await pair(true)
  expect((await post(token, read, app)).statusCode).toBe(401)
  expect((await post(token, read)).json().expires).toBe(Date.now() + 48 * 3600000)
  const expiry = (await manage('extend', { hours: 168 })).json().expires
  expect(expiry).toBe(Date.now() + 168 * 3600000)
  await manage('remove', { id: 'b' })
  expect(createSettingsService(db).get('remote.paired.1')).not.toContain(token)
  clock.mockReturnValue(Date.now() + 900000)
  await boot()
  expect(openTunnel).toHaveBeenCalledTimes(2)
  expect(revive).toHaveBeenCalledExactlyOnceWith('a', 'original')
  expect((await post(token, read)).json()).toMatchObject({ expires: expiry, targets: [{ localId: 'a' }] })
  expect((await post(token, { action: 'send', text: 'olá', dictated: true })).statusCode).toBe(200)
  expect(send).toHaveBeenCalledWith('a', withDictation('olá', true), { echo: true })
  await manage('stop')
  await boot()
  expect(openTunnel).toHaveBeenCalledTimes(2)
  expect((await post(token, read)).statusCode).toBe(401)
})
it.each(['invite', 'expired', 'revoked', 'changed', 'origin'])('does not launch SSH for %s', async reason => {
  if (reason === 'invite') await manage('start', { tunnel: true })
  else await pair(true)
  await manage('remove', { id: 'b' })
  if (reason === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 49 * 3600000)
  if (reason === 'revoked') createAuthService({ db }).users.revokeAll()
  if (reason === 'changed') thread = 'different'
  await boot(false, reason === 'origin' ? 'https://changed.example.org' : undefined)
  expect(openTunnel).toHaveBeenCalledOnce()
  expect(revive).not.toHaveBeenCalled()
  expect((await manage('status')).json().targets).toEqual([])
})
it('restores direct access without SSH and forgets a phone that leaves', async () => {
  const token = await pair()
  await boot()
  expect((await post(token, read)).statusCode).toBe(200)
  await post(token, { action: 'leave' })
  await boot()
  expect((await post(token, read)).statusCode).toBe(401)
  expect(openTunnel).not.toHaveBeenCalled()
})
it('serves only files cited in that assistant transcript inside the project', async () => {
  const token = await pair()
  const file = (path: string, id = 'a') => post(token, { action: 'file', path, id })
  writeFileSync(join(dir, 'project', 'a b.md'), 'Olá')
  writeFileSync(join(dir, 'project', '.env'), 'secret')
  writeFileSync(join(dir, 'outside.txt'), 'outside')
  symlinkSync(join(dir, 'outside.txt'), join(dir, 'project', 'symlink.txt'))
  live.get('a')!.emit('operatorText', '[meu](a%20b.md)')
  expect((await file('a b.md')).statusCode).toBe(404)
  live.get('a')!.emit('event', { kind: 'assistant', message: { content:
    '[abrir](a%20b.md) [privado](.env) [fora](../outside.txt) [atalho](symlink.txt)' } })
  expect((await file('a b.md')).body).toBe('Olá')
  for (const name of ['.env', '../outside.txt', 'symlink.txt']) expect((await file(name)).statusCode).toBe(404)
  expect((await file('a b.md', 'b')).statusCode).toBe(404)
  expect((await file('a b.md', 'c')).statusCode).toBe(403)
})
it('transcribes ordered PCM chunks under the existing proxy limit and deletes the WAV', async () => {
  const token = await pair()
  const recording = randomUUID()
  const wav = Buffer.alloc(64044)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  const upload = (index: number, id = 'a') => post(token, { action: 'voice', id, recording, index, final: index === 1,
    data: wav.subarray(index * audioBlockBytes, (index + 1) * audioBlockBytes).toString('base64') })
  expect((await upload(0, 'c')).statusCode).toBe(403)
  expect((await upload(1)).statusCode).toBe(409)
  expect((await upload(0)).statusCode).toBe(200)
  expect((await upload(1)).statusCode).toBe(200)
  await vi.waitFor(async () => expect((await post(token, { action: 'voiceResult', recording })).json().text).toBe('voz do celular'))
  expect(transcribe).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(readdirSync(join(dir, 'uploads'))).toEqual([])
})

it.each(['codex', 'claude'] as const)('restarts the session manager, reopens the original conversation and accepts a new phone turn (%s)', async engine => {
  const { createSessionManager } = await import('../src/claude/manager.js')
  const { ClaudeSession } = await import('../src/claude/session.js')
  const { fileURLToPath } = await import('node:url')
  const fake = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
  const sessions: Array<string | undefined> = []
  const startManager = () => createSessionManager({
    db, broadcast: () => {},
    sessionFactory(opts) {
      sessions.push(opts.resumeSessionId)
      return new ClaudeSession({ ...opts, permissionMode: 'default', claudeBin: process.execPath, extraArgsOverride: [fake] })
    },
  })
  const projects = createProjectsService(db)
  const project = projects.get(projectId)!
  let real = startManager()
  const bind = async () => {
    app = phone = Fastify()
    app.addHook('onRequest', async req => {
      req.authUser = { kind: 'user', username: 'admin', id: 1, isAdmin: true, projectIds: [] }
    })
    registerRemote(app, createAuthService({ db }), real, projects, undefined, undefined, dir, join(dir, 'test.db'), 1, createSettingsService(db))
    await app.ready()
  }
  await app.close()
  try {
    await bind()
    if (engine === 'claude') {
      createSettingsService(db).set('autoCompactPct', '60')
      vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
      const folder = join(dir, 'projects', project.path.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'fake-session-0001.jsonl'), '{"type":"user"}\n')
    }
    const { localId } = real.start(project, { engine })
    await vi.waitFor(() => expect(real.get(localId)?.status).toBe('idle'))
    const { invite } = (await manage('start', { ids: [localId], hours: 24 })).json()
    const { token } = (await post(invite, { action: 'pair' })).json()
    real.beginShutdown()
    await real.stopAll()
    await app.close()
    real = startManager()
    await bind()
    await vi.waitFor(() => expect(real.get(localId)?.status).toBe('idle'))
    expect(sessions).toEqual([undefined, 'fake-session-0001'])
    if (engine === 'claude') {
      expect((await post(token, { action: 'send', id: localId, text: 'context-overflow-success' })).statusCode).toBe(200)
      await vi.waitFor(async () => {
        const state = (await post(token, { ...read, id: localId })).json()
        expect(state.controls).toMatchObject({ ready: true, canCompact: true,
          context: { auto: 60, full: false, compacting: false, result: 'done' } })
        expect(state.lines).toContainEqual({ role: 'assistant', text: 'Prompt is too long' })
        expect(JSON.stringify(state.lines)).not.toContain('resumo da conversa')
      })
      // A proteção contra o toque duplo vale também logo após a recuperação.
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    expect((await post(token, { action: 'send', id: localId, text: 'nova mensagem' })).statusCode).toBe(200)
    await vi.waitFor(async () => {
      const lines = (await post(token, { ...read, id: localId })).json().lines
      expect(lines).toContainEqual(expect.objectContaining({ role: 'assistant', text: expect.stringContaining('nova mensagem') }))
    })
  } finally {
    vi.unstubAllEnvs()
    real.beginShutdown()
    await real.stopAll()
  }
})
