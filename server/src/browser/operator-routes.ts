import {loginReason,type BrowserLogins} from './login.js'
import {protectedWrite} from '../private-card.js'
import {decide} from './files.js'
import {network,networkText,destination} from './network.js'
import {createReadStream,lstatSync} from 'node:fs'
import {parseRange} from '../routes/files.js'
import {exportTest,replay,recording} from './steps.js'
import {summary,type Recordings} from './recordings.js'
// As rotas do operador sobre a aba do terminal: listar as abas abertas (só dos
// projetos a que ele tem acesso), abrir ou reaproveitar e fechar. Todas com
// `requireProjectAccess`; a tela e o bastão vão pelo WebSocket (Task 10).
import type { FastifyInstance } from 'fastify'
import type { ProjectsService } from '../projects.js'
import { canAccessProject } from '../auth/guards.js'
import type { BrowserHost } from './host.js'
import type { TerminalKey } from './types.js'
import { sendBrowserError, terminalOf, type BrowserRouteDeps } from './hermes-routes.js'

export interface BrowserOperatorRouteDeps {
  logins?:BrowserLogins;secure?:boolean
  records:Recordings
  host: BrowserHost
  projects: ProjectsService
  openTab: BrowserRouteDeps['openTab']
  /** As abas abertas agora. */
  listTabs(): TerminalKey[]
}

