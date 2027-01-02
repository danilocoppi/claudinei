import { chatMedia } from '../../chat-media.js'
import {kimiInput} from '../kimi/input.js'
import {checkPrompt} from '../prompt-size.js'
import { Terminals, command } from './terminal.js'
import { promptBlocks } from './prompt.js'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { ContentBlock } from '../../claude/events.js'
import type { PendingPermission, PermissionDecision, SessionStatus } from '../../claude/session.js'
import { UserError } from '../../user-error.js'
import type { EngineSession, EngineSessionOptions, AgentEvent, SendReceipt } from '../types.js'
import { withTime } from '../event-time.js'
import { userEchoEvent } from '../echo.js'
import { brief, emptyProgress, type AgentProgress } from '../../../../shared/subagent-progress.js'
import { form } from './form.js'
import { Options, servers } from './options.js'
import { agentVersion, type AcpProvider } from './catalog.js'
import { AcpRpc } from './rpc.js'
import { localId, nativeId, logFile, record } from './history.js'

type Grant = { start?:()=>void; approval?:string; id:string|number; card:PendingPermission; once:string; session?:string; deny?:string; timer:NodeJS.Timeout }
type Turn = { receipt:SendReceipt; written:boolean; accepted:boolean; cancelled:boolean; last:string; reported?:import('../../../../shared/usage-pricing.js').ReportedCharge }
const textOf=(block:any):string=>block?.type==='text' && typeof block.text==='string'?block.text:''
const object=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v)
const cancelled={outcome:{outcome:'cancelled'}}

