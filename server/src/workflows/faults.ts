import type {Db} from '../db.js'
import type {Scope} from './journal.js'

// Falhas internas ficam fora da transação do item. Nunca persistir a exceção
// (pode conter conteúdo de uma tarefa). A consulta exclui adiados antes do LIMIT.
export function scanGuard(db:Db,now:()=>number){
  db.exec(`CREATE TABLE IF NOT EXISTS flow_faults(
    kind TEXT,item TEXT,owner INTEGER,project INTEGER,attempts INTEGER,due INTEGER,PRIMARY KEY(kind,item));
    CREATE TEMP TRIGGER IF NOT EXISTS fault_added AFTER INSERT ON flow_faults BEGIN UPDATE flow_marks SET catalog=catalog+1; END;
    CREATE TEMP TRIGGER IF NOT EXISTS fault_removed AFTER DELETE ON flow_faults BEGIN UPDATE flow_marks SET catalog=catalog+1; END;`)
  const pending=new Set(db.prepare("SELECT kind||':'||item FROM flow_faults").pluck().all())
  function guard(kind:string,item:string,scope:Scope|(()=>Scope),work:()=>void){
    const key=kind+':'+item
    try{
      work()
      if(pending.has(key)){
        db.prepare('DELETE FROM flow_faults WHERE kind=? AND item=?').run(kind,item)
        pending.delete(key)
      }
    }catch{
      const {owner,project}=typeof scope==='function'?scope():scope
      db.prepare(`INSERT INTO flow_faults VALUES(?,?,?,?,1,?+30000)
        ON CONFLICT(kind,item) DO UPDATE SET attempts=attempts+1,due=?+30000*(1<<min(attempts,7))`)
        .run(kind,item,owner,project,now(),now())
      pending.add(key)
    }
  }
  return {guard}
}
