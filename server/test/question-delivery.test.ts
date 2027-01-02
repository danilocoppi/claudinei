import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import Fastify,{type FastifyInstance} from 'fastify'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {registerQuestions} from '../src/routes/questions.js'
import {DICTATION_NOTE} from '../../shared/speech.js'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'

let app:FastifyInstance,dir:string,info:any,live:any,me:number,allowed:boolean,access:number[]
const q={question:'Cor?',header:'Cor',options:[{label:'Verde',description:''}],multiSelect:true}
const pending={transport:true,toolUseId:'p',questions:[q],capabilities:{freeText:true,files:true,dictation:true}}
const binding={id:'a',user:1,tab:'t',generation:'g',conversation:'c',project:2,toolUseId:'p'}
const answerQuestion=vi.fn(),dismissQuestion=vi.fn()
const url='/api/questions'
const post=(payload:object)=>app.inject({method:'POST',url,payload})
const upload=(data:Buffer|Readable=Buffer.from('dados'),name='a.txt',index=0,size?:number)=>
  app.inject({method:'POST',url,payload:data,headers:{'content-type':'application/x-claudinei-answer',
    'content-length':String(size??(data as Buffer).length),
    'x-question':encodeURIComponent(JSON.stringify({binding,name,index}))}})
const send=(files:string[]=[],text='sim',operationId=randomUUID())=>({binding,operationId,action:'answer',
  answers:[{text,dictated:true,picked:[0,-1],files}]})
beforeEach(async()=>{
  dir=mkdtempSync(join(tmpdir(),'answers-'))
  app=Fastify()
  info={localId:'a',projectId:2,engine:'claude',tabId:'t',generation:'g',engineSessionId:'c'}
  live=Object.assign(new EventEmitter(),{sessionId:'c',status:'working',pendingQuestion:structuredClone(pending)})
  me=1; allowed=true; access=[2]
  const manager={get:()=>info,liveSession:()=>live,answerQuestion,dismissQuestion}
  app.addHook('onRequest',async req=>{
    req.authUser={kind:'user',id:me,username:'a',isAdmin:false,projectIds:[2]}
    req.accessAllowed=()=>allowed
  })
  const auth={users:{get:()=>({id:me,isAdmin:false,projectIds:access})}}
  registerQuestions(app,manager as any,dir,auth as any)
  await app.ready()
})
afterEach(async()=>{await app.close();vi.resetAllMocks();rmSync(dir,{recursive:true,force:true})})

