import {phoneNow} from './phoneClock'
import type { RemoteTarget } from '../../shared/remote'
import {ordinary,phoneLength} from '../../shared/phone-queue'
export {ordinary}
import {receiptOf,type PhonePost} from './phoneOperation'
import {newOperation} from './questionChannel'

const accessKey='claudinei.phone.access'
export function storedAccess(){
  try{
    const a=JSON.parse(localStorage.getItem(accessKey)??'null')
    if(typeof a?.token==='string' && typeof a.owner==='string' && Number.isFinite(a.expires))
      return a as {owner:string;token:string;expires:number}
  }catch{/* armazenamento bloqueado */}
}
export function forgetAccess(owner:string){
  if(storedAccess()?.owner===owner)localStorage.removeItem(accessKey)
}
const prefix='claudinei.outbox.v1.'
const ttl=3600000
const limit=64*1024
const size=(s:string)=>new TextEncoder().encode(s).length
const states=['draft','waiting','sending','received','uncertain','review','editing','expired','cancelled'] as const
type State=typeof states[number]
export type Entry={
  id:string;target:string;revision:string;state:State;text:string;dictated:boolean;until:number
  decisionRevision?:string;retryAt?:number;attempts?:number
  preview?:string;receivedAt?:number;receivedOrder?:number;beforeEdit?:'waiting'|'draft'
  outcome?:'interrupted'|'closed'|'unknown'|'check'|'rejected'|'removed'|'decision'|'retry'
}
type Action='startEdit'|'discardEdit'|'pause'|'release'|'edit'|'review'|'up'|'down'|'cancel'|'remove'|'retry'|'arrived'|'restore'
type Snapshot={expires:number;rows:Entry[];last:number;sent?:Record<string,number>}
export const editable=(r:Entry)=>r.state==='draft'||r.state==='waiting'||r.state==='review'
export const resolved=(r:Entry)=>r.state==='received'||r.state==='expired'||r.state==='cancelled'

export const holdsPlace=(r:Entry)=>r.state==='editing'||r.outcome==='interrupted'
const canExpire=(r:Entry)=>editable(r)||r.state==='editing'
function keep(r:Entry,state:State):Entry {
  const row={...r,state,retryAt:undefined,attempts:undefined,outcome:undefined,beforeEdit:undefined}
  if(state==='received'){
    const start=Array.from(r.text.trim()).slice(0,18).join('')
    return {...row,text:'',receivedAt:phoneNow(),preview:start+(start.length<r.text.trim().length?'…':'')}
  }
  return state==='cancelled'?{...row,text:''}:row
}
function parse(text:string):Snapshot{
  if(size(text)>limit)throw Error('full')
  const saved=JSON.parse(text) as Snapshot
  if(!Number.isFinite(saved.last)||!Number.isFinite(saved.expires)||!Array.isArray(saved.rows)||saved.rows.length>55||saved.rows.filter(r=>r.state!=='received').length>50)throw Error('storage')
  for(const r of saved.rows){
    if(!states.includes(r.state)||!r.id||!r.target||!r.revision||![r.id,r.target,r.revision,r.text].every(v=>typeof v==='string')||
      !Number.isFinite(r.until)||r.until>saved.expires||typeof r.dictated!=='boolean'||
      (r.preview!==undefined&&(typeof r.preview!=='string'||r.preview.length>40))||
      (r.state==='expired'?r.text!==''&&!ordinary(r.text):resolved(r)?r.text!=='':!ordinary(r.text)))throw Error('unsafe')
  }
  return saved
}

export function pruneOutboxes(current?:string){
  try{
    for(const key of Object.keys(localStorage))if(key.startsWith(prefix)&&key!==prefix+current){
      try{
        const text=localStorage.getItem(key)!
        const data=parse(text)
        if(data.expires>phoneNow()){
          if(data.rows.some(r=>editable(r)&&r.until<=phoneNow())){
            data.rows=data.rows.map(r=>editable(r)&&r.until<=phoneNow()?keep(r,'expired'):r)
            localStorage.setItem(key,JSON.stringify(data))
          }
          continue
        }
      }catch{/* versão inválida */}
      localStorage.removeItem(key)
    }
  }catch{/* armazenamento bloqueado */}
}

