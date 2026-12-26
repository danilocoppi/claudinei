import { splitDictation } from '../../shared/speech.js'
import type { SettingsService } from './settings.js'
import { isTrustedLocal } from './auth/plugin.js'
import { remoteProfile, setupRequest } from './remote-profile.js'
import { checkHttps, TunnelFailure, openTunnel, type Tunnel, type TunnelConfig } from './remote-tunnel.js'
import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { RemoteLine, RemoteTarget } from '../../shared/remote.js'
import type { AuthService } from './auth/index.js'
import type { SessionManager } from './claude/manager.js'
import { getEngine, type EngineSession, type AgentEvent } from './engine/index.js'
import { readPage } from './history-page.js'
import type { ProjectsService } from './projects.js'

const secret = () => randomBytes(32).toString('base64url')
const active = (session: EngineSession) => ['starting', 'idle', 'working', 'needs_attention'].includes(session.status)

// Only the visible text, never raw frames, tool input/output or thinking.
function transcript(session: EngineSession, engine: string, path: string) {
  let lines: RemoteLine[] = []
  let partial = ''
  let revision = 0
  let closed = false
  function append(event: AgentEvent) {
    const raw = 'raw' in event ? event.raw as Record<string, unknown> | null : null
    if (raw?.parent_tool_use_id || raw?.isMeta || raw?.isSynthetic || raw?.isCompactSummary) return
    if (event.kind === 'user' && event.fromEngine) return
    if (event.kind === 'stream' && typeof event.text === 'string') {
      partial = (partial + event.text).slice(-16000)
      revision++
      return
    }
    if (event.kind === 'result' && partial) {
      lines.push({ role: 'assistant', text: partial })
      if (lines.length > 60) lines.shift()
      partial = ''
      revision++
    }
    if (event.kind !== 'user' && event.kind !== 'assistant') return
    const content = event.message?.content
    const rawText = typeof content === 'string' ? content : Array.isArray(content)
      ? content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n') : ''
    const text = event.kind === 'user' ? splitDictation(rawText).text : rawText
    if (!text.trim() || /^\s*(?:<system-reminder>|<local-command-|<task-notification>|\[Claudinei:)/.test(text)) return
    if (event.kind === 'assistant') partial = ''
    lines.push({ role: event.kind, text: text.length > 16000 ? '…' + text.slice(-16000) : text })
    if (lines.length > 60) lines.shift()
    revision++
  }
  session.on('event', append)
  session.on('operatorText', operator)
  function operator(text: string) {
    append({ kind: 'user', message: { role: 'user', content: text }, raw: null })
  }
  // No fallback to the latest conversation in this directory.
  const id = session.sessionId
  if (id) void readPage(getEngine(engine), path, id, { minItems: 80, maxBytes: 512 * 1024 }).then(page => {
    if (closed) return
    const live = lines
    const streaming = partial
    lines = []
    for (const event of page.events.slice(-100)) {
      if (event.kind === 'assistant' || event.kind === 'user') append(event)
    }
    partial = streaming
    let overlap = Math.min(live.length, lines.length)
    while (overlap && !live.slice(0, overlap).every((l, i) => {
      const old = lines[lines.length - overlap + i]
      return old.role === l.role && old.text === l.text
    })) overlap--
    lines = lines.concat(live.slice(overlap)).slice(-60)
    revision++
  }).catch(() => { /* live events still work without a local transcript */ })
  return {
    session, id,
    get revision() { return revision },
    snapshot: () => partial ? [...lines, { role: 'assistant', text: partial }] : lines,
    close() {
      closed = true
      session.off('event', append)
      session.off('operatorText', operator)
    },
  }
}

interface Grant {
  tunnel?: Tunnel
  owner: number
  version: number
  expires: number
  invite?: string
  token?: string
  feeds: Map<string, ReturnType<typeof transcript> & { name: string; engine: string }>
  lastSend: number
  hours: number
}

const manage = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('start'), tunnel: z.boolean().optional(), ids: z.array(z.string()).min(1).max(12), hours: z.union([z.literal(1), z.literal(4), z.literal(8)]) }),
  z.object({ action: z.literal('remove'), id: z.string() }),
  z.object({ action: z.literal('stop') }),
])
const mobile = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pair') }),
  z.object({ action: z.literal('read'), id: z.string(), revision: z.number().int() }),
  z.object({ action: z.literal('send'), id: z.string(), text: z.string().trim().min(1).max(8000) }),
  z.object({ action: z.literal('leave') }),
])

