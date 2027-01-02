import {z} from 'zod'
import type {FlowStep,FlowUnit,Shape} from '../../../shared/workflows.js'
import type {Access,Files,Trace,Trial} from '../../../shared/workflow-code.js'
import {executeCode,issue,type Packet,type Replay} from './code.js'
import {digest} from './journal.js'
import {unit,clean,validateShape,units,conforms} from './plan.js'

const property=z.string().regex(/^[a-zA-Z][\w-]{0,63}$/).refine(k=>!['constructor','prototype'].includes(k))
const shape: z.ZodType<Shape>=z.lazy(()=>z.discriminatedUnion('type',[
  z.strictObject({type:z.enum(['string','number','boolean'])}),
  z.strictObject({type:z.literal('array'),items:shape}),
  z.strictObject({type:z.literal('object'),properties:z.record(property,shape),required:z.array(property).optional()})
]))
export function matchesSchema(value:unknown,schema:Shape):boolean{
  if(schema.type==='array')return Array.isArray(value)&&value.every(v=>matchesSchema(v,schema.items))
  if(schema.type==='object'){
    if(!value||typeof value!=='object'||Array.isArray(value))return false
    return (schema.required??[]).every(k=>Object.hasOwn(value,k))&&
      Object.entries(value).every(([k,v])=>Object.hasOwn(schema.properties,k)&&matchesSchema(v,schema.properties[k]))
  }
  return typeof value===schema.type && (schema.type!=='number'||Number.isFinite(value))
}
export function validResult(raw:string,item:Extract<FlowUnit,{kind:'agent'}>){
  if(item.schema){
    try{return matchesSchema(JSON.parse(raw),item.schema)}catch{return false}
  }
  return !item.returns||conforms(raw,item.returns)
}

type Request=Extract<Packet,{type:'request'}>
type Tab=(id:string,p?:number)=>string|undefined
const bad=(msg:string):never=>{throw Error(msg)}
export function asStep(packet:Request,access:Access,tab:Tab):FlowStep{
  const parse=(raw:Record<string,unknown>,member=false):FlowUnit=>{
    const q={...raw}
    const name=String(q.name??'')
    if(!name||name.length>80||name.trim()!==name||clean(name)!==name)return bad('name')
    if(q.kind==='agent'){
      const id=tab(String(q.tab??q.tabId),q.projectId as number|undefined)
      if(!id)return bad('missing')
      q.tabId=id
      delete q.tab
      if(q.returns && typeof q.returns==='object' && 'type' in q.returns && q.returns.type==='object'){
        const schema=shape.parse(q.returns)
        delete q.returns
        const agent=unit.parse(q)
        if(agent.kind!=='agent')return bad('agent')
        return {...agent,schema}
      }
    }
    if(q.kind==='parallel' && !member && Array.isArray(q.members)){
      if(q.members.length<2||q.members.length>8)return bad('parallel')
      const children=q.members.map(m=>parse(m,true))
      const group=unit.parse({...q,members:children.map(({...m})=>{
        if(m.kind==='agent')delete m.schema
        return m
      })})
      if(group.kind!=='parallel')return bad('parallel')
      return {...group,members:children as typeof group.members}
    }
    if(q.kind==='http'&&digest(access.operations?.[name]??null)!==digest({url:q.url,method:q.method,fields:q.fields}))return bad('permission')
    if(q.kind==='command'){
      if(q.secrets){
        const declared=access.operations?.[name]
        if(!declared || digest({cwd:'.',...declared})!==digest({argv:q.argv,cwd:q.cwd??'.',secrets:q.secrets}))return bad('permission')
      }else if(!access.command)return bad('permission')
    }
    if(!member && q.kind==='code')return {name,kind:'code',text:name}
    if(!member && q.kind==='get'){
      if(typeof q.url!=='string'||!access.network?.includes(q.url))return bad('permission')
      const opts=z.object({retries:z.number().int().min(0).max(8).optional(),intervalMs:z.number().int().min(1000).max(3600000).optional()}).parse(q)
      return {name,kind:'get',url:q.url,text:name,repeatable:true,...opts}
    }
    return unit.parse(q)
  }
  if(clean(packet.input)!==packet.input)return bad('input')
  const step:FlowStep={...parse({...packet.unit,name:packet.name}),success:0,failure:0}
  validateShape({name:'TypeScript',steps:[step],budget:1,cron:''})
  return step
}

