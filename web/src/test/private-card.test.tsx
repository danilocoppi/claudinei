import { afterEach, expect, it, vi } from 'vitest'
import { render, fireEvent, screen, waitFor, cleanup } from '@testing-library/react'
import { PrivateDialog, PrivateHistory } from '../components/PrivateCards'
const card={repo:'org/private',id:'once',localId:'s',generation:'g',tabId:'t',expires:Date.now()+300000,vault:true}
afterEach(()=>{cleanup();vi.restoreAllMocks()})
it('não entrega por Enter, não salva e não põe o valor na recusa',async()=>{
  const done=vi.fn()
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({state:'denied'}))
  render(<PrivateDialog card={card} name="Teste" close={vi.fn()} done={done}/>)
  const input=screen.getByLabelText('Token do GitHub') as HTMLInputElement
  expect(input.type).toBe('password')
  fireEvent.change(input,{target:{value:'test-only-canary'}})
  fireEvent.keyDown(input,{key:'Enter',ctrlKey:true})
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Recusar'))
  await waitFor(()=>expect(done).toHaveBeenCalledWith('denied'))
  expect(input.value).toBe('')
  expect(JSON.stringify([send.mock.calls,localStorage,sessionStorage])).not.toContain('test-only-canary')
})
it('limpa ao trocar a origem e envia só a referência ao servidor',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({state:'ok'}))
  const done=vi.fn()
  render(<PrivateDialog card={card} name="Teste" close={vi.fn()} done={done}/>)
  fireEvent.change(screen.getByLabelText('Token do GitHub'),{target:{value:'synthetic'}})
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'op'}})
  const input=screen.getByLabelText('Referência do 1Password') as HTMLInputElement
  expect(input.value).toBe('')
  fireEvent.change(input,{target:{value:'op://vault/item/key'}})
  fireEvent.click(screen.getByText('Usar uma vez'))
  await waitFor(()=>expect(done).toHaveBeenCalledWith('ok'))
  expect(send.mock.calls[0][1]?.body).toEqual(JSON.stringify({ref:'op://vault/item/key'}))
})
it('não aceita o token em HTTP fora de localhost',()=>{
  vi.stubGlobal('location',{hostname:'example.test',protocol:'http:'})
  try {
    render(<PrivateDialog card={card} name="Teste" close={vi.fn()} done={vi.fn()}/>)
    expect((screen.getByLabelText('Token do GitHub') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('HTTPS')
  } finally { vi.unstubAllGlobals() }
})

const command={...card,repo:undefined,operation:'command' as const,argv:['bash','-lc','deploy "teste"'],cwd:'app',timeout:60,
  purpose:'Atualizar o ambiente',fields:[{name:'SECRET',label:'Senha',delivery:'env' as const},
    {name:'CERT',label:'Certificado',delivery:'file' as const,optional:true}]}
it('mostra argumentos e shell e autoriza dois campos sem dar Enter ou guardar',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({state:'running'}))
  render(<PrivateDialog card={command} name="Teste" close={vi.fn()} done={vi.fn()}/>)
  expect(screen.getByText(/shell/i)).toBeTruthy()
  expect(screen.getByText('Atualizar o ambiente')).toBeTruthy()
  expect(screen.getByText(JSON.stringify(command.argv[2]))).toBeTruthy()
  const input=screen.getByLabelText('Senha') as HTMLInputElement
  fireEvent.change(input,{target:{value:'my-secret'}})
  fireEvent.keyDown(input,{key:'Enter'})
  expect(send).not.toHaveBeenCalled()
  fireEvent.change(screen.getAllByRole('combobox')[1],{target:{value:'op'}})
  fireEvent.change(screen.getByLabelText('Referência do 1Password'),{target:{value:'op://Example/Account/cert'}})
  fireEvent.change(screen.getAllByRole('combobox')[2],{target:{value:'1'}})
  const approve=screen.getByRole('button',{name:/Permitir por 1 h/})
  expect(fireEvent.keyDown(approve,{key:'Enter'})).toBe(false)
  fireEvent.click(approve)
  await waitFor(()=>expect(send).toHaveBeenCalledTimes(1))
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({hours:1,values:{SECRET:{value:'my-secret'},CERT:{ref:'op://Example/Account/cert'}}})
  expect(input.value).toBe('')
  expect(JSON.stringify([localStorage,sessionStorage])).not.toContain('my-secret')
})

it('preserva linhas no campo privado sem guardar e limpa ao sair',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({state:'running'}))
  const v='linha 1\nlinha 2'
  const {unmount}=render(<PrivateDialog card={command} name="Teste" close={vi.fn()} done={vi.fn()}/>)
  const input=screen.getByLabelText('Senha') as HTMLInputElement
  fireEvent.paste(input,{clipboardData:{getData:()=>v}})
  expect(input.value).not.toContain('linha')
  fireEvent.click(screen.getByRole('button',{name:'Usar uma vez'}))
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).values.SECRET.value).toBe(v)
  unmount()
  expect(input.value).toBe('')
})

