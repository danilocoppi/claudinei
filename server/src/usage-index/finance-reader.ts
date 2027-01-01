import {readSplits} from './attempt-parts.js'
import type {Db} from '../db.js'
import {dailyFallback,activitySince,reportedSince} from './reported.js'
import {cycle,localDate,projectMonth,shareOfPlan,type Rule,type Budget,type Compare,type FinanceSummary} from '../../../shared/finance.js'
import {matchProject,type UsagePeriod} from './report.js'
import {readTariffs} from './prices.js'
import {createPricing,addCoverage,emptyCoverage} from './pricing.js'
import {incompleteInput} from './quality.js'

const H=3600000,D=24*H
const hour=(ms:number)=>new Date(ms).toISOString().slice(0,13)
type Aggregate=Parameters<ReturnType<typeof createPricing>['charge']>[0]&{hour:string;cwd:string;cacheWrite:number}
export type Saved=Rule&{id:string;created:number;version?:number}
type Limit=FinanceSummary['budgets'][number]
function valueOf(c:ReturnType<typeof emptyCoverage>){return c.knownTokens+c.estimatedTokens?c.knownUsd+c.estimatedUsd:null}
function meter(){
  return {measured:false,cost:emptyCoverage(),tokens:0,hits:0,input:0,badCache:false,tasks:0,priced:0,taskUsd:0}
}
type Meter=ReturnType<typeof meter>
function count(m:Meter,r:Aggregate,c:Meter['cost']){
  m.measured=true
  addCoverage(m.cost,c)
  m.tokens+=r.input+r.output+r.cacheRead+r.cacheWrite
  m.input+=r.input+r.cacheRead+r.cacheWrite
  m.hits+=r.cacheRead
  m.badCache||=!!(r.flags&incompleteInput)
}


export type BudgetRequest={end:number;previous:number;revision:string;rules:Saved[]}
export type BudgetResult={limits:Limit[];crossings:{id:string;period:string;value:number}[]}
export type SummaryRequest={end:number;period:UsagePeriod;tz:string;rules:Saved[];lastComplete?:number|null}
export type SummaryData=Omit<FinanceSummary,'budgets'|'alerts'>
function data(db:Db,from:number,to:number){
  const catalog=readTariffs(db),pricing=createPricing(catalog,false)
  const rows=db.prepare('SELECT hour,engine,model,cwd,kind,cold,flags,SUM(input) input,SUM(output) output,'+
    'SUM(cache_read) cacheRead,SUM(cache_write) cacheWrite,SUM(write_5m) write5m,SUM(write_1h) write1h,SUM(write_unknown) writeUnknown '+
    'FROM usage_live_normalized WHERE hour>=? AND hour<=? GROUP BY hour,engine,model,cwd,kind,cold,flags')
    .iterate(hour(from),hour(to)) as Iterable<Aggregate>
  const extra=dailyFallback(db,hour(from),hour(to))
  function* combined(){yield* rows;yield* extra}
  return {catalog,pricing,rows:combined()}
}

