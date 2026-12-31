import {it,expect,vi,afterEach,beforeEach} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {TasksPanel} from '../components/TasksPanel'
import {useStore} from '../store'

const initial=useStore.getState()
const executor={localId:'right',generation:'g',tabId:'second',attempt:'first'}
const task={id:1,fromProjectId:1,toProjectId:2,fromProjectName:'A',toProjectName:'B',fromTabId:'source',
  requestedTabId:'default',toTabId:'second',description:'Verificar',result:'conclusão',status:'in_progress',executor}
const link={...executor,kind:'live',conversation:'thread',question:'quest'}
const json=(x:unknown)=>new Response(JSON.stringify(x))
const me={id:1,isAdmin:false,projectIds:[1,2]}
beforeEach(()=>{
  useStore.setState({view:'tasks',activeLocalId:undefined,me:me as never,tasks:[],sessions:{
    right:{...executor,engineSessionId:'thread',status:'working',projectId:2,pendingQuestion:{toolUseId:'quest'}} as never,
    wrong:{...executor,localId:'wrong',tabId:'default',engineSessionId:'other',projectId:2} as never}})
})
afterEach(()=>{Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal');cleanup();vi.restoreAllMocks();useStore.setState(initial)})
async function setup(resolve:()=>Promise<Response>){
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>String(url).includes('/execution?')?resolve():json(String(url).includes('silent')?[]:[task]))
  render(<TasksPanel/>)
  fireEvent.click(await screen.findByRole('button',{name:/Detalhes/}))
}
it('revalida destino e bloqueio por tentativa e aceita conclusão durante a leitura',async()=>{
  await setup(async()=>{useStore.setState({tasks:[{...task,status:'completed'} as never]});return json(link)})
  expect(screen.getByText('Ir ao bloqueio')).toBeTruthy()
  fireEvent.click(screen.getByText('Abrir conversa'))
  await waitFor(()=>expect(useStore.getState().activeLocalId).toBe('right'))
})
it.each(['terminal','identidade','tentativa','conversa','bloqueio'])('descarta uma resposta tardia por %s',async kind=>{
  let done!:(response:Response)=>void
  await setup(()=>new Promise(r=>{done=r}))
  fireEvent.click(screen.getByText('Ir ao bloqueio'))
  await act(async()=>{
    if(kind==='terminal') useStore.getState().openSession('wrong')
    if(kind==='identidade') useStore.setState({me:{...me,projectIds:[2]} as never})
    if(kind==='tentativa') useStore.setState({tasks:[{...task,executor:{...executor,attempt:'new'}} as never]})
    done(json({...link,...kind==='conversa'&&{conversation:'x'},...kind==='bloqueio'&&{question:'x'}}))
  })
  expect(useStore.getState().activeLocalId).not.toBe('right')
  if(kind==='identidade') expect(document.body.textContent).not.toMatch(/Verificar|conclusão|Abrir conversa/)
})
it('abre histórico salvo sem enviar e fecha ao perder acesso',async()=>{
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value(){this.open=true}})
  await setup(async()=>json({kind:'archive',attempt:'first',page:{events:[],atStart:true,before:0}}))
  fireEvent.click(screen.getByText('Abrir conversa'))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  act(()=>useStore.setState({me:{...me,projectIds:[1]} as never}))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('reconecta cinco filhos sem reaproveitar o detalhe de outra geração',async()=>{
  const {RunningSubagents}=await import('../components/RunningSubagents')
  const reports=Array.from({length:5},(_,i)=>({id:String(i),engine:'codex' as const,steps:[],recent:[],
    description:'Filho '+i,lastActivityAt:Date.now()-i*600000,summary:'etapa '+i}))
  const panel=(n:number)=><RunningSubagents items={[]} localId="right" progress={reports.slice(0,n)}/>
  const {rerender}=render(panel(5))
  fireEvent.click(screen.getByText('Filho 2'))
  expect(screen.getByRole('region').textContent).toContain('etapa 2')
  rerender(panel(4))
  expect(screen.queryByText('Filho 4')).toBeNull()
  act(()=>useStore.setState(s=>({sessions:{right:{...s.sessions.right,generation:'new'}}})))
  expect(screen.queryByRole('region')).toBeNull()
  fireEvent.click(screen.getByText('Filho 2'))
  act(()=>useStore.setState({me:{...me,projectIds:[1]} as never}))
  expect(document.body.textContent).not.toContain('Filho')
})

it('conversa indisponível mantém a linha e identidade da tarefa',async()=>{
  await setup(async()=>new Response('{}',{status:404}))
  fireEvent.click(screen.getByText('Abrir conversa'))
  await waitFor(()=>expect(screen.getAllByText('Indisponível').length).toBeGreaterThan(0))
  expect(useStore.getState().tasks.map(t=>t.id)).toEqual([1])
})
it.each(['tela','volta à tela','tentativa'])('abrir conversa ignora troca de %s, mesmo com o mesmo terminal ativo',async kind=>{
  let done!:(r:Response)=>void
  await setup(()=>new Promise(r=>{done=r}))
  const open=vi.fn()
  useStore.setState({openSession:open})
  fireEvent.click(screen.getByText('Abrir conversa'))
  await act(async()=>{
    if(kind!=='tentativa')useStore.setState({view:'dashboard'})
    if(kind==='volta à tela')useStore.setState({view:'tasks'})
    done(json({...link,attempt:kind==='tentativa'?'outra':link.attempt}))
  })
  expect(open).not.toHaveBeenCalled()
  expect(useStore.getState().activeLocalId).toBeUndefined()
})
it('duas reconexões atualizam a conta, os projetos e a origem restrita de uma vez',()=>{
  const snap=(projectIds:number[])=>useStore.getState().applyWsMessage({type:'sessions_snapshot',sessions:[],
    access:{user:{...me,projectIds},projects:projectIds.map(id=>({id,name:'nome'+id}))}})
  useStore.setState({tasks:[task as never]})
  snap([1,2]);snap([2])
  expect(useStore.getState().me?.projectIds).toEqual([2])
  expect(useStore.getState().projects.map(p=>p.id)).toEqual([2])
  expect(useStore.getState().tasks.some(t=>t.fromProjectName==='A')).toBe(false)
})

it('F2a preserva a orientação local no fim da tarefa e não inicia outro turno',async()=>{
  useStore.setState({me:{...me,isAdmin:true} as never})
  const calls:any[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
    if(!String(url).includes('guidance'))return json(String(url).includes('silent')?[]:[task])
    const call=JSON.parse(String(init?.body))
    calls.push(call)
    if(call.action==='resolve')return json({executor:{capability:'send_executor',reason:'active',binding:'e'},manager:{capability:'guide_manager',reason:'active',binding:'m'}})
    return json({operationId:call.operationId,state:'uncertain'})
  })
  render(<TasksPanel/>)
  fireEvent.click(await screen.findByRole('button',{name:/Detalhes/}))
  fireEvent.click(screen.getByText('Orientar'))
  const field=await screen.findByRole('textbox',{name:'Orientação'})
  fireEvent.change(field,{target:{value:'verifique o segundo caso'}})
  const actButton=screen.getByText('Enviar ao executor')
  fireEvent.click(actButton)
  fireEvent.click(actButton)
  expect(await screen.findByText('Consultar envio')).toBeTruthy()
  expect(calls.map(x=>x.action)).toEqual(['resolve','send'])
  expect(calls[1]).toMatchObject({source:{task:1,attempt:'first'},binding:'e',target:'executor'})
  fireEvent.click(screen.getByText('Consultar envio'))
  await waitFor(()=>expect(calls.at(-1)).toMatchObject({action:'receipt',operationId:calls[1].operationId}))
  expect(calls[2]).not.toHaveProperty('text')
  act(()=>useStore.setState({tasks:[{...task,status:'completed'} as never]}))
  expect(screen.getByDisplayValue('verifique o segundo caso')).toBeTruthy()
  expect(screen.queryByText('Enviar ao executor')).toBeNull()
  expect(screen.getByText('Abrir conversa')).toBeTruthy()
  expect(calls.filter(x=>x.action==='send')).toHaveLength(1)
  act(()=>useStore.setState({me:{...me,id:2} as never}))
  expect(screen.queryByDisplayValue('verifique o segundo caso')).toBeNull()
})

