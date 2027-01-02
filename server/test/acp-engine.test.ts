import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { getEngine, type AgentEvent, type EngineSession } from '../src/engine/index.js'

const fake = fileURLToPath(new URL('fake-acp.mjs', import.meta.url))
function fixture(id='copilot') {
  const engine=getEngine(id)
  const dir=mkdtempSync(join(tmpdir(),'acp-'))
  vi.stubEnv('CLAUDINEI_DB',join(dir,'test.db'))
  onTestFinished(()=>{vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true})})
  const launch=(resumeSessionId?:string,mode='normal')=>{
    const s=engine.createSession({projectPath:dir,bin:process.execPath,extraArgsOverride:[fake,mode,id],resumeSessionId})
    const events:AgentEvent[]=[]
    s.on('event',e=>events.push(e))
    onTestFinished(()=>s.stop())
    s.start()
    return {s,events}
  }
  return {engine,dir,launch}
}
const finished=(s:EngineSession)=>vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
describe('ACP por stdio',()=>{
  it.each(['copilot','kiro','antigravity','muse','fx','grok','cursor','gemini','qwen','cline','goose','vibe'])('%s inicia, recebe partes na própria aba e retoma sem duplicar',async id=>{
    const {engine,dir,launch}=fixture(id)
    const {s,events}=launch()
    s.send('olá 👋')
    expect(()=>s.send('dupla')).toThrow()
    await finished(s)
    expect(events.filter(e=>e.kind==='stream').map(e=>e.text)).toEqual(['nova ','local olá 👋'])
    expect(events.at(-1)).toMatchObject({kind:'result',resultText:'nova local olá 👋',isError:false})
    const sid=s.sessionId!
    expect(sid).toMatch(/^[a-zA-Z0-9_-]+$/)
    await s.stop()
    const next=launch(sid)
    await vi.waitFor(()=>expect(next.s.status).toBe('idle'))
    await next.s.setModel('super')
    next.s.send('dois')
    await finished(next.s)
    expect(next.events.at(-1)).toMatchObject({resultText:'retomada super dois'})
    expect(next.s.sessionId).toBe(sid)
    expect(await engine.readHistory(dir,sid)).toHaveLength(4)
    expect(await engine.readHistory(dir+'x',sid)).toHaveLength(0)
    expect(JSON.stringify(await engine.readHistory(dir,sid))).not.toContain('replay')
  })
  it('não troca uma retomada impossível por conversa nova',async()=>{
    const {launch}=fixture()
    const {s}=launch()
    await vi.waitFor(()=>expect(s.status).toBe('idle'))
    await s.stop()
    const next=launch(s.sessionId,'new-only')
    await vi.waitFor(()=>expect(next.s.status).toBe('dead'))
    expect(next.s.lastStderr).toMatch(/retomar/)
  })
  it.each(['auth','future'])('falha fechada e sem expor a resposta da CLI (%s)',async mode=>{
    const {s,events}=fixture().launch(undefined,mode)
    s.send('olá')
    await vi.waitFor(()=>expect(s.status).toBe('dead'))
    expect(s.lastStderr).toBeTruthy()
    expect(JSON.stringify(events)+s.lastStderr).not.toContain('SEGREDO_SINTETICO')
  })
  it('pede permissão mesmo no padrão do servidor, recusa, permite uma vez e cancela',async()=>{
    const {s,events}=fixture().launch()
    for (const choice of ['deny','once','cancel'] as const) {
      s.send('licença')
      await vi.waitFor(()=>expect(s.pendingPermissions).toHaveLength(1))
      const card=s.pendingPermissions![0]
      expect(card.input).toEqual({path:'teste'})
      if(choice==='cancel'){
        await s.interrupt()
        await vi.waitFor(()=>expect(s.status).toBe('idle'))
      } else {
        s.answerPermission!(card.requestId,choice)
        await finished(s)
        expect(events.at(-1)).toMatchObject({resultText:choice==='once'?'sim':'não'})
      }
      expect(s.pendingPermissions).toHaveLength(0)
    }
  })
  it('consolida pensamento, ferramenta e resultado, sem repetir deltas no histórico',async()=>{
    const {engine,dir,launch}=fixture()
    const {s,events}=launch()
    s.send('ferramenta')
    await finished(s)
    expect(events).toContainEqual(expect.objectContaining({kind:'context',contextTokens:40,contextWindow:8000}))
    const log=await engine.readHistory(dir,s.sessionId!)
    expect(log.map(e=>e.kind==='user'||e.kind==='assistant'?e.message.content[0]:null)).toMatchObject([
      {type:'text'},{type:'thinking'},{type:'tool_use',id:'t'},{type:'tool_result',tool_use_id:'t',content:'ok'},{type:'text',text:'feito'}
    ])
  })
})

