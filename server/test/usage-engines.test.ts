import {it,expect,afterEach} from 'vitest'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,copyFileSync,readFileSync,renameSync,rmSync} from 'node:fs'
import Database from 'better-sqlite3'
import {openDb} from '../src/db.js'
import {createUsageIndexStore} from '../src/usage-index/store.js'
import {createUsageIndexer} from '../src/usage-index/indexer.js'
import {buildUsageReport} from '../src/usage-index/report.js'
import {engineLedger} from '../src/usage-index/engines.js'
import {recordReported,recordActivity} from '../src/usage-index/reported.js'
import {createFinance} from '../src/finance.js'
import {createProjectsService} from '../src/projects.js'
import {exportCsv} from '../../shared/finance.js'

const clean:(()=>void)[]=[]
afterEach(()=>{for(const f of clean.splice(0))f()})
const now=new Date('2026-12-20T02:20:00Z')
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'usage-f2-'))
 const db=openDb(':memory:'),store=createUsageIndexStore(db),ps=createProjectsService(db)
 const id=ps.create({name:'Demo',path:dir,engines:['kimi','opencode']}).id
 const op=join(dir,'opencode.db'),kimi=join(dir,'k')
 const opts={store,kimiRoots:[kimi],openCodeDb:op,claudeProjectsDir:join(dir,'c'),codexSessionsDir:join(dir,'o'),sliceBytes:200}
 const files=(id:string)=>{
   const sessionDir=join(kimi,'sessions',id)
   mkdirSync(join(sessionDir,'agents','main'),{recursive:true})
   appendFileSync(join(kimi,'session_index.jsonl'),JSON.stringify({sessionId:id,sessionDir,workDir:dir})+'\n')
   return join(sessionDir,'agents','main','wire.jsonl')
 }
 clean.push(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const read=()=>buildUsageReport(db,{projects:ps.list(),now,period:'7d',timeZone:'America/Sao_Paulo',tzOffsetMin:180})
 return {db,dir,store,opts,read,id,files,op}
}
const extra=(db:ReturnType<typeof openDb>,project:number,engine:string,name:string)=>
 db.prepare('INSERT INTO terminal_tabs(project_id,engine,name,sort_order,is_default) VALUES(?,?,?,9,0) RETURNING tab_id').pluck().get(project,engine,name) as string
