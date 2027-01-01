import {flowHttp,httpSpec} from '../private-http.js'
import { z } from 'zod'
import { detectPasteCredentials } from '../../../shared/pasteCredentials.js'
import type { FlowUnit, Plan, ResultSchema } from '../../../shared/workflows.js'
import { command as privateCommand, credentialName, safeMetadata } from '../private-command.js'
import { matches, nextRun, validateCadence } from '../schedules/cadence.js'

function safe(value:string){
  const scan=detectPasteCredentials(value)
  return !scan.partial && !scan.ranges.length && !/op:\/\//i.test(value)
}
export function clean(raw:string){
  const safe=detectPasteCredentials(raw)
  return safe.partial?'[truncated: unable to scan]':safe.text.replace(/op:\/\/[^\n]+/gi,'…')
}
export function limitResult(text:string,available:number){
  const max=Math.min(32768,available)
  const bytes=Buffer.from(text)
  if(bytes.length<=max)return {text,truncated:text==='[truncated: unable to scan]'}
  const mark='\n[… truncated …]\n'
  const side=Math.max(0,Math.floor((max-Buffer.byteLength(mark))/2))
  let a=side,b=bytes.length-side
  while(a && (bytes[a]&192)===128)a--
  while(b<bytes.length && (bytes[b]&192)===128)b++
  return {text:bytes.toString('utf8',0,a)+mark+bytes.toString('utf8',b),truncated:true}
}
const text=(n:number)=>z.string().trim().min(1).max(n).refine(safe)
const name=text(80).refine(x=>!/[\u0000-\u001f]/.test(x))
const duration=z.number().int().min(1).max(365*86400000)
const base={name:name.optional(),text:text(4000),timeoutMs:duration.optional()}
const retry={repeatable:z.boolean().optional(),retries:z.number().int().min(0).max(8).optional(),
  intervalMs:z.number().int().min(1000).max(3600000).optional()}
const fields=z.record(z.string().regex(/^[a-zA-Z][\w-]{0,63}$/),z.enum(['number','string','boolean']))
  .refine(s=>Object.keys(s).length>0 && Object.keys(s).length<=32)