import { localProviders } from '../src/engine/acp/catalog.js'
import { createProjectsService } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { openDb } from '../src/db.js'
import { writeFileSync } from 'node:fs'
it('configuração local não substitui o catálogo nativo e não executa uma linha de shell',()=>{
  const custom={id:'acp-local',label:'Local',command:'/bin/agente',args:['literal $teste']}
  expect(localProviders(JSON.stringify([custom]))[0]).toMatchObject(custom)
  for(const bad of [{id:'claude'},{command:'relativo'},{args:'cmd'},{env:{}}])
    expect(()=>localProviders(JSON.stringify([{...custom,...bad}]))).toThrow()
  expect(()=>localProviders(JSON.stringify([custom,custom]))).toThrow()
})
it('o manager anuncia o modelo e o modo reais, troca o modelo e continua apenas a própria conversa',async()=>{
  const {dir,engine}=fixture()
  const path=join(dir,'copilot')
  writeFileSync(path,'#!/bin/sh\nexec "'+process.execPath+'" "'+fake+'"\n',{mode:0o700})
  vi.stubEnv('CLAUDINEI_COPILOT_BIN',path)
  const db=openDb(':memory:')
  const project=createProjectsService(db).create({name:'Teste',path:dir,engines:['copilot']})
  const manager=createSessionManager({db,broadcast:()=>{}})
  onTestFinished(async()=>{await manager.stopAll();db.close()})
  const first=manager.start(project,{engine:'copilot'})
  const status=()=>manager.list().find(r=>r.localId===first.localId)!
  await vi.waitFor(()=>expect(status().status).toBe('idle'))
  expect(status()).toMatchObject({permissionMode:'default',acpModels:['local','super'],model:'local'})
  await manager.setSessionOptions(first.localId,{model:'super'})
  expect(status().model).toBe('super')
  await expect(manager.setSessionOptions(first.localId,{model:'inventado'})).rejects.toThrow()
  manager.send(first.localId,'minha mensagem')
  await vi.waitFor(()=>expect(status().status).toBe('needs_attention'))
  const native=status().engineSessionId!
  await manager.stop(first.localId)
  const second=manager.start(project,{engine:'copilot',continueLatest:true})
  expect(second.engineSessionId).toBe(native)
  await vi.waitFor(()=>expect(manager.list().find(r=>r.localId===second.localId)?.status).toBe('idle'))
  expect(await engine.readHistory(dir,native)).toHaveLength(2)
})

it('retoma sem replay quando o agente só anuncia session/resume',async()=>{
  const {launch}=fixture()
  const {s}=launch()
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
  await s.stop()
  const next=launch(s.sessionId,'resume-only')
  next.s.send('mais')
  await finished(next.s)
  expect(next.events.at(-1)).toMatchObject({resultText:'retomada local mais'})
})
it('não dá um pedido como recusado nem aceito se a CLI saiu depois da escrita',async()=>{
  const {s,events}=fixture().launch()
  const onWritten=vi.fn(),onAccepted=vi.fn(),onRejected=vi.fn()
  s.send('sair',{onWritten,onAccepted,onRejected})
  await vi.waitFor(()=>expect(s.status).toBe('dead'))
  expect(onWritten).toHaveBeenCalledOnce()
  expect(onAccepted).not.toHaveBeenCalled()
  expect(onRejected).not.toHaveBeenCalled()
  expect(events.filter(e=>e.kind==='result')).toHaveLength(1)
  expect(events.at(-1)).toMatchObject({isError:true})
})
it('recusa uma autorização persistente sem reter cartão, nunca abre fs/terminal em nome do agente',async()=>{
  const {s,events}=fixture().launch()
  s.send('sem opção única')
  await finished(s)
  expect(s.pendingPermissions).toHaveLength(0)
  expect(events.at(-1)).toMatchObject({resultText:'cancelled'})
})

it('não repassa segredos do serviço e usa as bibliotecas originais do sistema',async()=>{
  const {launch}=fixture()
  vi.stubEnv('CLAUDINEI_PRIVATE','sintético')
  vi.stubEnv('OP_SERVICE_ACCOUNT_TOKEN','sintético')
  vi.stubEnv('OTHER_SECRET','sintético')
  vi.stubEnv('LD_LIBRARY_PATH','/portatil')
  vi.stubEnv('CLAUDINEI_ORIG_LD_LIBRARY_PATH','/original')
  const {s}=launch(undefined,'ambiente')
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
})

