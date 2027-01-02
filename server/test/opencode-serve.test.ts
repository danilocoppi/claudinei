import {it,expect,vi,afterEach} from 'vitest'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,existsSync} from 'node:fs'
import {hermesConfigEnv} from '../src/engine/opencode/opencode-args.js'
import {parseExport,openCodeEngine} from '../src/engine/opencode/opencode-engine.js'
import {readMarker} from '../src/local-servers/proc.js'
afterEach(()=>{vi.unstubAllEnvs()})
it('preserva JSONC, URLs e outros MCPs ao passar a identidade da aba',()=>{
  vi.stubEnv('OPENCODE_CONFIG_CONTENT','{ // configuração\n"model":"a/b", "mcp":{"outro":{"url":"http://a/{env:PORT}",},},}')
  const env=hermesConfigEnv({command:'node',args:[],projectId:1,apiUrl:'local',tabId:'A'})
  expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toMatchObject({model:'a/b',mcp:{outro:{url:'http://a/{env:PORT}'},hermes:{environment:{CLAUDINEI_TAB_ID:'A'}}}})
})
it('OpenCode 2 instalado não abre o banco nem mesmo para listar modelos ou exportar',async()=>{
  const root=mkdtempSync(join(tmpdir(),'oc2-'))
  mkdirSync(join(root,'bin'))
  const bin=join(root,'bin','opencode')
  writeFileSync(bin,'#!/bin/sh\ntouch '+root+'/opened\n',{mode:0o700})
  writeFileSync(join(root,'package.json'),JSON.stringify({name:'opencode-ai',version:'2.0.0-beta'}))
  vi.stubEnv('CLAUDINEI_OPENCODE_BIN',bin)
  openCodeEngine.capabilities()
  await openCodeEngine.readHistory(root,'ses_a')
  expect(existsSync(join(root,'opened'))).toBe(false)
  expect(()=>openCodeEngine.terminalCommand({projectPath:root})).toThrow(/converte/)
})
it('o servidor interno não é um servidor do projeto nem por pasta',()=>{
  const root=mkdtempSync(join(tmpdir(),'oc-proc-'))
  mkdirSync(join(root,'12'))
  writeFileSync(join(root,'12/environ'),'CLAUDINEI_TERMINAL=a:1:opencode\0CLAUDINEI_OC_OWNER=abc\0')
  writeFileSync(join(root,'12/cmdline'),['opencode','serve','--hostname','127.0.0.1','--port','0',''].join(String.fromCharCode(0)))
  expect(readMarker(root,12)).toBe('')
})
it('histórico preserva raciocínio, esconde instruções sintéticas e mostra erro no mesmo cartão',()=>{
 const ev=parseExport(JSON.stringify({messages:[{role:'user',parts:[{type:'text',synthetic:true,text:'interno'}]},
 {role:'assistant',parts:[{type:'reasoning',text:'plano'},{type:'tool',tool:'edit',callID:'x',state:{status:'error',input:{filePath:'a',oldString:'b',newString:'c'},error:'negado'}},{type:'tool',callID:'y',tool:'bash',state:{status:'running'}}]}]}))
 expect(ev.map((e:any)=>e.message.content[0])).toMatchObject([{type:'thinking',thinking:'plano'},{name:'Edit',input:{file_path:'a',old_string:'b',new_string:'c'}},{is_error:true,content:'negado'},{name:'Bash'}])
})

import {events,reapOpenCode} from '../src/engine/opencode/serve.js'
import {markerInstance} from '../src/local-servers/marker.js'
it('SSE preserva UTF-8 em todos os cortes, ignora null, consome linha final e recusa excesso',async()=>{
 const event={type:'message',properties:{s:'ação 🎯'}}
 const data=Buffer.from('data: null\r\n\r\ndata: '+JSON.stringify(event))
 async function collect(n:number,limit?:number){
   const out=[]
   for await(const e of events((async function*(){yield data.subarray(0,n);yield data.subarray(n)})(),limit))out.push(e)
   return out
 }
 for(let n=0;n<=data.length;n++)expect(await collect(n)).toEqual([event])
 await expect(collect(1,16)).rejects.toThrow()
})
it('limpeza exige dono morto, instância e comando exatos',()=>{
 const root=mkdtempSync(join(tmpdir(),'oc-proc-'))
 for(const pid of [11,12,13,14,15]){
   const path=join(root,String(pid));mkdirSync(path)
   writeFileSync(join(path,'stat'),[pid,'(oc)','S',1,pid,...Array(16).fill(0),50].join(' '))
   writeFileSync(join(path,'environ'),pid===11?'':('CLAUDINEI_OC_OWNER='+(pid===12?'000000000000':markerInstance())+':11:'+(pid===13?50:51)+':'+'a'.repeat(32)))
   writeFileSync(join(path,'cmdline'),['opencode',pid===14?'run':'serve','--hostname','127.0.0.1','--port','0',''].join('\0'))
 }
 const killed:number[]=[]
 reapOpenCode(root,pid=>!!killed.push(pid))
 expect(killed).toEqual([15])
})

