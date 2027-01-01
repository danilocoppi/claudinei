import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import {withDictation,splitDictation} from '../../../shared/speech.js'
import {UserError} from '../user-error.js'
import type {CheckGuidance,GuidanceLink} from '../queue/guidance.js'
import type {GuidanceChoice,GuidanceSource,GuidanceTarget} from '../../../shared/guidance.js'
import {canAccessProject} from '../auth/guards.js'
import type {AuthUser} from '../auth/plugin.js'
import type {AuthService} from '../auth/index.js'
import type {SessionInfo,SessionManager} from '../claude/manager.js'
import type {Db} from '../db.js'
import {getEngine} from '../engine/index.js'
import {fingerprint,operationReceipts} from '../operation-receipts.js'
import type {OperatorQueueService} from '../queue/operator-queue.js'
import {createTasksService} from '../tasks.js'
import {executionLinks,matches,same} from './execution-links.js'

const id=z.string().min(1).max(512)
const source=z.union([
  z.object({task:z.number().int().positive(),attempt:id}).strict(),
  z.object({localId:id,generation:id,childId:id,parentMessage:z.literal(true).optional(),tabId:id.optional(),conversation:id.optional()}).strict(),
])
const address={source,target:z.enum(['executor','manager']),operationId:z.string().uuid()}
const request=z.lazy(() => z.discriminatedUnion('action',[
  z.object({action:z.literal('resolve'),source}).strict(),
  z.object({action:z.literal('receipt'),...address}).strict(),
  z.object({action:z.literal('send'),...address,binding:z.string().length(64),text:z.string().max(16000).refine(s=>!!s.trim())}).strict(),
]))

type Deps={db:Db;auth?:AuthService;manager:SessionManager}
type Resolution={choice:GuidanceChoice;session?:SessionInfo;child?:string;initialBinding?:string}
const offline:Resolution={choice:{capability:'unavailable',reason:'offline'}}
const view=(reason:'native'|'finished'|'permission'|'busy'|'unsupported'|'disabled'):Resolution=>({choice:{capability:'view',reason}})

