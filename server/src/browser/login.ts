import {randomUUID} from 'node:crypto'
import {domainToUnicode} from 'node:url'
import {z} from 'zod'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {protectedWrite} from '../private-card.js'
import {credentialName} from '../private-command.js'
import type {LocalVault} from '../local-vault.js'
import type {LoginCard} from '../../../shared/browser-login.js'
import {loginStep,type Step} from './steps.js'
import {forgetLogin} from './login-privacy.js'
import {fromSnapshot,loginPlan,type LoginPlan,type Parts} from './login-fields.js'
import type {TerminalTab} from './terminal-tab.js'
import type {TerminalKey} from './types.js'

const ref=z.string().regex(/^(f\d+)?e\d+$/).optional()
const request = z.lazy(() => z.strictObject({projectId:z.number().optional(),tabId:z.string().optional(),engine:z.string().optional(),credential:credentialName.optional(),codeCredential:credentialName.optional(),
  username:ref,password:ref,code:ref,submit:z.boolean().default(false)}))
const secret=z.string().min(1).max(8192).regex(/^[^\0\r\n]+$/)
const choice=z.strictObject({name:credentialName,id:z.string().uuid(),revision:z.number().int()})
const decision = z.lazy(() => z.strictObject({id:z.string().uuid(),action:z.enum(['deny','fill']),hours:z.union([z.literal(1),z.literal(8)]).optional(),
  login:choice.optional(),totp:choice.optional(),username:secret.optional(),password:secret.optional(),code:secret.optional(),saveAs:credentialName.optional()}))
type Decision=z.infer<typeof decision>
type Live=TerminalKey&{extraTab?:boolean;localId:string;generation?:string;status:string}
export interface LoginOptions{
  local?:LocalVault;secure:boolean;isAdmin:(id:number)=>boolean;sessions:()=>Live[]
}
type Names={credential?:string;codeCredential?:string}
type Ticket=Names&{id:string;plan:LoginPlan;source:LoginCard['source'];session?:string;allowed:()=>boolean
  timer:NodeJS.Timeout;complete:(r:string)=>void;off:()=>void;busy?:boolean;until:number;owner?:number}
