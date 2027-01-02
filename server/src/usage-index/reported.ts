import {gap} from './quality.js'
import type { Db } from '../db.js'
import type { EngineCharge, ReportedCharge } from '../../../shared/usage-pricing.js'

const revisions = new WeakMap<Db,number>()
export const reportedRevision=(db:Db)=>revisions.get(db)??0

export function ensureReported(db:Db){
  db.exec(`CREATE TABLE IF NOT EXISTS usage_reported (
    hour TEXT, engine TEXT, source TEXT, unit TEXT, value REAL NOT NULL,
    PRIMARY KEY(hour,engine,source,unit)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS usage_activity(hour TEXT,engine TEXT,project INTEGER,tab TEXT,PRIMARY KEY(hour,engine,project,tab)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS usage_charge_place(hour TEXT,engine TEXT,project INTEGER,tab TEXT,source TEXT,unit TEXT,
      value REAL NOT NULL,PRIMARY KEY(hour,engine,project,tab,source,unit)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS usage_native_reported(file INTEGER,hour TEXT,engine TEXT,value REAL,
      PRIMARY KEY(file,hour,engine)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS usage_native_hour ON usage_native_reported(hour,engine);`)
}

export function recordReported(db:Db,engine:string,charge:ReportedCharge,at=new Date(),place?:{project:number;tab?:string|null}){
  if(!Number.isFinite(charge.value)||charge.value<0||!/^(?:[A-Z]{3}|credits|requests)$/.test(charge.unit))return
  db.prepare(`INSERT INTO usage_reported VALUES(?,?,?,?,?)
    ON CONFLICT(hour,engine,source,unit) DO UPDATE SET value=value+excluded.value`)
    .run(at.toISOString().slice(0,13),engine,charge.source,charge.unit,charge.value)
  if(place)db.prepare(`INSERT INTO usage_charge_place VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(hour,engine,project,tab,source,unit) DO UPDATE SET value=value+excluded.value`)
    .run(at.toISOString().slice(0,13),engine,place.project,place.tab??'',charge.source,charge.unit,charge.value)
  revisions.set(db,reportedRevision(db)+1)
}

export function recordActivity(db:Db,engine:string,project:number,tab?:string|null,at=new Date()){
  if(db.prepare('INSERT OR IGNORE INTO usage_activity VALUES(?,?,?,?)')
    .run(at.toISOString().slice(0,13),engine,project,tab??'').changes)revisions.set(db,reportedRevision(db)+1)
}
export function activitySince(db:Db,start:string,end:string){
  const live=db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_activity'").get()
  const turns=db.prepare("SELECT 1 FROM sqlite_master WHERE name='undo_turns'").get()
  const tasks=db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='to_engine'").get()
  return db.prepare(`SELECT hour,engine,NULL AS project,1 AS observed FROM usage_reported WHERE hour BETWEEN @start AND @end
    ${live?'UNION SELECT hour,engine,project,1 FROM usage_activity WHERE hour BETWEEN @start AND @end':''}
    ${turns?`UNION SELECT strftime('%Y-%m-%dT%H',started_at),engine,project_id,0 FROM undo_turns
      WHERE started_at>=datetime(@start||':00:00') AND started_at<datetime(@end||':00:00','+1 hour')`:''}
    ${tasks?`UNION SELECT strftime('%Y-%m-%dT%H',updated_at),to_engine,to_project_id,0 FROM tasks
      WHERE updated_at>=datetime(@start||':00:00') AND updated_at<datetime(@end||':00:00','+1 hour')
        AND to_engine IS NOT NULL AND status IN ('completed','failed','in_progress')`:''}`)
    .all({start,end}) as {hour:string;engine:string;project:number|null;observed:number}[]
}
export function chargeHours(db:Db,hour:string,end:string){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_native_reported'").get())
    return db.prepare('SELECT * FROM usage_reported WHERE hour BETWEEN ? AND ? ORDER BY engine,source,unit,hour')
      .all(hour,end) as (EngineCharge&{hour:string})[]
  // Preferir a cobrança nativa se a mesma hora também foi observada ao vivo.
  return db.prepare(`WITH native AS (
      SELECT hour,engine,'engine' source,'USD' unit,sum(value) value FROM usage_native_reported
        WHERE hour BETWEEN @hour AND @end GROUP BY hour,engine
    ), combined AS (
      SELECT * FROM native UNION ALL SELECT * FROM usage_reported r
      WHERE hour BETWEEN @hour AND @end AND NOT EXISTS(
        SELECT 1 FROM native n WHERE n.hour=r.hour AND n.engine=r.engine AND n.source=r.source AND n.unit=r.unit)
    ) SELECT * FROM combined ORDER BY engine,source,unit,hour`).all({hour,end}) as (EngineCharge&{hour:string})[]
}
export function reportedSince(db:Db,hour:string,end='9999',hours=chargeHours(db,hour,end)){
  const grouped=new Map<string,EngineCharge>()
  for(const {engine,source,unit,value} of hours){
    const key=JSON.stringify([engine,source,unit])
    const prev=grouped.get(key)
    if(prev)prev.value+=value
    else grouped.set(key,{engine,source,unit,value})
  }
  return grouped.size?{reported:[...grouped.values()]}:{}
}

// Contadores antigos do F1 não dizem a aba nem o modelo. A hora do último
// sinal é uma aproximação. Só cobrem dias UTC sem histórico nativo do motor.
export function dailyFallback(db:Db,start:string,end:string){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='engine_usage_daily'").get())return []
  const daily=db.prepare(`SELECT engine,day,input,output,cached_input,reasoning,total,
    coalesce(strftime('%Y-%m-%dT%H',updated_at),day||'T12') AS hour
    FROM engine_usage_daily d WHERE engine IN ('kimi','opencode') AND hour BETWEEN ? AND ?
      AND (input>0 OR output>0 OR cached_input>0 OR reasoning>0)
      AND NOT EXISTS(SELECT 1 FROM usage_live_hourly h WHERE h.hour>=d.day AND h.hour<date(d.day,'+1 day') AND h.engine=d.engine)
  `).all(start,end) as {engine:string;hour:string;input:number;output:number;cached_input:number;reasoning:number;total:number}[]
  return daily.map(r=>{
    const op=r.engine==='opencode'
    const write=op?Math.max(0,r.total-r.input-r.output-r.cached_input-r.reasoning):0
    return {engine:r.engine,hour:r.hour,model:'unknown',cwd:'',kind:'unknown' as const,cold:0,
      input:r.input,output:r.output+(op?r.reasoning:0),cacheRead:r.cached_input,reasoning:r.reasoning,
      cacheWrite:write,writeUnknown:write,write5m:0,write1h:0,flags:gap.estimated|gap.cacheWrite|(op?0:gap.input|gap.reasoning)}
  })
}