it('Kimi conta usage.record ou step.end, nunca ambos, retoma e não soma uma cópia',async()=>{
 const {db,read,files,opts}=fixture()
 const file=files('first')
 const usage={inputOther:25,inputCacheCreation:5,inputCacheRead:30,output:10}
 const add=(obj:object)=>appendFileSync(file,JSON.stringify({time:+now-80000,model:'moonshot/a',...obj})+'\n')
 add({type:'usage.record',usage})
 await createUsageIndexer(opts).runPass()
 add({type:'context.append_loop_event',event:{type:'step.end',usage}})
 add({type:'context.append_loop_event',event:{type:'step.end',usage}})
 const idx=createUsageIndexer(opts)
 await idx.runPass()
 copyFileSync(file,files('copy'))
 await idx.runPass()
 expect(read().totals).toMatchObject({input:50,output:20,cacheRead:60,cacheWrite:10})
 expect(read().engines?.rows[0]).toMatchObject({engine:'kimi',tokens:140,api:null,days:[{date:'2026-12-19',tokens:140}]})
 expect(read().terminals[0].names).toEqual(['Demo'])
 expect(db.prepare('SELECT count(*) FROM usage_v2_keys').pluck().get()).toBe(2)
 // Desfazer e retomar não apagam o consumo nem refazem o trecho copiado.
 writeFileSync(file,readFileSync(file,'utf8').split('\n')[0]+'\n')
 await idx.runPass()
 expect(read().totals.spent).toBe(80)
 add({type:'usage.record',requestId:'new',usage})
 await idx.runPass()
 expect(read().totals.spent).toBe(120)
})
it('OpenCode lê o SQLite somente para leitura, por páginas, e separa o valor da tarifa',async()=>{
 const {read,op,opts,db,dir}=fixture()
 const d=new Database(op)
 d.exec(`CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,parent_id TEXT);
 CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT);
 CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,data TEXT);`)
 d.prepare("INSERT INTO session VALUES('s',?,null),('c',?,'s')").run(dir,dir)
 const tokens={input:20,output:5,reasoning:2,cache:{read:14,write:4}}
 function add(id:string,s:string,at:number,step:boolean){
   d.prepare('INSERT INTO message VALUES(?,?,?,?)').run(id,s,at,JSON.stringify({role:'assistant',modelID:'x',providerID:'test',time:{created:at},tokens,cost:0.2}))
   if(step)for(const j of [1,2])d.prepare('INSERT INTO part VALUES(?,?,?,?)').run(id+j,id,s,JSON.stringify({type:'step-finish',tokens,cost:.1}))
 }
 add('a','s',+now-50,true)
 const idx=createUsageIndexer(opts)
 await idx.runPass()
 expect(read().totals.spent).toBe(62)
 add('b','c',+now-20,false)
 // /fork grava uma cópia com outros IDs e conserva o instante original.
 add('copy','c',+now-50,true)
 d.close()
 const old=readFileSync(op)
 expect(await idx.audit()).toMatchObject([{engine:'opencode',files:1,delta:0}])
 await idx.runPass();await createUsageIndexer(opts).runPass()
 expect(readFileSync(op)).toEqual(old)
 recordReported(db,'opencode',{source:'engine',value:.2,unit:'USD'},now)
 expect(read().totals).toMatchObject({input:60,output:21,cacheWrite:12,cacheRead:42,reasoning:6})
 expect(read().reported).toEqual([{engine:'opencode',source:'engine',unit:'USD',value:.4}])
 expect(read().engines?.rows[0]).toMatchObject({tokens:135,api:null,subagent:45})
 expect(read().terminals[0].projectIds).toHaveLength(1)
})
it('um motor usado sem medidor entra na cobertura, sem custo inventado ou previsão',async()=>{
 const {read,db,id,store,dir}=fixture()
 const hour=now.toISOString().slice(0,13)
 store.commitSlice({path:'a',size:1,mtimeMs:1,offset:1,parser:null,engine:'codex'},[{row:{engine:'codex',hour,cwd:dir,model:'gpt-5',input:10,output:2,cacheRead:4,cacheWrite:0,reasoning:1}}])
 recordActivity(db,'acp-demo',id,'tab',now)
 recordReported(db,'acp-demo',{source:'engine',value:4,unit:'credits'},now)
 const r=read()
 expect(r.engines).toMatchObject({measured:1,used:2})
 expect(r.engines?.rows.find(e=>e.engine==='acp-demo')).toMatchObject({tokens:null,api:null})
 const f=createFinance(db,()=>+now)
 f.add({kind:'budget',zone:'UTC',name:'A',period:'month',limit:10,unit:'tokens',engine:'acp-demo',block:true})
 const s=(await f.summary('7d','UTC'))
 expect(s.budgets[0]).toMatchObject({partial:true,value:null,held:false})
 expect(s.compare.find(e=>e.engine==='acp-demo')).toMatchObject({tokens:null,partial:true})
 expect(s.forecast).toBeNull()
 expect(exportCsv(s)).toContain('credits')
})
it('conferência relê o arquivo sintético, detecta a diferença e não expõe caminhos nem corpo',async()=>{
 const {opts,files,dir,db}=fixture()
 writeFileSync(files('case'),JSON.stringify({type:'usage.record',usage:{inputOther:5,output:3},time:+now,content:'NÃO DIVULGAR'})+'\n')
 const idx=createUsageIndexer(opts)
 await idx.runPass()
 expect((await idx.audit())[0]).toMatchObject({engine:'kimi',files:1,delta:0})
 db.exec("UPDATE usage_v2_hourly SET input=input+7 WHERE engine='kimi'")
 const rows=await idx.audit()
 expect(rows[0].delta).toBe(7)
 expect(JSON.stringify(rows)).not.toContain(dir)
 expect(JSON.stringify(rows)).not.toContain('NÃO DIVULGAR')
})
it('uma automação reúne duas etapas e não volta como tarefa nem aumenta o total do motor',()=>{
 const {db,id,read,store,dir}=fixture()
 const hour=now.toISOString().slice(0,13)
 store.commitSlice({path:'x',size:1,mtimeMs:1,offset:1,parser:null,engine:'kimi'},[{row:{engine:'kimi',hour,cwd:dir,model:'k',input:10,output:20,cacheRead:2,cacheWrite:0,reasoning:0}}])
 db.exec('CREATE TABLE IF NOT EXISTS flow_effects(task INTEGER PRIMARY KEY,run TEXT,name TEXT)')
 for(const i of [1,2,3]){
   db.prepare("INSERT INTO tasks(id,description,to_project_id,to_engine,status,spent_tokens,updated_at) VALUES(?,'demo',?,'kimi','completed',10,datetime(?))").run(i,id,now.toISOString())
   if(i!==3)db.prepare("INSERT INTO flow_effects VALUES(?,'run',?)").run(i,'step'+i)
 }
 const r=read()
 expect(r.engines?.rows[0].groups.filter(g=>g.kind!=='project')).toEqual(expect.arrayContaining([
   {kind:'workflow',id:'run',spent:20},{kind:'task',id:'3',spent:10}]))
 expect(r.engines?.rows[0].groups.filter(g=>g.kind==='task')).toHaveLength(1)
 expect(r.totals.spent).toBe(30)
})
it('uma medição diária antiga não entra de novo quando chega o contador nativo',async()=>{
 const {files,db,opts,read}=fixture()
 const {createEngineUsageService}=await import('../src/engine-usage.js')
 createEngineUsageService(db,()=>now).record('kimi',{input:32,output:9,cachedInput:12,reasoning:0,total:41})
 expect(read().engines?.rows[0]).toMatchObject({engine:'kimi',tokens:53})
 expect(read().terminals[0].projectIds).toEqual([])
 writeFileSync(files('replacement'),JSON.stringify({time:+now,type:'usage.record',
   usage:{inputOther:30,inputCacheCreation:2,inputCacheRead:12,output:9}})+'\n')
 await createUsageIndexer(opts).runPass()
 expect(read().engines?.rows[0]).toMatchObject({engine:'kimi',tokens:53})
 expect(read().terminals[0].names).toEqual(['Demo'])
 expect((await createFinance(db,()=>+now).summary('7d','UTC')).compare[0].tokens).toBe(53)
})
it('um turno antigo sem contador continua presente no relatório e no orçamento',async()=>{
 const {db,read,id}=fixture()
 db.prepare(`INSERT INTO undo_turns(local_id,project_id,engine,origin,snapshot,started_at)
  VALUES('x',?,'custom','operator','{}',datetime(?))`).run(id,now.toISOString())
 expect(read().engines).toMatchObject({used:1,measured:0,rows:[{engine:'custom',tokens:null}]})
 const finance=createFinance(db,()=>+now)
 finance.add({kind:'budget',zone:'UTC',name:'B',period:'week',limit:2,unit:'USD',project:id,block:true})
 expect((await finance.summary('7d','UTC')).budgets[0]).toMatchObject({partial:true,value:null,held:false})
})
it('a cobrança sem tokens identifica dia, motor, projeto e aba e não vira tarifa',()=>{
 const {read,db,id}=fixture()
 const tab=db.prepare("SELECT tab_id FROM terminal_tabs WHERE project_id=? AND engine='kimi'").pluck().get(id) as string
 recordActivity(db,'kimi',id,tab,now)
 recordReported(db,'kimi',{source:'provider',unit:'credits',value:3},now,{project:id,tab})
 const engine=read().engines!.rows[0]
 expect(engine.tokens).toBeNull()
 expect(engine.days).toMatchObject([{date:'2026-12-19',tokens:null,charges:[{unit:'credits',value:3}]}])
 // Com uma aba só do motor, a linha da aba repetiria a do projeto.
 const charged=(kind:string)=>expect.objectContaining({kind,spent:null,charges:[{source:'provider',unit:'credits',value:3}]})
 expect(engine.groups).toEqual([charged('project')])
 expect(read().cost.total).toBe(0)
 // Com uma segunda aba do motor, ainda que parada, ela volta a dizer qual das duas gastou.
 extra(db,id,'kimi','Revisor')
 expect(read().engines!.rows[0].groups).toEqual([charged('project'),charged('tab')])
})
it('a aba só aparece ao lado do projeto quando diz algo a mais',()=>{
 const {db,id,dir,store,read}=fixture()
 const ps=createProjectsService(db),hour=now.toISOString().slice(0,13)
 const tabOf=(project:number)=>db.prepare("SELECT tab_id FROM terminal_tabs WHERE project_id=? AND engine='kimi' AND state!='removed'").pluck().get(project) as string
 const spend=(project:number,tab:string,cwd:string,input:number)=>{
   recordActivity(db,'kimi',project,tab,now)
   store.commitSlice({path:tab+input,size:1,mtimeMs:1,offset:1,parser:null,engine:'kimi'},[{row:{engine:'kimi',hour,cwd,model:'k',input,output:0,cacheRead:0,cacheWrite:0,reasoning:0}}])
 }
 const lines=()=>read().engines!.rows[0].groups.map(g=>g.kind+' '+g.id.replace(/[0-9a-f]{8}$/,'#'))
 spend(id,tabOf(id),dir,10)
 expect(lines()).toEqual(['project Demo'])
 // Uma aba removida que gastou no período ainda é outra aba.
 const old=extra(db,id,'kimi','Antiga')
 spend(id,old,dir,5)
 db.prepare("UPDATE terminal_tabs SET state='removed' WHERE tab_id=?").run(old)
 expect(lines()).toEqual(expect.arrayContaining(['project Demo','tab Demo / kimi / #','tab Demo / Antiga / #']))
 db.prepare('DELETE FROM usage_activity WHERE tab=?').run(old)
 expect(lines()).toEqual(['project Demo'])
 // Dois projetos com o mesmo nome somam numa linha só: sem as abas, não dá para saber qual é qual.
 const other=ps.create({name:'Demo',path:mkdtempSync(join(tmpdir(),'usage-f2-')),engines:['kimi']})
 clean.push(()=>rmSync(other.path,{recursive:true,force:true}))
 spend(other.id,tabOf(other.id),other.path,7)
 expect(lines().filter(l=>l.startsWith('tab'))).toHaveLength(2)
})
it('uma pasta de dois projetos mantém a aba de cada um, porque o projeto soma os dois',()=>{
 const {db,id,dir,store,read}=fixture()
 const other=createProjectsService(db).create({name:'Vizinho',path:dir,engines:['kimi']}).id
 const hour=now.toISOString().slice(0,13)
 store.commitSlice({path:'p',size:1,mtimeMs:1,offset:1,parser:null,engine:'kimi'},[{row:{engine:'kimi',hour,cwd:dir,model:'k',input:10,output:0,cacheRead:0,cacheWrite:0,reasoning:0}}])
 const tab=(project:number,name:string,spent:number)=>({tabId:db.prepare("SELECT tab_id FROM terminal_tabs WHERE project_id=? AND engine='kimi'").pluck().get(project) as string,
   engine:'kimi',project:name,name:'kimi',totals:{input:spent,output:0,cacheRead:0,cacheWrite:0,reasoning:0,spent},coverage:{} as never,usd:0,parts:[]})
 const ledger=engineLedger(db,hour,hour,h=>h.slice(0,10))
 const groups=(rows:{names:string[];byEngine:Record<string,{spent:number}>}[])=>ledger.finish([tab(id,'Demo',4),tab(other,'Vizinho',6)],rows).rows[0].groups.map(g=>[g.kind,g.spent])
 expect(read().terminals[0].names).toEqual(['Demo','Vizinho'])
 expect(groups([{names:['Demo','Vizinho'],byEngine:{kimi:{spent:10}}}])).toEqual([['project',10],['tab',4],['tab',6]])
})
it('o leitor que abrir a base antes de existir o detalhamento de cobrança conserva os totais',()=>{
 const {db,read}=fixture()
 recordReported(db,'acp-demo',{unit:'credits',value:2,source:'engine'},now)
 db.exec('DROP TABLE usage_charge_place; DROP TABLE usage_native_reported; DROP TABLE usage_activity')
 expect(read().reported).toEqual([{engine:'acp-demo',source:'engine',unit:'credits',value:2}])
})

