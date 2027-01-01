import {normalizePrivateKey} from '../../shared/vault.js'
import {privateFolder} from './private-files.js'
import { resolveBin } from './engine/available.js'
import { isPackaged } from './pkg-runtime.js'
import { agentEnv } from './agent-env.js'
import { randomUUID,createHash } from 'node:crypto'
import { listPids, readStat } from './local-servers/proc.js'
import { spawn,type ChildProcessWithoutNullStreams } from 'node:child_process'
import { openSync,closeSync,unlinkSync,readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { placeTerminal } from './cgroup/terminal-cgroups.js'
import { detectPasteCredentials } from '../../shared/pasteCredentials.js'

const plain=z.string().min(1).max(4096).refine(s=>!/[\0\r\n\u202a-\u202e\u2066-\u2069]/.test(s))
export const credentialName=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/)
const field=z.object({
  credential:credentialName.optional(),
  name:z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/).refine(n=>!/^(?:__proto__|constructor|prototype|PATH|HOME|USER|LOGNAME|TMPDIR|IFS|ENV|BASH_ENV|NODE_OPTIONS|LD_.*|DYLD_.*|CLAUDINEI_.*|OP_.*)$/i.test(n)),
  label:plain.max(100),optional:z.boolean().optional(),
  link:z.url({protocol:/^https?$/}).max(512).refine(s=>{const u=URL.parse(s);return u && !u.username && !u.password}).optional(),
  delivery:z.enum(['env','stdin','file']),
}).strict()
export const command=z.object({
  operation:z.literal('command'),purpose:plain.max(300).refine(s=>!!s.trim()),
  argv:z.array(z.string().max(4096).refine(s=>!/[\0\u202a-\u202e\u2066-\u2069]/.test(s))).min(1).max(128),cwd:plain.max(512).default('.'),
  timeout:z.number().int().min(1).max(1800).default(120),fields:z.array(field).min(1).max(6),
}).strict().refine(q=>!!q.argv[0] && q.argv.join(' ').length<=16384 &&
  new Set(q.fields.map(f=>f.name.toUpperCase())).size===q.fields.length &&
  q.fields.filter(f=>f.delivery==='stdin').length<=1 && safeMetadata(q))
export type Command=z.infer<typeof command>
export function safeMetadata(q:object) {
  const raw=Object.values(q).flatMap(x=>Array.isArray(x)?x:[x]).map(x=>x && typeof x==='object'?Object.values(x).join(' '):x).join('\n')
  const scan=detectPasteCredentials(raw)
  if ('argv' in q && Array.isArray(q.argv) && detectPasteCredentials(q.argv.join(' ')).ranges.length)return false
  return !scan.partial && !scan.ranges.length && !/op:\/\//i.test(raw)
}
export function folder(root:string|undefined,cwd:string) {
  if(!root || isAbsolute(cwd))return
  try {
    const base=realpathSync(root),dir=realpathSync(join(base,cwd)),rel=relative(base,dir)
    if(rel!=='..' && !rel.startsWith('..'+sep) && !isAbsolute(rel) && statSync(dir).isDirectory())return dir
  } catch { /* ausente ou sem acesso */ }
}

// Considerar também argumentos que ainda não existem (arquivo criado
// entre a solicitação e o aceite). Não seguir links para fora do projeto.
export function fileIdentity(root:string,cwd:string,argv:string[]) {
  const base=realpathSync(root), files=new Map<string,string>()
  let budget=32*1024*1024
  for(const arg of argv){
    const raw=arg.replace(/^--?[\w-]+=/,'')
    if(!raw)continue
    const path=resolve(cwd,raw)
    if(files.has(path))continue
    let real:string
    try { real=realpathSync(path) } catch(e) {
      if(['ENOENT','ENOTDIR','ENAMETOOLONG'].includes((e as NodeJS.ErrnoException).code??''))continue
      throw e
    }
    const inside=(p:string)=>{const rel=relative(base,p);return rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel)}
    if(!inside(real)){
      if(inside(path))throw Error('link')
      continue
    }
    const info=statSync(real)
    if(!info.isFile())continue
    budget-=info.size
    if(budget<0)throw Error('size')
    files.set(path,real+':'+createHash('sha256').update(readFileSync(real)).digest('hex'))
  }
  return JSON.stringify([...files])
}