// O leitor trabalha em uma transação só de leitura. Guarda somas por ciclo,
// nunca linhas de histórico. A hora corrente é sempre lida por inteiro.
type Closed={seen:Set<string>;values:Map<string,Meter>}
export function budgetReader(){
  let saved:{key:string;until:number;closed:Closed[]}|undefined
  return (db:Db,{end,previous,revision,rules}:BudgetRequest):BudgetResult=>{
    const budgets=rules.filter((b):b is Budget&{id:string;created:number}=>b.kind==='budget')
    const since=Math.min(end,Math.max(Math.min(previous,end-D),Math.min(...budgets.map(b=>b.created))))
    const from=since-33*D

    const projects=db.prepare('SELECT id,name,path FROM projects').all() as Parameters<typeof matchProject>[1]
    const activity=activitySince(db,hour(from),hour(end))
    const periods=budgets.map(b=>({b,first:cycle(localDate(Math.max(since,b.created),b.zone),b.period),
      current:cycle(localDate(end,b.zone),b.period)}))
    const key=JSON.stringify([revision,periods,projects])
    const until=Math.floor(end/H)*H
    const prev=saved?.key===key&&saved.until<=until?saved:undefined
    const closed=prev?.closed??periods.map(()=>({seen:new Set<string>(),values:new Map<string,Meter>()}))
    const measures=periods.map((p,i)=>({...p,...structuredClone(closed[i])}))
    const owners=new Map<string,number[]>()
    const days=new Map<string,string>()
    function include(start:number,stop:number){
      if(start>stop)return
      const {rows,pricing}=data(db,start,stop)
      for(const r of rows){
        const when=Date.parse(r.hour+':00:00Z')
        const c=pricing.charge(r,when).coverage
        if(!owners.has(r.cwd))owners.set(r.cwd,matchProject(r.cwd,projects).map(p=>p.id))
        for(const {b,first,values,seen,current} of measures){
          if(b.project&&!owners.get(r.cwd)!.includes(b.project)||b.engine&&b.engine!==r.engine)continue
          const key=r.hour+b.zone
          if(!days.has(key))days.set(key,localDate(when,b.zone))
          const period=cycle(days.get(key)!,b.period)
          if(period<first)continue
          if(period===current)seen.add(r.engine)
          let m=values.get(period)
          if(!m){m=meter();values.set(period,m)}
          count(m,r,c)
        }
      }

    }
    include(prev?.until??from,until-1)
    saved={key,until,closed:measures.map(({seen,values})=>structuredClone({seen,values}))}
    include(until,end)
    const crossings:BudgetResult['crossings']=[]
    const fresh:Limit[]=[]
    for(const {b,current,values,seen} of measures){
      if(!values.has(current))values.set(current,meter())
      for(const [period,m] of values){
        const amount=b.unit==='tokens'?m.tokens:valueOf(m.cost)
        const value=amount??0
        if(value>=b.limit*.5)crossings.push({id:b.id,period,value})
        const missing=period===current&&activity.some(a=>(!b.engine||a.engine===b.engine)&&(!b.project||a.project===b.project)
          &&!seen.has(a.engine)&&cycle(localDate(Date.parse(a.hour+':00:00Z'),b.zone),b.period)===period)
        if(period===current)fresh.push({...b,cycle:period,value:missing&&!seen.size?null:m.measured?amount:value,
          partial:missing||m.cost.incompleteCounters||b.unit==='USD'&&m.cost.partial,
          held:b.block&&value>=b.limit})
      }
    }

    return {limits:fresh,crossings}
  }
}

const claudeAlias = /^(?:opus|fable|sonnet|haiku)$/i
type AliasedTask = {tab:string|null;cost:number|null}

// O nome escolhido na sessão não identifica uma versão. Preferir o modelo
// das mensagens da tentativa. Uma conversa sem esse detalhe só resolve o
// apelido quando há um único modelo principal, sem contar os subagentes.
function claudeTaskModels(db:Db,tasks:Map<number,AliasedTask>,start:string,end:string) {
  const result=new Map<number,string>()
  const has=(name:string)=>db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name)
  if(!tasks.size || !has('usage_portions') || has('usage_v2_pending'))return result
  type Link={task:number;conversation:string|null;attempt:string}
  const links=new Map<number,Link>()
  if(has('task_execution_links')){
    const rows=db.prepare(`SELECT l.task,l.conversation,l.attempt FROM task_execution_links l
      JOIN tasks t ON t.id=l.task AND l.project=t.to_project_id AND l.tabId=t.to_tab_id
      WHERE l.engine='claude' AND l.task IN (SELECT value FROM json_each(?))`)
    for(const row of rows.iterate(JSON.stringify([...tasks.keys()])) as Iterable<Link>)links.set(row.task,row)
  }
  const conversations=new Map<string,Set<string>>()
  for(const l of links.values())if(l.conversation)conversations.set(l.conversation,new Set())
  const exact=new Map<number,Set<string>>()
  const splits=has('usage_portion_parts')?readSplits(db,start):undefined
  const portions=db.prepare(`SELECT id,native,model FROM usage_portions
    WHERE hour BETWEEN ? AND ? AND engine='claude' AND kind NOT IN ('sub','auxiliary')`)
  for(const p of portions.iterate(start,end) as Iterable<{id:number;native:string;model:string}>){
    conversations.get(p.native)?.add(p.model)
    const tabs=splits?.get(p.id)
    if(!tabs)continue
    for(const [tab,slices] of tabs)for(const [,job] of slices){
      if(!job?.task)continue
      const task=tasks.get(job.task),link=links.get(job.task)
      if(!task || (task.tab && task.tab!==tab) || (link && link.attempt!==job.attempt))continue
      if(!exact.has(job.task))exact.set(job.task,new Set())
      exact.get(job.task)!.add(p.model)
    }
  }
  for(const id of tasks.keys()){
    const options=exact.get(id)??conversations.get(links.get(id)?.conversation??'')
    if(options?.size!==1)continue
    const [model]=options
    if(model && model!=='desconhecido' && !claudeAlias.test(model))result.set(id,model)
  }
  return result
}

