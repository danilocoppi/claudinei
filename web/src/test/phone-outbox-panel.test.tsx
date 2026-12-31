import {afterEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {RemotePhone} from '../components/RemoteControl'
import {DeviceQueue} from '../phoneOutbox'
import {syncPhoneClock} from '../phoneClock'

const owner='qr'
const a={localId:'a',name:'A',questionOwner:owner,conversationRevision:'c1',status:'idle',engine:'claude',blocked:false}
const b={...a,localId:'b',name:'B'}
const key='claudinei.remote'
afterEach(()=>{
  cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers()
  syncPhoneClock();sessionStorage.clear();localStorage.clear()
})
async function setup(send:(m:any)=>Promise<Response>=async()=>Response.json({}),persist=false){
  const state={selected:'a',expires:Date.now()+7200000,targets:[a,b],revision:1}
  let asleep=false
  if(!persist)sessionStorage.setItem(key,'temporário')
  const request=vi.spyOn(globalThis,'fetch').mockImplementation(async(_,opts)=>{
    const m=JSON.parse(String(opts?.body))
    if(m.action==='read'){
      if(asleep)return new Promise(()=>{})
      return Response.json(state)
    }
    return send(m)
  })
  const reload=vi.spyOn(DeviceQueue.prototype,'reload')
  render(<RemotePhone/>)
  const field=await screen.findByRole('textbox') as HTMLTextAreaElement
  const box=reload.mock.contexts[0] as DeviceQueue
  fireEvent.click(screen.getByText(/Fila neste aparelho/,{selector:'summary'}))
  return {field,box,state,request,sleep:()=>{asleep=true}}
}
const refresh=async()=>{await act(async()=>{window.dispatchEvent(new Event('online'))})}
const input=(field:HTMLTextAreaElement,value:string)=>fireEvent.change(field,{target:{value}})
const save=()=>fireEvent.click(screen.getByText('Guardar rascunho'))

it('O2 aba nova sem sessionStorage recupera acesso e texto autorizado',async()=>{
  vi.stubGlobal('navigator',Object.create(navigator,{locks:{value:{request:(_key:string,work:()=>Promise<void>)=>work()}}}))
  const q=new DeviceQueue(owner,Date.now()+7200000,'credencial-local')
  await q.remember(true)
  await q.add(a,'Texto na reabertura',false)
  expect(sessionStorage.length).toBe(0)
  const {request}=await setup(undefined,true)
  await screen.findByText('Texto na reabertura')
  expect(new Headers(request.mock.calls[0][1]?.headers).get('x-remote-token')).toBe('credencial-local')
})
it('O2 texto iniciado com uma pergunta ainda exige revisão após a resposta',async()=>{
  const {state,field}=await setup()
  state.targets=[{...a,blocked:true},b]
  await refresh()
  input(field,'Minha escolha no campo')
  state.targets=[a,b]
  await refresh()
  save()
  await screen.findByText(/Houve uma pergunta/)
  expect(screen.queryByText('Liberar envio')).toBeNull()
})
it('O2 a troca de conversa antes de guardar não muda o destinatário do texto',async()=>{
  const {state,field,box}=await setup()
  input(field,'Texto de c1')
  state.targets=[{...a,conversationRevision:'c2'}]
  await refresh()
  save()
  await screen.findByText('Texto de c1')
  expect(box.rows[0].revision).toBe('c1')
  await refresh()
  await screen.findByText('A conversa mudou')
  expect(screen.queryByText('Liberar envio')).toBeNull()
})
it('O2 título inclui outro terminal e uma linha retirada permanece visível',async()=>{
  const {state,box}=await setup()
  await act(async()=>box.add(b,'Recuperar B',false))
  screen.getByText(/1 em outros terminais/,{selector:'summary'})
  state.targets=[a]
  await refresh()
  await screen.findByText('Recuperar B')
  screen.getByText(/O terminal saiu deste acesso/)
})
it('O2 volta para o campo sem perder o original nem sobrescrever texto digitado durante o pedido',async()=>{
  let release!:()=>void
  const wait=new Promise<void>(resolve=>{release=resolve})
  const {field,box}=await setup(async m=>{
    expect(m.action).toBe('closeMissing')
    await wait
    return Response.json({operationId:m.operationId,state:'rejected',closed:true})
  })
  await act(async()=>{
    await box.add(a,'Texto recuperado',false)
    await box.act(box.rows[0],'release')
    await box.step([a],async()=>({operationId:box.rows[0].id,state:'uncertain'}))
  })
  const back=()=>screen.getByText('Não chegou, voltar para o campo') as HTMLButtonElement
  await act(async()=>{window.dispatchEvent(new Event('offline'))})
  expect(back().disabled).toBe(true)
  screen.getByText(/Conecte-se para conferir/)
  await refresh()
  fireEvent.click(back())
  input(field,'O que digitei')
  await act(async()=>release())
  expect(field.value).toBe('O que digitei')
  expect(box.rows[0].text).toBe('Texto recuperado')
  expect(back().disabled).toBe(true)
  input(field,'')
  fireEvent.click(back())
  await waitFor(()=>expect(field.value).toBe('Texto recuperado'))
  expect(box.rows).toHaveLength(0)
})
it('O2 consultar anuncia resposta incerta mesmo sem mudar o estado',async()=>{
  const {box}=await setup(async m=>Response.json({operationId:m.operationId,state:'uncertain'}))
  await act(async()=>{
    await box.add(a,'Conferir envio',false)
    await box.act(box.rows[0],'release')
    await box.step([a],async()=>({operationId:box.rows[0].id,state:'uncertain'}))
  })
  fireEvent.click(screen.getByText('Consultar recibo'))
  await screen.findByText(/A entrega continua sem confirmação/)
})
it('O2 ocultar desconecta a fila até voltar uma leitura válida',async()=>{
  const message=vi.fn(async()=>Response.json({}))
  const {box,sleep}=await setup(message)
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true)
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))})
  await act(async()=>{
    await box.add(a,'Não liberar ainda',false)
    await box.act(box.rows[0],'release')
  })
  hidden.mockReturnValue(false)
  sleep()
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))})
  await act(async()=>{await new Promise(r=>setTimeout(r,910))})
  expect(message).not.toHaveBeenCalled()
})
it.each(['em curso','incerto'])('O2 a fila aguarda um envio direto %s',async scenario=>{
  let release!:(response:Response)=>void
  const late=new Promise<Response>(resolve=>{release=resolve})
  const calls:string[]=[]
  const {box,field}=await setup(async m=>{
    calls.push(m.text)
    if(m.text==='Direto'&&scenario==='em curso')return late
    return Response.json({operationId:m.operationId,state:'uncertain'})
  })
  input(field,'Direto')
  await act(async()=>{fireEvent.submit(field.form!)})
  await act(async()=>{
    // A exclusão vale no destino do envio direto. B é independente.
    await box.add(a,'Fila',false)
    await box.act(box.rows[0],'release')
  })
  await refresh()
  try{
    expect(calls).toEqual(['Direto'])
    expect(box.rows[0].state).toBe('waiting')
  }finally{await act(async()=>release(Response.json({})))}
})

