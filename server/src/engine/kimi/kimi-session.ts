import { statSync,createReadStream,readFileSync,writeFileSync,realpathSync,cpSync,lstatSync } from 'node:fs'
import { join,basename,dirname,sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { AcpSession } from '../acp/session.js'
import type { EngineSessionOptions } from '../types.js'
import { config } from './kimi-config.js'
import { kimiHomeFor,ensureKimiHome, ensureKimiHomeAt } from './kimi-home.js'
import { latestSessionId, sessionDirOf, type TurnTokens } from './kimi-history.js'

// O ACP da 0.38 responde end_turn até quando o provedor falha. Ler só
// o trecho gravado por este pedido, no home desta sessão (inclusive lateral).
export class KimiSession extends AcpSession {
  private home:string
  private offset=0
  private usageRecorded=false
  private tokens?:TurnTokens
  private failure?:string
  compactingSince?:number
  constructor(opts:EngineSessionOptions & {binOverride?:string}){
    const home=opts.dataRoot?ensureKimiHomeAt(opts.dataRoot):ensureKimiHome(opts.projectPath,opts.hermes)
    if(opts.dataRoot&&opts.forkFrom)prepareSide(opts.projectPath,opts.forkFrom.sourceId,home)
    const resumeSessionId=opts.resumeSessionId??(opts.continueLatest&&!opts.forkFrom&&!opts.dataRoot?
      latestSessionId(opts.projectPath)??undefined:undefined)
    super({id:'kimi',label:'Kimi Code',icon:'🌙',command:opts.binOverride??process.env.CLAUDINEI_KIMI_BIN??'kimi',args:['acp'],
      env:{KIMI_CODE_HOME:home,CLAUDINEI_TAB_ID:opts.hermes?.tabId??'',
        CLAUDINEI_PROJECT_ID:String(opts.hermes?.projectId??''),CLAUDINEI_API:opts.hermes?.apiUrl??''}},
      {...opts,resumeSessionId,permissionMode:opts.readOnly?'plan':opts.permissionMode??'bypassPermissions'})
    this.home=home
  }
  protected defaultModel(){return config().defaultModel}
  protected defaultEffort(){return config().efforts?.[this.acpModel??'']}
  private compactResult?:boolean
  protected observe(u:any){
    if(!this.compactingSince||u.sessionUpdate!=='agent_message_chunk')return
    const text=u.content?.text
    if(/^Compaction completed/i.test(text))this.compactResult=true
    if(/^Compaction (failed|cancelled)/i.test(text))this.compactResult=false
  }
  private wire(){
    const dir=sessionDirOf(this.opts.projectPath,this.sid,this.home)
    return dir?join(dir,'agents','main','wire.jsonl'):undefined
  }
  protected beforePrompt(text:string){
    this.tokens=this.failure=undefined
    this.usageRecorded=false
    this.offset=0
    const file=this.wire()
    if(file)try{this.offset=statSync(file).size}catch{}
    if(/^\/compact(?:\s|$)/.test(text)){this.compactResult=undefined;this.compactingSince=Date.now();this.state(this.status)}
  }
  compact(){this.send('/compact')}
  // readline emite também a última linha sem LF. Só avançar depois do
  // delimitador real, inclusive quando um caractere ocupa mais de um byte.
  private async *completeLines(file:string,size:number){
    let parts:Buffer[]=[]
    for await(const chunk of createReadStream(file,{start:this.offset,end:size-1})){
      let start=0
      for(let i=chunk.indexOf(10);i>=0;i=chunk.indexOf(10,start)){
        const tail=chunk.subarray(start,i)
        const line=parts.length?Buffer.concat([...parts,tail]):tail
        this.offset+=line.length+1
        yield line.toString('utf8')
        parts=[]
        start=i+1
      }
      if(start<chunk.length)parts.push(chunk.subarray(start))
    }
  }
  private async outcome(){
    const file=this.wire()
    if(!file)return
    const size=statSync(file).size
    if(size<=this.offset)return
    let reason:string|undefined, retry=false
    for await (const line of this.completeLines(file,size)){
      let entry
      try{entry=JSON.parse(line)}catch{continue}
      if(!entry)continue
      if(retry&&entry.event?.type==='step.begin')this.event({kind:'system',subtype:'retry',raw:{}})
      if(entry.event?.type==='step.end')retry=entry.event.finishReason==='error'
      if(entry.type==='turn.step.retrying'||entry.event?.type==='step.retrying')
        this.event({kind:'system',subtype:'retry',raw:{}})
      // 0.38 registra o uso antes da ferramenta. Se ela for cancelada, não
      // haverá uso no step.end. Em arquivos antigos pode haver só o step.end.
      const end=entry.type==='context.append_loop_event'&&entry.event?.type==='step.end'
      const u=entry.type==='usage.record'?entry.usage:end&&!this.usageRecorded?entry.event.usage:undefined
      if(entry.type==='usage.record'&&u)this.usageRecorded=true
      if(end||entry.event?.type==='step.begin')this.usageRecorded=false
      if(u){
        const t=this.tokens??={input:0,cachedInput:0,output:0,reasoning:0,total:0}
        t.input+=(u.inputOther??0)+(u.inputCacheCreation??0)
        t.cachedInput+=u.inputCacheRead??0
        t.output+=u.output??0
        t.total=t.input+t.output
      }
      if(entry.type==='turn.ended'){
        reason=entry.reason
        if(reason==='failed'){
          const code=String(entry.error?.code??'')
          this.failure='Kimi: '+(/^[\w.-]{1,80}$/.test(code)?code:'erro do provedor')+'. Confira a conversa antes de tentar de novo.'
        }
      }
    }
    return reason
  }
  protected async complete(response:Promise<any>,text:string){
    try{
      let result
      try{result=await response}
      catch(error){
        // Na falha de autenticação o ACP devolve erro de RPC em vez de
        // stopReason. A escrita já aconteceu e pode ter havido ferramentas.
        await this.outcome().catch(()=>undefined)
        if(!this.failure)throw error
        return {stopReason:'refusal'}
      }
      if(this.compactingSince&&result.stopReason==='end_turn'){
        while(this.compactResult===undefined&&this.status==='working'&&this.rpc&&Date.now()-this.compactingSince<120000)await wait(100)
        if(!this.compactResult){this.failure='Kimi não confirmou a compactação.';return {stopReason:'refusal'}}
        this.event({kind:'system',subtype:'compact_boundary',raw:{}})
        return result
      }
      if(/^\/[\w-]+(?:\s|$)/.test(text)&&this.acpOptions.commands.includes(text.slice(1).split(/\s/)[0]))return result
      for(let attempt=0;attempt<10;attempt++){
        const reason=await this.outcome().catch(()=>undefined)
        if(reason==='completed'||result.stopReason!=='end_turn')return result
        if(reason==='cancelled'||reason==='interrupted')return {stopReason:'cancelled'}
        if(reason)break
        await wait(50)
      }
      this.failure??='Kimi não confirmou o fim do turno. Confira a conversa antes de repetir.'
      return {stopReason:'refusal'}
    }finally{this.compactingSince=undefined}
  }
  protected resultFields(){
    if(this.failure)this.event({kind:'system',subtype:'message_error',raw:{message:this.failure,
      i18nKey:'chat.kimiFailed',i18nParams:{code:this.failure.match(/provider[.][\w.-]+/)?.[0]??'Kimi'}}})
    return {inputExcludesRead:true,tokens:this.tokens,...(this.failure?{resultText:this.failure}:{})}
  }
}

// O fork da CLI precisa enxergar a origem no índice do próprio home.
// Preparar uma cópia independente e rebasear os caminhos internos do Kimi.
function prepareSide(project:string,id:string,home:string){
  const source=sessionDirOf(project,id)
  const root=join(kimiHomeFor(project),'sessions')
  if(!source||!/^session_[\w-]+$/.test(id)||basename(source)!==id||
     !realpathSync(source).startsWith(realpathSync(root)+sep))throw Error('Origem Kimi inválida.')
  const dest=join(home,'sessions',basename(dirname(source)),id)
  cpSync(source,dest,{recursive:true,filter:path=>!lstatSync(path).isSymbolicLink()})
  const file=join(dest,'state.json')
  const state=JSON.parse(readFileSync(file,'utf8'))
  for(const agent of Object.values<any>(state.agents)){
    if(typeof agent.homedir!=='string'||!agent.homedir.startsWith(source+sep))throw Error('Origem Kimi inválida.')
    agent.homedir=dest+agent.homedir.slice(source.length)
  }
  writeFileSync(file,JSON.stringify(state))
  writeFileSync(join(home,'session_index.jsonl'),JSON.stringify({sessionId:id,sessionDir:dest,workDir:project})+'\n')
}
