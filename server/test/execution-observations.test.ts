import { expect, it } from 'vitest'
import { action, emptyProgress, type AgentProgress } from '../../shared/subagent-progress.js'
import { backgroundObservation, executionRegistry, freshness, hermesObservation, nativeObservation,
  type Signal, type ObservationStamp } from '../../shared/execution-observations.js'
import type { Task } from '../src/tasks.js'

const parent = {projectId:2,tabId:'tab',localId:'local',generation:'exec'}
const tick = (sequence:number, via:ObservationStamp['via']='event') => ({sequence,via})
const child:AgentProgress = {...emptyProgress('call'),description:'Mesmo nome',taskId:'t',runId:'z'}
const bg = {id:'t',description:'Mesmo nome',taskType:'local_agent',prompt:'oculto',type:''}
const shell = {...bg,taskType:'local_bash'}
const task = {id:7,description:'Mesmo nome',status:'in_progress',fromTabId:'tab',requestedTabId:'pedida',toTabId:'real',
  parentTaskId:6,updatedAt:'2026-01-01 00:00:00',result:'oculto'} as Task
const read = action('a','Bash',{command:'npm test secreto'},'started')
const plan = [{id:'x',name:'Teste',status:'done' as const},{id:'y',name:'Pare',status:'blocked' as const}]
const registry = (...signals:Signal[]) => executionRegistry(signals)