it('O2 recibo recuperado substitui o aviso da consulta indisponível',async()=>{
  const {box}=await setup(async()=>{throw Error('sem resposta')})
  await act(async()=>{
    await box.add(a,'Recebido depois',false)
    await box.act(box.rows[0],'release')
    await box.step([a],async()=>{throw Error('rede')})
  })
  fireEvent.click(screen.getByText('Consultar recibo'))
  await screen.findByText(/Não foi possível consultar/)
  await act(async()=>box.consult(box.rows[0],async()=>({operationId:box.rows[0].id,state:'confirmed'})))
  await screen.findByText('Recebido')
  expect(screen.queryByText(/Não foi possível consultar/)).toBeNull()
})
it('O2 devolução preserva o destino original mesmo depois de a conversa mudar',async()=>{
  const {field,box,state}=await setup(async m=>Response.json({operationId:m.operationId,state:'rejected',closed:true}))
  await act(async()=>{
    await box.add(a,'Só em c1',false)
    await box.act(box.rows[0],'release')
    await box.step([a],async()=>({operationId:box.rows[0].id,state:'uncertain'}))
  })
  state.targets=[{...a,conversationRevision:'c2'}]
  await refresh()
  fireEvent.click(screen.getByText('Não chegou, voltar para o campo'))
  await waitFor(()=>expect(field.value).toBe('Só em c1'))
  save()
  await waitFor(()=>expect(box.rows[0]?.revision).toBe('c1'))
  await refresh()
  expect(box.rows[0].state).toBe('review')
})
it('O2 vencimento durante a edição guarda o que está no editor e não envia',async()=>{
  const {box}=await setup()
  await act(async()=>box.add(a,'Original',false))
  fireEvent.click(screen.getByText('Editar'))
  const editor=await screen.findByLabelText('Editar') as HTMLTextAreaElement
  input(editor,'Texto novo')
  syncPhoneClock(Date.now()+3700000)
  await act(async()=>box.reload())
  expect(box.rows[0]).toMatchObject({state:'expired',text:'Texto novo'})
  screen.getByText('Texto novo')
})
it('O2 fila de outro terminal anda antes de terminar o envio preso',async()=>{
  let done!:(r:Response)=>void
  const wait=new Promise<Response>(r=>{done=r})
  const hits:string[]=[]
  const {box}=await setup(async m=>{
    hits.push(m.text)
    return m.id==='a'?wait:Response.json({operationId:m.operationId,state:'confirmed'})
  })
  try{
    await act(async()=>{
      for(const target of [a,a,b]){
        await box.add(target,target.name,false)
        await box.act(box.rows.at(-1)!,'release')
      }
    })
    await refresh()
    await refresh()
    expect(hits).toEqual(['A','B'])
  }finally{await act(async()=>done(Response.json({operationId:box.rows[0].id,state:'confirmed'})))}
})
it('O2 ditado abaixo de 8000 ultrapassa o limite com a marca e explica o bloqueio',async()=>{
  const {RemoteComposer}=await import('../components/RemoteComposer')
  const {phoneLength}=await import('../../../shared/phone-queue')
  const text='x'.repeat(7995),send=vi.fn()
  render(<RemoteComposer draft={{text,spoken:[[0,text.length]]}} change={()=>{}} send={send} disabled={false} speech={false} request={vi.fn()}/>)
  screen.getByText(/Com a marca de ditado/)
  expect(screen.getByRole('alert').textContent).toBe(phoneLength(text,true)+' / 8000')
  const form=(screen.getByRole('textbox') as HTMLTextAreaElement).form!
  expect(form.querySelector<HTMLButtonElement>('button.rc-primary')?.disabled).toBe(true)
  fireEvent.submit(form)
  expect(send).not.toHaveBeenCalled()
})

it('O2 envio direto preso libera a fila de outro terminal',async()=>{
  let done!:(r:Response)=>void
  const wait=new Promise<Response>(r=>{done=r})
  const hits:string[]=[]
  const {box,field}=await setup(async m=>{
    hits.push(m.text)
    return m.id==='a'?wait:Response.json({operationId:m.operationId,state:'confirmed'})
  })
  input(field,'Direto')
  await act(async()=>{fireEvent.submit(field.form!)})
  try{
    await act(async()=>{
      await box.add(b,'Fila B',false)
      await box.act(box.rows[0],'release')
    })
    await refresh()
    expect(hits).toEqual(['Direto','Fila B'])
  }finally{await act(async()=>done(Response.json({})))}
})
