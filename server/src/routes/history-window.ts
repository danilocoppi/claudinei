import { Readable } from 'node:stream'
import { historyContent } from '../history-content.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Db } from '../db.js'
import type { SessionInfo, SessionManager } from '../claude/manager.js'
import { createProjectsService } from '../projects.js'
import { createUsersService } from '../auth/users.js'
import { forkPending } from '../branch/fork-source.js'
import { getEngine } from '../engine/index.js'
import { failure, readIndexWindow, readLogWindow, WINDOW_BYTES, WINDOW_LIMIT, type WindowPage, type WindowQuery } from '../history-window.js'
import { indexGeneration } from '../history-generation.js'
import type { historyConversationId, parseIntIn } from './sessions.js'

const params = new Set(['tabId','sessionGeneration','engineSessionId', 'engine', 'unit', 'generation', 'pos', 'direction', 'limit',
  'eventIndex', 'blockIndex', 'field', 'toolUseId'])

function parseQuery(query: Record<string, unknown>, integer: typeof parseIntIn): WindowQuery | null {
  if (Object.entries(query).some(([k, v]) => !params.has(k) || typeof v !== 'string' || !v || v.length > 512)) return null
  const { engineSessionId, direction = 'around', generation, field, toolUseId } = query as Record<string, string>
  const index = (v: unknown) => integer(v, 0, Number.MAX_SAFE_INTEGER)
  const pos = index(query.pos)
  const limit = query.limit === undefined ? WINDOW_LIMIT : integer(query.limit, 1, WINDOW_LIMIT)
  if (!engineSessionId || pos === null || limit === null) return null
  if (direction === 'before' || direction === 'after') {
    if (!generation || field || toolUseId || query.eventIndex || query.blockIndex) return null
    return { pos, limit, direction, generation }
  }
  if (direction !== 'around' || (field !== 'text' && field !== 'thinking' && field !== 'tool_input' && field !== 'tool_output')) return null
  const tool = field === 'tool_input' || field === 'tool_output'
  if (!tool && toolUseId) return null
  if (query.eventIndex === undefined && query.blockIndex === undefined) return { pos, limit, direction, field, toolUseId, generation }
  const eventIndex = index(query.eventIndex)
  const blockIndex = index(query.blockIndex)
  if (!generation || eventIndex === null || blockIndex === null || (tool && !toolUseId)) return null
  return { pos, limit, direction, field, toolUseId, generation, eventIndex, blockIndex }
}

type Guard = (req: FastifyRequest, reply: FastifyReply, localId: string) => SessionInfo | undefined

