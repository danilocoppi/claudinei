import type { Db } from '../db.js'
import type { EngineBreakdown,EngineMeter,UsageGroup,UsageTarget } from '../../../shared/usage-engines.js'
import type { TabConsumption } from '../../../shared/usage-tabs.js'
import type {ReportedCharge} from '../../../shared/usage-pricing.js'
import { activitySince,chargeHours } from './reported.js'

// As divisões são perspectivas sobre os mesmos pedidos. O custo de uma tarefa
// ou corrida registrado pelo executor jamais aumenta o total da fonte nativa.
function charge(target:{charges?:ReportedCharge[]},{unit,value,source}:ReportedCharge){
  const list=target.charges??=[]
  const prev=list.find(item=>item.unit===unit&&item.source===source)
  if(prev)prev.value+=value
  else list.push({unit,value,source})
}
export function engineLedger(db:Db,start:string,end:string,localDay:(hour:string)=>string,owner?:number){
  const hours=chargeHours(db,start,end)
  const tabLabel=(project:string|undefined,name:string|undefined,id:string|null)=>
    [project,name,id?.slice(0,8)].filter(Boolean).join(' / ')
  const engines=new Map<string,EngineMeter>()
  const groups=new Map<string,UsageGroup>()
  function get(engine:string){
    let r=engines.get(engine)
    if(!r){
      r={engine,tokens:null,api:null,subagent:null,days:[],groups:[]}
      engines.set(engine,r)
    }
    return r
  }
  function group(engine:string,kind:UsageGroup['kind'],id:string,spent:number|null){
    const key=JSON.stringify([engine,kind,id])
    let r=groups.get(key)
    if(!r){
      r={kind,id,spent:null}
      get(engine).groups.push(r)
      groups.set(key,r)
    }
    if(spent!=null&&Number.isFinite(spent)&&spent>=0)r.spent=(r.spent??0)+spent
    return r
  }
  const days=new Map<string,EngineMeter['days'][number]>()
  function onDay(r:EngineMeter,date:string){
    const key=r.engine+'|'+date
    let day=days.get(key)
    if(!day){day={date,tokens:null};r.days.push(day);days.set(key,day)}
    return day
  }
  function add(engine:string,date:string,tokens:number,api:number|null,sub:boolean){
    const r=get(engine)
    r.tokens=(r.tokens??0)+tokens
    if(api!=null)r.api=(r.api??0)+api
    if(sub)r.subagent=(r.subagent??0)+tokens
    const day=onDay(r,date)
    day.tokens=(day.tokens??0)+tokens
  }
  const exists=(name:string)=>db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name)
  function finish(tabs:TabConsumption[],projects:{names:string[];byEngine:Record<string,{spent:number}>}[]):EngineBreakdown{
    for(const {engine,hour} of activitySince(db,start,end))onDay(get(engine),localDay(hour))
    for(const c of hours)charge(onDay(get(c.engine),localDay(c.hour)),c)
    // As abas de cada projeto e motor: as que existem e as removidas que gastaram no período.
    const siblings=new Map<string,Set<string>>(),lines=new Map<UsageGroup,string>()
    function sibling(engine:string,project:string,tab:string,line?:UsageGroup){
      const key=JSON.stringify([engine,'project',project])
      siblings.set(key,(siblings.get(key)??new Set()).add(tab))
      if(line)lines.set(line,key)
    }
    if(exists('terminal_tabs'))
      for(const t of db.prepare(`SELECT t.engine,p.name project,t.tab_id tab FROM terminal_tabs t
        JOIN projects p ON p.id=t.project_id WHERE t.state!='removed'`).iterate() as Iterable<{engine:string;project:string;tab:string}>)
        sibling(t.engine,t.project,t.tab)
    if(exists('terminal_tabs')&&exists('usage_charge_place')){
      type Entry=ReportedCharge&{engine:string;project:string;name:string;tab:string}
      const scopes=db.prepare(`SELECT a.engine,p.name project,t.name,a.tab,c.source,c.unit,sum(c.value) value FROM usage_activity a
        JOIN projects p ON p.id=a.project LEFT JOIN terminal_tabs t ON t.tab_id=a.tab AND t.project_id=a.project
        LEFT JOIN usage_charge_place c ON c.hour=a.hour AND c.engine=a.engine AND c.project=a.project AND c.tab=a.tab
        WHERE a.hour BETWEEN ? AND ? GROUP BY a.engine,a.project,a.tab,c.source,c.unit`)
      for(const c of scopes.iterate(start,end) as Iterable<Entry>){
        const project=group(c.engine,'project',c.project,null)
        if(c.unit)charge(project,c)
        if(c.name){
          const tab=group(c.engine,'tab',tabLabel(c.project,c.name,c.tab),null)
          sibling(c.engine,c.project,c.tab,tab)
          if(c.unit)charge(tab,c)
        }
      }
    }
    for(const p of projects)for(const [engine,counts] of Object.entries(p.byEngine))
      group(engine,'project',p.names.join(' / '),counts.spent)
    const jobs=new Map<number,{spent:number;engine:string}>()
    for(const tab of tabs){
      if(!tab.engine)continue
      const label=tabLabel(tab.project,tab.name,tab.tabId)
      const line=group(tab.engine,'tab',label,tab.totals.spent)
      if(tab.project&&tab.tabId)sibling(tab.engine,tab.project,tab.tabId,line)
      for(const p of tab.parts){
        if(p.kind==='side')group(tab.engine,'side',label,p.spent)
        if(p.kind==='task'&&p.task){
          const old=jobs.get(p.task)
          jobs.set(p.task,{engine:tab.engine,spent:p.spent+(old?.spent??0)})
        }
      }
    }
    // Com uma aba só do motor no projeto, a linha dela repetiria a do projeto. Fica quando o projeto não tem linha
    // própria com o gasto: pasta dividida entre projetos soma numa linha com os nomes dos dois.
    for(const r of engines.values())r.groups=r.groups.filter(g=>{
      const key=lines.get(g),project=key&&groups.get(key)
      return !project||siblings.get(key)!.size>1||(project.spent==null&&g.spent!=null)
    })
    const startMs=Date.parse(start+':00:00Z'),until=Date.parse(end+':00:00Z')+3600000
    if(db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='spent_tokens'").get()){
      const flows=exists('flow_effects')
      const sql=`SELECT t.id,t.to_engine engine,t.spent_tokens spent,${flows?'f.run':'NULL'} run FROM tasks t
        ${flows?'LEFT JOIN flow_effects f ON f.task=t.id':''}
        WHERE t.updated_at>=datetime(?,'unixepoch') AND t.updated_at<datetime(?,'unixepoch')
          AND t.to_engine IS NOT NULL AND t.status IN ('completed','failed','in_progress')`
      for(const t of db.prepare(sql).iterate(startMs/1000,until/1000) as Iterable<{id:number;engine:string;spent:number|null;run:string|null}>){
        const aligned=jobs.get(t.id)
        group(t.engine,t.run?'workflow':'task',t.run??String(t.id),aligned?.spent??t.spent)
        jobs.delete(t.id)
      }
    }
    for(const [id,j] of jobs)group(j.engine,'task',String(id),j.spent)
    if(db.prepare("SELECT 1 FROM pragma_table_info('races') WHERE name='created'").get()){
      const turns=db.prepare(`SELECT r.id,l.value->>'engine' engine,
        coalesce(t.value->>'ended',t.value->>'started',l.value->>'ended',l.value->>'started',r.created) at,
        CASE WHEN t.value IS NULL THEN l.value->>'tokens' ELSE t.value->>'tokens' END spent
        FROM races r,json_each(r.data,'$.lanes') l LEFT JOIN json_each(l.value,'$.turns') t
        WHERE json_valid(r.data) AND at>=? AND at<?`)
      for(const r of turns.iterate(startMs,until) as Iterable<{id:string;engine:string;spent:number|null}>)
        if(r.engine)group(r.engine,'race',r.id,r.spent)
    }
    const rows=[...engines.values()].sort((a,b)=>a.engine.localeCompare(b.engine))
    for(const r of rows)r.days.sort((a,b)=>a.date.localeCompare(b.date))
    const targets=usageTargets(db,groups.values(),owner)
    return {measured:rows.filter(r=>r.tokens!==null).length,used:rows.length,rows,targets}
  }
  return {add,finish,hours}
}

