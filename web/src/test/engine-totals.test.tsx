import {useStore} from '../store'
import {workflowTask} from '../workflowTask'
import {TasksPanel} from '../components/TasksPanel'
import {it,expect,vi,afterEach} from 'vitest'
import {cleanup,fireEvent,render,screen,within,waitFor} from '@testing-library/react'
import {EngineTotals} from '../components/EngineTotals'
import type {UsageGroup} from '../../../shared/usage-engines'

afterEach(()=>{cleanup();vi.unstubAllGlobals()})
function show(groups:UsageGroup[]=[]){
 return render(<EngineTotals label={e=>e} data={{used:1,measured:1,rows:[
  {engine:'claude',tokens:500,api:1,subagent:null,days:[],groups}
 ]}}/>)
}
it('informa a quantidade de mensagens ignoradas na releitura e a diferença',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify([{engine:'claude',files:3,copies:87,delta:0}]),{headers:{'Content-Type':'application/json'}})))
 show()
 fireEvent.click(screen.getByText('Conferir por amostra'))
 const table=within(await screen.findByRole('table',{name:'Conferir por amostra'}))
 expect(table.getByRole('columnheader',{name:/Cópias/})).toBeTruthy()
 expect(table.getByText('87')).toBeTruthy()
 expect(table.getByText('0')).toBeTruthy()
})

it('abre pelo título uma tarefa fora da lista recente e associa Race e automação aos ids certos',async()=>{
 const prev=useStore.getState()
 const targets={'task/29':{title:'Ajustar menu',projectId:1},'race/r':{title:'Comparar propostas',projectId:3},
  'workflow/exec':{title:'Revisão semanal',projectId:2}}
 const groups:UsageGroup[]=[{kind:'task',id:'29',spent:7},{kind:'race',id:'r',spent:8},{kind:'workflow',id:'exec',spent:2}]
 const request=vi.fn(async (u:unknown)=>new Response(JSON.stringify(String(u).includes('workflows?')?{enabled:true,flows:[],runs:[]}:u==='/api/orchestrator/tasks?id=29'?
   [{id:29,description:'Texto da tarefa antiga',status:'completed',toProjectId:1,updatedAt:'2027-01-01 00:00:00'}]:[]),{headers:{'content-type':'application/json'}}))
 vi.stubGlobal('fetch',request)
 try{
  useStore.setState({me:{id:7,isAdmin:true} as never,tasks:[]})
  render(<EngineTotals label={e=>e} data={{used:1,measured:1,targets,rows:[
   {engine:'claude',tokens:500,api:1,subagent:null,days:[],groups}
  ]}}/>)
  fireEvent.click(screen.getByText(/claude/))
  fireEvent.click(screen.getByRole('button',{name:/Comparar propostas/}))
  expect(useStore.getState()).toMatchObject({view:'race',raceProjectId:3,raceTargetId:'r'})
  fireEvent.click(screen.getByRole('button',{name:/Ajustar menu/}))
  expect(workflowTask.getState()).toMatchObject({id:29,owner:7})
  render(<TasksPanel/>)
  expect(await screen.findByText('Texto da tarefa antiga')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:/Revisão semanal/}))
  await waitFor(()=>expect(request.mock.calls.some(([url])=>String(url).includes('/projects/2/workflows?')&&String(url).includes('run=exec'))).toBe(true))
 }finally{workflowTask.setState({id:undefined,owner:undefined});useStore.setState(prev,true)}
})

it('informa arquivo trocado sem apontar diferença de tokens',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify([{engine:'claude',files:0,changed:1,delta:null}]),{headers:{'Content-Type':'application/json'}})))
 show()
 fireEvent.click(screen.getByText('Conferir por amostra'))
 expect(await screen.findByText(/mudou durante a conferência/i)).toBeTruthy()
})
