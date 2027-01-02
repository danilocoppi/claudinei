import {randomUUID} from 'node:crypto'
import type {Db} from '../db.js'
import type {Flow,FlowPage,FlowRun,FlowStat,RunSummary,Overview} from '../../../shared/workflows.js'
import type {CodeCard} from '../../../shared/workflow-code.js'
import {conflict} from './plan.js'
import type {Scope} from './journal.js'

type Sources={
  allowed:(s:Scope,p?:number)=>boolean
  enabled:()=>boolean
  now:()=>number
  cards:(s:Scope)=>CodeCard[]
  definition:(s:Scope,id:string)=>Flow
  detail:(id:string)=>FlowRun
}
type Query={since?:string;run?:string;offset?:number;all?:boolean;flow?:string}
const day=86400000
export function createBoard(db:Db,o:Sources){
  // Projeção pequena. Não analisar o código nem os resultados de cada execução
  // para calcular contagens. Os contadores do cursor pertencem a esta conexão.
  const epoch=randomUUID()
  const summary=(p:string)=>['id','flow','owner','project','revision','active','root'].map(c=>p+c).concat(
    ['started','updated','state','spent','plan.name'].map(k=>"json_extract("+p+"snapshot,'$."+k+"')")).join(',')
  db.function('workflow_clock',o.now)
  db.exec(`
    CREATE TABLE IF NOT EXISTS flow_ended(run TEXT PRIMARY KEY REFERENCES flow_runs(id) ON DELETE CASCADE,stamp INTEGER NOT NULL);
    INSERT OR IGNORE INTO flow_ended SELECT id,workflow_clock() FROM flow_runs WHERE active=0;
    CREATE TEMP TRIGGER IF NOT EXISTS mark_ended AFTER UPDATE OF active ON flow_runs WHEN NEW.active=0 BEGIN
      INSERT INTO flow_ended VALUES(NEW.id,workflow_clock()) ON CONFLICT(run) DO UPDATE SET stamp=excluded.stamp;
    END;
    CREATE TABLE IF NOT EXISTS flow_retention(owner INTEGER,project INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      days INTEGER NOT NULL,PRIMARY KEY(owner,project));
    CREATE TABLE IF NOT EXISTS flow_retired(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS flow_proof(run TEXT PRIMARY KEY REFERENCES flow_runs(id) ON DELETE CASCADE);
    CREATE TEMP TABLE IF NOT EXISTS flow_summary(id TEXT PRIMARY KEY,flow TEXT,owner INTEGER,project INTEGER,
      revision INTEGER,active INTEGER,root TEXT,started INTEGER,updated INTEGER,state TEXT,spent INTEGER,name TEXT);
    CREATE INDEX IF NOT EXISTS temp.flow_summary_scope ON flow_summary(owner,project,flow);
    CREATE INDEX IF NOT EXISTS temp.flow_summary_root ON flow_summary(root);
    CREATE INDEX IF NOT EXISTS temp.flow_summary_expiry ON flow_summary(active,updated);
    CREATE TEMP TABLE IF NOT EXISTS flow_marks(id INTEGER PRIMARY KEY,catalog INTEGER,runs INTEGER);
    INSERT OR IGNORE INTO flow_marks VALUES(1,0,0);
    INSERT OR IGNORE INTO flow_summary SELECT ${summary('')} FROM flow_runs WHERE json_valid(snapshot);
    CREATE TEMP TRIGGER IF NOT EXISTS flow_journal_change AFTER UPDATE OF body ON flow_steps BEGIN
      UPDATE flow_marks SET runs=runs+1;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS flow_summary_delete AFTER DELETE ON flow_runs BEGIN
      DELETE FROM flow_summary WHERE id=OLD.id;
      UPDATE flow_marks SET runs=runs+1;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS flow_summary_add AFTER INSERT ON flow_runs BEGIN
      INSERT INTO flow_summary VALUES(${summary('NEW.')});
      UPDATE flow_marks SET runs=runs+1;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS flow_summary_change AFTER UPDATE OF snapshot ON flow_runs BEGIN
      UPDATE flow_summary SET active=NEW.active,revision=NEW.revision,updated=json_extract(NEW.snapshot,'$.updated'),
        spent=json_extract(NEW.snapshot,'$.spent'),state=json_extract(NEW.snapshot,'$.state') WHERE id=NEW.id;
      UPDATE flow_marks SET runs=runs+1;
    END;
  `)
  for(const table of ['flow_code_drafts','flow_plans','flow_retention'])
    for(const event of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS mark_${table}_${event}
      AFTER ${event} ON ${table} BEGIN UPDATE flow_marks SET catalog=catalog+1; END`)
  const stamp=db.prepare('SELECT catalog,runs FROM flow_marks WHERE id=1')
  const cursor=()=>{
    const x=stamp.get() as {catalog:number;runs:number}
    return [epoch,+o.enabled(),x.catalog,x.runs].join('.')
  }
  function page(s:Scope,q:Query={}):Partial<FlowPage>{
    if(!o.allowed(s))return conflict()
    const mark=cursor()
    if(q.since===mark)return {cursor:mark}
    const {owner,project}=s
    const out:Partial<FlowPage>={cursor:mark,enabled:o.enabled(),
      faults:Number(db.prepare('SELECT count(*) FROM flow_faults WHERE owner=? AND project=?').pluck().get(owner,project))}
    const catalog=mark.slice(0,mark.lastIndexOf('.'))!==q.since?.slice(0,q.since.lastIndexOf('.'))
    if(catalog){
      out.keepDays=Number(db.prepare('SELECT days FROM flow_retention WHERE owner=? AND project=?').pluck().get(owner,project)??90)
      if(q.all){
        const cards=db.prepare(`SELECT id,project,due AS nextAt,enabled,json_extract(definition,'$.name') name
          FROM flow_plans WHERE owner=? AND json_valid(definition) AND id NOT IN (SELECT flow FROM flow_archived) ORDER BY rowid DESC`).all(owner) as Overview[]
        const visible=new Set([...new Set(cards.map(r=>r.project))].filter(p=>o.allowed(s,p)))
        out.overview=cards.filter(r=>visible.has(r.project))
      }else{
        out.codes=o.cards(s)
        out.flows=(db.prepare('SELECT id FROM flow_plans WHERE owner=? AND project=? AND json_valid(definition) AND id NOT IN (SELECT flow FROM flow_archived) ORDER BY rowid DESC')
          .pluck().all(owner,project) as string[]).map(id=>o.definition(s,id))
      }
    }
    const stats=db.prepare(`SELECT flow,count(*) count,sum(active) active,sum(spent) tokens,
      sum(state='failed') failed,sum(state IN ('failed','completed')) finished,
      max(started) last,state,project FROM flow_summary WHERE owner=? AND (? OR project=?) GROUP BY flow`)
      .all(owner,+!!q.all,project) as (FlowStat & {flow:string;project:number})[]
    const access=new Map<number,boolean>([[project,true]])
    out.stats=Object.fromEntries(stats.filter(row=>{
      if(!access.has(row.project))access.set(row.project,o.allowed(s,row.project))
      return access.get(row.project)
    }).map(row=>[row.flow,row]))
    if(q.all)return out
    const recent=db.prepare(`SELECT id,flow,revision,name,started,updated,spent,state FROM flow_summary
      WHERE owner=? AND project=? AND (?='' OR flow=?) ORDER BY active DESC,updated DESC,rowid DESC LIMIT 61 OFFSET ?`)
      .all(owner,project,q.flow??'',q.flow??'',q.offset??0) as RunSummary[]
    out.more=recent.length>60
    out.recent=recent.slice(0,60)
    const requested=q.run&&db.prepare(`SELECT id FROM flow_summary WHERE id=? AND owner=? AND project=?
      AND (?='' OR flow=?)`).get(q.run,owner,project,q.flow??'',q.flow??'') as {id:string}|undefined
    const selected=requested||out.recent[0]
    out.runs=selected&&!db.prepare("SELECT 1 FROM flow_faults WHERE kind='run' AND item=?").get(selected.id)?[o.detail(selected.id)]:[]
    return out
  }
  let next=0
  function keep(s:Scope,days:number){
    if(!o.allowed(s)||!o.enabled()||!Number.isInteger(days)||days<1||days>3650)return conflict()
    db.prepare('INSERT OR REPLACE INTO flow_retention VALUES(?,?,?)').run(s.owner,s.project,days)
    next=0
  }
  function prune(){
    const now=o.now()
    if(now<next)return
    next=now+3600000
    const roots=db.prepare(`SELECT r.id FROM flow_summary r JOIN flow_ended d ON d.run=r.id LEFT JOIN flow_retention k ON k.owner=r.owner AND k.project=r.project
      WHERE r.active=0 AND d.stamp<? AND r.root=r.id AND NOT EXISTS (
        SELECT 1 FROM flow_summary m WHERE m.root=r.id AND (m.active=1 OR coalesce((SELECT stamp FROM flow_ended WHERE run=m.id),workflow_clock())>=?-coalesce(k.days,90)*86400000
          OR EXISTS(SELECT 1 FROM flow_proof WHERE run=m.id)
          OR EXISTS(SELECT 1 FROM flow_inbox WHERE cause=m.id OR task IN (SELECT task FROM flow_effects WHERE run=m.id))
          OR EXISTS(SELECT 1 FROM flow_steps WHERE run=m.id AND CASE WHEN json_valid(body) THEN json_extract(body,'$.state') IN ('uncertain','intent') ELSE 1 END)))
        LIMIT 20`).pluck().all(now-day,now) as string[]
    if(roots.length===20)next=now+5000
    if(!roots.length)return
    db.transaction(()=>{
      for(const id of roots){
        db.prepare('INSERT OR IGNORE INTO flow_retired SELECT id FROM flow_runs WHERE root=?').run(id)
        db.prepare('DELETE FROM flow_runs WHERE root=?').run(id)
        db.prepare('DELETE FROM flow_effects WHERE run IN (SELECT id FROM flow_retired)').run()
      }
    }).immediate()
  }
  return {page,keep,prune,cursor}
}
