// Executado exclusivamente na caixa isolada de ensaiar-migracao.mjs.
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { Server } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'

if(process.cwd()!=='/app' || process.env.CLAUDINEI_DB!=='/ensaio/copia.db') throw Error()
const file='/ensaio/copia.db'
const emit=process.stdout.write.bind(process.stdout)
process.stdout.write=process.stderr.write=()=>true
const action=process.argv[2]
const open=()=>new Database(file,{fileMustExist:true})
const get=(db,sql)=>db.prepare(sql).pluck().get()
function disable(db,tables) {
  db.transaction(()=>{
    for(const {id} of db.prepare('SELECT id FROM projects').all()) {
      const path='/ensaio/projeto-'+Number(id)
      mkdirSync(path)
      db.prepare('UPDATE projects SET path=?,worktree_base=NULL,worktree_target=NULL WHERE id=?').run(path,id)
    }
    db.exec(`UPDATE sessions SET status='stopped', continue_latest=0;
      UPDATE schedules SET enabled=0;
      UPDATE settings SET value='' WHERE key LIKE 'remote.%';
      UPDATE tasks SET status='failed',notify=NULL WHERE status IN ('in_progress','queued','em_andamento');
      UPDATE operator_queue_state SET paused=1;
      UPDATE side_threads SET thread_id=NULL;`)
    for(const name of ['terminal_state','terminal_state_v2']) if(tables.has(name))
      db.exec(`UPDATE ${name} SET autostart=0, auto_resume=0, auto_resume_limit=0, limit_action='none',
        interrupted_at=NULL, interrupted_local_id=NULL, resume_pending=NULL, resume_stage=NULL, resume_id=NULL`)
  })()
}

function inspect() {
  const db=open()
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").pluck().all())
  if(db.pragma('integrity_check',{simple:true})!=='ok') throw Error()
  const orfas=db.pragma('foreign_key_check').length
  const count=Object.create(null)
  for(const name of tables) {
    if(!/^[a-z_][a-z_0-9]*$/.test(name)) throw Error()
    count[name]=get(db,'SELECT count(*) FROM "' + name + '"')
  }
  let jsonInvalido=0
  for(const [name,col] of [['projects','engines'],['sessions','pending_question'],['tasks','usage_json'],
      ['races','data'],['races','summary'],['dictation_vocabulary','entries'],['actions','commands']])
    if(tables.has(name)) jsonInvalido+=get(db,`SELECT count(*) FROM ${name} WHERE ${col} IS NOT NULL AND NOT json_valid(${col})`)
  const migrated=tables.has('terminal_tabs')
  let abasErradas=0
  if(migrated) {
    const has=db.prepare("SELECT count(*) FROM terminal_tabs WHERE project_id=? AND engine=? AND is_default=1 AND state!='removed'")
    for(const {id,engines} of db.prepare('SELECT id,engines FROM projects').all()) {
      let list
      try { list=JSON.parse(engines) } catch {}
      if(!Array.isArray(list)||!list.length||!list.every(s=>typeof s==='string' && /^[a-z0-9-]{1,32}$/.test(s))) list=['claude']
      for(const engine of list) if(has.pluck().get(id,engine)!==1) abasErradas++
    }
    abasErradas+=get(db,`SELECT count(*) FROM (SELECT project_id,engine FROM terminal_tabs
      WHERE state!='removed' GROUP BY 1,2 HAVING sum(is_default)<>1)`)
    for(const name of ['sessions','operator_queue','schedules'])
      abasErradas+=get(db,`SELECT count(*) FROM ${name} r JOIN projects p ON p.id=r.project_id
        LEFT JOIN terminal_tabs t ON r.tab_id=t.tab_id AND t.engine=r.engine AND t.project_id=r.project_id
        WHERE r.engine IS NOT NULL AND t.tab_id IS NULL`)
  }
  const hash=createHash('sha256')
  const fields={
    projects:'id,name,engines', sessions:'local_id,project_id,engine,claude_session_id',
    project_threads:'project_id,engine,thread_id,seq', operator_queue:'id,project_id,engine,position,text',
    tasks:'id,from_project_id,to_project_id,description,result,spent_tokens,usage_json',
    schedules:'id,project_id,engine,name,task,cadence', races:'id,project_id,created',
    dictation_vocabulary:'user_id,project_id,revision,entries',
    engine_usage_daily:'engine,day,input,cached_input,output,reasoning,total'
  }
  for(const [name,cols] of Object.entries(fields)) if(tables.has(name)) {
    for(const row of db.prepare('SELECT '+cols+' FROM '+name+' ORDER BY 1,2,3').raw().iterate())
      hash.update(name).update(JSON.stringify(row))
  }
  const source=migrated?'usage_live_hourly':'usage_index_hourly'
  // A geração velha somava a escrita Codex duas vezes. Compare as mesmas parcelas.
  const consumption=tables.has('usage_index_hourly') || migrated
    ? db.prepare(`SELECT coalesce(sum(${migrated?'input':"CASE WHEN engine='codex' THEN max(0,input-cache_write) ELSE input END"}),0),
        coalesce(sum(output),0),coalesce(sum(cache_read),0),coalesce(sum(cache_write),0),coalesce(sum(reasoning),0) FROM ${source}`).raw().get()
    : [0,0,0,0,0]
  hash.update(JSON.stringify(consumption))
  const result={count,orfas,jsonInvalido,abasErradas,migrado:migrated, digest:hash.digest('hex'),
    consumo:consumption.slice(0,4).reduce((a,b)=>a+b),conversas:count.project_threads,
    extras:migrated?get(db,"SELECT count(*) FROM terminal_tabs WHERE is_default=0 AND state!='removed'"):0,
    extrasThreads:migrated?get(db,'SELECT count(*) FROM project_threads_v2 JOIN terminal_tabs USING(tab_id) WHERE is_default=0'):0}
  if(action==='preparar') disable(db,tables)
  db.close()
  return result
}

