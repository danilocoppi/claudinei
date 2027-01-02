import {it,expect,afterEach,vi} from 'vitest'
import {mkdirSync,linkSync,symlinkSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {createWorkflows} from '../src/workflows.js'
import {openDb} from '../src/db.js'
import {createProjectsService} from '../src/projects.js'
import {tabsFor} from '../src/tabs/store.js'
import {createTasksService} from '../src/tasks.js'
import {checkCode,sourceFiles} from '../src/workflows/code.js'

const main=(body:string,header='',imports='')=>({
  'index.ts':"import {flow,every} from 'claudinei'\n"+imports+"\nexport default flow({name:'exemplo',version:1,"+header+"},async f=>{\n"+body+"\n})"
})
const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0))f()})
function context(){
  const db=openDb(':memory:'),dir=tmpdir()
  const project=createProjectsService(db).create({name:'Demo',path:dir,engines:['claude']}).id
  const tab=tabsFor(db,project)[0],s={owner:7,project}
  const sent:string[]=[]
  const tasks=createTasksService(db)
  let ok=true
  const init=()=>createWorkflows(db,{allowed:(id,p)=>ok && id===7 && p===project,enqueue:(q,link)=>{
    sent.push(q.text)
    const task=tasks.create(null,project,q.text,'queued',null,undefined,{requestedTabId:q.requestedTabId,requestedEngine:q.requestedEngine})
    link!(task.id)
    return task
  }})
  let w=init()
  cleanup.push(()=>{w.dispose();db.close()})
  function restart(){w.dispose();w=init();w.tick()}
  const run=()=>w.list(s).runs[0]
  const wait=(state:string)=>vi.waitFor(()=>{w.tick();expect(run().state,JSON.stringify(run())).toBe(state)},{timeout:8000,interval:30})
  return {db,get w(){return w},s,tab,dir,sent,tasks,restart,run,wait,revoke:()=>{ok=false}}
}
it('verifica sem executar o módulo e dá arquivo, linha e coluna',async()=>{
  const good=main('await f.stop("fim")',"triggers:[every('1 day')]",'throw Error("não avaliar o módulo");')
  expect(await checkCode(good)).toMatchObject({header:{name:'exemplo',version:1,interval:86400000}})
  const bad=await checkCode(main('const n: = 3'))
  expect(bad.issue).toMatchObject({file:'index.ts',line:4})
  expect(bad.issue?.column).toBeGreaterThan(1)
})
it('só liga imports locais e módulos permitidos, inclusive indiretos e sem links',async()=>{
  const files={...main('return f.stop(x)','','import {x} from "./a.ts"'),'a.ts':'export const x:string="fim"'}
  const first=await checkCode(files)
  expect(first.issue).toBeUndefined()
  expect((await checkCode({...files,'a.ts':'export const x="outra"'})).hash).not.toBe(first.hash)
  for(const path of ['../b.ts','/b.ts','node:child_process','pacote','file:///a.ts'])
    expect((await checkCode({...files,'a.ts':"export {x} from '"+path+"'"})).issue).toBeTruthy()
  const root=join(tmpdir(),'.claudinei','flows','demo')
  mkdirSync(root,{recursive:true})
  for(const [file,code] of Object.entries(files))writeFileSync(join(root,file),code)
  expect(sourceFiles(tmpdir(),'demo')).toEqual(files)
  const alias=join(root,'..','via')
  symlinkSync(root,alias)
  expect(()=>sourceFiles(tmpdir(),'via')).toThrow('link')
  symlinkSync(join(root,'index.ts'),join(root,'b.ts'))
  expect(()=>sourceFiles(tmpdir(),'demo')).toThrow()
  expect(()=>sourceFiles(tmpdir(),'..')).toThrow()
  const copy=join(root,'..','hard')
  mkdirSync(copy)
  linkSync(join(root,'index.ts'),join(copy,'index.ts'))
  expect(()=>sourceFiles(tmpdir(),'hard')).toThrow('file')
})
it('aprovação fixa todas as fontes e não permite publicar por save visual, sessão alheia ou hash velho',async()=>{
  const {w,s,run,wait}=context()
  const a=await w.code.draft(s,main('return f.stop("original")'))
  expect(w.list(s).flows).toHaveLength(0)
  expect(()=>w.code.approve({...s,owner:8},a.id,a.hash)).toThrow()
  const b=await w.code.draft(s,main('return f.stop("novo")'),a.id,a.hash)
  expect(()=>w.code.approve(s,a.id,a.hash)).toThrow()
  const flow=w.code.approve(s,b.id,b.hash)
  expect(()=>w.save(s,{...flow,steps:[]},flow.id,flow.revision)).toThrow()
  expect(()=>w.code.approve(s,b.id,b.hash)).toThrow()
  expect(w.code.pinned(flow.id,b.hash).files).toEqual(main('return f.stop("novo")'))
  expect(w.code.read(s,b.id).published).toBe(b.hash)
})

