import { chatMedia } from '../../chat-media.js'
import type {AgentEvent} from '../types.js'
import type {ContentBlock} from '../../claude/events.js'
import {eventTime,withTime} from '../event-time.js'

const tools=new Map(Object.entries({bash:'Bash',edit:'Edit',write:'Write',read:'Read',glob:'Glob',grep:'Grep',task:'Task',todowrite:'TodoWrite',question:'AskUserQuestion'}))

export function partEvents(p:any,info:any):AgentEvent[]{
  const role=info?.role
  if(!p||p.synthetic||p.ignored||!['user','assistant'].includes(role))return []
  const at=(role==='assistant'&&p.type==='text'?eventTime({time:p.time?.end}):undefined)??eventTime(p)??eventTime(info)
  const block=(kind:'assistant'|'user',b:ContentBlock)=>withTime({kind,message:{role:kind,content:[chatMedia(b)]},raw:{}},at)
  if(p.type==='text'&&typeof p.text==='string'&&p.text)return [block(role,{type:'text',text:p.text})]
  if(role!=='assistant')return []
  if(p.type==='reasoning'&&typeof p.text==='string'&&p.text)return [block(role,{type:'thinking',thinking:p.text})]
  if(p.type!=='tool'||!p.callID||!p.state||p.state.status==='pending')return []
  const s=p.state
  const input={...s.input}
  for(const [from,to] of [['filePath','file_path'],['oldString','old_string'],['newString','new_string']])
    if(typeof input[from]==='string')input[to]=input[from]
  const result=[block(role,{type:'tool_use',name:tools.get(p.tool)??p.tool,id:p.callID,input})]
  if(['completed','error'].includes(s.status)){
    const error=s.status==='error'||(s.metadata?.exit??0)!==0
    const content=s.error||s.output||s.metadata?.output||(error?'OpenCode: '+(s.metadata?.exit??'erro'):'')
    result.push(block('user',{type:'tool_result',tool_use_id:p.callID,is_error:error,content}))
  }
  return result
}

export class Steps {
  private ids=new Set<string>()
  private input=0
  private read=0
  private output=0
  private reasoning=0
  private write=0
  private total=0
  private usd?:number
  add(p:any){
    const t=p.tokens
    if(!t||this.ids.has(p.id))return
    this.ids.add(p.id)
    const n=(v:number)=>Number.isSafeInteger(v)&&v>=0?v:0
    this.input+=n(t.input);this.read+=n(t.cache?.read);this.write+=n(t.cache?.write)
    this.output+=n(t.output);this.reasoning+=n(t.reasoning)
    const last=n(t.total)||n(t.input)+n(t.output)+n(t.reasoning)+n(t.cache?.read)+n(t.cache?.write)
    this.total+=last
    if(Number.isFinite(p.cost)&&p.cost>=0)this.usd=(this.usd??0)+p.cost
    return last
  }
  fields(){
    return {tokens:this.ids.size?{input:this.input,cachedInput:this.read,output:this.output,reasoning:this.reasoning,total:this.total}:undefined,
      inputExcludesRead:true,extraSpent:this.write+this.reasoning,costUsd:this.usd??0,costUnknown:this.usd===undefined,
      reported:this.usd===undefined?undefined:{value:this.usd,source:'engine' as const,unit:'USD'}}
  }
}
