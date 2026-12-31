import { stat } from 'node:fs/promises'
import { SearchCache, searchKey } from '../search-cache.js'
import { createUsersService } from '../auth/users.js'
import { codexMetadata } from '../engine/codex/codex-metadata.js'
import { codexInstallation } from '../engine/codex/codex-app-server.js'
import { checkSession } from '../tabs/store.js'
import { logGeneration } from '../history-generation.js'
import type { FastifyInstance } from 'fastify'
import type { SessionManager } from '../claude/manager.js'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import { requireProjectAccess } from '../auth/guards.js'
import { getEngine } from '../engine/index.js'
import { readPage } from '../history-page.js'
import { searchEvents, SEARCH_HIT_LIMIT, SEARCH_SLICE_BYTES, type SearchHit } from '../history-search.js'
import { fail, errorBody } from '../user-error.js'
import { historyConversationId, parseBefore } from './sessions.js'

const Q_MIN = 2
const Q_MAX = 200

/**
 * Busca na conversa do terminal, uma fatia por pedido.
 *
 * Cada pedido lê no máximo SEARCH_SLICE_BYTES do arquivo da engine, antes de
 * `before`, e devolve as ocorrências dali com o `before` da fatia seguinte: o
 * cliente encadeia os pedidos (e pode parar, cancelar ou pedir "mais para
 * trás"). Assim nenhum pedido lê o arquivo inteiro nem segura o laço de eventos
 * por mais que uma fatia.
 *
 * Mesmo arquivo que a rota de histórico mostra, inclusive na prévia.
 */
export function registerHistorySearchRoutes(app: FastifyInstance, deps: { db: Db; manager: SessionManager }) {
  const cache=new SearchCache()
  const users=createUsersService(deps.db)
  const projects = createProjectsService(deps.db)

  app.get('/api/sessions/:localId/search', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    reply.header('Cache-Control','no-store')
    const info = deps.manager.get(localId)
    if (!info) return reply.code(404).send(fail('session_not_found', 'sessão não existe'))
    if (!requireProjectAccess(req, reply, info.projectId)) return

    const query = req.query as Record<string, unknown>
    try { checkSession(deps.db,info,query,false) }
    catch (err) { return reply.code(409).send(errorBody(err)) }
    const q = typeof query.q === 'string' ? query.q.trim() : ''
    if (q.length < Q_MIN || q.length > Q_MAX) {
      return reply.code(400).send(fail('invalid_query', `a busca deve ter de ${Q_MIN} a ${Q_MAX} caracteres`, { min: Q_MIN, max: Q_MAX }))
    }
    if (query.tools !== undefined && query.tools !== '0' && query.tools !== '1') {
      return reply.code(400).send(fail('invalid_tools', 'tools deve ser 0 ou 1'))
    }
    const tools = query.tools === '1'
    const before = parseBefore(query.before)
    if (before === null) return reply.code(400).send(fail('invalid_before', 'before deve ser um inteiro não negativo'))

    const vazio: { hits: SearchHit[]; before: number; atStart: boolean } = { hits: [], before: 0, atStart: true }
    const project = projects.get(info.projectId)
    if (!project) return vazio
    const engine = getEngine(info.engine as string)
    const ctrl=new AbortController()
    const abort=()=>ctrl.abort()
    reply.raw.once('close',abort)
    req.raw.once('aborted',abort)
    try {
      const id = historyConversationId(deps.db, info, project.path, engine)
      if (!id) return vazio
      const capability = engine.historyWindow
      const source=()=>typeof capability==='function'?capability(project.path,id,ctrl.signal,'cached'):null
      const log=await source()
      const generation=log?await logGeneration(log.file,ctrl.signal).catch(()=>undefined):undefined
      const account=()=>info.engine==='codex'?searchKey(codexInstallation(),codexMetadata.revision()):''
      const owner=account()
      const version=async()=>{
        if(!log || !generation)return
        const f=await stat(log.file,{bigint:true}).catch(()=>undefined)
        if(f?.isFile() && f.size>=BigInt(SEARCH_SLICE_BYTES))
          return [f.dev,f.ino,f.size,f.ctimeNs,f.mtimeNs].join('/')
      }
      const stamp=await version()
      const read=async(signal:AbortSignal)=>{
        signal.throwIfAborted()
        const page=await readPage(engine,project.path,id,{
          before,signal,withGeneration:capability==='index',minItems:Infinity,
          maxBytes:SEARCH_SLICE_BYTES,firstChunkBytes:SEARCH_SLICE_BYTES,
        })
        signal.throwIfAborted()
        const hits=searchEvents(page.events,q,tools,SEARCH_HIT_LIMIT+1)
        return {hits,before:page.start,atStart:page.atStart,indexGeneration:page.indexGeneration}
      }
      // Crescer também muda a versão. Uma última linha antes incompleta e
      // fronteiras de compactação novas nunca herdam a resposta anterior.
      const scope=searchKey(info.engine,log?.file,id)
      const key=searchKey(req.authUser?.kind,req.authUser?.kind==='user'?req.authUser.id:null,
        owner,info.projectId,info.tabId,localId,info.generation,generation,stamp,before,q,tools,SEARCH_HIT_LIMIT)
      let {indexGeneration,...result}=stamp && process.env.CLAUDINEI_SEARCH_CACHE!=='0'
        ? await cache.get(scope,key,ctrl.signal,read) : await read(ctrl.signal)
      // Uma escrita entre o stat e a consulta do LRU não valida o resultado antigo.
      if(stamp && stamp!==await version())({indexGeneration,...result}=await read(ctrl.signal))
      const direct=log && generation && (await source())?.file===log.file &&
        await logGeneration(log.file,ctrl.signal).catch(()=>undefined)===generation
      ctrl.signal.throwIfAborted()
      if(req.authUser?.kind==='user'){
        const u=users.get(req.authUser.id)
        if(!u||!req.accessAllowed?.()||(!u.isAdmin&&!u.projectIds.includes(info.projectId)))
          return reply.code(403).send({error:'access_revoked'})
      }
      const current=deps.manager.get(localId)
      if(!current||current.projectId!==info.projectId||current.engine!==info.engine||current.tabId!==info.tabId||
        current.generation!==info.generation||account()!==owner||projects.get(info.projectId)?.path!==project.path||
        historyConversationId(deps.db,current,project.path,engine)!==id)
        return reply.code(409).send({error:'conversation_changed'})
      if(indexGeneration)return {...result,engineSessionId:id,unit:'index',generation:indexGeneration,direct:false}
      if(direct)return {...result,engineSessionId:id,unit:'byte',generation,direct:true}
      return result
    } catch (err) {
      if(ctrl.signal.aborted)return
      // Erro de leitura não é "chegou ao começo": a busca pararia ali e o que
      // vem antes ficaria sem resposta, sem aviso.
      // O Fastify roda sem logger (`req.log` é mudo): o erro vai ao console.
      console.error(`[busca] falha ao ler o histórico de ${localId}`, {code:(err as NodeJS.ErrnoException).code})
      return reply.code(500).send(fail('history_read_failed', 'não foi possível ler o histórico da conversa'))
    } finally {
      reply.raw.off('close',abort)
      req.raw.off('aborted',abort)
    }
  })
}