it('amostra exclui mensagens cujo original não foi sorteado, sem ocultar uma diferença real',async()=>{
 const {opts,db}=fixture()
 const dir=join(opts.claudeProjectsDir,'p')
 mkdirSync(dir,{recursive:true})
 const msg=(id:string,out:number)=>JSON.stringify({type:'assistant',timestamp:now.toISOString(),requestId:'r'+id,
  message:{id,model:'m',usage:{input_tokens:10,output_tokens:out}}})+'\n'
 const original=join(dir,'a.jsonl')
 writeFileSync(original,msg('1',2)+msg('1',5)+msg('2',1))
 writeFileSync(join(dir,'b.jsonl'),msg('1',2)+msg('1',5)+msg('3',2))
 writeFileSync(join(dir,'c.jsonl'),msg('1',2)+msg('2',1)+msg('3',2))
 writeFileSync(join(dir,'d.jsonl'),msg('4',3))
 const idx=createUsageIndexer(opts)
 await idx.runPass()
 // A cópia fora da amostra também pode fornecer o contador final de uma mensagem.
 const sample=(file:string)=>db.prepare('UPDATE usage_v2_files SET mtime_ms=CASE WHEN path=? THEN 0 ELSE 1 END').run(file)
 sample(original)
 expect((await idx.audit())[0]).toMatchObject({engine:'claude',files:3,delta:0,copies:4})
 db.exec("UPDATE usage_v2_claude SET input=input+9 WHERE file=(SELECT id FROM usage_v2_files WHERE path LIKE '%/d.jsonl')")
 expect((await idx.audit())[0].delta).toBe(9)
 db.exec("UPDATE usage_v2_claude SET input=input-9 WHERE file=(SELECT id FROM usage_v2_files WHERE path LIKE '%/d.jsonl')")
 appendFileSync(join(dir,'c.jsonl'),msg('1',11))
 await idx.runPass()
 sample(join(dir,'c.jsonl'))
 expect((await idx.audit())[0]).toMatchObject({delta:0,copies:1})
})
it('amostra desconta uma cópia do Kimi e preserva a mensagem nova do mesmo arquivo',async()=>{
 const {opts,db,files}=fixture()
 const row=(id:string)=>JSON.stringify({type:'usage.record',requestId:id,time:+now,usage:{inputOther:5,output:2}})+'\n'
 const original=files('first')
 writeFileSync(original,row('a'))
 const idx=createUsageIndexer(opts)
 await idx.runPass()
 for(const name of ['next','other','more'])writeFileSync(files(name),row('a')+row(name))
 await idx.runPass()
 db.prepare('UPDATE usage_v2_files SET mtime_ms=0 WHERE path=?').run(original)
 expect(await idx.audit()).toEqual([{engine:'kimi',files:3,delta:0,copies:3}])
})

