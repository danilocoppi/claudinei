import type { OperatorQueueService } from './queue/operator-queue.js'
import {fingerprint} from './operation-receipts.js'
import type { registerQuestions } from './routes/questions.js'
import { type VocabularyReader, citedFile, phoneSpeech, voiceRequest, voiceResult, voiceStatus } from './remote-media.js'
import { exceedsAnswerLimit, controlRequests, phoneControls, runPhoneControl } from './remote-controls.js'
import type { TranscribeDeps } from './routes/transcribe.js'
import {attachment,mediaStatus,mediaChunk,PhoneUpload} from './phone-attachments.js'
import {ordinary} from '../../shared/phone-queue.js'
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
  automations:z.boolean().optional(), decisions: z.boolean().optional(),
  version: z.number().int(), expires: z.number().int(), token: z.string().regex(/^[a-f0-9]{64}$/),
  tunnel: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  feeds: z.array(z.object({
    localId: z.string(), projectId: z.number().int(), path: z.string(), engine: z.string(),
    conversation: z.string().min(1), revision: z.string().optional(), decision:z.string().optional(), tabId:z.string().optional(),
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
  automations:boolean
  decisions: boolean
  binding?: string
  tunnel?: Tunnel
  owner: number
  version: number
  expires: number
  invite?: string
  token?: string
  feeds: Map<string, ReturnType<typeof transcript> & { conversationRevision:string; decision?:string; observed?:string; lastSend?:number; sentAt?:number; tabId?: string; generation?: string; name: string; engine: string; projectId: number; path: string }>
  voice: ReturnType<typeof phoneSpeech>
  upload?:PhoneUpload
  hours: number
}

type Rate={lastSend?:number;sentAt?:number}
function tooSoon(f:Rate){
  return f.lastSend!==undefined && Date.now()-f.lastSend<500 && performance.now()-(f.sentAt??0)<500
}
function sent(f:Rate){f.lastSend=Date.now();f.sentAt=performance.now()}

function createSchemas() {
  const manage = z.discriminatedUnion('action', [
    z.object({ action: z.literal('status') }),
    z.object({ action: z.literal('start'), automations:z.boolean().optional(), decisions: z.boolean().optional(), tunnel: z.boolean().optional(), ids: z.array(z.string()).min(1).max(12), hours: z.literal(remoteHours) }),
    z.object({ action: z.literal('extend'), hours: z.literal(remoteHours) }),
    z.object({ action: z.literal('remove'), id: z.string() }),
    z.object({ action: z.literal('stop') }),
  ])
  const mobile = z.discriminatedUnion('action', [
    ...controlRequests(),
    z.strictObject({action:z.literal('workflow'),id:z.string(),run:z.string().max(100),revision:z.number().int().positive(),
      name:z.string().max(80),choice:z.enum(['confirm','reject','signal','answer','approve','deny']),
      signal:z.string().max(80).optional(),value:z.string().max(4000).optional()}),
    z.object({ action: z.literal('pair') }),
    z.object({ action: z.literal('read'), id: z.string(), revision: z.number().int() }),
    z.object({action:z.literal('closeMissing'),operationId:z.string().uuid(),id:z.string()}),
    z.object({action:z.literal('receipt'),operationId:z.string().uuid(),id:z.string()}),
    z.object({ action: z.literal('send'),decisionRevision:z.string().max(128).optional(),validUntil:z.number().int().optional(),operationId:z.string().uuid().optional(),conversationRevision:z.string().min(1).max(128).optional(), id: z.string(), dictated: z.boolean().optional(), text: z.string().trim().min(1).max(8000) }),
    voiceRequest, voiceResult, voiceStatus, mediaChunk,mediaStatus,attachment,
    z.object({ action: z.literal('file'), id: z.string(), path: z.string().min(1).max(2048) }),
    z.object({ action: z.literal('leave') }),
  ])
  return { manage, mobile }
}
let cached: ReturnType<typeof createSchemas> | undefined
const schemas = () => cached ??= createSchemas()

export function registerRemote(app: FastifyInstance, auth: AuthService, manager: SessionManager, projects: ProjectsService,
  defaultOrigin?: string, managedConfig?: TunnelConfig, webDist?: string, dbPath?: string, ownerId = 1, settings?: SettingsService, speech?: TranscribeDeps,
  afterBoot?: (restore: () => void) => void, questions?:ReturnType<typeof registerQuestions>,queueFor?:(tabId?:string)=>OperatorQueueService,
  workflows?:()=>ReturnType<typeof import('./workflows.js').createWorkflows>|undefined) {
  const enabled = !!webDist && !!dbPath && dbPath !== ':memory:' && process.platform === 'linux'
  const managed = (id: number) => !!managedConfig && id === ownerId
  function profileFor(id: number) {
    return enabled && dbPath && settings ? remoteProfile(dbPath, id, settings,
      managed(id) ? managedConfig : undefined, managed(id) ? defaultOrigin : undefined) : undefined
  }
  // One phone per admin. Replacing a grant also closes its listeners.
  const mediaEnabled=()=>!!(speech?.uploadsDir && queueFor && process.env.PHONE_MEDIA_DISABLE!=='1')
  const grants = new Map<number, Grant>()
  const slot = (owner: number) => 'remote.paired.' + owner
  let closed = false
  const shuttingDown = () => closed || !!manager.isShuttingDown?.()
  // A grant only exists on disk after the one-use invitation has been exchanged.
  // Persist the verifier, never the bearer, the QR secret, messages or media.
  function persist(g: Grant) {
    if (!settings || !g.token || closed || grants.get(g.owner) !== g) return
    const feeds = [...g.feeds].flatMap(([localId, f]) => f.id
      ? [{ localId, projectId: f.projectId, path: f.path, engine: f.engine, conversation: f.id, revision:f.conversationRevision, decision:f.decision, tabId:f.tabId }]
      : [])
    settings.set(slot(g.owner), feeds.length ? JSON.stringify({
      version: g.version, expires: g.expires, token: g.token, tunnel: g.binding, decisions: g.decisions, automations:g.automations, feeds,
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
  function decision(g:Grant,id:string){
    const f=g.feeds.get(id)
    if(!f)return
    const pending=f.session.pendingQuestion?.toolUseId || f.session.pendingPermissions?.[0]?.requestId
    if(pending && pending!==f.observed){
      f.decision=secret()
      persist(g)
    }
    f.observed=pending
  }
  function attach(g: Grant, id: string, session: EngineSession, project: { id: number; name: string; path: string },
    engine: string, conversation?: string, revision=secret(),previousDecision?:string) {
    const { tabId, generation } = manager.get(id) ?? {}
    const feed = transcript(session, engine, project.path, conversation)
    const changed = () => {
      if (shuttingDown() || !g.feeds.has(id)) return
      decision(g,id)
      if (!active(session) || (feed.id && session.sessionId && session.sessionId !== feed.id)) remove(g, id)
      else if (!feed.id && session.sessionId) { feed.id = session.sessionId; persist(g) }
    }
    session.on('status', changed)
    session.on('event', changed)
    const detach = feed.close
    g.feeds.set(id, Object.assign(feed, {
      conversationRevision:revision, decision:previousDecision, tabId, generation, name: project.name, projectId: project.id, path: project.path, engine,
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
        const g: Grant = { owner, version: saved.version, token: saved.token, binding: saved.tunnel, decisions: !!saved.decisions,automations:!!saved.automations,
          expires: saved.expires, feeds: new Map(), voice: phoneSpeech(speech), hours: 0 }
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
            attach(g, f.localId, session, project, f.engine, f.conversation, f.tabId===info.tabId?f.revision:undefined,f.decision)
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
  const ownerOf=(g:Grant,id:string)=>fingerprint(['phone',g.owner,g.token,id])
  const revisionOf=(g:Grant,id:string)=>{
    const f=g.feeds.get(id)!
    return fingerprint([ownerOf(g,id),f.projectId,f.engine,f.tabId,f.conversationRevision])
  }
  function remove(g: Grant, id: string) {
    if (g.token) questions?.revoke(g.token,id)
    g.voice.clear(id)
    if(g.upload?.command.id===id)g.upload=undefined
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
    if(g.upload?.expired)g.upload=undefined
    const list: RemoteTarget[] = []
    for (const [localId, f] of g.feeds) {
      const s = manager.liveSession(localId)
      if (s !== f.session || !active(s) || (f.id && s.sessionId && f.id !== s.sessionId)) {
        remove(g, localId)
        continue
      }
      if (!f.id && s.sessionId) { f.id=s.sessionId; persist(g) }
      const status = s.pendingQuestion ? 'question' : s.pendingPermissions?.length ? 'permission'
        : s.compactingSince || manager.contextState?.(localId)?.compacting ? 'compacting' : s.backgroundOnly ? 'background' : s.status
      const tab=manager.siblingName?.(f.projectId,f.engine,f.tabId)
      // O aparelho precisa distinguir execuções sem receber o vínculo da aba nem o dono.
      const questionDraftId = s.pendingQuestion && digest(JSON.stringify([g.token,g.owner,f.projectId,
        f.tabId,localId,f.generation,s.pendingQuestion.toolUseId]))
      const perm=g.decisions && !s.pendingQuestion && s.pendingPermissions?.[0]
      const permit=perm && perm.expiresAt>Date.now() && JSON.stringify(perm.input,null,2)?.length<=16000
        ? {permissionRef:digest(JSON.stringify([g.token,localId,f.generation,perm.requestId])),permissionExpires:perm.expiresAt}:{}
      decision(g,localId)
      list.push({ ...permit,decisionRevision:f.decision,...(queueFor && {conversationRevision:revisionOf(g,localId)}),localId, name: tab?f.name+" · "+tab:f.name, engine: f.engine, status, questionDraftId, questionExpires:s.pendingQuestion?.expiresAt, questionOwner:g.token && digest(g.token),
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
    const parsed = schemas().manage.safeParse(req.body)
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
      g = { owner: user.id, decisions: !!body.decisions,automations:!!body.automations, version: auth.users.tokenVersion(user.id)!, feeds: new Map(), voice: phoneSpeech(speech),
        binding: body.tunnel ? dest.binding : undefined, expires: Date.now() + 300000, invite: secret(), hours: body.hours }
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
      paired: !!g?.token, decisions: g?.decisions, ...(g?.automations&&{automations:true}), invite: body.action === 'start' ? g?.invite : undefined }
  })

  registerPhone(app)
  function registerPhone(server: FastifyInstance, scope?: Grant) {
    function grantFor(token:unknown){
      if(shuttingDown()||pending.size) return
      if(typeof token!=='string'||token.length!==43) return
      const g=[...grants.values()].find(g=>g.token===digest(token))
      if(!g || (scope ? g!==scope : !!g.binding)) return
      return g
    }
    questions?.(server,(req,id,project)=>{
      const g=grantFor(req.headers['x-remote-token'])
      if(!g) return
      const target=targets(g).find(t=>t.localId===id)
      const f=g.feeds.get(id)
      const live=manager.get(id)
      if(!target || !f || !live || project!==f.projectId || f.generation!==live.generation ||
         f.tabId!==live.tabId || live.engine!==f.engine || projects.get(project)?.path!==f.path) return
      return {user:g.owner,grant:g.token,draftId:target.questionDraftId}
    },req=>{
      const g=grantFor(req.headers['x-remote-token'])
      return !!g && targets(g).length>0
    })
    // This route has its own credential. Never accept a Claudinei cookie or JWT.
    server.post('/api/remote/phone', { bodyLimit: 65536 }, async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (shuttingDown() || pending.size) return reply.code(503).send({})
      const key = req.headers['x-remote-token']
      const parsed = schemas().mobile.safeParse(req.body)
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
      if(body.action==='workflow'){
        const service=workflows?.(),f=g.feeds.get(body.id),live=manager.get(body.id)
        if(!service||!g.automations||!f||!live||live.projectId!==f.projectId||live.tabId!==f.tabId||
          live.generation!==f.generation||!list.some(t=>t.localId===body.id))return reply.code(403).send({})
        const s={owner:g.owner,project:f.projectId}
        try{
          const matches=service.decisions.phone(s).some(d=>d.run===body.run&&d.revision===body.revision&&d.name===body.name)
          if(!matches)return reply.code(409).send({})
          service.decide(s,body.run,body.revision,body.choice,body)
          return {ok:true}
        }catch{return reply.code(409).send({})}
      }
      if (body.action === 'leave') {
        settings?.set(slot(g.owner), '')
        g.token = undefined
        if (scope) reply.raw.once('finish', () => stop(g))
        else stop(g)
        return {}
      }
      if(body.action==='mediaChunk'||body.action==='mediaStatus'||body.action==='attach'){
        const {id,operationId}=body
        const f=g.feeds.get(id)
        if(!f)return reply.code(403).send({})
        if(!queueFor || !speech || !mediaEnabled())return reply.code(409).send({})
        const command=attachment.parse({...body,action:'attach'})
        const book=queueFor(f.tabId).receipts,owner=ownerOf(g,id)
        const valid=()=>{
          const s=manager.get(id)
          return grants.get(g.owner)===g && g.token && g.feeds.get(id)===f && mediaEnabled() &&
            targets(g).some(t=>t.localId===id && !t.blocked && t.status!=='compacting') &&
            s && s.generation===f.generation && s.tabId===f.tabId && s.projectId===f.projectId && s.engine===f.engine &&
            (f.id ? f.session.sessionId===f.id && s.engineSessionId===f.id : !f.session.sessionId && !s.engineSessionId) &&
            projects.get(f.projectId)?.path===f.path && body.conversationRevision===revisionOf(g,id) &&
            body.validUntil>Date.now() && body.validUntil<=g.expires
        }
        if(!valid())return reply.code(409).send({})
        const prior=book.lookup(owner,operationId,command)
        if(prior)return reply.code(prior.state==='rejected'?409:200).send(prior)
        if(g.upload?.command.operationId===operationId && !g.upload.matches(command))return reply.code(409).send({})
        if(body.action==='mediaStatus')return {next:g.upload?.matches(command)?g.upload.next:0}
        if(body.action==='mediaChunk' && body.index===0 && !g.upload?.matches(command))
          g.upload=new PhoneUpload(command)
        const upload=g.upload
        if(!upload?.matches(command))return reply.code(409).send({})
        if(body.action==='mediaChunk')return upload.receive(body.index,body.data)?{next:upload.next}:reply.code(409).send({})
        const prepared=await upload.prepare(speech.uploadsDir)
        if(typeof prepared==='number')return reply.code(prepared).send({})
        let used=false
        try{
          // A retirada explícita do destino é local ao terminal (403). A troca
          // de sessão descoberta por valid() continua conflito (409). Aguarde
          // o finally remover o arquivo antes de entregar a resposta.
          if(grants.get(g.owner)===g && !g.feeds.has(id)){reply.code(403);return {}}
          if(!valid()){reply.code(409);return {}}
          const current=book.lookup(owner,operationId,command)
          if(current){reply.code(current.state==='rejected'?409:200);return current}
          if(g.upload!==upload){reply.code(409);return {}}
          if(tooSoon(f)){reply.code(429);return {}}
          const {fresh,receipt}=book.begin({owner,operationId,command})
          if(!fresh){reply.code(receipt.state==='rejected'?409:200);return receipt}
          g.upload=undefined
          sent(f)
          used=true
          try{
            manager.send(id,'[Anexo] '+prepared.path,{echo:true})
            book.complete(operationId,'confirmed')
            return {operationId,state:'confirmed'}
          }catch{return {operationId,state:'uncertain'}}
        }finally{if(!used)await prepared.remove()}
      }
      if (body.action === 'voice' || body.action === 'voiceResult' || body.action==='voiceStatus') {
        const feed = g.feeds.get(body.id)
        if (!feed) return reply.code(403).send({})
        if(body.conversationRevision!==undefined || body.validUntil!==undefined || body.sha256!==undefined || body.action==='voiceStatus'){
          if(!mediaEnabled()||!body.sha256||!body.validUntil||body.validUntil<=Date.now()||body.validUntil>g.expires||
            body.conversationRevision!==revisionOf(g,body.id))return reply.code(409).send({})
        }
        const live = manager.get(body.id)
        if (!live || live.tabId !== feed.tabId || live.generation !== feed.generation ||
          live.projectId !== feed.projectId || live.engine !== feed.engine || projects.get(feed.projectId)?.path !== feed.path)
          return reply.code(403).send({})
        const result = g.voice.request(body, {
          userId: g.owner, projectId: feed.projectId,
          read: app.hasDecorator('readDictationVocabulary') ? app.getDecorator<VocabularyReader>('readDictationVocabulary') : undefined,
        })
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
      // A fila do aparelho só pode entregar mensagens comuns pelo caminho
      // com recibo. Um prazo vencido não se renova ao prorrogar o QR.
      if(body.action==='send' && body.validUntil!==undefined && (!body.operationId||!body.conversationRevision))
        return reply.code(400).send({})
      if (body.action==='receipt' || body.action==='closeMissing' || (body.action==='send'||body.action==='compact'||body.action==='effort') &&
          (body.operationId || body.conversationRevision)) {
        const id=body.id, f=g.feeds.get(id), {operationId}=body
        if (!f || !queueFor || !list.some(t=>t.localId===id)) return reply.code(403).send({})
        if (!operationId) return reply.code(400).send({})
        const book=queueFor(f.tabId).receipts, owner=ownerOf(g,id)
        if(body.action==='closeMissing'){
          const result=book.closeMissing(owner,operationId,g.expires)
          if('reason' in result && result.reason)return reply.code(result.reason==='unknown'?404:409).send({})
          return result
        }
        const prior=book.lookup(owner,operationId,body.action==='receipt'?undefined:body)
        if (body.action==='receipt')
          return !prior || prior.reason==='unknown' ? reply.code(404).send({reason:'unknown'}) : prior
        if (prior) return reply.code(prior.state==='rejected'?409:200).send(prior)
        if(body.action==='send' && body.validUntil!==undefined &&
          (body.validUntil<=Date.now() || body.validUntil>g.expires || body.decisionRevision!==f.decision || !ordinary(body.text)))
          return reply.code(409).send({operationId,state:'rejected'})
        const expires=g.expires, controls=phoneControls(manager,id,f.session,g.decisions,settings)
        const compact=body.action==='compact'||body.action==='send' && body.text==='/compact'
        const s=manager.get(id)
        if (!s || !controls || compact && !controls.canCompact ||
            body.action==='effort' && (!controls.ready || !controls.efforts.includes(body.effort)) ||
            body.action==='send' && body.text.startsWith('!') ||
            grants.get(g.owner)!==g || !g.token || g.feeds.get(id)!==f || Date.now()>=expires ||
            !auth.users.access(g.owner,g.version).allowed || !auth.users.get(g.owner)?.isAdmin ||
            shuttingDown() || manager.liveSession(id)!==f.session || !active(f.session) ||
            s.generation!==f.generation || s.tabId!==f.tabId || s.projectId!==f.projectId || s.engine!==f.engine ||
            (f.id ? f.session.sessionId!==f.id || s.engineSessionId!==f.id : f.session.sessionId || s.engineSessionId) ||
            projects.get(f.projectId)?.path!==f.path || body.conversationRevision!==revisionOf(g,id) ||
            f.session.pendingQuestion || f.session.pendingPermissions?.length || f.session.compactingSince ||
            manager.contextState?.(id)?.compacting)
          return reply.code(409).send({operationId,state:'rejected'})
        if (tooSoon(f)) return reply.code(429).send({})
        const text=body.action==='send'?withDictation(body.text,body.dictated):''
        if (text.length>8000) return reply.code(413).send({})
        // Como no socket, registrar a intenção antes do primeiro efeito. A pausa
        // e a capacidade da fila do computador não interferem neste envio.
        const {fresh,receipt}=book.begin({owner,operationId,command:body,
          protectUntil:body.action==='send'&&body.validUntil!==undefined?expires:undefined})
        if (!fresh) return reply.code(receipt.state==='rejected'?409:200).send(receipt)
        sent(f)
        try {
          if (body.action==='send' && !compact) manager.send(id,text,{echo:true})
          else if (!await runPhoneControl(manager,body.action==='effort'?body:{action:'compact',id},controls,f.engine))
            return {operationId,state:'uncertain'}
          book.complete(operationId,'confirmed')
          return {operationId,state:'confirmed'}
        } catch { return {operationId,state:'uncertain'} }
      }
      if (body.action !== 'read' && body.action !== 'send') {
        const feed = g.feeds.get(body.id)
        if (!feed || (body.action === 'permission' && !g.decisions)) return reply.code(403).send({})
        if (body.action === 'question' && body.draftId &&
            body.draftId !== list.find(t=>t.localId===body.id)?.questionDraftId) return reply.code(409).send({})
        const controls = phoneControls(manager, body.id, feed.session, g.decisions, settings)
        if (!controls) return reply.code(409).send({})
        if (body.action==='question' && body.answers && exceedsAnswerLimit(body.answers))
          return reply.code(413).send({reason:'length'})
        if (body.action === 'compact' && tooSoon(feed)) return reply.code(429).send({})
        try {
          if (!await runPhoneControl(manager, body, controls, feed.engine)) return reply.code(409).send({})
          if (body.action === 'compact') sent(feed)
          return { ok: true }
        } catch { return reply.code(409).send({}) }
      }
      if (body.action === 'send') {
        const target = list.find(t => t.localId === body.id)
        if (!target) return reply.code(403).send({})
        if (target.blocked || target.status === 'compacting' || body.text.startsWith('!')) return reply.code(409).send({})
        const feed=g.feeds.get(body.id)!
        if (tooSoon(feed)) return reply.code(429).send({})
        try { manager.send(body.id, withDictation(body.text, body.dictated), { echo: true }) }
        catch { return reply.code(409).send({}) }
        sent(feed)
        return { ok: true }
      }
      const selected = g.feeds.has(body.id) ? body.id : list[0].localId
      const f = g.feeds.get(selected)!
      const controls = phoneControls(manager, selected, f.session, g.decisions, settings)
      if (controls?.question) {
        controls.question.draftId = list.find(t=>t.localId===selected)?.questionDraftId
        controls.question.questionOwner = list[0].questionOwner
      }
      return { targets: list, serverNow:Date.now(), ...(mediaEnabled()&&{media:true}), speech: g.voice.available(), expires: g.expires, selected, revision: f.revision,
        controls,
        ...(g.automations&&{automations:workflows?.()?.decisions.phone({owner:g.owner,project:f.projectId})}),
        lines: body.id === selected && body.revision === f.revision ? undefined : f.snapshot() }
    })
  }
}
