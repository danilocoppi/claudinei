import {UserError} from '../user-error.js'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {allowPhoneUpload} from '../phone-deadline.js'
import {exceedsAnswerLimit} from '../remote-controls.js'
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {questionAnswers,answerCapabilities} from '../../../shared/questions.js'
import {withDictation} from '../../../shared/speech.js'
import type {SessionManager} from '../claude/manager.js'
import type {AuthService} from '../auth/index.js'
import {canAccessProject} from '../auth/guards.js'
import {questionFiles,maxFile,type QuestionFile} from '../question-files.js'
import {operationReceipts,fingerprint,type Receipt} from '../operation-receipts.js'

const binding = z.lazy(() => z.object({id:z.string().min(1),toolUseId:z.string().min(1),draftId:z.string().optional(),
  user:z.number().optional(),project:z.number().optional(),tab:z.string().optional(),
  generation:z.string().optional(),conversation:z.string().nullable().optional()}).strict())
type Binding=z.infer<typeof binding>
const file = z.lazy(() => z.object({binding,index:z.number().int().min(0),name:z.string().max(1024)}).strict())
const answer = z.lazy(() => z.object({picked:z.array(z.number().int().min(-1)),text:z.string(),dictated:z.boolean(),files:z.array(z.string().uuid()).max(4)}).strict())
const request = z.lazy(() => z.discriminatedUnion('action',[
  z.object({action:z.literal('remove'),binding,id:z.string().uuid()}).strict(),
  z.object({action:z.literal('receipt'),binding,operationId:z.string().uuid()}).strict(),
  z.object({action:z.literal('answer'),binding,operationId:z.string().uuid(),answers:z.array(answer)}).strict(),
  z.object({action:z.literal('dismiss'),binding,operationId:z.string().uuid()}).strict(),
]))
type Command=z.infer<typeof request>
type Principal={user:number;grant?:string;draftId?:string}
type Identity=Pick<FastifyRequest,'authUser'|'accessAllowed'|'headers'>
type Authenticate=(req:Identity,id:string,project:number)=>Principal|undefined
const binary='application/x-claudinei-answer'