export const grantOptions=z.strictObject({days:z.number().int().min(1).max(365),daily:z.number().int().min(1).max(1000),internal:z.boolean().optional()})
export const secrets=z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),z.union([
  credentialName,z.strictObject({credential:credentialName,delivery:z.enum(['env','stdin','file'])})
])).refine(v=>Object.keys(v).length>=1&&Object.keys(v).length<=6)
export const operation=z.union([httpSpec,z.strictObject({argv:privateCommand.shape.argv,cwd:privateCommand.shape.cwd.optional(),secrets})])
export const unit = z.lazy(() => {
  const member=[
    z.strictObject({...base,kind:z.literal('invoke'),flowId:z.string().uuid()}),
    z.strictObject({...base,kind:z.literal('approval')}),
    z.strictObject({...base,kind:z.literal('ask'),choices:z.array(text(120)).min(2).max(12).refine(a=>new Set(a).size===a.length)}),
    z.strictObject({...base,...retry,kind:z.literal('agent'),tabId:z.string().uuid(),projectId:z.number().int().positive().optional(),returns:fields.optional()}),
    z.strictObject({...base,kind:z.literal('http'),...flowHttp}),
    z.strictObject({...base,...retry,kind:z.literal('command'),secrets:secrets.optional(),argv:privateCommand.shape.argv,cwd:privateCommand.shape.cwd.optional()}),
    z.strictObject({...base,kind:z.literal('wait'),ms:duration}),
    z.strictObject({...base,kind:z.literal('signal'),signal:name,correlation:name.optional()}),
  ] as const
  return z.discriminatedUnion('kind',[
    ...member,
    z.strictObject({...base,kind:z.literal('condition'),field:text(80).optional(),equals:z.string().max(4000).refine(safe)}),
    z.strictObject({...base,kind:z.literal('stop')}),
    z.strictObject({...base,kind:z.literal('parallel'),members:z.array(z.discriminatedUnion('kind',member)).min(2).max(8)}),
  ])
})
const jump=z.number().int().min(0).max(20)
const step=z.transform((value:unknown,ctx)=>{
  if(value && typeof value==='object'){
    const {success,failure,...rest}=value as Record<string,unknown>
    const parsed=unit.safeParse(rest)
    if(parsed.success && jump.safeParse(success).success && jump.safeParse(failure).success)
      return {...parsed.data,success:success as number,failure:failure as number}
  }
  ctx.issues.push({code:'custom',input:value,message:'step'})
  return z.NEVER
})
export const planSchema=z.strictObject({
  name:text(100),budget:z.number().int().min(1).max(10000000),
  cron:z.string().trim().max(100).refine(expr=>!expr || !validateCadence({kind:'cron',expr})),
  steps:z.array(step).min(1).max(20),timeoutMs:duration.optional(),
  concurrency:z.number().int().min(1).max(100).optional(),
  queue:z.strictObject({name,limit:z.number().int().min(1).max(100)}).optional(),
})
export function units(plan:Plan){
  return plan.steps.flatMap((s,i)=>{
    const parent={unit:s as FlowUnit,name:s.name??'#'+(i+1),step:i+1,rank:0}
    return [parent,...(s.kind==='parallel'?s.members.map((m,j)=>({
      unit:m as FlowUnit,name:m.name??parent.name+'/'+(j+1),step:i+1,rank:j+1
    })):[])]
  })
}
export const conflict=():never=>{throw Error('conflict')}
export function validateShape(plan:Plan){
  const reachable=new Set([1])
  for(const [i,s] of plan.steps.entries()){
    if(!reachable.has(i+1))conflict()
    for(const to of [s.success,s.failure]){
      if(to && (to<=i+1 || to>plan.steps.length || s.kind==='stop'))conflict()
      reachable.add(to)
    }
  }
  const entries=units(plan)
  if(new Set(entries.map(x=>x.name)).size!==entries.length || entries.length>80)conflict()
  for(const {unit:s} of entries){
    if('retries' in s && s.retries && !s.repeatable)conflict()
    if(s.kind==='http' && ((s.timeoutMs??0)>30000||!httpSpec.safeParse({url:s.url,method:s.method,fields:s.fields}).success))conflict()
    if(s.kind==='command' && (!s.argv[0] || s.argv.join(' ').length>16384 || !safeMetadata(s) ||
      (s.timeoutMs??0)>1800000))conflict()
  }
}
export function conforms(raw:string,schema:ResultSchema) {
  try{
    const obj=JSON.parse(raw)
    return !!obj && typeof obj==='object' && !Array.isArray(obj) &&
      Object.keys(obj).length===Object.keys(schema).length &&
      Object.entries(schema).every(([k,t])=>Object.hasOwn(obj,k) && typeof obj[k]===t &&
        (t!=='number'||Number.isFinite(obj[k])))
  }catch{return false}
}
export function schedule(expr:string,now:number) {
  if(!expr)return null
  const cron={kind:'cron' as const,expr}
  // Date normaliza os minutos inexistentes e escolhe a primeira ocorrência
  // dos repetidos. Em uma transição podemos ter que pular a hora inteira.
  const after=new Date(now)
  const [first]=nextRun(cron,after)
  if(!first)return null
  if(first.getTime()>now && matches(cron,first))return first.getTime()
  for(const d of nextRun(cron,after,1441))if(d.getTime()>now && matches(cron,d))return d.getTime()
  return null
}
const id=z.string().uuid()
const revision=z.number().int().positive()
export const request=z.lazy(() => z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('reviewCredential'),id:z.string().max(100),revision,name:z.string().min(1).max(512),proof:z.string().regex(/^[a-f0-9]{64}$/).optional()}),
  z.strictObject({action:z.literal('revokeGrant'),id,revision}),
  z.strictObject({action:z.literal('save'),grant:grantOptions.optional(),plan:z.unknown(),id:id.optional(),revision:revision.optional(),enabled:z.boolean()}),
  z.strictObject({action:z.literal('keep'),days:z.number().int().min(1).max(3650)}),
  z.strictObject({action:z.literal('start'),id,revision,operation:id}),
  z.strictObject({action:z.literal('decide'),id:z.string().max(100),revision,name:name.optional(),signal:name.optional(),
    value:z.string().max(4000).refine(safe).optional(),
    choice:z.enum(['approve','deny','cancel','pause','resume','answer','signal','confirm','reject','retry'])}),
]))