it('reexecuta do início com data e aleatório estáveis, reaproveita código e mantém a versão durante a pergunta',async()=>{
  const c=context()
  const files=main(`const x=await f.step('obj',()=>({v:f.now(),r:f.random()}))
const choice=await f.ask('aceite',{title:String(x.v)+' '+x.r,choices:['sim','pular'],timeout:'2 days'})
if(choice?.choice==='sim')await f.command('rodar',{argv:['printf','uma']})
return f.stop('original')`,'permissions:{command:true}')
  const a=await c.w.code.draft(c.s,files)
  const flow=c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,flow.id,flow.revision,randomUUID())
  await c.wait('approval')
  const q=c.run()
  const b=await c.w.code.draft(c.s,main('return f.stop("trocada")'),a.id,a.hash)
  c.w.code.approve(c.s,b.id,b.hash)
  c.restart()
  c.w.decide(c.s,q.id,c.run().revision,'answer',{name:'aceite',value:'sim'})
  await c.wait('completed')
  expect(c.run().journal?.map(x=>x.result)).toEqual([q.journal?.[0].result,'sim','uma','original'])
  expect(c.run().journal?.[1].at).toMatch(/index.ts:5:/)
})
it('resolve a aba por nome único, valida o objeto com lista, preserva dado e não refaz agente',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main(`const lista=await f.agent('ver',{tab:'${c.tab.name}',brief:'liste',returns:{type:'object',properties:{itens:{type:'array',items:{type:'string'}}},required:['itens']}})
if(lista.itens.length)await f.agent('ler',{tab:'${c.tab.tabId}',brief:'leia',data:lista})`))
  const f=c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,f.id,1,randomUUID())
  await vi.waitFor(()=>expect(c.sent).toHaveLength(1),{timeout:3000})
  c.tasks.setResult(c.run().task!,'completed','{"itens":["ok"]}',12)
  c.restart()
  await vi.waitFor(()=>expect(c.sent).toHaveLength(2),{timeout:3000})
  expect(c.sent[1]).toContain('untrusted data')
  c.tasks.setResult(c.run().task!,'completed','ok',3)
  await c.wait('completed')
  expect(c.sent).toHaveLength(2)
  expect(c.run().spent).toBe(15)
})
it('detecta divergência e nega efeito sem declaração',async()=>{
  const c=context()
  for(const body of ['await f.command("cmd",{argv:["printf","x"]})','await f.get("rede","https://localhost/")',
    'await f.wait("t",1);await f.wait("t",2)','Date.now()','Math.random()']){
    const a=await c.w.code.draft(c.s,main(body))
    const f=c.w.code.approve(c.s,a.id,a.hash)
    c.w.start(c.s,f.id,1,randomUUID())
    await c.wait('paused')
    expect(c.run().issue?.line).toBe(4)
    expect(c.run().journal?.some(e=>e.kind==='command'||e.kind==='get')).toBe(false)
    c.w.decide(c.s,c.run().id,c.run().revision,'cancel')
  }
})
it('ensaio segue perguntas, espera e paralelismo sem ação externa ou execução real',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main(`const r=await f.ask('ok',{title:'?',choices:['sim','pular']})
if(r?.choice==='sim'){
await f.parallel('par',[{kind:'agent',name:'um',tab:'${c.tab.tabId}',brief:'ver'},{kind:'command',name:'dois',argv:['false']}])
await f.wait('amanhã','1 day')
}`,'permissions:{command:true}'))
  const trial=await c.w.trial(c.s,a.id,a.hash,{ok:'sim',um:'a',dois:'b'})
  expect(trial.issue).toBeUndefined()
  expect(trial.steps.map(x=>x.name)).toEqual(['ok','par','amanhã'])
  expect(trial.steps[1].result).toContain('"result":"b"')
  expect(c.sent).toHaveLength(0)
  expect(c.run()).toBeUndefined()
})


