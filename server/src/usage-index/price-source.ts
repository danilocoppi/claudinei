import {tariffResolver,type Catalog} from './prices.js'
import type {RateCategory} from '../../../shared/usage-pricing.js'
import type {Candidate,CandidateView} from '../../../shared/price-candidates.js'

export const catalogs={
  lite:'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json',
  check:'https://models.dev/api.json',
}
const limit=32*1024*1024
const invalid=():never=>{throw Error('format')}
function record(value:unknown):Record<string,unknown>{
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}
}
export async function fetchCatalog(url:string,get:typeof fetch=fetch){
  if(url!==catalogs.lite&&url!==catalogs.check)return invalid()
  const response=await get(url,{method:'GET',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)})
  const oversized=Number(response.headers.get('content-length'))>limit
  if(response.status!==200||oversized||!response.body){
    await response.body?.cancel()
    throw Error(oversized?'large':'offline')
  }
  let size=0
  const parts:Buffer[]=[]
  const reader=response.body.getReader()
  try{
    while(true){
      const {done,value}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>limit)throw Error('large')
      parts.push(Buffer.from(value.buffer,value.byteOffset,value.byteLength))
    }
  }finally{await reader.cancel()}
  let data:unknown
  try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)))}catch{return invalid()}
  if(!data||typeof data!=='object'||Array.isArray(data))return invalid()
  return data
}

const fields:[RateCategory,string,string?][]=[
  ['input','input_cost_per_token','input'],['output','output_cost_per_token','output'],
  ['cacheRead','cache_read_input_token_cost','cache_read'],
  ['write5m','cache_creation_input_token_cost','cache_write'],
  ['write1h','cache_creation_input_token_cost_above_1hr'],
]
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)
export function parseCatalog(base:Catalog,raw:unknown,check:unknown,at:number){
  const resolve=tariffResolver(base)
  const out:Candidate[]=[],seen=new Set<string>()
  // Percorre os nomes já cadastrados, sem inferir identidade de prefixos e apelidos.
  for(const {model,provider} of base.rates){
    const key=provider+'/'+model
    if(seen.has(key))continue
    seen.add(key)
    const current=resolve(provider==='openai'?'codex':'claude',model,at).rate
    if(!current||current.model!==model)continue
    const row=record(record(raw)[model])
    if(row.litellm_provider!==provider)continue
    const models=record(record(record(check)[provider]).models)
    const second=record(record(models[model]).cost)
    for(const [field,prop,peer] of fields){
      if((field==='write1h'||field==='write5m')&&provider!=='anthropic')continue
      for(const long of [undefined,...(current.maxInput&&current.longPrices?[current.maxInput]:[])]){
        const rawValue=row[long?prop+'_above_'+long/1000+'k_tokens':prop]
        if(!finite(rawValue)||rawValue<0)continue
        const value=Number((rawValue*1e6).toPrecision(14))
        const old=(long?current.longPrices:current.prices)?.[field]??null
        if(!finite(value)||value===old)continue
        const alt=peer&&!long?second[peer]:null
        const other=finite(alt)&&alt>=0?alt:null
        const warning=!current.fallback||value<=0||old===null||old===0||value>=10*old||value<=old/10||
          other===null||other!==value
        out.push({model,provider,field,rate:current.id,old,value,other,warning,long})
      }
    }
  }
  return out
}

export type SourceCheck=Pick<CandidateView,'items'|'failed'|'comparing'|'reason'|'secondaryReason'>
function failure(error:unknown){
  return error instanceof Error&&(error.message==='large'||error.message==='format')?error.message:'offline'
}

// Os arquivos e o JSON completo ficam no leitor. Só as diferenças voltam por IPC.
export async function compareSources(base:Catalog,at:number,read:(url:string)=>Promise<unknown>=fetchCatalog):Promise<SourceCheck>{
  const [lite,other]=await Promise.allSettled([read(catalogs.lite),read(catalogs.check)])
  if(lite.status==='rejected')return {failed:true,reason:failure(lite.reason),items:[],comparing:false}
  const items=parseCatalog(base,lite.value,other.status==='fulfilled'?other.value:{},at)
  return {failed:false,items,comparing:other.status==='fulfilled',
    secondaryReason:other.status==='rejected'?failure(other.reason):undefined}
}