it('F2a troca de objeto de conta e nova tentativa preservam rascunho, consulta 404 permite editar',async()=>{
  const {Guidance}=await import('../components/Guidance')
  const source={task:8,attempt:'a'}
  useStore.setState({me:{...me,isAdmin:true} as never})
  const calls:any[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    const call=JSON.parse(String(init?.body))
    calls.push(call)
    if(call.action==='resolve')return json({executor:{capability:'send_executor',reason:'active',binding:'e'},manager:{capability:'view',reason:'permission'}})
    if(call.action==='receipt')return new Response('{}',{status:404})
    if(calls.filter(c=>c.action==='send').length===1)throw Error('offline')
    return json({operationId:call.operationId,state:'confirmed'})
  })
  const v=render(<Guidance source={source}/>)
  fireEvent.click(screen.getByText('Orientar'))
  const box=await screen.findByRole('textbox')
  fireEvent.change(box,{target:{value:'rascunho de envio'}})
  fireEvent.click(screen.getByText('Enviar ao executor'))
  act(()=>useStore.setState({me:{...me,isAdmin:true} as never}))
  fireEvent.click(await screen.findByText('Consultar envio'))
  await waitFor(()=>expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(false))
  fireEvent.click(screen.getByText('Enviar ao executor'))
  await screen.findByText('Orientação enviada.')
  expect(calls[3].operationId).toBe(calls[1].operationId)
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'guardado'}})
  v.rerender(<Guidance source={{task:8,attempt:'b'}}/>)
  expect(screen.getByDisplayValue('guardado')).toBeTruthy()
})
it('F2a orientação de filho nativo está disponível para quem escreve no projeto',async()=>{
  const {Guidance}=await import('../components/Guidance')
  render(<Guidance source={{localId:'a',generation:'g',childId:'x'}}/>)
  expect(screen.getByText('Orientar o agente principal')).toBeTruthy()
})

