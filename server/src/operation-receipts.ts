import type {Db} from './db.js'
import {createHash} from 'node:crypto'

export type Outcome='accepted'|'confirmed'|'uncertain'|'rejected'
export type Receipt={operationId:string;state:Outcome;reason?:string}
export const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Comando síncrono e desfecho consultável. Uma falha depois do início
 * do efeito externo não autoriza repeti-lo. A janela de consulta da tela
 * é de segundos. Ao lotar, recusar novas operações antes do efeito. */
type Options={max?:number;ttl?:number}
type Run=(owner:string,id:string,command:unknown,effect?:(receipt:Receipt)=>void)=>Receipt
export function operationReceipts(options:Options & {db:Db}):ReturnType<typeof persistent>
export function operationReceipts(options?:Options):Run
export function operationReceipts({db,max=db?65536:4096,ttl=db?31*86400000:3600000}:Options & {db?:Db}={}){
  if(db) return persistent(db,max,ttl)
  const records=new Map<string,{signature:string;receipt:Receipt;expires:number}>()
  return function run(owner:string,operationId:string,command:unknown,
    effect?:(receipt:Receipt)=>void):Receipt {
    const now=Date.now()
    for(const [id,r] of records){
      if(r.expires>now) break
      records.delete(id)
    }
    const key=JSON.stringify([owner,operationId])
    const signature=fingerprint(command)
    const prior=records.get(key)
    if(prior && (!effect || signature===prior.signature)) return prior.receipt
    const receipt:Receipt={operationId,state:'rejected'}
    if(prior || !effect) return {...receipt,reason:prior?'conflict':'unknown'}
    if(records.size>=max) return {...receipt,reason:'busy'}
    records.set(key,{signature,receipt,expires:now+ttl})
    try {effect(receipt)}
    catch {if(receipt.state==='accepted') receipt.state='uncertain'}
    return receipt
  }
}

export type Operation = { owner:string; operationId:string; command:unknown; protectUntil?:number }
type RecordRow = {owner:string; id:string; signature:string; state:Outcome; expires:number; queue_id:number|null; content:string|null}
type Entry = {id:number;text:string}
const initialized=new WeakSet<Db>()