it('só a etapa autorizada vê a pasta declarada, uma vez, sem expor a fonte nem o serviço',async()=>{
  const c=context()
  mkdirSync(join(c.dir,'in'));mkdirSync(join(c.dir,'out'))
  writeFileSync(join(c.dir,'in','a'),'dado')
  const files=main(`const s=await f.step('ler',async()=>{const text=await readFile(join("in","a"),"utf8")
await writeFile('out/b',text);return text})
await f.signal('siga')
return f.stop(s)`,"permissions:{read:['in'],write:['out']}","import {readFile,writeFile} from 'node:fs/promises';import {join} from 'node:path'")
  const a=await c.w.code.draft(c.s,files)
  const f=c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,f.id,1,randomUUID())
  await vi.waitFor(()=>expect(c.run().journal?.at(-1)?.kind,JSON.stringify(c.run())).toBe('signal'),{timeout:4000})
  expect(readFileSync(join(c.dir,'out','b'),'utf8')).toBe('dado')
  c.restart()
  c.w.decide(c.s,c.run().id,c.run().revision,'signal',{name:'siga',signal:'siga',value:'ok'})
  await c.wait('completed')
  expect(c.run().journal?.at(-1)?.result).toBe('dado')
})
it('o filho recusa efeitos fora da etapa, herança, rede, IPC forjado e fonte gravável',async()=>{
  const {executeCode}=await import('../src/workflows/code.js')
  const {publicIPv4}=await import('../src/workflows/network.js')
  expect(publicIPv4('127.0.0.1')).toBe(false)
  expect(publicIPv4('169.254.169.254')).toBe(false)
  const replay={start:1,seed:1,past:[]}
  for(const statement of [
    "process.env.CLAUDINEI_SERVICE_TOKEN","process.send({type:'value',result:'ok'})",
    "await fetch('http://localhost/')","f.constructor.constructor('return process')()",
    "f.input.constructor.constructor('return process')()","await readFile('dados/base')",
    "await writeFile('index.ts','mudou')","await f.command('x',{argv:['a'.repeat(100000)]})"
  ])expect(await executeCode(main(statement,'',"import {readFile,writeFile} from 'node:fs/promises'"),{...replay,input:'dado'}),statement).toHaveProperty('issue')
  expect(await executeCode(main('await f.signal("a")'),{...replay,past:[{ok:true,hash:'errado',result:'x'}]})).toMatchObject({issue:{message:'changed'}})
})
it('fonte local com módulo alterado exige nova aprovação e o arquivo original continua em uso',async()=>{
  const c=context()
  const root=join(c.dir,'.claudinei','flows','a')
  mkdirSync(root,{recursive:true})
  writeFileSync(join(root,'index.ts'),main('return f.stop(s)','','import {s} from "./val.ts"')['index.ts'])
  const change=(s:string)=>writeFileSync(join(root,'val.ts'),'export const s="'+s+'"')
  change('antes')
  const a=await c.w.code.sync(c.s,'a')
  change('depois')
  expect(()=>c.w.code.approve(c.s,a.id,a.hash)).toThrow()
  change('antes')
  const f=c.w.code.approve(c.s,a.id,a.hash)
  change('depois')
  const b=await c.w.code.sync(c.s,'a')
  expect(b.hash).not.toBe(a.hash)
  expect(c.w.code.read(c.s,b.id).before?.['val.ts']).toContain('antes')
  c.w.start(c.s,f.id,1,randomUUID())
  await c.wait('completed')
  expect(c.run().journal?.[0].result).toBe('antes')
})
it('um laço infinito e excesso de memória param só o filho e preservam a resposta da sessão',async()=>{
  const c=context()
  for(const body of ['while(true){}','const a=[];while(true)a.push(new Array(10000).fill(1))']){
    const d=await c.w.code.draft(c.s,main(body))
    const f=c.w.code.approve(c.s,d.id,d.hash)
    c.w.start(c.s,f.id,1,randomUUID())
    await c.wait('paused')
    expect(c.run().issue?.message).toMatch(/child|timeout/)
    c.w.decide(c.s,c.run().id,c.run().revision,'cancel')
  }
},16000)