export function registerHistoryWindow(app: FastifyInstance, deps: { db: Db; manager: SessionManager },
  helpers: { guardSession: Guard; historyConversationId: typeof historyConversationId; parseIntIn: typeof parseIntIn }) {
  const { guardSession, historyConversationId } = helpers
  const projects = createProjectsService(deps.db)
  const users = createUsersService(deps.db)
  app.get('/api/sessions/:localId/history/content', async (req,reply)=>{
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
    const {localId}=req.params as {localId:string}
    const info=guardSession(req,reply,localId)
    if(!info)return
    const {ref}=req.query as {ref?:string}
    if(typeof ref!=='string'||!/^[a-f0-9]{32}$/.test(ref))return reply.code(400).send()
    const project=projects.get(info.projectId)
    const engine=getEngine(info.engine)
    if(!project||forkPending(deps.db,info,project.path))return reply.code(404).send()
    const id=historyConversationId(deps.db,info,project.path,engine)
    if(!id)return reply.code(404).send()
    const controller=new AbortController()
    const abort=()=>controller.abort()
    reply.raw.once('close',abort)
    try {
      const value=await historyContent(engine,project.path,id,ref,controller.signal)
      const current=guardSession(req,reply,localId)
      if(!current)return
      if(req.authUser?.kind==='user'){
        const user=users.get(req.authUser.id)
        if(!user||!req.accessAllowed?.()||(!user.isAdmin&&!user.projectIds.includes(info.projectId)))return reply.code(403).send()
      }
      if(!value||current.projectId!==info.projectId||current.engine!==engine.id||
        projects.get(info.projectId)?.path!==project.path||forkPending(deps.db,current,project.path)||
        historyConversationId(deps.db,current,project.path,engine)!==id)return reply.code(404).send()
      // Uma leitura do registro, com contrapressão e sem partir pares UTF-16.
      function* chunks(text:string) {
        for(let i=0;i<text.length;){
          let end=Math.min(text.length,i+65536)
          if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--
          yield Buffer.from(text.slice(i,end))
          i=end
        }
      }
      return reply.type('text/plain; charset=utf-8').send(Readable.from(chunks(value)))
    } catch { return reply.code(404).send() }
    finally { reply.raw.off('close',abort) }
  })
  app.get('/api/sessions/:localId/history/window', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { localId } = req.params as { localId: string }
    const info = guardSession(req, reply, localId)
    if (!info) return
    const query = req.query as Record<string, unknown>
    const q = parseQuery(query, helpers.parseIntIn)
    if (!q) return reply.code(400).send(failure('invalid', 'invalid_query'))
    const project = projects.get(info.projectId)
    if (!project) return failure('unavailable', 'project_missing')
    const engine = getEngine(info.engine)
    const capability = engine.historyWindow
    if (!capability) return failure('unavailable', 'no_reader')
    const unit = capability === 'index' ? 'index' : 'byte'
    if (forkPending(deps.db, info, project.path)) return failure('unavailable', 'fork_pending')
    const id = historyConversationId(deps.db, info, project.path, engine)
    if (!id || query.engineSessionId !== id || (query.engine && query.engine !== info.engine)
        || (query.unit && query.unit !== unit)) return failure('stale', 'conversation_changed')

    const ctrl = new AbortController()
    const abort = () => ctrl.abort()
    reply.raw.once('close', abort)
    req.raw.once('aborted', abort)
    try {
      let page: WindowPage
      if (capability === 'index') {
        const events = await engine.readHistory(project.path, id, ctrl.signal)
        ctrl.signal.throwIfAborted()
        const generation = indexGeneration(JSON.stringify([project.path, id]), events)
        page = await readIndexWindow(events, localId, id, generation, q)
      } else {
        const source = await capability(project.path, id, ctrl.signal)
        if (!source) return failure('unavailable', 'source_missing')
        page = await readLogWindow(source, localId, id, q, ctrl.signal)
        if ((await capability(project.path, id, ctrl.signal))?.file !== source.file) return failure('stale', 'generation_changed')
      }
      ctrl.signal.throwIfAborted()
      const current = guardSession(req, reply, localId)
      if (!current) return
      if (req.authUser?.kind === 'user') {
        const user = users.get(req.authUser.id)
        if (!user || !req.accessAllowed?.() || (!user.isAdmin && !user.projectIds.includes(info.projectId))) {
          return reply.code(403).send({ error: 'access_revoked' })
        }
      }
      if (current.projectId !== info.projectId || projects.get(info.projectId)?.path !== project.path || current.engine !== engine.id
        || forkPending(deps.db, current, project.path) || historyConversationId(deps.db, current, project.path, engine) !== id) {
        return failure('stale', 'conversation_changed')
      }
      if (page.status === 'invalid') reply.code(400)
      const body = { ...page, engineSessionId: id, unit, direct: unit === 'byte', ...(unit === 'index' && { cost: 'full_export' }) }
      if (Buffer.byteLength(JSON.stringify(body)) > WINDOW_BYTES) return failure('unavailable', 'response_limit')
      return body
    } catch (err) {
      if (ctrl.signal.aborted) return
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return failure('unavailable', 'source_missing')
      return reply.code(500).send(failure('unavailable', 'read_failed'))
    } finally {
      reply.raw.off('close', abort)
      req.raw.off('aborted', abort)
    }
  })
}