it('F2a um evento da fila atualiza a entrega sem pedir novo envio',async()=>{
  const {Guidance}=await import('../components/Guidance')
  const calls:string[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    const call=JSON.parse(String(init?.body))
    calls.push(call.action)
    if(call.action==='resolve')return json({executor:{capability:'send_executor',reason:'active',binding:'e'},manager:{capability:'view',reason:'permission'}})
    return json({operationId:call.operationId,state:call.action==='send'?'accepted':'rejected',paused:call.action==='send'})
  })
  render(<Guidance source={{task:88,attempt:'a'}}/>)
  fireEvent.click(screen.getByText('Orientar'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'texto em espera'}})
  fireEvent.click(screen.getByText('Enviar ao executor'))
  await screen.findByText('A fila do destino está pausada.')
  act(()=>useStore.setState({queues:{}}))
  await screen.findByText(/orientação foi recusada/)
  expect(screen.getByDisplayValue('texto em espera')).toBeTruthy()
  expect(calls).toEqual(['resolve','send','receipt'])
})

it('reconexão com outra conta exige autenticação antes de aplicar a lista',()=>{
  useStore.setState({authStatus:'ready'})
  useStore.getState().applyWsMessage({type:'sessions_snapshot',sessions:[],access:{user:{...me,id:44},projects:[{id:33}]}})
  expect(useStore.getState()).toMatchObject({authStatus:'login',me:null})
  expect(useStore.getState().projects.map(p=>p.id)).not.toContain(33)
})
it('lista de projetos pedida antes da reconexão não substitui o novo acesso',async()=>{
  const {initialProjects}=await import('../initialProjects')
  let resolve!:(x:any)=>void
  const done=initialProjects(new Promise(r=>{resolve=r}),()=>true)
  useStore.getState().applyWsMessage({type:'sessions_snapshot',sessions:[],access:{user:{...me,projectIds:[2]},projects:[{id:2}]}})
  resolve([{id:1}]);await done
  expect(useStore.getState().projects.map(p=>p.id)).toEqual([2])
})

