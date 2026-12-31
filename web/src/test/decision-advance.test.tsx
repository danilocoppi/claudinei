import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {useStore} from '../store'
import {useQuestions} from '../questionDrafts'
import {Decisions} from '../components/Decisions'
import {WsContext,type Delivery} from '../wsContext'
import {questionChannel} from '../questionChannel'
const initial=useStore.getState()
const source=(i:number)=>({id:i,name:'Origem '+i,color:'',icon:'',path:'/synthetic'})
const session=(i:number)=>({projectId:i,tabId:'t'+i,localId:'s'+i,engine:'claude',generation:'a',
  status:'working' as const,engineSessionId:'native',updatedAt:'',pendingQuestion:{toolUseId:'q'+i,transport:true,
  questions:[{question:'Cor '+i+'?',header:'Cor',options:[],multiSelect:false}]}})
const sessions=()=>({s1:session(1),s2:session(2),s3:session(3)})
const start=()=>fireEvent.click(screen.getAllByText('Responder aqui')[0])
const answer=()=>fireEvent.change(screen.getByRole('textbox'),{target:{value:'verde'}})
const advance=()=>fireEvent.click(screen.getByText('Responder e avançar'))
const drop=()=>act(()=>useStore.setState({sessions:{s1:{...session(1),pendingQuestion:undefined},s2:session(2),s3:session(3)}}))
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear()
  useStore.setState({authStatus:'ready',me:{id:1,isAdmin:true} as never,activeLocalId:undefined,
    sessions:sessions(),projects:[1,2,3,4].map(source),view:'dashboard',decisions:{},terminalStates:{}})
  useQuestions.setState({rows:{},notice:undefined,recovery:undefined})
})
afterEach(()=>{cleanup();vi.restoreAllMocks();useStore.setState(initial);localStorage.clear();sessionStorage.clear()})
it('espera o recibo mesmo após a remoção, ignora entradas e avança ao título do alvo original',async()=>{
  let confirm!:()=>void
  const send=vi.spyOn(questionChannel,'send').mockImplementation(m=>new Promise(resolve=>{
    confirm=()=>resolve({state:'confirmed',operationId:(m as {operationId:string}).operationId})
  }))
  render(<Decisions/>)
  start();answer();advance()
  drop()
  act(()=>useStore.setState({sessions:{s1:{...session(1),pendingQuestion:undefined},s4:session(4),s3:session(3),s2:session(2)}}))
  expect(screen.queryByRole('textbox')).toBeNull()
  await act(async()=>confirm())
  expect(document.activeElement?.tagName).toBe('H3')
  expect(document.activeElement?.textContent).toContain('Origem 2')
  expect(fireEvent.keyDown(document.activeElement!,{key:'Enter',repeat:true})).toBe(false)
  expect(send).toHaveBeenCalledOnce()
  fireEvent.keyDown(document.activeElement!,{key:'Escape'})
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(document.activeElement?.textContent).toBe('Responder aqui')
})
it('não atribui a esta janela o desaparecimento e não dá o próximo passo',()=>{
  render(<Decisions/>);start();drop()
  expect(screen.getByText(/outra janela/i)).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
})
it('entrega incerta conserva o texto e não avança nem reenvia',async()=>{
  const send=vi.spyOn(questionChannel,'send').mockRejectedValue(Error('queda'))
  render(<Decisions/>);start();answer();advance()
  await screen.findByText(/Não houve confirmação/)
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('verde')
  expect(send.mock.calls.map(([m])=>(m as {action:string}).action)).toEqual(['answer','receipt'])
})
it('desligar mantém a resposta simples',async()=>{
  const send=vi.spyOn(questionChannel,'send').mockImplementation(async m=>({state:'confirmed',operationId:(m as {operationId:string}).operationId}))
  render(<Decisions/>)
  fireEvent.click(screen.getByText('Mostrar opções de avanço'))
  start();answer()
  expect(screen.queryByText('Responder e avançar')).toBeNull()
  fireEvent.click(screen.getByText('Enviar respostas'))
  await waitFor(()=>expect(send).toHaveBeenCalledOnce())
  drop()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByText(/outra janela/i)).toBeNull()
})
it('recusa exige o segundo gesto e recibo, e respeita a revogação do sucessor',async()=>{
  const permission={requestId:'p',toolName:'Bash',rules:[],input:{},expiresAt:Date.now()+60000}
  useStore.setState({sessions:{...sessions(),s1:{...session(1),pendingQuestion:undefined,pendingPermissions:[permission]} as never}})
  let ack!:Delivery
  const sendDecision=vi.fn((_,d:Delivery)=>{ack=d})
  render(<WsContext.Provider value={{send:vi.fn(),sendDecision}}><Decisions/></WsContext.Provider>)
  start()
  fireEvent.click(screen.getByText('Avançar após decidir'))
  fireEvent.click(screen.getByText('Negar'))
  expect(sendDecision).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(/Confirmar/i))
  expect(sendDecision).toHaveBeenCalledWith(expect.objectContaining({decision:'deny',requestId:'p'}),expect.any(Function))
  drop()
  act(()=>useStore.setState({me:{id:1,isAdmin:false,projectIds:[1,3]} as never}))
  act(()=>ack.accepted!())
  expect(document.activeElement?.textContent).toContain('Origem 3')
})