it('resolve por id, preserva opção e ditado e não apaga arquivo usado',async()=>{
  const res=await upload(Buffer.from('anexo'),'../\0ó/'+'a'.repeat(400)+'.txt')
  expect(res.statusCode).toBe(201)
  const {id,name}=res.json()
  expect(name.length).toBeLessThanOrEqual(80)
  expect(res.json()).not.toHaveProperty('path')
  expect(name).not.toMatch(/[\/\0]/)
  const body=send([id])
  expect((await post(body)).json()).toMatchObject({operationId:body.operationId,state:'accepted'})
  const value=answerQuestion.mock.calls[0][1]['Cor?']
  expect(value).toContain('Verde')
  expect(value).toContain('sim')
  expect(value.split(DICTATION_NOTE)).toHaveLength(2)
  const path=value.slice(value.indexOf(dir)).trim()
  expect(readFileSync(path,'utf8')).toBe('anexo')
  expect((await post({action:'remove',binding,id})).statusCode).toBeGreaterThanOrEqual(400)
  expect(readFileSync(path,'utf8')).toBe('anexo')
})
it.each(['user','access','logout','generation','tabId','projectId','engineSessionId','expired','tool','index','deleted','capability','forged'])('bloqueia %s entre anexo e envio',async kind=>{
  live.pendingQuestion.questions.push(q)
  const {id}=(await upload()).json()
  expect(id).toBeTruthy()
  if(kind==='user') me=2
  if(kind==='access') access=[]
  if(kind==='logout') allowed=false
  if(['generation','tabId','projectId','engineSessionId'].includes(kind)) info[kind]='outro'
  if(kind==='expired') live.pendingQuestion.expiresAt=1
  if(kind==='tool') live.pendingQuestion.toolUseId='outra'
  if(kind==='deleted') expect((await post({binding,id,action:'remove'})).statusCode).toBe(200)
  if(kind==='capability') live.pendingQuestion.capabilities.files=false
  const body=send([kind==='forged'?'/tmp/arquivo':id])
  body.answers.push(send().answers[0])
  if(kind==='index') body.answers.reverse()
  if(kind==='user') Object.assign(body.binding={...binding},{user:2})
  expect((await post(body)).statusCode).toBeGreaterThanOrEqual(400)
  expect(answerQuestion).not.toHaveBeenCalled()
})
it.each(['logout','account','generation','access','question'])('revalida %s no fim do corpo sem deixar parcial',async kind=>{
  const stream=Readable.from((async function*(){
    yield Buffer.from('a')
    if(kind==='logout') allowed=false
    if(kind==='account') me=3
    if(kind==='generation') info.generation='g2'
    if(kind==='access') access=[]
    if(kind==='question') live.pendingQuestion=undefined
    yield Buffer.from('b')
  })())
  expect((await upload(stream,'a.txt',0,2)).statusCode).toBeGreaterThanOrEqual(400)
  expect(readdirSync(dir,{recursive:true}).filter(p=>String(p).includes('.txt'))).toHaveLength(0)
})
it('rejeita extensão falsa, texto binário e tamanho excessivo, reserva quatro vagas no pedido',async()=>{
  expect((await upload(Buffer.from('falso'),'a.png')).statusCode).toBe(415)
  expect((await upload(Buffer.from([0,1]))).statusCode).toBe(415)
  expect((await upload(Buffer.alloc(10485761,97))).statusCode).toBe(413)
  const results=await Promise.all(Array.from({length:5},()=>upload()))
  expect(results.map(r=>r.statusCode).sort()).toEqual([201,201,201,201,413])
})
it('aplica o limite conjunto de 20 MiB e aceita 10 MiB exatos',async()=>{
  const data=Buffer.alloc(10485760,97)
  for(let i=0;i<2;i++) expect((await upload(data)).statusCode).toBe(201)
  expect((await upload()).statusCode).toBe(413)
})
it('aceita só arquivo, elimina temporário expirado e bloqueia a referência antiga',async()=>{
  const {id}=(await upload()).json()
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+86400000)
  try {
    expect((await post(send([id]))).statusCode).toBe(409)
    const next=(await upload()).json().id
    const body=send([next],'')
    body.answers[0].picked=[-1]; body.answers[0].dictated=false
    expect((await post(body)).statusCode).toBe(200)
  } finally {clock.mockRestore()}
})
it.each(['answer','dismiss'])('uma operação por pergunta, inclusive concorrência e repetição de %s',async action=>{
  const body=action==='answer'?send():{action,binding,operationId:randomUUID()}
  const [a,b,c]=await Promise.all([post(body),post(body),post({...body,operationId:randomUUID()})])
  expect(a.statusCode).toBe(200)
  expect(b.json()).toEqual(a.json())
  expect(c.statusCode).toBe(409)
  live.pendingQuestion=undefined
  expect((await post(body)).json()).toEqual(a.json())
  expect((await post({action:'receipt',binding,operationId:body.operationId})).json()).toEqual(a.json())
  expect(action==='answer'?answerQuestion:dismissQuestion).toHaveBeenCalledTimes(1)
})
it('repetição de falha não tenta de novo e uma escrita incerta não entrega duas vezes',async()=>{
  const body=send()
  live.pendingQuestion=undefined
  expect((await post(body)).json()).toMatchObject({state:'rejected',operationId:body.operationId})
  live.pendingQuestion=pending
  expect((await post(body)).statusCode).toBe(409)
  expect(answerQuestion).not.toHaveBeenCalled()
  answerQuestion.mockImplementationOnce(()=>{throw Error('desconectado')})
  const other=send()
  for(let i=0;i<2;i++) expect((await post(other)).json()).toMatchObject({state:'uncertain',operationId:other.operationId})
  expect(answerQuestion).toHaveBeenCalledTimes(1)
})
it('nega anexo sem permissão de texto e sem pergunta',async()=>{
  live.pendingQuestion.capabilities.freeText=false
  expect((await upload()).statusCode).toBe(409)
  live.pendingQuestion=undefined
  expect((await upload()).statusCode).toBe(409)
})

