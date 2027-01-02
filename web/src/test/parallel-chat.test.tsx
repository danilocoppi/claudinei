import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {render,cleanup,fireEvent,act,screen,waitFor} from '@testing-library/react'
import {VirtuosoMockContext} from 'react-virtuoso'
import {RawButton,useVisibleRead} from '../components/ChatView'
import {useRef} from 'react'
import ParallelChat from '../components/ParallelChat'
import {ChatInput} from '../components/ChatInput'
import {WsContext} from '../wsContext'
import {canOpenBeside,openBeside,closeSplit,useStore,progressKey} from '../store'
import {github} from './pasteCredentialCases'
import {useVisit} from '../chat/historyVisit'
import type {SessionInfo,ChatItem} from '../types'

vi.mock('../components/MicButton',async()=>({MicButton:(await import('react')).forwardRef(()=> <span>microfone</span>)}))
const right:SessionInfo={projectId:1,engine:'claude',status:'idle',localId:'b',engineSessionId:'b',updatedAt:'',tabId:'b',extraTab:true}
const left={...right,localId:'a',engineSessionId:'a',tabId:'a',extraTab:false}
const send=vi.fn()
const field=()=>document.querySelector<HTMLTextAreaElement>('.parallel-chat textarea.chat-compose__area')!
function mount(session:Partial<SessionInfo>={},both=false){
  useStore.setState({sessions:{a:left,b:{...right,...session}}})
  render(<WsContext.Provider value={{send}}><VirtuosoMockContext.Provider value={{itemHeight:50,viewportHeight:600}}>
    <main>{both&&<ChatInput localId="a" disabled={false}/>}<ParallelChat id="b"/></main>
  </VirtuosoMockContext.Provider></WsContext.Provider>)
}
beforeEach(()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(()=>new Promise(()=>{}))
  useStore.setState({view:'chat',activeLocalId:'a',authStatus:'ready',beside:'b',sessions:{a:left,b:right},
    projects:[{id:1,name:'Loja',path:'/tmp/fake',color:'',icon:''}],tabs:{},queues:{},unread:{b:4},chat:{},
    historyLoadedFor:{a:'a',b:'b'},find:null,folds:{},terminalStates:{}})
})
afterEach(()=>{cleanup();vi.restoreAllMocks();send.mockReset();localStorage.clear();useVisit.setState({notice:null})})

