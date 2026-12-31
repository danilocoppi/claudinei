import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TerminalSearch } from '../components/TerminalSearch'
import { useStore } from '../store'

beforeEach(()=>useStore.setState({tabs:{},projects:[1,2].map(id=>({id,name:'P'+id,path:'/tmp/'+id,icon:'',color:''})),
  sessions:{s:{localId:'s',projectId:1,engine:'claude',status:'idle',updatedAt:'',engineSessionId:'a'}}}))
afterEach(()=>{cleanup();vi.restoreAllMocks()})

const page=(overrides:object)=>new Response(JSON.stringify({hits:[],total:2,checked:2,failed:0,partial:false,...overrides}))
const hit={localId:'s',projectId:1,engine:'claude',snippet:'encontrado'}
const send=(value:string)=>{
  fireEvent.change(screen.getByRole('searchbox'),{target:{value}})
  fireEvent.click(screen.getByRole('button',{name:'Buscar'}))
}

it('cancela a leitura anterior, ignora a resposta tardia e fecha ao perder acesso',async()=>{
  const close=vi.fn()
  let done!:(r:Response)=>void
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementationOnce(()=>new Promise(r=>{done=r}))
    .mockResolvedValueOnce(page({hits:[hit]}))
  render(<TerminalSearch close={close}/>)
  send('pergunta inicial')
  expect(screen.getByText(/Buscando/)).toBeTruthy()
  send('outra pergunta')
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(fetcher.mock.calls[0][0]).toBe('/api/search/terminals')
  await screen.findByText('encontrado')
  await act(async()=>done(page({hits:[{...hit,snippet:'antiga'}]})))
  expect(screen.queryByText('antiga')).toBeNull()
  act(()=>{window.dispatchEvent(new Event('claudinei:check-access'))})
  expect(screen.queryByText('encontrado')).toBeNull()
  expect(close).toHaveBeenCalled()
})
it('retira fontes revogadas entre páginas, distingue vazio, parcial e indisponível',async()=>{
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[hit],next:'p2'}))
    .mockResolvedValueOnce(page({total:1,checked:1,allowed:[2]}))
    .mockResolvedValueOnce(page({failed:2})).mockResolvedValueOnce(page({failed:1}))
  render(<TerminalSearch close={()=>{}}/>)
  send('procurar')
  await screen.findByText(/Nenhum resultado/)
  expect(screen.queryByText('encontrado')).toBeNull()
  send('outra')
  await screen.findByText(/Histórico indisponível/)
  send('última')
  await screen.findByText(/Busca parcial/)
})

it('abre a ocorrência em leitura, Esc restaura consulta, foco e posição sem abrir sessão',async()=>{
  const open=vi.spyOn(useStore.getState(),'openSession')
  const close=vi.fn()
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,visitId:'v',occurrence:2}]}))
    .mockResolvedValueOnce(page({status:'ok',before:'texto ',match:'exato',after:' aqui',field:'thinking'}))
  render(<TerminalSearch close={close}/>)
  send('exato')
  const button=(await screen.findByText('encontrado')).closest('button')!
  const box=screen.getByRole('dialog')
  box.scrollTop=380
  fireEvent.click(button)
  expect((await screen.findByText('exato')).tagName).toBe('MARK')
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({visitId:'v'})
  box.scrollTop=50
  fireEvent.keyDown(box,{key:'Escape'})
  expect(box.scrollTop).toBe(380)
  expect(document.activeElement).toBe(button)
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('exato')
  expect(close).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('lê sobre o painel adicional e cancela a referência sem aplicar resposta atrasada ao voltar',async()=>{
  useStore.setState({sessions:{...useStore.getState().sessions,b:{...useStore.getState().sessions.s,localId:'b'}},
    activeLocalId:'s',view:'chat',authStatus:'ready',beside:'b'})
  let done!:(r:Response)=>void
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,localId:'b',visitId:'v'}]}))
    .mockImplementationOnce(()=>new Promise(r=>{done=r}))
    .mockResolvedValueOnce(page({status:'changed'}))
  const {unmount}=render(<TerminalSearch close={()=>{}}/>)
  send('agulha')
  fireEvent.click(await screen.findByText('encontrado'))
  expect(screen.getByRole('dialog').getAttribute('data-panel')).toBe('secondary')
  fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'})
  expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true)
  fireEvent.click(screen.getByText('encontrado'))
  await screen.findByText(/conversa mudou/)
  await act(async()=>done(page({status:'ok',match:'atrasada',role:'user',field:'text'})))
  expect(screen.queryByText('atrasada')).toBeNull()
  expect(useStore.getState()).toMatchObject({activeLocalId:'s',beside:'b'})
  unmount()
  useStore.setState({beside:undefined})
})