it('compara só o prefixo indexado, mesmo se a última linha acabar depois, sem atualizar o índice',async()=>{
 const {opts,store,db}=fixture()
 const dir=join(opts.claudeProjectsDir,'p')
 mkdirSync(dir,{recursive:true})
 mkdirSync(opts.codexSessionsDir,{recursive:true})
 const claude=join(dir,'a.jsonl'),codex=join(opts.codexSessionsDir,'a.jsonl')
 const msg=(id:string)=>JSON.stringify({type:'assistant',timestamp:now.toISOString(),
  message:{id,model:'m',usage:{input_tokens:11,output_tokens:3}}})+'\n'
 const event=(n:number)=>JSON.stringify({type:'event_msg',timestamp:now.toISOString(),payload:{type:'token_count',
  info:{last_token_usage:{input_tokens:19,output_tokens:4},total_token_usage:{input_tokens:19*n,output_tokens:4*n,total_tokens:23*n}}}})+'\n'
 writeFileSync(claude,msg('1')+msg('2').slice(0,-1))
 writeFileSync(codex,event(1))
 const idx=createUsageIndexer(opts)
 await idx.runPass()
 const before=[store.file(claude),store.file(codex)]
 appendFileSync(claude,'\n'+msg('3'))
 appendFileSync(codex,event(2))
 expect(await idx.audit()).toMatchObject([{engine:'claude',files:1,delta:0},{engine:'codex',files:1,delta:0}])
 expect([store.file(claude),store.file(codex)]).toEqual(before)
 db.exec("UPDATE usage_v2_claude SET input=input-3; UPDATE usage_v2_hourly SET input=input-4 WHERE engine='codex'")
 expect(await idx.audit()).toMatchObject([{delta:-3},{delta:-4}])
})
it('separa arquivos truncados, substituídos ou trocados durante a conferência dos que ainda podem ser conferidos',async()=>{
 const {opts,db}=fixture()
 const dir=join(opts.claudeProjectsDir,'p')
 mkdirSync(dir,{recursive:true})
 const paths=['a','b','c'].map(x=>join(dir,x+'.jsonl'))
 const [a,b,c]=paths
 for(const path of paths)writeFileSync(path,JSON.stringify({type:'assistant',timestamp:now.toISOString(),
   message:{id:path,model:'m',usage:{input_tokens:11,output_tokens:3}}})+'\n')
 const idx=createUsageIndexer(opts)
 await idx.runPass()
 writeFileSync(a,'{}\n')
 const bytes=readFileSync(b)
 renameSync(b,b+'.old');writeFileSync(b,bytes)
 db.prepare('UPDATE usage_v2_claude SET input=input-5 WHERE file=(SELECT id FROM usage_v2_files WHERE path=?)').run(c)
 expect(await idx.audit()).toMatchObject([{engine:'claude',changed:2,files:1,delta:-5}])
 let replaced=false
 const checker=createUsageIndexer({...opts,sliceBytes:40,yieldNow:async()=>{
   if(!replaced){replaced=true;const body=readFileSync(c);renameSync(c,c+'.old');writeFileSync(c,body)}
 }})
 expect(await checker.audit()).toMatchObject([{engine:'claude',changed:3,files:0,delta:null}])
})

