import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {QuestionPanel,QuestionNotice} from '../components/QuestionPanel'
import {useStore} from '../store'
import {useQuestions} from '../questionDrafts'
import {startMicCapture} from '../speech/recorder'
import {transcribeAudio} from '../api'
import {questionChannel} from '../questionChannel'

vi.mock('../speech/recorder',()=>({micSupported:()=>true,startMicCapture:vi.fn()}))
vi.mock('../api',async real=>({...await real<typeof import('../api')>(),transcribeAudio:vi.fn()}))
const pending={toolUseId:'ask',transport:true,capabilities:{dictation:true,files:true,freeText:true},
  questions:[{question:'Cor?',header:'Cor',multiSelect:false,options:[]}]}
const session={projectId:2,tabId:'b',generation:'g',localId:'x',engine:'claude',status:'working' as const,
  engineSessionId:'live',updatedAt:'',pendingQuestion:pending}
const panel=(p=pending)=><><QuestionNotice/><QuestionPanel localId="x" pending={p}/></>
const tx=vi.mocked(transcribeAudio)
const input=()=>screen.getByRole('textbox') as HTMLTextAreaElement
const submit=()=>screen.getByRole('button',{name:/enviar respostas/i}) as HTMLButtonElement
let installed=true
const upload=vi.fn()
const calls:any[]=[]
let lose=false
beforeEach(()=>{
  calls.length=0;lose=false;installed=true
  vi.mocked(startMicCapture).mockResolvedValue({stop:()=>new Float32Array(1600).fill(0.3)})
  tx.mockResolvedValue({text:'api'})
  useStore.setState({authStatus:'ready',activeLocalId:'x',sessions:{x:session},me:{id:8,setupRequired:false}})
  useQuestions.setState({rows:{},notice:undefined,recovery:undefined})
  vi.spyOn(questionChannel,'upload').mockImplementation(upload)
  vi.spyOn(globalThis,'fetch').mockImplementation(async (url,opts)=>{
    if(String(url).endsWith('/models')) return Response.json({parakeet:installed})
    if(String(url).endsWith('/vocabulary')){
      const projectId=String(url).includes('projects')?2:null
      return Response.json({userId:8,projectId,revision:2,entries:projectId?
        [{heard:'api',preferred:'API!',mode:'apply',scope:'project',enabled:true}]:[]})
    }
    const body=JSON.parse(String(opts?.body));calls.push(body)
    if(lose&&body.action==='answer') throw Error('offline')
    return Response.json({ok:true,operationId:body.operationId,state:'confirmed'})
  })
})
afterEach(()=>{cleanup();useStore.setState({authStatus:'locked',me:null,sessions:{}});vi.restoreAllMocks();vi.resetAllMocks()})
async function start(){
  fireEvent.click(await screen.findByRole('button',{name:'Gravar áudio'},{timeout:450}))
  expect(submit().disabled).toBe(true)
  await screen.findByRole('button',{name:'Parar gravação'})
}
async function dictate(){
  await start()
  fireEvent.click(screen.getByRole('button',{name:'Parar gravação'}))
  await waitFor(()=>expect(tx).toHaveBeenCalled())
}
it('uma correção no cursor, marca e destino certos, só consulta recibo após perda da resposta',async()=>{
  render(panel());lose=true
  fireEvent.change(input(),{target:{value:'antes xx depois'}})
  input().setSelectionRange(6,8)
  await dictate()
  await waitFor(()=>expect(input().value).toBe('antes API! depois'))
  fireEvent.click(submit())
  await waitFor(()=>expect(calls.map(c=>c.action)).toEqual(['answer','receipt']))
  expect(calls[0]).toMatchObject({binding:{id:'x',user:8,project:2,tab:'b',generation:'g',conversation:'live',toolUseId:'ask'},
    answers:[{text:'antes API! depois',dictated:true,files:[]}]})
  expect(calls[0].operationId).toBe(calls[1].operationId)
})
it.each(['edit','other','cancel'])('preserva edição e descarta resultado fora de hora em %s',async kind=>{
  let done!:(a:{text:string})=>void
  tx.mockReturnValue(new Promise(resolve=>{done=resolve}))
  const view=render(panel())
  fireEvent.change(input(),{target:{value:'início'}})
  await dictate()
  expect(submit().disabled).toBe(true)
  if(kind==='other'){
    const p={...pending,toolUseId:'outra'}
    act(()=>useStore.setState({sessions:{x:{...session,pendingQuestion:p}}}))
    view.rerender(panel(p))
  }
  if(kind==='cancel') fireEvent.click(screen.getByRole('button',{name:'Cancelar'}))
  fireEvent.change(input(),{target:{value:'manual'}})
  await act(async()=>done({text:'minha fala'}))
  expect(input().value).toBe('manual')
  expect(!!screen.queryByText('minha fala')).toBe(kind==='edit')
  if(kind==='edit'){
    fireEvent.click(screen.getByRole('button',{name:/inserir/i}))
    expect(input().value).toBe('manual minha fala')
  }
  expect(calls).toEqual([])
})
it('negação do microfone devolve o controle sem apagar texto',async()=>{
  vi.mocked(startMicCapture).mockRejectedValue(Object.assign(Error(),{name:'NotAllowedError'}))
  render(panel());fireEvent.change(input(),{target:{value:'só texto'}})
  fireEvent.click(await screen.findByRole('button',{name:'Gravar áudio'}))
  expect((await screen.findByRole('alert')).textContent).toMatch(/microfone/i)
  expect(submit().disabled).toBe(false)
  expect(input().value).toBe('só texto')
})
it('só oferece controles compatíveis',async()=>{
  installed=false
  const p={...pending,capabilities:{...pending.capabilities,files:false}}
  act(()=>useStore.setState({sessions:{x:{...session,pendingQuestion:p}}}))
  await act(async()=>{render(panel(p))})
  expect(screen.queryByRole('button',{name:'Gravar áudio'})).toBeNull()
  expect(document.querySelector('input[type=file]')).toBeNull()
})
it('cola imagem, tenta de novo, remove e envia só o id do arquivo escolhido',async()=>{
  const photo=new File(['a'],'foto.png',{type:'image/png'})
  upload.mockRejectedValueOnce(Error()).mockResolvedValue({id:'file',name:photo.name})
  render(panel())
  expect(fireEvent.paste(input(),{clipboardData:{files:[photo]}})).toBe(false)
  expect(submit().disabled).toBe(true)
  fireEvent.click(await screen.findByRole('button',{name:/tentar de novo/i}))
  await screen.findByText('foto.png')
  fireEvent.click(screen.getByRole('button',{name:/remover foto/i}))
  await waitFor(()=>expect(calls[0]?.action).toBe('remove'))
  fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[photo]}})
  await waitFor(()=>expect(submit().disabled).toBe(false))
  fireEvent.click(submit())
  await waitFor(()=>expect(calls[1]).toMatchObject({answers:[{files:['file'],text:'',dictated:false}]}))
  expect(JSON.stringify(calls)).not.toContain('foto.png')
})
it('não entrega durante upload ou após mudar a geração',async()=>{
  let done!:(f:object)=>void
  upload.mockReturnValue(new Promise(resolve=>{done=resolve}))
  render(panel())
  fireEvent.change(input(),{target:{value:'antes'}})
  fireEvent.paste(input(),{clipboardData:{files:[new File(['x'],'imagem.png',{type:'image/png'})]}})
  expect(submit().disabled).toBe(true)
  act(()=>useStore.setState({sessions:{x:{...session,generation:'outra'}}}))
  await act(async()=>done({id:'fora',name:'imagem.png'}))
  expect(JSON.stringify(sessionStorage)).not.toContain('imagem.png')
  expect(calls.some(c=>c.action==='answer')).toBe(false)
})

