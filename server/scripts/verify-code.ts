// Ensaio de queda do processo que hospeda o motor e dos filhos isolados.
import {strict as assert} from 'node:assert'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {openDb} from '../src/db.js'
import {createProjectsService} from '../src/projects.js'
import {createWorkflows} from '../src/workflows.js'

function open(dir:string){
  const db=openDb(join(dir,'test.db'))
  const projects=createProjectsService(db)
  const project=projects.list()[0]??projects.create({name:'Demo',engines:['claude'],path:dir})
  const s={owner:1,project:project.id}
  const w=createWorkflows(db,{allowed:()=>true,enqueue:()=>{throw Error('agente inesperado')}})
  return {db,s,w,close:()=>{w.dispose();db.close()}}
}

async function until(ready:()=>boolean,ms=15000){
  const end=performance.now()+ms
  while(!ready()){
    assert(performance.now()<end,'Estado esperado não chegou')
    await wait(10)
  }
}
const read=(p:string)=>{try{return readFileSync(p,'utf8')}catch{return ''}}
function descendants(pid:number):number[]{
  const list=read('/proc/'+pid+'/task/'+pid+'/children').trim().split(/\s+/).map(Number).filter(Boolean)
  return list.flatMap(n=>[n,...descendants(n)])
}
const runtime=(pid:number)=>descendants(pid).filter(n=>read('/proc/'+n+'/cmdline').startsWith('/bin/node\0--permission\0'))
const memory=(pid:number)=>Number(/VmRSS:\s+(\d+)/.exec(read('/proc/'+pid+'/status'))?.[1]??0)
async function launch(dir:string,point:string){
  const {db,w,s}=open(dir)
  mkdirSync(join(dir,'out'))
  const code=`import {flow} from 'claudinei'
import {writeFile} from 'node:fs/promises'
export default flow({name:'exemplo',version:1,permissions:{write:['out']}},async f=>{
  const value=await f.step('gravar',async()=>{
    await writeFile('out/prova','uma')
    ${point==='effect'||point==='worker'?'while(true){}':''}
    return 7
  })
  return f.stop(String(value))
})`
  const d=await w.code.draft(s,{'index.ts':code})
  assert(!d.issue,JSON.stringify(d.issue))
  const f=w.code.approve(s,d.id,d.hash)
  db.function('halt',()=>{
    writeFileSync(join(dir,'halt'),'1')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000)
    throw Error('Sem interrupção')
  })
  if(point==='before')db.exec(`CREATE TEMP TRIGGER pause BEFORE INSERT ON flow_steps
    WHEN json_extract(NEW.body,'$.state')='intent' BEGIN SELECT halt(); END`)
  if(point==='intent'||point==='result')db.exec(`CREATE TEMP TRIGGER pause BEFORE UPDATE ON flow_runs WHEN EXISTS
    (SELECT 1 FROM flow_steps WHERE run=NEW.id AND json_extract(body,'$.state')='${point==='intent'?'intent':'completed'}')
    BEGIN SELECT halt(); END`)
  w.start(s,f.id,1,randomUUID())
  writeFileSync(join(dir,'started'),'1')
  if(point==='worker'||point==='compute'){
    await until(()=>['paused','uncertain'].includes(w.list(s).runs[0].state)||!!db.prepare("SELECT 1 FROM flow_runs WHERE json_extract(snapshot,'$.backoff')>0").get())
    writeFileSync(join(dir,'halt'),'1')
  }
  await wait(15000)
}

async function crash(dir:string,point:string){
  const proc=spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'--child',dir,point],
    {env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH},stdio:['ignore','ignore','inherit']})
  const exit=new Promise(resolve=>proc.once('exit',(_,signal)=>resolve(signal)))
  const output=join(dir,'out','prova')
  try{
    if(point==='worker'||point==='compute'){
      let node=0
      await until(()=>{
        if(point==='worker'&&!existsSync(output))return false
        // O primeiro filho verifica. O segundo reexecuta a fonte aprovada.
        if(point==='compute'&&!existsSync(join(dir,'started')))return false
        node=runtime(proc.pid!)[0]
        return !!node
      })
      process.kill(node,'SIGKILL')
    }
    await until(()=>existsSync(point==='effect'?output:join(dir,'halt')))
  }finally{
    proc.kill('SIGKILL')
    assert.equal(await exit,'SIGKILL')
  }
  for(let i=0;i<2;i++){
    const {w,s,close}=open(dir)
    try{
      const expected=point==='before'||point==='result'||point==='compute'?'completed':'uncertain'
      await until(()=>{w.tick();return w.list(s).runs[0]?.state===expected})
      const r=w.list(s).runs[0]
      if(expected==='completed')assert.equal(r.journal?.at(-1)?.result,'7')
      if(point==='intent')assert(['','uma'].includes(read(output)))
      else assert.equal(read(output),'uma')
      if(i)console.log(point,expected,existsSync(output)?1:0)
    }finally{close()}
  }
}

async function load(dir:string){
  const {s,w,db,close}=open(dir)
  try{
    const d=await w.code.draft(s,{'index.ts':`import {flow} from 'claudinei'
      export default flow({name:'carga',version:1,concurrency:50},async f=>{await f.wait('aguardar','1 day')})`})
    const flow=w.code.approve(s,d.id,d.hash)
    const baseline=memory(process.pid)
    const start=performance.now()
    for(let i=0;i<50;i++)w.start(s,flow.id,1,randomUUID())
    let peak=0,rss=0,total=0
    await until(()=>{
      const pids=runtime(process.pid)
      peak=Math.max(peak,pids.length)
      rss=Math.max(rss,pids.reduce((v,pid)=>v+memory(pid),0))
      total=Math.max(total,descendants(process.pid).length)
      return db.prepare('SELECT count(*) FROM flow_steps').pluck().get()===50
    },60000)
    assert.equal(w.list(s).runs.filter(r=>r.state==='waiting').length,50)
    assert(peak>0 && peak<=2)
    console.log('50',JSON.stringify({ms:Math.round(performance.now()-start),nodes:peak,processes:total,
      childKiB:rss,serverDeltaKiB:memory(process.pid)-baseline,waiting:runtime(process.pid).length}))
    const ids=[flow.id]
    for(let i=0;i<3;i++){
      const d=await w.code.draft(s,{'index.ts':"import {flow} from 'claudinei'\nexport default flow({name:'rajada',version:1,concurrency:50},async f=>f.stop('ok'))"})
      ids.push(w.code.approve(s,d.id,d.hash).id)
    }
    const at=performance.now()
    for(let i=0;i<150;i++)w.start(s,ids[1+i%3],1,randomUUID())
    await until(()=>{
      w.tick()
      return db.prepare("SELECT count(*) FROM flow_runs WHERE json_extract(snapshot,'$.state')='completed'").pluck().get()===150
    },90000)
    console.log('150 concluídas',Math.round(performance.now()-at),'ms')
  }finally{close()}
}
async function go(){
  if(process.argv[2]==='--child')return launch(process.argv[3],process.argv[4])
  const dir=mkdtempSync(join(tmpdir(),'code-test-'))
  try{
    for(const p of ['before','intent','effect','result','worker','compute','load']){
      const root=join(dir,p)
      mkdirSync(root)
      if(p==='load')await load(root)
      else await crash(root,p)
    }
  }finally{rmSync(dir,{force:true,recursive:true})}
}
void go().catch(e=>{console.error(e);process.exitCode=1})