it('rejeita gravação incompleta, libera a reserva e não reaproveita o id cancelado',async()=>{
  const broken=Readable.from((async function*(){yield Buffer.from('a'); throw Error('interrompido')})())
  const attempt=await upload(broken,'a.txt',0,2).catch(()=>undefined)
  expect(attempt?.statusCode??500).toBeGreaterThanOrEqual(400)
  const records=await Promise.all(Array.from({length:4},()=>upload()))
  expect(records.map(r=>r.statusCode)).toEqual([201,201,201,201])
})
it('confere todo o mapa incluindo duplicadas, nota única e referências',async()=>{
  live.pendingQuestion.questions.push(q)
  const body=send([],'a'.repeat(31950))
  body.answers.push({...body.answers[0]})
  const res=await post(body)
  expect(res.statusCode).toBe(413)
  expect(res.json()).toMatchObject({operationId:body.operationId,state:'rejected'})
  expect(answerQuestion).not.toHaveBeenCalled()
  const next=send()
  next.answers.push({...next.answers[0],text:'Fim'})
  expect((await post(next)).statusCode).toBe(200)
  const map=answerQuestion.mock.calls[0][1]
  expect(map['Cor?'].split(DICTATION_NOTE)).toHaveLength(2)
  expect(map['Cor?']).toContain('2. Verde, Fim')
})
it('não aceita mudança de aba, execução, conversa, pergunta ou usuário no corpo',async()=>{
  for(const field of ['tab','generation','conversation','user','toolUseId','project']){
    const body=send()
    const result=await post({...body,binding:{...binding,[field]:field==='user'||field==='project'?77:'outra'}})
    expect(result.statusCode).toBe(409)
  }
  expect(answerQuestion).not.toHaveBeenCalled()
})
it('nega troca de conteúdo sob o mesmo id e consulta por outro usuário',async()=>{
  const body=send()
  await post(body)
  expect((await post({...body,answers:send([],'novo').answers})).statusCode).toBe(409)
  me=2
  expect((await post({action:'receipt',operationId:body.operationId,binding:{...binding,user:2}})).statusCode).toBe(409)
  expect(answerQuestion).toHaveBeenCalledTimes(1)
})

