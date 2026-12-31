import {it,expect,vi,afterEach,beforeEach} from 'vitest'
import {act,cleanup,fireEvent,screen,waitFor} from '@testing-library/react'
import {renderComJanela as render} from './viewport'
import {useStore} from '../store'
import * as recorder from '../speech/recorder'
import {ParentHint} from '../components/ExecutorPanel'
import {ChatView} from '../components/ChatView'
import ParallelChat from '../components/ParallelChat'
import {WsContext} from '../wsContext'
import {TasksPanel} from '../components/TasksPanel'
import type {Task} from '../api'
import type {SessionInfo} from '../types'

const initial=useStore.getState()
const calls:any[]=[],send=vi.fn()
let state='accepted',bad=false,extra:object={},reason='active'
const json=(v:unknown)=>new Response(JSON.stringify(v))
const session=(id:string):SessionInfo=>({localId:id,projectId:1,tabId:id,engine:'codex',engineSessionId:id,generation:'g',updatedAt:'',extraTab:id!=='a',status:'working'})
const task=(id:number,to:string):Task=>({id,status:'in_progress',description:'ajuste '+to,fromProjectName:'Loja',toProjectName:'Loja',fromProjectId:1,toProjectId:1,fromTabId:'a',fromEngine:'codex',toEngine:'codex',toTabId:to,
  executor:{localId:to,tabId:to,generation:'g',attempt:'run'+id},result:null,createdAt:'',updatedAt:''})
