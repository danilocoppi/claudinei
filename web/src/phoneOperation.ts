import type {RemoteReceipt} from '../../shared/remote'
import {newOperation} from './questionChannel'

export type PhoneOutcome='confirmed'|'previous'|'review'|'uncertain'|'rejected'
export type PhonePost=(body:object)=>Promise<RemoteReceipt>

export async function receiptOf(post:PhonePost,id:string,operationId:string) {
  try {
    const r=await post({action:'receipt',id,operationId})
    return r?.operationId===operationId ? r.state : undefined
  } catch (e) {
    if(e===401) throw e
    return e===404?'unknown':undefined
  }
}

// Há no máximo uma entrega direta sem desfecho por terminal. A revisão
// restringe o destino de um envio, nunca a consulta de uma tentativa.
export function phoneOperations(){
  const pending=new Map<string,{operationId:string;message:string;revision:string}>()
  async function submit(post:PhonePost,id:string,revision:string,command:object):Promise<PhoneOutcome>{
    const message=JSON.stringify(command)
    const previous=pending.get(id)
    const operationId=previous?.operationId ?? newOperation()
    const settle=(state?:string):PhoneOutcome=>{
      if(state==='uncertain'||state==='accepted') return 'review'
      if(state!=='confirmed'&&state!=='rejected') return 'uncertain'
      if(pending.get(id)?.operationId===operationId)pending.delete(id)
      return state==='confirmed' && previous && previous.message!==message?'previous':state
    }
    if(previous){
      const state=await receiptOf(post,id,operationId)
      if(state!=='unknown')return settle(state)
      if(previous.message!==message || previous.revision!==revision)return settle('rejected')
    }
    pending.set(id,{operationId,message,revision})
    try {
      const r=await post({...command,id,conversationRevision:revision,operationId})
      return settle(r?.operationId===operationId?r.state:undefined)
    } catch(e){
      if(e===401)throw e
      if(typeof e==='number' && [400,403,409,413,429].includes(e))return settle('rejected')
      return settle(await receiptOf(post,id,operationId))
    }
  }
  return Object.assign(submit,{pending:(id:string)=>pending.has(id),release:(id:string)=>pending.delete(id),clear:()=>pending.clear()})
}
