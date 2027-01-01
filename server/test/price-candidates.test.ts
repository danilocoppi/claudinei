import {it,expect,vi,afterEach} from 'vitest'
import {openDb} from '../src/db.js'
import {ensureTariffs,readTariffs,tariffResolver} from '../src/usage-index/prices.js'
import {createCandidates,parseCatalog,fetchCatalog,catalogs} from '../src/price-candidates.js'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'

const cleanup:(()=>void)[]=[]
afterEach(()=>cleanup.splice(0).forEach(f=>f()))
const model='gpt-5.6-sol'
const fake=(price=6)=>({[model]:{litellm_provider:'openai',input_cost_per_token:price/1e6}})
const confirm={openai:{models:{[model]:{cost:{input:6,output:30}}}}}
const owner={id:1,username:'testing'}
function setup(){
  const db=openDb(':memory:')
  ensureTariffs(db)
  const folder=mkdtempSync(join(tmpdir(),'prices-'))
  cleanup.push(()=>{db.close();rmSync(folder,{force:true,recursive:true})})
  const put=(x:unknown)=>writeFileSync(join(folder,'local.json'),JSON.stringify(x))
  put(fake())
  const read=vi.fn(async(url:string)=>url===catalogs.lite?JSON.parse(readFileSync(join(folder,'local.json'),'utf8')):confirm)
  let at=Date.parse('2027-03-04T07:50Z')
  const c=createCandidates(db,read,()=>at)
  return {db,c,read,put,now:()=>at,advance:()=>at+=86400000}
}
it('começa desligado, consulta só URLs fixas e preserva o passado e o restante da tarifa',async()=>{
  const {db,c,read,now}=setup()
  await c.poll()
  expect(read).not.toHaveBeenCalled()
  c.enable(true)
  await Promise.all([c.poll(),c.poll()])
  expect(read.mock.calls.map(x=>x[0])).toEqual([catalogs.lite,catalogs.check])
  await createCandidates(db,read,now).poll()
  expect(read).toHaveBeenCalledTimes(2)
  const view=c.list()
  expect(view.items).toMatchObject([{model,field:'input',old:5,value:6,warning:false,other:6}])
  expect(()=>c.accept(view.id,[0],new Date(now()).toISOString(),owner,false)).toThrow()
  const from='2027-03-04T08:00:00.000Z'
  c.accept(view.id,[0],from,owner,false)
  const resolve=tariffResolver(readTariffs(db))
  expect(resolve('codex',model,now()).reason).toBe('rateChange')
  expect(resolve('codex',model,Date.parse('2027-03-04T07:00Z')).rate?.prices.input).toBe(5)
  expect(resolve('codex',model,Date.parse(from)).rate).toMatchObject({source:catalogs.lite,publishedBy:owner,prices:{input:6,output:30},longPrices:{input:10}})
  expect(()=>c.accept(view.id,[0],from,owner,false)).toThrow()
})
it('não junta homônimos, aproximações, nomes de fórmula, texto numérico nem campos de significado diferente',()=>{
  const {db}=setup()
  const r=fake()[model]
  const other={'=1':r,[model+'-latest']:r,[model]:{...r,litellm_provider:'anthropic'}}
  expect(parseCatalog(readTariffs(db),other,confirm,Date.parse('2027-01-01'))).toEqual([])
  expect(parseCatalog(readTariffs(db),{[model]:{litellm_provider:'openai',input_cost:'2',output_cost_per_token:'3'}},confirm,Date.parse('2027-01-01'))).toEqual([])
})
it.each([-5,0,50,2])('diferença suspeita ou divergente de %s fica fora do lote',async v=>{
  const {db,c,put}=setup()
  put(fake(v));c.enable(true);await c.poll()
  const view=c.list(),before=readTariffs(db).revision
  if(v<0)expect(view.items).toHaveLength(0)
  else expect(view.items[0].warning).toBe(true)
  expect(()=>c.accept(view.id,[0],'2027-03-04T08:00:00Z',owner,false)).toThrow()
  expect(readTariffs(db).revision).toBe(before)
})
it('sumiço e desligar não apagam preços nem mantêm uma proposta aplicável',async()=>{
  const {db,c,put,advance}=setup()
  c.enable(true);await c.poll()
  const before=readTariffs(db).revision,old=c.list()
  advance();put({});await c.poll()
  expect(c.list().items).toEqual([])
  expect(readTariffs(db).revision).toBe(before)
  c.enable(false)
  expect(()=>c.accept(old.id,[0],'2027-03-05T08:00:00Z',owner,true)).toThrow()
})
it('conta o corpo também sem Content-Length e recusa redirecionamento',async()=>{
  const read=vi.fn(async()=>new Response(new Uint8Array(32*1024*1024+1)))
  await expect(fetchCatalog(catalogs.lite,read)).rejects.toThrow()
  expect(read).toHaveBeenCalledWith(catalogs.lite,expect.objectContaining({redirect:'error',credentials:'omit',method:'GET'}))
  await expect(fetchCatalog(catalogs.lite,async()=>new Response(null,{status:302}))).rejects.toThrow()
})

