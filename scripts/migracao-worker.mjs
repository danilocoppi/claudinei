// Executado exclusivamente na caixa isolada de ensaiar-migracao.mjs.
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { createReadStream, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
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

// O índice antigo guardava duas chaves por pedido (hora e detalhe). O novo
// escolhe um único arquivo por message.id e usa os maiores contadores de
// todas as emissões. Consultar apenas a titularidade, nunca o saldo do índice.
async function claudeReplay(db,delta){
  const {usageKeyHash}=await import('./server/src/usage-index/store.ts')
  const {readClaudeLine}=await import('./server/src/usage-index/readers.ts')
  const old=db.prepare('SELECT file FROM usage_index_keys WHERE key=?').pluck()
  const live=db.prepare('SELECT file FROM usage_v2_keys WHERE key=?').pluck()
  const destinations=new Map(db.prepare('SELECT id,path FROM usage_live_files').all().map(r=>[r.id,r.path]))
  const paths=new Map(db.prepare('SELECT id,path FROM usage_index_files').all().map(r=>[r.id,r.path]))
  // Só mensagens compartilhadas precisam atravessar a fronteira de um arquivo.
  const shared=new Set(db.prepare('SELECT DISTINCT key FROM usage_copies').safeIntegers().pluck().iterate())
  const copies=new Map(),moved=new Set()
  const adjust=db.prepare('INSERT INTO adjustments VALUES(?,?,?,?,?,?,?,?,?,?)')
  function apply(detail,record,counts,sign){
    const [i,o,rd,wr,long]=counts
    const cold=Number(record.kind==='main' && record.afterFirst && wr>=30000 && wr>rd)
    adjust.run(detail,record.hour,record.model,record.kind,cold,sign*i,sign*o,sign*rd,sign*wr,sign*long)
  }
  const tokens=([i,o,rd,wr])=>i+o+rd+wr
  function reconcile(group){
    const {winner,counts}=group
    if(!winner)return
    for(const detail of [0,1]){
      const records=group.old[detail]
      if(!records.length && !group.transferred[detail])continue
      // Nenhuma correção para a mensagem comum sem repetição ou mudança.
      if(group.hits===1 && !group.transferred[detail])continue
      for(const row of records)apply(detail,row,row.counts,-1)
      if(winner.stable)apply(detail,winner,counts,1)
      if(detail)continue
      const first=records[0]
      if(first && winner.stable)delta.correcaoClaude+=tokens(counts)-tokens(first.counts)
      for(const extra of records.slice(1)){
        if(extra.path===first.path)delta.correcaoClaude-=tokens(extra.counts)
        else delta.correcaoCopiasClaude-=tokens(extra.counts)
      }
    }
  }
  return {
    file(file){
      const local=new Map(), seen=new Set()
      let afterFirst=false
      return {
        feed(line,hit){
          const current=readClaudeLine(line)
          if(!current)return
          const r=hit.row
          const hash=usageKeyHash('claude:'+current.row.anchor)
          const groups=shared.has(hash)?copies:local
          let g=groups.get(hash)
          // Chaves ficam como bigint. Number arredondaria os 64 bits.
          if(!g){
            g={owner:live.get(hash),hits:0,old:[[],[]],transferred:[false,false],counts:[0,0,0,0,0],short:0}
            groups.set(hash,g)
          }
          const row={hour:r.hour,model:r.model,path:file.path,afterFirst,stable:file.stable}
          afterFirst=true
          if(!g.winner && g.owner===file.id)g.winner={...row,kind:current.row.origin}
          g.hits++
          const counts=[r.input,r.output,r.cacheRead,r.cacheWrite,hit.write1h]
          g.short=Math.max(g.short,current.write5m)
          g.counts=g.counts.map((n,i)=>Math.max(n,counts[i]))
          g.counts[3]=Math.max(g.counts[3],g.short+g.counts[4])
          if(seen.has(hit.key))return
          seen.add(hit.key)
          for(const detail of [0,1]){
            const owner=old.get(usageKeyHash(detail?'claude:'+hit.key:hit.key))
            if(owner==null)continue
            const src=paths.get(owner)
            if(src===file.path && file.stable){
              g.old[detail].push({...row,counts,kind:file.path.includes('/subagents/')?'sub':'main'})
            }
            const dst=destinations.get(g.owner)
            if(src && dst && src!==dst){
              g.transferred[detail]=true
              moved.add(src)
              moved.add(dst)
            }
          }
        },
        finish(){for(const g of local.values())reconcile(g)}
      }
    },
    finish(){
      for(const g of copies.values())reconcile(g)
      delta.arquivosComTroca=moved.size
    }
  }
}

async function replayCorrections(db){
  const delta={correcaoClaude:0,correcaoCopiasClaude:0,correcaoCodex:0,arquivosComTroca:0}
  db.exec(`CREATE TEMP TABLE adjustments(detail, hour, model, kind, cold, input, output, rd, wr, long);
    CREATE TEMP TABLE fork_delta(hour,model,i,o,rd,wr,thinking)`)
  if(!process.env.CLAUDE_CONFIG_DIR)return delta
  const old=await import('/ensaio/anterior/server/src/usage-index/readers.ts')
  const {createCodexParser}=await import('./server/src/usage-index/readers.ts')
  const claude=await claudeReplay(db,delta)
  // Um arquivo alterado não entra nos totais comparados, mas pode ser o
  // destino de uma cópia ou conter seu último contador. Ler só até o cursor.
  const files=db.prepare(`SELECT n.id,n.path,n.engine,n.offset,s.live IS NOT NULL AS stable
    FROM usage_live_files n LEFT JOIN stable s ON s.live=n.id
    WHERE n.identity IS NOT 'archive' AND (n.engine='claude' OR (n.engine='codex' AND s.live IS NOT NULL))`).all()
  const fork=db.prepare('INSERT INTO fork_delta VALUES(?,?,?,?,?,?,?)')
  for(const file of files.sort((a,b)=>a.path<b.path?-1:1)){
    const {path,engine,offset}=file
    if(!offset)continue
    const replay=engine==='claude'?claude.file(file):null
    const base=replay?join(process.env.CLAUDE_CONFIG_DIR,'projects'):join(process.env.CODEX_HOME,'sessions')
    if(!path.startsWith(base+'/')||!path.endsWith('.jsonl')||realpathSync(path)!==path)throw Error()
    const input=createReadStream(path,{end:offset-1})
    const previous=old.createCodexParser(),current=createCodexParser()
    let copy=false
    try{
      for await(const line of createInterface({input,crlfDelay:Infinity})){
        if(replay){
          const hit=old.readClaudeLine(line)
          if(hit)replay.feed(line,hit)
          continue
        }
        if(line.includes('"session_meta"')&&line.includes('"forked_from_id"'))copy=true
        const a=previous.feed(line)
        const b=current.feed(line)
        if(!copy||!a)continue
        if(b){copy=false;continue}
        const i=Math.max(0,a.input-a.cacheWrite)
        fork.run(a.hour,a.model,-i,-a.output,-a.cacheRead,-a.cacheWrite,-a.reasoning)
        delta.correcaoCodex-=i+a.output+a.cacheRead+a.cacheWrite
      }
      replay?.finish()
    }finally{input.destroy()}
  }
  claude.finish()
  return delta
}

// As tabelas antigas permanecem na cópia. Comparar por caminho, jamais por
// id (cada geração os numera de novo). Um arquivo ausente também é verificável.
async function compareUsage(db,tables) {
  const empty={arquivosComTroca:0,arquivosAlterados:0,arquivosComparados:0,arquivosRelidos:0,divergenciasOrigem:0,divergenciasConsumo:0}
  if(!tables.has('usage_index_files') || !tables.has('usage_v2_files')) return empty
  db.exec(`
    CREATE TEMP TABLE stable(old INTEGER PRIMARY KEY, live INTEGER UNIQUE);
    INSERT INTO stable
    SELECT o.id,n.id FROM usage_index_files o JOIN usage_live_files n USING(path)
    WHERE n.identity='archive' OR (n.size=o.size AND CAST(n.mtime_ms AS INTEGER)=CAST(o.mtime_ms AS INTEGER));
  `)
  const arquivosComparados=get(db,'SELECT count(*) FROM stable')
  const arquivosAlterados=get(db,'SELECT count(*) FROM usage_live_files')-arquivosComparados
  const arquivosRelidos=get(db,"SELECT count(*) FROM usage_live_files WHERE identity<>'archive' AND complete=1")
  const diff=(old,live)=>get(db,`WITH a AS (${old}), b AS (${live})
    SELECT (SELECT count(*) FROM (SELECT * FROM a EXCEPT SELECT * FROM b)) +
           (SELECT count(*) FROM (SELECT * FROM b EXCEPT SELECT * FROM a))`)
  // O Codex anterior incluía a escrita no input. O raciocínio do Claude
  // passou a ser descrito à parte, mas já estava incluído na saída.
  const corrections=await replayCorrections(db)
  const hourly=side=>`SELECT engine,hour,model,sum(i),sum(o),sum(rd),sum(wr),sum(thinking) FROM (
      SELECT engine,hour,model,${side==='old'?"iif(engine='codex',max(0,input-cache_write),input)":'input'} AS i,
        output AS o,cache_read AS rd,cache_write AS wr,iif(engine='codex',reasoning,0) AS thinking
      FROM usage_${side==='old'?'index':'live'}_hourly JOIN stable ON file=${side}
      UNION ALL SELECT 'codex',* FROM fork_delta WHERE '${side}'='old'
      UNION ALL SELECT 'claude',hour,model,input,output,rd,wr,0 FROM adjustments WHERE '${side}'='old' AND detail=0)
    GROUP BY engine,hour,model HAVING sum(i) OR sum(o) OR sum(rd) OR sum(wr) OR sum(thinking)`
  const divergenciasConsumo=diff(hourly('old'),hourly('live'))
    +get(db,'SELECT count(*) FROM usage_index_files o LEFT JOIN usage_live_files n USING(path) WHERE n.id IS NULL')
  // A validade antes presumida em 5 min agora pode ser desconhecida.
  const details=side=>`SELECT hour,model,origin,cold,sum(i),sum(o),sum(rd),sum(short),sum(long) FROM (
      SELECT hour,model,${side==='old'?"CASE WHEN kind IN ('main','sub') THEN kind ELSE 'unknown' END":'kind'} AS origin,
        cold,input AS i,output AS o,cache_read AS rd,write_5m${side==='old'?'':'+write_unknown'} AS short,write_1h AS long
      FROM usage_${side==='old'?'index':'live'}_claude JOIN stable ON file=${side}
      UNION ALL SELECT hour,model,kind,cold,input,output,rd,wr-long,long FROM adjustments WHERE '${side}'='old' AND detail=1)
    GROUP BY hour,model,origin,cold HAVING sum(i) OR sum(o) OR sum(rd) OR sum(short) OR sum(long)`
  const divergenciasOrigem=tables.has('usage_index_claude') ? diff(details('old'),details('live')) : 0
  return {...corrections,arquivosComparados,arquivosAlterados,arquivosRelidos,divergenciasConsumo,divergenciasOrigem}
}

async function inspect() {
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
    {
      if(name==='tasks' && row[6]){
        // Normalizar só a movimentação de costUsd para o campo de legado.
        try{
          const data=JSON.parse(row[6])
          if(data.legacyCumulativeUsd!=null && data.costUnknown===true && data.costUsd==null){
            data.costUsd=data.legacyCumulativeUsd
            delete data.legacyCumulativeUsd
            delete data.costUnknown
          }
          row[6]=Object.entries(data).sort(([a],[b])=>a.localeCompare(b))
        }catch{}
      }
      hash.update(name).update(JSON.stringify(row))
    }
  }
  const source=migrated?'usage_live_hourly':'usage_index_hourly'
  // A geração velha somava a escrita Codex duas vezes. Compare as mesmas parcelas.
  const consumption=tables.has('usage_index_hourly') || migrated
    ? db.prepare(`SELECT coalesce(sum(${migrated?'input':"CASE WHEN engine='codex' THEN max(0,input-cache_write) ELSE input END"}),0),
        coalesce(sum(output),0),coalesce(sum(cache_read),0),coalesce(sum(cache_write),0),coalesce(sum(reasoning),0) FROM ${source}`).raw().get()
    : [0,0,0,0,0]
  const comparison=await compareUsage(db,tables)
  const result={...comparison,count,orfas,jsonInvalido,abasErradas,migrado:migrated, digest:hash.digest('hex'),
    consumo:consumption.slice(0,4).reduce((a,b)=>a+b),conversas:count.project_threads,
    extras:migrated?get(db,"SELECT count(*) FROM terminal_tabs WHERE is_default=0 AND state!='removed'"):0,
    extrasThreads:migrated?get(db,'SELECT count(*) FROM project_threads_v2 JOIN terminal_tabs USING(tab_id) WHERE is_default=0'):0}
  if(action==='preparar') disable(db,tables)
  db.close()
  return result
}

if(action==='relatorio') {
  const {buildUsageReport}=await import('./server/src/usage-index/report.ts')
  const {ensureUsageSchema}=await import('./server/src/usage-index/store.ts')
  const db=open()
  ensureUsageSchema(db)
  const projects=db.prepare('SELECT id,name,path FROM projects ORDER BY sort_order,id').all()
  const start=performance.now()
  buildUsageReport(db,{now:new Date(),period:'90d',tzOffsetMin:0,projects})
  const ms=+(performance.now()-start).toFixed(3)
  db.close()
  emit(JSON.stringify({ms}))
} else if(action==='leituraAntiga') {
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
      emit(JSON.stringify({ms,publicacaoMs:Math.round(process.uptime()*1000)}))
      process.kill(process.pid,'SIGTERM')
    })
    return listen.apply(this,args)
  }
  process.argv.length=2
  await import('./server/src/index.ts')
} else emit(JSON.stringify(await inspect()))
