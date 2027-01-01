import {grantOptions} from './plan.js'
import {z} from 'zod'
import type {FastifyInstance} from 'fastify'
import type {Db} from '../db.js'
import type {createWorkflows} from '../workflows.js'
import {protectedWrite} from '../private-card.js'
import {tabsFor,resolveDefault} from '../tabs/store.js'
import {bundle,checkCode} from './code.js'

function createSchemas() {
  const id=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/)
  const editor=z.discriminatedUnion('action',[
    z.strictObject({action:z.literal('discard'),id,hash}),
    z.strictObject({action:z.literal('restore'),id,revision:z.number().int().positive()}),
    z.strictObject({action:z.literal('archive'),id,revision:z.number().int().positive()}),
    z.strictObject({action:z.literal('check'),files:bundle}),
    z.strictObject({action:z.literal('draft'),files:bundle,id:id.optional(),hash:hash.optional()}),
    z.strictObject({action:z.literal('import'),folder:z.string().max(64)}),
    z.strictObject({action:z.literal('open'),id}),
    z.strictObject({action:z.literal('approve'),id,hash,grant:grantOptions.optional()}),
    z.strictObject({action:z.literal('trial'),id,hash,answers:z.record(z.string().max(80),z.string().max(4000))}),
    z.strictObject({action:z.literal('toggle'),id,revision:z.number().int().positive(),enabled:z.boolean()}),
  ])
  const requester={projectId:z.number().int().positive(),engine:z.string().max(50),tabId:id.optional()}
  const tools=z.discriminatedUnion('action',[
    z.strictObject({...requester,action:z.literal('propose'),files:bundle}),
    z.strictObject({...requester,action:z.literal('runs')}),
  ])
  return { editor, tools }
}
let cached: ReturnType<typeof createSchemas> | undefined
const schemas = () => cached ??= createSchemas()

type Options={authenticated?:()=>boolean;secure:boolean;allowed:(id:number,p:number)=>boolean}
export function registerCode(app:FastifyInstance,db:Db,opts:Options,service:ReturnType<typeof createWorkflows>){
  const {code}=service
  const enabled=()=>process.env.CLAUDINEI_WORKFLOWS!=='0' && (opts.authenticated?.()??true)
  app.post('/api/projects/:project/workflows/code',{bodyLimit:128*1024},async(r,reply)=>{
    reply.header('Cache-Control','no-store')
    const project=Number((r.params as {project:string}).project)
    if(r.authUser?.kind!=='user'||!r.authUser.isAdmin||!Number.isSafeInteger(project)||
      !r.accessAllowed?.()||!opts.allowed(r.authUser.id,project)||!protectedWrite(r,opts.secure)||!enabled())
      return reply.code(403).send({error:'forbidden'})
    const s={project,owner:r.authUser.id}
    const parsed=schemas().editor.safeParse(r.body)
    if(!parsed.success)return reply.code(400).send({error:'invalid'})
    const q=parsed.data
    try{
      switch(q.action){
        case 'restore':code.restore(s,q.id,q.revision);return {ok:true}
        case 'archive':code.archive(s,q.id,q.revision);return {ok:true}
        case 'discard':code.discard(s,q.id,q.hash);return {ok:true}
        case 'check':return await checkCode(q.files)
        case 'draft':{
          const d=await code.draft(s,q.files,q.id,q.hash)
          return code.read(s,d.id)
        }
        case 'import':return code.read(s,(await code.sync(s,q.folder)).id)
        case 'open':{
          const d=code.read(s,q.id)
          if(d.origin)await code.sync(s,d.origin)
          return code.read(s,q.id)
        }
        case 'approve':return code.approve(s,q.id,q.hash,q.grant)
        case 'trial':return await service.trial(s,q.id,q.hash,q.answers)
        case 'toggle':code.toggle(s,q.id,q.revision,q.enabled);return {ok:true}
      }
    }catch(e){return reply.code(409).send({error:e instanceof Error&&e.message==='draftLimit'?'Draft limit reached. Ask an administrator to discard unused workflow drafts.':'conflict'})}
  })

  // O Hermes só recebe diagnóstico da proposta e estado de execuções vinculadas.
  // Nunca recebe fontes salvas, respostas, dados das tarefas ou decisões.
  app.post('/api/hermes/workflows',{bodyLimit:128*1024},async(r,reply)=>{
    reply.header('Cache-Control','no-store')
    if(r.authUser?.kind!=='service'||!enabled())return reply.code(403).send({error:'forbidden'})
    const parsed=schemas().tools.safeParse(r.body)
    if(!parsed.success)return reply.code(400).send({error:'invalid'})
    const q=parsed.data
    const tab=q.tabId??resolveDefault(db,q.projectId,q.engine)
    const valid=()=>enabled()&&tabsFor(db,q.projectId).some(t=>t.state!=='removed'&&t.engine===q.engine&&t.tabId===tab)
    if(!tab||!valid())return reply.code(403).send({error:'terminal'})
    if(q.action==='runs'){
      const runs=db.prepare(`SELECT id, json_extract(snapshot,'$.state') AS state,
        json_extract(snapshot,'$.step') AS step,json_extract(snapshot,'$.updated') AS updated
        FROM flow_runs WHERE project=? AND json_extract(snapshot,'$.plan.code.tabId')=? ORDER BY rowid DESC LIMIT 40`)
        .all(q.projectId,tab)
      return {runs}
    }
    try{
      const {id,hash,issue}=await code.propose(q.projectId,tab,q.files,valid)
      return {id,hash,issue}
    }catch(e){return reply.code(409).send({error:e instanceof Error&&e.message==='draftLimit'?'Draft limit reached. Ask an administrator to discard unused workflow drafts.':'conflict'})}
  })
}