export class AcpSession extends EventEmitter implements EngineSession {
  status:SessionStatus='starting'
  sessionId?:string
  lastStderr=''
  protected capabilities:any={}
  protected rpc?:AcpRpc
  private ready?:Promise<void>
  private turn?:Turn
  private cancelTimer?:NodeJS.Timeout
  private file=''
  protected sid=''
  private question?:{id:string|number;form:ReturnType<typeof form>}
  get pendingQuestion(){return this.question?.form.pending}
  private children=new Map<string,AgentProgress>()
  get subagentProgress(){return Array.from(this.children.values())}
  private options=new Options()
  get acpOptions(){return this.options.view}
  private prices=new Map<string,number>()
  resting=false
  private reaping?:Promise<void>
  private get kimi(){return this.provider.id==='kimi'}
  private grants=new Map<string,Grant>()
  private terminals=new Terminals()
  private approvals:string[]=[]
  private bashConversation?:string
  private authorized=new Set<string>()
  private inputs=new Map<string,Record<string,unknown>>()
  private completedTools=new Set<string>()
  private tools=new Map<string,string>()
  private block:'thinking'|'text'='text'
  private buffer=''
  private configId?:string
  private initialModel=''
  private selecting=false
  acpModels:string[]=[]
  acpModel?:string
  get pendingPermissions() { return Array.from(this.grants.values(),g=>g.card) }
  get runningTool() { return this.terminals.running||this.tools.size>0 }
  constructor(private provider:AcpProvider,protected opts:EngineSessionOptions) {
    super()
    this.sessionId=opts.resumeSessionId
    if(opts.forkFrom?.cut || (!this.kimi && (opts.readOnly || opts.ephemeral || opts.sandboxSource))) {
      throw new UserError('copy_unsupported','Este agente ACP não garante uma cópia isolada.')
    }
  }
  private get closed() { return this.status==='stopped'||this.status==='dead' }
  protected state(status:SessionStatus) {
    if(this.closed)return
    this.status=status
    this.emit('status',status)
  }
  protected event(event:AgentEvent) { this.emit('event',event) }
  start() {
    if(this.ready||this.closed)return
    this.ready=this.open()
    void this.ready.catch(err=>this.fail(err))
  }
  private async open() {
    if(this.reaping)await this.reaping
    if(this.closed)return
    const rpc=this.rpc=new AcpRpc(this.provider,this.opts,
      (method,params,id)=>this.incoming(method,params,id),e=>{if(this.rpc===rpc)this.fail(e)})
    const init=await rpc.request('initialize',{protocolVersion:1,clientCapabilities:{terminal:true,elicitation:{form:{},url:{}},subagents:{}},clientInfo:{name:'claudinei',version:'1'}})
    if(init?.protocolVersion!==1)throw new Error('O agente não oferece ACP versão 1.')
    this.acpOptions.version=agentVersion(this.provider,init.agentInfo)
    const caps=this.capabilities=init.agentCapabilities??{}
    this.acpOptions.resume=caps.loadSession===true||object(caps.sessionCapabilities?.resume)
    this.acpOptions.image=caps.promptCapabilities?.image===true
    this.acpOptions.steer=caps.promptCapabilities?.steer===true
    const args={cwd:this.opts.projectPath,mcpServers:this.kimi?[]:servers(this.opts.hermes)}
    let result
    if(this.sessionId) {
      const resume=object(init.agentCapabilities?.sessionCapabilities?.resume)
      if(!resume && init.agentCapabilities?.loadSession!==true)throw new Error('Este agente não consegue retomar a conversa por ACP. Abra uma nova.')
      this.sid=this.kimi?this.sessionId:nativeId(this.sessionId)
      result=await rpc.request(resume?'session/resume':'session/load',{...args,sessionId:this.sid})
      if(result?.sessionId!==undefined && result.sessionId!==this.sid)throw new Error('A conversa do agente mudou.')
    } else {
      const fork=this.opts.forkFrom
      if(fork&&!object(caps.sessionCapabilities?.fork))throw new Error('Cópia ACP indisponível.')
      const source=fork&&(this.kimi?fork.sourceId:nativeId(fork.sourceId))
      result=source?await rpc.request('session/fork',{...args,sessionId:source}):await rpc.request('session/new',args)
      if(result?.sessionId===source||this.kimi&&!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(result?.sessionId??''))throw new Error('Conversa ACP inválida.')
      this.sessionId=this.kimi?String(result.sessionId):localId(result?.sessionId)
      this.sid=result.sessionId
    }
    if(this.closed)return
    this.file=logFile(this.provider.id,this.opts.projectPath,this.sessionId)
    this.configure(result)
    if(!this.initialModel)this.initialModel=this.defaultModel()||this.acpModel||''
    const desired=this.opts.model||this.defaultModel()
    if(desired&&desired!==this.acpModel&&(!this.opts.model?this.acpModels.includes(desired):true))await this.choose(desired)
    if(this.opts.effort||this.options.effort&&this.defaultEffort())await this.effort(this.opts.effort||'auto')
    if(this.opts.permissionMode)await this.mode(this.opts.permissionMode)
    if(this.closed)return
    this.event({kind:'init',sessionId:this.sessionId,model:this.acpModel??'',slashCommands:[],raw:{}})
    if(this.status==='starting')this.state('idle')
  }
  protected defaultModel():string|undefined{return undefined}
  async listSessions(cursor?:string){
    await this.wake()
    if(!object(this.capabilities.sessionCapabilities?.list))throw new Error('Lista indisponível.')
    const result=await this.rpc!.request('session/list',{cwd:this.opts.projectPath,cursor})
    return {nextCursor:result.nextCursor,sessions:result.sessions.filter((s:any)=>s.cwd===this.opts.projectPath)
      .map((s:any)=>({id:this.kimi?s.sessionId:localId(s.sessionId),title:brief(s.title)}))}
  }
  private async disconnect(){
    const rpc=this.rpc
    if(!rpc)return
    this.rpc=undefined
    if(this.sid&&object(this.capabilities.sessionCapabilities?.close)){
      const timer=setTimeout(()=>void rpc.stop(),750)
      try {await rpc.request('session/close',{sessionId:this.sid})}catch{}finally{clearTimeout(timer)}
    }
    await rpc.stop()
  }
  async rest(){
    if(this.status!=='idle'||this.resting||this.runningTool||this.turn||this.pendingQuestion||this.grants.size||
       this.selecting||this.children.size||!this.sid||!this.acpOptions.resume)
      throw new UserError('session_busy','Aguarde o agente.')
    this.resting=true
    this.ready=undefined
    this.reaping=this.disconnect()
    await this.reaping
  }
  private async wake(){
    if(this.resting){this.resting=false;this.start()}
    await this.ready
    if(this.closed||!this.rpc)throw new Error('Conversa encerrada.')
  }
  private configure(result:any) {
    this.options.configure(result)
    const option=Array.isArray(result?.configOptions)
      ? result.configOptions.find((v:any)=>v?.type==='select' && (v.category==='model'||v.id==='model')) : undefined
    const choices=option?.options ?? result?.models?.availableModels
    if(!Array.isArray(choices))return
    this.configId=typeof option?.id==='string'?option.id:undefined
    const ids=choices.flatMap(v=>Array.isArray(v?.options)?v.options:[v])
      .map(v=>v?.value??v?.modelId).filter(v=>typeof v==='string' && /^[^\x00-\x1f]{1,200}$/.test(v))
    this.acpModels=Array.from(new Set<string>(ids)).slice(0,300)
    const current=option?.currentValue??result?.models?.currentModelId
    this.acpModel=typeof current==='string'?current:undefined
  }
  private async choose(model:string) {
    if(!this.acpModels.includes(model))throw new UserError('model_unavailable','Modelo indisponível nesta conversa ACP.')
    const reply=this.configId
      ? await this.rpc!.request('session/set_config_option',{sessionId:this.sid,configId:this.configId,value:model})
      : await this.rpc!.request('session/set_model',{sessionId:this.sid,modelId:model})
    this.acpModel=model
    this.configure(reply)
    if(this.acpModel!==model)throw new Error('O agente não confirmou o modelo escolhido.')
  }
  async setModel(model:string) {
    if(this.closed||this.turn||this.selecting||!this.file)throw new UserError('session_busy','Aguarde o agente.')
    this.selecting=true
    try { await this.wake();await this.choose(model||this.initialModel);this.opts.model=model||this.initialModel } finally {this.selecting=false}
  }
  private async change(fn:()=>Promise<void>){
    if(this.turn||this.selecting||this.closed)throw new UserError('session_busy','Aguarde o agente.')
    this.selecting=true
    try{await this.wake();await fn();this.state(this.status)}finally{this.selecting=false}
  }
  private async select(option:Options['effort'],value:string){
    if(!option?.options.some(o=>o.value===value))throw new Error('Opção ACP indisponível.')
    const result=await this.rpc!.request('session/set_config_option',{sessionId:this.sid,configId:option.id,value})
    option.value=value
    this.configure(result)
  }
  async setConfig(id:string,value:string){
    await this.change(()=>this.select(this.acpOptions.extra.find(o=>o.id===id),value))
  }
  protected defaultEffort():string|undefined{return undefined}
  private async effort(value:string){
    const opt=this.options.effort
    if(!opt&&(!value||value==='auto'))return
    await this.select(opt,!value||value==='auto'?(this.defaultEffort()||this.options.initial.get(opt!.id)!):value)
  }
  async setEffort(value:string){await this.change(async()=>{await this.effort(value);this.opts.effort=value||'auto'})}
  private async mode(mode:string){
    if(!this.acpOptions.modes.includes(mode)){
      if(mode==='default'&&!this.acpOptions.modes.length)return
      throw new Error('Modo indisponível.')
    }
    if(this.options.mode){
      const yolo=this.options.mode.options.some(o=>o.value==='yolo')
      await this.select(this.options.mode,mode==='bypassPermissions'&&yolo?'yolo':mode)
    }else await this.rpc!.request('session/set_mode',{sessionId:this.sid,modeId:mode})
  }
  async setPermissionMode(value:string){await this.change(async()=>{await this.mode(value);this.bashConversation=undefined;this.approvals=[];this.opts.permissionMode=value})}