it('F2a recuperar o texto do filho após fim e bloqueio usa ação explícita para o pai',async()=>{
  const {Guidance,FinishedGuidance}=await import('../components/Guidance')
  const source={localId:'right',generation:'g',childId:'terminou'}
  const calls:any[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    const m=JSON.parse(String(init?.body))
    calls.push(m)
    return json(m.action==='resolve'?{manager:{reason:'active',capability:'guide_manager',binding:'abc'}}:
      {state:'confirmed',operationId:m.operationId})
  })
  const v=render(<Guidance source={source}/>)
  fireEvent.click(screen.getByText('Orientar o agente principal'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'orientação preservada'}})
  v.unmount()
  act(()=>useStore.setState({authStatus:'locked',me:null}))
  act(()=>useStore.setState({authStatus:'ready',me:{...me} as never}))
  render(<FinishedGuidance localId="right" generation="g" active={[]}/>)
  expect(await screen.findByDisplayValue('orientação preservada')).toBeTruthy()
  const button=screen.getByText('Enviar ao agente principal')
  fireEvent.click(button);fireEvent.click(button)
  await waitFor(()=>expect(calls.filter(c=>c.action==='send')).toHaveLength(1))
  expect(calls.at(-1)).toMatchObject({source:{...source,parentMessage:true,tabId:'second',conversation:'thread'},target:'manager'})
})
it.each(['perfil','projetos'])('F2a não reabre orientação de outra autorização ao mudar %s',async kind=>{
  const {Guidance}=await import('../components/Guidance')
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({manager:{reason:'active',binding:'abc'}}))
  const v=render(<Guidance source={{localId:'s',generation:'g',childId:'rascunho'}}/>)
  fireEvent.click(screen.getByText('Orientar o agente principal'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'não mover'}})
  act(()=>useStore.setState({me:{...me,...(kind==='perfil'?{isAdmin:true}:{projectIds:[1]})} as never}))
  expect(screen.queryByDisplayValue('não mover')).toBeNull()
  v.unmount()
})
it('F2a evento antes da resposta encontra retenção sem deixar segunda cópia no campo',async()=>{
  const {Guidance}=await import('../components/Guidance')
  const actions:string[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    const m=JSON.parse(String(init?.body));actions.push(m.action)
    if(m.action==='resolve')return json({manager:{reason:'active',binding:'abc'}})
    if(m.action==='send'){useStore.setState({queues:{}});return json({operationId:m.operationId,state:'accepted'})}
    return json({operationId:m.operationId,state:'rejected',held:true,reason:'permission'})
  })
  render(<Guidance source={{localId:'s',generation:'g',childId:'retido'}}/>)
  fireEvent.click(screen.getByText('Orientar o agente principal'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'não duplicar'}})
  fireEvent.click(screen.getByText('Orientar o agente principal'))
  await screen.findByText(/retida na fila/i)
  expect(screen.getByRole('status').textContent).toContain('Você não pode escrever neste destino.')
  expect(screen.queryByDisplayValue('não duplicar')).toBeNull()
  expect(actions).toEqual(['resolve','send','receipt'])
})

it.each([[409,'queue_full','A fila está cheia. O texto continua aqui.'],[403,'permission','Você não pode escrever neste destino.']] as const)(
  'F2a recusa %i mostra o motivo e deixa o texto editável',async(status,code,message)=>{
    const {Guidance}=await import('../components/Guidance')
    vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
      const call=JSON.parse(String(init?.body))
      if(call.action==='resolve')return json({executor:{reason:'active',binding:'e'},manager:{reason:'offline'}})
      return new Response(JSON.stringify({code}),{status})
    })
    render(<Guidance source={{task:status,attempt:'teste'}}/>)
    fireEvent.click(screen.getByText('Orientar'))
    fireEvent.change(await screen.findByRole('textbox'),{target:{value:'corrigir'}})
    fireEvent.click(screen.getByText('Enviar ao executor'))
    await screen.findByText(message)
    expect((screen.getByDisplayValue('corrigir') as HTMLTextAreaElement).readOnly).toBe(false)
  })

it('o texto do filho acompanha a aba e conversa do pai, mesmo se a geração e outro acesso mudam',async()=>{
  const {Guidance,FinishedGuidance}=await import('../components/Guidance')
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({manager:{reason:'active',binding:'abc'}}))
  const form=render(<Guidance source={{localId:'right',generation:'g',childId:'mudou'}}/>)
  fireEvent.click(screen.getByText('Orientar o agente principal'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'minha filha'}})
  form.unmount()
  const renderParent=(conversation:string,id=me.id)=>{
    const right=useStore.getState().sessions.right
    useStore.setState({me:{...me,id,projectIds:[2]} as never,sessions:{right:{...right,engineSessionId:conversation,generation:'nova'}}})
    const v=render(<FinishedGuidance localId="right" generation="nova" active={[]}/>)
    const found=!!screen.queryByDisplayValue('minha filha')
    v.unmount()
    return found
  }
  expect(renderParent('outra')).toBe(false)
  expect(renderParent('thread',9)).toBe(false)
  expect(renderParent('thread')).toBe(true)
})