it('mostra progresso, interrompe mantendo resultados e omite a aba única',async()=>{
  useStore.setState({tabs:{1:[{tabId:'a',engine:'claude',name:'claude'} as never]},engines:[{id:'claude',label:'Claude Code'} as never]})
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,tabId:'a',tabName:'claude'}],next:'seguir',checked:1}))
    .mockImplementationOnce(()=>new Promise(()=>{}))
  render(<TerminalSearch close={()=>{}}/>)
  send('busca')
  const row=(await screen.findByText('encontrado')).closest('button')!
  expect(row.textContent).toContain('P1 · Claude Code')
  expect(screen.getByText(/Conversas verificadas 1 de 2/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Parar busca'}))
  expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true)
  expect(screen.getByText('encontrado')).toBeTruthy()
  expect(screen.getByText(/Busca interrompida/)).toBeTruthy()
})

import {ComJanela} from './viewport'
const resultWindow=()=>{
  const target={localId:'s',engine:'claude',engineSessionId:'a',pos:1,eventIndex:0,blockIndex:0,field:'text',generation:'g',unit:'byte'}
  const events=['anterior','encontrado','seguinte'].map((content,pos)=>({pos,kind:'user',raw:{},message:{role:'user',content}}))
  return {status:'ok',before:'',match:'encontrado',after:'',field:'text',role:'user',
    page:{...target,status:'ok',direct:true,previous:null,next:null,events,target}}
}
it('lê a janela, abre na conversa certa e volta sem perder a lista, revogação fecha a leitura',async()=>{
  useStore.setState({view:'chat',authStatus:'ready',activeLocalId:'s'})
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,visitId:'v'}]}))
    .mockImplementation(async()=>page(resultWindow()))
  render(<ComJanela><TerminalSearch close={()=>{}}/><div className="chat-scroll-wrap" data-window-for="s"/></ComJanela>)
  send('encontrado')
  const btn=(await screen.findByText('encontrado')).closest('button')!
  fireEvent.click(btn)
  await screen.findByText('anterior')
  expect(screen.getByText('seguinte')).toBeTruthy()
  expect(document.querySelector('.visit-target mark')?.textContent).toBe('encontrado')
  fireEvent.click(screen.getByText('Abrir na conversa'))
  await vi.waitFor(()=>expect(document.querySelector('[data-window-for] .visit-target mark')).toBeTruthy())
  expect(fetcher).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByText('Resultados',{exact:false,selector:'[data-window-for] button'}))
  expect(document.activeElement).toBe(btn)
  fireEvent.click(btn)
  await screen.findByText('anterior')
  act(()=>useStore.setState({projects:[]}))
  expect(screen.queryByText('anterior')).toBeNull()
  expect(screen.queryByText('seguinte')).toBeNull()
})
it('arquivo sem sessão atual não oferece trocar a conversa',async()=>{
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,localId:null,visitId:'v'}]}))
    .mockResolvedValueOnce(page(resultWindow()))
  render(<ComJanela><TerminalSearch close={()=>{}}/></ComJanela>)
  send('encontrado')
  fireEvent.click(await screen.findByText('encontrado'))
  await screen.findByText(/somente leitura/i)
  expect(screen.queryByText('Abrir na conversa')).toBeNull()
})

it('duas abas com o mesmo texto, ação recolhida abre no lado direito e só ali',async()=>{
  const s=useStore.getState().sessions.s
  useStore.setState({view:'chat',authStatus:'ready',activeLocalId:'s',sessions:{s:{...s,tabId:'one'},b:{...s,localId:'b',tabId:'two',engineSessionId:'b'}},beside:'b'})
  const r=resultWindow()
  const sample={...r,field:'tool_input',page:{...r.page,engineSessionId:'b',target:{...r.page.target,field:'tool_input',localId:'b',engineSessionId:'b',toolUseId:'1'},
    events:[0,1,2,3,4].map(pos=>({kind:'assistant',pos,raw:{},message:{role:'assistant',content:[
      {type:'tool_use',name:'Bash',id:String(pos),input:{command:'encontrado '+pos}}]}}))}}
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,localId:'b',tabId:'two',visitId:'v'}]}))
    .mockImplementation(async()=>page(sample))
  render(<ComJanela><TerminalSearch close={()=>{}}/><div data-window-for="s"/><div data-window-for="b"/></ComJanela>)
  send('encontrado')
  fireEvent.click(await screen.findByText('encontrado'))
  fireEvent.click(await screen.findByText('Abrir na conversa'))
  await vi.waitFor(()=>expect(document.querySelector('[data-window-for="b"] .visit-target mark')).toBeTruthy())
  expect(document.querySelector('[data-window-for="b"] .visit-target .action-group--open')).toBeTruthy()
  expect(document.querySelector('[data-window-for="s"] mark')).toBeNull()
  expect(useStore.getState()).toMatchObject({activeLocalId:'s',beside:'b'})
  act(()=>useStore.setState({beside:undefined}))
})

