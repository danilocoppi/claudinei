import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import type {FastifyInstance} from 'fastify'
import type {Db} from './db.js'
import {requireAdmin} from './auth/guards.js'
import {publishTariff,readTariffs,tariffResolver,type Catalog} from './usage-index/prices.js'
import type {UsageTariff} from '../../shared/usage-pricing.js'
import type {CandidateView} from '../../shared/price-candidates.js'

import {catalogs,compareSources,fetchCatalog,type SourceCheck} from './usage-index/price-source.js'
export {catalogs,parseCatalog,fetchCatalog} from './usage-index/price-source.js'

const day=86400000,hour=3600000
const invalid=():never=>{throw Error('invalid')}
type Snapshot=CandidateView&{generation:string;revision:string;last:number|null}
const enabled=()=>process.env.CLAUDINEI_PRICE_SOURCES!=='0'
export function createCandidates(db:Db,read:(url:string)=>Promise<unknown>=fetchCatalog,now=Date.now,compare=(base:Catalog,at:number)=>compareSources(base,at,read)){
  db.exec('CREATE TABLE IF NOT EXISTS price_candidates(id INTEGER PRIMARY KEY, state TEXT NOT NULL)')
  const get=():Snapshot=>{
    const data=db.prepare('SELECT state FROM price_candidates WHERE id=1').pluck().get()
    if(data){
      const saved:Snapshot=JSON.parse(String(data))
      // Uma resposta antiga podia oferecer preços negativos. Invalide a
      // seleção por posição antes de retirar esses itens.
      if(saved.items.some(i=>i.value<0)){
        saved.id=randomUUID()
        saved.items=saved.items.filter(i=>i.value>=0)
        put(saved)
      }
      return saved
    }
    return {enabled:false,generation:'',id:'',revision:'',last:null,next:0,checked:null,failed:false,
      comparing:false,items:[],source:catalogs.lite,secondary:catalogs.check}
  }
  const put=(q:Snapshot)=>db.prepare('INSERT OR REPLACE INTO price_candidates VALUES (1,?)').run(JSON.stringify(q))
  function enable(on:boolean){
    if(on&&!enabled())return invalid()
    db.transaction(()=>{
      const s=get()
      if(s.enabled!==on)put({...s,generation:randomUUID(),enabled:on,items:[],id:'',failed:false,reason:undefined,secondaryReason:undefined})
    }).immediate()
  }
  function list():CandidateView{
    const {last,revision,generation,...s}=get()
    if(!enabled())return {...s,enabled:false,items:[]}
    return s
  }
  async function poll(){
    const job=db.transaction(()=>{
      const s=get()
      if(!enabled()||!s.enabled||now()<s.next)return
      const stamp=now(),gen=randomUUID()
      put({...s,generation:gen,last:stamp,next:stamp+day})
      return gen
    }).immediate()
    if(!job)return
    const catalog=readTariffs(db)
    const result:SourceCheck=await compare(catalog,Math.floor(now()/hour)*hour)
      .catch(()=>({failed:true,reason:'offline' as const,items:[],comparing:false}))
    db.transaction(()=>{
      const s=get()
      if(s.generation!==job||!s.enabled||!enabled())return
      if(result.failed)return put({...s,failed:true,reason:result.reason})
      put({...s,reason:undefined,...result,id:randomUUID(),checked:now(),revision:catalog.revision})
    }).immediate()
  }
  function accept(id:string,indices:number[],effectiveFrom:string,owner:NonNullable<UsageTariff['publishedBy']>,confirmed:boolean){
    db.transaction(()=>{
      const s=get(),at=now(),from=Date.parse(effectiveFrom)
      const base=readTariffs(db)
      if(!enabled()||!s.enabled||s.id!==id||s.checked===null||!indices.length||new Set(indices).size!==indices.length||
        s.revision!==base.revision||!Number.isFinite(from)||from<=at||from%hour!==0||
        !/^\d{4}-\d\d-\d\dT\d\d:00:00(?:\.000)?Z$/.test(effectiveFrom))return invalid()
      const resolver=tariffResolver(base)
      const rates=new Map<string,UsageTariff>()
      for(const i of indices){
        const item=s.items[i]
        if(!item||item.value<0||(item.warning&&(!confirmed||indices.length!==1)))return invalid()
        const linked=base.rates.find(r=>r.id===item.rate)
        if(!linked)return invalid()
        const {id:rateId,legacyEstimates,...original}=linked
        const prior=resolver(original.provider==='anthropic'?'claude':'codex',original.model,from).rate
        if(prior?.id!==rateId)return invalid()
        const rev=rates.get(rateId)??{...original,revision:'review-'+randomUUID(),fallback:false,
          effectiveFrom,source:catalogs.lite,consultedOn:new Date(s.checked).toISOString().slice(0,10),
          publishedAt:new Date(at).toISOString(),publishedBy:owner}
        const name=item.long?'longPrices':'prices'
        rev[name]={...rev[name],[item.field]:item.value}
        rates.set(rateId,rev)
      }
      for(const r of rates.values())publishTariff(db,r,{now:new Date(at)})
      const fresh=readTariffs(db)
      put({...s,id:randomUUID(),revision:fresh.revision,items:s.items.filter((_,i)=>!indices.includes(i)).map(item=>{
        const row=rates.get(item.rate)
        if(!row)return item
        const rate=fresh.rates.find(v=>v.revision===row.revision)!
        return {...item,rate:rate.id}
      })})
    }).immediate()
  }
  return {list,poll,enable,accept}
}
const request=z.lazy(() => z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('enable'),on:z.boolean()}),
  z.strictObject({action:z.literal('refresh')}),
  z.strictObject({action:z.literal('accept'),id:z.string().uuid(),indices:z.array(z.number().int().nonnegative()).min(1).max(512),
    from:z.string().max(32),confirmed:z.boolean()}),
]))
export function registerCandidates(app:FastifyInstance,db:Db,compare:(base:Catalog,at:number)=>Promise<SourceCheck>){
  const c=createCandidates(db,fetchCatalog,Date.now,compare)
  const path='/api/usage/candidates'
  const check=()=>void c.poll().catch(()=>app.log.warn('catalog unavailable'))
  const timer=setInterval(check,3600000)
  timer.unref()
  app.addHook('onClose',async()=>clearInterval(timer))
  app.addHook('onReady',async()=>check())
  app.get(path,async(req,reply)=>{
    if(!requireAdmin(req,reply))return
    return c.list()
  })
  app.post(path,{bodyLimit:8192},async(req,reply)=>{
    if(!requireAdmin(req,reply))return
    const data=request.safeParse(req.body)
    if(!data.success)return reply.code(400).send({error:'invalid'})
    const q=data.data
    try{
      if(q.action==='enable')c.enable(q.on)
      else if(q.action==='accept')c.accept(q.id,q.indices,q.from,req.authUser?.kind==='user'?
        {id:req.authUser.id,username:req.authUser.username}:{id:0,username:'loopback'},q.confirmed)
      if(q.action==='refresh'||q.action==='enable'&&q.on)await c.poll()
      return c.list()
    }catch{return reply.code(409).send({error:'reviewRequired'})}
  })
}