it('o histórico distingue HTTP de consulta ao GitHub e de comando',async()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({permissions:[],uses:
    ['ok','failed'].map(state=>({id:state,operation:'http',engine:'codex',at:Date.now(),state,command:'GET',code:state==='ok'?200:403}))}))
  render(<PrivateHistory projectId={77} close={vi.fn()}/>)
  await screen.findByText(/200/)
  expect(screen.getByText(/Solicitação concluída/)).toBeTruthy()
  expect(screen.getByText(/destino recusou/)).toBeTruthy()
  expect(screen.queryByText(/Repositório acessível/)).toBeNull()
})
it('mostra usos e revoga somente a permissão escolhida',async()=>{
  const token={...command,until:Date.now()+1000}
  let permissions=[token,{...token,id:'other'}]
  const call=vi.spyOn(globalThis,'fetch').mockImplementation(async url=>{
    if(String(url)==='/api/private/other/revoke'){
      permissions=[token]
      return Response.json({ok:true})
    }
    return Response.json({permissions,uses:[{id:'old',engine:'codex',tabId:'t',operation:'command',
      at:Date.now(),state:'failed',code:9,command:'test'}]})
  })
  render(<PrivateHistory projectId={77} close={vi.fn()}/>)
  const buttons=await screen.findAllByText('Revogar')
  expect(buttons).toHaveLength(2)
  expect(screen.getByText(/Saída 9/)).toBeTruthy()
  fireEvent.click(buttons[1])
  await waitFor(()=>expect(screen.getAllByText('Revogar')).toHaveLength(1))
  expect(call.mock.calls[1][1]?.method).toBe('POST')
  expect(call.mock.calls[0][0]).toBe('/api/private/history?projectId=77')
})

it('inclui só o estado no resumo de ausência e notifica uma vez',async()=>{
  const {usePrivateSync}=await import('../privateState')
  const {useStore}=await import('../store')
  const {useAway}=await import('../away')
  const {AwaySummary}=await import('../components/AwaySummary')
  const alert=vi.fn()
  vi.stubGlobal('Notification',class {static permission='granted';constructor(...args:unknown[]){alert(...args)}})
  const initial=useStore.getState()
  try{
    useStore.setState({authStatus:'ready',me:{isAdmin:true,id:1},projects:[{id:1,name:'Exemplo'}],
      sessions:{s:{projectId:1,engine:'claude',generation:'g',localId:'s',status:'idle'}}} as never)
    useAway.setState({returned:true,since:Date.now()})
    vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json([{...card,state:'pending'}]))
    function Test(){usePrivateSync();return <AwaySummary/>}
    render(<Test/>)
    expect(await screen.findByText(/Exemplo/)).toBeTruthy()
    expect(alert).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(alert.mock.calls)).not.toContain(card.repo)
  }finally{vi.unstubAllGlobals();useStore.setState(initial,true);useAway.setState({returned:false})}
})

it('oferece configuração mesmo sem a CLI e mantém o campo manual',async()=>{
  render(<PrivateDialog card={{...card,vault:false}} name="Teste" close={vi.fn()} done={vi.fn()}/>)
  expect(screen.getByLabelText('Token do GitHub')).toBeTruthy()
  expect(screen.getByRole('button',{name:'Configurar 1Password'})).toBeTruthy()
})
it('credencial indicada ainda exige aprovação e envia só o nome',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({state:'running'}))
  const named={...command,fields:[{...command.fields[0],credential:'DEPLOY'}]}
  render(<PrivateDialog card={named} name="Teste" close={vi.fn()} done={vi.fn()}/>)
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByText(/DEPLOY/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Usar uma vez'}))
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({values:{SECRET:{credential:'DEPLOY'}}})
})

