// node --test scripts/ensaiar-migracao.test.mjs  (GRANDE=1 inclui o banco de 1 GB)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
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
