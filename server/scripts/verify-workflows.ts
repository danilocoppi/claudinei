// Rode do diretório server com node --import tsx scripts/verify-workflows.ts.
// Só usa bancos novos, um agente sintético e um comando local curto.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import type { FlowStep } from '../../shared/workflows.js'
import { openDb } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { tabsFor } from '../src/tabs/store.js'
import { createTasksService } from '../src/tasks.js'
import { createWorkflows } from '../src/workflows.js'
import { schedule } from '../src/workflows/plan.js'

const common = { text: 'Verificar', success: 0, failure: 0 }
const points = ['event','migration', 'before', 'intent', 'claim', 'agent', 'command', 'result']
function engine(dir: string, point = '') {
  const path = join(dir, 'db')
  const fresh = !existsSync(path)
  const db = openDb(path)
  const project = fresh ? createProjectsService(db).create({name:'Teste',path:dir,engines:['claude']}).id :
    Number(db.prepare('SELECT id FROM projects').pluck().get())
  const scope = {owner:1,project}
  const agent = {...common, kind:'agent',tabId:tabsFor(db,project)[0].tabId} as const
  const tasks = createTasksService(db)
  const effect = () => appendFileSync(join(dir,'effects'),'a')
  const halt = () => {
    writeFileSync(join(dir,'ready'),'')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000)
    throw Error('O processo de teste não foi interrompido')
  }
  db.function('halt',halt)
  if (point === 'migration') {
    db.exec(`CREATE TABLE flow_runs(id TEXT PRIMARY KEY,flow TEXT,owner INTEGER,project INTEGER,revision INTEGER,
      active INTEGER,task INTEGER UNIQUE,snapshot TEXT);
      CREATE UNIQUE INDEX flow_active ON flow_runs(flow) WHERE active=1;
      CREATE TEMP TRIGGER interrupt BEFORE UPDATE ON flow_runs BEGIN SELECT halt(); END;`)
    const r = {...scope,id:randomUUID(),flow:randomUUID(),step:1,state:'approval',task:null,history:[],
      plan:{name:'V1',steps:[{...common,kind:'approval'}],cron:'',budget:1000},revision:1,spent:0,started:1,updated:1,reason:''}
    db.prepare('INSERT INTO flow_runs VALUES(?,?,?,?,1,1,NULL,?)').run(r.id,r.flow,1,project,JSON.stringify(r))
  }
  let authorize: (id:number)=>boolean
  const w = createWorkflows(db,{allowed:()=>true,enqueue:(q,link)=>{
    if (point === 'intent') halt()
    const id = db.transaction(()=>{
      const task = tasks.create(null,project,q.text,'queued',null,undefined,
        {requestedTabId:agent.tabId, requestedEngine:'claude'})
      link!(task.id)
      return task.id
    })()
    if (point !== 'bench') {
      assert(authorize(id))
      if (point === 'claim') halt()
      assert(tasks.markInProgress(id,'claude',agent.tabId))
      effect()
      if (point === 'agent') halt()
      tasks.setResult(id,'completed','ok',1)
    }
    return {id}
  }})
  authorize = w.accepts
  if (point === 'before') db.exec(`CREATE TEMP TRIGGER interrupt BEFORE INSERT ON flow_steps
    WHEN json_extract(NEW.body,'$.state')='intent' BEGIN SELECT halt(); END;`)
  if (point === 'result') db.exec(`CREATE TEMP TRIGGER interrupt BEFORE UPDATE ON flow_runs WHEN EXISTS
    (SELECT 1 FROM flow_steps WHERE run=NEW.id AND json_extract(body,'$.state')='completed')
    BEGIN SELECT halt(); END;`)
  const add = (step: FlowStep, n=1) => {
    const flow = w.save(scope,{name:'Teste',steps:[step],cron:'',budget:1000,concurrency:n})
    if(point==='event'){
      const hook=w.events.add(scope,flow.id,1,{type:'webhook',hourly:10,fields:[]})
      w.events.receive(hook.id,'única',{})
      halt()
    }
    for (let i=0;i<n;i++) w.start(scope,flow.id,1,randomUUID())
  }
  return {agent,add,db,w,scope}
}

async function crash(dir: string, point: string) {
  const child = spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'--child',dir,point],
    {env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH},stdio:'inherit'})
  const exit = new Promise(resolve=>child.once('exit',(_,signal)=>resolve(signal)))
  const until = performance.now()+15000
  const marker = join(dir,point === 'command' ? 'effects' : 'ready')
  try {
    while (!existsSync(marker)) {
      assert(child.exitCode == null && performance.now()<until,'Fronteira não atingida em '+point)
      await delay(5)
    }
  } finally {
    child.kill('SIGKILL')
    assert.equal(await exit,'SIGKILL')
  }
  // Duas partidas. Só antes da intenção ainda cabe uma entrega automática.
  for(let i=0;i<2;i++){
    const {db,w,scope} = engine(dir)
    try {
      for (let n=0;n<4;n++) w.tick()
      const [r] = w.list(scope).runs
      assert.equal(r.state,point==='migration'?'approval':['event','before','result'].includes(point)?'completed':'uncertain',point)
      const effects = join(dir,'effects')
      const count = existsSync(effects) ? readFileSync(effects).length : 0
      assert.equal(count,['migration','intent','claim'].includes(point)?0:1,point)
      if(i) console.log(point,r.state,'efeitos',count)
    } finally { w.dispose();db.close() }
  }
}

