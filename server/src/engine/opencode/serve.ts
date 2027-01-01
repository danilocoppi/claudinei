import {createServer} from 'node:net'
import {spawn,type ChildProcess} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {agentEnv} from '../../agent-env.js'
import {markerInstance,withMarker} from '../../local-servers/marker.js'
import {isPrivateServe,listPids,readCmdline,readStat} from '../../local-servers/proc.js'
import {placeTerminal} from '../../cgroup/terminal-cgroups.js'
import {UserError} from '../../user-error.js'
import type {EngineSessionOptions} from '../types.js'
import {hermesConfigEnv} from './opencode-args.js'
import {checkVersion,incompatible,unsupported} from './version.js'

type Options=EngineSessionOptions & {binOverride?:string}
const failure=()=>new Error('O canal privado do OpenCode foi encerrado. Confira a conversa antes de repetir.')
const locked=()=>new Error('O banco do OpenCode está ocupado.')
// A beta tenta 4096 primeiro quando recebe --port 0. Pedir uma porta
// efêmera ao kernel e conferir o anúncio antes de enviar a autenticação.
async function ephemeral(){
  const socket=createServer()
  return new Promise<number>((resolve,reject)=>{
    socket.once('error',()=>reject(failure()))
    socket.listen(0,'127.0.0.1',()=>{
      const address=socket.address()
      socket.close(()=>address&&typeof address!=='string'?resolve(address.port):reject(failure()))
    })
  })
}

// Conferir instância, comando exato e idade tanto do dono quanto do filho.
// Um servidor externo ou pertencente a outra instância nunca é candidato.
export function reapOpenCode(root='/proc',kill:(pid:number)=>void=(pid:number)=>process.kill(pid,'SIGKILL')){
  if(process.platform!=='linux')return
  for(const pid of listPids(root)){
    if(!isPrivateServe(readCmdline(root,pid)))continue
    const child=readStat(root,pid)
    if(!child)continue
    try {
      const owner=readFileSync(root+'/'+pid+'/environ','utf8').split('\0').find(s=>s.startsWith('CLAUDINEI_OC_OWNER='))
      const m=owner?.match(/^CLAUDINEI_OC_OWNER=([a-f0-9]{12}):(\d+):(\d+):[a-f0-9]{32}$/)
      if(!m||m[1]!==markerInstance()||readStat(root,Number(m[2]))?.startTime===m[3])continue
      if(readStat(root,pid)?.startTime===child.startTime)kill(pid)
    }catch{/* saiu durante a leitura */}
  }
}

// Compartilhado pelo transporte SSE e pelos testes com UTF-8 fragmentado.
export async function* events(bytes:AsyncIterable<Uint8Array>,limit=16*1024*1024){
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let line=''
  function parse(s:string){
    if(s.length>limit||Buffer.byteLength(s)>limit)throw failure()
    if(!s.startsWith('data:'))return
    const e=JSON.parse(s.slice(5))
    if(typeof e?.type==='string'&&e.properties)return e
  }
  for await(const chunk of bytes){
    const lines=decoder.decode(chunk,{stream:true}).split('\n')
    lines[0]=line+lines[0]
    line=lines.pop()!
    if(line.length>limit)throw failure()
    for(const s of lines){const e=parse(s);if(e)yield e}
  }
  const e=parse(line+decoder.decode())
  if(e)yield e
}

