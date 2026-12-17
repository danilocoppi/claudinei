import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { openDb } from '../src/db.js'
import { createAuthService } from '../src/auth/index.js'
import { createProjectsService } from '../src/projects.js'
import { registerRemote } from '../src/remote.js'
import { tunnelOptions, sshArgs } from '../src/remote-tunnel.js'
import type { SessionManager } from '../src/claude/manager.js'
import { request } from 'node:http'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn,
}))
const config = tunnelOptions({ CLAUDINEI_REMOTE_SSH: 'phone@vps.example.org', CLAUDINEI_REMOTE_KEY: '/tmp/test-key' })!
const root = mkdtempSync(join(tmpdir(), 'remote-test-'))
const origin = 'https://phone.example.org:8443'
let port: number
const ssh = Object.assign(new EventEmitter(), { kill: vi.fn() })
const app = Fastify()
const db = openDb(':memory:')
const auth = createAuthService({ db })
const owner = auth.users.create({ username: 'admin', isAdmin: true, password: 'test-password' })
const project = createProjectsService(db).create({ name: 'test', path: root })
const session = Object.assign(new EventEmitter(), { status: 'idle' })
const manager = { liveSession: () => session, get: () => ({ projectId: project.id, engine: 'codex' }) } as unknown as SessionManager
app.addHook('onRequest', async req => {
  req.authUser = { kind: 'user', id: owner.id, username: owner.username, isAdmin: true, projectIds: [] }
})
const manage = (action: string, tunnel = false) => app.inject({ method: 'POST', url: '/api/remote/manage',
  payload: { action, ids: ['a'], hours: 1, tunnel } })

function viaProxy(path: string, key?: string, action?: string, host = 'phone.example.org:8443') {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method: key ? 'POST' : 'GET',
      headers: { host, origin, ...(key ? { 'x-remote-token': key, 'content-type': 'application/json' } : {}) } }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode!, text }))
    })
    req.on('error', reject)
    req.end(key ? JSON.stringify({ action }) : undefined)
  })
}
afterEach(async () => {
  vi.unstubAllGlobals()
  await app.close()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it('only opens on manual request, limits gateway routes and closes on loss, revocation and shutdown', async () => {
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'index.html'), 'phone')
  writeFileSync(join(root, 'assets', 'index-1.js'), 'asset')
  spawn.mockImplementation((bin, args) => {
    expect(bin).toBe('/usr/bin/setpriv')
    port = Number(args.at(-2).split(':').pop())
    expect(args).toEqual(['--pdeathsig','TERM','/usr/bin/ssh', ...sshArgs(config, port)])
    expect(args).toContain('127.0.0.1:19105:127.0.0.1:' + port)
    return ssh
  })
  vi.stubGlobal('fetch', async (url: string) => {
    expect(url).toBe(origin + '/remote/check')
    return new Response((await viaProxy('/remote/check')).text)
  })
  registerRemote(app, auth, manager, createProjectsService(db), origin, config, root)
  await app.ready()
  expect((await manage('status')).json().tunnelAvailable).toBe(true)
  await manage('start')
  await manage('stop')
  expect(spawn).not.toHaveBeenCalled()
  const grant = (await manage('start', true)).json()
  expect(grant.tunnelActive).toBe(true)
  expect((await manage('start', true)).statusCode).toBe(409)
  expect((await viaProxy('/remote')).text).toBe('phone')
  expect((await viaProxy('/assets/index-1.js')).text).toBe('asset')
  expect((await viaProxy('/remote', undefined, undefined, 'other.test')).status).toBe(403)
  for (const path of ['/api/projects','/api/remote/manage','/ws','/','/api/files','/assets/..%2Findex.html']) {
    expect((await viaProxy(path)).status).toBe(404)
  }
  const url = '/api/remote/phone'
  expect((await app.inject({ method: 'POST', url, headers: { 'x-remote-token': grant.invite }, payload: { action: 'pair' } })).statusCode).toBe(401)
  const token = JSON.parse((await viaProxy(url, grant.invite, 'pair')).text).token
  expect(token).toHaveLength(43)
  expect((await viaProxy(url, token, 'leave')).status).toBe(200)
  expect(ssh.kill).toHaveBeenCalledTimes(1)
  await manage('start', true)
  ssh.emit('exit', 1)
  expect((await manage('status')).json().targets).toEqual([])
  expect(spawn).toHaveBeenCalledTimes(2)
  spawn.mockImplementationOnce(() => { queueMicrotask(() => ssh.emit('error', Error('ssh failed'))); return ssh })
  expect((await manage('start', true)).statusCode).toBe(502)
  expect((await manage('status')).json().targets).toEqual([])
  await manage('start', true)
  await manage('stop')
  expect(ssh.kill).toHaveBeenCalledTimes(4)
  await manage('start', true)
  await app.close()
  expect(ssh.kill).toHaveBeenCalledTimes(5)
  expect(session.listenerCount('event')).toBe(0)
})