if(action==='leituraAntiga') {
  // Use os leitores da própria versão de volta, sem devolvê-los pela saída.
  const {ownLatestThread}=await import('./server/src/project-threads.ts')
  const {createOperatorQueueStore}=await import('./server/src/queue/operator-queue.ts')
  const {createTasksService}=await import('./server/src/tasks.ts')
  const db=open()
  const queue=createOperatorQueueStore(db)
  const tasks=createTasksService(db)
  let filas=0, conversas=0
  for(const {project_id,engine} of db.prepare('SELECT DISTINCT project_id,engine FROM operator_queue').all())
    filas+=queue.list(project_id,engine).length
  for(const {project_id,engine} of db.prepare('SELECT DISTINCT project_id,engine FROM project_threads').all())
    if(ownLatestThread(db,project_id,engine)) conversas++
  const amostraTarefas=tasks.list(1).length
  const consumoAntigo=get(db,'SELECT coalesce(sum(input+output+cache_read+cache_write),0) FROM usage_index_hourly')
  db.close()
  emit(JSON.stringify({filas,conversas,amostraTarefas,consumoAntigo}))
} else if(action==='subir' || action==='interromper') {
  // Sondar o saldo chamaria a CLI mesmo num banco vazio. A sonda não participa da migração.
  const {codexMetadata}=await import('./server/src/engine/codex/codex-metadata.ts')
  codexMetadata.startPolling=()=>()=>{}
  if(action==='interromper') {
    const exec=Database.prototype.exec
    Database.prototype.exec=function(sql) {
      const result=exec.call(this,sql)
      if(this.inTransaction && sql.includes('CREATE TABLE terminal_tabs')) {
        writeFileSync('/ensaio/interrompendo','1')
        process.kill(process.pid,'SIGKILL')
      }
      return result
    }
  }
  const listen=Server.prototype.listen
  Server.prototype.listen=function(...args) {
    this.once('listening',async()=>{
      const ms=Math.round(process.uptime()*1000)
      if(this.address().port!==9196) process.exit(1)
      const res=await fetch('http://127.0.0.1:9196/api/projects')
      if(![200,401,403].includes(res.status)) process.exit(1)
      await res.body.cancel()
      const db=open()
      while(get(db,"SELECT count(*) FROM sqlite_master WHERE name='usage_v2_pending'")) await wait(100)
      db.close()
      emit(JSON.stringify({ms}))
      process.kill(process.pid,'SIGTERM')
    })
    return listen.apply(this,args)
  }
  process.argv.length=2
  await import('./server/src/index.ts')
} else emit(JSON.stringify(inspect()))
