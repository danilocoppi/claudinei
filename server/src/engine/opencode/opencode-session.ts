import {checkPrompt} from '../prompt-size.js'
import {EventEmitter} from 'node:events'
import {randomBytes} from 'node:crypto'
import {UserError} from '../../user-error.js'
import {userEchoEvent} from '../echo.js'
import {withRequest} from '../../branch/handoff.js'
import {brief,emptyProgress,type AgentProgress} from '../../../../shared/subagent-progress.js'
import type {EngineSession,EngineSessionOptions,AgentEvent} from '../types.js'
import type {PendingQuestion,PendingPermission,PermissionDecision,SessionStatus} from '../../claude/session.js'
import {OpenCodeServer} from './serve.js'
import {partEvents,Steps} from './parts.js'

type Receipt=NonNullable<Parameters<EngineSession['send']>[1]>
type Options=EngineSessionOptions & {binOverride?:string}
type Grant={card:PendingPermission;key:string;timer:NodeJS.Timeout;sid:string}
const path=(id:string)=>'/session/'+encodeURIComponent(id)
const messageId=()=>'msg_'+Date.now().toString(16).slice(-9)+'000'+randomBytes(7).toString('hex')
const uncertain='Entrega incerta no OpenCode. Confira a conversa antes de repetir.'
function modelChoice(value:string){
  const i=value.indexOf('/')
  return i<1?undefined:{providerID:value.slice(0,i),modelID:value.slice(i+1)}
}
function reason(e:any){
  const code=e?.data?.statusCode
  return 'OpenCode'+(Number.isInteger(code)?' '+code:'')+': '+(brief(e?.data?.message??e?.message??e?.name,400)||'o turno falhou.')
}
class Turn {
  constructor(readonly receipt:Receipt){}
  started=Date.now()
  steps=new Steps()
  ids=new Set<string>()
  assistants=new Set<string>()
  children=new Map<string,AgentProgress>()
  seen=new Set<string>()
  tools=new Set<string>()
  parts=new Set<string>()
  streaming=new Set<string>()
  text=''
  error=''
  interrupted=false
  written=false
  accepted=false
  pending=0
  checking=false
  timer?:NodeJS.Timeout
  serial=0
  retries=0
  denied=false
}