function Page(){
  const id=useStore(s=>s.beside),view=useStore(s=>s.view)
  return <WsContext.Provider value={{send}}><main>{view==='tasks'?<TasksPanel/>:<ChatView/>}
    {id&&<ParallelChat key={id} id={id}/>}</main></WsContext.Provider>
}
beforeEach(()=>{
  calls.length=0;extra={};reason='active';state='accepted';bad=false
  const tasks=[task(1,'b'),task(2,'c')]
  useStore.setState({view:'chat',activeLocalId:'a',authStatus:'ready',beside:undefined,
    projects:[{id:1,name:'Loja',path:'/tmp/loja',color:'',icon:''}],sessions:{a:session('a'),b:session('b'),c:session('c')},tasks,
    tabs:{1:['a','b','c'].map(tabId=>({tabId,name:'Aba '+tabId,engine:'codex'} as never))},
    historyLoadedFor:{a:'a',b:'b',c:'c'},me:{id:3,isAdmin:true} as never})
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,opts)=>{
    if(String(url).includes('/execution?')){
      const t=tasks.find(x=>String(url).includes('/'+x.id+'/'))!
      return json({...t.executor,kind:'live',conversation:bad?'trocada':t.toTabId})
    }
    if(String(url).includes('/guidance')){
      const q=JSON.parse(String(opts?.body));calls.push(q)
      if(q.action==='resolve')return json({executor:reason==='active'?{capability:'send_executor',binding:'b'}:{capability:'view',reason}})
      return json({operationId:q.operationId,state,...extra})
    }
    if(String(url).includes('/orchestrator/tasks'))return json(tasks)
    return new Promise(()=>{})
  })
})
afterEach(()=>{cleanup();vi.restoreAllMocks();send.mockReset();sessionStorage.clear();useStore.setState(initial)})
const field=()=>document.querySelector<HTMLTextAreaElement>('.executor-compose textarea')!
const set=(value:string)=>fireEvent.change(field(),{target:{value}})
async function open(id:number){
  const button=await screen.findByRole('button',{name:new RegExp('Conversar com o executor #'+id)})
  fireEvent.click(button)
  await waitFor(()=>expect(useStore.getState().beside).toBe(id===1?'b':'c'))
  await waitFor(()=>expect(field()).toBeTruthy())
  return button
}
const submit=()=>fireEvent.click(screen.getByRole('button',{name:'Enviar orientação'}))
it('alterna dois executores, preserva o gestor e consulta o mesmo envio sem repetir',async()=>{
  render(<Page/>)
  const left=document.querySelector('textarea')!
  fireEvent.change(left,{target:{value:'gestor'}})
  const btn=await open(1)
  set('para b')
  await open(2);set('para c')
  await open(1);expect(field().value).toBe('para b')
  act(()=>useStore.setState({me:{id:3,isAdmin:true} as never}))
  submit();submit()
  await screen.findByText('Na fila')
  expect(calls.filter(q=>q.action==='send')).toMatchObject([{text:'para b',target:'executor',source:{task:1,attempt:'run1'}}])
  await open(2);expect(field().value).toBe('para c')
  await open(1);expect(field().value).toBe('para b')
  state='confirmed'
  fireEvent.click(screen.getByText('Conferir entrega'))
  await screen.findByText(/Entregue.*leitura/)
  expect(calls.find(q=>q.action==='receipt').operationId).toBe(calls.find(q=>q.action==='send').operationId)
  expect(field().value).toBe('')
  fireEvent.keyDown(field(),{key:'Escape'})
  await waitFor(()=>expect(document.activeElement).toBe(btn))
  expect(left.value).toBe('gestor')
  expect(useStore.getState().activeLocalId).toBe('a')
  expect(send).not.toHaveBeenCalled()
})
it.each(['rejected','uncertain'])('preserva texto com %s e depois de terminar',async status=>{
  state=status
  render(<Page/>);await open(1);set('a revisar');submit()
  await screen.findByText(status==='uncertain'?/Entrega incerta/:/Falhou/)
  act(()=>useStore.setState({tasks:[{...task(1,'b'),status:'completed'}]}))
  expect(field().value).toBe('a revisar')
  expect(screen.queryByText('Enviar orientação')).toBeNull()
  expect(screen.getByText(/novo turno/)).toBeTruthy()
  expect(calls.filter(q=>q.action==='send')).toHaveLength(1)
})
it('uma pergunta ou licença bloqueia o envio, trocar a geração desmonta a conversa',async()=>{
  render(<Page/>);await open(1);set('pista')
  for(const block of [{pendingQuestion:{toolUseId:'q',questions:[{question:'Qual?',header:'Cor',multiSelect:false,options:[]}]}},
     {pendingPermissions:[{requestId:'req',rules:[],toolUseId:'cmd',toolName:'Bash',input:{},createdAt:Date.now(),expiresAt:Date.now()+60000}]}]){
    act(()=>useStore.setState(s=>({sessions:{...s.sessions,b:{...session('b'),...block} as SessionInfo}})))
    submit()
    expect(calls.some(q=>q.action==='send')).toBe(false)
    expect(field().value).toBe('pista')
  }
  act(()=>useStore.setState(s=>({sessions:{...s.sessions,b:{...session('b'),generation:'g2'}}})))
  expect(field()).toBeNull()
  expect(useStore.getState().beside).toBeUndefined()
})
it('Tarefas rejeita vínculo trocado e abre o par correto',async()=>{
  useStore.setState({view:'tasks',activeLocalId:undefined})
  render(<Page/>)
  const button=await screen.findByRole('button',{name:/Conversar com o executor #1/})
  bad=true;fireEvent.click(button)
  await waitFor(()=>expect(button.hasAttribute('disabled')).toBe(false))
  expect(useStore.getState().beside).toBeUndefined()
  bad=false;await open(1)
  expect(useStore.getState().activeLocalId).toBe('a')
})

it('filho nativo só prepara uma orientação para o pai por ação explícita',()=>{
  render(<ParentHint id="a" name="Analista"/>)
  expect(useStore.getState().fieldRequests.a).toBeUndefined()
  fireEvent.click(screen.getByText('Escrever para o agente pai'))
  expect(useStore.getState().fieldRequests.a).toMatchObject({kind:'review',text:expect.stringContaining('Analista')})
  expect(calls).toEqual([])
  expect(send).not.toHaveBeenCalled()
})
it('outra tentativa e outro usuário não herdam o texto',async()=>{
  render(<Page/>);await open(1);set('somente para esta tentativa')
  act(()=>useStore.setState({tasks:[task(9,'b')]}))
  expect(field()).toBeNull()
  act(()=>useStore.setState({me:{id:4,isAdmin:true} as never,tasks:[task(1,'b')]}))
  await open(1)
  expect(field().value).toBe('')
})

it('operador autorizado vê a pausa e o motivo da retenção na própria aba',async()=>{
  useStore.setState({me:{id:3,isAdmin:false,projectIds:[1]} as never})
  extra={paused:true}
  render(<Page/>);await open(1);set('aguarde');submit()
  await screen.findByText(/fila do destino está pausada/)
  state='rejected';extra={reason:'changed'}
  fireEvent.click(screen.getByText('Conferir entrega'))
  await screen.findByText(/tentativa mudou/)
  expect(field().value).toBe('aguarde')
  expect(calls.filter(c=>c.action==='send')).toHaveLength(1)
})
it('indica quando a orientação está desligada sem tirar a leitura',async()=>{
  reason='disabled'
  render(<Page/>);await open(1)
  await screen.findByText(/envio de orientações está desligado/)
  expect(field()).toBeTruthy()
})

it('duas teclas no mesmo quadro só despacham uma orientação',async()=>{
  render(<Page/>);await open(1);set('uma')
  await waitFor(()=>expect(screen.getByText('Enviar orientação').hasAttribute('disabled')).toBe(false))
  act(()=>{
    for(let i=0;i<2;i++)field().dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
  })
  await screen.findByText('Na fila')
  expect(calls.filter(c=>c.action==='send')).toHaveLength(1)
})

it('pergunta durante a resolução barra a orientação e mantém o painel ao apertar Esc no cartão',async()=>{
  render(<Page/>);await open(1);set('preservar')
  await waitFor(()=>expect(screen.getByText('Enviar orientação').hasAttribute('disabled')).toBe(false))
  let done!:(r:Response)=>void
  vi.mocked(fetch).mockImplementationOnce(()=>new Promise(resolve=>{done=resolve}))
  submit()
  const pendingQuestion={toolUseId:'q',questions:[{question:'Qual?',header:'Cor',multiSelect:false,options:[{label:'Azul',description:'cor'}]}]}
  act(()=>useStore.setState(s=>({sessions:{...s.sessions,b:{...session('b'),pendingQuestion}}})))
  await act(async()=>done(json({executor:{capability:'send_executor',binding:'b'}})))
  const option=screen.getByLabelText(/Azul/)
  option.focus()
  fireEvent.keyDown(option,{key:'Escape'})
  expect(useStore.getState().beside).toBe('b')
  expect(field().value).toBe('preservar')
  expect(calls.some(c=>c.action==='send')).toBe(false)
  expect(screen.getByText('Enviar orientação').hasAttribute('disabled')).toBe(true)
})

it('recusa resposta da tentativa anterior e fecha ao receber uma tarefa restrita',async()=>{
  render(<Page/>)
  const button=await screen.findByRole('button',{name:/Conversar com o executor #1/})
  const t=task(1,'b')
  vi.mocked(fetch).mockImplementationOnce(async()=>json({...t.executor,attempt:'outra',kind:'live',conversation:'b'}))
  fireEvent.click(button)
  await waitFor(()=>expect(button.hasAttribute('disabled')).toBe(false))
  expect(useStore.getState().beside).toBeUndefined()
  await open(1)
  act(()=>useStore.setState({tasks:[{...t,restricted:true}]}))
  expect(useStore.getState().executorPanel).toBeUndefined()
  expect(field()).toBeNull()
})

it('ao fechar o executor aberto em Tarefas volta para Tarefas',async()=>{
  useStore.setState({view:'tasks',activeLocalId:undefined})
  render(<Page/>);await open(1)
  fireEvent.keyDown(field(),{key:'Escape'})
  expect(useStore.getState()).toMatchObject({view:'tasks',activeLocalId:undefined,beside:undefined})
})

it('leva o rascunho para o novo turno sem despachar ao fim da tarefa',async()=>{
  render(<Page/>);await open(1);set('rascunho final')
  act(()=>useStore.setState({tasks:[{...task(1,'b'),status:'completed'}]}))
  fireEvent.click(screen.getByText(/novo turno/))
  await waitFor(()=>expect(document.querySelector<HTMLTextAreaElement>('.parallel-chat .chat-compose__area')?.value).toContain('rascunho final'))
  expect(calls.some(c=>c.action==='send')).toBe(false)
  expect(send).not.toHaveBeenCalled()
})

it('oferece ditado na orientação e preserva a indicação de fala na tentativa certa',async()=>{
  vi.spyOn(recorder,'micSupported').mockReturnValue(true)
  const key='claudinei:executor:'+JSON.stringify([3,1,'run1','b'])
  sessionStorage.setItem(key,JSON.stringify({text:'confira Tagarela',spoken:[[0,16]]}))
  render(<Page/>)
  await open(1)
  expect(document.querySelector('.executor-compose [aria-label="Gravar áudio"]')).toBeTruthy()
  await waitFor(()=>expect(screen.getByRole('button',{name:'Enviar orientação'})).not.toHaveProperty('disabled',true))
  submit()
  await screen.findByText('Na fila')
  expect(calls.find(q=>q.action==='send')).toMatchObject({text:expect.stringMatching(/^\[Speech-to-text\][\s\S]*confira Tagarela$/),source:{task:1,attempt:'run1'}})
})

it('orientação já aceita que fica retida é atualizada pelo evento da fila sem segundo envio',async()=>{
  render(<Page/>);await open(1);set('na fila');submit()
  await screen.findByText('Na fila')
  state='rejected';extra={reason:'permission',held:true}
  act(()=>useStore.setState({queues:{}}))
  await screen.findByText(/retida na fila/i)
  expect(field().value).toBe('')
  expect(screen.getByText('Você não pode escrever neste destino.')).toBeTruthy()
  expect(calls.filter(c=>c.action==='send')).toHaveLength(1)
})

it('F2a o chat livre ainda oferece o rascunho de um filho que já saiu do painel',async()=>{
  const {Guidance}=await import('../components/Guidance')
  vi.mocked(fetch).mockResolvedValueOnce(json({manager:{reason:'active',binding:'binding'}}))
  const detail=render(<Guidance source={{localId:'a',generation:'g',childId:'encerrado'}}/>)
  fireEvent.click(screen.getByText('Orientar o agente principal'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'com o pai livre'}})
  detail.unmount()
  useStore.setState({sessions:{a:{...session('a'),status:'idle'}}})
  render(<Page/>)
  expect(screen.getByDisplayValue('com o pai livre')).toBeTruthy()
  expect(screen.getByText('Enviar ao agente principal')).toBeTruthy()
  fireEvent.click(screen.getByText('Descartar texto'))
  expect(screen.queryByDisplayValue('com o pai livre')).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('403 ao enviar preserva texto e explica a recusa',async()=>{
  render(<Page/>);await open(1);set('não perder')
  vi.mocked(fetch).mockResolvedValueOnce(json({executor:{capability:'send_executor',binding:'b'}}))
    .mockResolvedValueOnce(new Response('{}',{status:403}))
  submit()
  await screen.findByText('Você não pode escrever neste destino.')
  expect(field().value).toBe('não perder')
})
it('reconfere o evento recebido antes do aceite, sem repetir o envio',async()=>{
  render(<Page/>);await open(1);set('aguarde')
  vi.mocked(fetch).mockResolvedValueOnce(json({executor:{capability:'send_executor',binding:'b'}}))
    .mockImplementationOnce(async(_,init)=>{
      useStore.setState({queues:{}})
      return json({operationId:JSON.parse(String(init?.body)).operationId,state:'accepted'})
    })
  state='confirmed'
  submit()
  await waitFor(()=>expect(field().value).toBe(''))
  expect(calls.filter(x=>x.action==='receipt')).toHaveLength(1)
})

it('desligar o painel conserva as tarefas e a conversa do gestor',()=>{
  vi.stubEnv('VITE_CLAUDINEI_EXECUTOR_PANEL','0')
  try {
    render(<Page/>)
    expect(screen.queryByRole('button',{name:/Conversar com o executor/})).toBeNull()
    expect(document.querySelector('.chat-compose__area')).toBeTruthy()
    expect(useStore.getState().tasks).toHaveLength(2)
    expect(useStore.getState().activeLocalId).toBe('a')
  } finally { vi.unstubAllEnvs() }
})
