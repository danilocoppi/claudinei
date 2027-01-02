import {reportedRevision} from './usage-index/reported.js'
import {createReportReader} from './usage-index/report-reader.js'
import {budgetReader,readSummary,type Saved,type BudgetResult} from './usage-index/finance-reader.js'
import {randomUUID} from 'node:crypto'
import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import type {Db} from './db.js'
import {requireAdmin} from './auth/guards.js'
import {cycle,localDate,type Rule,type FinanceSummary,type BudgetNotice} from '../../shared/finance.js'
import {ensureUsageSchema,usageRevision} from './usage-index/store.js'
import type {UsagePeriod} from './usage-index/report.js'

function createSchemas() {
  const text=z.string().trim().min(1).max(90)
  const zone=text.refine(s=>{try{localDate(0,s);return true}catch{return false}})
  const engine=z.string().regex(/^[a-z][a-z0-9_-]{0,49}$/)
  const rule=z.discriminatedUnion('kind',[
    z.strictObject({kind:z.literal('plan'),zone,name:text,amount:z.number().finite().min(-1e9).max(1e9),
      currency:z.string().regex(/^[A-Z]{3}$/),renew:z.number().int().min(1).max(31),engines:z.array(engine).min(1).max(50),
      account:text.optional(),from:z.string().date(),until:z.string().date().optional()}),
    z.strictObject({kind:z.literal('budget'),zone,name:text,unit:z.enum(['tokens','USD']),limit:z.number().positive().max(Number.MAX_SAFE_INTEGER),
      period:z.enum(['month','week']),project:z.number().int().positive().optional(),engine:engine.optional(),block:z.boolean()})
  ])
  const action=z.discriminatedUnion('action',[
    z.strictObject({action:z.literal('add'),rule}),
    z.strictObject({action:z.literal('edit'),id:z.string().uuid(),version:z.number().int().positive(),rule}),
    z.strictObject({action:z.literal('remove'),id:z.string().uuid()}),
    z.strictObject({action:z.literal('decide'),id:z.string().uuid(),cycle:text,allow:z.boolean(),scope:z.number().int().optional()})
  ])
  return { rule, action, zone }
}
let cached: ReturnType<typeof createSchemas> | undefined
const schemas = () => cached ??= createSchemas()

