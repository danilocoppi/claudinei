// node --test scripts/ensaiar-migracao.test.mjs  (GRANDE=1 inclui o banco de 1 GB)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { existsSync, chmodSync, mkdirSync, writeFileSync, appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'

const script = join(import.meta.dirname, 'ensaiar-migracao.mjs')
function fixture(t, kind) {
  const dir = mkdtempSync(join(tmpdir(), 'ensaio-teste-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const file = join(dir, 'sintetico.db')
  const input = execFileSync('git', ['archive','499b9db','server/src','shared','package.json','server/package.json'],
    {cwd:import.meta.dirname + '/..', maxBuffer:32<<20})
  execFileSync('tar',['-xf','-'],{cwd:dir,input})
  symlinkSync(join(import.meta.dirname,'../node_modules'),join(dir,'node_modules'))
  execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',`
    import { openDb } from './server/src/db.ts'
    import { createUsageIndexStore } from './server/src/usage-index/store.ts'
    import { raceStore } from './server/src/race/store.ts'
    const db = openDb('sintetico.db')
    createUsageIndexStore(db)
    raceStore(db)
    db.close()
  `],{cwd:dir,env:{HOME:dir,PATH:process.env.PATH}})
  if (kind === 'vazio') return file
  const db = new Database(file)
  const big = kind === 'grande'
  db.exec(`
    INSERT INTO projects(id,name,path,engines) VALUES(1,'NUNCA_IMPRIMIR','/proibido','["claude","codex"]');
    INSERT INTO sessions(local_id,project_id,engine,status) VALUES('s',1,'codex','working');
    INSERT INTO terminal_state(project_id,engine,autostart,auto_resume,resume_pending) VALUES(1,'codex',1,1,'s');
    INSERT INTO settings VALUES('remote.paired.1','NUNCA_IMPRIMIR');
    INSERT INTO tasks(from_project_id,to_project_id,description,status) VALUES(1,1,'NUNCA_IMPRIMIR','in_progress');
    INSERT INTO operator_queue(project_id,engine,position,text) VALUES(1,'codex',1,'NUNCA_IMPRIMIR');
    INSERT INTO schedules(project_id,name,task,cadence,engine) VALUES(1,'NUNCA_IMPRIMIR','texto','daily','codex');
    INSERT INTO races VALUES('r',1,1,'ready','{}','{}');
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<${big?5000:2})
      INSERT INTO project_threads(project_id,engine,thread_id,seq) SELECT 1,'codex','conv'||n,n FROM seq;
    INSERT INTO usage_index_files(id,path,engine,size,mtime_ms,offset) VALUES(1,'/proibido','codex',0,0,0);
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<${big?200000:10})
      INSERT INTO usage_index_hourly(file,hour,engine,model,cwd,input,output,cache_read)
        SELECT 1,strftime('%Y-%m-%dT%H',n*3600,'unixepoch'),'codex','modelo','/proibido',10,3,7 FROM seq;`)
  if (big) db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<5000)
    INSERT INTO tasks(from_project_id,to_project_id,description,status,result,to_engine)
    SELECT 1,1,'NUNCA_IMPRIMIR','completed',hex(zeroblob(100000)),'codex' FROM seq`)
  if (kind === 'estragado') db.exec(`PRAGMA foreign_keys=OFF;
    INSERT INTO sessions(local_id,project_id,status) VALUES('orfao',99,'working');
    INSERT INTO operator_queue(project_id,engine,position,text) VALUES(99,'codex',1,'orfao');
    UPDATE projects SET engines='NUNCA_IMPRIMIR'`)
  db.close()
  return file
}

