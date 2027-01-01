import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'

// A sintaxe é compartilhada entre read e o modelo de inject. Sem variáveis,
// chaves de modelo, parâmetros arbitrários ou controles nos componentes.
const component=/^[A-Za-z0-9_. -]+$/
export const reference=z.string().max(512).refine(s=>{
  if(!s.startsWith('op://'))return false
  const [path,query,...extra]=s.slice(5).split('?')
  const parts=path.split('/')
  return !extra.length && [3,4].includes(parts.length) && parts.every(p=>p.trim()===p && component.test(p)) &&
    (query===undefined||/^(?:ssh-format=openssh|(?:attr|attribute)=(?:type|value|id|purpose|otp|content|size|name))$/.test(query))
})
const identity=z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f\x7f]*$/)
const token=z.string().min(1).max(16384).regex(/^\S+$/)
const segment=z.string().min(1).max(160).regex(component).refine(s=>!s.startsWith('-')&&s.trim()===s)
const host=z.string().max(512).refine(s=>{
  const u=URL.parse(s)
  return !!u && !u.username && !u.password && !u.search && !u.hash &&
    (u.protocol==='https:' || (u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))
})
export const settings=z.lazy(() => z.discriminatedUnion('mode',[
  z.object({mode:z.literal('app'),account:identity.optional()}).strict(),
  z.object({mode:z.literal('service'),token}).strict(),
  z.object({mode:z.literal('connect'),token,host}).strict(),
]))
export const listing=z.object({vault:segment.optional(),item:segment.optional(),refresh:z.boolean().optional()}).strict()
type Config=z.infer<typeof settings>
type Row={id:string;name:string;section?:string}
type Fault='absent'|'old'|'disconnected'|'locked'|'rejected'|'forbidden'|'missing'|'ambiguous'|'rate'|'timeout'|'reference'|'failed'|'changed'|'needReference'
class VaultError extends Error {
  constructor(readonly code:Fault){super('vault')}
}
export const fault=(e:unknown):Fault=>e instanceof VaultError?e.code:'failed'
function classify(stderr:string):Fault {
  if(/\b429\b|rate.limit|too many requests|quota/i.test(stderr))return 'rate'
  if(/\blocked\b|unlock/i.test(stderr))return 'locked'
  if(/ambiguous|multiple (?:items|vaults|fields)|more than one|matches multiple/i.test(stderr))return 'ambiguous'
  if(/\b401\b|unauthori[sz]ed|invalid.*token|token.*(invalid|expired|revoked)|authentication failed/i.test(stderr))return 'rejected'
  if(/\b403\b|forbidden|permission|not allowed|no access|access denied|not have access/i.test(stderr))return 'forbidden'
  if(/sign.?in|signed in|connect to.*app|no accounts?|not logged/i.test(stderr))return 'disconnected'
  if(/not found|not a[n]? (item|field)|not a valid (item|field)|couldn't find|does not exist|could not find|isn.t (an? )?(item|field)|no such/i.test(stderr))return 'missing'
  if(/unknown flag|unknown command/i.test(stderr))return 'old'
  return 'failed'
}
function systemConfig():Config{
  const e=process.env
  if(e.OP_CONNECT_HOST||e.OP_CONNECT_TOKEN)return {mode:'connect',host:e.OP_CONNECT_HOST??'',token:e.OP_CONNECT_TOKEN??''}
  if(e.OP_SERVICE_ACCOUNT_TOKEN)return {mode:'service',token:e.OP_SERVICE_ACCOUNT_TOKEN}
  return {mode:'app',account:e.OP_ACCOUNT||undefined}
}

export function locate(roots:string[],fixed=process.env.CLAUDINEI_OP_BIN) {
  const excluded=roots.map(p=>{try{return realpathSync(p)}catch{return p}})
  const candidates=fixed?[fixed]:(process.env.PATH??'').split(delimiter).filter(isAbsolute)
    .map(p=>join(p,process.platform==='win32'?'op.exe':'op'))
  for(const p of candidates)try{
    if(!isAbsolute(p))continue
    const path=realpathSync(p)
    if(excluded.some(root=>[p,path].some(name=>{
      const d=relative(root,name)
      return d!=='..'&&!d.startsWith('..'+sep)&&!isAbsolute(d)
    })))continue
    accessSync(path,constants.X_OK)
    if(statSync(path).isFile())return path
  }catch{/* seguir no PATH */}
}

function run(bin:string,args:string[],config:Config,until:number):Promise<string>{
  const left=until-Date.now()
  if(left<=0)throw new VaultError('timeout')
  const env:NodeJS.ProcessEnv={}
  for(const k of ['HOME','USER','PATH','XDG_RUNTIME_DIR','XDG_CONFIG_HOME','DBUS_SESSION_BUS_ADDRESS','USERPROFILE','LOCALAPPDATA','APPDATA','SystemRoot','OP_CONFIG_DIR'])
    if(process.env[k])env[k]=process.env[k]
  if(config.mode==='connect'){
    if(!config.host||!config.token)throw new VaultError('disconnected')
    env.OP_CONNECT_HOST=config.host
    env.OP_CONNECT_TOKEN=config.token
  }else if(config.mode==='service')env.OP_SERVICE_ACCOUNT_TOKEN=config.token
  else if(config.account)env.OP_ACCOUNT=config.account
  return new Promise((resolve,reject)=>{
    const p=spawn(bin,[...args,'--cache=false'],{cwd:dirname(bin),env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']})
    const chunks:Buffer[]=[]
    let bytes=0,stderr='',done=false
    const timer=setTimeout(()=>end('timeout'),left)
    function end(error?:Fault){
      if(done)return
      done=true
      clearTimeout(timer)
      if(error){
        if(p.exitCode===null && p.pid)p.kill('SIGKILL')
        p.stdout.destroy();p.stderr.destroy()
        reject(new VaultError(error))
      }else resolve(Buffer.concat(chunks).toString())
    }
    p.stdout.on('data',(b:Buffer)=>{
      if((bytes+=b.length)>4*1024*1024)end('failed')
      else chunks.push(b)
    })
    p.stderr.on('data',b=>{if(stderr.length<8192)stderr+=b.toString().slice(0,8192)})
    p.once('error',()=>end('absent'))
    p.once('close',code=>end(code===0?undefined:classify(stderr)))
  })
}

function validValue(s:string){
  if(!s||s.includes('\0')||s.length>8192||s.includes('\uFFFD'))throw new VaultError('failed')
  return s
}
async function read(bin:string,config:Config,refs:string[],until:number) {
  if(!refs.length || refs.length>6 || refs.some(r=>!reference.safeParse(r).success))throw new VaultError('reference')
  if(refs.length===1)return [validValue(await run(bin,['read','--no-newline',refs[0]],config,until))]
  const boundary='__'+randomUUID()+'__'
  const dir=mkdtempSync(join(tmpdir(),'op-template-'))
  try{
    const path=join(dir,'refs')
    writeFileSync(path,refs.map(ref=>'{{ '+ref+' }}'+boundary).join(''),{mode:0o600,flag:'wx'})
    const values=(await run(bin,['inject','-i',path],config,until)).split(boundary)
    if(values.length!==refs.length+1 || values.pop()!.trim())throw new VaultError('failed')
    return values.map(validValue)
  }finally{rmSync(dir,{recursive:true,force:true})}
}
export async function readVault(ref:string,bin=process.env.CLAUDINEI_OP_BIN){
  if(!bin||!isAbsolute(bin))throw new VaultError('absent')
  return (await read(bin,systemConfig(),[ref],Date.now()+45000))[0]
}

// item get pode incluir campos preenchidos. Só esta projeção entra no cache.
function rows(raw:string,kind:'vault'|'item'|'field'):Row[]{
  const data=JSON.parse(raw)
  const items=kind==='field'?data?.fields:data
  if(!Array.isArray(items))throw new VaultError('failed')
  return items.flatMap(item=>{
    const id=item?.id, name=item?.[kind==='field'?'label':kind==='vault'?'name':'title']
    const section=kind==='field'?item?.section?.id:undefined
    if(typeof id!=='string'||!segment.safeParse(id).success || (section!=null&&!segment.safeParse(section).success))return []
    return [{id,name:identity.safeParse(name).success?name:id,...(section?{section}:{})}]
  })
}

export class OnePassword {
  private config?:Config
  private cache=new Map<string,{rows:Row[];until:number}>()
  private last?:{at:number;error?:Fault;account?:string}
  private revision=0
  constructor(private roots:()=>string[],private now=Date.now,private timeout=45000){}
  get path(){return locate(this.roots())}
  private get mode(){return this.config??systemConfig()}
  configure(config?:Config){
    this.config=config
    this.last=undefined
    this.cache.clear()
    this.revision++
  }
  private async context(){
    const versionAt=this.revision,bin=this.path,config=this.mode,until=Date.now()+this.timeout
    if(!bin)throw new VaultError('absent')
    const version=(await run(bin,['--version'],{mode:'app'},until)).trim()
    if(!/^\d+\.\d+\.\d+$/.test(version))throw new VaultError('failed')
    const [major,minor]=version.split('.').map(Number)
    if(major<2 || (major===2 && config.mode==='service' && minor<18))throw new VaultError('old')
    const check=()=>{if(this.revision!==versionAt)throw new VaultError('changed')}
    check()
    return {bin,config,version,until,check}
  }
  async status(){
    const mode=this.mode
    const base={mode:mode.mode,memory:!!this.config,path:this.path,account:this.last?.account??(mode.mode==='app'?mode.account:mode.mode==='connect'?URL.parse(mode.host)?.origin:undefined),
      precedence:!this.config&&mode.mode==='connect'&&!!process.env.OP_SERVICE_ACCOUNT_TOKEN,last:this.last}
    try{return {...base,version:(await this.context()).version}}catch(e){return {...base,error:fault(e)}}
  }
  async read(refs:string[]){
    const {bin,config,until,check}=await this.context()
    const values=await read(bin,config,refs,until)
    check()
    return values
  }
  async test(ref?:string){
    const rev=this.revision
    try{
      let size:string|undefined,account=this.last?.account
      if(ref){
        const n=[...(await this.read([ref]))[0]].length
        size=n<8?'1–7':n<32?'8–31':n<64?'32–63':n<256?'64–255':'256+'
      }else{
        const {bin,config,until,check}=await this.context()
        if(config.mode==='connect')throw new VaultError('needReference')
        const user=JSON.parse(await run(bin,['whoami','--format=json'],config,until))
        check()
        const label=user.name??user.user_uuid??user.account_uuid??user.url
        account=identity.safeParse(label).success?label:undefined
      }
      this.last={at:this.now(),account}
      return {ok:true,...this.last,size}
    }catch(e){
      const error=fault(e)
      if(rev===this.revision)this.last={at:this.now(),error}
      return {ok:false,error}
    }
  }
  async list({vault,item,refresh}:z.infer<typeof listing>){
    const key=JSON.stringify([vault,item]),hit=this.cache.get(key)
    if(!refresh&&hit&&hit.until>this.now())return hit.rows
    const {bin,config,until,check}=await this.context()
    if(item&&!vault)throw new VaultError('reference')
    if(config.mode==='connect'&&!item)throw new VaultError('needReference')
    const kind=item?'field':vault?'item':'vault'
    const args=item?['item','get',item,'--vault',vault!]:vault?['item','list','--vault',vault]:['vault','list']
    const result=rows(await run(bin,[...args,'--format=json'],config,until),kind)
    check()
    if(this.cache.size>=64)this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(key,{rows:result,until:this.now()+300000})
    return result
  }
}