it('cancelar enquanto o dicionário está pendente também cancela a inserção',async()=>{
  let done!:()=>void
  const wait=new Promise<void>(resolve=>{done=resolve})
  const original=vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async(url,init)=>{
    if(String(url).endsWith('/vocabulary')) await wait
    return original(url,init)
  })
  render(panel())
  await dictate()
  fireEvent.click(screen.getByRole('button',{name:'Cancelar'}))
  await act(async()=>done())
  expect(input().value).toBe('')
  expect(screen.queryByText('api')).toBeNull()
})
it('a primeira identificação da conversa não deixa a captura presa',async()=>{
  useStore.setState({sessions:{x:{...session,engineSessionId:null}}})
  render(panel())
  fireEvent.change(input(),{target:{value:'antes'}})
  await start()
  act(()=>useStore.setState({sessions:{x:session}}))
  expect(input().value).toBe('antes')
  expect(submit().disabled).toBe(false)
  expect(screen.getByRole('alert')).toBeTruthy()
})
it('a resposta nova continua segurando chaves coladas antes do rascunho',()=>{
  render(panel())
  const secret='ghp'+'_'+'aB7cD9'.repeat(6)
  fireEvent.paste(input(),{clipboardData:{files:[],getData:()=>secret}})
  expect(document.querySelector('.paste-review')).toBeTruthy()
  expect(input().value).toBe('')
  expect(JSON.stringify(sessionStorage)).not.toContain(secret)
  expect(submit().disabled).toBe(true)
  expect(calls).toEqual([])
})
it('um recibo tardio recusado oferece o texto só para a conta de origem',async()=>{
  let done!:(r:Response)=>void
  const wait=new Promise<Response>(resolve=>{done=resolve})
  const original=vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation((url,init)=>String(url)==='/api/questions'?wait:original(url,init))
  render(panel())
  fireEvent.change(input(),{target:{value:'janela B'}})
  fireEvent.click(submit())
  act(()=>useStore.setState({sessions:{x:{...session,pendingQuestion:undefined}}}))
  expect(screen.queryByRole('button',{name:/copiar/i})).toBeNull()
  await act(async()=>done(Response.json({state:'rejected'},{status:409})))
  expect(screen.getByRole('button',{name:/copiar/i})).toBeTruthy()
  act(()=>useStore.setState({me:{id:9,setupRequired:false}}))
  expect(screen.queryByRole('button',{name:/copiar/i})).toBeNull()
})

