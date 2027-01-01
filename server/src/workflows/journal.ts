import {readFileSync} from 'node:fs'
import {uptime} from 'node:os'
import { createHash } from 'node:crypto'
import type { FlowRun, FlowEntry, FlowUnit } from '../../../shared/workflows.js'
import type { Db } from '../db.js'
import { clean, conflict, units } from './plan.js'

export type Scope={owner:number;project:number}
export type Run=FlowRun & Scope & {
  deadline?:number;freeze?:number;human?:number;yielded?:boolean;root:string;slot:boolean
  approvedRevision?:number
  backoff?:number
  calls?:{hash:string;input:string;at:string}[]
  input?:string;versions?:Record<string,number>
}
export type Entry=FlowEntry & {
  rank:number;hash:string;deadline?:number;due?:number;spent:number;conversation?:string;claimed?:number
}
export type Position=ReturnType<typeof units>[number]
export const terminal=(state:string)=>['failed','completed','cancelled'].includes(state)
export const digest=(input:unknown)=>createHash('sha256').update(JSON.stringify(input,(_,v)=>
  v && typeof v==='object' && !Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v)).digest('hex')

// Uma única chave também para o executor em código. O nome identifica a chamada,
// a assinatura impede o reaproveitamento do resultado de uma chamada diferente.
export function checkReplay(entry:Entry,unit:FlowUnit,input:string){
  if(entry.kind!==unit.kind || entry.hash!==digest([unit,input]))throw Error('changed')
  return terminal(entry.state)?entry.result:undefined
}
export function journal(db:Db, now:()=>number){
  let stepBody:ReturnType<Db["prepare"]>|undefined
  let stepList:ReturnType<Db["prepare"]>|undefined
  let snapshot:ReturnType<Db["prepare"]>|undefined
  const get=(id:string):Run|undefined=>{
    const value=(snapshot??=db.prepare('SELECT snapshot FROM flow_runs WHERE id=?').pluck()).get(id)
    return value ? JSON.parse(String(value)) : undefined
  }
  function entries(id:string):Entry[]{
    return ((stepList??=db.prepare('SELECT body FROM flow_steps WHERE run=? ORDER BY step,rank').pluck()).all(id) as string[]).map(v=>JSON.parse(v))
  }
  function store(id:string,e:Entry){
    db.prepare(`INSERT INTO flow_steps(run,name,step,rank,task,body) VALUES(?,?,?,?,?,?)
      ON CONFLICT(run,name) DO UPDATE SET task=excluded.task,body=excluded.body`)
      .run(id,e.name,e.step,e.rank,e.task??null,JSON.stringify(e))
  }
  function open(id:string,pos:Position,input:string):Entry {
    const {name,unit,step,rank}=pos
    const row=(stepBody??=db.prepare('SELECT body FROM flow_steps WHERE run=? AND name=?').pluck()).get(id,name)
    if(row){
      const entry:Entry=JSON.parse(String(row))
      checkReplay(entry,unit,input)
      return entry
    }
    const e:Entry={name,step,at:get(id)?.calls?.[step-1]?.at,kind:unit.kind,rank,hash:digest([unit,input]),summary:clean(unit.text).slice(0,160),
      state:'ready',attempt:1,started:now(),spent:0}
    store(id,e)
    return e
  }
  function persist(r:Run,wake:number|null){
    const active=!terminal(r.state)
    r.updated=now()
    r.revision++
    if(!db.prepare(`UPDATE flow_runs SET snapshot=?,revision=?,active=?,task=?,wake=?,slot=?,pool=?
      WHERE id=? AND revision=?`).run(JSON.stringify(r),r.revision,+active,r.task,active?wake:null,
      +(active&&r.slot),r.yielded?null:r.plan.queue?.name??null,r.id,r.revision-1).changes)conflict()
  }
  function insert(r:Run){
    db.prepare(`INSERT INTO flow_runs(id,flow,owner,project,revision,active,task,snapshot,pin,wake,root,parent,pool,slots,capacity)
      VALUES(?,?,?,?,1,1,NULL,?,?,0,?,?,?,?,?)`).run(r.id,r.flow,r.owner,r.project,JSON.stringify(r),digest(r.plan),
        r.root,r.parent??null,r.plan.queue?.name??null,r.plan.queue?.limit??null,r.plan.concurrency??1)
  }
  function admit(r:Run){
    // As duas vagas são adquiridas juntas. Nunca reservar metade do necessário.
    const full=(key:'flow'|'pool',value:string,cap:number)=>{
      const column=key==='flow'?'capacity':'slots'
      return db.prepare(`SELECT count(*) >= min(?,coalesce(min(${column}),?)) FROM flow_runs
        WHERE ${key}=? AND slot=1 AND id<>?`).pluck().get(cap,cap,value,r.id)
    }
    // O pai só disputa a fila de novo quando não tem filho ativo.
    // Um início novo não passa à frente de um pai já pronto para voltar.
    if(r.plan.queue && !r.yielded && db.prepare(`SELECT 1 FROM flow_runs p
      WHERE p.slot=1 AND p.pool IS NULL AND p.slots IS NOT NULL
      AND json_extract(p.snapshot,'$.plan.queue.name')=?
      AND NOT EXISTS(SELECT 1 FROM flow_runs c WHERE c.parent=p.id AND c.active=1) LIMIT 1`)
      .get(r.plan.queue.name))return false
    if(!r.slot && full('flow',r.flow,r.plan.concurrency??1) ||
      (r.plan.queue && full('pool',r.plan.queue.name,r.plan.queue.limit)))return false
    delete r.yielded
    r.slot=true
    return true
  }
  function migrate(){
    db.exec(`
      CREATE TABLE IF NOT EXISTS flow_plans (
        id TEXT PRIMARY KEY, owner INTEGER NOT NULL, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, definition TEXT NOT NULL, enabled INTEGER NOT NULL, due INTEGER);
      CREATE INDEX IF NOT EXISTS flow_due ON flow_plans(due) WHERE due IS NOT NULL;
      CREATE TABLE IF NOT EXISTS flow_runs (
        id TEXT PRIMARY KEY, flow TEXT NOT NULL REFERENCES flow_plans(id) ON DELETE CASCADE,
        owner INTEGER NOT NULL, project INTEGER NOT NULL, revision INTEGER NOT NULL,
        active INTEGER NOT NULL, task INTEGER UNIQUE, snapshot TEXT NOT NULL,
        pin TEXT, wake INTEGER, root TEXT, parent TEXT, pool TEXT, slots INTEGER,
        capacity INTEGER DEFAULT 1, slot INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS flow_owner ON flow_runs(owner,project);
      CREATE TABLE IF NOT EXISTS flow_steps(
        run TEXT REFERENCES flow_runs(id) ON DELETE CASCADE,name TEXT NOT NULL,step INTEGER NOT NULL,rank INTEGER NOT NULL,
        task INTEGER UNIQUE,body TEXT NOT NULL,PRIMARY KEY(run,name), UNIQUE(run,step,rank));
      CREATE TABLE IF NOT EXISTS flow_effects(task INTEGER PRIMARY KEY,run TEXT NOT NULL,name TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS flow_effect_run ON flow_effects(run);
      CREATE TABLE IF NOT EXISTS flow_clock(id INTEGER PRIMARY KEY, stamp INTEGER, elapsed INTEGER, disabled INTEGER);
      CREATE TABLE IF NOT EXISTS flow_revisions(
        flow TEXT REFERENCES flow_plans(id) ON DELETE CASCADE,revision INTEGER,definition TEXT NOT NULL,
        PRIMARY KEY(flow,revision));
      INSERT OR IGNORE INTO flow_revisions SELECT id,revision,definition FROM flow_plans WHERE enabled=1;
      CREATE TRIGGER IF NOT EXISTS flow_publish AFTER INSERT ON flow_plans WHEN NEW.enabled=1 BEGIN
        INSERT INTO flow_revisions VALUES(NEW.id,NEW.revision,NEW.definition);
      END;
      CREATE TRIGGER IF NOT EXISTS flow_edit AFTER UPDATE OF revision ON flow_plans WHEN NEW.enabled=1 BEGIN
        INSERT INTO flow_revisions VALUES(NEW.id,NEW.revision,NEW.definition);
      END;
      CREATE TABLE IF NOT EXISTS flow_boot(id INTEGER PRIMARY KEY,boot TEXT,stamp INTEGER);
      DROP INDEX IF EXISTS flow_active;
    `)
    if(!db.prepare("SELECT 1 FROM pragma_table_info('flow_runs') WHERE name='pin'").get()){
      for(const col of ['pin TEXT','wake INTEGER','root TEXT','parent TEXT','pool TEXT','slots INTEGER','capacity INTEGER DEFAULT 1','slot INTEGER DEFAULT 0'])
        db.exec('ALTER TABLE flow_runs ADD COLUMN '+col)
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS flow_wake ON flow_runs(wake) WHERE active=1;
      CREATE INDEX IF NOT EXISTS flow_children ON flow_runs(parent);
      CREATE INDEX IF NOT EXISTS flow_tree ON flow_runs(root);
      CREATE INDEX IF NOT EXISTS flow_parallel ON flow_runs(flow) WHERE slot=1;
      CREATE INDEX IF NOT EXISTS flow_pool ON flow_runs(pool) WHERE slot=1;
      CREATE TRIGGER IF NOT EXISTS flow_end BEFORE DELETE ON flow_runs BEGIN
        UPDATE tasks SET status='failed',notify='none' WHERE status='queued' AND id IN (SELECT task FROM flow_effects WHERE run=OLD.id);
      END;
    `)
    // V1 guardava o resultado na tarefa e o caminho no histórico da execução.
    for(const raw of db.prepare('SELECT snapshot FROM flow_runs WHERE pin IS NULL').pluck().all() as string[]){
      const r:Run=JSON.parse(raw)
      r.root=r.id
      r.slot=!terminal(r.state) && r.state!=='paused'
      if(r.state==='paused')r.freeze=now()
      const path=units(r.plan)
      let input=''
      for(const pos of path){
        const history=r.history.filter(h=>h.step===pos.step)
        const outcome=history.find(h=>['approved','denied'].includes(h.event) || (h.task && ['completed','failed'].includes(h.event)))
        if(!outcome && (pos.step!==r.step || (!r.task && r.state!=='approval')))continue
        const e=open(r.id,pos,input)
        e.started=history[0]?.at??r.started
        const task=outcome?.task??(!outcome?r.task:null)
        if(task){
          e.task=task
          db.prepare('INSERT OR IGNORE INTO flow_effects VALUES(?,?,?)').run(task,r.id,e.name)
        }
        if(outcome){
          e.state=['approved','completed'].includes(outcome.event)?'completed':'failed'
          e.finished=outcome.at
          if(task){
            const previous=db.prepare('SELECT result,spent_tokens FROM tasks WHERE id=?').get(task) as {result?:string;spent_tokens?:number}|undefined
            input=clean(previous?.result??'')
            e.spent=previous?.spent_tokens??0
          }
          e.result=input
        }else e.state=terminal(r.state)?'cancelled':task?'waiting':'approval'
        store(r.id,e)
      }
      db.prepare('UPDATE flow_runs SET root=id,pin=?,wake=0,slot=?,snapshot=? WHERE id=?')
        .run(digest(r.plan),+r.slot,JSON.stringify(r),r.id)
    }
  }
  db.transaction(migrate).immediate()
  return {get,open,entries,store,persist,insert,admit}
}

// No Linux, uptime inclui suspensão e sobrevive à troca do processo.
export function flowClock(db:Db,wall:()=>number,source:(()=>number)|undefined,enabled:()=>boolean){
  const monotonic=source??(()=>uptime()*1000)
  let boot=''
  try{boot=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()}catch{/* sem identidade persistente */}
  const priorBoot=db.prepare('SELECT * FROM flow_boot WHERE id=1').get() as {boot:string;stamp:number}|undefined
  const prior=db.prepare('SELECT * FROM flow_clock WHERE id=1').get() as {stamp:number;elapsed:number;disabled:number}|undefined
  let off=!enabled()
  let last=monotonic()
  const gap=priorBoot && boot && priorBoot.boot===boot?last-priorBoot.stamp:wall()-(prior?.stamp??wall())
  let value=prior?prior.elapsed+(prior.disabled||off?0:Math.max(0,gap)):wall()
  function time(){
    const next=monotonic()
    if(!off)value+=Math.max(0,next-last)
    last=next
    return Math.floor(value)
  }
  function checkpoint(){
    const elapsed=time()
    off=!enabled()
    const stamp=wall()
    db.transaction(()=>{
      db.prepare('INSERT OR REPLACE INTO flow_clock VALUES(1,?,?,?)').run(stamp,elapsed,+off)
      db.prepare('INSERT OR REPLACE INTO flow_boot VALUES(1,?,?)').run(boot,last)
    })()
  }
  checkpoint()
  return {time,checkpoint,previousWall:prior?.stamp}
}
