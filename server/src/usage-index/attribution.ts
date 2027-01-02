import type { Db } from '../db.js'
import { ensureAttemptTables, ensureSplits, readSplits, partsFor, type Attempt } from './attempt-parts.js'
import { ensurePortions, type Portion } from './portion-store.js'
export { portionWriter } from './portion-store.js'
import type { UsagePart, TabConsumption } from '../../../shared/usage-tabs.js'
import type { Catalog } from './prices.js'
import { createPricing, emptyCoverage, addCoverage } from './pricing.js'
import { migrated } from '../tabs/store.js'

const exists=(db:Db,name:string)=>!!db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name)

// Medidas adicionais, no mesmo commit e depois do mesmo dedupe que C4a.
// A identidade nativa é interna. O relatório nunca expõe conversa, arquivo,
// credenciais ou identificador de conta.
export function ensureAttribution(db:Db) {
  ensurePortions(db)
  if(!migrated(db) && !exists(db,'usage_side_owner')) return
  ensureSplits(db)
  db.exec(`CREATE TABLE IF NOT EXISTS usage_side_owner(engine TEXT,native TEXT,tab TEXT,
      PRIMARY KEY(engine,native,tab)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS usage_side_deleted BEFORE DELETE ON side_threads
      WHEN OLD.thread_id IS NOT NULL AND OLD.tab_id IS NOT NULL BEGIN
        INSERT OR IGNORE INTO usage_side_owner VALUES(OLD.engine,OLD.thread_id,OLD.tab_id);
      END;`)
}

// O vínculo da tarefa é substituível. Congelar a tentativa no início do
// turno e ligá-la apenas a IDs declarados pela CLI, nunca por proximidade de horário.
export function attemptWriter(db:Db) {
  if(!migrated(db) || process.env.CLAUDINEI_TAB_COST==='0') return
  ensureAttemptTables(db)
  const tracked=new Set<number>()
  const save=db.prepare(`INSERT OR IGNORE INTO usage_anchors
    SELECT a.turn,coalesce(u.conversation_id,t.engine_session_id,u.born_session_id),?
    FROM usage_attempts a JOIN undo_turns u ON u.id=a.turn JOIN terminal_tabs t ON t.tab_id=a.tab
    WHERE a.turn=? AND t.local_id=u.local_id`)
  return {
    start(turn:number){
      if(!exists(db,'task_execution_links')) return
      const inserted=db.prepare(`INSERT OR IGNORE INTO usage_attempts
        SELECT u.id,l.tabId,l.engine,l.task,coalesce(k.root_task_id,k.id),l.attempt
        FROM undo_turns u JOIN terminal_tabs t ON u.tab_id=t.tab_id AND t.local_id=u.local_id
        JOIN task_execution_links l ON l.localId=t.local_id AND l.generation=t.generation
          AND l.engine=t.engine AND l.project=t.project_id AND l.tabId=t.tab_id
        JOIN tasks k ON k.id=l.task AND k.status='in_progress' AND k.to_tab_id=t.tab_id
        WHERE u.id=? GROUP BY u.id HAVING count(*)=1`).run(turn)
      if(inserted.changes){
        tracked.add(turn)
        if(tracked.size>4096) tracked.delete(tracked.values().next().value!)
      }
    },
    anchor(turn:number,id:string){ if(tracked.has(turn) && id && id.length<=200) save.run(id,turn) },
  }
}

type Counts=TabConsumption['totals']
type Identity={tabId:string|null;name?:string;project?:string;engine?:string;removed?:boolean}
const zero=():Counts=>({input:0,output:0,cacheRead:0,cacheWrite:0,reasoning:0,spent:0})
const fields=Object.keys(zero()) as (keyof Counts)[]