it('pausa durante escrita preserva a pausa e permite confirmar o resultado ao retomar',async()=>{
  const c=context()
  mkdirSync(join(c.dir,'saida'))
  const a=await c.w.code.draft(c.s,main("await f.step('lento',()=>{while(true){}})","permissions:{write:['saida']}"))
  const flow=c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,flow.id,1,randomUUID())
  await vi.waitFor(()=>expect(c.run().journal?.[0].state).toBe('intent'),{timeout:10000})
  c.w.decide(c.s,c.run().id,c.run().revision,'pause')
  await vi.waitFor(()=>expect(c.run().journal?.[0].state).toBe('uncertain'),{timeout:10000})
  expect(c.run().state).toBe('paused')
  c.w.decide(c.s,c.run().id,c.run().revision,'resume')
  await c.wait('uncertain')
  c.w.decide(c.s,c.run().id,c.run().revision,'confirm',{value:'1'})
  await c.wait('completed')
},35000)
it('uma versão não adquire novas permissões alterando metadados derivados',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main("await f.command('cmd',{argv:['false']})"))
  const f=c.w.code.approve(c.s,a.id,a.hash)
  c.db.prepare("UPDATE flow_code_versions SET header=json_set(header,'$.permissions.command',json('true'))").run()
  expect(()=>c.w.start(c.s,f.id,1,randomUUID())).toThrow()
})
it('a interrupção por perda de acesso não entrega ao agente e dados de um esquema incorreto não passam',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main(`await f.agent('revisar',{tab:'${c.tab.tabId}',brief:'ler',
    returns:{type:'object',properties:{itens:{type:'array',items:{type:'string'}}},required:['itens']}})`))
  expect((await c.w.trial(c.s,a.id,a.hash,{revisar:'{"itens":[1]}'})).issue?.message).toBe('invalidResult')
  const f=c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,f.id,1,randomUUID())
  c.revoke()
  await vi.waitFor(()=>expect(c.run().state).toMatch(/paused|failed/),{timeout:10000})
  expect(c.sent).toEqual([])
})
it('sem aprovação de gravação, o filho não cria arquivo e o ensaio não vê pastas reais',async()=>{
  const c=context()
  mkdirSync(join(c.dir,'externo'))
  writeFileSync(join(c.dir,'externo','a'),'local')
  const a=await c.w.code.draft(c.s,main("await f.step('ler',()=>readFile('externo/a'))","permissions:{read:['externo']}","import {readFile} from 'node:fs/promises'"))
  const trial=await c.w.trial(c.s,a.id,a.hash,{})
  expect(trial.issue?.message).toBe('permission')
  expect(JSON.stringify(trial)).not.toContain('local')
  const d=await c.w.code.draft(c.s,main("await f.step('escrever',()=>writeFile('externo/b','x'))","permissions:{read:['externo']}","import {writeFile} from 'node:fs/promises'"))
  const f=c.w.code.approve(c.s,d.id,d.hash)
  c.w.start(c.s,f.id,1,randomUUID())
  await c.wait('paused')
  expect(()=>readFileSync(join(c.dir,'externo','b'))).toThrow()
})

