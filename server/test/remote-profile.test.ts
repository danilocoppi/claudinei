import { afterEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Fastify from 'fastify'
import { createSettingsService } from '../src/settings.js'
import { openDb } from '../src/db.js'
import { createAuthService } from '../src/auth/index.js'
import { registerRemote } from '../src/remote.js'
import { remoteProfile } from '../src/remote-profile.js'
import { sshArgs } from '../src/remote-tunnel.js'
import { createProjectsService } from '../src/projects.js'
import type { SessionManager } from '../src/claude/manager.js'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn }))
const root = mkdtempSync(join(tmpdir(), 'vps-'))
const path = join(root, 'instance.db')
const db = openDb(path)
const auth = createAuthService({ db })
const app = Fastify()
const settings = createSettingsService(db)
const serviceKey = join(root, 'service-key')
const service = { destination: 'owner@example.org', port: 22, key: serviceKey, reversePort: 19105 }
let id = 2
let isAdmin = true
app.addHook('onRequest', async req => {
  req.authUser = { kind: 'user', username: 'test', id, isAdmin, projectIds: [] }
})
registerRemote(app, auth, {} as SessionManager, createProjectsService(db), 'https://owner.example.org',
  service, root, path, 1, settings)
const post = (payload: object, remoteAddress = '127.0.0.1', route = 'setup') =>
  app.inject({ method: 'POST', url: '/api/remote/' + route, payload, remoteAddress })
const status = async () => (await post({ action: 'status' }, undefined, 'manage')).json()
afterEach(async () => { await app.close(); db.close(); rmSync(root, { recursive: true, force: true }) })

it('keeps locally provisioned keys per admin, preserves managed settings and never starts SSH on setup', async () => {
  expect((await status()).origin).toBeUndefined()
  expect((await post({ action: 'generate' }, '192.0.2.1')).statusCode).toBe(403)
  isAdmin = false
  expect((await post({ action: 'generate' })).statusCode).toBe(403)
  isAdmin = true
  expect((await post({ action: 'get' })).json()).toEqual({})
  expect(existsSync(path + '.remote')).toBe(false)
  const { publicKey } = (await post({ action: 'generate' })).json()
  expect(publicKey).toMatch(/^ssh-ed25519 /)
  expect((await post({ action: 'generate' })).json()).toEqual({ publicKey })
  const profile = { host: 'vps.example.org', port: 2222, origin: 'https://phone.example.org:9443', hostKey: publicKey }
  const save = (patch: object) => post({ action: 'save', profile: { ...profile, ...patch } })
  for (const patch of [{ host: '-F' }, { host: 'u@host' }, { origin: 'http://example.org' }, { port: 0 },
    { origin: 'https://a:b@example.org' }, { key: '/private' }, { hostKey: publicKey + '\n* extra' }])
    expect((await save(patch)).statusCode).toBe(400)
  expect((await save({})).json()).toEqual({ publicKey, profile })
  expect(await status()).toMatchObject({ origin: profile.origin, tunnelAvailable: true, tunnelActive: false })
  const instance = remoteProfile(path, id, settings)
  expect(instance.load().profile).toEqual(profile)
  const cfg = instance.config(profile)
  expect(statSync(cfg.key).mode & 0o077).toBe(0)
  expect(readFileSync(cfg.knownHosts!, 'utf8')).toBe('[vps.example.org]:2222 ' + publicKey + '\n')
  expect(sshArgs(cfg, 12345)).toContain('IdentityAgent=none')
  const { copyFileSync } = await import('node:fs')
  copyFileSync(cfg.key, serviceKey)
  copyFileSync(cfg.key + '.pub', serviceKey + '.pub')
  id = 1
  expect(await status()).toMatchObject({ origin: 'https://owner.example.org', setup: 'local' })
  expect((await post({ action: 'get' })).json()).toMatchObject({ external: true, publicKey,
    profile: { host: 'example.org', port: 22, origin: 'https://owner.example.org' } })
  expect((await save({})).statusCode).toBe(200)
  expect(await status()).toMatchObject({ origin: profile.origin, tunnelAvailable: true, tunnelActive: false })
  expect(settings.get('remote.vps.1')).toContain('phone.example.org')
  const migrated = remoteProfile(path, id, settings, service)
  expect(migrated.load().profile).toEqual(profile)
  expect(migrated.config(profile).key).toBe(serviceKey)
  expect((await post({ action: 'clear' })).statusCode).toBe(200)
  expect((await status()).tunnelAvailable).toBe(false)
  expect(existsSync(serviceKey)).toBe(true)
  id = 3
  expect((await post({ action: 'get' })).json()).toEqual({})
  expect(await status()).toMatchObject({ setup: 'local', tunnelAvailable: false })
  expect((await post({ action: 'start', ids: ['a'], hours: 1, tunnel: true }, undefined, 'manage')).statusCode).toBe(409)
  id = 2
  expect((await post({ action: 'clear' })).json()).toEqual({})
  expect(existsSync(cfg.key)).toBe(false)
  expect((await status()).tunnelAvailable).toBe(false)
  expect(spawn).not.toHaveBeenCalled()
})