export function createFinance(db:Db,now=Date.now,reader=createReportReader(db),lastComplete?:()=>number|null){
  ensureUsageSchema(db)
  db.exec('CREATE TABLE IF NOT EXISTS finance_rules(id TEXT PRIMARY KEY,created INTEGER NOT NULL,data TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS finance_alerts(id TEXT,cycle TEXT,level INTEGER,value REAL,at INTEGER,answer INTEGER,PRIMARY KEY(id,cycle,level));'+
    'CREATE TABLE IF NOT EXISTS finance_clock(id INTEGER PRIMARY KEY,at INTEGER);'+
    'CREATE TABLE IF NOT EXISTS finance_alert_units(id TEXT,cycle TEXT,level INTEGER,unit TEXT,PRIMARY KEY(id,cycle,level));'+
    'CREATE TABLE IF NOT EXISTS finance_rule_history(id TEXT,version INTEGER,data TEXT NOT NULL,changed INTEGER NOT NULL,PRIMARY KEY(id,version));'+
    'CREATE TABLE IF NOT EXISTS finance_scope(id TEXT PRIMARY KEY,revision INTEGER);'+
    'CREATE TABLE IF NOT EXISTS finance_past_alerts(id TEXT,cycle TEXT,level INTEGER,value REAL,at INTEGER,answer INTEGER,name TEXT,unit TEXT,scope INTEGER);'+
    'CREATE TABLE IF NOT EXISTS finance_snapshot(id INTEGER PRIMARY KEY,data TEXT NOT NULL)')
  const active=()=>process.env.CLAUDINEI_FINANCE!=='0'
  let invalidRules=0
  function rules():Saved[]{
    invalidRules=0
    return (db.prepare('SELECT *,1+(SELECT count(*) FROM finance_rule_history h WHERE h.id=finance_rules.id) version FROM finance_rules ORDER BY rowid').all() as {id:string;created:number;data:string;version:number}[])
      .flatMap(({id,created,data,version})=>{
        try{return [{...schemas().rule.parse(JSON.parse(data)),created,id,version}]}
        catch{invalidRules++;return []}
      })
  }
  let limits:FinanceSummary['budgets']=JSON.parse(String(db.prepare('SELECT data FROM finance_snapshot WHERE id=1').pluck().get()??'[]'))
  let stamp='',generation=0,flight:Promise<void>|undefined

  function invalidate(){generation++;stamp=''}

  function validate(input:Rule){
    const item=schemas().rule.parse(input)
    if(item.kind==='plan'&&item.until&&item.until<item.from)throw Error('invalid')
    if(item.kind==='budget'&&(item.project&&item.engine||item.project&&!db.prepare('SELECT 1 FROM projects WHERE id=?').get(item.project)))throw Error('invalid')
    return item
  }
  function add(input:Rule){
    if(rules().length>=64)throw Error('invalid')
    const item=validate(input)
    const id=randomUUID()
    db.prepare('INSERT INTO finance_rules VALUES(?,?,?)').run(id,now(),JSON.stringify(item))
    invalidate()
    return id
  }
  function edit(id:string,input:Rule,version:number){
    const item=validate(input)
    db.transaction(()=>{
      const old=rules().find(r=>r.id===id)
      if(!old||old.kind!==item.kind||old.version!==version)throw Error('changed')
      if(old.kind==='budget')db.prepare('INSERT OR IGNORE INTO finance_alert_units SELECT id,cycle,level,? FROM finance_alerts WHERE id=?').run(old.unit,id)
      db.prepare('INSERT INTO finance_rule_history SELECT id,?,data,? FROM finance_rules WHERE id=?').run(version,now(),id)
      db.prepare('UPDATE finance_rules SET data=? WHERE id=?').run(JSON.stringify(item),id)
      // Só reaproveita a medição se a unidade, o período e o destino continuam iguais.
      if(old.kind==='budget'&&item.kind==='budget'&&
        (old.zone!==item.zone||old.period!==item.period||old.unit!==item.unit||old.project!==item.project||old.engine!==item.engine)){
        // Os avisos anteriores permanecem no histórico, sem ação sobre o novo destino.
        db.prepare(`INSERT INTO finance_past_alerts SELECT a.*,?,coalesce(u.unit,?),coalesce(s.revision,0)
          FROM finance_alerts a LEFT JOIN finance_scope s USING(id)
          LEFT JOIN finance_alert_units u USING(id,cycle,level) WHERE a.id=?`).run(old.name,old.unit,id)
        db.prepare('DELETE FROM finance_alert_units WHERE id=?').run(id)
        db.prepare('DELETE FROM finance_alerts WHERE id=?').run(id)
        db.prepare('INSERT OR REPLACE INTO finance_scope VALUES(?,?)').run(id,version+1)
        limits=limits.filter(b=>b.id!==id)
        persist()
      }
      const b=limits.find(b=>b.id===id)
      if(b&&item.kind==='budget'&&b.zone===item.zone&&b.period===item.period&&b.unit===item.unit&&
          b.project===item.project&&b.engine===item.engine){
        Object.assign(b,item,{version:version+1})
        b.held=b.block&&b.value!=null&&b.value>=b.limit&&(history.get(id,b.cycle) as {answer:number|null}|undefined)?.answer!==1
        persist()
      }
    }).immediate()
    invalidate()
  }
  function remove(id:string){
    if(!db.prepare('DELETE FROM finance_rules WHERE id=?').run(id).changes)throw Error('changed')
    db.prepare('DELETE FROM finance_scope WHERE id=?').run(id)
    db.prepare('DELETE FROM finance_past_alerts WHERE id=?').run(id)
    limits=limits.filter(b=>b.id!==id);persist()
    invalidate()
  }
  const record=db.prepare('INSERT OR IGNORE INTO finance_alerts VALUES(?,?,?,?,?,NULL)')
  const history=db.prepare('SELECT answer FROM finance_alerts WHERE id=? AND cycle=? AND level=100')
  function persist(){
    db.prepare('INSERT OR REPLACE INTO finance_snapshot VALUES(1,?)').run(JSON.stringify(limits))
  }
  function publish({limits:fresh,crossings}:BudgetResult,end:number){
    db.transaction(()=>{
      const byId=new Map(fresh.map(b=>[b.id,b]))
      for(const {id,period,value} of crossings){
        for(const level of [50,80,100])if(value>=byId.get(id)!.limit*level/100)record.run(id,period,level,value,end)
      }
      for(const b of fresh)if(b.held&&(history.get(b.id,b.cycle) as {answer:number|null})?.answer===1)b.held=false
      db.prepare('INSERT OR REPLACE INTO finance_clock VALUES(1,?)').run(end)
      db.prepare('INSERT OR REPLACE INTO finance_snapshot VALUES(1,?)').run(JSON.stringify(fresh))
    }).immediate()
    limits=fresh
  }
  // Os preços são publicados por acréscimo. Uma escrita de outra conexão
  // também invalida o cálculo, inclusive se veio de uma edição externa.
  function revision(){return [generation,usageRevision(db),reportedRevision(db),
    db.prepare('SELECT max(id) FROM usage_tariffs').pluck().get(),db.pragma('data_version',{simple:true})].join('/')}
  function key(ms:number,rev:string){return Math.floor(ms/60000)+'/'+rev}
  function tick():Promise<void>|void{
    const budgets=rules().filter(b=>b.kind==='budget')
    if(!active()||!budgets.length){limits=[];return}
    const end=now(),rev=revision(),tag=key(end,rev),version=generation
    if(flight)return flight.then(()=>{if(stamp!==tag)return tick()})
    const previous=Number(db.prepare('SELECT at FROM finance_clock WHERE id=1').pluck().get()??end)
    const q={end,previous,revision:rev,rules:budgets}
    if(db.memory){publish(budgetReader()(db,q),end);stamp=tag;return}
    flight=reader.budgets(q).then(result=>{
      if(generation!==version||!active())return
      publish(result,end)
      stamp=tag
    }).finally(()=>{flight=undefined})
    return flight
  }
  function update(){
    if(!flight&&stamp!==key(now(),revision()))void tick()?.catch(()=>{stamp=''})
  }
  // A última medição pode ser de antes da virada, inclusive após reiniciar.
  // O prazo do bloqueio é do calendário da regra e independe da próxima leitura.
  function held(b:FinanceSummary['budgets'][number],at:number){
    return b.held&&b.cycle===cycle(localDate(at,b.zone),b.period)
  }
  function blocked(project:number,target?:string){
    if(!active()||!db.prepare("SELECT 1 FROM finance_rules WHERE json_valid(data) AND json_extract(data,'$.kind')='budget' LIMIT 1").get())return false
    update()
    const at=now()
    return limits.some(b=>(!b.project||b.project===project)&&(!b.engine||b.engine===target)&&held(b,at))
  }
  function alerts():BudgetNotice[]{
    if(!active())return []
    const rows=db.prepare("SELECT a.*,json_extract(r.data,'$.name') name,coalesce(u.unit,json_extract(r.data,'$.unit')) unit,coalesce(s.revision,0) scope,0 past FROM finance_alerts a LEFT JOIN finance_scope s USING(id) JOIN finance_rules r ON r.id=a.id LEFT JOIN finance_alert_units u ON u.id=a.id AND u.cycle=a.cycle AND u.level=a.level WHERE json_valid(r.data) UNION ALL SELECT *,1 FROM finance_past_alerts ORDER BY at DESC,level DESC LIMIT 500")
      .all() as (BudgetNotice&{answer:number|null;past:number})[]
    const at=now()
    const pending=new Map(limits.filter(b=>held(b,at)).map(b=>[b.id,b.cycle]))
    return rows.map(({answer,past,...r})=>({...r,decision:!past&&r.level===100&&answer===null&&pending.get(r.id)===r.cycle}))
  }
  function decide(id:string,period:string,allow:boolean,scope?:number){
    update()
    if(!alerts().some(a=>a.id===id&&a.cycle===period&&a.decision&&(scope===undefined||scope===a.scope))||
      !db.prepare('UPDATE finance_alerts SET answer=? WHERE id=? AND cycle=? AND level=100 AND answer IS NULL').run(+allow,id,period).changes)
      throw Error('changed')
    if(allow){for(const b of limits)if(b.id===id&&b.cycle===period)b.held=false;persist()}
    invalidate()
  }
  // Compartilha apenas a leitura em curso. Depois de uma resposta ou falha,
  // inclusive no mesmo minuto, Atualizar sempre pode pedir uma conta nova.
  const summaries=new Map<string,Promise<FinanceSummary>>()
  function summary(period:UsagePeriod,tz:string):Promise<FinanceSummary>{
    const end=now(),complete=lastComplete?.()
    const tag=JSON.stringify([period,tz,key(end,revision()),complete])
    const same=summaries.get(tag)
    if(same)return same
    const read=loadSummary(period,tz,end,complete).finally(()=>summaries.delete(tag))
    summaries.set(tag,read)
    return read
  }
  async function loadSummary(period:UsagePeriod,tz:string,end:number,complete?:number|null):Promise<FinanceSummary>{
    const q={period,tz,end,rules:rules(),lastComplete:complete}
    await tick()
    const data=db.memory?readSummary(db,q):await reader.summary(q)
    const at=now()
    const budgets=limits.map(b=>({...b,held:held(b,at)}))
    return {...data,budgets,invalidRules,alerts:alerts(),updating:pending()}
  }
  function pending(){return !!flight||!!limits.length&&stamp!==key(now(),revision())}
  return {tick,blocked,alerts,add,edit,decide,remove,summary,pending,close:reader.close,reader}
}