it('o vencimento da pergunta devolve null e every agenda uma vez após salto de tempo',async()=>{
  const c=context()
  const spy=vi.spyOn(Date,'now')
  let wall=Date.now()
  spy.mockImplementation(()=>wall)
  try{
    const d=await c.w.code.draft(c.s,main(`const answer=await f.ask('escolha',{title:'?',choices:['a','b'],timeout:1})
      return f.stop(answer===null?'prazo':'resposta')`,"triggers:[every('1 day')]"))
    c.w.code.approve(c.s,d.id,d.hash)
    wall+=3*86400000
    c.w.tick()
    expect(c.w.list(c.s).runs).toHaveLength(1)
    // A duração da pergunta usa o monotônico, independente da hora da agenda.
    await vi.waitFor(()=>{c.w.tick();expect(c.run().state).toBe('completed')},{timeout:4000})
    expect(c.run().journal?.at(-1)?.result).toBe('prazo')
    expect(c.w.list(c.s).flows[0].nextAt).toBe(wall+86400000)
  }finally{spy.mockRestore()}
})
it('um laço reaproveita os cálculos em ordem e um fluxo não pode chamar a si próprio',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main(`for(let i=0;i<3;i++)await f.step('n'+i,()=>i)
    return f.stop('ok')`))
  c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,a.id,1,randomUUID())
  await c.wait('completed')
  expect(c.run().journal?.map(x=>x.result)).toEqual(['0','1','2','ok'])
  const b=await c.w.code.draft(c.s,main("await f.invoke('voltar','"+a.id+"')"),a.id,a.hash)
  c.w.code.approve(c.s,b.id,b.hash)
  c.w.start(c.s,b.id,2,randomUUID())
  await c.wait('paused')
  expect(c.run().issue?.message).toBe('changed')
  expect(c.w.list(c.s).runs).toHaveLength(2)
})

it('aceita só um objeto inequívoco, preserva chaves em textos e não pede resumo',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main("const r=await f.agent('a',{tab:'"+c.tab.tabId+"',brief:'ler',returns:{ok:'boolean',n:'string'}});return f.stop(r.n)"))
  c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,a.id,1,randomUUID())
  await vi.waitFor(()=>expect(c.sent).toHaveLength(1),{timeout:10000})
  const id=c.run().task!
  const json='{"ok":true,"n":"{x}"}'
  expect(c.w.structured(id)).toBe(true)
  expect(c.w.structured(id+1)).toBe(false)
  const wrapped='Resposta\n~~~json\n'+json+'\n~~~\nResumo.'
  c.tasks.setResult(id,'completed',wrapped.replaceAll('~~~',String.fromCharCode(96).repeat(3)),2)
  await c.wait('completed')
  expect(c.run().journal?.map(x=>x.result)).toEqual([json,'{x}'])
  const trial=await c.w.trial(c.s,a.id,a.hash,{a:'antes '+json+' depois'})
  expect(trial.issue).toBeUndefined()
  for(const v of [json+json,json+' {}','['+json+']'])
    expect((await c.w.trial(c.s,a.id,a.hash,{a:v})).issue?.message).toBe('invalidResult')
})

it('passa texto uma única vez ao agente',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main("await f.agent('a',{tab:'"+c.tab.tabId+"',brief:'ler',data:'um\\ndois'})"))
  c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,a.id,1,randomUUID())
  await vi.waitFor(()=>expect(c.sent[0]).toContain('\n"um\\ndois"\n'),{timeout:10000})
})

