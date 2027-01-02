import { recordReported } from '../usage-index/reported.js'
import type { Db } from '../db.js'
import type { ClaudeEvent } from './events.js'

// O total da CLI sobrevive até à troca de processo e à compactação.
// Resolver antes de distribuir o evento: Race, tarefas e desfazer recebem
// exatamente o mesmo incremento. Nunca inferir o saldo de outra conversa.
export function turnCost(db?: Db, resuming=false) {
  let session='', last:number|undefined
  return (event:Extract<ClaudeEvent,{kind:'result'}>, current?:string)=>{
    const raw=event.raw as {total_cost_usd?:number; session_id?:string}
    const total=raw?.total_cost_usd
    if(typeof total!=='number'||!Number.isFinite(total)||total<0)return
    const id=raw.session_id || current || ''
    if(session!==id){session=id;last=undefined}
    if(last===undefined && db && id)
      last=db.prepare('SELECT total FROM claude_cost_meter WHERE session=?').pluck().get(id) as number|undefined
    if(last===undefined && resuming){
      event.costUsd=0
      event.costUnknown=true
    } else event.costUsd=last===undefined || total<last ? total : total-last
    if(db && id){
      try {
        db.transaction(()=>{
          db.prepare('INSERT OR REPLACE INTO claude_cost_meter VALUES(?,?)').run(id,total)
          if(event.costUsd>0)recordReported(db,'claude',{source:'engine',unit:'USD',value:event.costUsd})
        })()
      } catch { event.costUnknown=true }
    }
    last=total
  }
}

// Sem o fluxo completo não há como deduzir se houve uma compactação,
// um turno no terminal ou um reinício entre dois marcos antigos.
export function migrateTurnCosts(db:Db){
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='claude_cost_meter'").get())return
  db.transaction(()=>{
    db.exec('CREATE TABLE IF NOT EXISTS claude_cost_meter(session TEXT PRIMARY KEY,total REAL NOT NULL) WITHOUT ROWID')
    for(const [table,engine] of [['tasks','to_engine'],['undo_turns','engine']]){
      db.exec(`UPDATE ${table} SET usage_json=json_remove(json_set(usage_json,
          '$.legacyCumulativeUsd',json_extract(usage_json,'$.costUsd'),'$.costUnknown',json('true')),'$.costUsd')
        WHERE ${engine}='claude' AND json_valid(usage_json) AND json_extract(usage_json,'$.costUsd') IS NOT NULL`)
    }
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='races'").get())return
    const update=db.prepare('UPDATE races SET data=? WHERE id=?')
    for(const row of db.prepare('SELECT id,data FROM races WHERE json_valid(data)').all() as {id:string;data:string}[]){
      const race=JSON.parse(row.data)
      let changed=false
      for(const lane of race.lanes??[]){
        if(lane.engine!=='claude'||!lane.costUsd||lane.results===1)continue
        let last=0,total=0,known=true
        lane.legacyCumulativeUsd=lane.costUsd
        for(const t of lane.turns??[]){
          const amount=t.costUsd
          if(!amount || t.results!==1 || t.partialCost)known=false
          if(!known){t.legacyCumulativeUsd=amount;delete t.costUsd;t.partialCost=true;continue}
          t.costUsd=amount>=last?amount-last:amount
          if(t.mode!=='test')total+=t.costUsd
          last=amount
        }
        lane.costUsd=total||undefined
        if(!known||!total)lane.partialCost=true
        changed=true
      }
      if(changed)update.run(JSON.stringify(race),row.id)
    }
  }).immediate()
}
