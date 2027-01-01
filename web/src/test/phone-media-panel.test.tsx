import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {RemotePhone} from '../components/RemoteControl'
import {RemoteComposer} from '../components/RemoteComposer'
import {mediaItem,mediaLimit,readMedia,saveMedia,type StoredMedia} from '../phoneMedia'
import {syncPhoneClock} from '../phoneClock'

const recorder=vi.hoisted(()=>vi.fn())
vi.mock('../speech/recorder',()=>({micSupported:()=>true,startMicCapture:recorder}))
const to={id:'a',conversationRevision:'c',owner:'qr',expires:Date.now()+3600000}
const other={...to,id:'b',conversationRevision:'d'}
const data=new Map<string,StoredMedia>()
const revoke=vi.fn()
function photo(id='op',patch:Partial<StoredMedia>={}):StoredMedia{
  return {...to,operationId:id,validUntil:to.expires,kind:'file',sha256:'hash',ext:'.png',size:12,bytes:new ArrayBuffer(12),...patch}
}

// Mesma ordem de eventos de open/getAll/complete, com rollback no abort.
function memoryDB(){
  function transaction(){
    const staged=new Map(data)
    const tx:any={abort(){tx.aborted=true;tx.onabort()},objectStore(){return {
      delete:(key:string)=>staged.delete(key),
      add:(r:StoredMedia)=>{if(staged.has(r.operationId))throw Error('duplicate');staged.set(r.operationId,r)},
      getAll(){
        const query:any={result:Array.from(data.values())}
        queueMicrotask(()=>{
          query.onsuccess()
          if(tx.aborted)return
          data.clear()
          for(const row of staged.values())data.set(row.operationId,row)
          tx.oncomplete()
        })
        return query
      }
    }}}
    return tx
  }
  return {open(){
    const q:any={result:{transaction,close(){}}}
    queueMicrotask(()=>q.onsuccess())
    return q
  }}
}
beforeEach(()=>{
  Object.assign(HTMLDialogElement.prototype,{showModal(this:HTMLDialogElement){this.open=true},close(this:HTMLDialogElement){this.open=false}})
  data.clear()
  syncPhoneClock()
  vi.stubGlobal('indexedDB',memoryDB())
  vi.stubGlobal('crypto',{randomUUID:()=> 'audio',subtle:{digest:async()=>new ArrayBuffer(32)}})
  vi.stubGlobal('URL',class extends URL{static createObjectURL(){return 'blob:preview'}static revokeObjectURL=revoke})
  Object.defineProperty(Blob.prototype,'arrayBuffer',{configurable:true,value:async function(){return new ArrayBuffer(this.size)}})
})
afterEach(()=>{
  cleanup()
  for(const k of ['showModal','close'])Reflect.deleteProperty(HTMLDialogElement.prototype,k)
  cleanup()
  Reflect.deleteProperty(Blob.prototype,'arrayBuffer')
  syncPhoneClock()
  sessionStorage.clear()
  localStorage.clear()
  vi.unstubAllGlobals();vi.restoreAllMocks();vi.clearAllMocks()
})

it('O3 24 itens e 20 MiB são tetos inclusivos e a limpeza só retira vencidos',async()=>{
  for(let i=0;i<24;i++)await saveMedia(photo(String(i)),()=>true)
  await expect(saveMedia(photo(),()=>true)).rejects.toThrow('quota')
  expect(data.size).toBe(24)
  data.clear()
  for(const id of ['a','b'])await saveMedia(photo(id,{size:mediaLimit/2,bytes:new ArrayBuffer(mediaLimit/2)}),()=>true)
  await expect(saveMedia(photo(),()=>true)).rejects.toThrow('quota')
  expect(data.size).toBe(2)
  data.get('b')!.validUntil=Date.now()-1
  await expect(saveMedia(photo('old',{validUntil:1}),()=>true)).rejects.toThrow('changed')
  expect((await readMedia(to)).used).toBe(mediaLimit/2)
  expect([...data.keys()]).toEqual(['a'])
})
it('O3 arquivo sem extensão usa o tipo do navegador e um formato desconhecido não passa',async()=>{
  expect((await mediaItem(to,'file',new Blob(['png'],{type:'image/png'}),'')).ext).toBe('.png')
  await expect(mediaItem(to,'file',new Blob(['a'],{type:'text/html'}),'')).rejects.toThrow('type')
  await expect(mediaItem(to,'file',new Blob(['a'],{type:'image/png'}),'.exe')).rejects.toThrow('type')
})