let opening=Promise.resolve()
export class OpenCodeServer {
  private child?:ChildProcess
  private closed=new AbortController()
  #url=''
  #auth=''
  private exited=Promise.resolve()
  private active=false
  private lock=false
  constructor(private opts:Options,private died:(e:Error)=>void){}
  async start(){
    const file=this.opts.binOverride??this.opts.bin??process.env.CLAUDINEI_OPENCODE_BIN??'opencode'
    if(!this.opts.binOverride)await checkVersion(file)
    // O mutex acaba antes de criar/enviar um turno. Somente a abertura
    // inicial pode ser repetida por SQLITE_BUSY.
    const result=opening.then(async()=>{
      for(let attempt=0;;attempt++){
        if(this.closed.signal.aborted)throw failure()
        try{
          const port=await ephemeral()
          if(this.closed.signal.aborted)throw failure()
          await this.launch(file,port)
          const health=await this.api('/global/health').catch(async()=>{await wait(120);return this.api('/global/health').catch(()=>null)})
          if(incompatible(health?.version))throw unsupported()
          if(health?.healthy!==true||!/^v?[01]\./.test(health.version)){
            const info=await this.api('/api/info').catch(()=>null)
            if(incompatible(info?.version))throw unsupported()
            throw failure()
          }
          const config=await this.api('/config')
          if(!this.child?.pid||this.child.exitCode!==null||this.closed.signal.aborted)throw failure()
          this.active=true
          return typeof config.model==='string'?config.model:''
        }catch(e){
          await this.kill()
          if(!this.lock||attempt>=2)throw this.lock?locked():e
          await wait(100*(attempt+1))
        }
      }
    })
    opening=result.then(()=>{},()=>{})
    return result
  }
  private launch(file:string,port:number){
    const password=randomBytes(32).toString('hex')
    this.#auth='Basic '+Buffer.from('opencode:'+password).toString('base64')
    const env=withMarker({...agentEnv(),PKG_EXECPATH:'',...hermesConfigEnv(this.opts.hermes),
      OPENCODE_SERVER_USERNAME:'opencode',OPENCODE_SERVER_PASSWORD:password,
      CLAUDINEI_OC_OWNER:[markerInstance(),process.pid,readStat('/proc',process.pid)?.startTime,randomBytes(16).toString('hex')].join(':')},this.opts.terminalMarker)
    this.lock=false
    const args=[...(this.opts.extraArgsOverride??[]),'serve','--hostname','127.0.0.1','--port',String(port)]
    // Fechar também a janela entre fork e prctl: o pai ainda deve ser o
    // mesmo. A linha constante do shell não interpola nenhum dado.
    const linux=process.platform==='linux'
    const child=this.child=spawn(linux?'/usr/bin/setpriv':file,linux?
      ['--pdeathsig','KILL','/bin/sh','-c','[ "$PPID" = "$0" ] && exec "$@"',String(process.pid),file,...args]:args,
      {cwd:this.opts.projectPath,env,stdio:['ignore','pipe','pipe'],windowsHide:true})
    placeTerminal(child.pid,this.opts.terminalMarker)
    this.exited=new Promise<void>(resolve=>{child.once('exit',()=>resolve());child.once('error',()=>resolve())})
    return new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(failure()),20000)
      let tail=''
      const end=()=>{
        clearTimeout(timer)
        const error=this.lock?locked():failure()
        reject(error)
        if(this.active&&!this.closed.signal.aborted&&this.child===child)this.died(error)
      }
      child.once('exit',end);child.once('error',end)
      for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
        if(this.active)return
        tail=(tail+chunk.toString()).slice(-8192)
        if(/database is locked|SQLITE_BUSY/i.test(tail))this.lock=true
        if(/not found|No such file or directory|não encontrado/.test(tail))reject(new UserError('engine_missing','OpenCode não encontrado no PATH: '+file))
        const match=tail.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d{1,5})\s/i)
        if(match){
          clearTimeout(timer)
          if(match[1]!=='http://127.0.0.1:'+port)return reject(failure())
          this.#url=match[1];resolve()
        }
      })
    })
  }
  private async request(path:string,data?:unknown,ms=10000,method=data===undefined?'GET':'POST'){
    const signal=ms?AbortSignal.any([this.closed.signal,AbortSignal.timeout(ms)]):this.closed.signal
    const r=await fetch(this.#url+path,{signal,redirect:'error',method,
      headers:{connection:'close',authorization:this.#auth,'content-type':'application/json'},body:JSON.stringify(data)}).catch(()=>null)
    if(!r?.ok){
      if(r&&!this.active&&/database is locked|SQLITE_BUSY/i.test(await r.text().catch(()=>'')))this.lock=true
      else await r?.body?.cancel().catch(()=>{})
      throw failure()
    }
    return r
  }
  async api(path:string,data?:unknown,ms?:number,method?:'PATCH'){
    const r=await this.request(path,data,ms,method)
    if(r.status===204)return true
    const text=await r.text().catch(()=>{throw failure()})
    if(!r.headers.get('content-type')?.includes('application/json'))return null
    if(/database is locked|SQLITE_BUSY/i.test(text)&&!this.active)this.lock=true
    // Nunca repassar diagnósticos ou objetos HTTP (inclusive cabeçalhos).
    try{return JSON.parse(this.clean(text))}catch{
      // O estado indisponível segue o mesmo limite de tentativas mesmo se
      // o servidor anunciar JSON e entregar um corpo inválido.
      if(path==='/session/status')return null
      throw failure()
    }
  }
  private clean(text:string){
    const password=Buffer.from(this.#auth.slice(6),'base64').toString().slice(9)
    return text.replaceAll(password,'***').replaceAll(this.#auth.slice(6),'***').replaceAll(this.#url.slice(7),'[OpenCode]')
  }
  async listen(receive:(event:any)=>void,reconcile:()=>Promise<void>){
    const connect=async()=>{
      const r=await this.request('/event',undefined,0)
      if(!r.body||!r.headers.get('content-type')?.includes('text/event-stream'))throw failure()
      return r.body
    }
    const read=async(body:ReadableStream<Uint8Array>)=>{
      let failures=0
      while(!this.closed.signal.aborted){
        try {
          for await(const e of events(body)){
            if(this.closed.signal.aborted)return
            receive(JSON.parse(this.clean(JSON.stringify(e))))
            failures=0
          }
        }catch{}
        while(!this.closed.signal.aborted){
          if(++failures>5)return this.died(failure())
          await wait(150*failures)
          try{body=await connect();await reconcile();break}catch{await body.cancel().catch(()=>{})}
        }
      }
    }
    void read(await connect()).catch(()=>this.died(failure()))
  }
  private async kill(){
    const child=this.child
    if(!child)return
    this.child=undefined
    if(child.pid&&child.exitCode===null&&child.signalCode===null){
      child.kill('SIGTERM')
      const timer=setTimeout(()=>child.kill('SIGKILL'),900)
      await this.exited
      clearTimeout(timer)
    }
  }
  async stop(){this.closed.abort();await this.kill()}
}