it('mantém dois filhos homônimos isolados por id e pela execução do pai',()=>{
  const p = nativeObservation(parent,child,tick(2))
  const another = nativeObservation(parent,{...child,taskId:'outro',id:'outra'},tick(2))
  const s = registry(p,another,...['generation','localId','projectId','tabId'].map(field=>
    nativeObservation({...parent,[field]:field==='projectId'?9:'different'},child,tick(2))))
  expect(s).toHaveLength(6)
  expect(new Set(s.map(r=>r.key)).size).toBe(6)
})
it('une aliases da chamada, da tarefa e da reconexão sem duplicar ação nem expor comando',()=>{
  const s = registry(nativeObservation(parent,{...emptyProgress('call'),recent:[read]},tick(1)),
    backgroundObservation(parent,bg,tick(2,'snapshot')),
    nativeObservation(parent,{...child,recent:[{...read,state:'finished'}],steps:plan,lastActivityAt:300},tick(3,'reconnect')),
    nativeObservation(parent,child,tick(4)))
  expect(s).toHaveLength(1)
  expect(s[0]).toMatchObject({provider:'claude',attempt:'z',ids:{task:'t',call:'call'},status:'running',
    plan:{steps:plan,completed:1,total:2},actions:[{id:'a',state:'finished',category:'tests'}],
    blocked:'plan',lastActivityAt:300})
  expect(JSON.stringify(s)).not.toMatch(/oculto|secreto/)
})
it('distingue Hermes, processo e filho mesmo com os mesmos números, sem copiar resultado, plano ou conversa',()=>{
  const s = registry(hermesObservation(parent,task,1,tick(4)),hermesObservation(parent,task,2,tick(5)),
    backgroundObservation(parent,{...shell,id:'7'},tick(4)),
    nativeObservation(parent,{...emptyProgress('7'),engine:'codex'},tick(4)))
  expect(s).toHaveLength(4)
  expect(s.find(r=>r.provider==='process')).toMatchObject({ids:{process:'7'},plan:null,actions:[],blocked:null})
  expect(s.find(r=>r.provider==='process')?.ids).not.toHaveProperty('thread')
  expect(s.find(r=>r.provider==='codex')?.ids).toEqual({thread:'7'})
  expect(s.find(r=>r.provider==='hermes')).toMatchObject({ids:{hermes:7,parentTask:6,requestedTab:'pedida',executorTab:'real'},
    lastActivityAt:Date.UTC(2026,0,1)})
  expect(JSON.stringify(s)).not.toContain('oculto')
})
it('sem telemetria mantém a execução e não inventa total, hora ou bloqueio',()=>{
  const s = nativeObservation(parent,{...child,recent:[read],toolCount:14},tick(1,'snapshot'))
  const [r] = registry(s)
  expect(r).toMatchObject({status:'running',blocked:null,plan:null})
  expect(freshness(r,1e9)).toEqual({kind:'unknown'})
  const [quiet] = registry(s,nativeObservation(parent,{...child,lastActivityAt:100},tick(3,'reconnect')))
  expect(freshness(quiet,1e9)).toEqual({kind:'quiet',elapsedMs:1e9-100})
  expect(quiet.blocked).toBeNull()
  expect(quiet.status).toBe('running')
})
it('relógio futuro conserva o instante e volta a contar, sem alongar a espera a cada leitura',()=>{
  const [r] = registry(nativeObservation(parent,{...child,lastActivityAt:1e6},tick(1)))
  expect(freshness(r,999999)).toEqual({kind:'ahead'})
  expect(freshness(r,1e6)).toEqual({kind:'recent',elapsedMs:0})
  expect(freshness(r,1.6e6)).toEqual({kind:'quiet',elapsedMs:600000})
})
it('bloqueio de ferramenta, de pessoa e de plano só mudam com sinal explícito',()=>{
  const base = nativeObservation(parent,child,tick(2))
  const p = nativeObservation(parent,{...child,steps:plan},tick(1))
  const b:Signal = {...base,blocked:'tool'}
  expect(registry(p,b)[0].blocked).toBe('tool')
  const c:Signal = {...base,sequence:3,blocked:'operator'}
  expect(registry(p,b,c)[0].blocked).toBe('operator')
  const d = nativeObservation(parent,{...child,steps:plan.slice(0,1)},tick(4))
  expect(registry(p,b,c,d,{...base,sequence:5,blocked:null})[0].blocked).toBeNull()
  expect(registry(p,d)[0].blocked).toBeNull()
  expect(registry(p,{...d,plan:[]})[0].plan).toBeNull()
})
it('encerra a tentativa e ignora retorno tardio sem contaminar a retomada',()=>{
  const s = registry(nativeObservation(parent,{...child,steps:plan,recent:[read]},tick(1)),
    nativeObservation(parent,child,{...tick(3),status:'failed'}),
    nativeObservation(parent,{...child,runId:'a',id:'next'},tick(4)),
    nativeObservation(parent,{...child,lastActivityAt:7,recent:[{...read,state:'finished'}]},tick(5)),
    nativeObservation(parent,child,{...tick(6),status:'completed'}))
  expect(s).toHaveLength(2)
  const z = s.find(r=>r.attempt==='z')!
  expect(z.status).toBe('failed')
  expect(z.actions[0].state).toBe('started')
  expect(z.lastActivityAt).toBeUndefined()
  expect(s.find(r=>r.attempt==='a')).toMatchObject({plan:null,actions:[],blocked:null,status:'running'})
})
it('uma linha Hermes sem indício de tentativa não ganha um número',()=>{
  const [r] = registry(hermesObservation(parent,{...task,status:'queued',updatedAt:'?','toTabId':null},null,tick(2)))
  expect(r.attempt).toBeNull()
  expect(r.status).toBe('queued')
  expect(r.lastActivityAt).toBeUndefined()
  expect(r.provider).toBe('hermes')
  if (r.provider==='hermes') expect(r.ids.executorTab).toBeUndefined()
  expect(()=>hermesObservation(parent,task,0,tick(1))).toThrow()
})