export function registerRemote(app: FastifyInstance, auth: AuthService, manager: SessionManager, projects: ProjectsService,
  defaultOrigin?: string, managedConfig?: TunnelConfig, webDist?: string, dbPath?: string, ownerId = 1, settings?: SettingsService) {
  const enabled = !!webDist && !!dbPath && dbPath !== ':memory:' && process.platform === 'linux'
  const managed = (id: number) => !!managedConfig && id === ownerId
  function profileFor(id: number) {
    return enabled && dbPath && settings ? remoteProfile(dbPath, id, settings,
      managed(id) ? managedConfig : undefined, managed(id) ? defaultOrigin : undefined) : undefined
  }
  // One phone per admin. Replacing a grant also closes its listeners.
  const grants = new Map<number, Grant>()
  function remove(g: Grant, id: string) {
    g.feeds.get(id)?.close()
    g.feeds.delete(id)
    if (!g.feeds.size) {
      if (grants.get(g.owner) === g) grants.delete(g.owner)
      g.tunnel?.close()
    }
  }
  function stop(g: Grant) {
    for (const id of g.feeds.keys()) remove(g, id)
  }
  function targets(g: Grant): RemoteTarget[] {
    if (Date.now() >= g.expires || !auth.users.access(g.owner, g.version).allowed || !auth.users.get(g.owner)?.isAdmin) {
      stop(g)
      return []
    }
    const list: RemoteTarget[] = []
    for (const [localId, f] of g.feeds) {
      const s = manager.liveSession(localId)
      if (s !== f.session || !active(s) || (f.id && f.id !== s.sessionId)) {
        remove(g, localId)
        continue
      }
      f.id ??= s.sessionId
      const status = s.pendingQuestion ? 'question' : s.pendingPermissions?.length ? 'permission'
        : s.compactingSince ? 'compacting' : s.backgroundOnly ? 'background' : s.status
      list.push({ localId, name: f.name, engine: f.engine, status,
        blocked: !!(s.pendingQuestion || s.pendingPermissions?.length) })
    }
    return list
  }
  const sweep = setInterval(() => { for (const g of grants.values()) targets(g) }, 15000)
  sweep.unref()
  app.addHook('onClose', async () => {
    clearInterval(sweep)
    for (const g of grants.values()) stop(g)
  })

  app.post('/api/remote/setup', { bodyLimit: 4096 }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = req.authUser
    if (user?.kind !== 'user' || !user.isAdmin || !isTrustedLocal(req)) return reply.code(403).send({})
    const local = profileFor(user.id)
    if (!local) return reply.code(409).send({ error: 'unavailable' })
    if (grants.has(user.id)) return reply.code(409).send({ error: 'active' })
    const parsed = setupRequest.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({})
    try {
      if (parsed.data.action === 'check') {
        const issue = await checkHttps(parsed.data.origin, AbortSignal.timeout(5500))
        return { issue }
      }
      return local.update(parsed.data)
    } catch { return reply.code(422).send({ error: 'setup_failed' }) }
  })

  app.post('/api/remote/manage', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = req.authUser
    if (user?.kind !== 'user' || !user.isAdmin) return reply.code(403).send({})
    const parsed = manage.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({})
    const body = parsed.data
    const local = profileFor(user.id)
    const inherited = managed(user.id) && (!local || local.fromService())
    let profile
    try { if (!inherited) profile = local?.load().profile } catch { /* allow clearing an unreadable profile */ }
    const origin = profile?.origin ?? (!managedConfig || inherited ? defaultOrigin : undefined)
    let publicUrl: string | undefined
    try {
      const url = new URL(origin ?? '')
      if (url.protocol === 'https:' && url.href === url.origin + '/') publicUrl = url.origin
    } catch { /* no HTTPS origin configured */ }
    const setup = !local ? 'unavailable' : isTrustedLocal(req) ? 'local' : 'localhost'
    const tunnelAvailable = !!(publicUrl && webDist && (inherited || profile))
    let g = grants.get(user.id)
    if (g) targets(g)
    g = grants.get(user.id)
    if (body.action === 'start') {
      if (body.tunnel && (!tunnelAvailable || [...grants.values()].some(other => other.tunnel)))
        return reply.code(409).send({ error: 'tunnel_unavailable' })
      const selected = new Map<string, { session: EngineSession; path: string; name: string; engine: string }>()
      for (const id of body.ids) {
        const session = manager.liveSession(id)
        const info = manager.get(id)
        const project = info && projects.get(info.projectId)
        if (!session || !active(session) || !project || !info) return reply.code(409).send({})
        selected.set(id, { session, path: project.path, name: project.name, engine: info.engine })
      }
      if (g) stop(g)
      g = { owner: user.id, version: auth.users.tokenVersion(user.id)!, feeds: new Map(),
        expires: Date.now() + 300000, invite: secret(), lastSend: 0, hours: body.hours }
      for (const [id, s] of selected) {
        g.feeds.set(id, Object.assign(transcript(s.session, s.engine, s.path), { name: s.name, engine: s.engine }))
      }
      grants.set(user.id, g)
      if (body.tunnel && publicUrl && webDist) {
        const grant = g
        try {
          const config = local && profile ? local.config(profile) : inherited ? managedConfig : undefined
          if (!config) throw Error('missing_config')
          grant.tunnel = openTunnel(config, publicUrl, webDist, gateway => registerPhone(gateway, grant), () => stop(grant))
          await grant.tunnel.ready
          if (grants.get(user.id) !== grant || !targets(grant).length) throw Error('cancelled')
        } catch (err) {
          stop(grant)
          return reply.code(502).send({ error: err instanceof TunnelFailure ? err.issue : 'tunnel_failed' })
        }
      }
    } else if (g && body.action === 'stop') stop(g)
    else if (g && body.action === 'remove') remove(g, body.id)
    const list = g ? targets(g) : []
    return { setup, origin, tunnelAvailable, tunnelActive: !!(list.length && g?.tunnel), targets: list, expires: list.length ? g?.expires : undefined,
      paired: !!g?.token, invite: body.action === 'start' ? g?.invite : undefined }
  })

  registerPhone(app)
  function registerPhone(server: FastifyInstance, scope?: Grant) {
    // This route has its own credential. Never accept a Claudinei cookie or JWT.
    server.post('/api/remote/phone', { bodyLimit: 65536 }, async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      const key = req.headers['x-remote-token']
      const parsed = mobile.safeParse(req.body)
      if (!parsed.success) return reply.code(400).send({})
      const body = parsed.data
      const g = typeof key === 'string' && key.length === 43
        ? [...grants.values()].find(g => key === (body.action === 'pair' ? g.invite : g.token)) : undefined
      if (!g || (scope ? g !== scope : !!g.tunnel)) return reply.code(401).send({})
      const list = targets(g)
      if (!list.length) return reply.code(401).send({})
      if (body.action === 'pair') {
        g.invite = undefined
        g.expires = Date.now() + g.hours * 3600000
        g.token = secret()
        return { token: g.token }
      }
      if (body.action === 'leave') {
        g.token = undefined
        if (scope) reply.raw.once('finish', () => stop(g))
        else stop(g)
        return {}
      }
      if (body.action === 'send') {
        const target = list.find(t => t.localId === body.id)
        if (!target) return reply.code(403).send({})
        if (target.blocked || body.text.startsWith('!')) return reply.code(409).send({})
        if (Date.now() - g.lastSend < 500) return reply.code(429).send({})
        try { manager.send(body.id, body.text, { echo: true }) }
        catch { return reply.code(409).send({}) }
        g.lastSend = Date.now()
        return { ok: true }
      }
      const selected = g.feeds.has(body.id) ? body.id : list[0].localId
      const f = g.feeds.get(selected)!
      return { targets: list, expires: g.expires, selected, revision: f.revision,
        lines: body.id === selected && body.revision === f.revision ? undefined : f.snapshot() }
    })
  }
}
