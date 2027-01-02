import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { agentEnv } from '../../agent-env.js'
import { desktopEnv } from '../../localApps.js'
import { placeTerminal } from '../../cgroup/terminal-cgroups.js'
import { withMarker } from '../../local-servers/marker.js'
import { readStat } from '../../local-servers/proc.js'
import { reap } from '../../private-command.js'

type Exit={exitCode?:number;signal?:string}
type Command={command:string;args:string[];cwd:string;env:Record<string,string>;limit:number;owner:string}

export function command(root:string,p:any):Command {
  const base=realpathSync.native(root)
  const cwd=realpathSync.native(p.cwd==null?base:isAbsolute(p.cwd)?p.cwd:base+sep+p.cwd)
  const rel=relative(base,cwd)
  if(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep))throw Error('cwd')
  const args=p.args??[]
  if(typeof p.command!=='string'||!p.command||!Array.isArray(args)||args.length>256||
    args.some(a=>typeof a!=='string')||JSON.stringify([p.command,args,p.env]).length>65536)throw Error('command')
  if(p.env!=null&&!Array.isArray(p.env))throw Error('env')
  const env:Record<string,string>=Object.create(null)
  for(const {name,value} of p.env??[]){
    if(typeof name!=='string'||!/^[A-Za-z_][A-Za-z_0-9]*$/.test(name)||typeof value!=='string'||
        /^(?:CLAUDINEI_|OP_)/i.test(name))throw Error('env')
    env[name]=value
  }
  const limit=p.outputByteLimit??1024*1024
  if(!Number.isSafeInteger(limit)||limit<0)throw Error('limit')
  return {command:p.command,args,cwd,env,limit:Math.min(4*1024*1024,limit),owner:p.sessionId}
}

function launch(spec:Command,scope:string,marker?:string){
  const run=randomUUID()
  const env=withMarker({...agentEnv(desktopEnv()),...spec.env,CLAUDINEI_ACP_SCOPE:scope,CLAUDINEI_PRIVATE_RUN:run,PKG_EXECPATH:''},marker)
  const child=spawn(spec.command,spec.args,{detached:true,cwd:spec.cwd,env,stdio:['ignore','pipe','pipe'],shell:false})
  placeTerminal(child.pid,marker)
  const started=child.pid?readStat('/proc',child.pid)?.startTime:undefined
  let exitStatus:Exit|undefined
  let truncated=false, bytes=0, killed=false
  const chunks:Buffer[]=[]
  const add=(buf:Buffer)=>{
    chunks.push(buf);bytes+=buf.length
    while(bytes>spec.limit){
      const first=chunks[0],excess=bytes-spec.limit
      truncated=true
      if(first.length<=excess){chunks.shift();bytes-=first.length}
      else{chunks[0]=first.subarray(excess);bytes-=excess}
    }
    if(chunks.length>256)chunks.splice(0,chunks.length,Buffer.concat(chunks))
  }
  child.stdout.on('data',add)
  child.stderr.on('data',add)
  const kill=()=>{
    if(killed)return
    killed=true
    if(child.pid&&child.exitCode===null&&child.signalCode===null)try{process.kill(-child.pid,'SIGKILL')}catch{/* grupo já saiu */}
    reap(run,started)
  }
  const exit=new Promise<Exit>(resolve=>{
    child.once('error',()=>resolve(exitStatus={exitCode:127}))
    child.once('exit',()=>{
      // Um servidor em segundo plano pode manter os descritores abertos.
      const timer=setTimeout(()=>{child.stdout.destroy();child.stderr.destroy()},250)
      child.once('close',()=>clearTimeout(timer))
    })
    child.once('close',(code,signal)=>resolve(exitStatus??=(signal?{signal}:{exitCode:code??1})))
  })
  function output(){
    const buf=Buffer.concat(chunks)
    let i=0
    while(i<buf.length&&(buf[i]&192)===128)i++
    return {output:buf.subarray(i).toString(),truncated,exitStatus}
  }
  return {started,owner:spec.owner,exit,kill,output}
}

export class Terminals {
  private scope=randomUUID()
  private since?:string
  private live=new Map<string,ReturnType<typeof launch>>()
  private recent=new Map<string,string>()
  get running(){return this.live.size>0}
  create(spec:Command,root:string,marker?:string){
    if(this.live.size>=8||command(root,{...spec,env:[]}).cwd!==spec.cwd)throw Error('terminal')
    const terminalId=randomUUID()
    const launched=launch(spec,this.scope,marker)
    this.since??=launched.started
    this.live.set(terminalId,launched)
    return {terminalId}
  }
  async handle(method:string,p:any){
    const t=this.live.get(p.terminalId)
    if(!t||t.owner!==p.sessionId)throw Error('session')
    switch(method){
      case 'terminal/output':return t.output()
      case 'terminal/wait_for_exit':return t.exit
      case 'terminal/kill':t.kill();return {}
      case 'terminal/release':
        if(!t.output().exitStatus)t.kill()
        if(this.recent.size>=16)this.recent.delete(this.recent.keys().next().value!)
        this.recent.set(p.terminalId,t.output().output.slice(-32768))
        this.live.delete(p.terminalId)
        return {}
      default:throw Error('method')
    }
  }
  read(id:string){return this.live.get(id)?.output().output??this.recent.get(id)??''}
  clear(stopBackground=true){
    for(const t of this.live.values())if(stopBackground||!t.output().exitStatus)t.kill()
    if(stopBackground&&this.since){
      reap(this.scope,this.since,'CLAUDINEI_ACP_SCOPE')
      this.scope=randomUUID()
      this.since=undefined
    }
    this.live.clear()
    this.recent.clear()
  }
}
