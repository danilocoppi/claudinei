import { randomUUID } from 'node:crypto'
import { open,realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../db.js'
import { generationOf, migrated } from '../tabs/store.js'
import { createUsersService } from '../auth/users.js'
import { canAccessProject } from '../auth/guards.js'
import { getEngine } from '../engine/index.js'
import { claudeConfigDir } from '../engine/claude-engine.js'
import { acpHistoryRoot } from '../engine/acp/history.js'
import { kimiHomeFor } from '../engine/kimi/kimi-home.js'
import { searchRollout } from '../engine/codex/search-rollout.js'
import { readRolloutPage, parseRolloutLines } from '../engine/codex/rollout.js'
import { codexMetadata } from '../engine/codex/codex-metadata.js'
import { codexInstallation } from '../engine/codex/codex-app-server.js'
import { readPage } from '../history-page.js'
import { readSearchIndex } from '../engine/opencode/opencode-engine.js'
import { WINDOW_BYTES, readLogWindow, readIndexWindow, type LogSource, type WindowQuery } from '../history-window.js'
import { snapshot, logGeneration, indexGeneration } from '../history-generation.js'
import { searchEvents, searchableBlocks, type SearchHit } from '../history-search.js'
import { searchKey } from '../search-cache.js'

const selector=z.string().min(1).max(160).optional()
const input=z.object({
  q:z.string().trim().min(2).max(200), tools:z.boolean().default(false),
  projectId:z.number().int().positive().optional(),localId:selector,engine:selector,tabId:selector,
  since:z.number().int().nonnegative().optional(),cursor:z.string().uuid().optional()
}).strict()
type Query=z.infer<typeof input>
interface Source {
  projectId:number;localId:string|null;engine:string;tabId:string|null;thread:string;path:string
}
type Location={start:number;end:number;occurrence:number;digest:string;at?:number}
type Visit={owner:number;tools:boolean;source:Source;epoch:string;execution?:string;target:WindowQuery;location:Location;expires:number}
type Hit={tabName?:string;visitId:string;occurrence:number;projectId:number;localId:string|null;engine:string;tabId:string|null;pos:number;snippet:string;at?:number}
type Cursor={key:string;sources:Source[]; index:number; before?:number;skip:number; stamp?:string
  failed:Set<number>;partial:Set<number>;expires:number}
const MAX_HITS=50, CHUNK=512*1024
// Um leitor por pesquisa, dois no processo. A espera também é cancelável.
let active=0
const queue=new Set<()=>void>()
async function slot<T>(signal:AbortSignal,fn:()=>Promise<T>){
  signal.throwIfAborted()
  if(active>=2){
    if(queue.size>=24)throw Error('busy')
    await new Promise<void>((ok,fail)=>{
      const enter=()=>{queue.delete(enter);signal.removeEventListener('abort',cancel);ok()}
      const cancel=()=>{queue.delete(enter);fail(signal.reason)}
      queue.add(enter)
      signal.addEventListener('abort',cancel,{once:true})
    })
  }else active++
  try{signal.throwIfAborted();return await fn()}
  finally{
    const next=queue.values().next().value
    if(next)next()
    else active--
  }
}

// As únicas fontes são vínculos do banco. O filtro de acesso antecede
// a ordenação e os limites para não denunciar conversas de outro projeto.
function sources(db:Db,q:Query,allowed:number[]|null){
  const tabs=migrated(db)
  const tab=tabs?'tab_id':'NULL'
  const sql=`WITH history AS (
    SELECT project_id,engine,${tab} AS tab,claude_session_id AS thread,local_id,updated_at AS stamp
      FROM sessions WHERE claude_session_id IS NOT NULL AND fork_source IS NULL
    UNION ALL SELECT project_id,engine,${tab},thread_id,NULL,seen_at FROM ${tabs?'project_threads_v2':'project_threads'}
  ) SELECT h.project_id AS projectId,h.engine,h.tab AS tabId,h.thread,h.local_id AS localId,p.path
    FROM history h JOIN projects p ON p.id=h.project_id
    WHERE NOT EXISTS(SELECT 1 FROM side_threads st WHERE st.engine=h.engine AND st.thread_id=h.thread)
    AND (? IS NULL OR project_id IN (SELECT value FROM json_each(?)))
    AND (? IS NULL OR project_id=?) AND (? IS NULL OR h.engine=?)
    AND (? IS NULL OR tab=?) AND (? IS NULL OR local_id=?)
    ORDER BY local_id IS NULL,stamp DESC,project_id,h.engine,tab,thread,local_id`
  const params=[allowed?JSON.stringify(allowed):null,q.projectId,q.engine,q.tabId,q.localId].flatMap(x=>[x??null,x??null])
  const list:Source[]=[],seen=new Set<string>()
  for(const row of db.prepare(sql).iterate(...params) as Iterable<Source>){
    const key=JSON.stringify([row.projectId,row.tabId,row.engine,row.thread])
    if(!seen.has(key)){seen.add(key);list.push(row)}
    if(list.length>4096)break
  }
  return list
}

async function sourceOf(s:Source,signal:AbortSignal,tools:boolean):Promise<LogSource|null>{
  if(!/^[\w-]{1,256}$/.test(s.thread))throw Error('thread')
  const engine=getEngine(s.engine)
  if(!engine.acp && s.thread.length>200)throw Error('thread')
  if(s.engine==='opencode')return null
  if(s.engine==='codex'){
    const file=await searchRollout(s.thread)
    if(file)return {engine:'codex',file,parse:parseRolloutLines}
  }else if((s.engine==='claude'||s.engine==='kimi'||engine.acp)&&typeof engine.historyWindow==='function'){
    const source=await engine.historyWindow(s.path,s.thread,signal,'cached')
    if(source){
      const root=engine.acp?acpHistoryRoot():s.engine==='claude'?claudeConfigDir():kimiHomeFor(s.path)
      if((await realpath(source.file)).startsWith(await realpath(root)+sep))return source
    }
  }
  throw Error('missing')
}

function indexed(s:Source,signal:AbortSignal){
  const all=readSearchIndex(s.path,s.thread,signal)
  return {all,generation:indexGeneration(JSON.stringify(['search',s.path,s.thread]),all)}
}
function indexPage(s:Source,signal:AbortSignal){
  const {all,generation}=indexed(s,signal)
  return {indexGeneration:generation,events:all.map((e,pos)=>({...e,pos})),start:0,atStart:true}
}
async function slice(s:Source,c:Cursor,q:Query,signal:AbortSignal){
  const file=(await sourceOf(s,signal,q.tools))?.file
  // Congela a borda da primeira fatia, inclusive quando a próxima página
  // repete essa fatia com skip. Acrescentar ao fim não desloca o prefixo.
  let stamp:string|undefined
  if(file){
    const fd=await open(file,'r')
    try{
      if(!(await fd.stat()).isFile())throw Error('missing')
      const current=await snapshot(file,fd,signal)
      stamp=current.generation
      if(c.stamp && c.stamp!==stamp)throw Error('changed')
      c.before??=current.size
    }finally{await fd.close()}
  }
  signal.throwIfAborted()
  const opts={signal,before:c.before,maxBytes:CHUNK,firstChunkBytes:CHUNK,minItems:Infinity,withGeneration:true}
  const page= !file ? indexPage(s,signal) : s.engine==='codex' ? await readRolloutPage(file,opts,q.tools)
    : await readPage(getEngine(s.engine),s.path,s.thread,opts)
  signal.throwIfAborted()
  const now=stamp??page.indexGeneration
  if(c.stamp && now!==c.stamp)throw Error('changed')
  if(!page.atStart&&page.start===c.before)throw Error('stalled')
  const locations=new Map<SearchHit,Location>()
  let previous='',digest=''
  const hits=searchEvents(page.events,q.q,q.tools,c.skip+MAX_HITS+1,{
    since:q.since, locate(hit,text,start,end,occurrence,at){
      if(text!==previous){previous=text;digest=searchKey(text)}
      locations.set(hit,{start,end,occurrence,at,digest})
    },
  }).slice(c.skip)
  const generation=now
  if(file&&stamp!==await logGeneration(file,signal))throw Error('changed')
  return {hits,locations,generation,stamp:now,page}
}

// A referência autoriza só o histórico vinculado. As bordas ficam no
// servidor, sem aceitar caminho, sessão ou posição fornecidos pelo cliente.
type Edge={direction:'before'|'after';pos:number}
async function readMatch(v:Visit,signal:AbortSignal,edge?:Edge){
  const {source:s,location:{start,end,digest}}=v
  const q:WindowQuery=edge?{...edge,generation:v.target.generation,limit:v.target.limit}:v.target
  const src=await sourceOf(s,signal,v.tools)
  const local=s.localId??'archive:'+s.projectId
  let page
  if(src)page=await readLogWindow(src,local,s.thread,q,signal)
  else{
    const {all,generation}=indexed(s,signal)
    page=await readIndexWindow(all,local,s.thread,generation,q)
  }
  if(page.status==='stale')return {status:'changed'}
  if(page.status!=='ok')return {status:'unavailable'}
  const window={...page,engineSessionId:s.thread,direct:!!src,unit:src?'byte':'index'}
  if(edge)return {status:'ok',page:window}
  if(!page.target)return {status:'unavailable'}
  const event=page.events.filter(e=>e.pos===page.target!.pos)[page.target.eventIndex]
  const block=event&&searchableBlocks(event,true).find(b=>b.blockIndex===q.blockIndex&&b.field===q.field&&b.toolUseId===q.toolUseId)
  if(!block||searchKey(block.text)!==digest)return {status:'changed'}
  const text=block.text
  return {status:'ok',page:window,execution:v.execution,offset:start,field:block.field,role:event.kind,
    before:(start>32768?'…':'')+text.slice(Math.max(0,start-32768),start),
    match:text.slice(start,end),after:text.slice(end,end+32768)+(text.length>end+32768?'…':'')}
}

export function registerTerminalSearch(app:FastifyInstance,db:Db){
  const users=createUsersService(db)
  const cursors=new Map<string,Cursor>()
  // A foto ordenada não autoriza abrir uma conversa que deixou de ser
  // daquele projeto depois da primeira página.
  const tab=migrated(db)
  const linked=db.prepare(`SELECT 1 FROM projects p WHERE p.id=@projectId AND p.path=@path
    AND NOT EXISTS(SELECT 1 FROM side_threads WHERE engine=@engine AND thread_id=@thread) AND (
    EXISTS(SELECT 1 FROM sessions WHERE project_id=p.id AND engine=@engine AND local_id=@localId
      AND claude_session_id=@thread AND fork_source IS NULL AND ${tab?'tab_id IS @tabId':'@tabId IS NULL'})
    OR (@localId IS NULL AND EXISTS(SELECT 1 FROM ${tab?'project_threads_v2':'project_threads'}
      WHERE project_id=p.id AND thread_id=@thread AND engine=@engine AND ${tab?'tab_id IS @tabId':'@tabId IS NULL'}))
  )`)
  const names=tab?db.prepare('SELECT name FROM terminal_tabs WHERE tab_id=? AND project_id=?').pluck():null
  const visits=new Map<string,Visit>()
  const edges=new Map<string,Edge & {visitId:string}>()
  function cursor(visitId:string,direction:Edge['direction'],pos:number|null){
    if(pos===null)return
    if(edges.size>=2048)edges.delete(edges.keys().next().value!)
    const id=randomUUID()
    edges.set(id,{visitId,direction,pos})
    return id
  }
  const execution=(s:Source)=>s.localId?generationOf(db,s.localId):undefined
  const codexEpoch=()=>searchKey(codexMetadata.revision(),codexInstallation())
  app.post('/api/search/terminals/visit',async(req,reply)=>{
    reply.header('Cache-Control','no-store')
    const body=z.object({visitId:z.string().uuid(),cursor:z.string().uuid().optional()}).strict().safeParse(req.body)
    const unavailable={status:'unavailable'}
    if(!body.success)return unavailable
    const {visitId,cursor:token}=body.data
    const ref=visits.get(visitId)
    const edge=token?edges.get(token):undefined
    if(token&&edge?.visitId!==visitId)return unavailable
    if(!ref||ref.expires<=Date.now())return unavailable
    const s=ref.source,user=req.authUser
    const allowed=()=>{
      if(!user)return !ref.owner
      if(user.kind!=='user'||ref.owner!==user.id||!req.accessAllowed?.())return false
      const current=users.get(user.id)
      return current&&(current.isAdmin||current.projectIds.includes(s.projectId)&&canAccessProject(user,s.projectId))
    }
    const same=()=>linked.get(s)&&execution(s)===ref.execution&&(s.engine!=='codex'||ref.epoch===codexEpoch())
    const ctrl=new AbortController()
    const abort=()=>ctrl.abort()
    reply.raw.once('close',abort)
    req.raw.once('aborted',abort)
    try{
      return await slot(ctrl.signal,async()=>{
        if(!allowed())return unavailable
        if(!same())return {status:'changed'}
        const result=await readMatch(ref,ctrl.signal,edge)
        if(!allowed()||ref.expires<=Date.now()||visits.get(visitId)!==ref)return unavailable
        if(!same())return {status:'changed'}
        if(!result.page)return result
        const response={...result,beforeCursor:cursor(visitId,'before',result.page.previous),
          afterCursor:cursor(visitId,'after',result.page.next)}
        return Buffer.byteLength(JSON.stringify(response))<=WINDOW_BYTES?response:unavailable
      })
    }catch{return unavailable}
    finally{reply.raw.off('close',abort);req.raw.off('aborted',abort)}
  })
  app.post('/api/search/terminals',async(req,reply)=>{
    reply.header('Cache-Control','no-store')
    const body=input.safeParse(req.body)
    if(!body.success)return reply.code(400).send({error:'invalid_search'})
    const {cursor,...q}=body.data
    const user=req.authUser
    const owner=user?.kind==='user'?user.id:0
    const permissions=()=>{
      if(!owner)return null
      const u=users.get(owner)
      if(!u||!req.accessAllowed?.())return []
      return u.isAdmin?null:u.projectIds.filter(id=>canAccessProject(user,id))
    }
    const now=Date.now()
    for(const [id,v] of visits){
      if(v.expires>now)break
      visits.delete(id)
    }
    for(const [id,c] of cursors)if(c.expires<=now)cursors.delete(id)
    const allowed=permissions()
    // Só prenda a busca à conta do Codex se ela participa da seleção autorizada.
    // As páginas seguintes continuam presas ao conjunto de fontes original.
    const saved=cursor?cursors.get(cursor):undefined
    if(cursor&&!saved)return reply.code(409).send({error:'expired'})
    const list=saved?.sources??sources(db,q,allowed)
    const account=list.some(s=>s.engine==='codex')?codexEpoch:()=>''
    const epoch=account()
    const key=searchKey(owner,q.q,q.tools,q.since,q.engine,q.tabId,q.projectId,q.localId,epoch)
    const c:Cursor=saved??{
      key,sources:list,index:0,skip:0,failed:new Set(),partial:new Set(),expires:0,
    }
    if(c.key!==key)return reply.code(409).send({error:'expired'})
    if(cursor)cursors.delete(cursor)
    const ctrl=new AbortController(),signal=ctrl.signal
    const abort=()=>ctrl.abort()
    reply.raw.once('close',abort)
    req.raw.once('aborted',abort)
    const hits:Hit[]=[]
    let chunks=0
    const limit=Math.min(4096,c.sources.length)
    const advance=()=>{c.index++;c.before=undefined;c.stamp=undefined;c.skip=0}
    try{
      const start=performance.now()
      for(let step=0;step<8 && c.index<limit && hits.length<MAX_HITS;step++){
        const s=c.sources[c.index]
        const access=permissions()
        if(access&&!access.includes(s.projectId)){advance();continue}
        try{
          const run=execution(s)
          const r=await slot(signal,async()=>{
            const accessNow=permissions()
            if((accessNow&&!accessNow.includes(s.projectId))||!linked.get(s))throw Error('changed')
            return slice(s,c,q,signal)
          })
          if(!linked.get(s)||execution(s)!==run)throw Error('changed')
          signal.throwIfAborted()
          const after=permissions()
          if(after&&!after.includes(s.projectId)){advance();continue}
          chunks++
          const take=r.hits.slice(0,Math.min(MAX_HITS-hits.length,500-c.skip))
          const tabName=s.tabId&&take.length?names?.get(s.tabId,s.projectId) as string|undefined:undefined
          for(const h of take){
            const {snippet,...address}=h
            const location=r.locations.get(h)!
            const visitId=randomUUID()
            if(visits.size>=8192)visits.delete(visits.keys().next().value!)
            visits.set(visitId,{owner,tools:q.tools,source:s,location,execution:run,epoch,expires:Date.now()+900000,
              target:{...address,generation:r.generation,direction:'around',limit:20}})
            hits.push({localId:s.localId,projectId:s.projectId,engine:s.engine,tabName,
              tabId:s.tabId,pos:h.pos,snippet,at:location.at,occurrence:location.occurrence,visitId})
          }
          c.stamp=r.stamp
          if(take.length<r.hits.length){
            c.skip+=take.length
            if(c.skip<500)break
            c.partial.add(c.index)
          }
          c.skip=0
          if(r.page.atStart)advance()
          else c.before=r.page.start
        }catch{
          if(signal.aborted)return
          if(c.before!==undefined||c.skip)c.partial.add(c.index)
          else c.failed.add(c.index)
          advance()
        }
        if(performance.now()-start>=40)break
        await setImmediate()
      }
      if(signal.aborted)return
      const current=permissions()
      if(owner&&!req.accessAllowed?.())return reply.code(403).send({error:'access_revoked'})
      if(account()!==epoch)return reply.code(409).send({error:'expired'})
      const visible=(s:{projectId:number})=>!current||current.includes(s.projectId)
      let total=0,checked=0,failed=0,partial=false
      c.sources.forEach((s,i)=>{
        if(!visible(s))return
        total++
        if(i<c.index)checked++
        if(c.failed.has(i))failed++
        if(c.partial.has(i)||i>=limit)partial=true
      })
      const next=c.index<limit&&c.sources.slice(c.index,limit).some(visible)?randomUUID():undefined
      if(next){
        if(cursors.size>=32)cursors.delete(cursors.keys().next().value!)
        c.expires=Date.now()+120000
        cursors.set(next,c)
      }
      return {hits:hits.filter(visible),chunks,total,checked,failed,partial,next,allowed:current}
    }finally{
      reply.raw.off('close',abort)
      req.raw.off('aborted',abort)
    }
  })
}