it('trinta decisões em doze terminais com dois pontos de vista, reordenação e uma queda sem repetir',async()=>{
  const sockets=new Set<string>()
  const sends:string[]=[]
  const requests=Array.from({length:30},(_,i)=>({toolName:'Bash',toolUseId:'t'+i,requestId:'p'+i,
    createdAt:i,expiresAt:Date.now()+60000+i*1000,rules:[],input:{}}))
  const snapshot=()=>Object.fromEntries(Array.from({length:12},(_,i)=>['s'+i,{...session(i),pendingQuestion:undefined,
    pendingPermissions:requests.filter((r,j)=>j%12===i && !sockets.has(r.requestId))}]))
  useStore.setState({sessions:snapshot(),projects:Array.from({length:12},(_,i)=>source(i))})
  const sendDecision=vi.fn((msg:any,cb:Delivery)=>{
    sends.push(msg.requestId)
    expect(sockets.has(msg.requestId)).toBe(false)
    sockets.add(msg.requestId)
    if(sends.length===1) {
      // A outra janela só pode agir no projeto 4. A ordem muda enquanto há uma resposta em voo.
      sockets.add('p4')
      requests[10].expiresAt=Date.now()+20000
    }
    useStore.setState({sessions:snapshot()})
    if(sends.length===8) cb('uncertain')
    else cb.accepted?.()
  })
  render(<WsContext.Provider value={{send:vi.fn(),sendDecision}}><Decisions/></WsContext.Provider>)
  while(sockets.size<30){
    if(!screen.queryByTestId('permission-card')) start()
    fireEvent.click(screen.getByText('Avançar após decidir'))
    const allow=screen.getByText('Permitir uma vez')
    expect(fireEvent.keyDown(allow,{key:'Enter',repeat:true})).toBe(false)
    fireEvent.click(allow)
    if(sends.length===8) expect(screen.queryByTestId('permission-card')).toBeNull()
    if(sends.length===1) expect(document.activeElement?.textContent).toContain('Origem 1')
  }
  expect(sends).toHaveLength(29)
  expect(new Set(sends).size).toBe(29)
  expect(sends).not.toContain('p4')
  expect(document.activeElement?.tagName).toBe('H2')
})

it('uma delegação que volta à fila não substitui a decisão atual nem rouba foco',()=>{
  const key='1:claude'
  const waiting={waiting:['Pendente'],done:['Pendente'],revision:'nova'}
  useStore.setState({decisions:{[key]:waiting}})
  render(<Decisions/>)
  start();answer()
  const text=screen.getByRole('textbox') as HTMLTextAreaElement
  text.focus()
  expect(screen.queryByText('Pendente')).toBeNull()
  act(()=>useStore.setState({decisions:{[key]:{...waiting,done:[]}}}))
  expect(screen.getByText('Pendente')).toBeTruthy()
  expect(document.activeElement).toBe(text)
  expect(text.value).toBe('verde')
})

