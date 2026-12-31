// D0 e Race usam a mesma barreira. Só diretórios de preparação privados.
// Sem execução direta de contingência.
import {createHash,randomUUID} from 'node:crypto'
import {isSea} from 'node:sea'
import {promisify} from 'node:util'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readlinkSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { arch, release, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export interface IsolationInput { recipe:string; solution:string; dependencies:string; dependencyPath?:string }
export interface Limits { timeMs:number; bytes:number; memoryMiB:number; processes:number }
interface Outcome {
  status:'unavailable'|'ok'|'failed'|'timeout'|'output'|'cancelled'
  durationMs?:number; runtime?:string
  signal?:NodeJS.Signals|null; code?:number|null; output:string; reason?:string; cleaned?:boolean; scope?:string; outputHash?:string; truncated?:boolean
}
const env={PATH:'/usr/bin:/bin',XDG_RUNTIME_DIR:'/run/user/'+process.getuid?.()}
const bwrap='/usr/bin/bwrap'
const libs=['librt.so.1','libdl.so.2','libstdc++.so.6','libm.so.6','libgcc_s.so.1','libpthread.so.0','libc.so.6']
const runtime=[
  ...libs.map(l=>'/lib/x86_64-linux-gnu/'+l),'/lib64/ld-linux-x86-64.so.2','/usr/bin/env',
].flatMap(f=>['--ro-bind',f,f])
const unavailable=(reason:string):Outcome=>({status:'unavailable',output:'',reason})

// Host, antes do bwrap. O PID permanece o mesmo até o exec. Conferir os
// limites efetivos no grupo que o systemd criou para esta única execução.
const checkGroup=`
  read line </proc/self/cgroup
  dir=/sys/fs/cgroup\${line#0::}
  case "$dir" in */run-*.scope) ;; *) exit 125;; esac
  read mem <"$dir/memory.max"; read swap <"$dir/memory.swap.max"; read tasks <"$dir/pids.max"
  [ "$mem" = "$1" ] && [ "$swap" = 0 ] && [ "$tasks" = "$2" ] || exit 125
  read quota period <"$dir/cpu.max"
  [ "$period" -gt 0 ] && [ "$quota" = "$period" ] || exit 125
  echo "$dir"
  shift 2
  exec "$@"
`
const start=`
  /bin/node --disable-sigusr1 -e "require('node:fs').cpSync('/input','/work/shared',{recursive:true,verbatimSymlinks:true})"
  echo ready
  exec "$@"
`
type Runtime={node:string;version:string;npm?:string}
const versions=new Map<string,string>()
function nodeBinary(candidate:string){
  const path=realpathSync(candidate),st=lstatSync(path)
  if(!st.isFile())return
  const key=path+':'+st.ino+':'+st.ctimeMs
  const version=versions.get(key)
  if(version)return {node:path,version}
  const v=spawnSync(path,['--disable-sigusr1','-p','JSON.stringify([process.release.name,process.version,process.execPath])'],
    {cwd:'/',encoding:'utf8',timeout:1500,maxBuffer:8192,killSignal:'SIGKILL'})
  if(v.status!==0)return
  const [name,reported,actual]=JSON.parse(v.stdout)
  if(name!=='node'||!/^v(2[4-9]|[3-9]\d)\.\d+\.\d+$/.test(reported)||!actual.startsWith('/'))return
  const node=realpathSync(actual)
  if(node===path)versions.set(key,reported)
  return {node,version:String(reported)}
}
export function resolveRuntime(needsNpm:boolean, executable=isSea()||'pkg' in process?'':process.execPath, path=process.env.PATH??''):Runtime{
  const dirs=path.split(':').filter(d=>d.startsWith('/'))
  let found=false
  for(const candidate of [executable,...dirs.map(d=>join(d,'node'))]){
    if(!candidate)continue
    try{
      const reported=nodeBinary(candidate)
      if(!reported)continue
      // O PATH pode conter um seletor de versão em shell. Montar só o
      // Node que também se identifica quando executado diretamente.
      const binary=nodeBinary(reported.node)
      if(!binary || binary.node!==reported.node || binary.version!==reported.version)continue
      const {node,version}=binary
      found=true
      if(!needsNpm)return binary
      for(const file of [resolve(dirname(node),'../lib/node_modules/npm/bin/npm-cli.js'),...dirs.map(d=>join(d,'npm'))]){
        try{
          const cli=realpathSync(file)
          if(cli.endsWith('/bin/npm-cli.js') && lstatSync(cli).isFile())return {node,version,npm:dirname(dirname(cli))}
        }catch{/* Próxima instalação no PATH. */}
      }
    }catch{/* Candidato inválido. */}
  }
  throw Error(found?'npm':'node')
}
export function isolationCommand(job:IsolationInput, command:string[], limits:Limits) {
  const {timeMs,bytes,memoryMiB,processes}=limits
  for(const [n,max] of [[timeMs,60000],[bytes,1048576],[memoryMiB,1024],[processes,128]])
    if(!Number.isSafeInteger(n)||n<1||n>max) throw Error('limite inválido')
  if(!command.length || command[0]!=='/bin/node') throw Error('receita inválida')
  const memory=String(memoryMiB*1024*1024)
  const {node,npm,version}=resolveRuntime(command[1]==='/npm/bin/npm-cli.js')
  const scope='run-claudinei'+randomUUID().replaceAll('-','')+'.scope'
  const args=['--user','--scope','--unit='+scope,'--quiet','--collect','-p','RuntimeMaxSec='+(Math.ceil(timeMs/1000)+3)+'s','-p','CPUQuota=100%','-p','MemoryMax='+memory,'-p','MemorySwapMax=0','-p','TasksMax='+processes,
    '--','/usr/bin/dash','-ec',checkGroup,'check',memory,String(processes),
    '/usr/bin/prlimit','--core=0','--nofile=256','--fsize=67108864','--',bwrap,
    '--unshare-user','--unshare-pid','--unshare-net','--unshare-ipc','--unshare-uts','--unshare-cgroup',
    '--disable-userns','--cap-drop','ALL','--new-session','--die-with-parent',
    '--clearenv','--setenv','PATH','/bin:/usr/bin','--setenv','TMPDIR','/tmp',
    '--setenv','npm_config_cache','/tmp/npm','--setenv','npm_config_offline','true','--setenv','npm_config_update_notifier','false',
    ...(command[1]==='/npm/bin/npm-cli.js'?['--setenv','NODE_OPTIONS','--disable-sigusr1']:[]),
    ...runtime,'--ro-bind',node,'/bin/node','--ro-bind','/usr/bin/dash','/bin/sh',...(npm?['--ro-bind',npm,'/npm']:[]),
    '--ro-bind',join(job.recipe,'.hosts'),'/etc/hosts',
    '--ro-bind',join(job.recipe,'.passwd'),'/etc/passwd',
    '--proc','/proc','--dev','/dev','--size','67108864','--tmpfs','/tmp',
    '--size','201326592','--tmpfs','/work/shared','--ro-bind',job.solution,'/input',
    '--ro-bind',job.dependencies,'/work/node_modules','--ro-bind',job.recipe,'/work/server',
    '--remount-ro','/','--chdir','/work/server','--','/bin/sh','-ec',start,'recipe',command[0],'--disable-sigusr1',...command.slice(1)]
  return {file:'/usr/bin/systemd-run',args,env,scope,version,node}
}

function regularTree(path:string,linkRoot?:string) {
  if(realpathSync(path)!==path || !lstatSync(path).isDirectory()) throw Error('pasta de preparação inválida')
  for(const d of readdirSync(path,{recursive:true,withFileTypes:true})) {
    if(d.isDirectory()) continue
    if(d.isSymbolicLink() && linkRoot) {
      const p=join(d.parentPath,d.name)
      if(p.startsWith(linkRoot+'/') && !readlinkSync(p).startsWith('/') &&
        realpathSync(p).startsWith(linkRoot+'/') && lstatSync(realpathSync(p)).isFile())continue
    }
    if(!d.isFile() || lstatSync(join(d.parentPath,d.name)).nlink!==1) throw Error('entrada não regular ou com vínculos: '+d.name)
  }
}

export async function emptyScope(dir:string) {
  for(let i=0;i<50;i++) {
    try {
      if(readFileSync(dir+'/cgroup.events','utf8').includes('populated 0')) return true
    } catch(e) {
      // Ao remover o grupo o kernel pode invalidar o arquivo entre open e read.
      // Reconsultar até confirmar ausência ou grupo vazio.
      if ((e as NodeJS.ErrnoException).code==='ENOENT') return true
    }
    await delay(20)
  }
  return false
}

// Os nomes são gerados pelo servidor antes de iniciar o processo. Há um
// intervalo em que o systemd já recebeu o pedido mas o filho ainda não
// escreveu o nome do grupo. Nesse caso também é necessário parar a unidade.
async function collect(scope:string,exited:()=>boolean=()=>true){
  const until=performance.now()+1300
  const systemctl=(...args:string[])=>promisify(execFile)('/usr/bin/systemctl',['--user',...args],{env,timeout:200,killSignal:'SIGKILL'})
  do{
    await systemctl('kill','--kill-whom=all','--signal=SIGKILL',scope).catch(()=>{})
    await systemctl('stop','--no-block',scope).catch(()=>{})
    const found=await systemctl('list-units','--all','--no-legend','--plain',scope).catch(()=>undefined)
    // Ausência antes do exec não é prova de término. O lançador pode
    // ainda estar negociando o registro da unidade.
    if(found && !found.stdout.trim() && exited())return true
    await delay(15)
  }while(performance.now()<until)
  return false
}
function retryCleanup(scope:string){
  setTimeout(()=>{void collect(scope)},1500).unref()
}

let busy=false
let queue=Promise.resolve()
export function queuedRun(job:IsolationInput,command:string[],limits:Limits,signal?:AbortSignal,verify?:()=>Promise<void>){
  const run=queue.then(async()=>{
    if(!signal?.aborted)await verify?.()
    return runIsolated(job,command,limits,signal)
  })
  queue=run.then(()=>{},()=>{})
  return run
}
export async function runIsolated(job:IsolationInput,command:string[],limits:Limits,signal?:AbortSignal):Promise<Outcome> {
  if(signal?.aborted) return {status:'cancelled',output:''}
  if(process.env.RACE_D0_DISABLE==='1') return unavailable('desligado por RACE_D0_DISABLE')
  if(busy) return unavailable('busy')
  if(process.platform!=='linux'||arch()!=='x64'||!process.getuid?.()) return unavailable('requer Linux x64 sem privilégios')
  busy=true
  try {
    const cmd=isolationCommand(job,command,limits)
    regularTree(job.recipe)
    regularTree(job.solution,job.dependencyPath && join(job.solution,job.dependencyPath))
    regularTree(job.dependencies,job.dependencies)
    const began=performance.now()
    const child=spawn(cmd.file,cmd.args,{env:cmd.env,cwd:'/',stdio:['ignore','pipe','pipe']})
    let stop:'timeout'|'output'|'cancelled'|undefined
    let interrupted!:()=>void
    const aborted=new Promise<null>(resolve=>{interrupted=()=>resolve(null)})
    const kill=(cause:typeof stop)=>{
      if(stop) return
      stop=cause
      interrupted()
    }
    const cancel=()=>kill('cancelled')
    signal?.addEventListener('abort',cancel,{once:true})
    const timer=setTimeout(()=>kill('timeout'),limits.timeMs)
    let header='',group='',started=false,size=0
    const chunks:Buffer[]=[]
    const capture=(data:Buffer)=>{
      if(stop) return
      chunks.push(data.subarray(0,limits.bytes-size))
      size+=data.length
      if(size>limits.bytes) kill('output')
    }
    child.stderr.on('data',capture)
    child.stdout.on('data',(data:Buffer)=>{
      if(started) return capture(data)
      header+=data.toString('latin1')
      const match=header.match(/^(\/sys\/fs\/cgroup\/[-\w.@/]+\/run-\w+\.scope)\nready\n/)
      if(match) {
        group=match[1]
        started=true
        capture(Buffer.from(header.slice(match[0].length),'latin1'))
      } else if(header.length>2048) kill('output')
    })
    const closed=new Promise<number|null>((done,reject)=>{
      child.once('error',reject)
      child.once('close',done)
    })
    const code=await Promise.race([closed,aborted]).finally(()=>{
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
    })
    const durationMs=Math.round(performance.now()-began)
    if(stop || !started){
      const clean=await collect(cmd.scope,()=>child.exitCode!==null||child.signalCode!==null)
      child.stdout.destroy()
      child.stderr.destroy()
      if(!clean){
        if(child.exitCode===null && !child.signalCode)child.kill('SIGKILL')
        child.unref()
        retryCleanup(cmd.scope)
        return {...unavailable('cleanup'),scope:cmd.scope,cleaned:false,durationMs}
      }
    }
    // Uma sequência UTF-8 inválida pode crescer ao virar texto.
    const raw=Buffer.concat(chunks)
    const outputHash=createHash('sha256').update(raw).digest('hex')
    const text=raw.toString()
    const bounded=Buffer.allocUnsafe(limits.bytes)
    const output=bounded.toString('utf8',0,bounded.write(text))
    if(!started && !stop)return unavailable(output.trim()||'não foi possível confirmar o isolamento ('+code+')')
    const cleaned=!group || await emptyScope(group)
    if(!cleaned){
      retryCleanup(cmd.scope)
      return {...unavailable('cleanup'),cleaned:false,scope:cmd.scope,durationMs}
    }
    if(!stop && code===0 && positive?.node===cmd.node)positive.until=Date.now()+180000
    return {durationMs,runtime:cmd.version,outputHash,truncated:Buffer.byteLength(text)>limits.bytes || size>limits.bytes,status:stop??(code===0?'ok':'failed'),code,signal:child.signalCode,output,cleaned,scope:cmd.scope}
  } catch(e) { return unavailable((e as Error).message) }
  finally { busy=false }
}

let positive:{until:number;node:string;proof:Awaited<ReturnType<typeof probe>>}|undefined
export async function isolationProbe(npm=false) {
  if(process.env.RACE_D0_DISABLE==='1')return {available:false as const,reason:'isolation'}
  let runtime:Runtime
  try{runtime=resolveRuntime(npm)}catch(e){return {available:false as const,reason:(e as Error).message}}
  if(positive && positive.node===runtime.node && positive.until>Date.now())return positive.proof
  const proof=await probe()
  if(proof.available)positive={until:Date.now()+180000,node:runtime.node,proof}
  return proof
}
async function probe() {
  const version=spawnSync(bwrap,['--version'],{env,encoding:'utf8',timeout:2000})
  const info={kernel:release(),arch:arch(),uid:process.getuid?.(),node:process.version,bwrap:version.stdout?.trim()}
  if(version.status!==0) return {...info,available:false as const,reason:version.error?.message||'bwrap ausente'}
  const base=mkdtempSync(join(tmpdir(),'race-probe-'))
  try {
    const job={recipe:join(base,'recipe'),solution:join(base,'solution'),dependencies:join(base,'deps')}
    for(const dir of Object.values(job)) mkdirSync(dir)
    writeFileSync(join(job.recipe,'.hosts'),'127.0.0.1 localhost\n')
    writeFileSync(join(job.recipe,'.passwd'),'')
    const proof=await queuedRun(job,['/bin/node','-e',
      "console.log(require('node:fs').readlinkSync('/proc/self/ns/net'))"],
      {memoryMiB:128,processes:32,bytes:2048,timeMs:4000})
    if(proof.status!=='ok' || !proof.cleaned || !/^net:\[\d+\]$/.test(proof.output.trim()) ||
        proof.output.trim()===readlinkSync('/proc/self/ns/net'))
      return {...info,available:false as const,reason:proof.reason||'rede ou execução isolada sem comprovação'}
    return {...info,available:true as const,network:proof.output.trim(),cpuQuotaPercent:100,scope:proof.scope,cleaned:proof.cleaned}
  } finally { rmSync(base,{recursive:true,force:true}) }
}