function benchmark(dir: string) {
  const {w,agent,add,db,scope} = engine(dir,'bench')
  const scalar = (sql:string) => Number(db.prepare(sql).pluck().get())
  const size = () => Number(db.pragma('page_count',{simple:true}))*Number(db.pragma('page_size',{simple:true}))
  const initial = size()
  const measure = (active:number) => {
    for(let i=0;i<5;i++) w.tick()
    const before = scalar('SELECT total_changes()')
    const samples = Array.from({length:50},()=>{
      const t = performance.now()
      w.tick()
      return performance.now()-t
    }).sort((a,b)=>a-b)
    console.log({ativas:active,paradas:1000,p50ms:+samples[24].toFixed(3),p95ms:+samples[47].toFixed(3),
      alteracoes:scalar('SELECT total_changes()')-before,bytesAdicionais:size()-initial,
      wal:statSync(join(dir,'db-wal')).size})
  }
  try {
    const f=w.save(scope,{name:'Eventos',steps:[agent],budget:100,cron:''})
    for(let i=0;i<50;i++)w.events.add(scope,f.id,1,{type:'webhook',fields:[],hourly:10})
    const sample=Array.from({length:1000},()=>{
      const a=performance.now()
      w.events.drain()
      void w.github.poll()
      return performance.now()-a
    }).sort((a,b)=>a-b)
    assert.equal(scalar('SELECT count(*) FROM flow_events'),0)
    console.log({gatilhos:50,ociosos:1000,p50ms:+sample[499].toFixed(4),p95ms:+sample[949].toFixed(4),bytes:size()-initial})
    db.transaction(()=>{for(let n=0;n<10;n++) add({...common,kind:'wait',ms:7*86400000},100)})()
    assert.equal(scalar('SELECT count(*) FROM flow_runs WHERE slot=1 AND wake>0'),1000)
    measure(0)
    for(let i=11;i<60;i++)w.save(scope,{name:'Plano '+i,steps:[agent],budget:1000,cron:''})
    const start=performance.now(),page=w.board.page(scope)
    assert.equal(page.flows!.length,60)
    assert.equal(page.recent!.length,60)
    const first=performance.now()-start
    const delta=Array.from({length:1000},()=>{
      const t=performance.now()
      assert.deepEqual(w.board.page(scope,{since:page.cursor}),{cursor:page.cursor})
      return performance.now()-t
    }).sort((a,b)=>a-b)
    console.log({planos:60,execucoes:1000,aberturaMs:first,bytes:Buffer.byteLength(JSON.stringify(page)),semMudancaP95:delta[949]})
    db.transaction(()=>add(agent,100))()
    assert.equal(scalar('SELECT count(*) FROM flow_runs WHERE slot=1 AND wake=0'),100)
    measure(100)
  } finally { w.dispose(); db.close() }
}

if (process.argv[2]==='--child') {
  const [, , , dir,point] = process.argv
  const {w,add,agent} = engine(dir,point)
  add(point==='command'?{...common,kind:'command',argv:[process.execPath,'-e',
    "require('fs').appendFileSync('effects','a');setTimeout(()=>{},200)"]}:agent)
  w.tick()
  await delay(30000)
} else {
  const dir = mkdtempSync(join(tmpdir(),'verify-flows-'))
  try {
    process.env.HOME = dir
    process.env.TZ = 'America/New_York'
    delete process.env.CLAUDINEI_WORKFLOWS
    assert.equal(schedule('30 2 * * *',Date.parse('2026-03-08T06:00Z')),Date.parse('2026-03-09T06:30Z'))
    assert.equal(schedule('30 1 * * *',Date.parse('2026-11-01T05:30Z')),Date.parse('2026-11-02T06:30Z'))
    assert.equal(schedule('* 2 * * *',Date.parse('2026-03-08T06:59Z')),Date.parse('2026-03-09T06:00Z'))
    assert.equal(schedule('* * * * *',Date.parse('2026-11-01T06:00Z')),Date.parse('2026-11-01T07:00Z'))
    console.log('Cron na troca de horário de verão verificado')
    for (const point of points) await crash(mkdtempSync(join(dir,'crash-')),point)
    benchmark(mkdtempSync(join(dir,'bench-')))
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