export function registerQuestions(app:FastifyInstance,manager:SessionManager,dir:string,auth?:AuthService){
  const files=questionFiles(dir)
  app.addHook('onClose',async()=>files.close())
  const run=operationReceipts()
  const claims=new WeakMap<object,Set<string>>()
  const identities=new WeakMap<object,string>()
  function mount(parent:FastifyInstance,authenticate:Authenticate,phone:boolean,authorize?:(req:Identity)=>boolean){
    // Limites por formato, inclusive quando o HTTP chega em blocos.
    parent.register(async server=>{
      server.removeContentTypeParser('application/json')
      server.addContentTypeParser('application/json',{parseAs:'string',bodyLimit:512*1024},server.getDefaultJsonParser('error','error'))
      const url=phone?'/api/remote/phone/questions':'/api/questions'
      if(!server.hasContentTypeParser(binary))
        server.addContentTypeParser(binary,{parseAs:'buffer',bodyLimit:maxFile},(_req,data,done)=>done(null,data))

      function resolve(req:Identity,b:Binding){
        const s=manager.get(b.id)
        if(!s || manager.isShuttingDown?.()) return
        const who=authenticate(req,b.id,s.projectId)
        if(!who) return
        const owner=fingerprint([who.user,who.grant,b.id,s.projectId])
        const live=manager.liveSession(b.id)
        const pending=live?.pendingQuestion
        const matches=phone ? !!who.draftId && who.draftId===b.draftId :
          b.user===who.user && b.project===s.projectId && b.tab===s.tabId && b.generation===s.generation &&
          b.conversation===s.engineSessionId
        if(!matches || !live || !pending?.transport || pending.toolUseId!==b.toolUseId ||
           !['idle','starting','working','needs_attention'].includes(live.status) ||
           pending.expiresAt!=null && pending.expiresAt<=Date.now()) return {owner}
        if(!identities.has(live)) identities.set(live,randomUUID())
        const group=fingerprint([identities.get(live),s.projectId,b.id,s.tabId,s.generation,s.engineSessionId,live.sessionId,pending.toolUseId])
        const key=fingerprint([group,owner,pending.questions,pending.capabilities])
        return {owner,grant:who.grant,target:{live,pending,engine:s.engine,key,group}}
      }
      type Target=NonNullable<NonNullable<ReturnType<typeof resolve>>['target']>

      function deliver(target:Target,cmd:Extract<Command,{action:'answer'|'dismiss'}>,receipt:Receipt,valid:()=>boolean){
        const {live,pending,engine,key}=target
        const {id,toolUseId}=cmd.binding
        const taken=claims.get(live)??new Set<string>()
        if(taken.has(toolUseId)) return
        const groups:string[][]=[]
        let map:Record<string,string>|undefined
        const selected:QuestionFile[]=[]
        if(cmd.action==='answer'){
          if(cmd.answers.length!==pending.questions.length || !cmd.answers.length) return
          const parts:string[]=[]
          let marked=false
          for(const [index,a] of cmd.answers.entries()){
            const q=pending.questions[index]
            if(q.optional && !a.picked.length && !a.text && !a.files.length){groups.push([]);parts.push("");continue}
            const cap=answerCapabilities(engine,pending,q)
            const writing=a.picked.includes(-1)||!q.options.length
            if(new Set(a.picked).size!==a.picked.length || (!q.multiSelect && a.picked.length>1) ||
              (!writing && (a.text||a.files.length||a.dictated)) || (writing && !cap.freeText) ||
              (a.dictated && (!cap.dictation || !a.text.trim())) || (a.files.length && !cap.files)) return
            const labels:string[]=[]
            for(const n of a.picked){
              if(n===-1) continue
              if(!q.options[n]?.label?.trim()) return
              labels.push(q.options[n].label)
            }
            const refs:string[]=[]
            for(const ref of a.files){
              const entry=files.find(ref,key,index)
              if(!entry || selected.includes(entry) || selected.length===4) return
              selected.push(entry)
              refs.push(entry.path!)
            }
            if(writing){
              if(!a.text.trim()&&!refs.length) return
              const free=[a.text.trim(),...refs].filter(Boolean).join('\n')
              labels.push(withDictation(free,a.dictated&&!marked))
              marked ||= a.dictated
            }
            if(!labels.length) return
            groups.push(labels)
            parts.push(labels.join(', '))
          }
          map=questionAnswers(pending.questions,parts).answers
          if(phone?exceedsAnswerLimit(map):JSON.stringify(map).length>64000){receipt.reason='length';return}
        }
        // Reservar o pedido ou mover anexos antes de validar impediria a correção.
        if(map&&live.validateQuestionAnswer){
          try{live.validateQuestionAnswer(map,pending.questions.some(q=>q.multiSelect)?groups:undefined)}
          catch(err){
            if(err instanceof UserError)receipt.reason=err.code
            return
          }
        }
        if(!valid()) return
        files.commit(selected)
        claims.set(live,taken)
        taken.add(toolUseId)
        files.finish(target.group)
        receipt.state='accepted'
        // A confirmação é a escrita no canal do processo, sem inferir leitura pelo modelo.
        const written=(tool:string,ok:boolean)=>{
          if(tool!==toolUseId) return
          clearTimeout(timer)
          live.off('questionWrite',written)
          receipt.state=ok?'confirmed':'uncertain'
        }
        const timer=setTimeout(()=>written(toolUseId,false),15000)
        timer.unref()
        live.on('questionWrite',written)
        try {
          if(map&&pending.questions.some(q=>q.multiSelect)) manager.answerQuestion(id,map,groups)
          else if(map) manager.answerQuestion(id,map)
          else manager.dismissQuestion(id)
        }catch{written(toolUseId,false)}
      }

      const uploads=new WeakMap<FastifyRequest,{meta:z.infer<typeof file>;entry:QuestionFile}>()
      function release(req:FastifyRequest){
        const job=uploads.get(req)
        if(job){ files.discard(job.entry);uploads.delete(req) }
      }
      server.post(url,{
        onRequest:async(req,reply)=>{
          reply.header('Cache-Control','no-store')
          if(authorize && !authorize(req)) return reply.code(403).send({})
          if(req.headers['content-type']!==binary) {
            if(req.headers['content-type']?.split(';')[0]!=='application/json') return reply.code(415).send({})
            if(Number(req.headers['content-length'])>512*1024) return reply.code(413).send({})
            return
          }
          let meta:z.infer<typeof file>
          try{meta=file.parse(JSON.parse(decodeURIComponent(String(req.headers['x-question']))))}
          catch{return reply.code(400).send({})}
          const access=resolve(req,meta.binding)
          if(!access) return reply.code(403).send({})
          const t=access.target
          const q=t?.pending.questions[meta.index]
          if(!t||!q||claims.get(t.live)?.has(t.pending.toolUseId)) return reply.code(409).send({})
          const cap=answerCapabilities(t.engine,t.pending,q)
          if(!cap.freeText||!cap.files) return reply.code(409).send({})
          const size=Number(req.headers['content-length'])
          // Não reter a requisição, o socket nem o corpo depois da escrita.
          const identity:Identity={authUser:req.authUser,accessAllowed:req.accessAllowed,
            headers:{'x-remote-token':req.headers['x-remote-token']}}
          const {key,group}=t
          const entry=files.reserve(key,group,meta.index,size,
            ()=>resolve(identity,meta.binding)?.target?.key===key,access.grant,meta.binding.id)
          if(!entry) return reply.code(413).send({reason:size>maxFile?'size':'capacity'})
          if(phone)allowPhoneUpload(req.raw)
          uploads.set(req,{meta,entry})
        },
        onRequestAbort:async req=>release(req),onTimeout:async req=>release(req),onResponse:async req=>release(req),
      },async(req,reply)=>{
        const job=uploads.get(req)
        if(job){
          const {meta,entry}=job
          const valid=()=>{
            const t=resolve(req,meta.binding)?.target
            return !!t && t.key===entry.owner && !claims.get(t.live)?.has(t.pending.toolUseId) && !req.raw.aborted &&
              !reply.raw.destroyed
          }
          try{
            const result=await files.receive(entry,req.body as Buffer,meta.name,valid)
            if(typeof result==='number') return reply.code(result).send({})
            uploads.delete(req)
            return reply.code(201).send(result)
          }catch{return reply.code(409).send({})}
          finally{release(req)}
        }
        const parsed=request.safeParse(req.body)
        if(!parsed.success){
          const operationId=(req.body as {operationId?:string}|null)?.operationId
          return reply.code(400).send({operationId:z.string().uuid().safeParse(operationId).success?operationId:randomUUID(),state:'rejected'})
        }
        const cmd=parsed.data
        const access=resolve(req,cmd.binding)
        files.sweep()
        if(!access) return reply.code(403).send({})
        const {target,owner}=access
        if(cmd.action==='remove'){
          const entry=target && files.find(cmd.id,target.key)
          if(!entry) return reply.code(409).send({})
          files.discard(entry)
          return {ok:true}
        }
        const result=run(owner,cmd.operationId,cmd,cmd.action==='receipt'?undefined:receipt=>{
          if(target) deliver(target,cmd,receipt,()=>resolve(req,cmd.binding)?.target?.key===target.key)
        })
        if(cmd.action==='receipt' && result.reason==='unknown') return reply.code(409).send({reason:'unknown'})
        return reply.code(result.state==='rejected'?(result.reason==='length'?413:409):200).send(result)
      })
    })
  }
  mount(app,(req,_id,project)=>{
    const identity=req.authUser
    if(identity?.kind==='service'||req.accessAllowed&&!req.accessAllowed()) return
    if(!identity) return auth ? undefined : {user:0}
    const user=auth?.users.get(identity.id)
    if(!user||user.id!==identity.id||!canAccessProject({...user,kind:'user'},project)) return
    return {user:identity.id}
  },false)
  return Object.assign((server:FastifyInstance,authenticate:Authenticate,authorize:(req:Identity)=>boolean)=>
    mount(server,authenticate,true,authorize),{revoke:files.revoke})
}