import {begin,resetJourney,selectDecision,useJourney,visitWaiting} from '../decisionFlow'
import {decisionRows} from '../decisionQueue'
it('mantém visita ao item em publicação e instantâneo, mas invalida outra ocorrência',()=>{
  const state=useStore.getState()
  const p={title:'A',now:{title:'A'},tasks:[],waiting:['X'],waitingIds:['item'],updatedAt:'v1'}
  state.setProgress(1,'claude',p)
  const row=()=>decisionRows(useStore.getState()).find(r=>r.preview==='X')!
  const first=row()
  state.setProgress(1,'claude',{...p,waiting:['Y','X'],waitingIds:['outra','item'],updatedAt:'v2'})
  expect(row().id).toBe(first.id)
  state.applyWsMessage({type:'sessions_snapshot',sessions:Object.values(sessions()),waitingItemIds:[['item']],
    decisions:[{projectId:1,engine:'claude',waiting:['X'],done:[]}]})
  expect(row().id).toBe(first.id)
  state.setProgress(1,'claude',{...p,waitingIds:['nova']})
  expect(row().id).not.toBe(first.id)
})
it('a confirmação própria após 16 s corrige o aviso sem avançar sozinha',()=>{
  vi.useFakeTimers()
  try{
    render(<Decisions/>)
    const first=decisionRows(useStore.getState())[0]
    act(()=>selectDecision(first.id))
    let finish!:NonNullable<ReturnType<typeof begin>>
    act(()=>{finish=begin(first,true)!})
    act(()=>vi.advanceTimersByTime(15999))
    expect(useJourney.getState().pending).toBeTruthy()
    act(()=>vi.advanceTimersByTime(1))
    expect(useJourney.getState().notice).toBe('uncertain')
    drop()
    act(()=>finish('confirmed'))
    expect(screen.getByText(/sua resposta foi confirmada/i)).toBeTruthy()
    expect(useJourney.getState().current).toBeUndefined()
  }finally{vi.useRealTimers();resetJourney()}
})
it('bloqueia pedido paralelo e recibo antigo, ignora vencido e desliga avanço ao concluir',()=>{
  const [a,,c]=decisionRows(useStore.getState())
  selectDecision(a.id)
  const first=begin(a,true)!
  expect(begin(a,true)).toBeUndefined()
  first('failed')
  useJourney.setState({after:true})
  const next=begin(a,true)!
  first('confirmed')
  expect(useJourney.getState().pending).toBeTruthy()
  useStore.setState({sessions:{...sessions(),s2:{...session(2),pendingQuestion:{...session(2).pendingQuestion,expiresAt:1}}}})
  next('confirmed')
  expect(useJourney.getState()).toMatchObject({current:c.id,after:false})
  resetJourney()
})
it('não avança após trocar a conta e não sai da visita em erro',()=>{
  const a=decisionRows(useStore.getState())[0]
  visitWaiting(a)
  begin(a,true)!('failed')
  expect(useJourney.getState().visit).toBe(a)
  const finish=begin(a,true)!
  useStore.setState({me:{id:22,isAdmin:true} as never})
  finish('confirmed')
  expect(useJourney.getState().current).toBeUndefined()
})
it('dispensar e avançar não abre o chat',async()=>{
  vi.spyOn(questionChannel,'send').mockImplementation(async m=>({state:'confirmed',operationId:(m as any).operationId}))
  render(<Decisions/>);start()
  fireEvent.click(screen.getByText('Dispensar e avançar'))
  await waitFor(()=>expect(document.activeElement?.textContent).toContain('Origem 2'))
  expect(useStore.getState().view).toBe('dashboard')
})

import {reconcileQuestions} from '../questionDrafts'
import {QuestionPanel} from '../components/QuestionPanel'
it('volta do contato consulta uma vez o recibo da própria pergunta, após 17 s e sem avançar',async()=>{
  vi.useFakeTimers()
  try{
    let connected=false
    const send=vi.spyOn(questionChannel,'send').mockImplementation(async (m:any)=>({
      state:connected?'confirmed':'accepted',operationId:m.operationId}))
    render(<Decisions/>);start();answer();advance()
    await act(()=>vi.advanceTimersByTimeAsync(17000))
    expect(useJourney.getState().notice).toBe('uncertain')
    drop()
    expect(useJourney.getState().notice).toBe('uncertain')
    const count=send.mock.calls.length
    connected=true
    await act(async()=>{reconcileQuestions(true);reconcileQuestions(true)})
    expect(send.mock.calls.slice(count)).toEqual([[expect.objectContaining({action:'receipt',operationId:(send.mock.calls[0][0] as any).operationId})]])
    expect(send.mock.calls.filter(([m]:any)=>m.answers)).toHaveLength(1)
    expect(useJourney.getState().notice).toBe('confirmed')
    expect(useJourney.getState().current).toBeUndefined()
    expect(useQuestions.getState().notice).toBeUndefined()
    expect(screen.queryByText(/outra janela/i)).toBeNull()
  }finally{vi.useRealTimers();resetJourney()}
})
it('não chama Responder pelo chat ao dispensar com avanço, mesmo com a pergunta aberta',async()=>{
  const chat=vi.fn(),finish=vi.fn()
  vi.spyOn(questionChannel,'send').mockImplementation(async (m:any)=>({state:'confirmed',operationId:m.operationId}))
  render(<QuestionPanel advance decide={()=>finish} onChat={chat} localId="s1" pending={session(1).pendingQuestion}/>)
  fireEvent.click(screen.getByText('Dispensar e avançar'))
  await waitFor(()=>expect(finish).toHaveBeenCalledWith('dismissed'))
  expect(chat).not.toHaveBeenCalled()
})
it('visita com falha não volta à central nem conclui a pendência',()=>{
  const a=decisionRows(useStore.getState())[0]
  visitWaiting(a)
  useStore.setState({activeLocalId:'s1',view:'chat'})
  begin(a,true)!('failed')
  expect(useJourney.getState()).toMatchObject({visit:a,notice:'failed',current:a.id})
  expect(useStore.getState().view).toBe('chat')
  resetJourney()
})
it('troca de usuário invalida até o recibo que chega com uma decisão igual aberta',()=>{
  const a=decisionRows(useStore.getState())[0]
  selectDecision(a.id)
  const finish=begin(a,true)!
  const previous=useJourney.getState()
  useStore.setState({me:{id:2,isAdmin:true} as never})
  expect(useJourney.getState().pending).toBeUndefined()
  useJourney.setState(previous,true)
  finish('confirmed')
  expect(useJourney.getState()).toEqual({after:false})
})