it('conserva campos aprovados em revisões sucessivas, sem confiar em seleção adulterada',async()=>{
  const {db,put,c}=setup()
  put({[model]:{...fake()[model],cache_read_input_token_cost:0,output_cost_per_token:0.000031}})
  c.enable(true);await c.poll()
  const v=c.list(),before=readTariffs(db)
  expect(v.items).toHaveLength(3)
  const time='2027-03-04T09:00:00Z'
  expect(()=>c.accept(v.id,[0,1],time,owner,true)).toThrow()
  expect(()=>c.accept(v.id,[0,0],time,owner,false)).toThrow()
  expect(()=>c.accept(v.id,[0,999],time,owner,false)).toThrow()
  expect(readTariffs(db).revision).toBe(before.revision)
  c.accept(v.id,[0],time,owner,false)
  c.accept(c.list().id,[0],time,owner,true)
  const rates=readTariffs(db)
  expect(rates.rates.length).toBe(before.rates.length+2)
  expect(tariffResolver(rates)('codex',model,Date.parse(time)).rate?.prices).toMatchObject({input:6,output:31,cacheRead:.5})
})
it('desligar no meio da consulta descarta a resposta e religar não contorna o intervalo',async()=>{
  const {db,now}=setup()
  let finish!:(r:object)=>void
  const source=new Promise<object>(ok=>{finish=ok})
  const read=vi.fn(async(url:string)=>url===catalogs.lite?source:confirm)
  const c=createCandidates(db,read,now)
  c.enable(true)
  const loading=c.poll()
  c.enable(false);finish(fake());await loading
  expect(c.list().items).toEqual([])
  c.enable(true);await c.poll()
  expect(read).toHaveBeenCalledTimes(2)
})

it('lê acima de 8 MiB e até 32 MiB, com recusa explícita um byte depois',async()=>{
  const limit=32*1024*1024
  const data=Buffer.alloc(limit,32)
  data.write('{"ok":true}')
  expect(await fetchCatalog(catalogs.lite,async()=>new Response(data))).toEqual({ok:true})
  const large=new ReadableStream({start(c){c.enqueue(data);c.enqueue(new Uint8Array([32]));c.close()}})
  await expect(fetchCatalog(catalogs.lite,async()=>new Response(large))).rejects.toThrow('large')
})
it('nunca propõe preço negativo nem o usa para confirmar a proposta',async()=>{
  const {db,c,put}=setup()
  put(fake(-5));c.enable(true);await c.poll()
  expect(c.list().items).toEqual([])
  expect(parseCatalog(readTariffs(db),fake(),{openai:{models:{[model]:{cost:{input:-5}}}}},Date.parse('2027-03-04'))[0].other).toBeNull()
})
it.each([['large',new Response(null,{headers:{'Content-Length':String(32*1024*1024+1)}})],
  ['format',new Response('[]')],['format',new Response('{')],['offline',new Response(null,{status:503})]] as const)('explica %s sem ecoar o arquivo',async(reason,response)=>{
  const {db,now}=setup()
  const c=createCandidates(db,url=>fetchCatalog(url,async()=>response.clone()),now)
  c.enable(true);await c.poll()
  expect(c.list()).toMatchObject({failed:true,reason,items:[]})
})