import {OpenCodeSession} from '../src/engine/opencode/opencode-session.js'
import {onTestFinished} from 'vitest'
const make=()=>{
 const s=new OpenCodeSession({projectPath:tmpdir(),binOverride:process.execPath,extraArgsOverride:[join(import.meta.dirname,'fake-opencode.mjs')]})
 const ev:any[]=[]
 s.on('event',e=>ev.push(e))
 onTestFinished(()=>s.stop())
 s.start()
 return {s,ev}
}
it('reconecta, recupera a pergunta e o resultado, sem repetir a mensagem ou dobrar tokens',async()=>{
 const {s,ev}=make()
 s.send('reconnect')
 await expect.poll(()=>s.pendingQuestion?.questions[0].question,{timeout:3000}).toBe('Cor?')
 s.answerQuestion({'Cor?':'azul'})
 await expect.poll(()=>s.status).toBe('needs_attention')
 expect(ev.filter(e=>e.kind==='result')).toMatchObject([{tokens:{total:5}}])
 expect(ev.filter(e=>e.kind==='assistant')).toHaveLength(1)
})
it('sem prompt no argv, mesmo processo, troca e reset, dorme e retoma por ID',async()=>{
 const {s,ev}=make()
 const send=async()=>{
   ev.length=0;s.send('- ação __args__')
   await expect.poll(()=>s.status).toBe('needs_attention')
   s.markRead()
   return JSON.parse(ev.find(e=>e.kind==='assistant').message.content[0].text)
 }
 const a=await send()
 expect(a.argv.join(' ')).not.toContain('ação')
 expect(a.title).toBe('- ação __args__')
 await s.setModel('fake/beta');await s.setEffort('high')
 expect(await send()).toMatchObject({pid:a.pid,model:{modelID:'beta'},variant:'high'})
 await s.setModel('');await s.setEffort('')
 await s.rest()
 expect(s.resting).toBe(true)
 const b=await send()
 expect(b.pid).not.toBe(a.pid)
 expect(b.model.modelID).toBe('alpha')
 expect(b.variant).not.toBe('high')
 expect(b.session).toBe(a.session)
})
it('K0 11 e 12: só anuncia compactar e tenta de novo após falha de models',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'oc-cache-'))
 const file=join(dir,'oc')
 writeFileSync(file,'#!/bin/sh\nif [ "$1" = --version ]; then echo 1.2.3; exit; fi\nif [ ! -e "$0.called" ]; then touch "$0.called"; exit 1; fi\necho test/model\n',{mode:0o700})
 vi.stubEnv('CLAUDINEI_OPENCODE_BIN',file)
 expect(openCodeEngine.capabilities().slashCommands).toEqual(['compact'])
 await expect.poll(()=>openCodeEngine.capabilities().models,{timeout:3000}).toContain('test/model')
})
it('copia só até o corte e nunca escreve na conversa de origem',async()=>{
 const s=new OpenCodeSession({projectPath:tmpdir(),binOverride:process.execPath,extraArgsOverride:[join(import.meta.dirname,'fake-opencode.mjs')],forkFrom:{sourceId:'src',cut:'msg_a'}})
 const rows:any[]=[]
 s.on('event',e=>rows.push(e));onTestFinished(()=>s.stop())
 s.start();s.send('__args__')
 await expect.poll(()=>s.status).toBe('needs_attention')
 expect(JSON.parse(rows.find(e=>e.kind==='assistant').message.content[0].text)).toMatchObject({session:'ses_FORK_src',fork:{src:'src',messageID:'msg_b'}})
})
it('sem confirmar o último passo não anuncia sucesso na interrupção do servidor',async()=>{
 const {s,ev}=make()
 vi.stubEnv('OPENCODE_FAKE_CRASH','1')
 s.send('comece')
 await expect.poll(()=>s.status).toBe('dead')
 expect(ev.filter(e=>e.kind==='result')).toMatchObject([{isError:true}])
 expect(ev.find(e=>e.kind==='system')?.raw.message).toMatch(/incerta/)
})
it('pede licença à CLI para comandos e edições mesmo em conversa já aberta',async()=>{
 const {s,ev}=make()
 for(const mode of ['bypassPermissions','default']){
   await s.setPermissionMode(mode)
   ev.length=0;s.send('__args__')
   await expect.poll(()=>s.status).toBe('needs_attention')
   const {permission}=JSON.parse(ev.find(e=>e.kind==='assistant').message.content[0].text)
   if(mode==='default')for(const key of ['bash','edit'])expect(permission).toContainEqual({permission:key,pattern:'*',action:'ask'})
   else expect(permission).toHaveLength(0)
   s.markRead()
 }
})
it('omite senha, autenticação e porta até se a CLI as repetir no fluxo',async()=>{
 const {s,ev}=make()
 s.send('privacy')
 await expect.poll(()=>s.status).toBe('needs_attention')
 expect(ev.find(e=>e.kind==='result').resultText).toBe('***|Basic ***|[OpenCode]')
})
it('um Bash completed com saída 7 aparece como falha',()=>{
 const ev=parseExport(JSON.stringify({messages:[{role:'assistant',parts:[{type:'tool',tool:'bash',callID:'cmd',
 state:{status:'completed',metadata:{exit:7},output:'erro'}}]}]}))
 expect(ev.at(-1)).toMatchObject({message:{content:[{type:'tool_result',is_error:true}]}})
})
it('banco ocupado repete só a abertura, nunca a escrita',async()=>{
 const file=join(mkdtempSync(join(tmpdir(),'oc-lock-')),'starts')
 vi.stubEnv('OPENCODE_FAKE_ATTEMPTS',file)
 const {s,ev}=make()
 s.send('uma vez')
 await expect.poll(()=>s.status,{timeout:4000}).toBe('dead')
 expect(readFileSync(file,'utf8')).toBe('open\nopen\nwrite\n')
 expect(ev.find(e=>e.kind==='result')).toMatchObject({isError:true,resultText:expect.stringMatching(/incerta/)})
})
it('reconhece API 2 pela rota de informação quando a de saúde não existe',async()=>{
 vi.stubEnv('OPENCODE_FAKE_V2','1')
 const {s,ev}=make()
 s.send('não despachar')
 await expect.poll(()=>s.status,{timeout:3000}).toBe('dead')
 expect(ev.find(e=>e.kind==='result').resultText).toMatch(/converte o banco/)
})