function run(file, ...args) {
  const result = spawnSync(process.execPath,[script,file,...args],{encoding:'utf8',timeout:240000})
  assert.equal(result.stderr,'')
  assert.doesNotMatch(result.stdout,/NUNCA_IMPRIMIR|proibido|sintetico|\//)
  return {code:result.status, ...JSON.parse(result.stdout)}
}

for (const kind of ['vazio','comum','estragado','grande']) test(kind, {skip:kind==='grande' && !process.env.GRANDE}, t=>{
  const file = fixture(t,kind)
  const original = statSync(file)
  const dir = join(file,'..')
  const before = readdirSync(dir)
  chmodSync(file,0o400)
  const report = run(file,...(kind==='comum'?['--interromper']:[]))
  const {tabelas, ...summary} = report
  console.log(kind,summary)
  assert.equal(report.code,kind==='estragado'?2:0)
  assert.equal(report.chamadas,0)
  assert.equal(report.subidas,3)
  assert.equal(report.integridadesConferidas,4)
  assert.equal(report.leituraAntiga.filas,kind==='vazio'?0:kind==='estragado'?2:1)
  assert.equal(report.leituraAntiga.consumoAntigo,report.consumo)
  assert.equal(report.divergencias,0)
  assert.equal(report.orfas,kind==='estragado'?2:0)
  assert.equal(report.jsonInvalido,kind==='estragado'?1:0)
  assert.equal(report.interrupcoes,kind==='comum'?1:0)
  assert.equal(tabelas.terminal_tabs[1],kind==='vazio'?0:2)
  assert.equal(report.conversas,kind==='grande'?5000:kind==='vazio'?0:2)
  assert.equal(report.consumo,kind==='grande'?4000000:kind==='vazio'?0:200)
  assert.equal(statSync(file).mtimeMs, original.mtimeMs)
  assert.deepEqual(readdirSync(dir),before)
})

test('WAL confirmado aberto, destino privado e recusa por falta de espaço ou destino já existente', t=>{
  const file=fixture(t,'vazio')
  const db=new Database(file)
  t.after(()=>db.close())
  db.exec("INSERT INTO projects(name,path) VALUES('NUNCA_IMPRIMIR','/proibido')")
  assert.equal(run(file,'--guardar='+file).code,1)
  assert.equal(run(file,'--simular-sem-espaco').semEspaco,1)
  const out=file+'.privado'
  const result=run(file,'--guardar='+out)
  assert.equal(result.code,0)
  assert.equal(statSync(out).mode&0o777,0o700)
  assert.deepEqual(result.tabelas.projects,[1,1,1,1])
  assert.equal(db.prepare('SELECT path FROM projects').pluck().get(),'/proibido')
  assert.ok(readFileSync(join(out,'copia.db')).length)
})

function logs(t,duplicate=false) {
  const file=fixture(t,'vazio')
  const cc=join(file,'..','c','projects'), cx=join(file,'..','x','sessions')
  mkdirSync(join(cc,'p'),{recursive:true})
  mkdirSync(cx,{recursive:true})
  const line=(id,cold)=>JSON.stringify({timestamp:new Date(Date.now()-(cold?7200000:0)).toISOString(),type:'assistant',isSidechain:false,
    sessionId:'s',message:{id,model:'claude-opus-5-5',usage:{input_tokens:11,output_tokens:4,
      cache_read_input_tokens:1,cache_creation_input_tokens:cold?40000:0}}})+'\n'
  const log=join(cc,'p','s.jsonl')
  writeFileSync(log,line('a',false)+line('b',true))
  const copy=join(cc,'p','z.jsonl')
  if(typeof duplicate==='function') duplicate(log,copy)
  else if(duplicate) writeFileSync(copy,readFileSync(log))
  const rollout=join(cx,'turn.jsonl')
  writeFileSync(rollout,JSON.stringify({type:'event_msg',timestamp:new Date().toISOString(),
    payload:{type:'token_count',info:{last_token_usage:{input_tokens:100,cached_input_tokens:10,output_tokens:5}}}})+'\n')
  execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',`
    import {openDb} from './server/src/db.ts'
    import {createUsageIndexStore} from './server/src/usage-index/store.ts'
    import {createUsageIndexer} from './server/src/usage-index/indexer.ts'
    const db=openDb('sintetico.db')
    await createUsageIndexer({store:createUsageIndexStore(db),claudeProjectsDir:process.argv[1],codexSessionsDir:process.argv[2]}).runPass()
    db.close()
  `,cc,cx],{cwd:join(file,'..'),env:{HOME:join(file,'..'),PATH:process.env.PATH}})
  return {file,log,copy,rollout,option:'--conversas='+cc+','+cx}
}

test('sem pastas mede cópia, publicação e relatórios e declara que não releu', t=>{
  const {file}=logs(t)
  const report=run(file)
  assert.equal(report.code,0)
  assert.equal(report.releituraEnsaiada,0)
  assert.equal(report.arquivosComparados,2)
  assert.ok(report.bytesCopiaAbas>0 && report.bytesDepois>0)
  assert.ok(report.publicacaoMs>=report.primeiraMs)
  assert.ok(report.relatorio90AnteriorMs>0 && report.relatorio90NovoMs>0)
})

test('dois históricos montados no caminho de origem, com e sem crescimento',async t=>{
  const {file,option,log,rollout}=logs(t)
  const before=[log,rollout].map(f=>statSync(f).mtimeMs)
  const r=run(file,option)
  assert.equal(r.code,0)
  assert.equal(r.arquivosRelidos,2)
  assert.equal(r.arquivosAlterados,0)
  assert.equal(r.arquivosComparados,2)
  assert.equal(r.chamadas,0)
  assert.deepEqual([log,rollout].map(f=>statSync(f).mtimeMs),before)
  const changed=await grow(file,option,log)
  assert.equal(changed.code,0)
  assert.equal(changed.arquivosAlterados,1)
  assert.equal(changed.arquivosComparados,1)
})

async function grow(file,option,log) {
  // Cresce enquanto a cópia privada já existe, antes da releitura.
  const dir=join(file,'..','copia')
  const child=spawn(process.execPath,[script,file,option,'--guardar='+dir],{timeout:240000})
  let output='', appended=false
  child.stdout.on('data',chunk=>{output+=chunk})
  const timer=setInterval(()=>{
    if(!appended && existsSync(join(dir,'copia.db'))) {
      appendFileSync(log,readFileSync(log,'utf8').replaceAll('"id":"','"id":"outro'))
      appended=true
    }
  },20)
  const code=await new Promise(resolve=>child.once('close',resolve)).finally(()=>clearInterval(timer))
  assert.ok(appended)
  return {code,...JSON.parse(output)}
}

test('trocar só a origem ou o frio acusa divergência mesmo se outro arquivo cresceu',t=>{
  const {file,option,rollout}=logs(t)
  appendFileSync(rollout,'{}\n')
  for(const col of ["kind='sub'", "cold=0, kind='main'"]){
    const db=new Database(file)
    db.exec("UPDATE usage_index_claude SET "+col+" WHERE write_5m>0")
    db.close()
    const report=run(file,option)
    assert.equal(report.code,2)
    assert.equal(report.arquivosAlterados,1)
    assert.ok(report.divergenciasOrigem>0)
    assert.ok(report.divergencias>0)
  }
})

// A ordem de descoberta do disco não é garantida. Os dois índices leem os
// mesmos arquivos. Inverter só o dono na versão antiga simula a ordem inversa.
for(const caso of ['troca','perda','duplicação','crescimento','crescimento inverso','hora','modelo']) test('cópia deduplicada com '+caso,async t=>{
  const {file,option}=logs(t,true)
  const grows=caso.startsWith('crescimento')
  const db=new Database(file)
  const old=db.prepare("SELECT file FROM usage_index_claude LIMIT 1").pluck().get()
  const other=db.prepare("SELECT id,path FROM usage_index_files WHERE engine='claude' AND id<>?").get(old)
  for(const table of ['usage_index_claude','usage_index_hourly','usage_index_keys'])
    db.prepare('UPDATE '+table+' SET file=? WHERE file=?').run(other.id,old)
  const changed=caso==='crescimento inverso'?db.prepare('SELECT path FROM usage_index_files WHERE id=?').pluck().get(old):other.path
  if(caso==='hora'||caso==='modelo') {
    const col=caso==='hora'?'hour':'model'
    db.prepare("UPDATE usage_index_hourly SET "+col+"='outro' WHERE file=? AND cache_write=0").run(other.id)
  }
  // Uma mensagem inteira a mais ou a menos na origem, mesmo com troca.
  if(caso==='perda'||caso==='duplicação') {
    const factor=caso==='perda'?2:0
    for(const table of ['usage_index_claude','usage_index_hourly'])
      db.exec('UPDATE '+table+' SET input=input*'+factor+',output=output*'+factor+',cache_read=cache_read*'+factor+' WHERE file='+other.id+(table==='usage_index_hourly'?' AND cache_write=0':' AND cold=0'))
  }
  db.close()
  const report=grows?await grow(file,option,changed):run(file,option)
  const error=!grows && caso!=='troca'
  assert.equal(report.code,error?2:0)
  assert.equal(report.arquivosComTroca,2)
  assert.equal(report.divergenciasConsumo>0,error)
  if(grows)assert.equal(report.arquivosAlterados,1)
})

test('migração reconhece a diferença provada de máximo por mensagem e preserva o saldo bruto', t=>{
  const {file,option,log}=logs(t)
  const orig=readFileSync(log,'utf8')
  appendFileSync(log,orig.split('\n')[0].replace('"output_tokens":4','"output_tokens":17')+'\n')
  const db=new Database(file)
  const st=statSync(log)
  db.prepare('UPDATE usage_index_files SET size=?,mtime_ms=?,offset=? WHERE path=?').run(st.size,Math.floor(st.mtimeMs),st.size,log)
  db.close()
  const r=run(file,option)
  assert.equal(r.code,0)
  assert.equal(r.correcaoClaude,13)
  assert.equal(r.divergenciasConsumo,0)
})

test('migração reconhece o prefixo do fork sem perdoar uma perda fora dele',t=>{
  const {file,option,rollout}=logs(t)
  const timestamp=new Date().toISOString()
  const row=JSON.parse(readFileSync(rollout,'utf8'))
  row.timestamp=timestamp
  const meta={type:'session_meta',timestamp,payload:{id:'child',forked_from_id:'parent'}}
  writeFileSync(rollout,[meta,row].map(o=>JSON.stringify(o)+'\n').join(''))
  const db=new Database(file)
  const st=statSync(rollout)
  db.prepare('UPDATE usage_index_files SET size=?,mtime_ms=?,offset=? WHERE path=?').run(st.size,Math.floor(st.mtimeMs),st.size,rollout)
  const r=run(file,option)
  assert.equal(r.code,0)
  assert.equal(r.correcaoCodex,-105)
  db.exec("UPDATE usage_index_hourly SET output=output+1 WHERE engine='codex'")
  db.close()
  assert.equal(run(file,option).code,2)
})

function withRequest(log,requestId,output=4){
  const msg=JSON.parse(readFileSync(log,'utf8').split('\n')[0])
  msg.requestId=requestId
  msg.message.usage.output_tokens=output
  return JSON.stringify(msg)+'\n'
}

for(const [src,dst] of [['pedido-1','pedido-2'],[undefined,'pedido-2'],['pedido-1',undefined]]){
  test('mesmo message.id entre históricos com requestId '+src+' e '+dst,t=>{
    const {file,option}=logs(t,(log,copy)=>{
      const rest=readFileSync(log,'utf8').split('\n')[1]+'\n'
      writeFileSync(log,withRequest(log,src)+rest)
      writeFileSync(copy,withRequest(log,dst,7))
    })
    const r=run(file,option)
    assert.equal(r.code,0,JSON.stringify({...r,tabelas:undefined}))
    assert.equal(r.correcaoCopiasClaude,-19)
    assert.equal(r.correcaoClaude,3)
    assert.equal(r.divergenciasOrigem,0)
    assert.equal(r.divergenciasConsumo,0)
    if(src&&dst){
      const db=new Database(file)
      db.exec("UPDATE usage_index_hourly SET output=output-1 WHERE cache_write>0 AND engine='claude'")
      db.close()
      const lost=run(file,option)
      assert.equal(lost.code,2)
      assert.ok(lost.divergenciasConsumo>0)
    }
  })
}

test('mensagem passa para um arquivo alterado com outro requestId e o resto estável continua conferido',t=>{
  const {file,option,log}=logs(t,(log,copy)=>{
    writeFileSync(copy,withRequest(log,'antigo'))
    writeFileSync(log,'{}\n')
  })
  appendFileSync(log,withRequest(join(log,'..','z.jsonl'),'novo'))
  const r=run(file,option)
  assert.equal(r.code,0,JSON.stringify({...r,tabelas:undefined}))
  assert.equal(r.arquivosAlterados,1)
  assert.equal(r.arquivosComTroca,2)
  assert.equal(r.divergenciasConsumo,0)
  assert.equal(r.divergenciasOrigem,0)
})