it('pergunta e licença têm o destino da direita, sem atalho do outro campo',()=>{
  mount({pendingQuestion:{toolUseId:'q',questions:[{question:'Cor?',header:'Cor',multiSelect:false,options:[{label:'Azul',description:'céu'}]}]},
    pendingPermissions:[{requestId:'req',toolName:'Bash',toolUseId:'cmd',input:{command:'echo teste'},rules:[],createdAt:Date.now(),expiresAt:Date.now()+60000}]})
  fireEvent.click(screen.getByLabelText(/Azul/))
  fireEvent.click(screen.getByRole('button',{name:/enviar respostas/i}))
  fireEvent.click(screen.getByRole('button',{name:/permitir uma vez/i}))
  expect(send.mock.calls.map(([m])=>m.localId)).toEqual(['b','b'])
})
it('fila da extra, leitura visível e grupos sem destaque da busca alheia',async()=>{
  const calls=Array.from({length:5},(_,i):ChatItem=>({kind:'tool_call',id:'c'+i,key:'p'+i,name:'Bash',input:{command:'ls'},result:'ok'}))
  useStore.getState().openFind('a')
  useStore.setState(s=>({chat:{b:calls},find:{...s.find!,currentKey:'p0'},queues:{[progressKey(1,'claude','b')]:
    {projectId:1,engine:'claude',tabId:'b',items:[{id:1,text:'aguarda B',via:'alt-enter',createdAt:''}],paused:false,pauseReason:null}}}))
  mount({status:'needs_attention'})
  expect(screen.getByText('aguarda B')).toBeTruthy()
  expect(send).toHaveBeenCalledWith({type:'mark_read',localId:'b'})
  expect(useStore.getState().unread.b).toBe(0)
  await waitFor(()=>expect(document.querySelector('.chat-activity')).toBeTruthy())
  expect(document.querySelector('.action-group--hit')).toBeNull()
})
it('foco ao abrir, buscar e voltar, com voz e sem ramo no secundário e sem fechar a visita principal',async()=>{
  mount({},true)
  await waitFor(()=>expect(document.activeElement).toBe(field()))
  expect(screen.getAllByText('microfone')).toHaveLength(2)
  expect(screen.getAllByTestId('session-controls-pill')).toHaveLength(2)
  expect(document.querySelectorAll('.split-destination')).toHaveLength(2)
  fireEvent.keyDown(field(),{key:'f',ctrlKey:true})
  fireEvent.keyDown(screen.getByRole('searchbox'),{key:'Escape'})
  await waitFor(()=>expect(document.activeElement).toBe(field()))
  const submit=(value:string)=>{fireEvent.change(field(),{target:{value}});fireEvent.keyDown(field(),{key:'Enter',ctrlKey:true})}
  fireEvent.change(document.querySelector('textarea')!,{target:{value:'não enviar A'}})
  fireEvent.keyDown(document.body,{key:'Enter',ctrlKey:true})
  expect(send).not.toHaveBeenCalled()
  submit('/fork ramo')
  expect(screen.getByText(/Use este comando/)).toBeTruthy()
  useVisit.setState({notice:'changed'})
  submit('mensagem B')
  expect(send.mock.calls.map(([m])=>m.localId)).toEqual(['b'])
  expect(useVisit.getState().notice).toBe('changed')
})
it('informa como retomar o processo encerrado e chama só a sessão dele',()=>{
  mount({status:'dead',detail:'Processo interrompido'})
  expect(screen.getByText(/Processo interrompido/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Retomar'}))
  expect(fetch).toHaveBeenCalledWith('/api/sessions/b/revive',expect.anything())
})
it('protege a sessão paralela da compactação, recusa a própria e a arquivada e aceita a que está no Terminal Raw',async()=>{
  const s=useStore.getState()
  expect(canOpenBeside(s,'a')).toBe(false)
  const raw={...s,sessions:{a:left,b:{...right,status:'in_terminal' as const}}}
  expect(canOpenBeside(raw,'b')).toBe(true)
  // O executor é acompanhado pela conversa, que no Terminal Raw não anda.
  expect(canOpenBeside({...raw,executorPanel:{} as never},'b')).toBe(false)
  expect(canOpenBeside({...s,tabs:{1:[{tabId:'b',archived:true} as never]}},'b')).toBe(false)
  const opener=document.createElement('button')
  document.body.append(opener)
  openBeside('b',opener)
  const item:ChatItem={kind:'tool_call',id:'x',input:{},name:'Read',result:'a'.repeat(30000)}
  useStore.setState({chat:{b:[item],c:[{...item}]}})
  await waitFor(()=>expect(Object.getOwnPropertyDescriptor(useStore.getState().chat.c[0],'result')?.get).toBeTruthy())
  expect(useStore.getState().chat.b[0]).toBe(item)
  closeSplit()
  await waitFor(()=>expect(document.activeElement).toBe(opener))
  opener.remove()
})

it('o painel principal oculto só marca como lido ao reaparecer',async()=>{
  function Primary(){
    const ref=useRef<HTMLDivElement>(null)
    useVisibleRead({...left,status:'needs_attention'},ref)
    return <div ref={ref} style={{visibility:'hidden'}}/>
  }
  const {container}=render(<WsContext.Provider value={{send}}><main className="main--split"><Primary/></main></WsContext.Provider>)
  expect(send).not.toHaveBeenCalled()
  const main=container.querySelector('main')!
  main.querySelector('div')!.style.visibility='visible'
  main.classList.add('show')
  await waitFor(()=>expect(send).toHaveBeenCalledExactlyOnceWith({type:'mark_read',localId:'a'}))
})

it('parar, Esc e Terminal Raw atuam só no lado escolhido',async()=>{
  mount({status:'working'},true)
  fireEvent.keyDown(field(),{key:'Escape'})
  fireEvent.click(document.querySelector('.parallel-chat .stop-btn')!)
  fireEvent.click(screen.getByRole('button',{name:/terminal raw/i}))
  fireEvent.click(screen.getByText('Confirmar'))
  expect(send.mock.calls.map(([m])=>m)).toEqual(Array(3).fill({type:'interrupt',localId:'b'}))
  act(()=>useStore.setState({sessions:{a:left,b:right}}))
  // Só o lado dele vira terminal: a conversa principal fica onde estava.
  await waitFor(()=>expect(useStore.getState().rawIds).toEqual(['b']))
  expect(useStore.getState()).toMatchObject({view:'chat',activeLocalId:'a',beside:'b'})
})
it('perder acesso desmonta o painel antes de atualizar a lista de projetos',()=>{
  mount()
  act(()=>useStore.setState({me:{id:9,projectIds:[],isAdmin:false} as never}))
  expect(useStore.getState().beside).toBeUndefined()
  act(()=>useStore.setState({me:null}))
})
it('a colagem fica no campo de origem mesmo clicando na explicação e fechando por Esc',async()=>{
  mount({status:'working'},true)
  await waitFor(()=>expect(document.activeElement).toBe(field()))
  for(const el of document.querySelectorAll<HTMLTextAreaElement>('.chat-compose__area')){
    el.focus()
    fireEvent.paste(el,{clipboardData:{files:[],getData:()=>github}})
    const notice=document.querySelector('.paste-review strong')!
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.click(notice)
    fireEvent.keyDown(document.activeElement!,{key:'Escape'})
    expect(document.querySelector('.paste-review')).toBeNull()
    expect(document.activeElement).toBe(el)
    expect(el.value).toBe('')
  }
  expect(send).not.toHaveBeenCalled()
})

it('controles da direita endereçam inclusive a preferência de retomada à aba extra',async()=>{
  mount({},true)
  fireEvent.click(screen.getAllByTestId('session-controls-pill')[1])
  fireEvent.click(await screen.findByRole('checkbox',{name:'Iniciar com o Claudinei'}))
  expect(fetch).toHaveBeenCalledWith('/api/projects/1/terminals/claude/restart?tabId=b',expect.objectContaining({method:'PATCH'}))
  fireEvent.keyDown(screen.getByRole('checkbox',{name:'Iniciar com o Claudinei'}),{key:'Escape'})
  expect(document.querySelector('.sess-pop')).toBeNull()
})
it('painel oculto conserva o conteúdo da lista sem pintar mensagens e fragmentos novos',async()=>{
  mount({status:'working'})
  act(()=>useStore.setState({hiddenChatId:'b'}))
  act(()=>useStore.setState({chat:{b:[{kind:'user_text',text:'mais um',key:'b9'}]},streaming:{b:'escrevendo ao fundo'}}))
  expect(screen.queryByText('mais um')).toBeNull()
  expect(screen.queryByText('escrevendo ao fundo')).toBeNull()
  expect(useStore.getState().chat.b.length).toBe(1)
  act(()=>useStore.setState({hiddenChatId:undefined}))
  await screen.findByText('mais um')
  await screen.findByText('escrevendo ao fundo')
  act(()=>useStore.setState({streaming:{}}))
})
it('teclado alternado não repete envios nem confunde os dois campos',()=>{
  mount({},true)
  const a=document.querySelector('textarea')!,b=field()
  for(const [i,el] of [a,b,b,a].entries()){
    el.focus()
    fireEvent.change(el,{target:{value:'texto '+i}})
    fireEvent.keyDown(el,{key:'Enter',ctrlKey:true})
  }
  expect(send.mock.calls.map(([m])=>m.localId)).toEqual(['a','b','b','a'])
})

it('troca de execução durante a confirmação cancela o Raw anterior',()=>{
  mount({status:'working',generation:'g1'})
  fireEvent.click(screen.getByRole('button',{name:/terminal raw/i}))
  expect(screen.getByText('Confirmar')).toBeTruthy()
  act(()=>useStore.setState({sessions:{a:left,b:{...right,generation:'g2'}}}))
  expect(screen.queryByText('Confirmar')).toBeNull()
  expect(send).not.toHaveBeenCalled()
  expect(useStore.getState().view).toBe('chat')
})
it('compactar pelo controle da segunda sessão não envia à principal',async()=>{
  useStore.setState({engines:[{id:'claude',label:'Claude',models:[],permissions:[],efforts:[],contextManagement:true} as never]})
  mount({},true)
  fireEvent.click(screen.getAllByTestId('session-controls-pill')[1])
  fireEvent.click(await screen.findByTestId('compact-now'))
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toMatchObject({localId:'b',text:'/compact'})
})

it('atalho de página sem foco não despacha nenhum dos dois rascunhos',()=>{
  mount({},true)
  const a=document.querySelector('textarea')!,b=field()
  for(const el of [a,b])fireEvent.change(el,{target:{value:'preservar'}})
  fireEvent.keyDown(document.body,{key:'Enter',code:'Enter',ctrlKey:true})
  expect(send).not.toHaveBeenCalled()
  expect([a.value,b.value]).toEqual(['preservar','preservar'])
})
it.each(['generation','engineSessionId'] as const)('Raw reconfere %s mesmo sem remontar o botão',key=>{
  const live={...right,generation:'g1'}
  useStore.setState({sessions:{a:left,b:live}})
  render(<RawButton session={live} parallel/>)
  act(()=>useStore.setState({sessions:{a:left,b:{...live,[key]:'outra'}}}))
  fireEvent.click(screen.getByRole('button',{name:/terminal raw/i}))
  expect(useStore.getState().view).toBe('chat')
  expect(useStore.getState().activeLocalId).toBe('a')
})

it('usa o nome de apresentação do motor nos dois painéis sem repetir o nome da aba padrão',()=>{
  useStore.setState({engines:[{id:'claude',label:'Claude Code'} as never],
    tabs:{1:[{tabId:'a',name:'claude',engine:'claude'},{tabId:'b',name:'Executor',engine:'claude'}] as never}})
  mount({},true)
  const names=()=>Array.from(document.querySelectorAll('.split-name')).map(el=>el.textContent)
  // O terminal é o mesmo e já está em cima: o lado diz só a aba.
  expect(names()).toEqual(['Executor · Claude Code · ociosa'])
  // Em tela estreita só uma cabe, e os nomes são o caminho de uma para a outra.
  act(()=>useStore.setState({hiddenChatId:'a'}))
  expect(names()).toEqual(['Claude Code','Executor · Claude Code'])
  expect(document.querySelector('.parallel-chat .split-destination')?.textContent).toBe('Loja · Executor · Claude Code')
})