// O titular é o identificador público fornecido pelo servidor, nunca o token.
// Cada mudança relê a versão compartilhada sob a trava. A rede fica fora
// dela para não prender Cancelar ou os outros terminais durante uma queda.
export class DeviceQueue {
  readonly key:string
  rows:Entry[]=[]
  saved=false
  private seen=new Set<string>()
  private sent:Record<string,number>={}
  private editing=new Map<string,{text:string;release:()=>void}>()
  private operations=new Map<string,Promise<void>>()
  private lock(id:string,kind='op'){return this.key+':'+kind+':'+id}

  // A trava de armazenamento dura só a leitura/gravação. A de cada item
  // cobre a ida à rede. O toque entra na fila dela, o automático não espera.
  private operate<T>(id:string,work:()=>Promise<T>,automatic=false){
    const prior=this.operations.get(id)
    const run=async()=>{
      if(prior)await prior
      if(this.closed)return
      if(typeof navigator.locks?.query!=='function')return work()
      return navigator.locks.request(this.lock(id),{ifAvailable:automatic},lock=>lock?work():undefined)
    }
    const task=run()
    const done=task.then(()=>{},()=>{})
    this.operations.set(id,done)
    return task.finally(()=>{if(this.operations.get(id)===done)this.operations.delete(id)})
  }
  // Uma aba fechada libera a trava do editor mesmo se não executar pagehide.
  private async openEditor(r:Entry){
    let release=()=>{}
    if(typeof navigator.locks?.query==='function'){
      const held=new Promise<void>(resolve=>{release=resolve})
      await new Promise<void>((resolve,reject)=>{
        void navigator.locks.request(this.lock(r.id,'edit'),{ifAvailable:true},lock=>{
          if(!lock){reject(Error('changed'));return}
          resolve()
          return held
        }).catch(reject)
      })
    }
    this.editing.set(r.id,{text:r.text,release})
  }
  private closeEditor(id:string){
    this.editing.get(id)?.release()
    this.editing.delete(id)
  }
  editText(id:string,value:string){
    const edit=this.editing.get(id)
    if(edit)edit.text=value
  }
  private sending=new Map<string,AbortController>()
  private elapsed=0
  private sampled=performance.now()
  // Prazos do QR usam a hora da resposta. Intervalos e novas tentativas
  // precisam continuar avançando mesmo após um ajuste no relógio do servidor.
  private timer(){
    const now=performance.now()
    this.elapsed=Math.max(phoneNow(),this.elapsed+Math.max(0,now-this.sampled))
    this.sampled=now
    return this.elapsed
  }
  private closed=false
  private chain=Promise.resolve()
  changed=()=>{}
  constructor(readonly owner:string, public expires:number,private token?:string){
    this.key=prefix+owner
  }
  private async run(fn:()=>void|Promise<void>){
    const work=async()=>{
      if(this.closed)return
      await this.load()
      if(this.closed||this.expires<=phoneNow())return
      const expired=this.rows.filter(r=>r.until<=phoneNow()&&(editable(r)||this.editing.has(r.id)))
      if(expired.length){
        this.write(this.rows.map(r=>{
          if(!expired.includes(r))return r
          const text=this.editing.get(r.id)?.text
          if(text===undefined||text===r.text)return keep(r,'expired')
          // Nunca persistir uma edição que a proteção de colagem recusaria.
          if(!ordinary(text))return r
          return {...keep(r,'expired'),text,dictated:false}
        }))
        for(const r of expired)if(this.rows.some(x=>x.id===r.id&&x.state==='expired'))this.closeEditor(r.id)
      }
      await fn()
    }
    const task=async()=>{if(navigator.locks)await navigator.locks.request(this.key,work);else await work()}
    const done=this.chain.then(task,task)
    this.chain=done.catch(()=>{})
    return done
  }
  private async load(){
    if(!navigator.locks)return
    let text
    try{text=localStorage.getItem(this.key)}catch{if(this.saved)throw Error('storage');return}
    if(!text){
      if(this.saved){this.saved=false;this.rows=this.rows.filter(r=>!this.seen.has(r.id));this.seen.clear();this.changed()}
      return
    }
    const data=parse(text)
    const held=new Set(data.rows.some(r=>r.state==='editing'||r.state==='sending')&&typeof navigator.locks.query==='function'
      ?(await navigator.locks.query()).held?.map(lock=>lock.name):[])
    if(this.closed)return
    const ids=new Set(data.rows.map(r=>r.id))
    const local=this.rows.filter(r=>!this.seen.has(r.id)&&!ids.has(r.id))
    this.expires=Math.max(this.expires,data.expires)
    this.timer()
    this.elapsed=Math.max(this.elapsed,data.last)
    this.sent=data.sent??{}
    this.seen=ids
    this.saved=true
    this.rows=[...data.rows.map((r):Entry=>{
      if(r.state==='sending'&&!this.sending.has(r.id)&&!held.has(this.lock(r.id)))return keep(r,'uncertain')
      if(r.state==='editing'&&!this.editing.has(r.id)&&!held.has(this.lock(r.id,'edit')))return {...r,state:'draft',outcome:'interrupted'}
      if(r.state==='draft'&&r.outcome==='interrupted'&&this.editing.has(r.id))return {...r,state:'editing',outcome:undefined}
      return r
    }),...local]
    if(data.expires<this.expires||local.length)this.write(this.rows)
    this.changed()
  }
  private write(rows:Entry[],save=this.saved){
    if(this.closed)return
    if(this.saved&&!localStorage.getItem(this.key)){this.clear();return}
    const history=rows.filter(r=>r.state==='received').sort((a,b)=>(b.receivedOrder??0)-(a.receivedOrder??0))
    const recent=new Set(history.slice(0,5))
    rows=rows.filter(r=>r.state!=='received'||recent.has(r))
    const data=JSON.stringify({expires:this.expires,rows,last:this.timer(),sent:this.sent})
    if(rows.length-recent.size>50 || size(data)>limit-(rows.filter(canExpire).length*64))throw Error('full')
    if(save){
      if(!navigator.locks)throw Error('storage')
      try{
        const prior=storedAccess()
        if(this.token && prior && prior.owner!==this.owner)throw Error('changed')
        const existing=localStorage.getItem(this.key)
        localStorage.setItem(this.key,data)
        try{
          if(this.token)localStorage.setItem(accessKey,JSON.stringify({owner:this.owner,token:this.token,expires:this.expires}))
        }catch(e){
          if(existing)localStorage.setItem(this.key,existing)
          else localStorage.removeItem(this.key)
          throw e
        }
        this.seen=new Set(rows.map(r=>r.id))
      }catch{throw Error('storage')}
    }else if(this.saved){
      localStorage.removeItem(this.key)
      forgetAccess(this.owner)
      this.seen.clear()
    }
    this.saved=save
    this.rows=rows
    this.changed()
  }
  reload(){return this.run(()=>{})}
  remember(on:boolean){return this.run(()=>this.write(on?this.rows:this.rows.filter(r=>r.state!=='expired'),on))}
  clear(){
    this.closed=true
    for(const c of this.sending.values())c.abort()
    this.sending.clear()
    for(const id of this.editing.keys())this.closeEditor(id)
    this.saved=false
    this.rows=[]
    try{localStorage.removeItem(this.key);forgetAccess(this.owner)}catch{/* revogado nesta aba */}
    this.changed()
  }
  add(target:RemoteTarget,text:string,dictated:boolean,decision=target.decisionRevision,review=false){
    return this.run(()=>{
      if(target.blocked||target.permissionRef||target.questionDraftId||!ordinary(text,dictated))throw Error('unsafe')
      if(target.questionOwner!==this.owner||!target.conversationRevision)throw Error('review')
      this.write([...this.rows,{id:newOperation(),target:target.localId,revision:target.conversationRevision,
        state:review?'review':'draft',decisionRevision:decision,outcome:review?'decision':undefined,text,dictated,until:Math.min(this.expires,phoneNow()+ttl)}])
    })
  }
  act(item:Entry,action:Action,value='',decisionRevision?:string){
    // Abortar precisa reagir mesmo quando a resposta do envio não chegar.
    const cancel=action==='cancel'&&item.state==='sending'
    const apply=()=>this.run(async()=>{
      const rows=this.rows.slice()
      const index=rows.findIndex(r=>r.id===item.id)
      const r=rows[index]
      if(cancel&&r?.state==='received')return
      if(!r || r.state!==item.state || r.text!==item.text)throw Error('changed')
      if(action==='arrived'&&r.state==='uncertain')rows.splice(index,1)
      else if(action==='cancel'&&r.state==='sending'){
        this.sending.get(r.id)?.abort()
        rows[index]={...keep(r,'uncertain'),outcome:'check'}
      }else if(action==='startEdit'&&(r.state==='draft'||r.state==='waiting')){
        rows[index]={...r,state:'editing',beforeEdit:r.state}
        await this.openEditor(r)
      }else if(r.state==='editing' && this.editing.has(r.id) && (action==='edit'||action==='discardEdit')){
        const save=action==='edit'
        if(save&&!ordinary(value))throw Error('unsafe')
        const state=r.beforeEdit??'draft'
        rows[index]=save?{...keep(r,state),text:value,dictated:false,id:newOperation(),
          outcome:r.outcome==='interrupted'?'interrupted':undefined}:{...r,state,beforeEdit:undefined}
      }
      else if(action==='remove' && (resolved(r)||editable(r)))rows.splice(index,1)
      else if(action==='cancel' && editable(r))rows[index]=keep(r,'cancelled')
      else if(action==='retry' && r.state==='uncertain' && r.outcome==='unknown')rows[index]=keep(r,'waiting')
      else if(editable(r)){
        if(action==='pause' && r.state==='waiting')rows[index]=keep(r,'draft')
        else if(action==='edit'){
          if(!ordinary(value))throw Error('unsafe')
          rows[index]={...keep(r,r.state==='review'?'review':'draft'),id:newOperation(),text:value,dictated:false}
        }else if(action==='review' && value && r.state==='review'){
          rows[index]={...keep(r,'draft'),revision:value,decisionRevision,id:newOperation()}
        }else if(action==='release' && r.state==='draft'){
          if(!ordinary(r.text,r.dictated))throw Error('unsafe')
          rows[index]=keep(r,'waiting')
        }else if(action==='up'||action==='down'){
          const d=action==='up'?-1:1
          let to=index+d
          while(rows[to]&&rows[to].target!==r.target)to+=d
          if(!rows[to]||!editable(rows[to]))throw Error('changed')
          rows[index]=rows[to]
          rows[to]=r
        }else throw Error('changed')
      }else throw Error('changed')
      try{this.write(rows)}
      catch(e){if(action==='startEdit')this.closeEditor(r.id);throw e}
      if(r.state==='editing')this.closeEditor(r.id)
    })
    return cancel?apply():this.operate(item.id,apply)
  }
  leaveEditor(id:string){
    if(!this.editing.has(id))return Promise.resolve()
    return this.run(()=>this.write(this.rows.map(r=>r.id===id&&r.state==='editing'
      ?{...keep(r,'draft'),outcome:'interrupted'}:r))).finally(()=>this.closeEditor(id))
  }
  private settle(r:Entry,result?:string){
    if(this.closed)return
    // Outra janela pode ter revogado a concessão durante o fetch.
    if(this.saved && !localStorage.getItem(this.key)){this.clear();return}
    const next=result==='confirmed'?{...keep(r,'received'),
      receivedOrder:1+Math.max(0,...this.rows.map(x=>x.receivedOrder??0))}:
      result==='rejected'?{...keep(r,'draft'),id:newOperation(),outcome:'rejected' as const}:
      {...keep(r,'uncertain'),outcome:result==='unknown'?'unknown' as const:'check' as const}
    this.write(this.rows.map(row=>row.id===r.id?next:row))
  }
  consult(item:Entry,post:PhonePost){
    return this.operate(item.id,async()=>{
      let result:string|undefined
      try{result=await receiptOf(post,item.target,item.id)}
      catch(e){if(e===401)this.clear();throw e}
      await this.run(()=>{
        const r=this.rows.find(r=>r.id===item.id)
        if(!r)return
        if(r.state==='received'){result='confirmed';return}
        if(result!==undefined&&(r.state==='uncertain'||r.state==='waiting'||result==='confirmed'||result==='rejected'))
          this.settle(r,result)
      })
      return result
    })
  }
  // Uma consulta desconhecida sozinha não libera a cópia. O servidor
  // precisa confirmar que cercou a tentativa contra um envio atrasado.
  returnToField(item:Entry,post:PhonePost,take:(row:Entry)=>boolean){
    return this.operate(item.id,async()=>{
      if(item.state!=='expired'&&item.state!=='uncertain'&&item.outcome!=='closed')throw Error('changed')
      let reply
      if(item.state==='uncertain'){
        try{reply=await post({action:'closeMissing',id:item.target,operationId:item.id})}
        catch(e){if(e===401||e===403)throw e;return 'unreachable'}
        if(reply?.operationId!==item.id)return 'unreachable'
      }
      const answer=reply
      let result='changed'
      await this.run(()=>{
        const r=this.rows.find(x=>x.id===item.id && x.target===item.target)
        if(r?.state==='received'){result='confirmed';return}
        if(!r||!r.text)return
        if(!answer&&r.state!=='expired'&&!(r.state==='draft'&&r.outcome==='closed'))return
        if(answer?.state==='confirmed'){
          this.settle(r,'confirmed')
          result='confirmed'
          return
        }
        if(item.state==='uncertain'&&!(answer?.state==='rejected'&&answer.closed===true)){
          this.settle(r,answer?.state==='rejected'?undefined:answer?.state)
          result='check'
          return
        }
        if(!take(r)){
          if(answer?.closed)this.write(this.rows.map(x=>x===r?{...keep(x,'draft'),id:newOperation(),outcome:'closed'}:x))
          result='occupied'
          return
        }
        this.write(this.rows.filter(x=>x!==r))
        result='restored'
      })
      return result
    })
  }
  private later(r:Entry,check:boolean){
    const attempts=Math.min(6,(r.attempts??0)+1)
    this.write(this.rows.map(x=>x.id===r.id?{...keep(r,check?'uncertain':'waiting'),
      attempts,retryAt:this.timer()+500*2**attempts,outcome:'retry'}:x))
  }
  async step(targets:RemoteTarget[],post:(body:object,signal?:AbortSignal)=>ReturnType<PhonePost>,
    available=()=>true,interval=0,pending=(_id:string)=>false){
    let selected:Entry|undefined
    await this.run(()=>{
      if(!available()||document.hidden)return
      const allowed=targets.filter(t=>t.questionOwner===this.owner)
      const rows=this.rows.map(r=>{
        const t=allowed.find(t=>t.localId===r.target)
        if(!t && r.state==='expired')return r.outcome==='removed'?r:{...r,outcome:'removed' as const}
        if(resolved(r)||r.state==='editing')return r
        if(!t)return r.outcome==='removed'?r:{...keep(r,r.state==='uncertain'||r.state==='sending'?'uncertain':'review'),outcome:'removed' as const}
        if(!editable(r)||r.state==='review')return r
        if(t.conversationRevision!==r.revision)return keep(r,'review')
        if(t.blocked||t.permissionRef||t.questionDraftId||t.decisionRevision!==r.decisionRevision)
          return {...keep(r,'review'),outcome:'decision' as const}
        return r
      })
      if(rows.some((r,i)=>r!==this.rows[i]))this.write(rows)
      const blocked=new Set<string>()
      for(const r of rows){
        if(blocked.has(r.target)||pending(r.target)||resolved(r)||r.state==='draft'&&!holdsPlace(r))continue
        blocked.add(r.target)
        if(this.operations.has(r.id))continue
        const t=allowed.find(t=>t.localId===r.target),now=this.timer()
        if(!t||t.blocked||t.questionDraftId||t.permissionRef||t.status==='compacting'||
          (r.retryAt??0)>now||now-(this.sent[r.target]??0)<interval)continue
        if(r.state!=='waiting'&&!(r.state==='uncertain'&&r.outcome==='retry'))continue
        if(phoneLength(r.text,r.dictated)>8000){this.settle(r,'rejected');return}
        if(!ordinary(r.text))throw Error('unsafe')
        if(!available()||document.hidden)return
        selected=r
        return
      }
    })
    const r=selected
    if(!r||this.operations.has(r.id))return
    await this.operate(r.id,async()=>{
      const checking=r.state==='uncertain'
      const controller=new AbortController()
      let ready=false
      await this.run(()=>{
        const first=this.rows.find(x=>x.target===r.target&&!resolved(x)&&(x.state!=='draft'||holdsPlace(x)))
        if(!available()||document.hidden||pending(r.target)||!first||first.id!==r.id||
          first.state!==r.state||first.outcome!==r.outcome||first.retryAt!==r.retryAt)return
        if(!checking){
          this.sent[r.target]=this.timer()
          this.write(this.rows.map(x=>x===first?keep(first,'sending'):x))
          this.sending.set(r.id,controller)
        }
        ready=true
      })
      if(!ready)return
      try{
        let result:string|undefined,error:unknown
        try{
          if(checking)result=await receiptOf(post,r.target,r.id)
          else {
            const reply=await post({action:'send',id:r.target,operationId:r.id,text:r.text,decisionRevision:r.decisionRevision,
              dictated:r.dictated,validUntil:r.until,conversationRevision:r.revision},controller.signal)
            result=reply.operationId===r.id?reply.state:undefined
          }
        }catch(e){
          error=e
          // O mesmo 409 cobre bloqueio passageiro e identidade encerrada.
          if(e===409)result=await receiptOf(post,r.target,r.id)
        }
        if(error===401)throw error
        await this.run(()=>{
          const current=this.rows.find(x=>x.id===r.id)
          if(!current||current.state==='received')return
          // O recibo definitivo vence inclusive um cancelamento local tardio.
          if(result==='confirmed'||result==='rejected'||error===400||error===413){
            this.settle(current,result??'rejected')
            return
          }
          if(controller.signal.aborted)return
          if(checking){
            if(current.state!=='uncertain'||current.outcome!=='retry')return
            if(!result)this.later(r,true)
            else if(result==='unknown'&&r.until>phoneNow()&&targets.some(t=>t.localId===r.target&&
              t.conversationRevision===r.revision&&t.decisionRevision===r.decisionRevision))
              this.write(this.rows.map(x=>x===current?{...keep(r,'waiting'),attempts:r.attempts}:x))
            else this.settle(r,result)
            return
          }
          if(current.state!=='sending' && (current.state!=='uncertain'||current.outcome))return
          if(error===403)this.write(this.rows.map(x=>x===current?{...keep(r,'review'),outcome:'removed'}:x))
          else if(error===429||result==='unknown')this.later(r,false)
          else if(error&&!result)this.later(r,true)
          else this.settle(r,result)
        })
      }catch(e){if(e===401)this.clear();throw e}
      finally{this.sending.delete(r.id)}
    },true)
  }
}