it.each([[true,'html'],[false,'html'],[true,'malformed'],[false,'malformed']] as const)('limita consultas de estado sem JSON, interrupção %s, corpo %s',async (interrupt,body)=>{
  vi.stubEnv('OPENCODE_FAKE_HANG','1')
  vi.stubEnv('OPENCODE_FAKE_HTML',body)
  const {s,ev}=make()
  let accepted=false
  s.send('olá',{onAccepted(){accepted=true}})
  await expect.poll(()=>accepted,{timeout:3000}).toBe(true)
  if(interrupt)await s.interrupt()
  const driver=s as any
  for(let i=0;i<5;i++){
    expect(driver.turn).toBeDefined()
    clearTimeout(driver.turn.timer)
    await driver.reconcile(driver.turn,false)
  }
  expect(driver.turn).toBeUndefined()
  expect(s.status).toBe(interrupt?'idle':'needs_attention')
  expect(ev.filter(e=>e.kind==='result')).toHaveLength(1)
  expect(ev.some(e=>e.subtype==='message_error'&&/confirm/.test(e.raw.message))).toBe(true)
})

it('a versão tem prazo mesmo com SIGTERM ignorado ou saída herdada',async()=>{
  const {checkVersion}=await import('../src/engine/opencode/version.js')
  const root=mkdtempSync(join(tmpdir(),'versao-'))
  const job=(mode:string)=>{
    const bin=join(root,mode)
    const action=mode==='ignora'?
      "process.on('SIGTERM',()=>{});setTimeout(()=>process.exit(1),10500)":
      `const p=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},10500)'],{stdio:['ignore','inherit','inherit']})
       require('node:fs').writeFileSync(${JSON.stringify(join(root,'pid'))},String(p.pid))
       p.unref();console.log('1.4.0')`
    writeFileSync(bin,'#!'+process.execPath+'\n'+action,{mode:0o700})
    return checkVersion(bin).catch(e=>e.code)
  }
  const start=Date.now()
  try{
    const result=await Promise.all([job('ignora'),job('herda')])
    expect(Date.now()-start).toBeLessThan(8500)
    expect(result).toEqual(['opencode_unknown','1.4.0'])
  }finally{
    if(Date.now()-start<10000&&existsSync(join(root,'pid')))try{process.kill(Number(readFileSync(join(root,'pid'),'utf8')),'SIGTERM')}catch{}
  }
},15000)