it('apaga o token digitado, separa a recusa e não persiste dados no navegador',async()=>{
  const {VaultSettings}=await import('../components/OnePassword')
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,init)=>{
    const body=JSON.parse(String(init?.body))
    return Response.json(body.action==='test'?{error:'rejected'}:{mode:body.mode||'app',path:'/op',version:'2.32.1'})
  })
  const {unmount}=render(<VaultSettings close={vi.fn()}/>)
  await screen.findByText(/2.32.1/)
  expect(screen.getAllByRole('button').filter(b=>!b.classList.contains('ghost')).map(b=>b.textContent)).toEqual(['Testar conexão'])
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'service'}})
  const input=screen.getByLabelText('Token') as HTMLInputElement
  fireEvent.change(input,{target:{value:'token-sintetico'}})
  fireEvent.keyDown(input,{key:'Enter'})
  expect(fetcher).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('Usar até reiniciar'))
  expect(input.value).toBe('')
  await waitFor(()=>expect((screen.getByText('Testar conexão') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByText('Testar conexão'))
  await screen.findByText(/Token recusado/)
  unmount()
  expect(JSON.stringify([localStorage,sessionStorage])).not.toContain('token-sintetico')
})
it('HTTP exibe destino e cabeçalho e exige um gesto próprio para localhost',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({state:'running'}))
  const q={...card,repo:undefined,operation:'http' as const,url:'http://localhost/demo',method:'POST',
    fields:[{label:'Demo',name:'TOKEN',delivery:'header' as const,target:'Authorization',prefix:'Bearer ',credential:'demo'}]}
  render(<PrivateDialog card={q} name="Teste" close={vi.fn()} done={vi.fn()}/>)
  expect(screen.getByText(/localhost\/demo/)).toBeTruthy()
  expect(screen.getAllByText(/Authorization/).length).toBeGreaterThan(0)
  const submit=screen.getByRole('button',{name:'Usar uma vez'})
  expect((submit as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByLabelText(/Permitir endereço interno/))
  fireEvent.click(submit)
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({values:{TOKEN:{credential:'demo'}},internal:true})
})

import {act} from '@testing-library/react'
import {usePrivatePending,usePrivateSync} from '../privateState'
import {PrivateCards} from '../components/PrivateCards'
import {useStore} from '../store'
it('não apaga a pendência com 503, recupera ao voltar e expira mesmo sem rede',async()=>{
  const before=useStore.getState()
  vi.useFakeTimers()
  const session={localId:'s',tabId:'t',generation:'g',engine:'claude',projectId:1,engineSessionId:null,status:'idle' as const,updatedAt:'x'}
  useStore.setState({authStatus:'ready',me:{...before.me!,id:1,isAdmin:true},sessions:{s:session}})
  let status=200
  const value={...card,state:'pending',expires:Date.now()+60_000}
  const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json(status===200?[value]:{error:'busy'},{status}))
  function Panel(){usePrivateSync();return <PrivateCards session={session}/>}
  const event=(name:string)=>act(async()=>{window.dispatchEvent(new Event(name));await vi.advanceTimersByTimeAsync(0)})
  const check=(active:boolean)=>{
    expect(!!usePrivatePending.getState().s).toBe(active)
    expect(!!document.querySelector('.notice-info button')).toBe(active)
  }
  try{
    render(<Panel/>)
    await act(async()=>{await vi.advanceTimersByTimeAsync(0)})
    check(true)
    status=503;await event('claudinei:private');check(true)
    const n=fetch.mock.calls.length
    await act(async()=>{await vi.advanceTimersByTimeAsync(1100)})
    expect(fetch.mock.calls.length).toBeGreaterThan(n)
    check(true)
    status=403;await event('focus');check(false)
    status=200;await event('online');check(true)
    status=401;await event('claudinei:private');check(false)
    status=200;await event('focus');check(true)
    // Uma recuperação ordinária, sem aviso novo do servidor, para ao ocultar.
    status=503;await event('online')
    vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden')
    const count=fetch.mock.calls.length
    await act(async()=>{await vi.advanceTimersByTimeAsync(61_000)})
    check(false)
    expect(fetch).toHaveBeenCalledTimes(count)
  }finally{cleanup();useStore.setState(before,true);vi.useRealTimers()}
})

it('busca e avisa em segundo plano com evento novo, inclusive após falha, sem consultar para sempre',async()=>{
  const notifications=await import('../notifications')
  const notify=vi.spyOn(notifications,'notifyPrivate').mockImplementation(()=>{})
  const before=useStore.getState()
  vi.useFakeTimers()
  vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden')
  useStore.setState({authStatus:'ready',me:{...before.me!,id:1,isAdmin:true}})
  let available=true
  const expires=Date.now()+600_000
  const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>available
    ?Response.json([{...card,state:'pending',expires}])
    :Response.json({}, {status:503}))
  function Sync(){usePrivateSync();return null}
  const advance=(ms:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms)})
  const refresh=()=>window.dispatchEvent(new Event('claudinei:private'))
  try{
    render(<Sync/>)
    await advance(2000)
    expect(fetch).not.toHaveBeenCalled()
    refresh();await advance(0)
    expect(notify).toHaveBeenCalledTimes(1)
    available=false;refresh();await advance(0)
    window.dispatchEvent(new Event('focus'))
    available=true;await advance(1000)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(notify).toHaveBeenCalledTimes(1)
    available=false;refresh();await advance(120_000)
    expect(fetch).toHaveBeenCalledTimes(7)
    expect(usePrivatePending.getState().s).toBe('g')
  }finally{cleanup();useStore.setState(before,true);vi.useRealTimers()}
})