it('oferece também a seleção de modelo do ACP anterior a configOptions',async()=>{
  const {s,events}=fixture().launch(undefined,'models')
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
  expect(s.acpModels).toEqual(['local','super'])
  await s.setModel('super')
  s.send('teste')
  await finished(s)
  expect(events.at(-1)).toMatchObject({resultText:'nova super teste'})
})

it('recusa homônimo de copilot e versão ilegível antes de abrir conversa',async()=>{
  for(const mode of ['homonym','bad-version']){
    const {s}=fixture().launch(undefined,mode)
    await vi.waitFor(()=>expect(s.status).toBe('dead'))
    expect(s.lastStderr).toMatch(/identidade/)
  }
})
it('Pi não permite iniciar nem com caminho configurado',()=>{
  vi.stubEnv('CLAUDINEI_PI_BIN',process.execPath)
  try {expect(getEngine("pi").bin()).toBe("");expect(()=>getEngine("pi").createSession({projectPath:"."})).toThrow(/Pi/)} finally {vi.unstubAllEnvs()}
})
it('formulário estruturado conserva tipos e omite resposta opcional',async()=>{
  const {s,events}=fixture().launch()
  s.send('form')
  await vi.waitFor(()=>expect(s.pendingQuestion?.questions).toHaveLength(6))
  const answers=['Azul','A, B','37','sim','texto','']
  const map=Object.fromEntries(s.pendingQuestion!.questions.map((q,i)=>[q.question,answers[i]]))
  const tool=s.pendingQuestion!.toolUseId, receipts:unknown[]=[]
  s.on("questionWrite",(id,ok)=>receipts.push([id,ok]))
  s.answerQuestion!(map)
  await finished(s)
  expect(JSON.parse((events.at(-1) as any).resultText)).toEqual({action:'accept',content:{cor:'blue',lista:['A','B'],n:37,ok:true,nota:'texto'}})
  expect(receipts).toEqual([[tool,true]])
})
it('custo acumulado vira diferença e a ausência fica desconhecida',async()=>{
  const {s,events}=fixture().launch()
  for (const t of ['1','3','nada']){
    s.send(t);await finished(s)
    expect(events.at(-1)).toMatchObject(t==='nada'?{costUnknown:true}:{reported:{source:'engine',unit:'EUR',value:t==='1'?1:2}})
  }
})
it('altera esforço anunciado e volta ao valor inicial após descanso',async()=>{
  const {s}=fixture().launch(undefined,'options')
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
  await s.setEffort('high')
  await s.rest!()
  expect(s.resting).toBe(true)
  await s.setEffort('auto')
  expect(s.resting).toBe(false)
  await expect(s.setEffort('inexistente')).rejects.toThrow()
})

it('não avança o turno com formulário incompatível nem abre URL sozinho',async()=>{
  const {form}=await import('../src/engine/acp/form.js')
  expect(()=>form({mode:'url',url:'javascript:alert(1)'})).toThrow()
  expect(()=>form({mode:'form',requestedSchema:{type:'object',properties:{x:{type:'object'}}}})).toThrow()
  expect(form({mode:'url',url:'https://example.org/'}).pending.url).toBe('https://example.org/')
})
it('imagem só do diretório de anexos, sem seguir links',async()=>{
  const {promptBlocks}=await import('../src/engine/acp/prompt.js')
  const {symlinkSync}=await import('node:fs')
  const {dir}=fixture()
  const a=join(dir,'20261219-123456-abcd-a.png'),b=a.replace('a.png','b.png')
  writeFileSync(a,'abc');symlinkSync(a,b)
  expect(promptBlocks(a)).toHaveLength(1)
  expect(promptBlocks(b,dir)).toHaveLength(1)
  expect(promptBlocks(a,dir)[1]).toEqual({type:'image',mimeType:'image/png',data:'YWJj'})
})
it('terminal sem aprovação não roda, negação não libera e aprovação vale só para aquela criação',async()=>{
  const {dir,launch}=fixture()
  const {existsSync,readFileSync}=await import('node:fs')
  const {s,events}=launch()
  for(const decision of ['deny','once','deny'] as const){
    s.send('terminal')
    await vi.waitFor(()=>expect(s.pendingPermissions).toHaveLength(1))
    const card=s.pendingPermissions![0]
    expect(card.input).toHaveProperty('args')
    expect(existsSync(join(dir,'rodou'))).toBe(false)
    s.answerPermission!(card.requestId,decision)
    await finished(s)
    if(decision==='once'){
      expect(readFileSync(join(dir,'rodou'),'utf8')).toBe('ok')
      rmSync(join(dir,'rodou'))
      expect(events.at(-1)).toMatchObject({resultText:'fim'})
    }else expect(events.at(-1)).toMatchObject({resultText:'negado'})
  }
})