function composer(post=vi.fn()){
  const change=vi.fn(),send=vi.fn()
  const view=render(<RemoteComposer draft={{text:'antes'}} media={{to,current:()=>true,post}}
    change={change} send={send} disabled={false} speech request={vi.fn()}/>)
  fireEvent.click(screen.getByText(/Fotos e áudio/))
  return {...view,change,send}
}
it('O3 mostra a miniatura e o progresso na linha, editar o campo não interfere e cancelar preserva o item',async()=>{
  data.set('op',photo())
  const post=vi.fn((_body:object,_signal:AbortSignal)=>new Promise(()=>{}))
  const {change,send,unmount}=composer(post)
  const row=within(await screen.findByRole('listitem'))
  // A linha já existe quando o efeito de LocalCopy cria a URL da miniatura.
  const preview=await row.findByRole('img')
  expect(preview.getAttribute('src')).toBe('blob:preview')
  row.getByText(/0,001 MiB/)
  fireEvent.click(row.getByText('Enviar arquivo'))
  await waitFor(()=>expect(post).toHaveBeenCalledOnce())
  await row.findByText(/Transferindo/)
  const field=screen.getByRole('textbox') as HTMLTextAreaElement
  expect(field.readOnly).toBe(false)
  fireEvent.change(field,{target:{value:'durante'}})
  expect(change.mock.calls[0][0].text).toBe('durante')
  fireEvent.submit(field.form!)
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(row.getByText('Cancelar'))
  expect(post.mock.calls[0][1].aborted).toBe(true)
  expect(data.has('op')).toBe(true)
  unmount()
  expect(revoke).toHaveBeenCalledWith('blob:preview')
})

it.each(['incerto','segunda incerta','confirmado','descartado','oculto'])('O3 releitura e duas confirmações antes de remover · %s',async mode=>{
  data.set('op',photo())
  const post=vi.fn(async()=>({operationId:'op',state:mode==='incerto'||mode==='segunda incerta'&&post.mock.calls.length>1?'uncertain':'confirmed'}))
  composer(post)
  const button=await screen.findByText('Enviar arquivo')
  if(mode==='descartado')data.clear()
  if(mode==='oculto')vi.spyOn(document,'hidden','get').mockReturnValue(true)
  await act(async()=>{fireEvent.click(button)})
  expect(post).toHaveBeenCalledTimes(mode==='descartado'||mode==='oculto'?0:mode==='incerto'?1:2)
  expect(data.has('op')).toBe(!['confirmado','descartado'].includes(mode))
})
it('O3 interrupção preserva áudio com duração e sem envio',async()=>{
  const stop=vi.fn(()=>new Float32Array(32000).fill(.15))
  recorder.mockResolvedValueOnce({stop})
  const post=vi.fn()
  composer(post)
  await act(async()=>{fireEvent.click(screen.getByText('Gravar para guardar'))})
  await act(async()=>recorder.mock.calls[0][2].onEnd(true))
  await screen.findByText(/interrompida/)
  screen.getByText(/Áudio.*2 s/)
  expect(data.get('audio')?.size).toBe(64044)
  expect(post).not.toHaveBeenCalled()
})

