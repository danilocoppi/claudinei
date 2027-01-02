import { agentEnv } from './agent-env.js'
import {boundPhoneRequest} from './phone-deadline.js'
import type { TunnelIssue } from '../../shared/remote.js'
import Fastify, { type FastifyInstance } from 'fastify'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { dirname, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import staticFiles from '@fastify/static'
import { registerSecurityHeaders } from './auth/plugin.js'

export interface TunnelConfig {
  destination: string
  key: string
  port: number
  reversePort: number
  knownHosts?: string
}

export function tunnelOptions(env: Record<string, string | undefined>): TunnelConfig | undefined {
  const destination = env.CLAUDINEI_REMOTE_SSH
  const key = env.CLAUDINEI_REMOTE_KEY
  const port = Number(env.CLAUDINEI_REMOTE_SSH_PORT ?? 22)
  const reversePort = Number(env.CLAUDINEI_REMOTE_VPS_PORT ?? 19105)
  if (!destination || !/^[a-z_][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(destination)
    || !key || !isAbsolute(key) || !Number.isInteger(port) || port < 1 || port > 65535
    || !Number.isInteger(reversePort) || reversePort < 1024 || reversePort > 65535) return
  return { destination, key, port, reversePort }
}

export function sshArgs(config: TunnelConfig, localPort: number) {
  return ['-F', '/dev/null', '-NT', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=6', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
    ...(config.knownHosts ? ['-o', 'UserKnownHostsFile=known_hosts', '-o', 'GlobalKnownHostsFile=/dev/null',
      '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'IdentityAgent=none'] : []),
    '-i', config.key, '-p', String(config.port),
    '-R', '127.0.0.1:' + config.reversePort + ':127.0.0.1:' + localPort, config.destination]
}

// Separate route table. No generic proxy, login cookies or access to the main app.
export async function phoneGateway(origin: string, webDist: string, register: (app: FastifyInstance) => void,deadlineMs=10000) {
  const app = Fastify({ logger: false, forceCloseConnections: true, // O prazo é por inatividade. Uma foto que continua chegando pode ultrapassar dois minutos.
    requestTimeout: 0, connectionTimeout: deadlineMs })
  app.server.headersTimeout=deadlineMs
  registerSecurityHeaders(app, true)
  const host = new URL(origin).host
  app.addHook('onRequest', async (req, reply) => {
    boundPhoneRequest(req.raw,deadlineMs)
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin))
      return reply.code(403).send({})
  })
  await app.register(staticFiles, { root: webDist, serve: false })
  app.get('/remote', async (_, reply) => reply.header('Cache-Control', 'no-store').sendFile('index.html'))
  app.get<{ Params: { file: string } }>('/assets/:file', async (req, reply) => {
    const { file } = req.params
    if (!/^[\w.-]+\.(js|css|woff2?)$/.test(file)) return reply.code(404).send({})
    return reply.sendFile('assets/' + file)
  })
  register(app)
  return app
}

export class TunnelFailure extends Error {
  constructor(readonly issue: TunnelIssue) { super(issue) }
}

// No SSH, redirects, credentials or pairing secrets. A stopped reverse proxy
// commonly responds with 502/503 until the user explicitly starts the tunnel.
export async function checkHttps(origin: string, signal: AbortSignal, nonce?: string): Promise<TunnelIssue | undefined> {
  try {
    const response = await fetch(origin + '/remote/check', { redirect: 'manual', signal })
    if (nonce && response.ok && response.body) {
      const reader = response.body.getReader()
      let text = ''
      try {
        while (text.length <= nonce.length) {
          const part = await reader.read()
          if (part.done) return text === nonce ? undefined : 'proxyFailed'
          if (part.value.length > nonce.length - text.length) break
          text += Buffer.from(part.value).toString()
        }
      } finally { await reader.cancel() }
      return 'proxyFailed'
    }
    await response.body?.cancel()
    if (!nonce && [502, 503, 504].includes(response.status)) return
    return 'proxyFailed'
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code ?? ''
    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return 'dnsFailed'
    if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return 'tlsFailed'
    return 'httpsFailed'
  }
}

export interface Tunnel { ready: Promise<void>; close: () => void }

export function openTunnel(config: TunnelConfig, origin: string, webDist: string,
  register: (app: FastifyInstance) => void, onLost: () => void): Tunnel {
  let closed = false
  let gateway: FastifyInstance | undefined
  let ssh: ReturnType<typeof spawn> | undefined
  const cancel = new AbortController()
  function close() {
    if (closed) return
    closed = true
    cancel.abort()
    ssh?.kill()
    void gateway?.close()
  }
  function lost() {
    if (closed) return
    close()
    onLost()
  }
  async function start() {
    const nonce = randomBytes(24).toString('hex')
    const server = await phoneGateway(origin, webDist, app => {
      app.get('/remote/check', async (_, reply) => reply.header('Cache-Control', 'no-store').send(nonce))
      register(app)
    })
    if (closed) { await server.close(); throw Error('cancelled') }
    gateway = server
    const address = await server.listen({ host: '127.0.0.1', port: 0 })
    if (closed) throw Error('cancelled')
    const args = sshArgs(config, Number(new URL(address).port))
    ssh = spawn('/usr/bin/setpriv', ['--pdeathsig', 'TERM', '/usr/bin/ssh', ...args], { env: agentEnv(), stdio: 'ignore', cwd: config.knownHosts ? dirname(config.knownHosts) : undefined })
    ssh.once('error', lost)
    ssh.once('exit', lost)
    // Confirm the public hostname, certificate and proxy reach this exact listener.
    let issue: TunnelIssue = 'httpsFailed'
    const deadline = Date.now() + 10500
    while (!closed && Date.now() < deadline) {
      await delay(350, undefined, { signal: cancel.signal })
      const failure = await checkHttps(origin, AbortSignal.any([cancel.signal, AbortSignal.timeout(3000)]), nonce)
      if (!failure && !closed) return
      if (failure) issue = failure
    }
    throw new TunnelFailure(issue)
  }
  return { ready: start().catch(err => {
    close()
    throw err instanceof TunnelFailure ? err : new TunnelFailure('sshFailed')
  }), close }
}