// Só há um candidato se o objeto estiver no nível externo. Não aproveite um
// fragmento aninhado, nem escolha entre dois objetos pelo que passa no esquema.
export function agentResult(raw:string,item:Extract<FlowUnit,{kind:'agent'}>){
  if(!item.returns&&!item.schema)return raw
  let candidate:string|undefined, start=0,depth=0,quoted=false
  for(let i=0;i<raw.length;i++){
    const c=raw[i]
    if(quoted){if(c==='\\')i++;else if(c==='"')quoted=false;continue}
    if(depth&&c==='"')quoted=true
    if(c==='{'||c==='['){if(!depth)start=i;depth++}
    if(depth&&(c==='}'||c===']')&&!--depth){
      const value=raw.slice(start,i+1)
      try{JSON.parse(value)}catch{continue}
      if(candidate!==undefined || raw[start]==='[')return
      candidate=value
    }
  }
  if(!depth&&candidate&&validResult(candidate,item))return candidate
}

function simulate(item:FlowUnit,answers:Record<string,string>,input:string):string{
  const result=Object.hasOwn(answers,item.name!)?answers[item.name!]:''
  switch(item.kind){
    case 'ask':
      if(result&&!item.choices.includes(result))return bad('choice')
      return result||item.choices[0]
    case 'parallel':return JSON.stringify(item.members.map(s=>({name:s.name,result:simulate(s,answers,input),ok:true})))
    case 'agent':return agentResult(result,item)??bad('invalidResult')
    case 'stop':return item.text
    case 'wait':case 'condition':case 'approval':return input
    default:return result
  }
}
export async function simulateCode(files:Files,access:Access,tab:Tab,answers:Record<string,string>,allowed:()=>boolean):Promise<Trial>{
  const logs:string[]=[]
  const steps:Trace[]=[],seen=new Set<string>()
  const replay:Replay={past:[],start:Date.now(),seed:1}
  while(allowed()){
    const packet=await executeCode(files,replay)
    if('logs' in packet)logs.push(...(packet.logs??[]).map(clean))
    if('issue' in packet)return {steps,logs,issue:packet.issue}
    if(!('type' in packet)||packet.type==='value'||packet.type==='failure')break
    if(packet.type==='end')return {steps,logs}
    const {hash,at,name,input}=packet
    try{
      const step=asStep(packet,access,tab)
      for(const pos of units({name,steps:[step],budget:1,cron:''})){
        if(seen.has(pos.name)||seen.size>=80)return {steps,issue:issue('changed',at,name)}
        seen.add(pos.name)
      }
      let result=simulate(step,answers,input)
      if(step.kind==='code'){
        if(Object.hasOwn(answers,name))JSON.parse(result)
        else {
          const value=await executeCode(files,{...replay,grant:hash})
          if('logs' in value)logs.push(...(value.logs??[]).map(clean))
          if('issue' in value)return {steps,logs,issue:value.issue}
          if('type' in value&&value.type==='failure'){
            steps.push({name,kind:step.kind,result:'',at})
            replay.past.push({hash,ok:false,result:'',error:clean(value.message)})
            continue
          }
          if(!('type' in value)||value.type!=='value'||value.hash!==hash)break
          result=value.result
        }
      }
      steps.push({name,kind:step.kind,result,at})
      if(step.kind==='stop')return {steps,logs}
      let ok=true
      if(step.kind==='condition'){
        const value=step.field?JSON.parse(input)[step.field]:input
        ok=String(value)===step.equals
      }else if(step.kind==='approval')ok=answers[name]!=='deny'
      replay.past.push({hash,ok,result})
    }catch(e){return {steps,issue:issue(e instanceof Error && !(e instanceof z.ZodError)?e.message:'invalid',at,name)}}
  }
  return {steps,issue:issue('changed')}
}