it.each(['mesma','outra aba','outra conta'])('dispensa na central após o status e antes do recibo em %s',async kind=>{
  const open=vi.fn()
  let done!:(r:Response)=>void, operationId=''
  const wait=new Promise<Response>(resolve=>{done=resolve})
  vi.mocked(fetch).mockImplementation(async(_url,init)=>{
    operationId=JSON.parse(String(init?.body)).operationId
    return wait
  })
  render(<QuestionPanel localId="x" pending={pending} onChat={open}/>)
  fireEvent.click(screen.getByRole('button',{name:'Responder pelo chat'}))
  act(()=>useStore.setState({sessions:{x:{...session,pendingQuestion:undefined}}}))
  if(kind==='outra aba') act(()=>useStore.setState({activeLocalId:'y'}))
  if(kind==='outra conta') act(()=>useStore.setState({me:{id:9,setupRequired:false}}))
  await act(async()=>done(Response.json({state:'confirmed',operationId})))
  expect(open).toHaveBeenCalledTimes(kind==='mesma'?1:0)
})

it('descarta uma conclusão depois de cancelar o upload sem sair da pergunta',async()=>{
  let done!:(f:object)=>void
  upload.mockReturnValue(new Promise(resolve=>{done=resolve}))
  render(panel())
  fireEvent.paste(input(),{clipboardData:{files:[new File(['x'],'imagem.png',{type:'image/png'})]}})
  fireEvent.click(screen.getByRole('button',{name:'Cancelar'}))
  await act(async()=>done({id:'antiga',name:'imagem.png'}))
  expect(calls).toMatchObject([{action:'remove',id:'antiga'}])
  expect(screen.queryByText('imagem.png')).toBeNull()
  expect(submit().disabled).toBe(true)
})