// Um neto pode criar outra sessão e manter os canais abertos. Só encerrar
// fora do grupo com marcador desta execução e identidade de processo estável.
export function reap(id:string,started?:string,key:'CLAUDINEI_PRIVATE_RUN'|'CLAUDINEI_ACP_SCOPE'='CLAUDINEI_PRIVATE_RUN') {
  if(!started)return
  const tag=Buffer.from('\0'+key+'='+id+'\0')
  for(const pid of listPids('/proc')){
    const st=readStat('/proc',pid)
    if(!st||Number(st.startTime)<Number(started))continue
    try {
      const env=readFileSync('/proc/'+pid+'/environ')
      if(Buffer.concat([Buffer.alloc(1),env]).includes(tag)&&readStat('/proc',pid)?.startTime===st.startTime)
        process.kill(pid,'SIGKILL')
    }catch{/* saiu, ou não é possível comprovar a origem */}
  }
}
// Não indexar nomes de propriedade nem o discriminador público de uma
// conta de serviço. O valor completo é sempre protegido, até se for curto.
function parts(values:string[]) {
  const out=new Set(values)
  const add=(s:string)=>{if([...s].length>=6)out.add(s)}
  function lines(s:string) {
    add(s)
    for(const line of s.split(/[\r\n]/)){
      add(line.trim())
      const v=line.match(/^\s*(?:export\s+)?[A-Za-z_]\w*\s*=\s*(.*)$/)?.[1]?.trim()
      if(v)add(v.replace(/^(["'])(.*)\1$/,'$2'))
    }
    const u=URL.parse(s)
    if(u?.password) {
      for(const str of [u.password,u.username+':'+u.password]){
        add(str)
        try{add(decodeURIComponent(str))}catch{/* percentual literal */}
      }
    }
  }
  for(const s of values) {
    lines(s)
    if(!/^\s*[[{]/.test(s))continue
    let obj:unknown
    try{obj=JSON.parse(s)}catch{continue}
    const todo=[obj]
    while(todo.length){
      const item=todo.pop()
      if(typeof item==='string')lines(item)
      else if(item && typeof item==='object')for(const [name,value] of Object.entries(item)){
        if(name!=='type'||value!=='service_account')todo.push(value)
      }
    }
  }
  return out
}

type Pattern={needle:Buffer;left:number;right:number}
function forms(values:string[]) {
  const all=new Map<string,Pattern>()
  function add(text:string,left=0,right=0) {
    if(text)all.set(left+':'+right+':'+text,{needle:Buffer.from(text),left,right})
  }
  for(const s of parts(values)){
    const b=Buffer.from(s), hex=b.toString('hex'), percent=encodeURIComponent(b.toString())
    for(const v of [s,b.toString('base64'),hex,hex.toUpperCase(),
      JSON.stringify(s).slice(1,-1),percent,percent.replace(/%[\da-f]{2}/gi,m=>m.toLowerCase()),
      hex.replace(/../g,'%$&'),hex.toUpperCase().replace(/../g,'%$&'),
      new URLSearchParams({x:s}).toString().slice(2)])add(v)
    // Só os sextetos inteiros são invariantes. Nas extremidades, cobrir
    // também cada sexteto que compartilha bits com o prefixo ou sufixo.
    for(let prefix=0;prefix<3;prefix++){
      const buf=Buffer.concat([Buffer.alloc(prefix),b])
      for(const fmt of ['base64','base64url'] as const)
        add(buf.toString(fmt).slice(Math.ceil(prefix*8/6),Math.floor(buf.length*8/6)),prefix?1:0,buf.length%3?1:0)
    }
  }
  // Indexar janelas uma vez, sem buscar cada fragmento no log inteiro.
  // Componentes públicos do formato de uma conta de serviço não são chaves.
  const windows=new Set<string>()
  const publicType=values.some(s=>/"type"\s*:\s*"service_account"/.test(s))?'service_account':''
  for(const {needle} of all.values()){
    const str=needle.toString('latin1')
    for(let i=0;i+12<=str.length;i++){
      const part=str.slice(i,i+12)
      if(publicType.includes(part)&&!values.some(v=>v.length===12&&v===part))continue
      windows.add(part)
    }
  }
  return {whole:[...all.values()],windows,publicType}
}

// O limite é aplicado depois de procurar as formas inteiras, inclusive nas
// duas bordas do corte. Guardamos uma margem maior que o maior segredo codificado.
const edge=4096, keep=edge+100*1024
class Capture {
  start=Buffer.alloc(0)
  end=Buffer.alloc(0)
  size=0
  add(chunk:Buffer) {
    this.size+=chunk.length
    if(this.start.length<keep)this.start=Buffer.concat([this.start,chunk.subarray(0,keep-this.start.length)])
    this.end=Buffer.concat([this.end,chunk]).subarray(-keep)
  }
  read(patterns:ReturnType<typeof forms>) {
    function safe(bytes:Buffer,from:number,to:number) {
      // Marcar sobre o original evita revelar um segredo sobreposto a outro.
      const mask=new Uint8Array(bytes.length)
      function scan(source:Buffer, positions?:Uint32Array) {
        const view=source.toString('latin1')
        for(let i=0;i+12<=source.length;i++){
          if(!patterns.windows.has(view.slice(i,i+12)))continue
          mask.fill(1,positions?positions[i]:i,positions?positions[i+11]+1:i+12)
        }
        for(const {needle,left,right} of patterns.whole) {
          if(!patterns.publicType&&needle.length>=12&&!left&&!right)continue
          let end=0
          for(let i=source.indexOf(needle);i>=0;i=source.indexOf(needle,i+1)){
            const a=Math.max(i-left,end), b=Math.min(source.length,i+needle.length+right)
            if(b>a)mask.fill(1,positions?positions[a]:a,positions?positions[b-1]+1:b)
            end=b
          }
        }
      }
      scan(bytes)
      // O mapa mantém os índices em bytes até com prefixo de log e recuo.
      if(bytes.includes(10)||bytes.includes(13)){
        const flat=Buffer.allocUnsafe(bytes.length), positions=new Uint32Array(bytes.length)
        let n=0
        for(let i=0;i<bytes.length;i++){
          if(bytes[i]===10||bytes[i]===13){
            if(i && bytes[i-1]===92)n--
            while(bytes[i+1]===32||bytes[i+1]===9)i++
          }else{
            positions[n]=i
            flat[n++]=bytes[i]
          }
        }
        scan(flat.subarray(0,n),positions)
        const text=bytes.toString('latin1')
        // Refazer a leitura sem a etiqueta de cada linha. O corte físico
        // fica mascarado junto com a sequência que atravessa esse corte.
        n=0
        for(const line of text.matchAll(/[^\r\n]+/g)){
          const skip=/^(?:(?:\[[^\]\r\n]{1,64}\]|[\w.-]{1,40}(?:[ \t]?[|:>])|(?:INFO|DEBUG|WARN|TRACE|LOG|ERROR) |[>|]) ?){1,4}/.exec(line[0])?.[0].length??0
          for(let i=skip;i<line[0].length;i++){
            positions[n]=line.index+i
            flat[n++]=bytes[line.index+i]
          }
        }
        scan(flat.subarray(0,n),positions)
      }
      // hexdump -C duplica os bytes (hex e coluna legível). Marcar o
      // bloco todo evita deixar exposta a última linha incompleta.
      if(bytes.includes(124)){
        const dump=/^[\da-f]{8,16}  ((?:[\da-f]{2} {1,2}){1,16}) *\|[^\r\n]{1,16}\|\r?$/gim
        let n=0,first=0,last=-1
        const hex=Buffer.allocUnsafe(bytes.length),pos=new Uint32Array(bytes.length)
        const flush=()=>{
          if(!n)return
          scan(hex.subarray(0,n),pos)
          if(mask.subarray(first,last).includes(1))mask.fill(1,first,last)
          n=0
        }
        for(const line of bytes.toString('latin1').matchAll(dump)){
          if(line.index!==last+1)flush()
          if(!n)first=line.index
          last=line.index+line[0].length
          for(const pair of line[1].matchAll(/[\da-f]{2}/gi)){
            hex[n]=pair[0].toLowerCase().charCodeAt(0)
            pos[n++]=line.index+pair.index!
            hex[n]=pair[0].toLowerCase().charCodeAt(1)
            pos[n++]=line.index+pair.index!+1
          }
        }
        flush()
      }
      const out=Buffer.from(bytes.subarray(from,to))
      for(let i=0;i<out.length;i++)if(mask[from+i])out[i]=42
      return out.toString()
    }
    if(this.size<=2*edge)return safe(this.start,0,this.size)
    return safe(this.start,0,edge)+'\n…\n'+safe(this.end,this.end.length-edge,this.end.length)
  }
}
export type Outcome={state:'ok'|'failed'|'cancelled'|'timeout'|'unknown';code:number|null;output:string;suppressed:boolean;warning?:string}
export function filteredOutput(bytes:Buffer,secrets:string[]){
  if(secrets.some(s=>[...s].length<6||Buffer.from(s).toString()!==s||s.split('\n').length>128)||
    !Buffer.from(bytes.toString()).equals(bytes))return {output:'',suppressed:true}
  const capture=new Capture()
  capture.add(bytes)
  return {output:capture.read(forms(secrets)),suppressed:false}
}
// O pkg troca o nome nu "node" pelo executável do painel antes do spawn.
// Uma referência a node precisa apontar para o programa do PATH do serviço.
export function commandExecutable(file:string,env:NodeJS.ProcessEnv,packaged=isPackaged()){
  if(!packaged||file!=='node')return file
  const node=resolveBin(file,env)
  return node&&isAbsolute(node)&&node!==process.execPath?node:null
}
export async function execute(q:Command,cwd:string,marker:string,values:Record<string,string>,signal:AbortSignal,delivery:{database?:string;reserved?:ReadonlySet<string>}={}):Promise<Outcome> {
  // Abrange o cartão avulso e arquivos cadastrados antes da normalização.
  const files=new Map<string,string>()
  for(const f of q.fields)if(f.delivery==='file'&&values[f.name])files.set(f.name,normalizePrivateKey(values[f.name]))
  const secrets=[...new Set([...Object.values(values),...files.values()])]
  const suppressed=secrets.some(s=>[...s].length<6 || Buffer.from(s).toString()!==s || s.split('\n').length>128)
  const patterns=forms(suppressed?[]:secrets)
  const run=randomUUID(),user=userInfo()
  const env:NodeJS.ProcessEnv={PATH:process.env.PATH,LANG:'C.UTF-8',CLAUDINEI_TERMINAL:marker,CLAUDINEI_PRIVATE_RUN:run,
    HOME:process.env.HOME||user.homedir, USER:process.env.USER||user.username, LOGNAME:process.env.LOGNAME||user.username,
    TMPDIR:tmpdir(), XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR, SSH_AUTH_SOCK:process.env.SSH_AUTH_SOCK}
  let dir:string|undefined,input:string|undefined
  const descriptors:number[]=[]
  try {
    for(const f of q.fields) {
      const value=files.get(f.name)??values[f.name]
      if(!value)continue
      if(f.delivery==='stdin')input=value
      else if(f.delivery==='env')env[f.name]=value
      else {
        dir??=privateFolder(delivery.database??cwd)
        const path=join(dir,f.name)
        if(delivery.reserved?.has(f.name)){
          if(process.platform!=='linux')throw Error('file')
          // O nome deixa de existir antes do primeiro byte do segredo.
          const fd=openSync(path,'wx+',0o600)
          try{
            unlinkSync(path)
            writeFileSync(fd,value)
            env[f.name]='/proc/self/fd/'+(3+descriptors.length)
            descriptors.push(openSync('/proc/self/fd/'+fd,'r'))
          }finally{closeSync(fd)}
        }else{
          env[f.name]=path
          writeFileSync(path,value,{flag:'wx',mode:0o600})
        }
      }
    }
    const [program,...args]=q.argv
    const file=commandExecutable(program,env)
    if(!file)return {state:'failed',code:null,output:'',suppressed:true}
    const child=spawn(file,args,{cwd,env:agentEnv(env),detached:true,shell:false,stdio:['pipe','pipe','pipe',...descriptors]}) as ChildProcessWithoutNullStreams
    for(const fd of descriptors.splice(0))closeSync(fd)
    placeTerminal(child.pid,marker)
    const stdout=new Capture(),stderr=new Capture()
    let reason:'timeout'|'cancelled'|undefined
    const started=child.pid?readStat('/proc',child.pid)?.startTime:undefined
    let remaining=false
    const code=await new Promise<number|null>(resolve=>{
      let leader:number|null=null,done=false,drain:NodeJS.Timeout|undefined
      function stop(){
        if(child.pid)try {process.kill(-child.pid,'SIGKILL')} catch { /* grupo já saiu */ }
        reap(run,started)
      }
      function finish(code:number|null,force=false){
        if(done)return
        done=true
        clearTimeout(timer)
        clearTimeout(drain)
        signal.removeEventListener('abort',abort)
        if(force){
          remaining=true
          child.stdin.destroy();child.stdout.destroy();child.stderr.destroy()
          child.unref()
        }
        resolve(code)
      }
      const cancel=(why:'timeout'|'cancelled')=>{
        reason=why
        stop()
        finish(leader,true)
      }
      const abort=()=>cancel('cancelled')
      const timer=setTimeout(()=>cancel('timeout'),q.timeout*1000)
      child.stdin.on('error',()=>{})
      child.stdout.on('data',b=>{if(!suppressed)stdout.add(b)})
      child.stderr.on('data',b=>{if(!suppressed)stderr.add(b)})
      child.once('error',()=>finish(null))
      child.once('exit',code=>{
        if(done)return
        leader=code
        stop()
        drain=setTimeout(()=>finish(code,true),200)
      })
      child.once('close',code=>finish(code))
      if(signal.aborted)abort()
      else {
        signal.addEventListener('abort',abort,{once:true})
        child.stdin.end(input)
      }
    })
    const output=suppressed?'':[stdout.read(patterns),stderr.read(patterns)].filter(Boolean).join('\n')
    return {state:reason??(code===0?'ok':'failed'),code,output,suppressed,
      ...(remaining?{warning:'A detached process may still be running.'}:{})}
  } finally {
    for(const fd of descriptors)closeSync(fd)
    if(dir)rmSync(dir,{recursive:true,force:true})
  }
}

// A mesma família de representações integrais usada pelo cartão. Quem
// mantém estes buffers por mais de uma chamada deve zerá-los ao terminar.
export function privateNeedles(values:string[]){
  return forms(values).whole.map(p=>p.needle)
}
