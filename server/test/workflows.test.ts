import { it,expect,afterEach,vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.js'
import { tabsFor } from '../src/tabs/store.js'
import { createProjectsService } from '../src/projects.js'
import { createTasksService } from '../src/tasks.js'
import { createWorkflows } from '../src/workflows.js'
import type { AgentRequest } from '../src/routes/orchestrator.js'
import type { Plan } from '../../shared/workflows.js'

const cleanup:(()=>void)[]=[]
afterEach(()=>cleanup.splice(0).forEach(fn=>fn()))
function context(){
  const db=openDb(':memory:')
  cleanup.push(()=>db.close())
  const project=createProjectsService(db).create({name:'Oficina',path:tmpdir(),engines:['claude','codex']})
  const tabs=tabsFor(db,project.id)
  const plan:Plan={name:'Entrega',budget:1000,cron:'',steps:[
    {kind:'agent',tabId:tabs[0].tabId,text:'Prepare',success:2,failure:0},
    {kind:'approval',text:'Aceitar?',success:3,failure:0},
    {kind:'agent',tabId:tabs[1].tabId,text:'Revise',success:0,failure:0},
  ]}
  let allowed=true, now=Date.now()
  const tasks=createTasksService(db)
  const sent:AgentRequest[]=[]
  const init=()=>createWorkflows(db,{allowed:()=>allowed, now:()=>now,enqueue:(q,link)=>{
    sent.push(q)
    return db.transaction(()=>{
      const task=tasks.create(null,project.id,q.text,'queued',null,undefined,{requestedTabId:q.requestedTabId,requestedEngine:q.requestedEngine})
      link!(task.id)
      return task
    })()
  }})
  const w=init()
  const scope={owner:1,project:project.id}
  const save=()=>w.save(scope,plan)
  return {db,w,scope,save,plan,tasks,sent,init,run:()=>w.list(scope).runs[0],advance:()=>{now+=61000},revoke:()=>{allowed=false}}
}
it('preserva versão, vínculo e aprovação após reiniciar e não duplica o clique',()=>{
  const {w,scope,save,plan,tasks,sent,init,run}=context()
  const flow=save(),op=randomUUID()
  w.start(scope,flow.id,1,op)
  w.start(scope,flow.id,1,op)
  expect(sent).toHaveLength(1)
  w.save(scope,{...plan,name:'Outra'},flow.id,1)
  tasks.setResult(run().task!,'completed','OK',12)
  const next=init()
  next.tick()
  expect(run()).toMatchObject({state:'approval',spent:12,plan:{name:'Entrega'}})
  const r=run()
  next.decide(scope,r.id,r.revision,'approve')
  expect(()=>next.decide(scope,r.id,r.revision,'approve')).toThrow()
  expect(sent[1].requestedEngine).toBe('codex')
  expect(sent[1].text).toContain('OK')
  tasks.setResult(run().task!,'completed','Feito',4)
  next.tick()
  expect(run()).toMatchObject({state:'completed',spent:16})
  expect(sent).toHaveLength(2)
})
it('recusa ciclos, aba alheia, credencial e ação de outro dono',()=>{
  const {w,scope,plan,save,run}=context()
  for(const patch of [{failure:1},{tabId:randomUUID()},{text:'ghp_'+'FaKe29'.repeat(6)}]){
    const bad=structuredClone(plan)
    Object.assign(bad.steps[0],patch)
    expect(()=>w.save(scope,bad)).toThrow()
  }
  w.start(scope,save().id,1,randomUUID())
  const r=run()
  expect(()=>w.decide({...scope,owner:2},r.id,r.revision,'cancel')).toThrow()
  expect(w.list({...scope,owner:2}).runs).toHaveLength(0)
})
it('cancela na fila e não continua após cancelamento',()=>{
  const {w,scope,save,tasks,sent,run}=context()
  w.start(scope,save().id,1,randomUUID())
  const r=run()
  w.decide(scope,r.id,r.revision,'cancel')
  expect(tasks.get(r.task!)?.status).toBe('failed')
  w.tick()
  expect(run().state).toBe('cancelled')
  expect(sent).toHaveLength(1)
})
it('executa uma ocorrência por vez e não ignora o orçamento ou perda de acesso',()=>{
  const {w,scope,plan,save,advance,run,tasks,sent,revoke}=context()
  plan.cron='* * * * *'
  save()
  advance();w.tick();w.tick()
  advance();w.tick()
  expect(sent).toHaveLength(1)
  tasks.setResult(run().task!,'completed','OK',1100)
  w.tick()
  expect(run().reason).toBe('budget')
  revoke();advance();w.tick()
  expect(sent).toHaveLength(1)
})
it('usa o desvio de falha e exige decisão explícita',()=>{
  const {w,scope,plan,save,tasks,run,sent}=context()
  plan.steps[0].failure=2
  w.start(scope,save().id,1,randomUUID())
  tasks.setResult(run().task!,'failed','Erro')
  w.tick()
  const r=run()
  expect(r.state).toBe('approval')
  w.decide(scope,r.id,r.revision,'deny')
  expect(run().state).toBe('failed')
  expect(sent).toHaveLength(1)
})
it('pausa retira o trabalho ainda não entregue e a retomada liga uma única tarefa nova',()=>{
  const {w,scope,save,tasks,run,sent}=context()
  const first=w.start(scope,save().id,1,randomUUID())
  const hold=w.decide(scope,first.id,first.revision,'pause')
  expect(tasks.get(first.task!)?.status).toBe('failed')
  w.tick()
  expect(run().task).toBeNull()
  const resumed=w.decide(scope,first.id,hold.revision,'resume')
  expect(resumed.task).not.toBe(first.task)
  expect(sent).toHaveLength(2)
})
it('a decisão mostra o resultado filtrado, sem guardar outra cópia dele no histórico',()=>{
  const {w,scope,save,run,tasks,db}=context()
  const first=w.start(scope,save().id,1,randomUUID())
  const marker='ghp_'+'FaKe29'.repeat(6)
  tasks.setResult(first.task!,'completed','Parecer de teste '+marker,12)
  w.tick()
  expect(run().evidence).toContain('Parecer de teste')
  expect(run().evidence).not.toContain(marker)
  expect(db.prepare('SELECT snapshot FROM flow_runs').pluck().get()).not.toContain('Parecer de teste')
})
it('não entrega se o acesso acaba enquanto a tarefa aguarda na fila',()=>{
  const {w,scope,save,tasks,run,revoke}=context()
  const first=w.start(scope,save().id,1,randomUUID())
  revoke()
  expect(w.accepts(first.task!)).toBe(false)
  expect(tasks.get(first.task!)?.status).toBe('failed')
  expect(run().reason).toBe('disabled')
})
it('aguarda o turno entregue sem repetir e desconta a pausa do prazo',()=>{
  const {w,scope,save,tasks,run,sent,advance,plan}=context()
  const first=w.start(scope,save().id,1,randomUUID())
  const target=plan.steps[0]
  if(target.kind!=='agent')throw Error()
  expect(tasks.markInProgress(first.task!,'claude',target.tabId)).toBe(true)
  const paused=w.decide(scope,first.id,first.revision,'pause')
  tasks.setResult(first.task!,'completed','OK',10)
  w.tick()
  expect(run().state).toBe('paused')
  const gate=w.decide(scope,paused.id,paused.revision,'resume')
  expect(gate.state).toBe('approval')
  expect(sent).toHaveLength(1)
  w.decide(scope,gate.id,gate.revision,'pause')
  for(let i=0;i<1440;i++)advance()
  w.tick()
  expect(run().state).toBe('paused')
  expect(w.decide(scope,gate.id,run().revision,'resume').state).toBe('approval')
})
it('desligar impede novos fluxos, preserva o plano e cancela o envio ainda em fila',()=>{
  const {w,scope,save,tasks,run}=context()
  const first=w.start(scope,save().id,1,randomUUID())
  vi.stubEnv('CLAUDINEI_WORKFLOWS','0')
  try {
    expect(()=>save()).toThrow()
    w.tick()
    expect(w.list(scope).enabled).toBe(false)
    expect(w.list(scope).flows).toHaveLength(1)
    expect(run().reason).toBe('disabled')
    expect(tasks.get(first.task!)?.status).toBe('failed')
    expect(run().state).toBe('paused')
    vi.stubEnv('CLAUDINEI_WORKFLOWS','1')
    w.tick()
    expect(run().state).toBe('waiting')
    expect(run().task).not.toBe(first.task)
  }finally{vi.unstubAllEnvs()}
})