import {mkdirSync,linkSync,symlinkSync,utimesSync,writeFileSync,existsSync,unlinkSync} from 'node:fs'
import {questionFiles} from '../src/question-files.js'
import {operationReceipts} from '../src/operation-receipts.js'
const temp=(id:string)=>join(dir,'.question',id)
it('abrir e varrer preserva outro processo vivo e recolhe somente temporários antigos',async()=>{
  const id=(await upload()).json().id
  const old=temp(randomUUID()),later=temp(randomUUID())
  writeFileSync(old,'antigo');utimesSync(old,1,1)
  vi.useFakeTimers()
  const other=questionFiles(dir)
  try{
    expect(existsSync(old)).toBe(false)
    expect(existsSync(temp(id))).toBe(true)
    writeFileSync(later,'teste');utimesSync(later,1,1)
    vi.advanceTimersByTime(61000)
    expect(existsSync(later)).toBe(false)
    expect(existsSync(temp(id))).toBe(true)
  }finally{other.close();vi.useRealTimers()}
})
it.each(['link','tamanho','simbólico'])('confere %s do temporário antes da entrega',async kind=>{
  const id=(await upload()).json().id
  const path=temp(id),out=join(dir,'fora')
  if(kind==='link') linkSync(path,out)
  if(kind==='tamanho') writeFileSync(path,'x')
  if(kind==='simbólico'){unlinkSync(path);writeFileSync(out,'dados');symlinkSync(out,path)}
  expect((await post(send([id]))).statusCode).toBe(409)
  expect(answerQuestion).not.toHaveBeenCalled()
})
it('não grava nem varre uma pasta de temporários que é link',async()=>{
  const out=join(dir,'fora');mkdirSync(out);symlinkSync(out,join(dir,'.question'))
  const old=join(out,randomUUID());writeFileSync(old,'nunca');utimesSync(old,1,1)
  const other=questionFiles(dir)
  other.close()
  expect((await upload()).statusCode).toBe(409)
  expect(readdirSync(out)).toEqual([old.split('/').at(-1)])
})
it('desfaz o primeiro movimento se o segundo falhar',async()=>{
  const ids=[(await upload()).json().id,(await upload()).json().id]
  mkdirSync(join(dir,'answer-'+ids[1]+'.txt'))
  expect((await post(send(ids))).statusCode).toBe(409)
  expect(existsSync(join(dir,'answer-'+ids[0]+'.txt'))).toBe(false)
  expect(answerQuestion).not.toHaveBeenCalled()
})
it('gira anexos entregues com mais de trinta dias',async()=>{
  const old=join(dir,'answer-'+randomUUID()+'.txt')
  writeFileSync(old,'antigo');utimesSync(old,1,1)
  await post(send([(await upload()).json().id]))
  expect(existsSync(old)).toBe(false)
})
it('aceita sobras depois do fim de JPEG, PNG e PDF e recusa estrutura cortada',async()=>{
  const jpeg=Buffer.from([255,216,255,192,0,11,8,0,1,0,1,1,1,17,0,255,218,0,8,1,1,0,0,63,0,2,255,217])
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  for(const [name,data] of [['imagem.jpeg',jpeg],['imagem.png',png],['teste.pdf',Buffer.from('%PDF-1.7\n%%EOF')]] as const){
    expect((await upload(Buffer.concat([data,Buffer.alloc(2048)]),name)).statusCode).toBe(201)
    expect((await upload(data.subarray(0,-2),name)).statusCode).toBe(415)
  }
})
it('o limite é compartilhado pela pergunta, e o acesso revogado libera vagas',async()=>{
  const ids=[]
  for(let i=0;i<4;i++) ids.push((await upload()).json().id)
  const files=questionFiles(dir)
  try {
    for(let i=0;i<4;i++) expect(files.reserve('primeiro','mesma',0,5)).toBeTruthy()
    expect(files.reserve('segundo','mesma',0,5)).toBeUndefined()
  }finally{files.close()}
  const another=()=>app.inject({method:'POST',url,payload:Buffer.from('a'),headers:{'content-type':'application/x-claudinei-answer',
    'content-length':'1','x-question':encodeURIComponent(JSON.stringify({binding,index:0,name:'b.txt'}))}})
  expect((await another()).statusCode).toBe(413)
  access=[]
  await post({binding,id:ids[0],action:'remove'})
  access=[2]
  expect((await another()).statusCode).toBe(201)
})
it('fim da pergunta recolhe arquivos sem uso e preserva o escolhido',async()=>{
  const one=(await upload()).json().id,two=(await upload()).json().id
  await post(send([one]))
  expect(existsSync(temp(two))).toBe(false)
  expect(existsSync(join(dir,'answer-'+one+'.txt'))).toBe(true)
})
it('rótulo em branco não consome a pergunta',async()=>{
  live.pendingQuestion.questions[0].options[0].label='   '
  const body=send()
  body.answers=[{text:'',dictated:false,picked:[0],files:[]}]
  expect((await post(body)).statusCode).toBe(409)
  expect(answerQuestion).not.toHaveBeenCalled()
  expect((await post(send())).statusCode).toBe(409)
  expect((await post({...send(),action:'answer',answers:[{...send().answers[0],picked:[-1]}]})).statusCode).toBe(200)
})
it('recibo após revogação não afirma recusa nem revela a operação',async()=>{
  const body=send()
  expect((await post(body)).json().state).toBe('accepted')
  allowed=false
  const r=await post({action:'receipt',operationId:body.operationId,binding})
  expect(r.statusCode).toBe(403)
  expect(r.json()).toEqual({})
})
it('sem confirmação fica incerto exatamente após quinze segundos',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
  try{
    const body=send()
    await post(body)
    const state=async()=>(await post({action:'receipt',binding,operationId:body.operationId})).json().state
    vi.advanceTimersByTime(14999);expect(await state()).toBe('accepted')
    vi.advanceTimersByTime(1);expect(await state()).toBe('uncertain')
  }finally{vi.useRealTimers()}
})
it('limita recibos sem expulsar um consultável nem iniciar efeito sem vaga',()=>{
  const run=operationReceipts({max:2,ttl:60000})
  const effect=vi.fn((r:{state:string})=>{r.state='confirmed'})
  const clock=vi.spyOn(Date,'now').mockReturnValue(1000)
  try {
    for(const id of ['1','2','3']) run('dono',id,{},effect)
    expect(effect).toHaveBeenCalledTimes(2)
    expect(run('dono','1',{}).state).toBe('confirmed')
    clock.mockReturnValue(62000)
    expect(run('dono','1',{}).reason).toBe('unknown')
    expect(run('dono','3',{},effect).state).toBe('confirmed')
  }finally{clock.mockRestore()}
})

