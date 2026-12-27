import { citedFile, phoneSpeech, voiceRequest, voiceResult } from './remote-media.js'
import { controlRequests, phoneControls, runPhoneControl } from './remote-controls.js'
import type { TranscribeDeps } from './routes/transcribe.js'
import { remoteHours } from '../../shared/remote.js'
import { splitDictation, withDictation } from '../../shared/speech.js'
import type { SettingsService } from './settings.js'
import { isTrustedLocal } from './auth/plugin.js'
import { remoteProfile, setupRequest } from './remote-profile.js'
import { checkHttps, TunnelFailure, openTunnel, type Tunnel, type TunnelConfig } from './remote-tunnel.js'
import { randomBytes, createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { RemoteLine, RemoteTarget, VpsProfile } from '../../shared/remote.js'
import type { AuthService } from './auth/index.js'
import type { SessionManager } from './claude/manager.js'
import { getEngine, type EngineSession, type AgentEvent } from './engine/index.js'
import { readPage } from './history-page.js'
import type { ProjectsService } from './projects.js'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const savedGrant = z.object({
  decisions: z.boolean().optional(),
  version: z.number().int(), expires: z.number().int(), token: z.string().regex(/^[a-f0-9]{64}$/),
  tunnel: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  feeds: z.array(z.object({
    localId: z.string(), projectId: z.number().int(), path: z.string(), engine: z.string(),
    conversation: z.string().min(1),
  })).min(1).max(12),
})
const secret = () => randomBytes(32).toString('base64url')
const active = (session: EngineSession) => ['starting', 'idle', 'working', 'needs_attention'].includes(session.status)

// Only the visible text, never raw frames, tool input/output or thinking.
function transcript(session: EngineSession, engine: string, path: string, restoredId?: string) {
  let lines: RemoteLine[] = []
  let partial = ''
  // Reconnects must not mistake an equal message count for the same history.
  let revision = randomBytes(5).readUIntBE(0, 5)
  let closed = false
  function append(event: AgentEvent) {
    const raw = 'raw' in event ? event.raw as Record<string, unknown> | null : null
    if (raw?.parent_tool_use_id || raw?.agent_id || raw?.isMeta || raw?.isSynthetic || raw?.isCompactSummary ||
        (event.kind === 'user' && (event.message as { isCompactSummary?: boolean })?.isCompactSummary)) return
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
    const { text, dictated } = event.kind === 'user' ? splitDictation(rawText) : { text: rawText, dictated: undefined }
    if (!text.trim() || /^\s*(?:<system-reminder>|<local-command-|<task-notification>|\[Claudinei:)/.test(text)) return
    if (event.kind === 'assistant') partial = ''
    lines.push({ role: event.kind, dictated, text: text.length > 16000 ? '…' + text.slice(-16000) : text })
    if (lines.length > 60) lines.shift()
    revision++
  }
  session.on('event', append)
  session.on('operatorText', operator)
  function operator(text: string) {
    append({ kind: 'user', message: { role: 'user', content: text }, raw: null })
  }
  // No fallback to the latest conversation in this directory.
  const id = restoredId ?? session.sessionId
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
    snapshot: (): RemoteLine[] => partial ? [...lines, { role: 'assistant', text: partial }] : lines,
    close() {
      closed = true
      session.off('event', append)
      session.off('operatorText', operator)
    },
  }
}

interface Grant {
  decisions: boolean
  binding?: string
  tunnel?: Tunnel
  owner: number
  version: number
  expires: number
  invite?: string
  token?: string
  feeds: Map<string, ReturnType<typeof transcript> & { name: string; engine: string; projectId: number; path: string }>
  voice: ReturnType<typeof phoneSpeech>
  lastSend: number
  hours: number
}

const manage = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('start'), decisions: z.boolean().optional(), tunnel: z.boolean().optional(), ids: z.array(z.string()).min(1).max(12), hours: z.literal(remoteHours) }),
  z.object({ action: z.literal('extend'), hours: z.literal(remoteHours) }),
  z.object({ action: z.literal('remove'), id: z.string() }),
  z.object({ action: z.literal('stop') }),
])
const mobile = z.discriminatedUnion('action', [
  ...controlRequests,
  z.object({ action: z.literal('pair') }),
  z.object({ action: z.literal('read'), id: z.string(), revision: z.number().int() }),
  z.object({ action: z.literal('send'), id: z.string(), dictated: z.boolean().optional(), text: z.string().trim().min(1).max(8000) }),
  voiceRequest, voiceResult,
  z.object({ action: z.literal('file'), id: z.string(), path: z.string().min(1).max(2048) }),
  z.object({ action: z.literal('leave') }),
])