export function registerBrowserOperatorRoutes(app: FastifyInstance, d: BrowserOperatorRouteDeps): void {
  app.post('/api/projects/:id/terminals/:engine/browser/login',async(req,reply)=>{
    reply.header('Cache-Control','no-store')
    const u=req.authUser
    if(!d.logins||u?.kind!=='user'||!u.isAdmin||!req.accessAllowed?.()||!protectedWrite(req,!!d.secure))
      return reply.code(403).send({error:'forbidden'})
    const {id,engine}=req.params as Record<string,string>
    const key=terminalOf(req,reply,d.projects,id,engine)
    if(!key)return
    const tab=d.host.existingTab(key)
    if(!tab)return reply.code(409).send({error:'changed'})
    try{return {state:await d.logins.operator(tab,u.id,u.username,req.accessAllowed)}}
    catch(e){return reply.code(409).send({error:loginReason(e)})}
  })
  app.post('/api/projects/:id/terminals/:engine/browser/file',{bodyLimit:51*1024*1024},async(req,reply)=>{
    const {id,engine}=req.params as Record<string,string>
    const key=terminalOf(req,reply,d.projects,id,engine)
    if(!key)return
    if(req.authUser&&req.authUser.kind!=='user')return reply.code(403).send({error:'forbidden'})
    const tab=d.host.existingTab(key)
    if(!tab)return reply.code(404).send({error:'no_tab'})
    reply.header('Cache-Control','private, no-store')
    try{
      const user=req.authUser
      if((req.body as {action?:string})?.action!=='inspect')
        tab.baton.operatorAct({userId:user?.id??null,name:user?.username??'operator'})
      let body=req.body as Record<string,unknown>
      const files:{name:string;buffer:Buffer;mimeType:string}[]=[]
      if(req.isMultipart?.()){
        let total=0
        body={action:'device'}
        for await(const part of req.parts({limits:{files:12,fileSize:50*1024*1024,fields:1}})){
          if(part.type==='field'){if(part.fieldname==='ticket')body.ticket=part.value;continue}
          const buffer=await part.toBuffer()
          total+=buffer.length
          if(part.file.truncated||total>50*1024*1024)throw Error('size')
          files.push({name:part.filename,buffer,mimeType:part.mimetype})
        }
      }
      const result=await decide(tab,d.projects.get(key.projectId)!.path,body,files)
      if(result&&!result.data)return result
      if(result)return reply.type('application/octet-stream').header('X-Content-Type-Options','nosniff')
        .header('Content-Disposition',`attachment; filename="${result.name.replace(/[^ -~]/g,'_')}"; filename*=UTF-8''${encodeURIComponent(result.name)}`).send(result.data)
      return {ok:true}
    }catch(e){
      const reason=(e as Error).message
      const code=(e as {code?:string}).code
      const size=code==='FST_REQ_FILE_TOO_LARGE'||code==='FST_FILES_LIMIT'
      const error=size?'size':['type','size','folder','expired'].includes(reason)?reason:'file_unavailable'
      return reply.code(409).send({error})
    }
  })
  app.post('/api/projects/:id/terminals/:engine/browser/network',async(req,reply)=>{
    const {id,engine}=req.params as Record<string,string>
    const key=terminalOf(req,reply,d.projects,id,engine)
    if(!key)return
    const tab=d.host.existingTab(key)
    if(!tab)return reply.code(404).send({error:'no_tab'})
    const body=req.body as {viewer:string;detail?:number;stop?:boolean}
    if(!/^[a-f0-9-]{36}$/.test(body?.viewer))return reply.code(400).send({error:'bad_args'})
    reply.header('Cache-Control','private, no-store')
    const rows=await network(tab,body.viewer,body.detail,body.stop)
    return {rows,console:body.stop?[]:tab.consoleMessages().map(e=>({...e,text:networkText(e.text),url:destination(e.url)}))}
  })
  const base='/api/projects/:id/terminals/:engine/browser/records'
  const replaying=new WeakSet<object>()
  for(const suffix of ['','/:record','/:record/:action']){
    app.route({method:['GET','POST','DELETE'],url:base+suffix,handler:async(req,reply)=>{
      const {id,engine,record,action}=req.params as Record<string,string>
      const key=terminalOf(req,reply,d.projects,id,engine)
      if(!key)return
      reply.header('Cache-Control','private, no-store')
      const tab=d.host.existingTab(key)
      if(!record&&req.method==='GET'){
        return d.records.list(key).map(r=>({initial:r.steps[0]?.initial,id:r.id,since:r.since,bytes:r.bytes,duration:r.duration,hasVideo:!!r.video,count:r.steps.length,issues:r.issues.length}))
      }
      if((record==='start'||record==='stop')&&req.method==='POST'){
        if(!tab||replaying.has(tab))return reply.code(409).send({error:'unavailable'})
        try{
          if(record==='start')return {since:await d.records.start(tab)}
          return {id:(await d.records.stop(tab)).id}
        }catch{return reply.code(409).send({error:'recording_failed'})}
      }
      const item=d.records.get(key,record)
      if(!item)return reply.code(404).send({error:'missing'})
      if(req.method==='DELETE'&&!action){
        d.records.remove(key,record)
        return reply.code(204).send()
      }
      if(req.method==='POST'&&action==='replay'){
        if(!tab||recording(tab)||replaying.has(tab)||tab.baton.state().kind==='agent')return reply.code(409).send({error:'busy'})
        const user=req.authUser?.kind==='user'?req.authUser:null
        tab.baton.operatorAct({userId:user?.id??null,name:user?.username??'operator'})
        replaying.add(tab)
        const allowed=req.accessAllowed
        const login=user?.isAdmin&&allowed&&d.logins&&protectedWrite(req,!!d.secure)
          ?(s:typeof item.steps[number])=>d.logins!.replay(tab,s,user.id,allowed):undefined
        const choice=(req.body as {choice?:string})?.choice
        try{return await replay(tab,item.steps,login,choice==='open'||choice==='confirm'?choice:undefined)}finally{replaying.delete(tab)}
      }
      if(req.method!=='GET')return reply.code(405).send()
      if(action==='test'){
        reply.header('Content-Disposition','attachment; filename="browser.cjs"')
        return reply.type('text/plain').send(exportTest(item.steps))
      }
      if(action==='summary')return {text:summary(item,false),images:item.images}
      if(action!=='video'||!item.video)return reply.code(404).send()
      const size=lstatSync(item.video).size
      const range=parseRange(req.headers.range,size)
      reply.header('Accept-Ranges','bytes')
      reply.type(item.video.endsWith('.mp4')?'video/mp4':'video/webm')
      if(range==='unsatisfiable')return reply.header('Content-Range','bytes */'+size).code(416).send()
      if(range){
        reply.header('Content-Range',`bytes ${range.start}-${range.end}/${size}`)
        reply.header('Content-Length',range.end-range.start+1)
        return reply.code(206).send(createReadStream(item.video,range))
      }
      return reply.header('Content-Length',size).send(createReadStream(item.video))
    }})
  }

  app.get('/api/browser/tabs', async (req) => ({
    tabs: d.listTabs()
      .filter((k) => canAccessProject(req.authUser, k.projectId))
      .map((k) => ({ ...k })),
  }))

  app.post('/api/projects/:id/terminals/:engine/browser', async (req, reply) => {
    const p = req.params as { id: string; engine: string }
    const key = terminalOf(req, reply, d.projects, p.id, p.engine)
    if (!key) return reply
    try {
      await d.openTab(key, 'operator')
      return { ok: true }
    } catch (err) {
      // Sem Chromium: 503 com o comando de instalação (a coluna mostra o texto).
      return sendBrowserError(reply, err, 'abrir a aba')
    }
  })

  app.delete('/api/projects/:id/terminals/:engine/browser', async (req, reply) => {
    const p = req.params as { id: string; engine: string }
    const key = terminalOf(req, reply, d.projects, p.id, p.engine)
    if (!key) return reply
    try {
      // Sem motivo: é o operador (`closed_by_user`). Sem aba, no-op.
      await d.host.closeTab(key)
      return reply.code(204).send()
    } catch (err) {
      return sendBrowserError(reply, err, 'fechar a aba')
    }
  })
}