type Receipt={session:string;state:string;until:number;unread:boolean;waiting:Set<()=>void>}
type Grant={owner:number;until:number;data:Decision;allowed:()=>boolean}
export function loginReason(e:unknown){
  const s=e instanceof Error?e.message:''
  if(/^form:https?:\/\/[a-zA-Z0-9.:[\]-]+$/.test(s))return s
  return ['field','origin','changed','form','after','locked','busy','missing','duplicate','forbidden','expired','denied'].includes(s)?s:'changed'
}
export class BrowserLogins{
  private pending=new Map<string,Ticket>()
  // Sem plano, valores, referências ou callback de aprovação no recibo.
  private receipts=new WeakMap<TerminalTab,Map<string,Receipt>>()
  private grants=new Map<TerminalTab,Map<string,Grant>>()
  private used=new Set<TerminalTab>()
  private off?:()=>void
  constructor(private options:LoginOptions,private permits:(tab:TerminalTab,agent:boolean)=>boolean,private notify:(id:number)=>void){
    this.off=options.local?.onRevoke(()=>{
      this.grants.clear()
      if(!this.options.local?.open)for(const tab of this.used)forgetLogin(tab.context)
      for(const t of this.pending.values())this.notify(t.plan.tab.key.projectId)
    })
  }
  private get vault(){return process.env.CLAUDINEI_VAULT==='0'?undefined:this.options.local}
  private session(tab:TerminalTab){
    const k=tab.key
    const live=this.options.sessions().filter(s=>s.projectId===k.projectId&&s.engine===k.engine&&
      (k.tabId?s.tabId===k.tabId:!s.extraTab)&&['idle','needs_attention','working','background'].includes(s.status))
    if(live.length===1)return JSON.stringify([live[0].localId,live[0].generation,live[0].tabId])
  }
  private usable(t:Ticket){
    return process.env.CLAUDINEI_PRIVATE_CARDS!=='0'&&t.until>Date.now()&&t.plan.valid()&&t.allowed()&&
      this.permits(t.plan.tab,t.source==='agent')&&(t.source!=='agent'||!!t.session&&this.session(t.plan.tab)===t.session)
  }
  private choices(t:Ticket):LoginCard['choices']{
    const v=this.vault
    if(!v?.open)return []
    const project=t.plan.tab.key.projectId
    return v.status().items.flatMap(({name,id,kind,revision,projects,uses})=>
      (kind==='login'||kind==='totp')&&projects.includes(project)&&uses.some(u=>u.kind==='browser'&&u.origin===t.plan.origin)?[{name,id,revision,kind}]:[])
  }
  list(owner:number){
    const rows:LoginCard[]=[]
    for(const t of this.pending.values()){
      if(t.busy||t.owner&&owner!==t.owner)continue
      if(!this.usable(t)){this.end(t,'changed');continue}
      const {origin,tab,keys,submit}=t.plan
      const url=new URL(origin)
      const display=origin.replace(url.hostname,domainToUnicode(url.hostname)||url.hostname)
      rows.push({...tab.key,origin,display,id:t.id,fields:keys,submit,credential:t.credential,codeCredential:t.codeCredential,
        source:t.source,vault:!this.vault?'off':this.vault.open?'open':'locked',choices:this.choices(t)})
    }
    return rows
  }
  private find(tab:TerminalTab,id:string){
    const row=this.receipts.get(tab)?.get(id)
    if(row&&row.until>Date.now()&&!tab.closedReason()&&row.session===this.session(tab))return row
  }
  async status(tab:TerminalTab,id:string,wait:number){
    const row=this.find(tab,id)
    if(!row)return 'unknown'
    if(wait>0&&row.state==='pending'&&row.waiting.size<4){
      await new Promise<void>(resolve=>{
        const wake=()=>{clearTimeout(timer);row.waiting.delete(wake);resolve()}
        const timer=setTimeout(wake,wait*1000)
        row.waiting.add(wake)
      })
    }
    return this.find(tab,id)?.state??'unknown'
  }
  notices(tab:TerminalTab){
    const notices:string[]=[]
    for(const [id,r] of this.receipts.get(tab)??[]){
      if(!r.unread||!this.find(tab,id))continue
      r.unread=false
      notices.push('Login '+id+': '+r.state)
    }
    return notices
  }
  private end(t:Ticket,state:string){
    if(!this.pending.delete(t.id))return
    clearTimeout(t.timer);t.off();void t.plan.dispose()
    const receipt=this.receipts.get(t.plan.tab)?.get(t.id)
    if(receipt){
      receipt.state=state.startsWith('form:')?'form':state
      receipt.until=Date.now()+1800000
      receipt.unread=true
      for(const wake of receipt.waiting)wake()
    }
    t.complete(state)
    this.notify(t.plan.tab.key.projectId)
  }
  private scope(t:Ticket){
    return JSON.stringify([t.session,t.plan.origin,t.plan.keys,t.credential,t.codeCredential,t.plan.submit])
  }
  async replay(tab:TerminalTab,step:Step,owner:number,allowed:()=>boolean){
    if(!step.fields?.length||!this.options.isAdmin(owner)||!allowed())throw Error('forbidden')
    const selectors={username:'input:is([autocomplete=username],[type=email]):visible',password:'input[type=password i]:visible',code:'input[autocomplete=one-time-code]:visible'}
    const targets=Object.fromEntries(step.fields.map(k=>[k,tab.page().locator(selectors[k])]))
    const plan=await loginPlan(tab,targets,step.submit)
    if(step.url!==plan.origin){await plan.dispose();throw Error('changed')}
    return this.ask(plan,'replay',{credential:step.credential,codeCredential:step.codeCredential},owner,allowed)
  }
  async operator(tab:TerminalTab,owner:number,name:string,allowed:()=>boolean){
    if(!allowed()||!this.permits(tab,false))throw Error('forbidden')
    if([...this.pending.values()].some(t=>t.plan.tab===tab))throw Error('busy')
    tab.baton.operatorAct({userId:owner,name})
    const page=tab.page()
    const password=page.locator('input[type=password i]:visible:not([disabled])')
    if(await password.count()!==1)throw Error('field')
    const user=page.locator('input:is([autocomplete=username],[type=email]):visible:not([disabled])')
    const targets=await user.count()===1?{password,username:user}:{password}
    const plan=await loginPlan(tab,targets)
    return this.ask(plan,'operator',{},owner,allowed)
  }
  async agent(tab:TerminalTab,body:unknown){
    const r=request.safeParse(body)
    if(!r.success||tab.baton.state().kind!=='free')throw Error('field')
    const {username,password,code,credential,codeCredential,submit}=r.data
    const plan=await loginPlan(tab,fromSnapshot(tab,{username,password,code}),submit)
    return this.ask(plan,'agent',{credential,codeCredential})
  }
  async ask(plan:LoginPlan,source:Ticket['source'],names:Names={},owner?:number,allowed=()=>true){
    const {tab}=plan,id=randomUUID()
    if(this.pending.size>=64||[...this.pending.values()].some(t=>t.plan.tab===tab)){
      await plan.dispose();throw Error('busy')
    }
    let complete!:(s:string)=>void
    const finished=new Promise<string>(resolve=>{complete=resolve})
    const ms=source==='replay'?120000:1800000
    const t:Ticket={id,plan,source,...names,owner,allowed,session:this.session(tab),until:Date.now()+ms,complete,off:()=>{},
      timer:setTimeout(()=>this.end(t,'expired'),ms).unref()}
    this.pending.set(id,t)
    t.off=tab.onClosed(()=>this.end(t,'changed'))
    if(!this.usable(t)){this.end(t,'changed');throw Error('changed')}
    if(source==='agent'&&t.session){
      const history=this.receipts.get(tab)??new Map<string,Receipt>()
      for(const [k,r] of history)if(r.until<=Date.now()||r.session!==t.session)history.delete(k)
      if(history.size>=64)history.delete(history.keys().next().value!)
      history.set(id,{session:t.session,state:'pending',until:t.until,unread:false,waiting:new Set()})
      this.receipts.set(tab,history)
    }
    const key=this.scope(t)
    const g=this.grants.get(tab)?.get(key)
    if(source==='agent'&&g&&g.until>Date.now()&&g.allowed()&&this.options.isAdmin(g.owner)){
      return this.decide({...g.data,id},g.owner,g.allowed,true)
    }
    this.notify(tab.key.projectId)
    if(source==='replay')return finished
    if(source==='operator')return 'pending'
    let wait:NodeJS.Timeout|undefined
    try{return await Promise.race([finished,new Promise<string>(r=>{wait=setTimeout(()=>r('pending:'+id),1500)})])}
    finally{clearTimeout(wait)}
  }
  async decide(d:Decision,owner:number,allowed:()=>boolean,automatic=false){
    const t=this.pending.get(d.id)
    if(!t||t.busy||t.owner&&t.owner!==owner||!this.options.isAdmin(owner)||!allowed())throw Error('expired')
    if(d.action==='deny'){this.end(t,'denied');return 'denied'}
    const {plan}=t,{tab,origin,keys}=plan
    const project=tab.key.projectId
    const use={kind:'browser' as const,origin}
    const query={project,owner,via:'browser' as const,use,requester:t.source==='agent'?tab.key.engine:t.source}
    const check=()=>{
      if(!this.pending.has(t.id)||!this.usable(t)||!this.options.isAdmin(owner)||!allowed())throw Error('changed')
    }
    t.busy=true
    tab.busyInputs.add(t)
    try{
      check()
      await plan.prepare()
      check()
      const vault=this.vault,choices=this.choices(t)
      const needsLogin=keys.some(k=>k!=='code'),needsCode=keys.includes('code')
      const match=(entry:Decision['login'],kind:'login'|'totp')=>!entry||choices.some(x=>
        x.kind===kind&&x.name===entry.name&&x.id===entry.id&&x.revision===entry.revision)
      if(!match(d.login,'login')||!match(d.totp,'totp')||!needsLogin&&d.login||!needsCode&&d.totp)throw Error('changed')
      if(d.hours&&((needsLogin&&!d.login)||(needsCode&&!d.totp)||t.source!=='agent'||
        d.login&&d.login.name!==t.credential||d.totp&&d.totp.name!==(t.codeCredential??t.credential)))throw Error('forbidden')
      if(d.saveAs){
        if(!vault?.open||d.login||!d.username||!d.password||!needsLogin)throw Error('missing')
        await vault.act({action:'save',name:d.saveAs,label:d.saveAs,kind:'login',username:d.username,value:d.password,
          projects:[project],uses:[use]},allowed,owner)
        check()
      }
      const values:Parts<string>={}
      const send=async()=>{
        check()
        if(!this.used.has(tab)){
          this.used.add(tab)
          tab.onClosed(()=>{this.used.delete(tab);this.grants.delete(tab)})
        }
        const finish=loginStep(plan,t.source==='agent'?'agent':'operator',d.login?.name??d.saveAs,d.totp?.name)
        try{await plan.fill(values);finish(true)}catch(e){finish(false);throw e}
      }
      const code=async()=>{
        if(!needsCode)return send()
        if(d.totp)return vault!.resolveCredential({...query,...d.totp},x=>{values.code=x.value.toString();return send()})
        values.code=d.code
        return send()
      }
      if(d.login){
        await vault!.resolveCredential({...query,...d.login},x=>{
          if(keys.includes('username'))values.username=x.username?.toString()
          if(keys.includes('password'))values.password=x.value.toString()
          return code()
        })
      }else{
        if(keys.includes('username'))values.username=d.username
        if(keys.includes('password'))values.password=d.password
        await code()
      }
      if(!allowed()||!this.options.isAdmin(owner)||!this.permits(tab,t.source==='agent'))throw Error('after')
      if(d.hours&&!automatic&&vault?.open){
        const grants=this.grants.get(tab)??new Map<string,Grant>()
        grants.set(this.scope(t),{owner,until:Date.now()+d.hours*3600000,allowed,
          data:{action:'fill',id:d.id,login:d.login,totp:d.totp}})
        this.grants.set(tab,grants)
      }
      this.end(t,'filled')
      return 'filled'
    }catch(e){
      const reason=loginReason(e)
      this.grants.get(tab)?.delete(this.scope(t))
      this.end(t,reason)
      throw Error(reason)
    }finally{tab.busyInputs.delete(t)}
  }
  register(app:FastifyInstance){
    const ok=(r:FastifyRequest)=>r.authUser?.kind==='user'&&r.authUser.isAdmin&&this.options.isAdmin(r.authUser.id)&&
      r.accessAllowed?.()&&protectedWrite(r,this.options.secure)
    app.post('/api/browser-login',{bodyLimit:32768,onRequest:async(r,reply)=>{
      reply.header('Cache-Control','no-store')
      if(!ok(r))return reply.code(403).send()
    },errorHandler:(_e,_r,reply)=>reply.code(400).send({error:'field'})},async(r,reply)=>{
      const owner=r.authUser?.kind==='user'?r.authUser.id:0
      const input=r.body as Record<string,unknown>
      r.body=undefined
      if(input?.action==='list')return this.list(owner)
      const parsed=decision.safeParse(input)
      if(!parsed.success)return reply.code(400).send({error:'field'})
      const allowed=r.accessAllowed!
      try{return {state:await this.decide(parsed.data,owner,allowed)}}
      catch(e){return reply.code(409).send({error:loginReason(e)})}
    })
    app.addHook('preClose',async()=>this.close())
  }
  close(){
    this.off?.()
    for(const t of this.pending.values())this.end(t,'expired')
    for(const tab of this.used)forgetLogin(tab.context)
    this.grants.clear();this.used.clear()
  }
}