export function registerRemote(app: FastifyInstance, auth: AuthService, manager: SessionManager, projects: ProjectsService,
  defaultOrigin?: string, managedConfig?: TunnelConfig, webDist?: string, dbPath?: string, ownerId = 1, settings?: SettingsService, speech?: TranscribeDeps,
  afterBoot?: (restore: () => void) => void) {
  const enabled = !!webDist && !!dbPath && dbPath !== ':memory:' && process.platform === 'linux'
  const managed = (id: number) => !!managedConfig && id === ownerId
  function profileFor(id: number) {
    return enabled && dbPath && settings ? remoteProfile(dbPath, id, settings,
      managed(id) ? managedConfig : undefined, managed(id) ? defaultOrigin : undefined) : undefined
  }
  // One phone per admin. Replacing a grant also closes its listeners.
  const grants = new Map<number, Grant>()
  const slot = (owner: number) => 'remote.paired.' + owner
  let closed = false
  const shuttingDown = () => closed || !!manager.isShuttingDown?.()
  // A grant only exists on disk after the one-use invitation has been exchanged.
  // Persist the verifier, never the bearer, the QR secret, messages or media.
  function persist(g: Grant) {
    if (!settings || !g.token || closed || grants.get(g.owner) !== g) return
    const feeds = [...g.feeds].flatMap(([localId, f]) => f.id
      ? [{ localId, projectId: f.projectId, path: f.path, engine: f.engine, conversation: f.id }]
      : [])
    settings.set(slot(g.owner), feeds.length ? JSON.stringify({
      version: g.version, expires: g.expires, token: g.token, tunnel: g.binding, decisions: g.decisions, feeds,
    }) : '')
  }
  function connection(owner: number) {
    const local = profileFor(owner)
    const inherited = managed(owner) && (!local || local.fromService())
    let profile: VpsProfile | undefined
    try { if (!inherited) profile = local?.load().profile } catch { /* allow clearing an unreadable profile */ }
    const origin = profile?.origin ?? (!managedConfig || inherited ? defaultOrigin : undefined)
    let publicUrl: string | undefined
    try {
      const url = new URL(origin ?? '')
      if (url.protocol === 'https:' && url.href === url.origin + '/') publicUrl = url.origin
    } catch { /* no HTTPS origin configured */ }
    const binding = publicUrl && webDist && (inherited || profile)
      ? digest(JSON.stringify([publicUrl, profile, inherited ? managedConfig : undefined])) : undefined
    const config = () => local && profile ? local.config(profile) : inherited ? managedConfig : undefined
    return { local, origin, publicUrl, binding, config }
  }
  function attach(g: Grant, id: string, session: EngineSession, project: { id: number; name: string; path: string },
    engine: string, conversation?: string) {
    const feed = transcript(session, engine, project.path, conversation)
    const changed = () => {
      if (shuttingDown() || !g.feeds.has(id)) return
      if (!active(session) || (feed.id && session.sessionId && session.sessionId !== feed.id)) remove(g, id)
      else if (!feed.id && session.sessionId) { feed.id = session.sessionId; persist(g) }
    }
    session.on('status', changed)
    session.on('event', changed)
    const detach = feed.close
    g.feeds.set(id, Object.assign(feed, {
      name: project.name, projectId: project.id, path: project.path, engine,
      close() { session.off('status', changed); session.off('event', changed); detach() },
    }))
  }
  function launch(g: Grant, dest: ReturnType<typeof connection>) {
    const config = dest.config()
    if (!config || !dest.publicUrl || !webDist || !dest.binding || dest.binding !== g.binding) throw Error('missing_config')
    let ready = false
    const tunnel = openTunnel(config, dest.publicUrl, webDist, gateway => registerPhone(gateway, g), () => {
      if (ready && !shuttingDown() && g.tunnel === tunnel) stop(g)
    })
    g.tunnel = tunnel
    return tunnel.ready.then(() => {
      ready = true
      if (shuttingDown() || grants.get(g.owner) !== g || !targets(g).length) throw Error('cancelled')
    })
  }
  async function reopen(g: Grant, dest: ReturnType<typeof connection>) {
    // The old SSH forward may take a moment to release its port on the VPS.
    for (const delay of [0, 1500, 5000, 12000, 30000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay).unref())
      if (shuttingDown() || grants.get(g.owner) !== g || !targets(g).length) return
      try { await launch(g, dest); return } catch { /* retry only this exact binding */ }
    }
    if (!shuttingDown()) stop(g)
  }
  const pending = new Set<number>()
  if (settings) for (const user of auth.users.list()) if (settings.get(slot(user.id))) pending.add(user.id)
  function restore() {
    if (!settings || shuttingDown()) return
    for (const owner of pending) {
      pending.delete(owner)
      try {
        const saved = savedGrant.parse(JSON.parse(settings.get(slot(owner))!))
        if (Date.now() >= saved.expires || !auth.users.access(owner, saved.version).allowed || !auth.users.get(owner)?.isAdmin)
          throw Error('expired')
        const dest = connection(owner)
        if (saved.tunnel && (saved.tunnel !== dest.binding || [...grants.values()].some(g => g.binding))) throw Error('changed')
        const g: Grant = { owner, version: saved.version, token: saved.token, binding: saved.tunnel, decisions: !!saved.decisions,
          expires: saved.expires, feeds: new Map(), voice: phoneSpeech(speech), lastSend: 0, hours: 0 }
        for (const f of saved.feeds) {
          try {
            const info = manager.get(f.localId)
            const project = projects.get(f.projectId)
            if (!info || info.projectId !== f.projectId || info.engine !== f.engine ||
              info.engineSessionId !== f.conversation || !project || project.path !== f.path) continue
            let session = manager.liveSession(f.localId)
            if (!session) {
              manager.revive(f.localId, f.conversation)
              session = manager.liveSession(f.localId)
            }
            if (!session || !active(session) || (session.sessionId && session.sessionId !== f.conversation)) continue
            attach(g, f.localId, session, project, f.engine, f.conversation)
          } catch { /* never switch to a different conversation */ }
        }
        if (!g.feeds.size) throw Error('no_session')
        grants.set(owner, g)
        persist(g)
        if (g.binding) void reopen(g, dest)
      } catch {
        const partial = grants.get(owner)
        if (partial) stop(partial)
        settings.set(slot(owner), '')
      }
    }
  }
  if (afterBoot) afterBoot(restore)
  else app.addHook('onReady', async () => restore())
  function remove(g: Grant, id: string) {
    g.voice.clear(id)
    g.feeds.get(id)?.close()
    g.feeds.delete(id)
    persist(g)
    if (!g.feeds.size) {
      if (grants.get(g.owner) === g) grants.delete(g.owner)
      g.tunnel?.close()
    }
  }
  function stop(g: Grant) {
    for (const id of g.feeds.keys()) remove(g, id)
  }
  function targets(g: Grant): RemoteTarget[] {
    if (shuttingDown()) return []
    if (Date.now() >= g.expires || !auth.users.access(g.owner, g.version).allowed || !auth.users.get(g.owner)?.isAdmin) {
      stop(g)
      return []
    }
    g.voice.sweep()
    const list: RemoteTarget[] = []
    for (const [localId, f] of g.feeds) {
      const s = manager.liveSession(localId)
      if (s !== f.session || !active(s) || (f.id && s.sessionId && f.id !== s.sessionId)) {
        remove(g, localId)
        continue
      }
      const status = s.pendingQuestion ? 'question' : s.pendingPermissions?.length ? 'permission'
        : s.compactingSince || manager.contextState?.(localId)?.compacting ? 'compacting' : s.backgroundOnly ? 'background' : s.status
      list.push({ localId, name: f.name, engine: f.engine, status,
        blocked: !!(s.pendingQuestion || s.pendingPermissions?.length) })
    }
    return list
  }
  const sweep = setInterval(() => { for (const g of grants.values()) targets(g) }, 15000)
  sweep.unref()
  app.addHook('onClose', async () => {
    closed = true
    clearInterval(sweep)
    for (const g of grants.values()) stop(g)
  })

  app.post('/api/remote/setup', { bodyLimit: 4096 }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = req.authUser
    if (user?.kind !== 'user' || !user.isAdmin || !isTrustedLocal(req)) return reply.code(403).send({})
    const local = profileFor(user.id)
    if (!local) return reply.code(409).send({ error: 'unavailable' })
    if (grants.has(user.id) || pending.has(user.id)) return reply.code(409).send({ error: 'active' })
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
    if (shuttingDown()) return reply.code(503).send({})
    if (pending.size && body.action === 'start') return reply.code(503).send({})
    if (pending.has(user.id)) {
      if (body.action !== 'stop') return reply.code(503).send({})
      pending.delete(user.id)
      settings?.set(slot(user.id), '')
    }
    const dest = connection(user.id)
    const { local, origin, publicUrl } = dest
    const setup = !local ? 'unavailable' : isTrustedLocal(req) ? 'local' : 'localhost'
    const tunnelAvailable = !!dest.binding
    let g = grants.get(user.id)
    if (g) targets(g)
    g = grants.get(user.id)
    if (body.action === 'start') {
      if (body.tunnel && (!tunnelAvailable || [...grants.values()].some(other => other.binding)))
        return reply.code(409).send({ error: 'tunnel_unavailable' })
      const selected = new Map<string, { session: EngineSession; name: string; engine: string; projectId: number; path: string }>()
      for (const id of body.ids) {
        const session = manager.liveSession(id)
        const info = manager.get(id)
        const project = info && projects.get(info.projectId)
        if (!session || !active(session) || !project || !info) return reply.code(409).send({})
        selected.set(id, { session, path: project.path, name: project.name, engine: info.engine, projectId: project.id })
      }
      if (g) stop(g)
      g = { owner: user.id, decisions: !!body.decisions, version: auth.users.tokenVersion(user.id)!, feeds: new Map(), voice: phoneSpeech(speech),
        binding: body.tunnel ? dest.binding : undefined, expires: Date.now() + 300000, invite: secret(), lastSend: 0, hours: body.hours }
      for (const [id, s] of selected) {
        attach(g, id, s.session, { id: s.projectId, name: s.name, path: s.path }, s.engine)
      }
      grants.set(user.id, g)
      if (body.tunnel && publicUrl && webDist) {
        const grant = g
        try {
          await launch(grant, dest)
        } catch (err) {
          stop(grant)
          return reply.code(502).send({ error: err instanceof TunnelFailure ? err.issue : 'tunnel_failed' })
        }
      }
    } else if (body.action === 'extend') {
      if (!g?.token) return reply.code(409).send({})
      g.expires = Math.max(g.expires, Date.now() + body.hours * 3600000)
      persist(g)
    } else if (g && body.action === 'stop') stop(g)
    else if (g && body.action === 'remove') remove(g, body.id)
    const list = g ? targets(g) : []
    return { setup, origin, tunnelAvailable, tunnelActive: !!(list.length && g?.tunnel), targets: list, expires: list.length ? g?.expires : undefined,
      paired: !!g?.token, decisions: g?.decisions, invite: body.action === 'start' ? g?.invite : undefined }
  })

  registerPhone(app)
  function registerPhone(server: FastifyInstance, scope?: Grant) {
    // This route has its own credential. Never accept a Claudinei cookie or JWT.
    server.post('/api/remote/phone', { bodyLimit: 65536 }, async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (shuttingDown() || pending.size) return reply.code(503).send({})
      const key = req.headers['x-remote-token']
      const parsed = mobile.safeParse(req.body)
      if (!parsed.success) return reply.code(400).send({})
      const body = parsed.data
      const g = typeof key === 'string' && key.length === 43
        ? [...grants.values()].find(g => (body.action === 'pair' ? key === g.invite : digest(key) === g.token)) : undefined
      if (!g || (scope ? g !== scope : !!g.binding)) return reply.code(401).send({})
      const list = targets(g)
      if (!list.length) return reply.code(401).send({})
      if (body.action === 'pair') {
        g.invite = undefined
        g.expires = Date.now() + g.hours * 3600000
        const token = secret()
        g.token = digest(token)
        persist(g)
        return { token }
      }
      if (body.action === 'leave') {
        settings?.set(slot(g.owner), '')
        g.token = undefined
        if (scope) reply.raw.once('finish', () => stop(g))
        else stop(g)
        return {}
      }
      if (body.action === 'voice' || body.action === 'voiceResult') {
        if (!g.feeds.has(body.id)) return reply.code(403).send({})
        const result = g.voice.request(body)
        return typeof result === 'number' ? reply.code(result).send({}) : result
      }
      if (body.action === 'file') {
        const f = g.feeds.get(body.id)
        if (!f) return reply.code(403).send({})
        const project = projects.get(f.projectId)
        if (!project || project.path !== f.path) return reply.code(403).send({})
        const file = await citedFile(project, f.snapshot(), body.path).catch(() => undefined)
        if (!file || !targets(g).some(t => t.localId === body.id)) return reply.code(404).send({})
        return reply.header('Content-Disposition', 'attachment').header('X-File-Kind', file.kind)
          .type('application/octet-stream').send(file.data)
      }
      if (body.action !== 'read' && body.action !== 'send') {
        const feed = g.feeds.get(body.id)
        if (!feed || (body.action === 'permission' && !g.decisions)) return reply.code(403).send({})
        const controls = phoneControls(manager, body.id, feed.session, g.decisions, settings)
        if (!controls) return reply.code(409).send({})
        if (body.action === 'compact' && Date.now() - g.lastSend < 500) return reply.code(429).send({})
        try {
          if (!await runPhoneControl(manager, body, controls, feed.engine)) return reply.code(409).send({})
          if (body.action === 'compact') g.lastSend = Date.now()
          return { ok: true }
        } catch { return reply.code(409).send({}) }
      }
      if (body.action === 'send') {
        const target = list.find(t => t.localId === body.id)
        if (!target) return reply.code(403).send({})
        if (target.blocked || target.status === 'compacting' || body.text.startsWith('!')) return reply.code(409).send({})
        if (Date.now() - g.lastSend < 500) return reply.code(429).send({})
        try { manager.send(body.id, withDictation(body.text, body.dictated), { echo: true }) }
        catch { return reply.code(409).send({}) }
        g.lastSend = Date.now()
        return { ok: true }
      }
      const selected = g.feeds.has(body.id) ? body.id : list[0].localId
      const f = g.feeds.get(selected)!
      return { targets: list, speech: g.voice.available(), expires: g.expires, selected, revision: f.revision,
        controls: phoneControls(manager, selected, f.session, g.decisions, settings),
        lines: body.id === selected && body.revision === f.revision ? undefined : f.snapshot() }
    })
  }
}
