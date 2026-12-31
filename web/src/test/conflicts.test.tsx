import {it,expect,vi,afterEach,beforeEach} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {Overlap} from '../components/WorkSignals'
import {useStore} from '../store'

const dispatch=useStore.getState().applyWsMessage
const signal={type:'file_overlap',localId:'a',peerId:'b',path:'x',localPath:'sub/x',peerPath:'x',at:1,signalId:'ab',evidence:'observed'}
const json=(body:object,status=200)=>new Response(JSON.stringify(body),{status})
const version=(v:string)=>json({text:'@@ -1 +1 @@\n+'+v,version:v,truncated:true,binary:false})
beforeEach(()=>{
  localStorage.clear()
  useStore.setState({projects:[1,2].map(id=>({id,name:id===1?'Loja':'Oficina',icon:'',color:'',path:'/tmp/proj'+id})),
    authStatus:'ready',view:'chat',me:null,activeLocalId:'a',tabs:{},fieldRequests:{}})
  dispatch({type:'sessions_snapshot',sessions:Array.from({length:40},(_,i)=>({localId:i===0?'a':i===1?'b':''+i,projectId:i===0?1:2,status:'working',engine:'codex'})),conflicts:[signal]})
  useStore.setState({beside:'b'})
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const click=(name:RegExp)=>fireEvent.click(screen.getByRole('button',{name}))
async function open(){
  render(<Overlap localId="a"/>)
  click(/Comparar alterações/)
  await screen.findByText('primeira')
}
it('confere a prévia e orienta no painel ao lado, com o caminho dele',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(version('primeira')).mockResolvedValueOnce(version('segunda')).mockResolvedValueOnce(version('segunda'))
  await open()
  expect(screen.getByText(/1.200/)).toBeTruthy()
  click(/Orientar Oficina/)
  await screen.findByText(/O arquivo mudou/)
  expect(useStore.getState().fieldRequests).toEqual({})
  expect(screen.getByText('segunda')).toBeTruthy()
  click(/Orientar Oficina/)
  await waitFor(()=>expect(useStore.getState().fieldRequests.b?.text).toContain('"x"'))
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(useStore.getState()).toMatchObject({beside:'b',activeLocalId:'a'})
})
it.each(['mudou','negado','acabou'])('não cria se a verificação do worktree falha ou o aviso expira (%s)',async mode=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(version('primeira'))
    .mockResolvedValueOnce(json({branch:'main',head:'111111111111'}))
    .mockResolvedValueOnce(mode==='mudou'?version('segunda'):json({},404))
  await open()
  click(/Usar worktree/)
  const input=await screen.findByLabelText('Branch')
  fireEvent.change(input,{target:{value:'meu-ramo'}})
  input.focus()
  fireEvent.keyDown(input,{key:'Tab'})
  expect(document.activeElement).toBe(input)
  if(mode==='acabou'){
    act(()=>dispatch({...signal,removed:true}))
    expect(input.isConnected).toBe(true)
    expect((input as HTMLInputElement).value).toBe('meu-ramo')
    expect((screen.getByText('Criar projeto isolado') as HTMLButtonElement).disabled).toBe(true)
    return
  }
  click(/Criar projeto isolado/)
  await waitFor(()=>expect(input.isConnected).toBe(false))
  expect(await screen.findByText(mode==='mudou'?/O arquivo mudou/:/Comparação indisponível/)).toBeTruthy()
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(fetcher.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false)
})
it('ignora prévia atrasada e não oferece worktree ao operador restrito',async()=>{
  useStore.setState({me:{isAdmin:false,id:1} as never})
  let resolve!:(r:Response)=>void
  vi.spyOn(globalThis,'fetch').mockImplementation(()=>new Promise(r=>{resolve=r}))
  render(<Overlap localId="a"/>)
  click(/Comparar alterações/)
  expect(screen.queryByText(/Usar worktree/)).toBeNull()
  act(()=>dispatch({...signal,removed:true}))
  await act(async()=>resolve(version('tardia')))
  expect(screen.queryByText('tardia')).toBeNull()
  expect(screen.getByText(/aviso terminou/)).toBeTruthy()
})
it('deduplica, limita e monta somente o resumo do lote até abrir',()=>{
  for(let i=0;i<520;i++)dispatch({...signal,localPath:'item'+i,signalId:String(i)})
  dispatch({...signal,localPath:'item519',signalId:'519'})
  const files=useStore.getState().overlap.a[0].files
  expect(files).toHaveLength(512)
  expect(new Set(files.map(f=>f.path)).size).toBe(512)
  expect(useStore.getState().overlap.b[0].files[0].path).toBe('x')
  const ui=render(<Overlap localId="a"/>)
  expect(ui.container.querySelectorAll('*').length).toBeLessThan(14)
  expect(screen.getByRole('status').textContent).not.toContain('item')
  expect(screen.queryByText(/Comparar alterações/)).toBeNull()
  ui.unmount()
  for(let i=2;i<40;i++)dispatch({...signal,peerId:String(i),signalId:'p'+i})
  expect(useStore.getState().overlap.a).toHaveLength(32)
  render(<Overlap localId="a"/>)
  fireEvent.click(screen.getAllByLabelText('Dispensar aviso')[0])
  expect(useStore.getState().overlap.a).toHaveLength(31)
  expect(useStore.getState().overlap['39']).toHaveLength(1)
})

it('o aviso dispensado não retorna no instantâneo após F5',()=>{
  render(<Overlap localId="a"/>)
  click(/Dispensar aviso/)
  act(()=>dispatch({type:'sessions_snapshot',sessions:Object.values(useStore.getState().sessions),conflicts:[signal]}))
  expect(screen.queryByRole('status')).toBeNull()
  expect(useStore.getState().overlap.b).toHaveLength(1)
})