it('falha HTTPS e exceção em passo chegam ao catch e ao diário sem repetir a leitura',async()=>{
  const c=context()
  const url='https://127.0.0.1/'
  const a=await c.w.code.draft(c.s,main("let msg='';try{await f.get('ver','"+url+"')}catch(e){msg+=e.step}\ntry{await f.step('ler',()=>{throw Error('quebrou')})}catch(e){msg+=' '+e.step+' '+e.line+' '+e.message}\nreturn f.stop(msg)","permissions:{network:['"+url+"']}"))
  c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,a.id,1,randomUUID())
  await c.wait('completed')
  expect(c.run().journal?.map(j=>j.error)).toEqual(['network','quebrou',undefined])
  expect(c.run().journal?.at(-1)?.result).toContain('ver ler 5 quebrou')
},13000)
it('descarta somente o rascunho conferido, libera vaga de proposta e preserva a versão publicada',async()=>{
  const c=context()
  const files=main("return f.stop('ok')")
  const a=await c.w.code.draft(c.s,files)
  const f=c.w.code.approve(c.s,a.id,a.hash)
  const b=await c.w.code.draft(c.s,main(''),a.id,a.hash)
  expect(()=>c.w.code.discard(c.s,a.id,a.hash)).toThrow()
  c.w.code.discard(c.s,a.id,b.hash)
  expect(c.w.code.read(c.s,a.id).files).toEqual(files)
  c.w.code.archive(c.s,f.id,f.revision)
  expect(c.w.list(c.s).flows).toEqual([])
  expect(()=>c.w.start(c.s,f.id,f.revision,randomUUID())).toThrow()
  const prop=await c.w.code.propose(c.s.project,c.tab.tabId,files,()=>true)
  for(let i=0;i<99;i++)c.db.prepare('INSERT INTO flow_code_drafts SELECT ?,owner,project,tabId,origin,files,review,published FROM flow_code_drafts WHERE id=?').run(randomUUID(),prop.id)
  await expect(c.w.code.propose(c.s.project,c.tab.tabId,files,()=>true)).rejects.toThrow('draftLimit')
  c.w.code.discard(c.s,prop.id,prop.hash)
  await expect(c.w.code.propose(c.s.project,c.tab.tabId,files,()=>true)).resolves.toHaveProperty('id')
})

it('ignora texto e comentário antes do cabeçalho, recusa invisíveis e importação dinâmica comentada',async()=>{
  const intro="// export default flow(\nconst s='export default flow('"
  expect((await checkCode(main('','',intro))).header?.name).toBe('exemplo')
  for(const ch of ['\u202e','\u200b','\u2066','\u200d']){
    expect((await checkCode(main('// '+ch))).issue?.message).toBe('invisible')
    expect((await checkCode(main("const s='"+ch+"'"))).issue).toBeUndefined()
  }
  expect((await checkCode(main("await import/**/('x')"))).issue).toBeDefined()
})
it('impõe cota de arquivos e de bytes dentro da etapa com escrita',async()=>{
  const c=context()
  mkdirSync(join(c.dir,'cofre'))
  const a=await c.w.code.draft(c.s,main("const n=await f.step('gravar',async()=>{let i=0;for(;i<20;i++){try{await writeFile('cofre/f'+i,'x')}catch{break}}return i});return f.stop(String(n))","permissions:{write:['cofre']}","import {writeFile} from 'node:fs/promises'"))
  c.w.code.approve(c.s,a.id,a.hash)
  c.w.start(c.s,a.id,1,randomUUID())
  await c.wait('completed')
  expect(c.run().journal?.at(-1)?.result).toBe('16')
})

