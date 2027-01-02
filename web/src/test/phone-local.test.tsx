import {afterEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {RemotePhone} from '../components/RemoteControl'
afterEach(()=>{cleanup();vi.restoreAllMocks();sessionStorage.clear();localStorage.clear()})

it('compõe em modo avião, segura a colagem e retoma apenas o item liberado',async()=>{
  sessionStorage.setItem('claudinei.remote','pareamento-sintético')
  let offline=false
  const calls:any[]=[]
  const expires=Date.now()+120000
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,opts)=>{
    const m=JSON.parse(String(opts?.body))
    if(m.action!=='read')calls.push(m)
    if(offline)throw Error('sem rede')
    if(m.action==='send')return Response.json({state:'confirmed',operationId:m.operationId})
    return Response.json({selected:'a',expires,revision:1,targets:[{localId:'a',name:'Alfa',questionOwner:'owner',
      conversationRevision:'rev',engine:'claude',status:'idle',blocked:false}]})
  })
  render(<RemotePhone/>)
  const area=await screen.findByRole('textbox') as HTMLTextAreaElement
  offline=true
  await act(async()=>document.dispatchEvent(new Event('visibilitychange')))
  await screen.findByText(/Sem conexão/)
  const prior=JSON.stringify(localStorage)
  const secret='ghp'+'_'+'aB7cD9'.repeat(6)
  fireEvent.paste(area,{clipboardData:{getData:()=>secret,files:[]}})
  expect(area.value).toBe('')
  fireEvent.keyDown(area,{key:'Escape'})
  fireEvent.click(screen.getByText(/^Fila/,{selector:'summary'}))
  for(const text of ['Primeira frase','Segunda frase']){
    fireEvent.change(area,{target:{value:text}})
    fireEvent.click(screen.getByText('Guardar rascunho'))
    await waitFor(()=>expect(area.value).toBe(''))
  }
  fireEvent.click(screen.getAllByText('Liberar envio')[0])
  await screen.findByText('Aguardando conexão')
  expect(JSON.stringify(localStorage)).toBe(prior)
  expect(JSON.stringify([localStorage,sessionStorage])).not.toContain("Primeira frase")
  expect(calls).toEqual([])
  offline=false
  await act(async()=>window.dispatchEvent(new Event('online')))
  await screen.findByText('Recebido',{},{timeout:2500})
  expect(calls.map(x=>x.text)).toEqual(['Primeira frase'])
  expect(JSON.stringify([document.body.innerHTML,localStorage,sessionStorage,calls])).not.toContain(secret)
})

it('um novo QR limpa o acesso e as mensagens anteriores sem os apresentar',async()=>{
  localStorage.setItem('claudinei.phone.access',JSON.stringify({owner:'old',token:'anterior',expires:Date.now()+100000}))
  localStorage.setItem('claudinei.outbox.v1.old','texto de outro QR')
  history.replaceState(null,'','/remote#convite.pt-BR')
  const serverNow=Date.now()-3660000
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,opts)=>{
    const m=JSON.parse(String(opts?.body))
    if(m.action==='pair')return Response.json({token:'novo'})
    return Response.json({selected:'a',serverNow,expires:serverNow+50000,revision:1,targets:[{localId:'a',name:'Alfa',questionOwner:'nova',
      conversationRevision:'rev',engine:'claude',status:'idle',blocked:false}]})
  })
  render(<RemotePhone/>)
  await screen.findByRole('textbox')
  expect(localStorage.getItem('claudinei.phone.access')).toBeNull()
  expect(localStorage.getItem('claudinei.outbox.v1.old')).toBeNull()
  expect(document.body.innerText??'').not.toContain('texto de outro QR')
  expect(sessionStorage.getItem('claudinei.remote')).toBe('novo')
})
it('a fila segura o envio direto e Compactar com explicação, e guarda o texto do campo sem liberar',async()=>{
  sessionStorage.setItem('claudinei.remote','ativo')
  const sent:string[]=[]
  const serverNow=Date.now()
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,opts)=>{
    const m=JSON.parse(String(opts?.body))
    if(m.action!=='read')sent.push(m.text??m.action)
    return Response.json({selected:'a',serverNow,expires:serverNow+50000,revision:1,controls:{ready:true,canCompact:true,context:{tokens:0,window:1000,cap:1000,auto:null,full:false,compacting:false},
      models:[],efforts:[],model:'',effort:''},targets:[{localId:'a',name:'Alfa',questionOwner:'nova',
      conversationRevision:'rev',engine:'claude',status:'idle',blocked:false}]})
  })
  render(<RemotePhone/>)
  const field=await screen.findByRole('textbox') as HTMLTextAreaElement
  fireEvent.click(screen.getByText(/^Fila/,{selector:'summary'}))
  fireEvent.change(field,{target:{value:'Fila'}})
  fireEvent.click(screen.getByText('Guardar rascunho'))
  fireEvent.click(await screen.findByText('Liberar envio'))
  await screen.findByText(/Há mensagens na fila/)
  fireEvent.change(field,{target:{value:'Direta'}})
  // Com mensagem na frente, o botão do campo guarda em vez de enviar. Liberar continua um gesto à parte.
  expect(field.form!.querySelector('button:last-of-type')!.getAttribute('aria-label')).toBe('Guardar rascunho')
  fireEvent.click(screen.getByText(/Compactar agora/))
  await act(async()=>{})
  fireEvent.submit(field.form!)
  await screen.findByText('Direta',{selector:'.rc-outbox-text'})
  expect(screen.getAllByText('Liberar envio')).toHaveLength(1)
  expect(sent).toEqual(['Fila'])
  expect(field.value).toBe('')
})

it('sem rede alterna entre os destinos já autorizados sem copiar linhas, cartões ou rascunhos',async()=>{
  sessionStorage.setItem('claudinei.remote','sintético')
  const targets=['a','b'].map(localId=>({localId,name:localId,questionOwner:'teste',conversationRevision:localId,
    engine:'codex',status:'idle',blocked:false}))
  let offline=false
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,opts)=>{
    if(offline)throw Error('offline')
    const selected=JSON.parse(String(opts?.body)).id||'a'
    return Response.json({selected,targets,expires:Date.now()+300000,revision:1,lines:[{role:'assistant',text:'chat '+selected}]})
  })
  render(<RemotePhone/>)
  await screen.findByText('chat a')
  const select=screen.getByRole('combobox') as HTMLSelectElement
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'texto A'}})
  offline=true
  fireEvent(window,new Event('offline'))
  fireEvent.change(select,{target:{value:'b'}})
  expect(select.value).toBe('b')
  expect(screen.queryByText('chat a')).toBeNull()
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'texto B'}})
  fireEvent.click(screen.getByText(/^Fila/,{selector:'summary'}))
  fireEvent.click(screen.getByText('Guardar rascunho'))
  await screen.findByText('Liberar envio')
  fireEvent.change(select,{target:{value:'a'}})
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('texto A')
  offline=false
  fireEvent(window,new Event('online'))
  await screen.findByText('chat a')
})
