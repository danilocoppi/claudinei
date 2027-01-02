import {getEngine} from '../engine/index.js'
import type {GuidanceHold,GuidanceSource,GuidanceTarget,QueuedGuidance} from '../../../shared/guidance.js'
import type {Db} from '../db.js'
import type {SessionManager} from '../claude/manager.js'
import {fingerprint,type Operation,type Receipt} from '../operation-receipts.js'
import type {OperatorQueueStore,QueueItem} from './operator-queue.js'

export type GuidanceLink={
  user:number; version?:number; source:GuidanceSource; target:GuidanceTarget
  project:number; engine:string; tab:string; localId:string; generation:string
  conversation:string|null; turn?:number; child?:string
}
export type CheckGuidance=(link:GuidanceLink)=>'ready'|'wait'|GuidanceHold

// Leitura independente do ciclo de vida da requisição. A ligação não guarda
// o texto. O único exemplar pendente continua na fila da aba.
export function guidanceQueue(db:Db,store:OperatorQueueStore,manager:Pick<SessionManager,'get'|'send'>,
  check:CheckGuidance|undefined,resolved:(p:number,e:string,again:boolean)=>void){
  const book=store.receipts
  const find=db.prepare('SELECT link,reason FROM queued_guidance WHERE item=?')
  const held=db.prepare('UPDATE queued_guidance SET reason=? WHERE item=?')
  const sending=new Map<number,string>()
  const receipt=(r:Receipt)=>sending.has(book.idFor(r.operationId))?
    {...r,state:'accepted' as const,sending:true}:r
  const get=(id:number)=>find.get(id) as {link:string;reason:GuidanceHold|null}|undefined
  const state=(id:number):QueuedGuidance|undefined=>{
    const row=get(id)
    if(!row)return
    if(row.reason)return {state:'held',reason:row.reason}
    if(sending.has(id))return {state:'sending'}
    if(book.item(id)?.state!=='accepted')return {state:'held',reason:'uncertain'}
    return {state:'waiting'}
  }
  function add(p:number,e:string,text:string,op:Operation,link:GuidanceLink){
    return book.accept(op.owner,op.operationId,op.command,()=>{
      const item=store.add(p,e,text,'enter-busy')
      db.prepare('INSERT INTO queued_guidance(item,link) VALUES(?,?)').run(item.id,JSON.stringify(link))
      return item
    })
  }
  function tryItem(item:QueueItem,allow:boolean):'skip'|'blocked'|'sent'|'held'{
    const row=get(item.id)
    if(!row || row.reason)return 'skip'
    if(sending.has(item.id))return 'blocked'
    const r=book.item(item.id)
    const link:GuidanceLink=JSON.parse(row.link)
    const hold=(reason:GuidanceHold)=>{
      db.transaction(()=>{
        if(r && reason!=='uncertain')book.complete(r.id,'rejected')
        held.run(reason,item.id)
      })()
      return 'held' as const
    }
    if(!r || r.state!=='accepted')return hold('uncertain')
    if(r.content!==fingerprint(item.text)||r.expires<=Date.now())return hold('changed')
    const result=check?.(link)??'wait'
    if(result!=='ready' && result!=='wait')return hold(result)
    if(!allow || result==='wait')return 'blocked'
    const id=link.localId
    const steer=link.target==='executor' && (getEngine(link.engine).chat?.steerReceipt || manager.get(id)?.acpOptions?.steer)
    sending.set(item.id,id)
    let synchronous=true
    book.complete(r.id,'uncertain')
    const finish=(outcome:'confirmed'|'uncertain'|'rejected'|'wait')=>{
      if(!sending.delete(item.id)||!db.open)return
      // 'wait' só ocorre antes de qualquer chamada ao motor.
      if(outcome==='wait'){
        book.complete(r.id,'accepted')
        return
      }
      if(outcome==='confirmed'){
        db.transaction(()=>{
          book.complete(r.id,'confirmed')
          store.remove(item.id)
        })()
      }else if(outcome==='rejected'){
        const current=check?.(link)
        hold(current==='finished'?'finished':'refused')
      }else hold('uncertain')
      // Se o callback foi síncrono o chamador ainda está percorrendo a fila.
      if(!synchronous)resolved(link.project,link.engine,true)
    }
    try {
      if(steer)manager.send(id,item.text,{echo:true,onSteer:finish})
      else {manager.send(id,item.text,{echo:true});finish('confirmed')}
      if(steer && !sending.has(item.id)){
        if(get(item.id)?.reason)return 'held'
        if(get(item.id))return 'blocked'
      }
      return 'sent'
    } catch {finish('uncertain');return 'held'}
    finally{synchronous=false}
  }
  function detach(id:number,edited=false){
    db.transaction(()=>{
      book.abandon(id)
      db.prepare("UPDATE operation_receipts SET queue_id=NULL,content=CASE WHEN ? THEN 'edited' ELSE content END WHERE queue_id=?").run(Number(edited),id)
      db.prepare('DELETE FROM queued_guidance WHERE item=?').run(id)
    })()
  }
  const inFlight=(localId:string)=>{
    for(const id of sending.values())if(id===localId)return true
    return false
  }
  return {state,add,tryItem,detach,receipt,inFlight}
}