it.each(['conversa','execução','arquivada'])('só permite leitura com %s diferente da busca',async which=>{
  const session={...useStore.getState().sessions.s,tabId:'aba',generation:'g1'}
  useStore.setState({view:'chat',authStatus:'ready',activeLocalId:'s',beside:undefined,
    sessions:{s:{...session,engineSessionId:which==='conversa'?'nova':'a'}},
    tabs:{1:[{engine:'claude',name:'Claude',tabId:'aba',archived:which==='arquivada'} as never]}})
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,visitId:'v',tabId:'aba'}]}))
    .mockResolvedValueOnce(page({...resultWindow(),execution:which==='execução'?'g2':'g1'}))
  render(<ComJanela><TerminalSearch close={()=>{}}/></ComJanela>)
  send('encontrado')
  fireEvent.click(await screen.findByText('encontrado'))
  await screen.findByText('seguinte')
  expect(screen.queryByText('Abrir na conversa')).toBeNull()
  expect(document.querySelector('.history-visit .msg-forward')).toBeNull()
})

it.each([true,false])('descarta a quarta janela e recusa nova geração, anteriores=%s',async back=>{
  const r=resultWindow()
  const step=back?-1:1
  let n=0
  const next=()=>{
    const pos=10+n*step
    return page({...r,[back?'beforeCursor':'afterCursor']:'page'+n,
      page:{...r.page,generation:n===4?'nova':'g',previous:pos,next:pos+1,
        events:[{...r.page.events[1],pos,message:{role:'user',content:'janela '+n}}],
        target:{...r.page.target,pos}}})
  }
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,visitId:'v'}]})).mockImplementation(async()=>next())
  render(<ComJanela><TerminalSearch close={()=>{}}/></ComJanela>)
  send('encontrado')
  fireEvent.click(await screen.findByText('encontrado'))
  await screen.findByText('janela 0')
  for(n=1;n<=4;n++){
    fireEvent.click(screen.getByText(back?'Trazer anteriores':'Trazer seguintes'))
    if(n===4)await screen.findByText(/conversa mudou/)
    else await screen.findByText('janela '+n)
    if(n===3){
      expect(screen.queryByText('janela 0')).toBeNull()
      expect(screen.getByText('janela 1')).toBeTruthy()
    }
  }
  expect(screen.queryByText('janela 4')).toBeNull()
})

it('marca só a segunda ocorrência na mensagem e permite ir ao fim da própria conversa',async()=>{
  useStore.setState({view:'chat',authStatus:'ready',activeLocalId:'s',beside:undefined})
  const r=resultWindow()
  r.before='encontrado, depois '
  r.page.events[1].message.content=r.before+r.match
  const close=vi.fn(),end=vi.fn()
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,visitId:'v'}]}))
    .mockImplementation(async()=>page(r))
  render(<ComJanela><TerminalSearch close={close}/><div data-window-for="s"/></ComJanela>)
  document.querySelector('[data-window-for="s"]')!.addEventListener('claudinei:result-end',end)
  send('encontrado')
  fireEvent.click(await screen.findByText('encontrado'))
  await screen.findByText('anterior')
  const row=document.querySelector('.visit-target')!
  expect(row.querySelectorAll('mark')).toHaveLength(1)
  expect(row.querySelector('[data-msg-text] mark')?.previousSibling?.textContent).toBe(r.before)
  expect(row.textContent?.split('encontrado')).toHaveLength(3)
  fireEvent.click(screen.getByText('Abrir na conversa'))
  fireEvent.click(await screen.findByText('Ir ao fim da conversa',{selector:'[data-window-for] button'}))
  await vi.waitFor(()=>expect(end).toHaveBeenCalledOnce())
  expect(close).toHaveBeenCalledOnce()
})

it('409 expired recomeça a busca sem cursor nem resultados antigos, uma única vez',async()=>{
  const expired=()=>Response.json({error:'expired'},{status:409})
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(page({hits:[{...hit,snippet:'antiga'}],next:'n'}))
    .mockResolvedValueOnce(expired()).mockResolvedValueOnce(page({hits:[hit]}))
    .mockResolvedValueOnce(expired()).mockResolvedValueOnce(expired())
  render(<TerminalSearch close={()=>{}}/>)
  send('procurar')
  await screen.findByText('encontrado')
  expect(screen.queryByText('antiga')).toBeNull()
  expect(fetcher.mock.calls.map(([,opts])=>JSON.parse(opts!.body as string).cursor)).toEqual([undefined,'n',undefined])
  send('próxima')
  await screen.findByText(/Histórico indisponível/)
  expect(fetcher).toHaveBeenCalledTimes(5)
})
