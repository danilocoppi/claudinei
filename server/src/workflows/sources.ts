import type {Db} from '../db.js'
import type {SessionManager} from '../claude/manager.js'
import {digest} from './journal.js'

// Um registro pequeno na mesma transação da mudança. Os gatilhos são
// temporários para não impor a uma versão anterior o esquema novo.
export function sources(db:Db,enabled:()=>boolean,sessions?:SessionManager['list']){
  db.function('workflow_enabled',()=>+enabled())
  db.exec(`CREATE TABLE IF NOT EXISTS flow_inbox(
    id INTEGER PRIMARY KEY AUTOINCREMENT, watcher TEXT REFERENCES flow_triggers(id) ON DELETE CASCADE,
    engine TEXT, result TEXT, source TEXT, task INTEGER, cause TEXT, at INTEGER)`)
  function capture(table:string,name:string,cols:string,condition:string,type:string,engine:string,result:string,
                   source:string,task='NULL',cause='NULL',project='NEW.project_id'){
    const has=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
    if(!has)return
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS capture_${name} AFTER UPDATE OF ${cols} ON ${table}
      WHEN (${condition}) AND workflow_enabled() BEGIN
      INSERT INTO flow_inbox(watcher,engine,result,source,task,cause,at)
        SELECT id,${engine},${result},${source},${task},${cause},unixepoch('subsec')*1000 FROM flow_triggers
        WHERE active=1 AND type=(${type}) AND target=${project};
      END`)
  }
  capture('tasks','task','status',"NEW.status IN ('completed','failed') AND NEW.status<>OLD.status",
    "'task.'||NEW.status",'coalesce(NEW.to_engine,NEW.requested_engine)','NEW.status','NEW.id','NEW.root_task_id','NULL','NEW.to_project_id')
  capture('flow_runs','flow','active','NEW.active=0 AND OLD.active=1',"'flow.finished'",'NULL',
    "json_extract(NEW.snapshot,'$.state')",'NEW.id','NULL','NEW.id','NEW.project')
  capture('races','race','status',"OLD.status IN ('preparing','running') AND NEW.status NOT IN ('preparing','running')",
    "'race.finished'",'NULL','NEW.status','NEW.id')
  for(const table of ['terminal_state','terminal_state_v2']){
    // A aba padrão espelha a tabela antiga na v2. Só extras nascem na v2.
    const extra=table==='terminal_state_v2'?" AND EXISTS(SELECT 1 FROM terminal_tabs WHERE tab_id=NEW.tab_id AND is_default=0)":''
    capture(table,table,'limit_hit_at','(OLD.limit_hit_at IS NULL)<>(NEW.limit_hit_at IS NULL)'+extra,
      "CASE WHEN NEW.limit_hit_at IS NULL THEN 'limit.released' ELSE 'limit.hit' END",
      'NEW.engine',"CASE WHEN NEW.limit_hit_at IS NULL THEN 'released' ELSE 'hit' END",
      table==='terminal_state'?'NEW.engine':'NEW.tab_id',
      "(SELECT root_task_id FROM tasks WHERE to_project_id=NEW.project_id AND to_engine=NEW.engine AND status='in_progress' ORDER BY id DESC LIMIT 1)")
  }
  const prior=new Set<string>()
  return ()=>{
    if(!sessions||!db.prepare("SELECT 1 FROM flow_triggers WHERE type='terminal.waiting' AND active=1 LIMIT 1").get())return
    const seen=new Set<string>()
    for(const s of sessions()){
      for(const q of [s.pendingQuestion,...s.pendingPermissions??[]]){
        if(!q)continue
        const id=digest([s.localId,q.toolUseId])
        seen.add(id)
        if(prior.has(id))continue
        db.prepare(`INSERT INTO flow_inbox(watcher,engine,result,source,task,at)
          SELECT id,?,?,?,(SELECT root_task_id FROM tasks WHERE to_project_id=? AND to_engine=? AND status='in_progress'
          AND (to_tab_id IS NULL OR to_tab_id=?) ORDER BY id DESC LIMIT 1),unixepoch('subsec')*1000
          FROM flow_triggers WHERE active=1 AND type='terminal.waiting' AND target=?`)
          .run(s.engine,q===s.pendingQuestion?'question':'permission',id,s.projectId,s.engine,s.tabId??null,s.projectId)
      }
    }
    prior.clear()
    for(const id of seen)prior.add(id)
  }
}