export function readSummary(db:Db,{end,period,tz,rules,lastComplete}:SummaryRequest):SummaryData{
  const start=Math.floor((end-({'24h':1,'7d':7,'30d':30,'90d':90}[period])*D)/H)*H
  const today=localDate(end,tz),first=today.slice(0,8)+'01'
  const {catalog,pricing,rows}=data(db,Math.min(start,Date.parse(first)-D),end)
  const plans=rules.filter(p=>p.kind==='plan').map(p=>({...p,m:meter(),seen:new Set<string>()}))
  const models=new Map<string,{engine:string;model:string|null;m:Meter}>()
  function group(engine:string,model:string|null){
    const k=JSON.stringify([engine,model])
    if(!models.has(k))models.set(k,{engine,model,m:meter()})
    return models.get(k)!.m
  }
  const daily=new Map<string,Meter>(),month=meter()
  const measured=new Set<string>(),monthSeen=new Set<string>(),normally=new Set(['claude','codex'])
  const measuredHours=new Set<string>()
  const activity=activitySince(db,hour(Math.min(start,Date.parse(first)-D)),hour(end))
  for(const a of activity)if(a.hour>=hour(start))group(a.engine,null)
  const dates=new Map<string,string>()
  const date=(h:string,ms:number,zone:string)=>{
    const key=h+zone
    if(!dates.has(key))dates.set(key,localDate(ms,zone))
    return dates.get(key)!
  }
  for(const r of rows){
    const ms=Date.parse(r.hour+':00:00Z'), day=date(r.hour,ms,tz)
    const c=pricing.charge(r,ms).coverage
    // Inclui a primeira hora de hoje apenas para reconhecer um turno da véspera.
    if(day>=first&&r.input+r.output+r.cacheRead+r.cacheWrite>0)measuredHours.add(r.hour+'/'+r.engine)
    if(day>=first&&day<today){
      if(!daily.has(day))daily.set(day,meter())
      measured.add(day+'/'+r.engine)
      monthSeen.add(r.engine)
      normally.add(r.engine)
      count(daily.get(day)!,r,c);count(month,r,c)
    }
    if(ms<start)continue
    count(group(r.engine,null),r,c);count(group(r.engine,r.model),r,c)
    for(const p of plans){
      const at=date(r.hour,ms,p.zone)
      if(p.engines.includes(r.engine)&&at>=p.from&&(!p.until||at<=p.until)){
        count(p.m,r,c)
        p.seen.add(r.engine)
      }
    }
  }
  const aliased=new Map<number,AliasedTask>()
  const addTask=(m:Meter,cost:number|null)=>{
    m.tasks++
    if(cost!==null){m.taskUsd+=cost;m.priced++}
  }
  const withTabs=db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='to_tab_id'").get()
  const tasks=db.prepare(`SELECT id,${withTabs?'to_tab_id':'NULL'} tab,to_engine engine,usage_json data FROM tasks
    WHERE status='completed' AND kind='task' AND to_engine IS NOT NULL
      AND updated_at>=datetime(?,'unixepoch') AND updated_at<=datetime(?,'unixepoch')`)
    .iterate(start/1000,end/1000) as Iterable<{id:number;tab:string|null;engine:string;data:string|null}>
  for(const task of tasks){
    let usage:{model?:string;costUsd?:number;costUnknown?:boolean}={}
    try{usage=JSON.parse(task.data??'{}')??{}}catch{/* registro antigo */}
    const cost=!usage.costUnknown&&typeof usage.costUsd==='number'&&Number.isFinite(usage.costUsd)?usage.costUsd:null
    addTask(group(task.engine,null),cost)
    if(typeof usage.model!=='string'||!usage.model.trim())continue
    if(task.engine==='claude' && claudeAlias.test(usage.model.trim())){
      if(withTabs)aliased.set(task.id,{tab:task.tab,cost})
    }else addTask(group(task.engine,usage.model),cost)
  }
  for(const [id,model] of claudeTaskModels(db,aliased,hour(start),hour(end)))
    addTask(group('claude',model),aliased.get(id)!.cost)
  const compare:Compare[]=Array.from(models.values(),({engine,model,m})=>({
    engine,model,tokens:m.measured?m.tokens:null,api:valueOf(m.cost),cache:m.input&&!m.badCache?m.hits/m.input:null,coverage:m.cost.coverage,
    tasks:m.tasks,priced:m.priced,perTask:m.priced&&m.priced===m.tasks?m.taskUsd/m.priced:null,
    sources:m.cost.rateIds.map(id=>catalog.rates.find(r=>r.id===id)!).map(t=>t.source+' · '+t.revision+' · '+t.effectiveFrom),
    partial:!m.measured||m.cost.partial,
  }))
  const days=Number(today.slice(-2))-1
  const length=new Date(Date.UTC(+today.slice(0,4),+today.slice(5,7),0)).getUTCDate()
  // Datas civis completas, independentemente de terem 23, 24 ou 25 horas.
  // Dias sem linhas entram com zero. Uma linha com custo desconhecido continua nula.
  const amounts=Array.from({length:days},(_,i)=>{
    const m=daily.get(first.slice(0,8)+String(i+1).padStart(2,'0'))
    return m?valueOf(m.cost):0
  })
  // Um dia sem atividade custa zero. Havendo atividade, distinguir um motor
  // sem contador de uma lacuna nos registros de um motor já medido.
  const absent=new Set<string>(),missing=new Set<string>(),gaps=new Set<string>()
  let checkedHistory=false
  for(const a of activity){
    const ms=Date.parse(a.hour+':00:00Z'),day=date(a.hour,ms,tz)
    if(day<first||day>=today||measured.has(day+'/'+a.engine))continue
    // O índice é horário. Se o consumo saiu na hora seguinte, mantenha o
    // custo na data em que foi medido, sem marcar uma falta na anterior.
    if(measuredHours.has(hour(ms+H)+'/'+a.engine))continue
    // A atualização de uma tarefa ou o início de um turno identificam o motor,
    // mas não provam que ele consumiu tokens naquela data.
    if(!a.observed&&monthSeen.has(a.engine))continue
    // Claude e Codex têm históricos nativos. Nos demais, exigir evidência
    // de um contador nos 90 dias anteriores, mesmo fora do filtro da tela.
    if(!normally.has(a.engine)&&!checkedHistory){
      checkedHistory=true
      const recent=db.prepare('SELECT DISTINCT engine FROM usage_live_hourly WHERE hour BETWEEN ? AND ?').pluck()
      for(const engine of recent.all(hour(end-90*D),hour(end)))normally.add(String(engine))
    }
    if(normally.has(a.engine)){
      missing.add(a.engine)
      gaps.add(day)
    }else absent.add(a.engine)
  }
  const coverage=month.cost.coverage
  const files=Number(db.prepare('SELECT count(*) FROM usage_v2_files WHERE complete=0').pluck().get())
  const pending=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_v2_pending'").get()
  const behind=lastComplete!==undefined&&(lastComplete===null||localDate(lastComplete,tz)<today)
  const unknown=Array.from(daily.values()).filter(m=>m.cost.incompleteCounters||valueOf(m.cost)===null).length
  const shortfall:SummaryData['shortfall']=days<7?{reason:'days',count:7-days}:
    files||pending||behind?{reason:'index',count:Math.max(1,files)}:
    gaps.size*10>days?{reason:'incomplete',count:gaps.size}:
    absent.size&&coverage===null?{reason:'incomplete',count:absent.size}:
    coverage===null?{reason:'empty',count:days}:
    coverage<.9?{reason:'price',count:Math.min(89,Math.round(coverage*100))}:
    unknown?{reason:'incomplete',count:unknown}:undefined
  const forecast=shortfall?null:projectMonth(amounts.filter((a):a is number=>a!==null),length,coverage)
  return {...reportedSince(db,hour(start),hour(end)),zone:tz,since:new Date(start).toISOString(),until:new Date(end).toISOString(),revision:catalog.revision,
    compare,forecast,shortfall,days,coverage:absent.size||missing.size?null:coverage,forecastCoverage:coverage,
    forecastGapDays:gaps.size||undefined,
    forecastMissing:missing.size?[...missing].sort():undefined,
    forecastExcluded:absent.size?[...absent].sort():undefined,plans:plans.map(({m,seen,...p})=>{
      const excluded=new Set<string>()
      for(const a of activity){
        if(a.hour<hour(start)||!p.engines.includes(a.engine)||seen.has(a.engine))continue
        const day=date(a.hour,Date.parse(a.hour+':00:00Z'),p.zone)
        if(day>=p.from&&(!p.until||day<=p.until))excluded.add(a.engine)
      }
      return {...p,fee:shareOfPlan(p,start,end),api:valueOf(m.cost),coverage:m.cost.coverage,
        excluded:excluded.size?[...excluded].sort():undefined,partial:m.cost.partial||excluded.size>0}
    })}
}