export class OpenCodeSession extends EventEmitter implements EngineSession {
  status:SessionStatus='starting'
  sessionId?:string
  resting=false
  compactingSince?:number
  lastStderr=''
  private turn?:Turn
  private server?:OpenCodeServer
  private connected?:Promise<void>
  private reaping?:Promise<void>
  private model=''
  private defaultModel=''
  private effort=''
  private ask=false
  private grants=new Map<string,Grant>()
  private allowed=new Set<string>()
  private questions=new Map<string,PendingQuestion>()
  private get closed(){return this.status==='stopped'||this.status==='dead'}
  get runningTool(){return !!this.turn?.tools.size}
  get pendingQuestion(){return this.questions.values().next().value}
  get pendingPermissions(){return [...this.grants.values()].map(g=>g.card)}
  get subagentProgress(){return Array.from(this.turn?.children.values()??[])}
  constructor(private opts:Options){
    super()
    this.sessionId=opts.resumeSessionId
    this.model=opts.model??''
    this.effort=opts.effort??''
    this.ask=!!opts.permissionMode&&opts.permissionMode!=='bypassPermissions'
  }
  private state(s=this.status){
    if(!this.closed){this.status=s;this.emit('status',s)}
  }
  private event(e:AgentEvent){this.emit('event',e)}
  start(){if(this.status==='starting')this.state('idle')}
  private async open(t:Turn,text:string){
    const fork=!this.sessionId?this.opts.forkFrom:undefined
    let native=!!fork
    if(fork?.nativeOk&&!fork.cut)native=await fork.nativeOk().catch(()=>false)
    if(this.reaping)await this.reaping
    if(t!==this.turn)return
    if(!this.server){
      const server=this.server=new OpenCodeServer(this.opts,e=>{if(this.server===server)this.fail(e)})
      this.connected=(async()=>{
        this.defaultModel=await server.start()
        if(this.server!==server)return
        await server.listen(e=>{if(this.server===server)this.receive(e)},async()=>{
          const turn=this.turn
          if(this.server===server&&turn?.written)await this.reconcile(turn,true)
        })
      })()
    }
    const s=this.server
    await this.connected
    if(this.turn!==t)return
    let data
    if(!this.sessionId){
      if(fork&&native){
        let messageID
        if(fork.cut){
          // /fork exclui a mensagem indicada. O corte salvo é inclusivo.
          const history=await s.api(path(fork.sourceId)+'/message')
          const at=history.findIndex((m:any)=>m.info.id===fork.cut)
          if(at<0)throw new Error('O ponto de cópia do OpenCode mudou.')
          messageID=history[at+1]?.info.id
        }
        data=await s.api(path(fork.sourceId)+'/fork',{messageID})
      }else data=await s.api('/session',{title:text.slice(0,40)})
      if(this.turn!==t)return
      if(!/^ses_[\w-]+$/.test(data?.id)||data.id===fork?.sourceId)throw Error('Cópia inválida no OpenCode.')
      this.sessionId=data.id
    }else if(!this.ready){
      data=await s.api(path(this.sessionId))
      if(data?.id!==this.sessionId)throw Error('Conversa do OpenCode indisponível.')
    }
    if(this.turn!==t)return
    if(this.ask&&!this.protectedTools){
      // Uma sessão antiga pode ter restrições explícitas. Preservar as
      // negativas. Em modo automático respondemos 'once' sem gravar 'allow'.
      const existing=(data??await s.api(path(this.sessionId!))).permission??[]
      const rules=['bash','edit'].map(permission=>({permission,pattern:'*',action:'ask'}))
      const permission=[...existing.filter((r:any)=>r.action!=='deny'&&!rules.some(x=>x.permission===r.permission&&x.pattern===r.pattern)),
        ...rules,...existing.filter((r:any)=>r.action==='deny')]
      const result=await s.api(path(this.sessionId!),{permission},10000,'PATCH')
      if(!rules.every(x=>result?.permission?.some((r:any)=>x.permission===r.permission&&r.pattern==='*'&&r.action==='ask')))
        throw Error('OpenCode não confirmou o modo de permissão.')
      this.protectedTools=true
    }
    if(this.turn!==t)return
    if(!this.ready){
      this.ready=true
      this.event({kind:'init',sessionId:this.sessionId!,model:this.model||this.defaultModel,slashCommands:['compact'],raw:{}})
    }
    if(this.turn!==t)return
    if(this.compactingSince){
      const model=modelChoice(this.model||this.defaultModel)
      if(!model)throw Error('Escolha um modelo antes de compactar.')
      t.written=true
      const ok=await s.api(path(this.sessionId!)+'/summarize',model,120000)
      if(t!==this.turn)return
      if(ok===true&&!t.error)this.event({kind:'system',subtype:'compact_boundary',raw:{}})
      else t.error||='O OpenCode não confirmou a compactação.'
      this.finish(t)
      return
    }
    await this.write(t,!native&&fork?.seed?withRequest(fork.seed,text):text,t.receipt)
  }
  private protectedTools=false
  private ready=false
  private async write(t:Turn,text:string,receipt:Receipt){
    const id=messageId()
    t.ids.add(id);t.pending++;t.serial++
    const model=modelChoice(this.model||this.defaultModel)
    const request=this.server!.api(path(this.sessionId!)+'/prompt_async',{
      messageID:id,model,variant:this.effort&&this.effort!=='auto'?this.effort:'default',
      ...(this.opts.readOnly?{agent:'plan'}:{}),parts:[{type:'text',text}]
    })
    t.written=true;receipt.onWritten?.()
    try{
      if(!await request)throw Error(uncertain)
      receipt.onAccepted?.();receipt.onSteer?.('confirmed')
    }catch{
      receipt.onSteer?.('uncertain')
      throw Error(uncertain)
    }finally{t.pending--}
    if(t===this.turn)this.checkLater(t,1000)
  }
  send(text:string,receipt:Receipt={}){
    checkPrompt(text)
    if(this.closed||this.status==='starting'||this.compactingSince||this.pendingQuestion||this.grants.size||
       this.turn&&(!this.turn.written||this.turn.interrupted))throw new UserError('session_busy','Aguarde o OpenCode.')
    const fork=this.opts.forkFrom
    if(!this.sessionId&&fork?.seed&&fork.nativeOk&&!fork.cut)checkPrompt(withRequest(fork.seed,text))
    if(receipt.echoToClients)this.event(userEchoEvent(text))
    if(this.turn){
      const t=this.turn
      void this.write(t,text,receipt).catch(e=>{if(this.turn===t)this.fail(e)})
      return
    }
    this.begin(text,receipt)
  }
  private begin(text:string,r:Receipt){
    const t=this.turn=new Turn(r)
    this.resting=false
    this.state('working')
    void this.open(t,text).catch(e=>{if(this.turn===t)this.fail(e)})
  }
  compact(){
    if(this.closed||this.turn||!this.sessionId)throw new UserError('session_busy','Aguarde o OpenCode.')
    this.compactingSince=Date.now()
    this.begin('',{})
  }
  private checkLater(t:Turn,ms:number){
    if(this.turn!==t||this.compactingSince)return
    clearTimeout(t.timer)
    t.timer=setTimeout(()=>this.reconcile(t,false).catch(e=>{if(t===this.turn)this.fail(e)}),ms)
  }
  private async reconcile(t:Turn,recover:boolean){
    if(t!==this.turn||!this.sessionId||!this.server||this.compactingSince)return
    if(t.checking&&!recover)return
    t.checking=true
    const serial=t.serial
    const server=this.server
    try{
      const base=path(this.sessionId)
      const states=await server.api('/session/status')
      if(this.turn!==t)return
      if(!states||typeof states!=='object'||Array.isArray(states)){
        if(++t.retries<5)return
        t.error='Fim do turno não confirmado pelo OpenCode. Confira a conversa antes de repetir.'
        if(t.interrupted)this.event({kind:'system',subtype:'message_error',raw:{message:t.error}})
        this.finish(t)
        return
      }
      const busy=states[this.sessionId]&&states[this.sessionId].type!=='idle'
      if(busy&&!recover)return
      const history=await server.api(base+'/message?limit=500')
      if(this.turn!==t)return
      if(!Array.isArray(history))throw Error(uncertain)
      const found=new Set<string>()
      let final=false
      for(const m of history){
        if(t.ids.has(m.info?.id)){found.add(m.info.id);final=false}
        if(m.info?.role!=='assistant'||!t.ids.has(m.info.parentID))continue
        t.assistants.add(m.info.id)
        if(m.info.error)t.error=reason(m.info.error)
        final=!!m.info.time?.completed&&!!m.info.finish&&!['tool-calls','unknown'].includes(m.info.finish)
        for(const part of m.parts)this.part(t,part)
      }
      if(recover){
        for(const child of await server.api(base+'/children')??[]){
          if(child.parentID!==this.sessionId||(!t.children.has(child.id)&&child.time?.created<t.started))continue
          this.child(t,child)
          const progress=t.children.get(child.id)
          if(!progress)continue
          for(const m of await server.api(path(child.id)+'/message?limit=500')??[]){
            if(t!==this.turn)return
            if(m.info?.role==='assistant')for(const part of m.parts)this.part(t,part,progress)
          }
        }
        for(const type of ['permission','question']){
          const rows=await server.api('/'+type)
          if(this.turn!==t)return
          if(!Array.isArray(rows))throw Error(uncertain)
          const ids=new Set(rows.map(row=>row.id))
          for(const id of (type==='permission'?this.grants:this.questions).keys())if(!ids.has(id))this.remove(id)
          for(const properties of rows)this.receive({type:type+'.asked',properties})
        }
      }
      if(t!==this.turn||this.compactingSince||busy||serial!==t.serial||t.pending)return
      if(t.denied&&!final)t.error||='Permissão negada no OpenCode.'
      if(t.interrupted||t.error||final&&found.size===t.ids.size)this.finish(t)
      else if(++t.retries>=5)throw Error(uncertain)
    }finally{
      t.checking=false
      if(this.turn===t)this.checkLater(t,1500)
    }
  }
  private child(t:Turn,info:any){
    if(!info?.id||t.children.has(info.id)||t.children.size>=64)return
    t.children.set(info.id,{...emptyProgress(info.id),description:brief(info.title),lastActivityAt:Date.now()})
    this.emit('subagentProgress')
  }
  private receive(e:any){
    const t=this.turn
    if(!t?.written)return
    const v=e.properties,sid=v.sessionID??v.info?.sessionID??v.part?.sessionID
    if((e.type==='session.created'||e.type==='session.updated')&&(v.info?.parentID===this.sessionId||t.children.has(v.info?.parentID)))this.child(t,v.info)
    const child=t.children.get(sid)
    if(sid!==this.sessionId&&!child)return
    if(e.id){
      if(t.seen.has(e.id))return
      if(t.seen.size>10000)t.seen.clear()
      t.seen.add(e.id)
    }
    switch(e.type){
      case 'message.updated':
        if(!child&&t.ids.has(v.info?.id)&&!this.defaultModel&&!this.model&&v.info.model?.providerID)
          this.defaultModel=v.info.model.providerID+'/'+v.info.model.modelID
        if(!child&&v.info?.role==='assistant'&&(t.ids.has(v.info.parentID)||this.compactingSince)){
          t.assistants.add(v.info.id)
          if(v.info.error)t.error=reason(v.info.error)
        }
        break
      case 'message.part.delta':
        if(!child&&t.assistants.has(v.messageID)&&v.field==='text'&&t.streaming.has(v.partID)&&!t.parts.has(v.partID)&&typeof v.delta==='string')
          this.event({kind:'stream',text:v.delta,raw:{}})
        break
      case 'message.part.updated':
        if(child||t.assistants.has(v.part?.messageID))this.part(t,v.part,child)
        break
      case 'question.asked':
      case 'permission.asked':
        this.request(t,e.type,v,child)
        break
      case 'permission.replied':
      case 'question.replied':
      case 'question.rejected':
        t.seen.add('request:'+v.requestID);this.remove(v.requestID);break
      case 'session.compacted':
        if(!child&&!this.compactingSince)this.event({kind:'system',subtype:'compact_boundary',raw:{}})
        break
      case 'session.error':
        if(!child){t.error=reason(v.error);this.checkLater(t,100)}
        break
      case 'session.status':
        if(!child&&v.status?.type==='retry'){
          const retry=v.status
          const at=Number.isFinite(retry.next)?new Date(retry.next).toISOString():''
          this.event({kind:'system',subtype:'message_error',raw:{message:'OpenCode · tentativa '+retry.attempt+' '+at+' · '+brief(retry.message)}})
          if(retry.attempt>=4){
            t.error=reason({message:retry.message})
            void this.abort(t)
          }
        }
        break
      case 'session.idle':
        if(child){child.waitingFor=undefined;this.emit('subagentProgress')}
        else this.checkLater(t,25)
    }
  }
  private part(t:Turn,p:any,child?:AgentProgress){
    if(!p?.id||t.parts.has(p.id))return
    if(!t.accepted){t.accepted=true;this.emit('agentWork')}
    if(p.type==='step-finish'){
      const contextTokens=t.steps.add(p)
      if(contextTokens&&!child)this.event({kind:'context',contextTokens,raw:{}})
    }
    if(p.type==='step-start'||p.type==='step-finish'){t.parts.add(p.id);return}
    if(p.type==='tool'){
      if(p.state?.status==='pending')return
      const done=['completed','error'].includes(p.state?.status)
      const started=t.tools.has(p.id)
      if(child){
        if(!started)child.toolCount=(child.toolCount??0)+1
        child.lastTool=brief(p.tool);child.lastActivityAt=Date.now()
        this.emit('subagentProgress')
      }else for(const ev of partEvents(p,{role:'assistant'})){
        if(!started||ev.kind==='user')this.event(ev)
      }
      if(!done){t.tools.add(p.id);return}
      t.tools.delete(p.id)
    }else{
      if(p.type==='text'&&!p.synthetic&&!p.ignored&&!p.time?.end)t.streaming.add(p.id)
      if(!p.time?.end)return
      t.streaming.delete(p.id)
      if(!child)for(const ev of partEvents(p,{role:'assistant'})){
        if(p.type==='text')t.text=p.text
        this.event(ev)
      }
    }
    t.parts.add(p.id)
  }
  private request(t:Turn,type:string,v:any,child?:AgentProgress){
    const id=v.id
    if(!id||t.seen.has('request:'+id))return
    t.seen.add('request:'+id)
    if(child){child.waitingFor='operator';this.emit('subagentProgress')}
    if(type==='question.asked'){
      if(this.opts.readOnly)return this.reply('/question/'+encodeURIComponent(id)+'/reject',{})
      this.questions.set(id,{toolUseId:v.tool?.callID??id,transport:true,questions:v.questions.map((q:any)=>({
        question:q.question,header:q.header,options:q.options??[],multiSelect:!!q.multiple,capabilities:{freeText:q.custom!==false}
      }))})
    }else{
      const key=JSON.stringify([v.permission,v.patterns])
      if(this.opts.readOnly&&!['read','list','glob','grep'].includes(v.permission))
        return this.reply('/permission/'+encodeURIComponent(id)+'/reply',{reply:'reject'})
      if(!this.ask||this.allowed.has(key))return this.reply('/permission/'+encodeURIComponent(id)+'/reply',{reply:'once'})
      const now=Date.now(),ttl=this.opts.permissionTimeoutMs?.()??600000
      const timer=setTimeout(()=>{if(this.grants.has(id))this.answerPermission(id,'deny')},ttl)
      this.grants.set(id,{key,timer,sid:v.sessionID,card:{requestId:id,toolUseId:v.tool?.callID??id,
        toolName:v.permission,input:{patterns:v.patterns},rules:[],sessionOnly:true,
        description:[child?.description,...v.patterns??[]].filter(Boolean).join(' · '),createdAt:now,expiresAt:now+ttl}})
    }
    this.state()
  }
  private remove(id:string){
    const grant=this.grants.get(id)
    clearTimeout(grant?.timer)
    if(this.questions.delete(id)||this.grants.delete(id))this.state()
  }
  private reply(url:string,body:unknown,tool?:string){
    const turn=this.turn
    void this.server!.api(url,body).then(()=>{if(tool)this.emit('questionWrite',tool,true)},()=>{
      if(tool)this.emit('questionWrite',tool,false)
      if(this.turn===turn)this.fail(Error(uncertain))
    })
  }
  answerPermission(id:string,decision:PermissionDecision){
    const g=this.grants.get(id)
    if(!g||decision==='always')throw new UserError('permission_not_pending','Permissão indisponível.')
    if(this.turn&&decision==='deny')this.turn.denied=true
    if(decision==='session')this.allowed.add(g.key)
    const child=this.turn?.children.get(g.sid)
    if(child)child.waitingFor=undefined
    this.remove(id)
    this.reply('/permission/'+encodeURIComponent(id)+'/reply',{reply:decision==='deny'?'reject':'once'})
  }
  answerQuestion(answers?:Record<string,string>, groups?:string[][]){
    const id=this.questions.keys().next().value
    const q=this.pendingQuestion
    if(!id||!q)throw new UserError('question_not_pending','Pergunta encerrada.')
    this.remove(id)
    this.reply('/question/'+encodeURIComponent(id)+(answers?'/reply':'/reject'),answers?{
      answers:q.questions.map((row,i)=>groups?.[i] ?? [answers[row.question]])
    }:{},q.toolUseId)
  }
  dismissQuestion(){this.answerQuestion()}
  private finish(t:Turn,dead=false){
    if(this.turn!==t)return
    clearTimeout(t.timer)
    this.turn=undefined
    this.questions.clear()
    for(const g of this.grants.values())clearTimeout(g.timer)
    this.grants.clear()
    if(t.children.size)this.emit('subagentProgress')
    this.compactingSince=undefined
    if(!t.written)t.receipt.onRejected?.()
    const error=!t.interrupted&&!!t.error
    if(error)this.event({kind:'system',subtype:'message_error',raw:{message:t.error}})
    this.event({kind:'result',subtype:t.interrupted?'interrupted':error?'error':'success',isError:error,resultText:error?t.error:t.text,raw:{},...t.steps.fields()})
    if(!dead)this.state(t.interrupted?'idle':'needs_attention')
  }
  private fail(e:Error){
    if(this.closed)return
    this.lastStderr=e.message
    if(this.turn){
      if(this.turn.written&&!this.turn.accepted)this.emit('agentWork')
      this.turn.error||=this.turn.written?uncertain:this.lastStderr
      this.finish(this.turn,true)
    }
    this.state('dead')
    void this.disconnect()
  }
  private async abort(t:Turn){
    try{
      await this.server!.api(path(this.sessionId!)+'/abort',{},5000)
      if(this.turn===t){
        if(this.compactingSince)this.finish(t)
        else this.checkLater(t,50)
      }
    }catch{if(this.turn===t)this.fail(Error(uncertain))}
  }
  async interrupt(){
    const t=this.turn
    if(!t)return
    t.interrupted=true
    if(!t.written){this.finish(t);return}
    await this.abort(t)
  }
  markRead(){if(this.status==='needs_attention')this.state('idle')}
  async setPermissionMode(mode:string){this.ask=mode!=='bypassPermissions';this.allowed.clear()}
  async setModel(model:string){this.model=model}
  async setEffort(effort:string){this.effort=effort}
  private disconnect(){
    const s=this.server
    this.server=undefined;this.ready=false;this.protectedTools=false;this.connected=undefined
    if(s)this.reaping=s.stop()
    return this.reaping
  }
  async rest(){
    if(this.status!=='idle'||this.turn||!this.sessionId)throw new UserError('session_busy','Aguarde o OpenCode.')
    this.resting=true
    await this.disconnect()
  }
  async stop(){
    if(this.turn){this.turn.interrupted=true;this.finish(this.turn,true)}
    this.state('stopped')
    await this.disconnect()
  }
}
