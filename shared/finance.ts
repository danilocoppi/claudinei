export type PlanCost = {kind:'plan';name:string;zone:string;amount:number;currency:string;renew:number;
  engines:string[];account?:string;from:string;until?:string}
export type Budget = {kind:'budget';name:string;zone:string;period:'week'|'month';unit:'USD'|'tokens';limit:number;
  engine?:string;project?:number;block:boolean}
export type Rule=Budget|PlanCost
export type BudgetNotice={scope?:number;id:string;name:string;cycle:string;unit:Budget['unit'];level:number;value:number;at:number;decision:boolean}
export type Compare={engine:string;model:string|null;tokens:number|null;api:number|null;cache:number|null;coverage:number|null;
  tasks:number;priced:number;perTask:number|null;sources:string[];partial:boolean}
export type FinanceSummary={
  invalidRules?:number
  updating?:boolean
  // A cobertura global pode ser desconhecida. A fração com tarifa usa só tokens medidos.
  forecastCoverage?:number|null
  forecastExcluded?:string[]
  forecastMissing?:string[]
  forecastGapDays?:number
  shortfall?:{reason:"days"|"price"|"index"|"incomplete"|"empty";count:number}
  reported?:import('./usage-pricing.js').EngineCharge[]
  plans:Array<PlanCost & {excluded?:string[];id:string;version?:number;fee:number;api:number|null;coverage:number|null;partial:boolean}>
  budgets:Array<Budget & {id:string;version?:number;cycle:string;value:number|null;partial:boolean;held:boolean}>
  alerts:BudgetNotice[];compare:Compare[];forecast:{low:number;high:number}|null;days:number;coverage:number|null;
  zone:string;since:string;until:string;revision:string
}
const dates=new Map<string,Intl.DateTimeFormat>()
export function localDate(ms:number,zone:string){
  let fmt=dates.get(zone)
  if(!fmt){
    fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
    if(dates.size>=128)dates.clear()
    dates.set(zone,fmt)
  }
  return fmt.format(ms)
}
const iso=(ms:number)=>new Date(ms).toISOString().slice(0,10)
export function cycle(day:string,period:Budget['period']){
  if(period==='month')return day.slice(0,7)
  const t=Date.parse(day)
  return iso(t-(new Date(t).getUTCDay()+6)%7*86400000)
}
export function renewal(day:string,renew:number){
  const d=new Date(day)
  const boundary=(m:number)=>{
    const y=d.getUTCFullYear(),month=d.getUTCMonth()+m
    return iso(Date.UTC(y,month,Math.min(renew,new Date(Date.UTC(y,month+1,0)).getUTCDate())))
  }
  return day<boundary(0)?[boundary(-1),boundary(0)]:[boundary(0),boundary(1)]
}
// Intervalo empírico de ritmo, não um intervalo de confiança.
export function projectMonth(days:number[],length:number,coverage:number|null){
  if(days.length<7||coverage==null||coverage<.9||days.some(d=>!Number.isFinite(d)))return null
  const sorted=[...days].sort((a,b)=>a-b)
  const spent=days.reduce((n,x)=>n+x,0)
  const at=(p:number)=>spent+Math.max(0,length-days.length)*sorted[Math.floor((days.length-1)*p)]
  return {low:at(.2),high:at(.8)}
}
export function csvCell(value:string|number|null){
  if(value===null)return ''
  const s=String(value)
  return '"'+(typeof value==='string'&&/^[\s\p{Cf}]*[=+@\-＝＋－＠]/u.test(s)?"'":'')+s.replaceAll('"','""')+'"'
}
export function exportCsv(s:FinanceSummary){
  const lines:(string|number|null)[][]=[
    ['kind','from','until','zone','engine','model_or_plan','tokens','currency','amount','coverage','cache','completed','priced','per_task_usd','sources','partial'],
    ...(s.reported??[]).map(c=>['reported',s.since,s.until,s.zone,c.engine,null,null,c.unit,c.value,null,null,null,null,null,c.source,null]),
    ...s.compare.map(x=>['api',s.since,s.until,s.zone,x.engine,x.model,x.tokens,'USD',x.api,x.coverage,x.cache,x.tasks,x.priced,x.perTask,x.sources.join(' | '),Number(x.partial)]),
    ...s.plans.map(p=>['subscription',s.since,s.until,p.zone,p.engines.join(' / '),p.name,null,p.currency,p.fee,p.coverage,null,null,null,null,'manual',Number(p.partial)]),
    ...s.plans.map(p=>['covered_api',s.since,s.until,p.zone,p.engines.join(' / '),p.name,null,'USD',p.api,p.coverage,null,null,null,null,p.excluded?.length?'api | excluded='+p.excluded.join(' / '):'api',Number(p.partial)]),
    ...s.alerts.map(a=>['alert',a.cycle,new Date(a.at).toISOString(),'UTC','',a.name,a.unit==='tokens'?a.value:null,a.unit,a.unit==='USD'?a.value:null,null,null,null,null,null,a.level+'%',null]),
    ...s.budgets.map(b=>['budget',b.cycle,s.until,b.zone,b.engine??'',b.name,b.unit==='tokens'?b.value:null,b.unit,b.unit==='USD'?b.value:null,null,null,null,null,null,'limit='+b.limit,Number(b.partial)]),
  ]
  if(s.forecast){
    const notes=[s.forecastExcluded?.join(' / ')]
    if(s.forecastGapDays&&s.forecastMissing?.length)notes.push('gap_days='+s.forecastGapDays+' | missing='+s.forecastMissing.join(' / '))
    const source=notes.filter(Boolean).join(' | ')||null
    for(const key of ['low','high'] as const)lines.push(['forecast_'+key,localDate(Date.parse(s.until),s.zone).slice(0,7),s.until,s.zone,'','',null,'USD',s.forecast[key],s.forecastCoverage??s.coverage,null,null,null,null,source,Number(!!source)])
  }
  return '\uFEFF'+lines.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n'
}

// O primeiro instante da data civil pode cair fora de 00:00 em mudanças de fuso.
function startOfDate(day:string,zone:string){
  const t=Date.parse(day)
  let lo=t-2*86400000,hi=t+2*86400000
  while(hi-lo>1){
    const mid=Math.floor((hi+lo)/2)
    if(localDate(mid,zone)<day)lo=mid
    else hi=mid
  }
  return hi
}
export function shareOfPlan(p:PlanCost,from:number,to:number){
  const start=Math.max(from,startOfDate(p.from,p.zone))
  const end=p.until?Math.min(to,startOfDate(iso(Date.parse(p.until)+86400000),p.zone)):to
  if(start>=end)return 0
  let [a,b]=renewal(localDate(start,p.zone),p.renew)
  let amount=0,left=startOfDate(a,p.zone)
  while(left<end){
    const right=startOfDate(b,p.zone)
    if(right<=left)throw Error('cycle')
    amount+=p.amount*(Math.min(end,right)-Math.max(left,start))/(right-left)
    left=right
    b=renewal(b,p.renew)[1]
  }
  return amount
}