it.each(['403','401','conversa'])('O3 saída do terminal mantém arquivos de outro e só a saída do QR limpa tudo · %s',async scenario=>{
  data.set('op',photo())
  data.set('photo2',photo('photo2',other))
  data.set('other',photo('other',{owner:'outro'}))
  sessionStorage.setItem('claudinei.remote','qr-local')
  let removed=false
  const target=({id,conversationRevision}:typeof to)=>({localId:id,conversationRevision,name:id,questionOwner:'qr',status:'idle',engine:'claude'})
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,opts)=>{
    const m=JSON.parse(String(opts?.body))
    if(m.action==='leave')return Response.json({})
    if(m.action!=='read'){removed=true;return Response.json({},{status:scenario==='401'?401:403})}
    const a=scenario==='conversa'&&removed?{...to,conversationRevision:'nova'}:to
    const list=removed&&scenario!=='conversa'?[other]:[a,other]
    return Response.json({selected:list[0].id,expires:to.expires,revision:1,targets:list.map(target),media:true})
  })
  render(<RemotePhone/>)
  fireEvent.click(await screen.findByText(/Fotos e áudio/))
  fireEvent.click(await screen.findByText('Enviar arquivo'))
  if(scenario!=='401'){
    await waitFor(()=>expect((document.querySelector('main select') as HTMLSelectElement).options.length).toBe(scenario==='conversa'?2:1))
    await waitFor(()=>expect(document.querySelector('.rc-media a[download]')).toBeTruthy())
    const list=document.querySelector('details.rc-media')!
    if(!list.hasAttribute('open'))fireEvent.click(list.querySelector('summary')!)
    screen.getByText(/De terminais que saíram deste acesso/)
    const link=screen.getByText('Salvar no aparelho')
    expect(link.getAttribute('href')).toBe('blob:preview')
    expect(link.closest('li')!.querySelector('.rc-primary')).toBeNull()
    expect(screen.queryAllByText('Enviar arquivo')).toHaveLength(scenario==='conversa'?0:1)
    expect(data.size).toBe(3)
    // Sair pede confirmação e diz o que se perde.
    fireEvent.click(screen.getByText('Sair'))
    expect(screen.getByRole('dialog',{name:'Sair'}).textContent).toMatch(/Sair apaga/)
    await waitFor(()=>expect(document.querySelector('[data-settling]')).toBeNull())
    fireEvent.click(within(screen.getByRole('dialog',{name:'Sair'})).getByText('Sair'))
  }
  await waitFor(()=>expect([...data.keys()]).toEqual(['other']))
})

it('O3 protege o trecho gravado ao ocultar a página, sem envio',async()=>{
  const stop=vi.fn(()=>new Float32Array(16000).fill(.15))
  recorder.mockResolvedValueOnce({stop})
  const post=vi.fn()
  composer(post)
  await act(async()=>fireEvent.click(screen.getByText('Gravar para guardar')))
  vi.spyOn(document,'hidden','get').mockReturnValue(true)
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))})
  expect(data.get('audio')).toMatchObject({size:32044,conversationRevision:'c',id:'a'})
  expect(post).not.toHaveBeenCalled()
  await screen.findByText(/interrompida/)
})
it('O3 trocar a conversa durante a transferência fecha o painel e preserva a cópia anterior',async()=>{
  data.set('op',photo())
  const post=vi.fn((_body:object,_signal?:AbortSignal)=>new Promise<never>(()=>{}))
  const view=composer(post)
  fireEvent.click(await screen.findByText('Enviar arquivo'))
  await waitFor(()=>expect(post).toHaveBeenCalledOnce())
  view.rerender(<RemoteComposer draft={{text:'novo'}} media={{to:{...to,conversationRevision:'outra'},current:()=>true,post}}
    change={view.change} send={view.send} disabled={false} speech request={vi.fn()}/>)
  expect(post.mock.calls[0][1]!.aborted).toBe(true)
  expect(document.querySelector('details.rc-media')?.hasAttribute('open')).toBe(false)
  expect(screen.queryByText('Enviar arquivo')).toBeNull()
  expect(data.get('op')?.conversationRevision).toBe('c')
})
