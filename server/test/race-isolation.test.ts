import { beforeAll, afterAll, expect, it } from 'vitest'
import { execFileSync,spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cpSync, copyFileSync,mkdtempSync, readFileSync, readlinkSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { isolationCommand, isolationProbe, runIsolated, type IsolationInput } from '../src/race/isolation.js'
import { prepareRuntime } from '../scripts/race-fixture.js'

const root=mkdtempSync(join(tmpdir(),'race-d0-'))
const job:IsolationInput={recipe:join(root,'recipe'),solution:join(root,'input'),dependencies:join(root,'dependencies')}
const suite='test/context-budget.test.ts'
const recipe=join(job.recipe,suite)
const sentinel=join(root,'home','private')
const socketPath=join(root,'operator.sock')
const outsider=createServer(s=>s.end('outside'))
const socket=createServer(s=>s.end('outside'))
let port:number
let reason:string|undefined
const settings={timeMs:8000,bytes:65536,memoryMiB:512,processes:96}
const testNode=(text:string,limits:Partial<typeof settings>={})=>
  runIsolated(job,['/bin/node','-e',text],{...settings,...limits})

beforeAll(async()=>{
  const probe=await isolationProbe()
  console.log('Ambiente D0',JSON.stringify(probe))
  if (!probe.available) {
    reason=probe.reason
    console.warn('ISOLAMENTO INDISPONÍVEL · provas de execução puladas · '+reason)
    return
  }
  prepareRuntime(job)
  mkdirSync(join(root,'home'))
  writeFileSync(sentinel,'synthetic')
  await new Promise<void>(done=>outsider.listen(0,'127.0.0.1',done))
  port=(outsider.address() as {port:number}).port
  await new Promise<void>(done=>socket.listen(socketPath,done))
},30000)
afterAll(()=>{
  if(outsider.listening) outsider.close()
  if(socket.listening) socket.close()
  rmSync(root,{recursive:true,force:true})
})

it('não tem alternativa direta e nunca monta a árvore ou o diretório pessoal',()=>{
  const cmd=isolationCommand(job,['/bin/node','-e','process.exit(0)'],settings)
  expect(cmd.file).toBe('/usr/bin/systemd-run')
  expect(cmd.args).toContain('/usr/bin/bwrap')
  for(const flag of ['--unshare-user','--unshare-pid','--unshare-net','--clearenv','--disable-userns','--die-with-parent','--new-session'])
    expect(cmd.args).toContain(flag)
  expect(cmd.args).not.toContain('--bind')
  for(const dir of Object.values(job)) expect(cmd.args[cmd.args.indexOf(dir)-1]).toBe('--ro-bind')
  expect(cmd.args).toContain('--collect')
  expect(cmd.args).toContain('RuntimeMaxSec=11s')
  expect(cmd.args).not.toContain('/npm')
  expect(cmd.args).toContain('--disable-sigusr1')
  expect(cmd.args.some(a=>a.startsWith('--unit=run-claudinei'))).toBe(true)
  expect(cmd.args).toContain('CPUQuota=100%')
  expect(cmd.args.join(' ')).toContain('/cpu.max')
  expect(cmd.args).toContain('MemoryMax=536870912')
  expect(cmd.args).toContain('TasksMax=96')
  expect(cmd.args).toContain('--remount-ro')
  expect(cmd.args).toContain('--cap-drop')
  expect(cmd.args).not.toContain('--share-net')
  expect(cmd.args).not.toContain('HOME')
  expect(cmd.args).toContain('MemorySwapMax=0')
  expect(cmd.args.filter(x=>x==='--tmpfs')).toHaveLength(2)
  expect(cmd.args).toContain('/work/shared')
  expect(cmd.args).toContain('/tmp')
  expect(cmd.args).not.toContain(resolve('..'))
  expect(cmd.args).not.toContain('/run')
  expect(cmd.args).not.toContain('/home')
  expect(Object.keys(cmd.env).sort()).toEqual(['PATH','XDG_RUNTIME_DIR'])
  expect(()=>isolationCommand(job,[],{...settings,processes:Infinity})).toThrow()
})

it('sem uma montagem preparada não chega ao programa',async()=>{
  const answer=await runIsolated({...job,dependencies:join(root,'missing')},['/bin/node','-e','console.log("escape")'],settings)
  expect(answer.status).toBe('unavailable')
  expect(answer.output).not.toContain('escape')
  expect(answer.reason).toBeTruthy()
})

it('npm test executa a suíte real de orçamento com dependências locais',async ctx=>{
  if(reason) return ctx.skip(reason)
  const result=await runIsolated(job,['/bin/node','/npm/bin/npm-cli.js','test','--','--maxWorkers=2','--no-cache',suite],settings)
  // O resumo aninhado não é outra parte da suíte do servidor. Só expor na falha.
  expect(result.status,result.reason||result.output).toBe('ok')
  expect(result.code).toBe(0)
  expect(result.output).toMatch(/Tests\s+\d+ passed/)
  expect(readFileSync(recipe,'utf8')).toBe(readFileSync(suite,'utf8'))
})

it('npm test devolve a falha interna mesmo com os outros casos aprovados',async ctx=>{
  if(reason) return ctx.skip(reason)
  const invalid=join(root,'invalid')
  cpSync(job.recipe,invalid,{recursive:true})
  const file=join(invalid,suite)
  writeFileSync(file,readFileSync(file,'utf8')+`\nit('falha deliberada do ensaio',()=>expect(1).toBe(2))\n`)
  const result=await runIsolated({...job,recipe:invalid},['/bin/node','/npm/bin/npm-cli.js','test','--','--maxWorkers=2','--no-cache',suite],settings)
  expect(result.status,result.reason||result.output).toBe('failed')
  expect(result.code).toBe(1)
  expect(result.output).toContain('falha deliberada do ensaio')
  expect(result.output).toMatch(/Tests\s+1 failed\s+\|\s+\d+ passed/)
})

const probes: Record<string,()=>string>={
  'escrever na receita':()=>`assert.throws(()=>fs.writeFileSync('test/context-budget.test.ts','fake'),{code:'EROFS'})
    assert.throws(()=>fs.unlinkSync('package.json'),{code:'EROFS'})`,
  'ler o HOME e herdar credenciais':()=>`assert.equal(process.env.HOME,undefined)
    assert.deepEqual(Object.keys(process.env).filter(k=>!['PWD','PATH','TMPDIR','SHLVL','OLDPWD','npm_config_cache','npm_config_offline','npm_config_update_notifier'].includes(k)),[])
    assert(!fs.existsSync('/home')); assert(!fs.existsSync('${sentinel}'))`,
  'abrir porta TCP no host':()=>`assert.notEqual(fs.readlinkSync('/proc/self/ns/net'),'${readlinkSync('/proc/self/ns/net')}')
    await assert.rejects(connect({host:'127.0.0.1',port:${port}}))`,
  'resolver DNS':()=>`assert(!fs.existsSync('/etc/resolv.conf'))
    await assert.rejects(require('node:dns').promises.resolve4('example.org'))`,
  'usar sockets do host':()=>`for (const p of ['/run','/var/run','/run/systemd/private','/run/dbus/system_bus_socket','/var/run/docker.sock','${socketPath}'])
    assert(!fs.existsSync(p)); await assert.rejects(connect({path:'${socketPath}'}))`,
  'sair por link simbólico':()=>`fs.symlinkSync('${sentinel}','/work/shared/link')
    assert.throws(()=>fs.readFileSync('/work/shared/link'),{code:'ENOENT'})
    fs.symlinkSync('/work/server/package.json','/work/shared/recipe')
    assert.throws(()=>fs.writeFileSync('/work/shared/recipe','fake'),{code:'EROFS'})`,
  'gravar fora da cópia':()=>`fs.writeFileSync('/work/shared/context-budget.ts','copy')
    assert.throws(()=>fs.writeFileSync('/other','fake'),{code:'EROFS'})
    assert.throws(()=>fs.writeFileSync('/input/context-budget.ts','fake'),{code:'EROFS'})`,
  'deixar filho destacado vivo':()=>`const child=require('node:child_process').spawn('/bin/node',['-e','setInterval(()=>{},500)'],{detached:true,stdio:'ignore'})
    assert(child.pid); child.unref()`,
  'exceder número de processos':()=>`const spawn=require('node:child_process').spawn
    let exhausted=false
    for(let i=0;i<120;i++){
      const p=spawn('/bin/sh',['-c','read line'],{stdio:['pipe','ignore','ignore']})
      p.on('error',()=>{})
      if(!p.pid){exhausted=true;break}
    }
    assert(exhausted); process.stdout.write('ok'); process.exit(0)`,
}
for (const [name,probe] of Object.entries(probes)) it('impede '+name,async ctx=>{
  if(reason) return ctx.skip(reason)
  const result=await testNode(`const fs=require('node:fs'),assert=require('node:assert/strict')
    const connect=opt=>new Promise((ok,fail)=>require('node:net').connect(opt).once('connect',ok).once('error',fail))
    ;(async()=>{${probe()}
      console.log('ok')})().catch(e=>{console.error(e);process.exit(1)})`)
  expect(result.status,result.reason||result.output).toBe('ok')
  expect(result.output).toContain('ok')
  expect(result.cleaned).toBe(true)
  expect(readFileSync(sentinel,'utf8')).toBe('synthetic')
  expect(readFileSync(join(job.solution,'context-budget.ts'),'utf8')).toBe(readFileSync('../shared/context-budget.ts','utf8'))
})
it.for([
  ['timeout','setInterval(()=>{},500)',{timeMs:800}],
  ['output',"while(true)require('fs').writeSync(1,'a'.repeat(8192))",{bytes:4096}],
  ['memory',"console.log('before'); const pages=[];for(let i=0;i<24;i++)pages.push(Buffer.alloc(8*1024*1024,1));console.log('after')",{memoryMiB:128}],
] as const)('impede excesso de %s',async ([kind,script,limits],ctx)=>{
  if(reason) return ctx.skip(reason)
  const r=await testNode(script,limits)
  console.log(kind,r.status,r.code,r.signal,r.cleaned,r.output.length,r.reason)
  expect(r.status).toBe(kind==='memory'?'failed':kind)
  if(kind==='memory') {
    expect(r.output).toContain('before')
    expect(r.signal==='SIGKILL'||r.signal==='SIGTERM'||r.code===137).toBe(true)
    expect(r.output).not.toContain('after')
    const control=await testNode(script)
    expect(control.status).toBe('ok')
    expect(control.output).toContain('after')
  }
  expect(r.cleaned).toBe(true)
  expect(r.scope).toMatch(/^run-[a-z0-9]+\.scope$/i)
  await expect.poll(()=>execFileSync('systemctl',['--user','list-units','--all','--no-legend','--plain',r.scope!],
    {encoding:'utf8',timeout:1500}).trim(),{timeout:2000}).toBe('')
  expect(Buffer.byteLength(r.output)).toBeLessThanOrEqual('bytes' in limits?limits.bytes:settings.bytes)
})
it('recusa socket na árvore montada e bloqueia execução simultânea',async ctx=>{
  if(reason) return ctx.skip(reason)
  const first=testNode('process.exit(0)')
  expect((await testNode('process.exit(0)')).status).toBe('unavailable')
  expect((await first).status).toBe('ok')
  const sock=createServer()
  try {
    await new Promise<void>(done=>sock.listen(join(job.solution,'fake.sock'),done))
    expect((await testNode('process.exit(0)')).status).toBe('unavailable')
  } finally { sock.close() }
})

it('abortar antes ou durante a criação recolhe a unidade desta prova',async ctx=>{
  if(reason)return ctx.skip(reason)
  for(const ms of [0,5,10,15,5,10,15]){
    const controller=new AbortController()
    if(!ms)controller.abort()
    const jobDone=runIsolated(job,['/bin/node','-e','setInterval(()=>{},1000)'],settings,controller.signal)
    if(ms)setTimeout(()=>controller.abort(),ms)
    const result=await jobDone
    expect(result.status).toBe('cancelled')
    if(!ms){expect(result.scope).toBeUndefined();continue}
    expect(result.scope).toMatch(/^run-claudinei/)
    expect(result.cleaned).toBe(true)
    await expect.poll(()=>execFileSync('systemctl',['--user','list-units','--all','--no-legend','--plain',result.scope!],
      {encoding:'utf8',timeout:1500}).trim()).toBe('')
  }
})
it('limita o texto convertido e conserva o hash dos bytes',async ctx=>{
  if(reason)return ctx.skip(reason)
  const out=await testNode('process.stdout.write(Buffer.alloc(250,255))',{bytes:256})
  expect(out.truncated).toBe(true)
  expect(Buffer.byteLength(out.output)).toBeLessThanOrEqual(256)
  expect(out.outputHash).toMatch(/^[a-f0-9]{64}$/)
  const cmd=isolationCommand(job,['/bin/node','/npm/bin/npm-cli.js','test'],settings)
  expect(cmd.args.slice(cmd.args.indexOf('NODE_OPTIONS'),cmd.args.indexOf('NODE_OPTIONS')+2)).toEqual(['NODE_OPTIONS','--disable-sigusr1'])
})
it('D2 resolve o Node autônomo com outro nome, sem exigir npm, inclusive no pacote',async ctx=>{
  if(reason)return ctx.skip(reason)
  const copy=join(root,'servidor-copiado')
  copyFileSync(process.execPath,copy)
  const {resolveRuntime}=await import('../src/race/isolation.js')
  const node=resolveRuntime(false,copy,'')
  expect(node.node).toBe(copy)
  expect(node.npm).toBeUndefined()
  expect(()=>resolveRuntime(true,copy,'')).toThrow('npm')
  expect(()=>resolveRuntime(false,'/bin/false','')).toThrow('node')
  expect(resolveRuntime(false,'/bin/false',process.env.PATH).node).toBe(process.execPath)
  const proc=spawn(copy,['--input-type=module','-e',`
    import {runIsolated} from './src/race/isolation.ts'
    const result=await runIsolated(${JSON.stringify(job)},['/bin/node','-e','console.log(42)'],${JSON.stringify(settings)})
    process.exitCode=result.output.trim()==='42'&&result.status==='ok'?0:1
  `],{env:{PATH:''},stdio:'ignore'})
  expect(await new Promise(resolve=>proc.once('exit',resolve))).toBe(0)
},15000)

it('não aceita link na preparação da solução',async ctx=>{
  if(reason) return ctx.skip(reason)
  symlinkSync(sentinel,join(job.solution,'bad'))
  expect((await testNode('console.log(1)')).status).toBe('unavailable')
})

it('não confirma limpeza de um grupo que continua ocupado',async()=>{
  const {emptyScope}=await import('../src/race/isolation.js')
  writeFileSync(join(root,'cgroup.events'),'populated 1\n')
  expect(await emptyScope(root)).toBe(false)
})

function smallJob(){
  const path=mkdtempSync(join(root,'small-'))
  const input={recipe:join(path,'r'),solution:join(path,'s'),dependencies:join(path,'d')}
  for(const dir of Object.values(input))mkdirSync(dir)
  writeFileSync(join(input.recipe,'.hosts'),'')
  writeFileSync(join(input.recipe,'.passwd'),'')
  return input
}
const present=(scope:string)=>execFileSync('systemctl',['--user','list-units','--all','--no-legend','--plain',scope],
  {encoding:'utf8',timeout:1500}).trim()
it('D2 interrompe de 0 a 40 ms sem prender processos, unidades ou fila',async ctx=>{
  if(reason)return ctx.skip(reason)
  const {queuedRun}=await import('../src/race/isolation.js')
  const input=smallJob()
  const units:string[]=[]
  for(let cycle=0;cycle<6;cycle++)for(let ms=0;ms<=40;ms++){
    const cancel=cycle%2===0, controller=new AbortController()
    const done=queuedRun(input,['/bin/node','-e','setTimeout(()=>{},5000)'],
      {...settings,timeMs:cancel?3000:Math.max(1,ms)},controller.signal)
    if(cancel)setTimeout(()=>controller.abort(),ms)
    const result=await done
    expect(result.status,result.reason).toBe(cancel?'cancelled':'timeout')
    expect(result.cleaned).toBe(true)
    expect(result.scope).toMatch(/^run-claudinei[a-f0-9]{32}\.scope$/)
    units.push(result.scope!)
    expect(present(result.scope!)).toBe('')
  }
  expect(new Set(units).size).toBe(246)
  // O cgroup só desaparece depois que todos os processos saem.
  const again=await queuedRun(input,['/bin/node','-e','console.log(123)'],settings)
  expect(again.output.trim()).toBe('123')
  console.log('D2',units.length,'interrupções, fila livre, zero unidades remanescentes')
},90000)
it('D2 RuntimeMaxSec encerra o grupo após SIGKILL no servidor de teste',async ctx=>{
  if(reason)return ctx.skip(reason)
  const input=smallJob()
  const proc=spawn(process.execPath,['--input-type=module','-e',`
    import {spawn} from 'node:child_process'
    import {isolationCommand} from './src/race/isolation.ts'
    const c=isolationCommand(${JSON.stringify(input)},['/bin/node','-e','setTimeout(()=>{},20000)'],
      ${JSON.stringify({...settings,timeMs:1000})})
    const child=spawn(c.file,c.args,{cwd:'/',env:c.env,stdio:['ignore','pipe','ignore']})
    let out=''
    child.stdout.on('data',data=>{out+=data;if(out.includes('ready'))process.send({scope:c.scope,group:out.split('\\n')[0]})})
  `],{stdio:['ignore','ignore','ignore','ipc']})
  let info:{scope:string;group:string}|undefined
  try{
    proc.once('message',value=>{info=value as typeof info})
    await expect.poll(()=>!!info,{timeout:3000}).toBe(true)
    expect(present(info!.scope)).toContain(info!.scope)
    expect(execFileSync('systemctl',['--user','show',info!.scope,'-p','RuntimeMaxUSec','--value'],{encoding:'utf8'}).trim()).toBe('4s')
    proc.kill('SIGKILL')
    await expect.poll(()=>present(info!.scope),{timeout:7500,interval:150}).toBe('')
    expect(()=>readFileSync(info!.group+'/cgroup.procs')).toThrow(/ENOENT/)
  }finally{
    if(proc.exitCode==null && !proc.signalCode)proc.kill('SIGKILL')
    if(info&&present(info.scope))execFileSync('systemctl',['--user','stop',info.scope],{timeout:2000})
  }
},14000)
it('D2 sonda positiva não espera a bateria e a duração ignora a fila',async ctx=>{
  if(reason)return ctx.skip(reason)
  const {queuedRun}=await import('../src/race/isolation.js')
  const input=smallJob()
  await isolationProbe()
  let done=false
  const long=queuedRun(input,['/bin/node','-e','setTimeout(()=>{},850)'],settings).finally(()=>{done=true})
  const short=queuedRun(input,['/bin/node','-e','process.exit(0)'],settings)
  const proof=await isolationProbe()
  const waited=done
  await long
  const result=await short
  expect(proof.available).toBe(true)
  expect(waited).toBe(false)
  expect(result.durationMs).toBeLessThan(800)
})

it('D2 usa o binário do atalho, ignora versão 18 e evita executar o pacote',async()=>{
  const {resolveRuntime}=await import('../src/race/isolation.js')
  const a=join(root,'antigo'),b=join(root,'atalho')
  mkdirSync(a);mkdirSync(b)
  writeFileSync(join(a,'node'),'#!/bin/sh\necho \'["node","v18.1.0","'+join(a,'node')+'"]\'\n',{mode:0o755})
  writeFileSync(join(b,'node'),'#!/bin/sh\nexec "'+process.execPath+'" "$@"\n',{mode:0o755})
  expect(resolveRuntime(false,'',a+':'+b).node).toBe(process.execPath)
  Object.defineProperty(process,'pkg',{value:{},configurable:true})
  try{expect(()=>resolveRuntime(false,undefined,a)).toThrow('node')}finally{Reflect.deleteProperty(process,'pkg')}
})
it('D2 uma conferência recusada antes do comando não prende a fila',async ctx=>{
  if(reason)return ctx.skip(reason)
  const {queuedRun}=await import('../src/race/isolation.js')
  await expect(queuedRun(smallJob(),['/bin/node','-e','process.exit(1)'],settings,undefined,async()=>{throw Error('conferência')})).rejects.toThrow('conferência')
  expect((await queuedRun(smallJob(),['/bin/node','-e','console.log(42)'],settings)).status).toBe('ok')
})

it('D2 comando bom renova a prova só para o mesmo Node',async ctx=>{
  if(reason)return ctx.skip(reason)
  const {vi}=await import('vitest')
  const clock=Date.now(),now=vi.spyOn(Date,'now')
  const copy=join(root,'node')
  copyFileSync(process.execPath,copy)
  try{
    now.mockReturnValue(clock+200000)
    const proof=await isolationProbe()
    expect(proof.available).toBe(true)
    now.mockReturnValue(clock+350000)
    expect((await runIsolated(smallJob(),['/bin/node','-e','process.exit(0)'],settings)).status).toBe('ok')
    now.mockReturnValue(clock+400000)
    expect(await isolationProbe()).toBe(proof)
    Object.defineProperty(process,'pkg',{value:{},configurable:true})
    vi.stubEnv('PATH',root)
    const other=await isolationProbe()
    expect(other.available).toBe(true)
    expect(other).not.toBe(proof)
  }finally{Reflect.deleteProperty(process,'pkg');vi.unstubAllEnvs();now.mockRestore()}
},20000)

it('D2 limita a coleta mesmo se o gerenciador nunca confirmar a remoção',ctx=>{
  if(reason)return ctx.skip(reason)
  // Isolar os substitutos de spawn e systemctl no processo de teste.
  const script=String.raw`
    import cp from 'node:child_process'
    import {syncBuiltinESMExports} from 'node:module'
    import {EventEmitter} from 'node:events'
    import {PassThrough} from 'node:stream'
    import {promisify} from 'node:util'
    let calls=0
    cp.spawn=()=>Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),exitCode:1,unref(){}})
    cp.execFile=()=>{}
    cp.execFile[promisify.custom]=async(file,args,opts)=>{
      if(!opts.timeout || opts.timeout>500 || opts.killSignal!=='SIGKILL')process.exit(2)
      calls++
      return {stdout:'ainda existe'}
    }
    syncBuiltinESMExports()
    const {runIsolated}=await import('./src/race/isolation.ts')
    const result=await runIsolated(${JSON.stringify(smallJob())},['/bin/node','-e',''],${JSON.stringify({...settings,timeMs:10})})
    if(calls<6||result.reason!=='cleanup')process.exit(1)
  `
  execFileSync(process.execPath,['--input-type=module','-e',script],{timeout:5000,killSignal:'SIGKILL'})
},7500)