export function registerFinance(app:FastifyInstance,db:Db,lastComplete?:()=>number|null){
  const f=createFinance(db,Date.now,undefined,lastComplete)
  async function check(){try{await f.tick()}catch{app.log.warn('finance: pending index')}}
  check()
  const timer=setInterval(check,60000)
  timer.unref()
  app.addHook('onClose',async()=>{clearInterval(timer);f.close()})
  const path='/api/usage/finance'
  app.get(path+'/alerts',async(req,reply)=>{
    if(!requireAdmin(req,reply))return
    return f.alerts()
  })
  app.get(path,async(req,reply)=>{
    if(!requireAdmin(req,reply))return
    const q=z.object({period:z.enum(['24h','7d','30d','90d']),zone:schemas().zone}).safeParse(req.query)
    if(!q.success)return reply.code(400).send({error:'invalid'})
    return f.summary(q.data.period,q.data.zone)
  })
  app.post(path,{bodyLimit:8192},async(req,reply)=>{
    if(!requireAdmin(req,reply))return
    const parsed=schemas().action.safeParse(req.body)
    if(!parsed.success)return reply.code(400).send({error:'invalid'})
    const q=parsed.data
    try{
      if(q.action==='add')f.add(q.rule)
      else if(q.action==='edit')f.edit(q.id,q.rule,q.version)
      else if(q.action==='remove')f.remove(q.id)
      else f.decide(q.id,q.cycle,q.allow,q.scope??0)
    }catch{return reply.code(409).send({error:'changed'})}
    // A edição já foi gravada. Falha no leitor não deve levar o cliente a cadastrá-la de novo.
    await check()
    return {ok:true}
  })
  return f
}
