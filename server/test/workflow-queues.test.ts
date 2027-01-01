import {it, expect} from 'vitest'
import {tmpdir} from 'node:os'
import {openDb} from '../src/db.js'
import {createProjectsService} from '../src/projects.js'
import {createTasksService} from '../src/tasks.js'
import {createWorkflows} from '../src/workflows.js'
import {tabsFor} from '../src/tabs/store.js'
import type {FlowUnit} from '../../shared/workflows.js'

it.each([17,91,271,808])('filas, filhos, pausas e reabertura com semente %i',seed=>{
  let x=seed*2654435761>>>0
  function draw(n:number){
    x^=x<<13;x^=x>>>17;x^=x<<5
    return Math.floor((x>>>0)*n/4294967296)
  }
  const db=openDb(':memory:')
  const project=createProjectsService(db).create({name:'Demo',path:tmpdir(),engines:['claude']}).id
  const scope={project,owner:1}, tasks=createTasksService(db)
  const tabId=tabsFor(db,project)[0].tabId
  let now=Date.UTC(2027,0,1)
  const open=()=>createWorkflows(db,{now:()=>now,allowed:()=>true,enqueue(q,link){
    const task=tasks.create(null,project,q.text,'queued',null,undefined,{
      requestedTabId:q.requestedTabId,requestedEngine:q.requestedEngine})
    link!(task.id)
    return task
  }})
  let w=open()
  try{
    const queues=['A','B','C'].map(name=>({name,limit:1+draw(2)}))
    function save(name:string,index:number,units:FlowUnit[]){
      return w.save(scope,{name,budget:100000,cron:'',queue:queues[index],concurrency:2,
        steps:units.map((u,i)=>({...u,success:i+1<units.length?i+2:0,failure:i+1<units.length&&draw(2)?i+2:0}))})
    }
    const agent={kind:'agent',tabId,text:'tarefa'} as const
    const leaves=queues.map((_,i)=>save('filho'+i,i,[agent]))
    const parents=queues.map((_,i)=>save('pai'+i,i,[
      {kind:'parallel',text:'grupo',members:[
        {kind:'invoke',text:'filho',flowId:leaves[(i+1)%3].id},
        {kind:'wait',text:'espera',ms:1000+draw(4000)}]},
      {...agent,timeoutMs:5000+draw(20000)}
    ]))
    for(const p of parents)for(let i=0;i<2;i++)w.start(scope,p.id,1,p.name+i)
    const delivered=new Set<string>()
    const pending=db.prepare(`SELECT t.id,t.status,e.run,e.name FROM tasks t JOIN flow_effects e ON e.task=t.id
      WHERE t.status IN ('queued','in_progress') ORDER BY t.id`)
    const overflow=db.prepare(`SELECT pool FROM flow_runs WHERE slot AND pool IS NOT NULL GROUP BY pool
      HAVING count(*)>min(json_extract(snapshot,'$.plan.queue.limit'))`)
    // A pausa libera a vaga, sem interromper o turno já entregue.
    const busy=db.prepare(`SELECT json_extract(r.snapshot,'$.plan.queue.name') AS queue
      FROM flow_runs r JOIN flow_effects e ON e.run=r.id JOIN tasks t ON t.id=e.task
      WHERE r.slot=1 AND t.status='in_progress' GROUP BY queue HAVING count(DISTINCT r.id)>min(r.slots)`)
    const working=db.prepare("SELECT 1 FROM tasks t JOIN flow_effects e ON e.task=t.id WHERE e.run=? AND t.status='in_progress'")
    const ahead=db.prepare(`SELECT s.run FROM flow_steps s JOIN tasks t ON t.id=s.task
      JOIN flow_steps later ON later.run=s.run AND later.step>s.step WHERE t.status='in_progress'`)
    const active=db.prepare('SELECT 1 FROM flow_runs WHERE active=1 LIMIT 1')
    for(let i=0;i<120&&active.get();i++){
      const chaos=i<25
      for(const t of pending.all() as {id:number;status:string;run:string;name:string}[]){
        if(chaos&&draw(2))continue
        if(t.status==='queued'){
          if(!w.accepts(t.id))continue
          const key=t.run+'/'+t.name
          expect(delivered.has(key),key).toBe(false)
          delivered.add(key)
          tasks.markInProgress(t.id)
        }else{
          tasks.setResult(t.id,draw(5)?'completed':'failed','fim',10)
          db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(new Date(now).toISOString().slice(0,19).replace('T',' '),t.id)
        }
      }
      if(i===2||chaos&&!draw(8)){w.dispose();w=open()}
      for(const r of w.list(scope).runs){
        if(r.parent&&r.state!=='uncertain')continue
        if(r.state==='paused')w.decide(scope,r.id,r.revision,'resume')
        else if(chaos&&r.state==='waiting'&&!draw(8))w.decide(scope,r.id,r.revision,'pause')
        else if(!chaos&&r.state==='uncertain'&&!working.get(r.id)){
          const entry=r.journal!.find(e=>e.state==='uncertain')!
          w.decide(scope,r.id,r.revision,'confirm',{name:entry.name})
        }
      }
      now+=1000*(1+draw(4))
      w.tick()
      expect(overflow.get()).toBeUndefined()
      expect(busy.get()).toBeUndefined()
      expect(ahead.get()).toBeUndefined()
    }
    expect(delivered.size).toBeGreaterThan(0)
    expect(active.get()).toBeUndefined()
    expect(db.prepare('SELECT 1 FROM flow_faults').get()).toBeUndefined()
  }finally{w.dispose();db.close()}
})