  send(text:string,receipt:NonNullable<Parameters<EngineSession['send']>[1]>={}) {
    checkPrompt(text,this.provider?.id)
    if(this.resting){this.resting=false;this.start()}
    if(this.turn?.written&&!this.turn.cancelled&&this.acpOptions.steer&&!this.pendingQuestion&&!this.grants.size){
      const response=this.rpc!.request('session/prompt',{sessionId:this.sid,prompt:promptBlocks(text,this.acpOptions.image?this.opts.uploadsDir:undefined)})
      receipt.onWritten?.()
      this.save(userEchoEvent(text),!!receipt.echoToClients)
      void response.then(()=>{receipt.onAccepted?.();receipt.onSteer?.('confirmed')},()=>{
        receipt.onSteer?.('uncertain')
        this.event({kind:'system',subtype:'message_error',raw:{message:'Entrega incerta. Confira a conversa antes de repetir.'}})
      })
      return
    }
    if(!this.ready||this.closed||this.turn||this.selecting)throw new UserError('session_busy','O agente ACP não está livre.')
    const turn=this.turn={receipt,written:false,accepted:false,cancelled:false,last:''}
    if(receipt.echoToClients)this.event(userEchoEvent(text))
    this.state('working')
    void this.prompt(turn,text).catch(e=>this.fail(e))
  }
  private async prompt(turn:Turn,text:string) {
    await this.ready
    if(this.closed || this.turn!==turn)return
    if(turn.cancelled){this.finish('cancelled');return}
    this.beforePrompt(text)
    const response=this.rpc!.request('session/prompt',{sessionId:this.sid,prompt:promptBlocks(text,this.acpOptions.image?this.opts.uploadsDir:undefined)})
    turn.written=true
    turn.receipt.onWritten?.()
    this.save(userEchoEvent(text),false)
    const result=await this.complete(response,text)
    if(this.closed || this.turn!==turn)return
    if(!['end_turn','cancelled','max_tokens','max_turn_requests','refusal'].includes(result?.stopReason))
      throw new Error('Resposta ACP inválida.')
    this.accept()
    this.finish(result.stopReason)
  }
  protected beforePrompt(_text:string){}
  protected complete(response:Promise<any>,_text:string){return response}
  private accept() {
    if(this.turn && !this.turn.accepted){
      this.turn.accepted=true
      this.emit('agentWork')
      this.turn.receipt.onAccepted?.()
    }
  }
  private save(event:AgentEvent,show=true) {
    const message=withTime(event,Date.now())
    try { if(!this.kimi)record(this.file,message) }
    catch {
      if (!this.lastStderr) {
        this.lastStderr='Não foi possível gravar o histórico local do agente ACP.'
        this.event({kind:'system',subtype:'message_error',raw:{message:this.lastStderr}})
      }
    }
    if(show)this.event(message)
  }
  private assistant(content:ContentBlock) {
    this.save({kind:'assistant',message:{role:'assistant',content:[content]},raw:{}})
  }
  private flush() {
    if(!this.buffer)return
    if(this.block==='text'){
      if(this.turn)this.turn.last=this.buffer
      this.assistant({type:'text',text:this.buffer})
    } else this.assistant({type:'thinking',thinking:this.buffer})
    this.buffer=''
  }
  // O prefixo do turno existe no ACP do Kimi, mas não no wire.jsonl.
  private toolKey(id:string){return this.kimi?id.replace(/^\d+:/,''):id}
  protected observe(_u:any){}
  private incoming(method:string,p:any,id?:string|number) {
    if(id!==undefined) {
      if(!this.rpc)return
      if(!this.turn?.written || this.turn.cancelled || (p?.sessionId!==this.sid&&!this.children.has(p?.sessionId)))return this.rpc.respond(id,cancelled)
      if(method.startsWith('terminal/')){
        if(method==='terminal/create')return this.terminal(id,p)
        const rpc=this.rpc
        void this.terminals.handle(method,p).then(r=>rpc.respond(id,r),()=>rpc.reject(id,'Unavailable terminal')).catch(()=>{})
        return
      }
      if(method==='elicitation/create'){
        if(this.question)return this.rpc.respond(id,{action:'cancel'})
        try{this.question={id,form:form(p)};this.state(this.status)}
        catch{this.rpc.reject(id,'Unsupported elicitation schema or URL')}
        return
      }
      if(method!=='session/request_permission')return this.rpc.respond(id)
      this.accept()
      return this.permission(id,p)
    }
    if(method!=='session/update'||!this.sid||!p?.update)return
    const u=p.update
    const child=this.children.get(p.sessionId)
    if(p.sessionId!==this.sid&&!child)return
    if(u.sessionUpdate==='subagent_update'&&this.turn?.written&&typeof u.sessionId==='string'&&u.sessionId!==this.sid){
      if(['completed','failed','cancelled','closed'].includes(u.status))this.children.delete(u.sessionId)
      else if(this.children.size<64)this.children.set(u.sessionId,{...emptyProgress(u.sessionId),description:brief(u.title??u.name),lastActivityAt:Date.now()})
      this.state(this.status);return
    }
    if(child){
      child.lastActivityAt=Date.now()
      if(u.sessionUpdate==='tool_call'){child.lastTool=brief(u.title);child.toolCount=(child.toolCount??0)+1;this.state(this.status)}
      return
    }
    this.observe(u)
    if(u.sessionUpdate==='available_commands_update'&&Array.isArray(u.availableCommands)){
      this.acpOptions.commands=u.availableCommands.map((c:any)=>c?.name).filter((v:any)=>typeof v==='string'&&/^[\w:-]{1,80}$/.test(v)).slice(0,200)
      this.state(this.status);return
    }
    if(u.sessionUpdate==='usage_update'&&u.cost&&Number.isFinite(u.cost.amount)&&u.cost.amount>=0&&/^[A-Z]{3}$/.test(u.cost.currency)){
      const unit=u.cost.currency, value=u.cost.amount, prev=this.prices.get(unit)??0
      this.prices.set(unit,value)
      if(this.turn?.written)this.turn.reported={source:'engine',unit,value:(this.turn.reported?.value??0)+(value<prev?value:value-prev)}
    }
    if(u?.sessionUpdate==='config_option_update'){
      this.configure(u)
      if(this.file)this.state(this.status)
      return
    }
    // session/load pode repetir todo o histórico antes da resposta.
    if(!this.turn?.written || this.turn.cancelled)return
    switch(u?.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const text=textOf(u.content)
        if(!text)return
        this.accept()
        const block=u.sessionUpdate==='agent_message_chunk'?'text':'thinking'
        if(this.block!==block)this.flush()
        this.block=block
        this.buffer+=text
        if(block==='text')this.event({kind:'stream',text,raw:{}})
        break
      }
      case 'plan':
        if(Array.isArray(u.entries)){
          this.flush()
          this.assistant({type:'tool_use',id:randomUUID(),name:'TodoWrite',input:{todos:u.entries.map((e:any)=>({content:e.content,status:e.status}))}})
        }
        break
      case 'tool_call':
      case 'tool_call_update': {
        const id=u.toolCallId
        if(this.completedTools.has(id))return
        if(typeof id!=='string'||!id)return
        this.accept()
        this.flush()
        if(!this.tools.has(id)){
          this.tools.set(id,'')
          let input=u.rawInput
          if(!input&&this.kimi)try{input=JSON.parse(textOf(u.content?.[0]?.content))}catch{}
          if(this.kimi)input=kimiInput(input)
          if(object(input))this.inputs.set(id,input)
          const diff=u.content?.find?.((c:any)=>c.type==='diff')
          if(diff)input={file_path:diff.path,old_string:diff.oldText,new_string:diff.newText}
          this.assistant({type:'tool_use',id:this.toolKey(id),name:diff?'Edit':typeof u.title==='string'?u.title:'ACP',input:input??{file_path:u.locations?.[0]?.path}})
        }
        const out=Array.isArray(u.content)?u.content.map((c:any)=>c?.type==='terminal'?this.terminals.read(c.terminalId):textOf(c?.content)).filter(Boolean).join('\n'):''
        if(out)this.tools.set(id,out)
        if(u.status==='completed'||u.status==='failed'){
          // O texto de progresso pode preceder uma resposta final só em rawOutput.
          const final=typeof u.rawOutput==='string'?u.rawOutput:
            u.rawOutput==null?undefined:JSON.stringify(chatMedia(u.rawOutput))
          const content=out || (final ?? this.tools.get(id) ?? '')
          this.save({kind:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:this.toolKey(id),content,...(this.authorized.delete(id)?{sessionGrant:true}:{}),is_error:u.status==='failed'}]},raw:{}})
          this.inputs.delete(id)
          this.completedTools.add(id)
          this.tools.delete(id)
        }
        break
      }
      case 'usage_update':
        if(Number.isSafeInteger(u.used)&&u.used>=0 && Number.isSafeInteger(u.size)&&u.size>0)
          this.event({kind:'context',contextTokens:u.used,contextWindow:u.size,raw:{}})
    }
  }
  validateQuestionAnswer(answers:Record<string,string>, groups?:string[][]){
    if(!this.question)throw new UserError('question_changed','Pergunta encerrada.')
    this.question.form.answer(answers,groups)
  }
  answerQuestion(answers:Record<string,string>, groups?:string[][]){
    if(!this.question)throw new Error('Pergunta encerrada.')
    const {id,form}=this.question
    const tool=form.pending.toolUseId
    this.rpc!.respond(id,form.answer(answers,groups),ok=>this.emit('questionWrite',tool,ok))
    this.question=undefined;this.state(this.status)
  }
  dismissQuestion(){
    if(this.question){
      const {id,form}=this.question
      this.rpc?.respond(id,{action:'decline'},ok=>this.emit('questionWrite',form.pending.toolUseId,ok))
    }
    this.question=undefined;this.state(this.status)
  }
  private terminal(id:string|number,p:any){
    const rpc=this.rpc!
    if(this.opts.readOnly||this.opts.permissionMode==='plan'||this.grants.size>=32)return rpc.reject(id,'Terminal not permitted')
    try{
      const root=this.opts.projectPath
      const spec=command(root,p)
      const start=()=>{
        try{this.accept();rpc.respond(id,this.terminals.create(spec,root,this.opts.terminalMarker))}
        catch{rpc.reject(id,'Cannot start terminal')}
      }
      // O Kimi 0.38 não liga terminal/create ao toolCallId. Só reaproveitar
      // uma aprovação do mesmo Bash, argumentos, diretório e sessão, uma vez.
      // A CLI acrescenta estes quatro valores constantes depois da licença.
      // Qualquer outra variável ou valor exige o cartão com o ambiente exato.
      const defaults:Record<string,string>={NO_COLOR:'1',TERM:'dumb',GIT_TERMINAL_PROMPT:'0',SHELL:'/bin/bash'}
      const fixed=this.kimi&&Object.entries(spec.env).every(([k,v])=>Object.hasOwn(defaults,k)&&defaults[k]===v)
      const fingerprint=JSON.stringify([spec.owner,spec.command,spec.args,spec.cwd,fixed?{}:spec.env])
      // O protocolo antigo não traz o ID em terminal/create. Vincule a
      // indicação ao cartão apenas quando o comando o identificar sem dúvida.
      const found=this.approvals.indexOf(fingerprint)
      if(found>=0){this.approvals.splice(found,1);return start()}
      if(this.opts.permissionMode==='bypassPermissions')return start()
      if(this.bashConversation===this.sid&&spec.owner===this.sid&&fixed&&spec.cwd===root&&
         spec.command==='/bin/bash'&&spec.args.length===2&&spec.args[0]==='-c'&&
         spec.args[1].startsWith("cd '"+root+"' && ")){
        const matches=[...this.inputs].filter(([,input])=>spec.args[1]==="cd '"+root+"' && "+input.command)
        if(matches.length===1)this.authorized.add(matches[0][0])
        return start()
      }
      const requestId=randomUUID(),createdAt=Date.now(),timeout=this.opts.permissionTimeoutMs?.()??900000
      const card:PendingPermission={requestId,createdAt,expiresAt:createdAt+timeout,toolName:'Terminal ACP',toolUseId:requestId,
        input:{command:spec.command,args:spec.args,cwd:spec.cwd,env:spec.env},rules:[]}
      const timer=setTimeout(()=>this.answerPermission(requestId,'deny'),timeout)
      this.grants.set(requestId,{card,timer,id,once:'',start})
      this.state(this.status)
    }catch{rpc.reject(id,'Invalid terminal command or working directory')}
  }
  private permission(id:string|number,p:any) {
    const tool=p.toolCall
    const option=(kind:string)=>Array.isArray(p.options)?p.options.find((o:any)=>o?.kind===kind && typeof o.optionId==='string')?.optionId:undefined
    const once=option('allow_once')
    if(!once||typeof tool?.toolCallId!=='string'||this.grants.size>=32)return this.rpc!.respond(id,cancelled)
    const session=p.options.find((o:any)=>o.kind==='allow_always' &&
      (o.optionId==='allow_session'||this.kimi&&o.optionId==='approve_always'&&o.name==='Approve for this session'))?.optionId
    const requestId=randomUUID()
    const now=Date.now()
    const timeout=this.opts.permissionTimeoutMs?.()??900_000
    const input=object(tool.rawInput)?tool.rawInput:this.inputs.get(tool.toolCallId)??{}
    const cwd=this.opts.projectPath
    const approval=this.kimi&&p.sessionId===this.sid&&tool.title==='Bash'&&typeof input.command==='string'&&!cwd.includes("'")?
      JSON.stringify([this.sid,'/bin/bash',['-c',"cd '"+cwd+"' && "+input.command],cwd,{}]):undefined
    const card:PendingPermission={requestId,toolUseId:tool.toolCallId,toolName:typeof tool.title==='string'?tool.title:'ACP',
      sessionOnly:!!session,input,description:textOf(tool.content?.[0]?.content),rules:[],createdAt:now,expiresAt:now+timeout}
    const timer=setTimeout(()=>{if(this.grants.has(requestId))this.answerPermission(requestId,'deny')},timeout)
    this.grants.set(requestId,{id,card,once,approval,session,deny:option('reject_once'),timer})
    this.state(this.status)
  }
  answerPermission(requestId:string,decision:PermissionDecision) {
    const grant=this.grants.get(requestId)
    if(!grant)throw new UserError('permission_not_pending','Este pedido não está mais pendente.')
    if(decision!=='deny' && decision!=='once'&&!(decision==='session'&&grant.session))throw new Error('Permissão persistente indisponível.')
    this.grants.delete(requestId)
    clearTimeout(grant.timer)
    if(grant.start){
      if(decision==='once')grant.start()
      else this.rpc!.reject(grant.id,'Permission denied')
      this.state(this.status)
      return
    }
    if(decision==='session'&&grant.approval)this.bashConversation=this.sid
    if(decision!=='deny'&&grant.approval)this.approvals.push(grant.approval)
    const optionId=decision==='once'?grant.once:decision==='session'?grant.session:grant.deny
    try { this.rpc!.respond(grant.id,optionId?{outcome:{outcome:'selected',optionId}}:cancelled) }
    catch {return this.fail(new Error('Agente ACP desconectado.'))}
    this.state(this.status)
  }
  private clearGrants(reply=false,stopBackground=true) {
    if(reply&&this.question)this.rpc?.respond(this.question.id,{action:'cancel'})
    this.question=undefined
    this.terminals.clear(stopBackground)
    this.approvals=[]
    this.authorized.clear()
    this.inputs.clear()
    this.children.clear()
    for(const g of this.grants.values()) {
      clearTimeout(g.timer)
      if(reply)this.rpc!.respond(g.id,cancelled)
    }
    this.grants.clear()
  }
  protected finish(reason:string,error?:string) {
    if(!this.turn)return
    clearTimeout(this.cancelTimer)
    this.flush()
    const turn=this.turn
    this.turn=undefined
    this.clearGrants(false,reason==='cancelled')
    this.tools.clear()
    this.completedTools.clear()
    this.inputs.clear()
    if(!turn.written)turn.receipt.onRejected?.()
    const interrupted=reason==='cancelled'
    const isError=!interrupted && reason!=='end_turn'
    const message=error??(reason==='refusal'?'O agente recusou o pedido.':'O agente atingiu o limite do turno.')
    this.event({kind:'result',subtype:isError?'error':interrupted?'interrupted':'success',isError,
      resultText:isError?message:turn.last,costUsd:turn.reported?.unit==='USD'?turn.reported.value:0,
      costUnknown:turn.reported?.unit!=='USD',reported:turn.reported,raw:{},...this.resultFields()})
    if(!error)this.state(interrupted?'idle':'needs_attention')
  }
  protected resultFields():Partial<Extract<AgentEvent,{kind:'result'}>>{return {}}
  private fail(error:Error) {
    if(this.closed)return
    if(this.turn?.written&&!this.turn.accepted)this.emit("agentWork")
    this.terminals.clear()
    this.lastStderr=error.message
    this.finish('error',this.lastStderr)
    this.state('dead')
    void this.rpc?.stop()
  }
  markRead() { if(this.status==='needs_attention')this.state('idle') }
  async interrupt() {
    if(!this.turn||this.turn.cancelled)return
    this.turn.cancelled=true
    if(!this.turn.written)return
    try {
      this.clearGrants(true)
      this.rpc!.notify('session/cancel',{sessionId:this.sid})
      this.state('working')
      this.cancelTimer=setTimeout(()=>this.fail(new Error('O agente ACP não confirmou a interrupção.')),5000)
    } catch {this.fail(new Error('Agente ACP desconectado.'))}
  }
  async stop() {
    if(!this.closed){
      clearTimeout(this.cancelTimer)
      this.clearGrants()
      if(this.turn&&!this.turn.written)this.turn.receipt.onRejected?.()
      this.turn=undefined
      this.state('stopped')
    }
    await this.disconnect();await this.reaping
  }
}