export function portions(db:Db,start:string,all:Counts,catalog:Catalog,totalUsd:number,totalCoverage:TabConsumption['coverage'],end='9999') {
  const result=new Map<string|null,TabConsumption>()
  const parts=new Map<string,UsagePart>()
  const remaining={...all}
  const {knownUsd,estimatedUsd,knownTokens,estimatedTokens,unpricedTokens,zeroTokens,incompleteCounters,rateIds}=totalCoverage
  const balance={...emptyCoverage(),knownUsd,estimatedUsd,knownTokens,estimatedTokens,unpricedTokens,zeroTokens,incompleteCounters,rateIds}
  const pricing=createPricing(catalog,false)
  let left=totalUsd
  function merge(identity:Identity,kind:UsagePart['kind'],counts:Counts,usd:number,coverage:typeof balance,job?:Attempt){
    const key=identity.tabId
    let tab=result.get(key)
    if(!tab){
      tab={...identity,parts:[],totals:zero(),usd:0,coverage:emptyCoverage()}
      result.set(key,tab)
    }
    for(const field of fields)tab.totals[field]+=counts[field]
    tab.usd+=usd
    addCoverage(tab.coverage,coverage)
    const id=job ? JSON.stringify([key,kind,job.task,job.attempt]) : key+'/'+kind
    let part=parts.get(id)
    if(!part){
      part={kind,...job,spent:0,usd:0,unpriced:0}
      parts.set(id,part)
      tab.parts.push(part)
    }
    part.spent+=counts.spent
    part.usd+=usd
    part.unpriced+=coverage.unpricedTokens
  }

  // A geração antiga pode usar os mesmos inteiros de arquivo da geração
  // ainda em construção. Só publicar os vínculos junto da vista nova.
  if(exists(db,'usage_side_owner') && exists(db,'terminal_tabs') && !exists(db,'usage_v2_pending')){
    const owners=new Map<string,{identity:Identity;side:boolean}|null>()
    const index=(engine:string,native:string)=>engine+'\0'+native
    for(const r of db.prepare(`WITH refs(engine,native,tab,side) AS (
      SELECT engine,thread_id,tab_id,0 FROM project_threads_v2
      UNION ALL SELECT engine,claude_session_id,tab_id,0 FROM sessions
      UNION ALL SELECT engine,thread_id,tab_id,1 FROM side_threads
      UNION ALL SELECT engine,native,tab,1 FROM usage_side_owner)
      SELECT r.engine,r.native,r.tab,r.side,t.name,t.state,p.name AS project
      FROM refs r JOIN terminal_tabs t ON t.tab_id=r.tab AND t.engine=r.engine
      JOIN projects p ON p.id=t.project_id WHERE r.native IS NOT NULL`).iterate() as Iterable<{
        engine:string;native:string;tab:string;side:number;name:string;state:string;project:string}>){
      const key=index(r.engine,r.native)
      const prev=owners.get(key)
      const side=!!r.side
      if(prev===null || (prev && (prev.identity.tabId!==r.tab || prev.side!==side))) owners.set(key,null)
      else owners.set(key,{identity:{tabId:r.tab,engine:r.engine,name:r.name,project:r.project,removed:r.state==='removed'},side})
    }
    const races=new Set<string>()
    if(exists(db,'races')){
      for(const r of db.prepare(`SELECT j.value->>'engine' AS engine,j.value->>'sessionId' AS native
        FROM races,json_each(races.data,'$.lanes') j WHERE json_valid(races.data) AND j.value->>'sessionId' IS NOT NULL`).iterate() as Iterable<{engine:string;native:string}>)
        races.add(index(r.engine,r.native))
    }
    const splits=readSplits(db,start)
    const rows=db.prepare(`SELECT id,first_anchor,file,engine,native,model,hour,kind,flags,0 AS cold,input,output,read AS cacheRead,
      short AS write5m,long AS write1h,extra AS writeUnknown,reasoning FROM usage_portions INDEXED BY portions_hour WHERE hour BETWEEN ? AND ?`).iterate(start,end) as IterableIterator<Portion>
    // Só as conversas com tentativa exigem recompor a ordem das âncoras
    // entre faixas, modelos e origens da mesma hora e do mesmo arquivo.
    let next=rows.next()
    while(!next.done) {
      const group=next.value
      next=rows.next()
      const key=index(group.engine,group.native)
      const race=races.has(key)
      const owner=owners.get(key)
      if(!race && !owner) continue
      const identity=race?{tabId:null}:owner!.identity
      if(identity.tabId && splits.size) {
        const groups=[group]
        while(!next.done && next.value.hour===group.hour && next.value.file===group.file &&
              next.value.engine===group.engine && next.value.native===group.native) {
          groups.push(next.value)
          next=rows.next()
        }
        if(groups.length===1 && !splits.has(group.id)) consume(group)
        else for(const item of partsFor(groups,splits,identity.tabId)) consume(item.row,item.job)
      } else consume(group)
      function consume(r:Portion, job?:Attempt) {
        const {input,output,cacheRead,reasoning}=r
        const cacheWrite=r.write5m+r.write1h+r.writeUnknown
        const counts={input,output,cacheRead,reasoning,cacheWrite,spent:input+output+cacheWrite}
        const {dollars,coverage}=pricing.charge(r,Date.parse(r.hour+':00:00Z'))
        const kind=race?'race':owner?.side?'side':job?'task':r.kind==='auxiliary'?'auxiliary':r.kind==='task'?'unknown':'conversation'
        merge(identity,kind,counts,dollars.total,coverage,job)
        for(const field of fields)remaining[field]-=counts[field]
        left-=dollars.total
        for(const k of ['knownUsd','estimatedUsd','knownTokens','estimatedTokens','unpricedTokens','zeroTokens'] as const)
          balance[k]=Math.max(0,balance[k]-coverage[k])
      }
    }
  }
  if(fields.some(f=>remaining[f]<0) || left < -1e-7){
    // Uma base incompatível não pode gerar um saldo negativo.
    result.clear()
    parts.clear()
    merge({tabId:null},'unknown',all,totalUsd,totalCoverage)
  }else if(fields.some(f=>remaining[f]>0))merge({tabId:null},'unknown',remaining,Math.max(0,left),balance)
  return [...result.values()].sort((a,b)=>b.totals.spent-a.totals.spent)
}