it('limita saída em bytes UTF-8, isola dono e bloqueia symlink para fora',async()=>{
  const {command,Terminals}=await import('../src/engine/acp/terminal.js')
  const {dir}=fixture()
  const {symlinkSync}=await import('node:fs')
  symlinkSync(tmpdir(),join(dir,'fora'))
  const p={sessionId:'um',command:process.execPath,args:['-e',"process.stdout.write('abc🌎!')"],outputByteLimit:4}
  expect(()=>command(dir,{...p,cwd:'fora'})).toThrow()
  const t=new Terminals()
  try{
    const args={sessionId:p.sessionId,...t.create(command(dir,p),dir)}
    await expect(t.handle('terminal/wait_for_exit',args)).resolves.toEqual({exitCode:0})
    await expect(t.handle('terminal/output',{...args,sessionId:'outra'})).rejects.toThrow()
    await expect(t.handle('terminal/output',args)).resolves.toMatchObject({output:'!',truncated:true})
    await t.handle('terminal/release',args)
    await expect(t.handle('terminal/output',args)).rejects.toThrow()
  }finally{t.clear()}
})

it('lista somente a pasta pedida e aceita a resposta de outro RPC durante a conversa',async()=>{
  const {s,events}=fixture().launch(undefined,'concurrent')
  s.send('esperar lista')
  await vi.waitFor(()=>expect(events.some(e=>e.kind==='stream')).toBe(true))
  const list=await s.listSessions!()
  expect(list.sessions).toEqual([{id:s.sessionId,title:'Aqui'}])
  await finished(s)
  expect(events.at(-1)).toMatchObject({kind:'result',resultText:'antes depois'})
})
it('aceita a opção de sessão do agente e mantém o plano e o filho separados da resposta',async()=>{
  const {s,events}=fixture().launch()
  s.send('filho')
  await vi.waitFor(()=>expect(s.subagentProgress).toHaveLength(1))
  expect(s.subagentProgress![0].toolCount).toBe(1)
  const card=s.pendingPermissions![0]
  expect(card.sessionOnly).toBe(true)
  expect(()=>s.answerPermission!(card.requestId,'always')).toThrow()
  s.answerPermission!(card.requestId,'session')
  await finished(s)
  expect(s.subagentProgress).toHaveLength(0)
  expect(JSON.stringify(events)).toContain('TodoWrite')
  expect(events.at(-1)).toMatchObject({resultText:'allow_session'})
})
it('encerra o agente que ignora o cancelamento sem reenviar',async()=>{
  const {s,events}=fixture().launch(undefined,'travado')
  s.send('licença')
  await vi.waitFor(()=>expect(s.pendingPermissions).toHaveLength(1))
  await s.interrupt()
  await vi.waitFor(()=>expect(s.status).toBe('dead'),{timeout:7000})
  expect(s.pendingPermissions).toHaveLength(0)
  expect(events.filter(e=>e.kind==='result')).toHaveLength(1)
})
it('rejeita quadro maior que o teto antes de expor o conteúdo',async()=>{
  const {s,events}=fixture().launch()
  s.send('excesso')
  await vi.waitFor(()=>expect(s.status).toBe('dead'),{timeout:4000})
  expect(events.some(e=>e.kind==='stream')).toBe(false)
})

it.each([['new-only',false],['resume-only',true],['normal',true]] as const)('só anuncia repouso quando pode retomar · %s',async(mode,resume)=>{
  const {s}=fixture().launch(undefined,mode)
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
  expect(s.acpOptions).toMatchObject({resume})
  if(resume)await s.rest!()
  else await expect(s.rest!()).rejects.toThrow()
})