it('dias de atividade anteriores à medição não duplicam o dia medido',()=>{
 const {db,read,id}=fixture()
 db.exec("INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input) VALUES (1,'2026-12-19T12','codex','gpt-5.6-sol','',100)")
 for(const day of [18,19])recordActivity(db,'codex',id,null,new Date('2026-12-'+day+'T12:00Z'))
 expect(read().engines!.rows[0].days).toEqual([{date:'2026-12-18',tokens:null},{date:'2026-12-19',tokens:100}])
})
it.each(['passos','independentes','interrompida'])('OpenCode incremental %s',async mode=>{
 const {db,op,store,read}=fixture()
 const d=new Database(op)
 clean.push(()=>d.close())
 d.exec("create table session(id,directory,parent_id);create table message(id,session_id,time_created,data);create table part(id,message_id,data);insert into session values('a','/a',null),('b','/b',null)")
 const tokens=(input:number)=>({input,output:0,reasoning:0,cache:{read:0,write:0}})
 const at=+now-3600000
 const add=(id:number,s='a')=>d.prepare('insert into message values(?,?,?,?)').run(id,s,at,JSON.stringify({role:'assistant',time:{created:at},tokens:tokens(10),cost:0.1}))
 const {readOpenCode}=await import('../src/usage-index/native.js')
 const pass=()=>readOpenCode(op,store,()=>false,async()=>{})
 add(1)
 if(mode==='interrompida'){
   d.transaction(()=>{for(let i=2;i<=261;i++)add(i)})()
   for(let i=0;i<3;i++)await readOpenCode(op,store,()=>true,async()=>{})
   expect(store.file(op)?.offset).toBe(261)
   expect(read().totals.input).toBe(2610)
   return
 }
 await pass()
 if(mode==='passos'){
   for(const n of [4,6])d.prepare('insert into part values(?,?,?)').run(n,1,JSON.stringify({type:'step-finish',tokens:tokens(n),cost:n/100}))
 }else add(2,'b')
 await pass()
 const expected=mode==='passos'?10:20
 expect(read().totals.input).toBe(expected)
 expect(db.prepare('select sum(value) from usage_native_reported').pluck().get()).toBeCloseTo(expected/100)
 expect(db.prepare('select sum(input) from usage_portions').pluck().get()).toBe(expected)
})