it('mantém apenas a tarefa e o texto do operador ao perder o destino durante o envio',async()=>{
  const item={...task,id:707}
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
    if(!String(url).includes('guidance'))return json(useStore.getState().me?.projectIds?.includes(2)?[item]:[])
    if(JSON.parse(String(init?.body)).action==='resolve')return json({executor:{reason:'active',binding:'a'},manager:{reason:'offline'}})
    useStore.setState({tasks:[],me:{...me,projectIds:[1]} as never})
    return new Response('{}',{status:403})
  })
  render(<TasksPanel/>)
  fireEvent.click(await screen.findByRole('button',{name:/Detalhes/}))
  fireEvent.click(screen.getByText('Orientar'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'texto do dono'}})
  fireEvent.click(screen.getByText('Enviar ao executor'))
  expect((await screen.findByText('texto do dono')).closest('section')?.textContent).toContain('Você não pode escrever neste destino.')
  expect(document.body.textContent).toContain('#707')
  expect(document.body.textContent).not.toMatch(/Verificar|conclusão/)
  act(()=>useStore.setState({me:{...me,id:23,projectIds:[1]} as never}))
  expect(screen.queryByText('texto do dono')).toBeNull()
})
it('fim de tarefa não pede para copiar orientação na fila do gestor e a edição não é recusa',async()=>{
  const {Guidance}=await import('../components/Guidance')
  const source={task:903,attempt:'A'}
  let edited=false
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    const q=JSON.parse(String(init?.body))
    if(q.action==='resolve')return json({executor:{reason:'offline'},manager:{reason:'active',binding:'abc'}})
    return json({operationId:q.operationId,...edited?{state:'rejected',edited:true}:{state:'accepted'}})
  })
  const v=render(<Guidance source={source}/>)
  fireEvent.click(screen.getByText('Orientar'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'meu texto'}})
  fireEvent.click(screen.getByText('Orientar o gestor'))
  await screen.findByText(/Na fila/)
  v.rerender(<Guidance source={source} finished/>)
  expect(screen.queryByText(/copie o texto/)).toBeNull()
  edited=true
  act(()=>useStore.setState({queues:{}}))
  await screen.findByText(/editada na fila/)
  expect(screen.queryByDisplayValue('meu texto')).toBeNull()
})

it.each(['escrita','queda'])('gestor libera o campo e acompanha o recibo anterior após %s',async kind=>{
  const {Guidance}=await import('../components/Guidance')
  const source={task:kind==='queda'?990:991,attempt:'A'}
  const seen:string[]=[]
  let returned=false
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    const m=JSON.parse(String(init?.body))
    if(m.action==='resolve')return json({executor:{reason:'offline'},manager:{reason:'active',binding:'abc'}})
    if(m.action==='send')seen.push(m.text)
    return json({operationId:m.operationId,...returned?{state:'accepted',paused:true,returned:true}:
      {state:'uncertain',delivered:kind==='escrita'}})
  })
  render(<Guidance source={source}/>)
  fireEvent.click(screen.getByText('Orientar'))
  const field=await screen.findByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(field,{target:{value:'primeira'}})
  fireEvent.click(screen.getByText('Orientar o gestor'))
  await screen.findByText(kind==='queda'?/Sem confirmação/:/Orientação enviada/)
  expect(field.readOnly).toBe(false)
  expect(field.value).toBe('')
  fireEvent.change(field,{target:{value:'segunda'}})
  if(kind==='queda'){
    fireEvent.click(screen.getByText('Consultar envio'))
    await waitFor(()=>expect((screen.getByText('Consultar envio') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByText('Dispensar'))
    expect(screen.queryByText(/Sem confirmação/)).toBeNull()
  }else{
    returned=true
    act(()=>useStore.setState({queues:{}}))
    await screen.findByText(/Voltou à fila/)
  }
  expect(field.value).toBe('segunda')
  fireEvent.click(screen.getByText('Orientar o gestor'))
  await waitFor(()=>expect(seen).toEqual(['primeira','segunda']))
})

