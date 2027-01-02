import {render,fireEvent,screen,waitFor,cleanup} from '@testing-library/react'
import {it,afterEach,expect,vi} from 'vitest'
import {FlowAnswerCard,WorkflowRows} from '../components/WorkflowDecision'
import {useWorkflowInbox,useWorkflowNotices} from '../workflowInbox'
import {useStore} from '../store'

const initial=useStore.getState()
afterEach(()=>{cleanup();useStore.setState(initial);useWorkflowInbox.setState({items:[]},true)})
const decision={kind:'ask' as const,run:'r',name:'escolha',revision:4,title:'Escolha um',choices:['A','B'],label:'teste'}
it('dois cliques na resposta da fila enviam uma vez e avisam se outro aparelho decidiu',async()=>{
  const send=vi.fn(async()=>{throw {status:409}})
  render(<FlowAnswerCard decision={decision} send={send}/>)
  fireEvent.click(screen.getByText('A'))
  fireEvent.click(screen.getByText('B'))
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(expect.objectContaining({name:'escolha',run:'r',revision:4,choice:'answer',value:'A'}))
  await waitFor(()=>expect(screen.getByRole('status').textContent).toMatch(/resolvido/))
  expect(screen.getByText('B').matches(':disabled')).toBe(true)
})
it('a troca de usuário oculta a pendência antes da próxima consulta',async()=>{
  useStore.setState({authStatus:'ready',me:{id:1,isAdmin:true} as never})
  useWorkflowInbox.setState({owner:1,items:[{key:'e',project:1,label:'teste',decision}]})
  function View(){return <>{useWorkflowNotices()[0]?.label}</>}
  render(<View/>)
  expect(screen.getByText('teste')).toBeDefined()
  useStore.setState({me:{id:2,isAdmin:true} as never})
  await waitFor(()=>expect(screen.queryByText('teste')).toBeNull())
})

it('avisos só permitem responder a escolhas inteiras e aprovações com a mesma versão na tela',async()=>{
  const {quickChoices,replyFor}=await import('../workflowNotification')
  const item={key:'key',project:7,label:'Entrega',decision}
  const actions=quickChoices(item,2)
  expect(actions.map(x=>x.title)).toEqual(['A','B'])
  expect(replyFor(item,item,actions,1)).toMatchObject({action:'decide',id:'r',name:'escolha',revision:4,choice:'answer',value:'B'})
  expect(replyFor(item,{...item,decision:{...decision,revision:5}},actions,1)).toBeUndefined()
  expect(replyFor(item,{...item,project:8},actions,1)).toBeUndefined()
  expect(quickChoices(item,1)).toEqual([])
  expect(quickChoices({...item,decision:{...decision,kind:'approval'}},2).map(a=>a.choice)).toEqual(['approve','deny'])
  for(const kind of ['signal','uncertain'] as const)expect(quickChoices({...item,decision:{...decision,kind}},2)).toEqual([])
  expect(quickChoices({draft:'a',hash:'v',key:'k',project:7,label:'código'},2)).toEqual([])
  expect(quickChoices({...item,decision:{...decision,title:'x'.repeat(160)}},2)).toEqual([])
})

it('um botão no aviso depende da janela e do trabalhador que o criou e só é aceito uma vez',async()=>{
  const {offerReply}=await import('../workflowNotification')
  const worker=Object.assign(new EventTarget(),{state:'activated',postMessage:vi.fn()})
  const bus=Object.assign(new EventTarget(),{register:vi.fn(async()=>({active:worker,getNotifications:async()=>[]}))})
  const send=vi.fn(),open=vi.fn()
  vi.stubGlobal('isSecureContext',true)
  vi.stubGlobal('Notification',{permission:'granted',maxActions:2})
  const old=Object.getOwnPropertyDescriptor(navigator,'serviceWorker')
  Object.defineProperty(navigator,'serviceWorker',{value:bus,configurable:true})
  try{
    const close=offerReply({project:1,key:'k',label:'teste',decision},'Meu projeto',open,send)
    await waitFor(()=>expect(worker.postMessage).toHaveBeenCalledTimes(1))
    const {nonce}=worker.postMessage.mock.calls[0][0]
    const click=(source:object,id:string)=>bus.dispatchEvent(Object.assign(new Event('message'),{
      source,data:{type:'workflow-reply',nonce:id,action:'reply-1'}
    }))
    click({},nonce);click(worker,'outra')
    expect(send).not.toHaveBeenCalled()
    click(worker,nonce);click(worker,nonce)
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][1]).toBe(1)
    expect(open).not.toHaveBeenCalled()
    close()
  }finally{
    vi.unstubAllGlobals()
    if(old)Object.defineProperty(navigator,'serviceWorker',old)
    else Reflect.deleteProperty(navigator,'serviceWorker')
  }
})
it.each([['denied','uso'],['missing','cadastre'],['program','programa'],['renew','aprovação']] as const)('S5 espera por %s com nome e motivo', (reason,hint)=>{
  render(<FlowAnswerCard decision={{...decision,kind:'vault',title:'vault',vault:{reason,credential:'deploy'}}} send={vi.fn()}/>)
  expect(screen.getByRole('group').textContent).toContain('deploy')
  expect(screen.getByRole('group').textContent?.toLowerCase()).toContain(hint)
  expect(screen.getByRole('group').textContent).not.toContain('Abra o cofre')
})
it('S5 a fila mostra a operação e aguarda a segunda escolha para aprovar a nova identidade',async()=>{
  useStore.setState({projects:[{id:1,name:'Demo'}] as never})
  useWorkflowInbox.setState({owner:1,open:'abc'})
  const actions:any[]=[]
  const stub=vi.spyOn(globalThis,'fetch').mockImplementation(async(_u,o)=>{
    actions.push(JSON.parse(String(o?.body)))
    return Response.json({proof:'v2',operation:{argv:['npm','test'],secrets:{TOKEN:'deploy'}},credentials:['deploy'],
      daily:1,until:Date.now()+3600000,version:3})
  })
  try{
    render(<WorkflowRows items={[{key:'abc',label:'Exemplo',project:1,decision:{...decision,title:'vault',kind:'vault',
      vault:{credential:'deploy',reason:'renew'}}}]}/>)
    expect(screen.queryByText('Abrir o cofre')).toBeNull()
    fireEvent.click(screen.getByText('Conferir o uso'))
    await screen.findByText(/npm/)
    expect(actions).toEqual([{action:'reviewCredential',id:'r',name:'escolha',revision:4}])
    fireEvent.click(screen.getByText('Aprovar o uso nesta versão'))
    await waitFor(()=>expect(actions[1]).toEqual({...actions[0],proof:'v2'}))
  }finally{stub.mockRestore()}
})