it('saída natural e release deixam o servidor vivo até fechar a sessão',async()=>{
  const {dir}=fixture()
  const {command,Terminals}=await import('../src/engine/acp/terminal.js')
  const t=new Terminals()
  const args={sessionId:'s',...t.create(command(dir,{sessionId:'s',command:'/bin/sh',args:['-c','sleep 20 & echo $!']}),dir)}
  try {
    expect(await t.handle('terminal/wait_for_exit',args)).toEqual({exitCode:0})
    const pid=Number(t.read(args.terminalId))
    expect(pid).toBeGreaterThan(1)
    await t.handle('terminal/release',args)
    const {readFileSync}=await import('node:fs')
    const running=()=>{try{return !readFileSync('/proc/'+pid+'/stat','utf8').includes(') Z ')}catch{return false}}
    expect(running()).toBe(true)
    t.clear()
    await vi.waitFor(()=>expect(running()).toBe(false))
  }finally{t.clear()}
})

it('ACP ignora aviso fora do protocolo e isola a exceção de incoming',async()=>{
  const {dir}=fixture()
  const {AcpRpc}=await import('../src/engine/acp/rpc.js')
  const failed=vi.fn()
  const rpc=new AcpRpc({id:'x'} as any,{projectPath:dir,binOverride:process.execPath,extraArgsOverride:['-e',`
    process.stdin.once('data',()=>{
      console.log('Aviso de atualização')
      console.log(JSON.stringify({jsonrpc:'2.0',method:'update'}))
      console.log(JSON.stringify({jsonrpc:'2.0',id:1,result:'ok'}))
    })`]} as any,()=>{throw Error('local')},failed)
  try{
    expect(await rpc.request('initialize',{})).toBe('ok')
    expect(failed).not.toHaveBeenCalled()
    expect(rpc.diagnostics).toEqual({ignored:1,handlerErrors:1})
  }finally{await rpc.stop()}
})

it('preserva a lista quando uma opção contém vírgula e espaço',async()=>{
  const {form}=await import('../src/engine/acp/form.js')
  const options=['São Paulo, SP','Rio']
  const f=form({requestedSchema:{type:'object',properties:{city:{type:'array',items:{type:'string',enum:options}}}}})
  expect(f.answer({city:options.join(', ')},[options]).content.city).toEqual(options)
})

it('ACP separa uma linha interrompida da próxima mensagem completa',async()=>{
  const {record,readPage}=await import('../src/engine/acp/history.js')
  const {appendFileSync}=await import('node:fs')
  const file=join(fixture().dir,'acp.jsonl')
  const add=(text:string)=>record(file,{kind:'user',message:{role:'user',content:[{type:'text',text}]},raw:{}})
  add('antes')
  appendFileSync(file,'{"kind":"assistant","mess')
  add('depois')
  add('seguinte')
  const page=await readPage(file,{minItems:10})
  expect(page.events.map((e:any)=>e.message.content[0].text)).toEqual(['antes','depois','seguinte'])
})

it.each(['exit','stop'])('ACP encerra no %s mesmo com canais herdados pelo neto',async mode=>{
  const dir=fixture().dir
  const {AcpSession}=await import('../src/engine/acp/session.js')
  const {existsSync,readFileSync}=await import('node:fs')
  const script=`
    const rl=require('node:readline').createInterface({input:process.stdin})
    rl.on('line',line=>{
      const {method,id}=JSON.parse(line)
      if(method==='session/prompt'){
        const p=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},4500)'],{stdio:['ignore','inherit','inherit']})
        p.unref()
        require('node:fs').writeFileSync('pid',String(p.pid))
        if('${mode}'==='exit')process.exit(0)
        return
      }
      const result=method==='initialize'?{protocolVersion:1,agentCapabilities:{},agentInfo:{name:'teste',version:'1.0.0'}}:{sessionId:'abc'}
      console.log(JSON.stringify({jsonrpc:'2.0',result,id}))
    })`
  const s=new AcpSession({id:'acp-test',command:process.execPath,args:['-e',script],icon:'A',label:'A'},{projectPath:dir,bin:process.execPath})
  try{
    s.start()
    s.send('teste')
    const marker=join(dir,'pid')
    await vi.waitFor(()=>expect(existsSync(marker)).toBe(true),{timeout:3000})
    const pid=Number(readFileSync(marker,'utf8'))
    try{
      let closed=false
      if(mode==='stop')void s.stop().then(()=>{closed=true})
      await vi.waitFor(()=>expect(mode==='stop'?closed:s.status==='dead').toBe(true),{timeout:1600})
    }finally{try{process.kill(pid,'SIGTERM')}catch{}}
  }finally{await s.stop()}
})