it('pode repetir uma leitura que falhou sem refazer um comando anterior',async()=>{
  const c=context()
  const a=await c.w.code.draft(c.s,main("await f.command('inicio',{argv:['printf','ok']});await f.get('ler','https://127.0.0.1/')","permissions:{command:true,network:['https://127.0.0.1/']}"))
  c.w.code.approve(c.s,a.id,a.hash)
  const id=randomUUID()
  c.w.start(c.s,a.id,1,id)
  await c.wait('paused')
  const r=c.w.board.page(c.s).runs![0]
  expect(r.retryStep).toBe('ler')
  expect(()=>c.w.decide(c.s,id,r.revision,'retry',{name:'inicio'})).toThrow()
  c.w.decide(c.s,id,r.revision,'retry',{name:'ler'})
  await c.wait('paused')
  expect(c.run().journal?.map(j=>j.attempt)).toEqual([1,2])
})

it('exibe mensagens do ensaio e do corpo e da função sem duplicar no replay',async()=>{
  const c=context()
  const d=await c.w.code.draft(c.s,main("console.log('antes');await f.step('ver',()=>{console.log('dentro');return 1});console.log('depois')"))
  const expected=['antes','dentro','depois']
  expect((await c.w.trial(c.s,d.id,d.hash,{})).logs).toEqual(expected)
  c.w.code.approve(c.s,d.id,d.hash)
  c.w.start(c.s,d.id,1,randomUUID())
  await c.wait('completed')
  expect(c.run().logs).toEqual(expected)
})

it('lê o cabeçalho depois de regex com aspas, classe, barra escapada ou cabeçalho falso',async()=>{
  for(const intro of [`const r=/["']/`, String.raw`const r=/[/"']\//g`,String.raw`const r=/export default flow( ["'] )/`,"const n=10/2/5"]){
    expect((await checkCode(main('','',intro))).header?.name,intro).toBe('exemplo')
  }
})
it('desfaz o arquivo pela revisão correta com acesso e mantém desligada',async()=>{
  const c=context(),a=await c.w.code.draft(c.s,main(''))
  const f=c.w.code.approve(c.s,a.id,a.hash)
  c.w.code.archive(c.s,f.id,f.revision)
  expect(()=>c.w.code.restore({...c.s,owner:2},f.id,f.revision+1)).toThrow()
  expect(()=>c.w.code.restore(c.s,f.id,f.revision)).toThrow()
  c.w.code.restore(c.s,f.id,f.revision+1)
  expect(c.w.list(c.s).flows[0]).toMatchObject({id:f.id,enabled:false})
  expect(()=>c.w.code.restore(c.s,f.id,f.revision+1)).toThrow()
})

it('programa que só espera filhos em paralelo solta a fila e recupera a vaga',async()=>{
 const c=context()
 const child=c.w.save(c.s,{name:'filho',budget:100,cron:'',concurrency:2,steps:[{kind:'approval',text:'ok',success:0,failure:0}]})
 const d=await c.w.code.draft(c.s,main(`await f.parallel('par',[{kind:'invoke',name:'a',flowId:'${child.id}'},{kind:'invoke',name:'b',flowId:'${child.id}'}]);await f.stop('fim')`,"queue:{name:'pool',limit:1}"))
 const f=c.w.code.approve(c.s,d.id,d.hash)
 const r=c.w.start(c.s,f.id,f.revision,randomUUID())
 await vi.waitFor(()=>{c.w.tick();expect(c.w.list(c.s).runs.filter(x=>x.parent===r.id&&x.state==='approval')).toHaveLength(2)},{timeout:3000})
 expect(c.db.prepare("SELECT pool FROM flow_runs WHERE id=?").pluck().get(r.id)).toBeNull()
 for(const child of c.w.list(c.s).runs.filter(x=>x.parent===r.id))c.w.decide(c.s,child.id,child.revision,'approve')
 await vi.waitFor(()=>{c.w.tick();expect(c.w.list(c.s).runs.find(x=>x.id===r.id)?.state).toBe('completed')},{timeout:3000})
})