function random(seed:number) {
  return (n:number)=>{ seed=(Math.imul(seed,1664525)+1013904223)>>>0; return Math.floor(seed/4294967296*n) }
}
it.each([0xdec30,1,4,11,98,103,359,857,2541,48193,312003,564313])('ordem e repetições preservam o registro, semente %i',seed=>{
  const next = random(seed)
  const signals:Signal[] = [
    nativeObservation(parent,emptyProgress('call'),tick(1)),
    backgroundObservation(parent,bg,tick(2,'snapshot')),
    nativeObservation(parent,{...child,steps:plan},tick(3)),
    nativeObservation(parent,{...child,id:'other',taskId:'second'},tick(3)),
    nativeObservation(parent,{...child,recent:[read]},tick(4,'reconnect')),
    nativeObservation(parent,child,{...tick(5),status:'completed'}),
    nativeObservation(parent,{...child,runId:'new',id:'retry'},tick(6)),
    nativeObservation(parent,{...child,engine:'codex',id:'thread',taskId:undefined},tick(2)),
    backgroundObservation(parent,shell,tick(7)),
    hermesObservation(parent,task,3,tick(1)),hermesObservation(parent,{...task,status:'failed'},3,tick(4)),
    hermesObservation(parent,task,4,tick(5)),
  ]
  const expected = executionRegistry(signals)
  expect(expected).toHaveLength(7)
  expect(expected.filter(r=>r.status==='completed' || r.status==='failed')).toHaveLength(2)
  for (let i=0;i<80;i++) {
    const sample = signals.flatMap(s=>Array(1+next(4)).fill(s))
    for (let j=sample.length-1;j>0;j--) {
      const k=next(j+1)
      ;[sample[j],sample[k]]=[sample[k],sample[j]]
    }
    expect(executionRegistry(sample)).toEqual(expected)
  }
})

it('aceita o mesmo id em instantâneos legados sem separar a chamada do filho',()=>{
  const s = registry(nativeObservation(parent,emptyProgress('t'),tick(1)),
    backgroundObservation(parent,bg,tick(2,'snapshot')))
  expect(s).toHaveLength(1)
  expect(s[0].ids).toMatchObject({task:'t'})
})
it('os adaptadores projetam só campos públicos mesmo quando a entrada é uma sessão estendida',()=>{
  const p = {...parent,internal:'não publicar'}
  const stamp = {...tick(1),private:'não publicar'}
  for (const s of [nativeObservation(p,child,stamp),backgroundObservation(p,shell,stamp),hermesObservation(p,task,1,stamp)]) {
    expect(JSON.stringify(s)).not.toContain('não publicar')
    expect(JSON.stringify(registry(s))).not.toContain('não publicar')
  }
})
it('um resultado de ação confirmado não volta a em andamento nem duplica na reconexão',()=>{
  const s = registry(nativeObservation(parent,{...child,recent:[{...read,state:'failed'}]},tick(1)),
    nativeObservation(parent,{...child,recent:[read]},tick(3,'reconnect')))
  expect(s[0].actions).toMatchObject([{id:'a',state:'failed'}])
})
it('não mistura o plano de duas tentativas do mesmo processo ou da mesma thread',()=>{
  const all = ['um','dois'].flatMap((runId,i)=>[
    backgroundObservation(parent,{...shell,runId},tick(1+i)),
    nativeObservation(parent,{...emptyProgress('abc'),engine:'codex',steps:i?[]:plan,runId},tick(1+i))])
  const s = executionRegistry(all)
  expect(s).toHaveLength(4)
  expect(s.find(r=>r.provider==='codex' && r.attempt==='dois')?.plan).toBeNull()
})

it('saber o run_id depois não desloca o plano inicial para uma retomada com a mesma chamada',()=>{
  const rows = registry(nativeObservation(parent,{...child,steps:plan,runId:undefined},tick(1)),
    nativeObservation(parent,child,tick(2)),
    nativeObservation(parent,child,{...tick(3),status:'completed'}),
    nativeObservation(parent,{...child,runId:'a'},tick(4)))
  expect(rows.find(r=>r.attempt==='a')?.plan).toBeNull()
  expect(rows.find(r=>r.attempt==='z')?.plan?.total).toBe(2)
})