it('a escolha normal não entrega texto nem anexo da resposta escondida',async()=>{
  const p={...pending,questions:[{...pending.questions[0],options:[{label:'Azul',description:''}]}]}
  useStore.setState({sessions:{x:{...session,pendingQuestion:p}}})
  render(<QuestionPanel localId="x" pending={p}/>)
  fireEvent.click(screen.getAllByRole('radio')[1])
  fireEvent.change(input(),{target:{value:'privado'}})
  upload.mockResolvedValue({id:'file',name:'foto.png'})
  fireEvent.paste(input(),{clipboardData:{files:[new File(['a'],'foto.png')]}})
  await screen.findByText('foto.png')
  fireEvent.click(screen.getAllByRole('radio')[0])
  fireEvent.click(submit())
  await waitFor(()=>expect(calls[0]?.answers).toEqual([{picked:[0],text:'',dictated:false,files:[]}]))
})
it.each(['sair','ocultar','desmontar'])('desliga a captura ao %s a página',async kind=>{
  const stop=vi.fn(()=>new Float32Array())
  vi.mocked(startMicCapture).mockResolvedValue({stop})
  const page=render(panel())
  await start()
  if(kind==='desmontar') page.unmount()
  if(kind==='ocultar'){
    vi.spyOn(document,'hidden','get').mockReturnValue(true)
    fireEvent(document,new Event('visibilitychange'))
  }
  if(kind==='sair') fireEvent(window,new Event('pagehide'))
  expect(stop).toHaveBeenCalledOnce()
  expect(tx).not.toHaveBeenCalled()
})
it('uma conclusão de captura cancelada não alcança nem a mesma resposta sem edição',async()=>{
  let done!:(a:{text:string})=>void
  tx.mockReturnValue(new Promise(resolve=>{done=resolve}))
  render(panel())
  await dictate()
  fireEvent.click(screen.getByRole('button',{name:'Cancelar'}))
  await act(async()=>done({text:'tarde'}))
  expect(input().value).toBe('')
  expect(screen.queryByText('tarde')).toBeNull()
})
it.each(['unknown','no-access'])('um recibo %s é incerto, sem reenviar a resposta',async kind=>{
  const {transmit}=await import('../questionChannel')
  const send=vi.fn().mockRejectedValueOnce(Error()).mockResolvedValueOnce({state:'rejected',operationId:'op',reason:kind==='unknown'?'unknown':undefined})
  const channel={...questionChannel,send}
  expect(await transmit(channel,{binding:{id:'x',toolUseId:'q',draftId:'a'},operationId:'op',action:'answer'})).toBe('uncertain')
  expect(send.mock.calls.map(([v])=>v.action)).toEqual(['answer','receipt'])
})


it('o prazo de arquivo recomeça com progresso e só encerra depois de silêncio',async()=>{
  const {createQuestionChannel}=await import('../questionChannel')
  vi.useFakeTimers()
  let xhr:any
  class Slow {
    upload={}
    abort=vi.fn(()=>xhr.onabort())
    constructor(){xhr=this}
    open(){} setRequestHeader(){} send(){}
  }
  vi.stubGlobal('XMLHttpRequest',Slow)
  try{
    const task=createQuestionChannel({token:'test',refresh:()=>{}}).upload({localId:'x',remote:'d',tool:'p'} as never,
      0,new File(['x'],'test.txt'),new AbortController().signal,vi.fn()).catch(()=>false)
    for(let i=0;i<3;i++){
      vi.advanceTimersByTime(90000)
      xhr.upload.onprogress({lengthComputable:true,total:4,loaded:i+1})
    }
    expect(xhr.abort).not.toHaveBeenCalled()
    expect(xhr.timeout||0).toBe(0)
    vi.advanceTimersByTime(110000)
    expect(xhr.abort).toHaveBeenCalledOnce()
    expect(await task).toBe(false)
  }finally{vi.useRealTimers();vi.unstubAllGlobals()}
})

it.each(['answer_format','answer_range'])('mostra a causa %s e mantém a resposta editável',async reason=>{
  const {transmit}=await import('../questionChannel')
  const send=vi.fn().mockResolvedValue({state:'rejected',operationId:'op',reason})
  expect(await transmit({...questionChannel,send},{binding:{id:'x',toolUseId:'q',draftId:'a'},operationId:'op',action:'answer'})).toBe(reason)
})