// Uma retirada é a fronteira de incerteza:
// a exclusão e a mudança do recibo são o mesmo commit SQLite.
function persistent(db:Db,max:number,ttl:number){
  if(!initialized.has(db)){
    // Progresso desta conexão, sem texto. Um reinício perde a observação
    // da escrita, nunca a retirada durável (incerta até a confirmação).
    db.exec(`CREATE TEMP TABLE guidance_progress(
      id TEXT PRIMARY KEY, phase TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operation_receipts(
      id TEXT PRIMARY KEY,owner TEXT NOT NULL,signature TEXT NOT NULL,state TEXT NOT NULL,
      expires INTEGER NOT NULL, queue_id INTEGER UNIQUE, content TEXT);
      CREATE TEMP TRIGGER forget_progress AFTER DELETE ON main.operation_receipts BEGIN
        DELETE FROM guidance_progress WHERE id=old.id;
      END;
      CREATE TEMP TRIGGER reset_progress AFTER UPDATE OF state ON main.operation_receipts BEGIN
        DELETE FROM guidance_progress WHERE id=old.id;
      END;
      CREATE TABLE IF NOT EXISTS queued_guidance(
        item INTEGER PRIMARY KEY,
        link TEXT NOT NULL, reason TEXT);
      CREATE INDEX IF NOT EXISTS operation_expiry ON operation_receipts(expires);
      CREATE TRIGGER IF NOT EXISTS operation_taken AFTER DELETE ON operator_queue BEGIN
        UPDATE operation_receipts SET state='uncertain' WHERE queue_id=old.id AND state='accepted';
      END;`)
    // A ligação de auditoria sobrevive à retirada. Só a fila ativa tem
    // posição. A chave dos retidos vem do AUTOINCREMENT da fila.
    db.transaction(()=>{
      if(db.prepare("PRAGMA foreign_key_list(queued_guidance)").get()){
        db.exec(`ALTER TABLE queued_guidance RENAME TO guidance_legacy;
          CREATE TABLE queued_guidance(item INTEGER PRIMARY KEY,link TEXT NOT NULL,reason TEXT);
          INSERT INTO queued_guidance SELECT item,link,reason FROM guidance_legacy;
          DROP TABLE guidance_legacy;`)
      }
      const hasTabs=db.prepare("SELECT 1 FROM pragma_table_info('operator_queue') WHERE name='tab_id'").get()
      db.exec(`CREATE TABLE IF NOT EXISTS held_guidance(
        id INTEGER PRIMARY KEY,project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        engine TEXT NOT NULL,tab_id TEXT,text TEXT NOT NULL,created_at TEXT NOT NULL,via TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS held_terminal ON held_guidance(project_id,engine,tab_id);
        CREATE TRIGGER IF NOT EXISTS guidance_taken AFTER DELETE ON operator_queue BEGIN
          DELETE FROM queued_guidance WHERE item=old.id AND reason IS NULL;
        END;
        CREATE TRIGGER IF NOT EXISTS guidance_removed AFTER DELETE ON held_guidance BEGIN
          DELETE FROM queued_guidance WHERE item=old.id;
        END;
        DROP TRIGGER IF EXISTS guidance_retained;
        CREATE TRIGGER guidance_retained AFTER UPDATE OF reason ON queued_guidance
          WHEN new.reason IS NOT NULL BEGIN
          INSERT INTO held_guidance SELECT id,project_id,engine,${hasTabs?'tab_id':'NULL'},text,created_at,via
            FROM operator_queue WHERE id=new.item;
          DELETE FROM operator_queue WHERE id=new.item;
        END;
        UPDATE queued_guidance SET reason=COALESCE(reason,'uncertain')
          WHERE item IN (SELECT id FROM operator_queue) AND
            (reason IS NOT NULL OR item NOT IN (SELECT queue_id FROM operation_receipts WHERE queue_id IS NOT NULL AND state='accepted'));
      `)
      // Eliminar só a pausa automática dos terminais que ficaram vazios.
      const scope=hasTabs?' AND q.tab_id=h.tab_id':''
      const empty=`NOT EXISTS(SELECT 1 FROM operator_queue q WHERE q.project_id=h.project_id AND q.engine=h.engine${scope})`
      const main=hasTabs?' AND h.tab_id IN (SELECT tab_id FROM terminal_tabs WHERE is_default=1)':''
      db.exec(`UPDATE operator_queue_state SET paused=0,pause_reason=NULL WHERE paused=1 AND pause_reason!='manual'
        AND (project_id,engine) IN (SELECT h.project_id,h.engine FROM held_guidance h WHERE ${empty}${main})`)
      if(hasTabs)db.exec(`UPDATE operator_queue_state_v2 SET paused=0,pause_reason=NULL WHERE paused=1 AND pause_reason!='manual'
        AND tab_id IN (SELECT h.tab_id FROM held_guidance h WHERE ${empty})`)
    })()
    initialized.add(db)
  }
  const byId=db.prepare('SELECT * FROM operation_receipts WHERE id=?')
  const byItem=db.prepare('SELECT * FROM operation_receipts WHERE queue_id=?')
  const phase=db.prepare('SELECT phase FROM guidance_progress WHERE id=?').pluck()
  const progress=db.prepare('INSERT OR REPLACE INTO guidance_progress SELECT id,? FROM operation_receipts WHERE id=?')
  const update=db.prepare("UPDATE operation_receipts SET state=? WHERE id=? AND state IN ('accepted','uncertain')")
  const reject=(operationId:string,reason:string):Receipt=>({operationId,state:'rejected',reason})
  const prune=db.transaction(()=>{
    const now=Date.now()
    db.prepare("UPDATE queued_guidance SET reason='changed' WHERE reason IS NULL AND item IN (SELECT queue_id FROM operation_receipts WHERE expires<=?)").run(now)
    db.prepare("DELETE FROM operator_queue WHERE id NOT IN (SELECT item FROM queued_guidance) AND id IN (SELECT queue_id FROM operation_receipts WHERE expires<=? AND state='accepted')").run(now)
    db.prepare('DELETE FROM operation_receipts WHERE expires<=?').run(now)
  })
  function lookup(owner:string,id:string,command?:unknown):Receipt|undefined {
    const row=byId.get(id) as RecordRow|undefined
    if(!row) return
    if(row.expires<=Date.now()){prune();return}
    if(row.owner!==fingerprint(owner) || command!==undefined && row.signature!==fingerprint(command))
      return reject(id,command===undefined?'unknown':'conflict')
    return {operationId:id,state:row.state,...(row.content==='edited' && {reason:'edited'})}
  }
  const reserve=db.transaction((owner:string,id:string,command:unknown,enqueue?:()=>Entry):Receipt=>{
    prune()
    const prior=lookup(owner,id,command)
    if(prior) return prior
    const count=(db.prepare('SELECT count(*) AS n FROM operation_receipts').get() as {n:number}).n
    if (count>=max) {
      const freed=db.prepare(`DELETE FROM operation_receipts WHERE rowid IN
        (SELECT rowid FROM operation_receipts WHERE state IN ('confirmed','rejected')
          AND (content IS NULL OR content NOT LIKE 'until:%' OR CAST(substr(content,7) AS INTEGER)<=?)
          ORDER BY rowid LIMIT ?)`)
        .run(Date.now(),count-max+1).changes
      // Sem concluídos, preservar os recibos em trânsito. O computador ainda
      // pode trabalhar, e o excesso é recolhido ao concluir a próxima operação.
      if (freed<=count-max && !/^(ws|queue):/.test(owner)) return reject(id,'busy')
    }
    const item=enqueue?.()
    const state=item?'accepted':'uncertain'
    db.prepare('INSERT INTO operation_receipts VALUES(?,?,?,?,?,?,?)')
      .run(id,fingerprint(owner),fingerprint(command),state,Date.now()+ttl,item?.id??null,item?fingerprint(item.text):null)
    return {operationId:id,state}
  })
  // Sem texto ou token. Esses recibos não podem ser expulsos pelo teto
  // enquanto uma entrega do QR ainda puder chegar. content só guarda a
  // impressão do texto para operações com queue_id, nunca para as diretas.
  const protect=db.prepare('UPDATE operation_receipts SET content=? WHERE id=? AND queue_id IS NULL')
  const closeMissing=db.transaction((owner:string,id:string,until:number)=>{
    prune()
    const prior=lookup(owner,id)
    if(prior){
      if(prior.reason==='unknown')return prior
      protect.run('until:'+until,id)
      return prior.state==='rejected'?{...prior,closed:true}:prior
    }
    // A reserva e a recusa são um único commit. O comando sentinela não
    // coincide com nenhum envio. Falha de reserva nunca autoriza nova cópia.
    const reserved=reserve(owner,id,{action:'closeMissing'})
    if(reserved.state==='rejected')return reserved
    protect.run('until:'+until,id)
    update.run('rejected',id)
    return {operationId:id,state:'rejected' as const,closed:true}
  })
  // Para comandos diretos a intenção durável vem antes do efeito externo.
  // Para a fila normal basta confirmar a inclusão na mesma transação.
  const begin=db.transaction((op:Operation,insert?:()=>void)=>{
    const {owner,operationId:id,command}=op
    const prior=lookup(owner,id,command)
    if(prior) return {fresh:false,receipt:prior}
    const receipt=reserve(owner,id,command)
    if(receipt.state==='rejected') return {fresh:false,receipt}
    if(op.protectUntil!=null)protect.run('until:'+op.protectUntil,id)
    if(insert){
      insert()
      update.run('confirmed',id)
      receipt.state='confirmed'
    }
    return {fresh:true,receipt}
  })
  return {
    begin:begin.immediate,
    closeMissing:closeMissing.immediate,
    lookup,
    progress(id:string,value:'sending'|'delivered'|'returned'){ progress.run(value,id) },
    forget(id:string){ db.prepare('DELETE FROM guidance_progress WHERE id=?').run(id) },
    visible(r:Receipt){
      if(r.reason)return r
      const value=phase.get(r.operationId)
      if(r.state==='accepted' && value==='returned')return {...r,returned:true}
      if(r.state!=='uncertain')return r
      if(value==='sending')return {...r,state:'accepted' as const,sending:true}
      if(value==='delivered')return {...r,delivered:true}
      return r
    },
    accept:reserve.immediate,
    complete(id:string,state:Outcome){ update.run(state,id) },
    // O mesmo item voltou à frente da fila, inclusive quando a morte
    // antes da primeira resposta foi comunicada após o retorno de send().
    requeue(id:string,item:number){
      db.prepare("UPDATE operation_receipts SET state='accepted' WHERE id=? AND queue_id=?").run(id,item)
      progress.run('returned',id)
    },
    idFor(id:string){return (byId.get(id) as RecordRow|undefined)?.queue_id??-1},
    item(id:number){return byItem.get(id) as RecordRow|undefined},
    abandon(id:number){
      const r=byItem.get(id) as RecordRow|undefined
      if(r?.state==='accepted') update.run('rejected',r.id)
    },
  }
}