it('não restaura o texto do pai ao abrir diretamente outra conversa ou outra conta',async()=>{
  const {Guidance}=await import('../components/Guidance')
  const source={localId:'right',childId:'isolado',generation:'g'}
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({manager:{reason:'active',binding:'abc'}}))
  const v=render(<Guidance source={source}/>)
  fireEvent.click(screen.getByText('Orientar o agente principal'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'somente aqui'}})
  const right=useStore.getState().sessions.right
  const open=(engineSessionId:string,id:number)=>{
    act(()=>useStore.setState({sessions:{right:{...right,engineSessionId}},me:{...me,id} as never}))
    v.rerender(<Guidance source={source}/>)
    return !!screen.queryByDisplayValue('somente aqui')
  }
  expect(open('segunda',me.id)).toBe(false)
  expect(open('thread',45)).toBe(false)
  expect(open('thread',me.id)).toBe(true)
})
it('o 403 depois de desmontar o cartão solta a orientação só para o dono',async()=>{
  const {Guidance,UnavailableGuidance}=await import('../components/Guidance')
  const source={task:3258,attempt:'a'}
  useStore.setState({tasks:[{...task,id:source.task} as never]})
  let answer!:(r:Response)=>void
  const later=new Promise<Response>(resolve=>{answer=resolve})
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    if(JSON.parse(String(init?.body)).action==='resolve')return json({executor:{reason:'active',binding:'b'},manager:{reason:'offline'}})
    return later
  })
  const v=render(<Guidance source={source}/>)
  fireEvent.click(screen.getByText('Orientar'))
  fireEvent.change(await screen.findByRole('textbox'),{target:{value:'preservar 3258'}})
  fireEvent.click(screen.getByText('Enviar ao executor'))
  v.unmount()
  await act(async()=>answer(new Response('{}',{status:403})))
  useStore.setState({me:{...me,id:77,projectIds:[1]} as never})
  const lost=render(<UnavailableGuidance visible={new Set()}/>)
  expect(screen.queryByText('preservar 3258')).toBeNull()
  act(()=>useStore.setState({me:{...me,projectIds:[1]} as never}))
  screen.getByText('preservar 3258')
  lost.unmount()
  useStore.setState({me:me as never})
  render(<Guidance source={source}/>)
  screen.getByText('Você não pode escrever neste destino.')
  expect((screen.getByDisplayValue('preservar 3258') as HTMLTextAreaElement).readOnly).toBe(false)
})

it.each(['conversa', 'usuário'])('separa rascunhos com o mesmo id de filho por %s', async kind => {
  const { Guidance, FinishedGuidance } = await import('../components/Guidance')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ manager: { reason: 'active', binding: 'abc' } }))
  const source = { localId: 'right', generation: 'g', childId: 'homônimo-' + kind }
  const first = { id: 741, conversation: 'original-' + kind, text: 'primeiro-' + kind }
  const second = {
    id: kind === 'usuário' ? 742 : first.id,
    conversation: kind === 'conversa' ? 'outra' : first.conversation,
    text: 'segundo-' + kind,
  }
  function select({ id, conversation }: typeof first) {
    const right = useStore.getState().sessions.right
    useStore.setState({ me: { ...me, id } as never, sessions: { right: { ...right, engineSessionId: conversation } } })
  }
  // Sem um rascunho local, o formulário vazio se esconde mesmo se o filtro falhar.
  for (const draft of [first, second]) {
    select(draft)
    const view = render(<Guidance source={source} />)
    fireEvent.click(screen.getByText('Orientar o agente principal'))
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: draft.text } })
    view.unmount()
  }
  for (const [mine, other] of [[first, second], [second, first]]) {
    select(mine)
    const view = render(<FinishedGuidance localId="right" generation="g" active={[]} />)
    expect(screen.getAllByDisplayValue(mine.text)).toHaveLength(1)
    expect(screen.queryByDisplayValue(other.text)).toBeNull()
    view.unmount()
  }
})