it('B4 se .question for substituída por um link depois do envio, não move nem apaga o arquivo',async()=>{
  const {renameSync}=await import('node:fs')
  const id=(await upload()).json().id
  const real=join(dir,'preservar')
  renameSync(join(dir,'.question'),real)
  symlinkSync(real,join(dir,'.question'))
  expect((await post(send([id]))).statusCode).toBe(409)
  expect(answerQuestion).not.toHaveBeenCalled()
  expect(readFileSync(join(real,id),'utf8')).toBe('dados')
})

import {numberSession} from './helpers/acp-number.js'
it.each(['web','celular'])('ACP %s preserva a pergunta após erro de intervalo ou formato',async kind=>{
  const target=Fastify()
  const s=numberSession({projectPath:dir})
  const phone=kind==='celular'
  try{
    s.start()
    s.send('perguntar')
    await vi.waitFor(()=>expect(s.pendingQuestion).toBeTruthy(),{timeout:3000})
    const who={...binding,user:0,toolUseId:s.pendingQuestion!.toolUseId,draftId:'d'}
    const mount=registerQuestions(target,{
      get:()=>({...info,engine:'acp-test'}),liveSession:()=>s,
      answerQuestion:(_:string,map:Record<string,string>)=>s.answerQuestion(map),dismissQuestion:()=>s.dismissQuestion()
    } as never,dir)
    mount(target,()=>({user:1,draftId:'d',grant:'g'}),()=>true)
    const act=(value?:string)=>target.inject({method:'POST',url:phone?'/api/remote/phone/questions':url,
      payload:{binding:who,operationId:randomUUID(),...(value===undefined?{action:'dismiss'}:
        {action:'answer',answers:[{text:value,picked:[],files:[],dictated:false}]})}})
    for(const [text,reason] of [['0','answer_range'],['a','answer_format']]){
      expect((await act(text)).json()).toMatchObject({state:'rejected',reason})
      expect(s.pendingQuestion?.toolUseId).toBe(who.toolUseId)
    }
    expect((await act(phone?undefined:'2')).json().state).toMatch(/accepted|confirmed/)
    await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
    expect(JSON.parse(readFileSync(join(dir,'recebido'),'utf8'))).toEqual(phone?{action:'decline'}:{action:'accept',content:{quantidade:2}})
  }finally{await target.close();await s.stop()}
})
it.each(['claude','codex'])('entrega de texto de %s não aplica o esquema ACP',async engine=>{
  info.engine=engine
  const cmd=send([],'0')
  cmd.answers[0].dictated=false
  cmd.answers[0].picked=[-1]
  expect((await post(cmd)).json().state).toBe('accepted')
  expect(answerQuestion.mock.calls[0][1]).toEqual({'Cor?':'0'})
})