export function registerGuidance(app:FastifyInstance,{db,auth,manager}:Deps,queueFor:(tab:string)=>OperatorQueueService) {
  const tasks=createTasksService(db),links=executionLinks(db),book=operationReceipts({db})
  function resolve(user:AuthUser|undefined,origin:GuidanceSource,to:GuidanceTarget):Resolution|undefined {
    let s:SessionInfo|undefined
    let execution:unknown, childKey:string|undefined
    if('task' in origin){
      const task=tasks.get(origin.task), link=links.get(origin.task)
      if(!task || !link || !matches(task,link) || link.attempt!==origin.attempt ||
         !canAccessProject(user,task.toProjectId))return
      if(to==='manager' && (!task.fromProjectId || !canAccessProject(user,task.fromProjectId)))return view('permission')
      if(task.status!=='in_progress')return view('finished')
      const executor=manager.get(link.localId)
      if(!same(link,executor))return offline
      execution=[link.attempt,link.project,link.engine,link.tabId,link.generation,link.localId,executor.engineSessionId]
      if(to==='executor')s=executor
      else if(task.fromProjectId && task.fromTabId && task.fromEngine){
        s=manager.list().find(x=>x.tabId===task.fromTabId && x.projectId===task.fromProjectId && x.engine===task.fromEngine)
      }
    } else {
      s=manager.get(origin.localId)
      if(!s || !canAccessProject(user,s.projectId))return
      const parent=origin.parentMessage && origin.tabId && origin.conversation
      if(parent ? s.tabId!==origin.tabId || s.engineSessionId!==origin.conversation : s.generation!==origin.generation)return
      const child=s.subagentProgress?.find(x=>x.id===origin.childId)
      if(!origin.parentMessage && (!child || child.unavailable))return offline
      if(to==='executor')return view('native')
      execution=origin.parentMessage?['parent',s.tabId,s.engineSessionId]:[child!.id,child!.taskId,child!.runId]
      childKey=fingerprint(execution)
    }
    if(!s?.tabId || !s.generation || manager.isShuttingDown() || !manager.liveSession(s.localId))return offline
    if(process.env.CLAUDINEI_GUIDANCE_DISABLED==='1')return view('disabled')
    if(user && (user.kind!=='user'||!canAccessProject(user,s.projectId)))return view('permission')
    if(!['idle','working','needs_attention','starting'].includes(s.status))return offline
    if(to==='executor'&&s.status!=='working')return view('finished')
    if(to==='executor' && s.status==='working' && !s.acpOptions?.steer && !getEngine(s.engine).capabilities().midTurnInput)return view('unsupported')
    const parent='parentMessage' in origin && origin.parentMessage && origin.tabId && origin.conversation
    const identity=[parent?origin.childId:origin,to,execution,s.projectId,s.engine,s.localId,s.tabId,parent?null:s.generation]
    const binding=fingerprint([...identity,s.engineSessionId,to==='executor'?manager.turnStartedAt(s.localId):null])
    // Antes da primeira orientação o gestor pode ainda não ter ID de conversa.
    // O primeiro ID conserva sessão e geração. Um vínculo já preenchido continua exato.
    const initialBinding=to==='manager' && !parent && s.engineSessionId
      ? fingerprint([...identity,null,null]) : undefined
    return {initialBinding,choice:{capability:to==='manager'?'guide_manager':'send_executor',reason:'active',binding},session:s,child:childKey}
  }

  // Reconstituir a autorização na retirada, inclusive depois de recriar o serviço.
  const check:CheckGuidance=link=>{
    let user:AuthUser|undefined
    if(link.user){
      if(!auth || !auth.users.access(link.user,link.version).allowed)return 'permission'
      const row=auth.users.get(link.user)
      if(!row || !row.isAdmin && !row.projectIds.includes(link.project))return 'permission'
      user={kind:'user',id:row.id,username:row.username,isAdmin:row.isAdmin,projectIds:row.projectIds}
    }else if(auth?.users.count())return 'permission'
    const now=resolve(user,link.source,link.target)
    if(!now){
      if(user && 'task' in link.source){
        const task=tasks.get(link.source.task)
        if(task&&!canAccessProject(user,task.toProjectId))return 'permission'
      }
      return 'changed'
    }
    const {choice,session:s}=now
    if(!s || !('binding' in choice))return choice.reason==='offline'?'changed':
      choice.reason==='unsupported'||choice.reason==='permission'||choice.reason==='disabled'||choice.reason==='finished'?choice.reason:'changed'
    if(s.projectId!==link.project || s.tabId!==link.tab || s.engine!==link.engine ||
       s.localId!==link.localId || link.conversation && s.engineSessionId!==link.conversation || link.child!==now.child)return 'changed'
    const restored='task' in link.source && link.target==='executor' && !!link.conversation &&
      links.get(link.source.task)?.generation===s.generation
    if(link.generation!==s.generation && !restored)return 'changed'
    if(s.pendingQuestion || s.pendingPermissions?.length || s.compactingSince ||
       manager.contextState?.(s.localId)?.compacting)return 'wait'
    if(link.target==='manager')
      return s.status==='working'&&!s.acpOptions?.steer && !getEngine(s.engine).capabilities().midTurnInput?'wait':'ready'
    if(link.generation===s.generation && link.turn!=null && manager.turnStartedAt(s.localId)!==link.turn)return 'finished'
    if(s.status!=='working')return 'finished'
    return 'ready'
  }
  // Uma varredura pequena, só dos vínculos pendentes. Também acorda itens
  // após o fim de uma permissão, sem esperar pelo fim do turno.
  const pending=db.prepare(`SELECT DISTINCT json_extract(link,'$.tab') AS tab,project_id AS project,engine FROM queued_guidance JOIN operator_queue ON item=id WHERE reason IS NULL`)
  const timer=setInterval(()=>{
    if(!db.open || manager.isShuttingDown())return
    for(const row of pending.all() as {tab:string;project:number;engine:string}[]){
      try { queueFor(row.tab).retryGuidance(row.project,row.engine) } catch { /* preservar para a próxima conferência */ }
    }
  },750)
  timer.unref()
  app.addHook('onClose',async()=>clearInterval(timer))

  app.post('/api/orchestrator/guidance',{bodyLimit:128*1024},async(req,reply)=>{
    const input=request.safeParse(req.body)
    if(!input.success)return reply.code(400).send({})
    const body=input.data, origin=body.source
    const actor=req.authUser,allowed=req.accessAllowed
    function current(to:GuidanceTarget){
      if(allowed && !allowed())return
      if(auth && actor?.kind==='user'){
        const user=auth.users.get(actor.id)
        if(!user)return
        return resolve({...actor,projectIds:user.projectIds,isAdmin:actor.isAdmin && user.isAdmin},origin,to)
      }
      if(auth && !actor && auth.users.count())return
      return resolve(actor,origin,to)
    }
    const missing=()=>reply.code(404).send({error:'not_found'})
    if(body.action==='resolve'){
      const executor=current('executor'),parent=current('manager')
      if(!executor || !parent)return missing()
      return {executor:executor.choice,manager:parent.choice}
    }
    const {target,operationId}=body
    if(actor?.kind==='service' || allowed && !allowed())return reply.code(403).send({})
    const owner=fingerprint(['guidance',actor?.id??0,origin,target])
    const previous=book.lookup(owner,operationId,body.action==='send'?body:undefined)
    if(previous?.reason==='unknown')return missing()
    if(previous){
      if(previous.reason==='edited')return {operationId,state:previous.state,edited:true}
      // Só depois de book.lookup autenticar o dono desta operação. A orientação
      // retida fica separada da fila, com o motivo ligado ao recibo.
      if(body.action==='receipt' && ['rejected','uncertain'].includes(previous.state)){
        const reason=db.prepare(`SELECT g.reason FROM queued_guidance g JOIN operation_receipts r
          ON r.queue_id=g.item WHERE r.id=?`).pluck().get(operationId)
        if(reason)return {...previous,reason,held:true}
      }
      if(previous.state==='uncertain' && !previous.reason){
        const tab=db.prepare("SELECT json_extract(link,'$.tab') FROM queued_guidance WHERE item=? AND reason IS NULL")
          .pluck().get(book.idFor(operationId)) as string|undefined
        if(tab)return queueFor(tab).currentReceipt(previous)
      }
      const receipt=book.visible(previous)
      if(previous.state==='accepted'){
        const session=current(target)?.session
        if(session?.tabId && queueFor(session.tabId).dto(session.projectId,session.engine).paused)return {...receipt,paused:true}
      }
      return reply.code(previous.reason?409:200).send(receipt)
    }
    if(body.action==='receipt')return missing()
    const resolved=current(target)
    if(!resolved){
      if('task' in origin && actor?.kind==='user'){
        const task=tasks.get(origin.task)
        if(task?.fromProjectId && canAccessProject(actor,task.fromProjectId) && !canAccessProject(actor,task.toProjectId))
          return reply.code(403).send({code:'permission'})
      }
      return missing()
    }
    if(resolved.choice.reason==='permission')return reply.code(403).send({code:'permission'})
    const {choice,session}=resolved
    const {binding}=body
    if(!session?.tabId || !('binding' in choice) || (choice.binding!==binding && resolved.initialBinding!==binding))
      return reply.code(409).send({operationId,state:'rejected',reason:choice.reason,code:choice.reason==='active'?'changed':choice.reason})
    // A retirada é a última autorização. A fila só recebe texto de operador,
    // sem chamar dispatchTask, iniciar outro observador ou produzir resultado.
    const link:GuidanceLink={source:origin,target,user:actor?.id??0,child:resolved.child,
      version:actor && auth?.users.tokenVersion(actor.id),project:session.projectId,engine:session.engine,
      tab:session.tabId,localId:session.localId,generation:session.generation!,conversation:session.engineSessionId,
      turn:target==='executor'&&session.status==='working'?manager.turnStartedAt(session.localId):undefined}
    const subject='task' in origin?'tarefa #'+origin.task:'subagente '+origin.childId.replace(/[^a-z0-9_-]/gi,'').slice(0,80)
    const message=splitDictation(body.text)
    const text=withDictation('[Orientação do operador sobre '+subject+']\n'+message.text,message.dictated)
    try {
      const receipt=queueFor(session.tabId).submit(session.projectId,session.engine,text,{owner,operationId,command:body},link)
      return receipt.state==='rejected'?reply.code(409).send({...receipt,code:receipt.reason}):receipt
    }catch(err){
      if(err instanceof UserError && err.code==='queue_full')
        return reply.code(409).send({operationId,state:'rejected',code:'queue_full',reason:'queue_full'})
      throw err
    }
  })
  return check
}