// Uma consulta por tipo no leitor do relatório. Não transportar o pedido,
// o resultado ou o código da automação. A execução mantém o título da época.
function usageTargets(db:Db,groups:Iterable<UsageGroup>,owner?:number){
  const ids={task:new Set<string>(),workflow:new Set<string>(),race:new Set<string>()}
  for(const {kind,id} of groups){
    if(kind==='task'||kind==='race'||kind==='workflow')ids[kind].add(id)
  }
  const targets:Record<string,UsageTarget>={}
  function collect(kind:keyof typeof ids,sql:string,...args:number[]){
    const keys=JSON.stringify([...ids[kind]])
    const rows=db.prepare(sql).iterate(keys,...args) as Iterable<UsageTarget&{id:string|number}>
    for(const {id,projectId,title} of rows){
      if(typeof title!=='string'||!projectId)continue
      const chars=Array.from(title.split(/[\n\r]/,1)[0].replace(/\s+/g,' ').trim())
      if(chars.length)targets[kind+'/'+id]={projectId,title:chars.length>52?chars.slice(0,51).join('')+'…':chars.join('')}
    }
  }
  const has=(table:string,col:string)=>db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table,col)
  if(ids.task.size&&has('tasks','description'))collect('task',`SELECT t.id,t.to_project_id projectId,substr(t.description,1,120) title
    FROM json_each(?) k JOIN tasks t ON t.id=k.value`)
  if(ids.workflow.size&&owner!=null&&has('flow_runs','snapshot'))collect('workflow',`SELECT w.id,w.project projectId,
    CASE WHEN json_valid(w.snapshot) THEN substr(w.snapshot->>'$.plan.name',1,120) END title
    FROM json_each(?) k JOIN flow_runs w ON w.id=k.value WHERE w.owner=?`,owner)
  if(ids.race.size&&has('races','summary'))collect('race',`SELECT r.id,r.project_id projectId,
    CASE WHEN json_valid(r.summary) THEN substr(r.summary->>'prompt',1,120) END title
    FROM json_each(?) k JOIN races r ON r.id=k.value`)
  return Object.keys(targets).length?targets:undefined
}
