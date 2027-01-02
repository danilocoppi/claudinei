import { agentEnv as engineEnv } from '../../agent-env.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { placeTerminal } from '../../cgroup/terminal-cgroups.js'
import { withMarker } from '../../local-servers/marker.js'
import { desktopEnv } from '../../localApps.js'
import { resolveBin } from '../available.js'
import { isAbsolute } from 'node:path'
import type { AcpProvider } from './catalog.js'
import type { EngineSessionOptions } from '../types.js'

type RequestId = number|string
type Pending = { resolve:(value:any)=>void; reject:(err:Error)=>void; timer?:NodeJS.Timeout }
export type Incoming = (method:string,params:any,id?:RequestId)=>void
const MAX_FRAME=16*1024*1024

// A CLI usa o próprio login. Não herdar chaves de outros provedores, do
// cofre ou do serviço nem as bibliotecas injetadas pelo binário portátil.
const systemKeys=new Set([
  'HOME','PATH','USER','LOGNAME','SHELL','TMP','TMPDIR','TEMP','LANG','LANGUAGE','TZ','TERM',
  'USERPROFILE','LOCALAPPDATA','APPDATA','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','PROGRAMFILES',
  'LD_LIBRARY_PATH','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS',
  'XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_RUNTIME_DIR','XDG_STATE_HOME',
  'SSL_CERT_FILE','SSL_CERT_DIR','NODE_EXTRA_CA_CERTS',
])
function agentEnv() {
  return Object.fromEntries(Object.entries(desktopEnv()).filter(([k])=>
    systemKeys.has(k.toUpperCase()) || /^LC_[A-Z_]+$/.test(k)))
}

/** JSON-RPC 2.0 bidirecional em linhas UTF-8. O id do agente pode coincidir
 * com um nosso. Uma chamada ao cliente nunca resolve um pedido ao agente. */
export class AcpRpc {
  private child:ChildProcessWithoutNullStreams
  private pending=new Map<number,Pending>()
  readonly diagnostics={ignored:0,handlerErrors:0}
  private serial=0
  private closed=false
  private exit:Promise<void>
  constructor(provider:AcpProvider,opts:EngineSessionOptions,incoming:Incoming,failed:(e:Error)=>void) {
    const override=(opts as EngineSessionOptions & {binOverride?:string}).binOverride
    const file=override??resolveBin(opts.bin ?? provider.command)
    if(!file || !override&&!isAbsolute(file)) throw new Error('Executável ACP não encontrado.')
    const env=withMarker({...(provider.id==="kimi"?engineEnv(desktopEnv()):agentEnv()),PKG_EXECPATH:'',...provider.env},opts.terminalMarker)
    const child=this.child=spawn(file,opts.extraArgsOverride ?? provider.args,{
      cwd:opts.projectPath,stdio:'pipe',windowsHide:true,env,shell:false,
    })
    placeTerminal(child.pid,opts.terminalMarker)
    let notified=false
    const fail=(message='A conexão com o agente ACP foi encerrada.')=>{
      if(this.closed||notified)return
      notified=true
      failed(new Error(message))
    }
    this.exit=new Promise(resolve=>{
      let drain:NodeJS.Timeout|undefined
      let ended=false
      const finish=()=>{
        if(ended)return
        ended=true
        clearTimeout(drain)
        child.stdin.destroy()
        child.stdout.destroy()
        child.stderr.destroy()
        resolve()
        fail()
      }
      // Um neto pode manter os canais abertos. Ainda dê tempo para ler a
      // resposta final já escrita pelo processo, sem aguardar o neto.
      child.once('exit',()=>{if(!ended)drain=setTimeout(finish,150)})
      child.once('close',finish)
    })
    child.on('error',(e:NodeJS.ErrnoException)=>{
      if(e.code==='ENOENT')fail('Executável ACP não encontrado: '+file)
      else fail()
    })
    child.stdin.on('error',()=>fail())
    child.stdout.on('error',()=>fail())
    child.stderr.on('error',()=>fail())
    child.stderr.resume() // o diagnóstico da CLI pode conter credenciais
    let buffer=''
    child.stdout.setEncoding('utf8')
    const read=(chunk:string)=>{
      if(this.closed)return
      buffer+=chunk
      let end
      while(!this.closed && (end=buffer.indexOf('\n'))>=0) {
        if(end>MAX_FRAME||Buffer.byteLength(buffer.slice(0,end))>MAX_FRAME)return fail()
        const line=buffer.slice(0,end)
        buffer=buffer.slice(end+1)
        if(!line.trim())continue
        let msg
        try {msg=JSON.parse(line)} catch {/* aviso da CLI */}
        if(msg?.jsonrpc!=='2.0'){
          const n=++this.diagnostics.ignored
          if(n===1||n===33)console.warn('[ACP] linhas fora do protocolo:',n)
          if(n>32)return fail()
          continue
        }
        try {
          if(typeof msg.method==='string') {
            incoming(msg.method,msg.params,msg.id)
            continue
          }
          const pending=this.pending.get(msg.id)
          if(!pending)continue
          this.pending.delete(msg.id)
          clearTimeout(pending.timer)
          if(msg.error)pending.reject(new Error(msg.error.code===-32000
            ? 'Faça login na CLI do agente e retome a sessão.'
            : 'O agente ACP recusou o pedido. Confira a conta e a versão da CLI.'))
          else pending.resolve(msg.result)
         } catch {
          const n=++this.diagnostics.handlerErrors
          if(n===1||n%100===0)console.warn('[ACP] erros locais ao processar mensagens:',n)
        }
      }
      if(buffer.length>MAX_FRAME)fail()
    }
    child.stdout.on('data',read)
    child.stdout.on('end',()=>{if(buffer)read('\n')})
  }
  private write(msg:object,written?:(ok:boolean)=>void) {
    if(this.closed || !this.child.stdin.writable)throw new Error('Agente ACP desconectado.')
    this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n',written?error=>written(!error):undefined)
  }
  notify(method:string,params:object) { this.write({method,params}) }
  reject(id:RequestId,message:string){this.write({id,error:{code:-32602,message}})}
  respond(id:RequestId,result?:object,written?:(ok:boolean)=>void) {
    this.write(result?{id,result}:{id,error:{code:-32601,message:'Unsupported client method'}},written)
  }
  request(method:string,params:object) {
    const id=++this.serial
    this.write({id,method,params})
    return new Promise<any>((resolve,reject)=>{
      const pending:Pending={resolve,reject}
      // session/prompt pode durar o turno inteiro, inclusive as licenças.
      if(method!=='session/prompt')pending.timer=setTimeout(()=>{
        this.pending.delete(id)
        reject(new Error('Tempo esgotado ao chamar '+method+'.'))
      },30_000)
      this.pending.set(id,pending)
    })
  }
  async stop() {
    if(this.closed)return this.exit
    this.closed=true
    for(const p of this.pending.values()){
      clearTimeout(p.timer)
      p.reject(new Error('Agente ACP encerrado.'))
    }
    this.pending.clear()
    this.child.stdin.end()
    if(this.child.pid && this.child.exitCode===null && this.child.signalCode===null){
      this.child.kill('SIGTERM')
      const hard=setTimeout(()=>{
        if(this.child.exitCode===null&&this.child.signalCode===null)this.child.kill('SIGKILL')
      },3000)
      try{await this.exit}finally{clearTimeout(hard)}
    }else await this.exit
  }
}
