import {afterEach,it,expect,vi} from 'vitest'
import {render,cleanup,screen,fireEvent,waitFor} from '@testing-library/react'
import {LocalVaultDialog} from '../components/LocalVault'
import {PrivateDialog} from '../components/PrivateCards'
afterEach(()=>{cleanup();vi.restoreAllMocks()})
it('S5 oferece senha ao gerenciador, explica o risco e limpa após enviar',async()=>{
  const stub=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,o)=>Response.json({
    created:JSON.parse(String(o?.body)).action==='create',open:JSON.parse(String(o?.body)).action==='create',items:[],retry:0}))
  render(<LocalVaultDialog close={vi.fn()}/>)
  const input=await screen.findByLabelText('Senha mestra') as HTMLInputElement
  expect(input.autocomplete).toBe('new-password')
  expect(input.dataset.pastePolicy).toBe('private')
  expect(screen.getByText(/não há recuperação/i)).toBeTruthy()
  const phrase='frase longa de ensaio local'
  fireEvent.change(input,{target:{value:phrase}})
  fireEvent.change(screen.getByLabelText('Repita a senha mestra'),{target:{value:phrase}})
  fireEvent.click(screen.getByRole('button',{name:'Criar cofre'}))
  await screen.findByRole('button',{name:'Trancar agora'})
  expect(input.value).toBe('')
  expect(stub.mock.calls.filter(([,init])=>String(init?.body).includes(phrase))).toHaveLength(1)
  expect(JSON.stringify([localStorage,sessionStorage])).not.toContain(phrase)
})
it('S5 guardar no cartão é opcional, limpar ao trocar de origem e nunca autorizar um uso novo sozinho',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({state:'running'}))
  const card={id:'demo',localId:'s',generation:'g',tabId:'t',expires:Date.now()+10000,vault:true,localOpen:true,
    localNames:[{id:'id',name:'demo',revision:3,permitted:false,label:'demo'}],operation:'command' as const,
    fields:[{name:'TOKEN',delivery:'env' as const,label:'Chave'}],argv:['echo'],cwd:'.'}
  render(<PrivateDialog card={card} name="Teste" close={vi.fn()} done={vi.fn()}/>)
  expect((screen.getByLabelText('Guardar no cofre com o nome') as HTMLInputElement).checked).toBe(false)
  fireEvent.change(screen.getByLabelText('Chave'),{target:{value:'synthetic'}})
  fireEvent.change(screen.getAllByRole('combobox')[0],{target:{value:'local:demo'}})
  const button=screen.getByRole('button',{name:'Usar uma vez'}) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.click(screen.getByLabelText(/Acrescentar este uso/))
  fireEvent.click(button)
  await waitFor(()=>expect(send).toHaveBeenCalled())
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).values.TOKEN).toEqual({credential:'demo',permit:{id:'id',revision:3}})
})

it('S5 separa o aceite do arquivo da prova da senha e mostra os nomes antes do recomeço',async()=>{
  const actions:any[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_u,o)=>{
    const q=JSON.parse(String(o?.body));actions.push(q)
    return Response.json({items:[],open:false,retry:0,created:q.action!=='reset',
      recovery:q.action==='unlock'?{ticket:'t1',count:2,at:Date.now()}:undefined,
      reset:q.action==='previewReset'?{ticket:'t2',names:['meu-token']}:undefined})
  })
  render(<LocalVaultDialog close={vi.fn()}/>)
  fireEvent.change(await screen.findByLabelText('Senha mestra'),{target:{value:'frase longa de teste'}})
  fireEvent.click(screen.getByRole('button',{name:'Abrir o cofre'}))
  await screen.findByText(/não bate com o registro/)
  expect(actions.map(q=>q.action)).toEqual(['status','unlock'])
  fireEvent.click(screen.getByText('Aceitar este arquivo'))
  fireEvent.click(await screen.findByText(/Esqueci a senha/))
  await screen.findByText('meu-token')
  const button=screen.getByRole('button',{name:'Apagar o cofre'})
  expect(button.matches(':disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText(/Digite APAGAR/),{target:{value:'APAGAR'}})
  fireEvent.click(button)
  await screen.findByLabelText('Repita a senha mestra')
  expect(actions.slice(2)).toEqual([{action:'accept',ticket:'t1'},{action:'previewReset'},{action:'reset',ticket:'t2',confirm:'APAGAR'}])
})
it('S5 atalhos, busca e terminal atual marcado continuam corretos ao filtrar',async()=>{
  const {useStore}=await import('../store')
  const before=useStore.getState()
  useStore.setState({projects:[{id:2,name:'Segundo'},{id:1,name:'Atual'}] as never,
    activeLocalId:'one',sessions:{one:{projectId:1}} as never})
  const calls:any[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_u,o)=>{
    calls.push(JSON.parse(String(o?.body)))
    return Response.json({items:[],open:true,retry:0,created:true})
  })
  try{
    render(<LocalVaultDialog close={vi.fn()}/>)
    fireEvent.click(await screen.findByText('Adicionar credencial'))
    const p=screen.getByLabelText('Atual') as HTMLInputElement
    expect(p.checked).toBe(true)
    expect(screen.getAllByRole('checkbox')[0]).toBe(p)
    fireEvent.change(screen.getByLabelText('Buscar terminal'),{target:{value:'seg'}})
    fireEvent.click(screen.getByLabelText('Segundo'))
    fireEvent.click(screen.getByText('Chave SSH'))
    expect(screen.getByLabelText('Programa')).toHaveProperty('value','ssh')
    fireEvent.click(screen.getByLabelText(/Mais reservado/))
    for(const key of ['name','label','value'])fireEvent.change(document.querySelector('[name='+key+']')!,{target:{value:'demo'}})
    fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
    await waitFor(()=>expect(calls.at(-1)).toMatchObject({action:'save',projects:[1,2],kind:'file',anonymous:true,uses:[{kind:'command',program:'ssh'}]}))
  }finally{useStore.setState(before)}
})

it('S5 renovar envia somente o programa conferido e a versão exibida',async()=>{
  const step={index:0,at:Date.now(),path:'/usr/bin/gh',stamp:'a'.repeat(64)}
  const calls:any[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_u,o)=>{
    const q=JSON.parse(String(o?.body))
    calls.push(q)
    return Response.json({items:[{id:'demo',revision:2,kind:'token',projects:[1],label:'Demo',name:'deploy',
      uses:[{kind:'command',program:'gh',args:['status']}],updated:Date.now(),changed:q.action==='renew'?[]:[step]}],open:true,retry:0,created:true})
  })
  render(<LocalVaultDialog close={vi.fn()}/>)
  await screen.findByText(/O programa mudou/)
  expect(screen.getByText(/\/usr\/bin\/gh/).textContent).toContain('status')
  fireEvent.click(screen.getByRole('button',{name:'Conferir e permitir de novo'}))
  await waitFor(()=>expect(calls.at(-1)).toEqual({action:'renew',id:'demo',revision:2,index:0,stamp:step.stamp}))
})
