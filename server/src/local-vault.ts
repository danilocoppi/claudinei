import {normalizePrivateKey} from '../../shared/vault.js'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {accessSync,constants,lstatSync,realpathSync,statSync} from 'node:fs'
import {delimiter,isAbsolute,join} from 'node:path'
import {z} from 'zod'
import type {Db} from './db.js'
import {VaultFile,vaultWrite,seal,unseal,type Meta} from './vault-file.js'
import type {VaultStatus,VaultUse,VaultInfo} from '../../shared/vault.js'
import {credentialName,safeMetadata} from './private-command.js'
import {privateHttp} from './private-http.js'

function createSchemas() {
  const text=z.string().min(1).max(8192).refine(s=>!s.includes('\0')&&!s.includes('\uFFFD'))
  const program=z.string().trim().min(1).max(1024).regex(/^[^\p{C}]+$/u)
  const update=z.strictObject({id:z.string().uuid(),revision:z.number().int().positive()})
  const usage=z.discriminatedUnion('kind',[
    z.strictObject({kind:z.literal('command'),program,args:z.array(z.string().max(4096)).max(127).optional()}),
    z.strictObject({kind:z.literal('http'),method:privateHttp.shape.method,url:privateHttp.shape.url,below:z.boolean().optional()}),
    z.strictObject({kind:z.literal('browser'),origin:z.string().max(1024).refine(s=>{
      const u=URL.parse(s)
      return !!u&&u.origin===s&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))
    })}),
  ])
  const save=z.strictObject({...update.partial().shape,action:z.literal('save'),name:credentialName,
    kind:z.enum(['token','login','file','totp']),label:program.max(100),
    projects:z.array(z.number().int().positive()).min(1).max(100),
    anonymous:z.boolean().optional(),uses:z.array(usage).max(32),value:text.optional(),username:text.optional()})
  const password=text.max(1024),hours=z.union([z.literal(1),z.literal(8)]).optional()
  const action=z.discriminatedUnion('action',[
    z.strictObject({action:z.literal('status')}),z.strictObject({action:z.literal('lock')}),
    z.strictObject({action:z.literal('previewReset')}),
    z.strictObject({action:z.literal('reset'),ticket:z.string().uuid(),confirm:z.enum(['APAGAR','DELETE','BORRAR'])}),
    z.strictObject({action:z.literal('accept'),ticket:z.string().uuid()}),
    z.strictObject({action:z.literal('create'),password,repeat:password,hours}),
    z.strictObject({action:z.literal('unlock'),password,hours}),
    z.strictObject({action:z.literal('change'),current:password,password,repeat:password}),
    z.strictObject({action:z.literal('renew'),...update.shape,index:z.number().int().min(0).max(31),stamp:z.string().regex(/^[a-f0-9]{64}$/)}),
    z.strictObject({action:z.literal('delete'),...update.shape}),save,
  ])
  return { save, action }
}
let cached: ReturnType<typeof createSchemas> | undefined
const schemas = () => cached ??= createSchemas()

function fail(code='invalid'):never{throw Error(code)}
// O código é efêmero. O endereço e a semente nunca são entregues ao consumidor.
export function totp(value:Buffer,at:number){
  const u=URL.parse(value.toString())
  if(!u||u.protocol!=='otpauth:'||u.host!=='totp'||u.username||u.password)return fail()
  const q=u.searchParams
  const digits=Number(q.get('digits')??6),period=Number(q.get('period')??30)
  const alg=(q.get('algorithm')??'SHA1').toLowerCase()
  const base=(q.get('secret')??'').toUpperCase().replace(/=+$/,'')
  if(!['sha1','sha256','sha512'].includes(alg)||![6,8].includes(digits)||!Number.isInteger(period)||period<1||period>300||
    !/^[A-Z2-7]{16,256}$/.test(base)||q.getAll('secret').length!==1||[1,3,6].includes(base.length%8))return fail()
  const key=Buffer.alloc(Math.floor(base.length*5/8)),step=Buffer.alloc(8)
  try{
    let n=0,bits=0,i=0
    for(const x of base){
      n=(n<<5)|'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x)
      bits+=5
      if(bits>=8){bits-=8;key[i++]=(n>>>bits)&255}
    }
    step.writeBigUInt64BE(BigInt(Math.floor(at/1000/period)))
    const mac=createHmac(alg,key).update(step).digest()
    const result=(mac.readUInt32BE(mac[mac.length-1]&15)&0x7fffffff)%10**digits
    mac.fill(0)
    return Buffer.from(String(result).padStart(digits,'0'))
  }finally{key.fill(0)}
}
function executable(use:Extract<VaultUse,{kind:'command'}>){
  const p=use.program
  if(!isAbsolute(p)&&(/[\\/]/.test(p)||p==='.'||p==='..'))return fail('program')
  const paths=isAbsolute(p)?[p]:(process.env.PATH??'').split(delimiter).map(d=>isAbsolute(d)?join(d,p):'')
  for(const path of paths){
    if(!path)return fail('program')
    try{accessSync(path,constants.X_OK)}catch{continue}
    if(!lstatSync(path).isFile()||realpathSync(path)!==path)return fail('program')
    const s=statSync(path,{bigint:true})
    const stamp=createHash('sha256').update([path,s.dev,s.ino,s.ctimeNs,s.size].join('\0')).digest('hex')
    return {path,stamp,at:Number(s.ctimeMs)}
  }
  return fail('program')
}
function pin(use:VaultUse){
  return use.kind==='command'?executable(use).stamp:null
}
function programChanges(meta:Meta){
  const changes:NonNullable<VaultInfo['changed']>=[]
  meta.uses.forEach((use,index)=>{
    if(use.kind!=='command')return
    try{
      const current=executable(use)
      if(current.stamp!==meta.pins[index])changes.push({index,...current})
    }catch{changes.push({index})}
  })
  return changes.length?changes:undefined
}
function routePath(raw:string){
  if(!privateHttp.shape.url.safeParse(raw).success)return
  const u=new URL(raw)
  // A URL conserva bytes escapados, inclusive sequências UTF-8 inválidas.
  try{decodeURIComponent(u.pathname)}catch{return}
  // URL já normaliza pontos. A validação acima exige que a forma original
  // seja canônica. Excluir também separadores/dupla decodificação no destino.
  if(/\/\/|\.\.|%(?:2e|2f|5c|25|0[0-9a-f]|1[0-9a-f]|7f)/i.test(u.pathname))return
  return u
}
function httpAllowed(use:Extract<VaultUse,{kind:'http'}>,request:Extract<VaultUse,{kind:'http'}>){
  if(use.method!==request.method)return false
  if(!use.below)return use.url===request.url
  const base=routePath(use.url),target=routePath(request.url)
  if(!base||!target||base.origin!==target.origin||base.search)return false
  return target.pathname===base.pathname||target.pathname.startsWith(base.pathname.replace(/\/$/,'')+'/')
}
function permission(meta:Meta,request:VaultUse){
  const i=meta.uses.findIndex(u=>{
    if(request.kind==='command'&&u.kind==='command')return u.program===request.program&&
      (u.args===undefined||JSON.stringify(u.args)===JSON.stringify(request.args??[]))
    if(request.kind==='http'&&u.kind==='http')return httpAllowed(u,request)
    return request.kind==='browser'&&u.kind==='browser'&&request.origin===u.origin
  })
  if(i<0)return 'denied'
  try{return meta.pins[i]===pin(request)?'allowed':'program'}catch{return 'program'}
}
function accepts(meta:Meta,request:VaultUse){
  return permission(meta,request)==='allowed'
}
export function operationUse(op:{operation:'command';argv:string[]}|{operation:'http';method:string;url:string}|{operation:'github_repo';repo:string}):VaultUse{
  if(op.operation==='github_repo')return {kind:'http',method:'GET',url:'https://api.github.com/repos/'+op.repo}
  return op.operation==='command'?{kind:'command',program:op.argv[0],args:op.argv.slice(1)}:
    {kind:'http',url:op.url,method:op.method}
}

type Resolve={project:number;owner:number;via:'browser'|'card'|'workflow';requester?:string;name:string;use:VaultUse;id?:string}
export type Credential={value:Buffer;username?:Buffer;anonymous?:boolean}
export class LocalVault{
  private file:VaultFile
  private busy=false
  private reset?:{owner:number;ticket:string;identity:string;expires:number}
  private reviewHours?:number
  private until?:number
  private timer?:NodeJS.Timeout
  private leases=new Set<Buffer>()
  constructor(private db:Db,private project:(id:number)=>boolean,private now=Date.now,private notify=()=>{},dir?:string){
    this.file=new VaultFile(db,dir)
    db.exec(`CREATE TABLE IF NOT EXISTS vault_throttle(id INTEGER PRIMARY KEY, failures INTEGER, retry INTEGER);
      CREATE TABLE IF NOT EXISTS vault_last(id TEXT PRIMARY KEY,at INTEGER,owner INTEGER,project INTEGER,via TEXT);
      CREATE TABLE IF NOT EXISTS vault_browser_last(id TEXT PRIMARY KEY REFERENCES vault_last(id) ON DELETE CASCADE,origin TEXT,requester TEXT)`)
  }
  private listeners=new Set<()=>void>()
  onRevoke(fn:()=>void){
    this.listeners.add(fn)
    return ()=>{this.listeners.delete(fn)}
  }
  private revoke(){
    for(const fn of this.listeners)fn()
    for(const b of this.leases)b.fill(0)
    this.leases.clear()
    this.notify()
  }
  lock(){
    this.reset=undefined
    this.reviewHours=undefined
    clearTimeout(this.timer)
    this.until=undefined
    this.file.lock()
    this.revoke()
  }
  get open(){
    if(this.file.open&&(process.env.CLAUDINEI_VAULT==='0'||(this.until!==undefined&&this.now()>=this.until)))this.lock()
    return this.file.open
  }
  get retryAfterMs(){return this.throttle().wait}
  private throttle(){
    const row=this.db.prepare('SELECT failures,retry FROM vault_throttle WHERE id=1').get() as {failures:number;retry:number}|undefined
    const failures=row?.failures??0
    const wait=Math.min(300000,Math.max(0,(row?.retry??0)-this.now()))
    if(wait&&row!.retry>this.now()+wait)vaultWrite(this.db,()=>this.db.prepare('UPDATE vault_throttle SET retry=? WHERE id=1').run(this.now()+wait))
    return {failures,wait}
  }
  private rows(){
    if(process.env.CLAUDINEI_VAULT==='0')return fail('disabled')
    const was=this.file.open
    try{return this.file.rows()}finally{if(was&&!this.file.open)this.lock()}
  }
  status():VaultStatus{
    if(process.env.CLAUDINEI_VAULT==='0')return fail('disabled')
    const was=this.file.open
    let state
    try{state=this.file.inspect(true)}catch(e){
      const permissions=this.file.permissions()
      if(!permissions)throw e
      return {created:true,open:false,items:[],retry:0,permissions}
    }finally{if(was&&!this.file.open)this.lock()}
    const {data,mismatch,damaged}=state
    if(damaged)return {created:true,open:false,items:[],retry:0,damaged:true}
    const open=this.open,rows=data?.rows??[]
    const last=this.db.prepare('SELECT at,owner,project,via,origin,requester FROM vault_last LEFT JOIN vault_browser_last USING(id) WHERE id=?')
    return {created:!!data||mismatch,missing:!data&&mismatch||undefined,open,until:open?this.until:undefined,retry:this.throttle().wait,
      items:open?rows.map(({meta})=>{
        const {pins,...m}=meta
        return {...m,changed:programChanges(meta),last:last.get(m.id) as VaultInfo['last']}
      }):[]}
  }
  names(project:number,use?:VaultUse){
    if(process.env.CLAUDINEI_VAULT==='0')return []
    return this.rows().filter(r=>r.meta.projects.includes(project)).map(({meta})=>{
      let permitted=false
      try{permitted=!!use&&accepts(meta,use)}catch{/* Não habilitar um executável que mudou. */}
      return {name:meta.name,id:meta.id,label:meta.label,revision:meta.revision,shared:meta.projects.length>1,permitted}
    })
  }
  permission(project:number,name:string,use:VaultUse){
    const row=this.rows().find(r=>r.meta.name===name)
    if(!row)return 'missing'
    if(!row.meta.projects.includes(project))return 'denied'
    if(!this.open)return 'locked'
    return permission(row.meta,use)
  }
  check(project:number,name:string,use:VaultUse){
    const row=this.rows().find(x=>x.meta.name===name&&x.meta.projects.includes(project))
    return !!row&&accepts(row.meta,use)
  }
  private persist(x:z.infer<ReturnType<typeof schemas>['save']>){
    if(!this.open)return fail('locked')
    const rows=this.rows(),old=rows.find(v=>v.meta.id===x.id)
    if((x.id||x.revision)&&(!old||old.meta.revision!==x.revision||old.meta.kind!==x.kind))return fail('changed')
    if(!old&&rows.length>=256)return fail('full')
    if(rows.some(v=>v!==old&&v.meta.name===x.name))return fail('duplicate')
    if(!x.projects.every(this.project)||new Set(x.projects).size!==x.projects.length||
      !safeMetadata({name:x.name,label:x.label})||!x.uses.every(use=>safeMetadata(use)))return fail()
    if(x.uses.some(u=>u.kind==='http'&&u.below&&(!routePath(u.url)||u.url.includes('?'))))return fail()
    if(x.anonymous&&x.kind!=='file')return fail()
    for(const p of x.projects){
      if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='private_credentials'").get()&&
        this.db.prepare('SELECT 1 FROM private_credentials WHERE project_id=? AND name=?').get(p,x.name))return fail('duplicate')
    }
    const meta:Meta={id:old?.meta.id??randomUUID(),revision:(old?.meta.revision??0)+1,name:x.name,
      label:x.label,kind:x.kind,anonymous:x.anonymous??old?.meta.anonymous,uses:x.uses,projects:x.projects,pins:x.uses.map(use=>{
        // Renomear ou adicionar outro uso não aprova um executável atualizado.
        const idx=old?.meta.uses.findIndex(u=>u.kind==='command'&&use.kind==='command'&&u.program===use.program)
        return idx!==undefined&&idx>=0?old!.meta.pins[idx]:pin(use)
      }),created:old?.meta.created??this.now(),
      updated:x.value?this.now():old?.meta.updated??this.now()}
    if((x.username!==undefined)!==(x.kind==='login'&&!!x.value))return fail()
    const key=this.file.key()
    if(x.kind==='file'&&x.value)x.value=normalizePrivateKey(x.value)
    const data=x.value?Buffer.alloc(Buffer.byteLength(x.value)+(x.username?Buffer.byteLength(x.username)+1:0)):
      old?unseal(key,old.box,old.meta):fail()
    if(x.value)data.write(x.value,x.username?data.write(x.username)+1:0)
    try{
      if(meta.kind==='totp')totp(data,this.now()).fill(0)
      const box=seal(key,data,meta)
      this.file.write([...rows.filter(v=>v!==old),{meta,box}])
    }finally{data.fill(0)}
    this.revoke()
  }
  storeFromCard(name:string,project:number,use:VaultUse,value:string){
    this.persist(schemas().save.parse({action:'save',name,kind:'token',label:name,projects:[project],uses:[use],value}))
  }
  permit(project:number,name:string,id:string,revision:number,use:VaultUse){
    const old=this.rows().find(r=>r.meta.id===id&&r.meta.name===name&&r.meta.projects.includes(project))?.meta
    if(!old||old.projects.length!==1||old.revision!==revision)return fail('changed')
    this.persist(schemas().save.parse({action:'save',name,id,revision,projects:old.projects,label:old.label,kind:old.kind,uses:[...old.uses,use]}))
  }
  field(q:Resolve,field:string,reserved?:Set<string>){
    return this.resolveCredential(q,({username,value,anonymous})=>{
      if(anonymous)reserved?.add(field)
      return (username&&/(^|_)(user|username|login|email)$/i.test(field)?username:value).toString()
    })
  }
  // O callback deve consumir os buffers durante a chamada, sem devolvê-los ao cliente.
  resolveCredential<T>(q:Resolve,consume:(secret:Credential)=>T):T{
    if(!this.open)return fail('locked')
    const row=this.rows().find(r=>r.meta.name===q.name&&r.meta.projects.includes(q.project))
    if(!row||!this.project(q.project)||q.id&&q.id!==row.meta.id||!accepts(row.meta,q.use))return fail('forbidden')
    const payload=unseal(this.file.key(),row.box,row.meta)
    const buffers=[payload]
    const release=()=>{for(const b of buffers){b.fill(0);this.leases.delete(b)}}
    try{
      const user=row.meta.kind==='login'?payload.indexOf(0):-1
      const value=row.meta.kind==='totp'?totp(payload,this.now()):payload.subarray(user+1)
      buffers.push(value)
      for(const b of buffers)this.leases.add(b)
      vaultWrite(this.db,()=>{
        this.db.prepare('INSERT OR REPLACE INTO vault_last VALUES(?,?,?,?,?)').run(row.meta.id,this.now(),q.owner,q.project,q.via)
        if(q.use.kind==='browser')this.db.prepare('INSERT OR REPLACE INTO vault_browser_last VALUES(?,?,?)').run(row.meta.id,q.use.origin,q.requester??null)
      })
      const res=consume({value,anonymous:row.meta.kind!=='file'||row.meta.anonymous,username:user>=0?payload.subarray(0,user):undefined})
      if(res instanceof Promise)return res.finally(release) as T
      release()
      return res
    }catch(e){release();throw e}
  }
  private expire(hours?:number){
    clearTimeout(this.timer)
    this.until=hours?this.now()+hours*3600000:undefined
    if(hours)this.timer=setTimeout(()=>this.lock(),hours*3600000).unref()
  }
  async act(raw:unknown,allowed=()=>true,owner=0):Promise<VaultStatus>{
    const parsed=schemas().action.safeParse(raw)
    if(!parsed.success)return fail()
    const x=parsed.data
    if(!allowed()||process.env.CLAUDINEI_VAULT==='0')return fail('disabled')
    if(x.action==='status')return this.status()
    if(x.action==='lock'){this.lock();return this.status()}
    if(this.busy)return fail('busy')
    if(x.action==='previewReset'){
      const status=this.status()
      const {identity,data}=this.file.inspect(true)
      if(!status.created)return fail('changed')
      const ticket=randomUUID()
      this.reset={ticket,owner,identity,expires:this.now()+120000}
      const names=data?.rows.map(row=>credentialName.parse(row.meta.name))??[]
      return {...status,reset:{ticket,names}}
    }
    if(x.action==='reset'){
      const q=this.reset
      if(!q||q.ticket!==x.ticket||q.owner!==owner||q.expires<=this.now())return fail('changed')
      const backup=this.file.erase(q.identity)
      this.lock()
      vaultWrite(this.db,()=>this.db.exec('DELETE FROM vault_last; DELETE FROM vault_throttle'))
      return {...this.status(),backup}
    }
    if(x.action==='accept'){
      this.file.accept(x.ticket,owner)
      vaultWrite(this.db,()=>this.db.prepare('DELETE FROM vault_throttle').run())
      this.expire(this.reviewHours)
      this.revoke()
      return this.status()
    }
    if(x.action==='save'){this.persist(x);return this.status()}
    if(x.action==='renew'){
      if(!this.open)return fail('locked')
      const rows=this.rows(),row=rows.find(v=>v.meta.id===x.id&&v.meta.revision===x.revision)
      const use=row?.meta.uses[x.index]
      if(!row||use?.kind!=='command'||pin(use)!==x.stamp||row.meta.pins[x.index]===x.stamp)return fail('changed')
      const key=this.file.key(),data=unseal(key,row.box,row.meta)
      try{
        row.meta.pins[x.index]=x.stamp
        row.meta.revision++
        row.box=seal(key,data,row.meta)
        this.file.write(rows)
      }finally{data.fill(0)}
      this.revoke()
      return this.status()
    }
    if(x.action==='delete'){
      if(!this.open)return fail('locked')
      const rows=this.rows(),keep=rows.filter(v=>v.meta.id!==x.id||v.meta.revision!==x.revision)
      if(rows.length===keep.length)return fail('changed')
      this.file.write(keep)
      vaultWrite(this.db,()=>this.db.prepare('DELETE FROM vault_last WHERE id=?').run(x.id))
      this.revoke()
      return this.status()
    }
    if(x.action==='create'&&this.file.created)return fail('changed')
    if(x.action==='change'&&!this.open)return fail('locked')
    if(x.action==='unlock'&&this.open)return fail('changed')
    const {wait,failures}=this.throttle()
    if(wait)return fail('slow')
    const pass=Buffer.from(x.password)
    const confirmation='repeat' in x?Buffer.from(x.repeat):undefined
    const current='current' in x?Buffer.from(x.current):undefined
    this.busy=true
    try{
      if(confirmation){
        if(pass.length!==confirmation.length||!timingSafeEqual(pass,confirmation))return fail('mismatch')
        if([...x.password.trim()].length<14||new Set(x.password).size<4)return fail('weak')
      }
      if(current)await this.file.rewrap(current,pass,()=>allowed()&&this.open)
      else if(x.action==='create')await this.file.create(pass,allowed)
      else{
        const recovery=await this.file.unlock(pass,allowed,owner)
        if(recovery){
          this.reviewHours='hours' in x?x.hours:undefined
          return {...this.status(),recovery}
        }
      }
      vaultWrite(this.db,()=>this.db.prepare('DELETE FROM vault_throttle').run())
      if(x.action!=='change')this.expire(x.hours)
      this.revoke()
      return this.status()
    }catch(e){
      if(e instanceof Error&&e.message==='password'){
        const delay=Math.min(300000,1000*2**Math.min(9,failures))
        vaultWrite(this.db,()=>this.db.prepare('INSERT OR REPLACE INTO vault_throttle VALUES(1,?,?)').run(failures+1,this.now()+delay))
      }
      throw e
    }finally{this.busy=false;pass.fill(0);confirmation?.fill(0);current?.fill(0)}
  }
}

export function registerVaultRoute(app:FastifyInstance,vault:LocalVault,secure:(r:FastifyRequest)=>boolean){
  const allowed=(r:FastifyRequest)=>r.authUser?.kind==='user'&&!!r.authUser.isAdmin&&secure(r)
  app.post('/api/private/local-vault',{
    bodyLimit:128*1024,
    onRequest:async(r,reply)=>{
      reply.header('Cache-Control','no-store')
      if(!allowed(r))return reply.code(403).send()
    },
    errorHandler:(_e,_req,reply)=>reply.code(400).send({error:'invalid'})
  },async(r,reply)=>{
    const payload=r.body
    r.body=undefined
    try{
      if((payload as {action?:string})?.action==='badge')return {open:vault.open}
      const result=await vault.act(payload,()=>allowed(r),r.authUser?.kind==='user'?r.authUser.id:0)
      if(!allowed(r))return reply.code(403).send()
      return result
    }catch(error){
      if(!allowed(r))return reply.code(403).send()
      const code=error instanceof Error?error.message:'invalid'
      const safe=['integrity','locked','disabled','full','changed','duplicate','weak','mismatch','slow','busy','password','invalid','program']
      return reply.code(code==='slow'?429:400).send({error:safe.includes(code)?code:'integrity',
        retryAfterMs:code==='slow'||code==='password'?vault.retryAfterMs:undefined})
    }
  })
  app.addHook('preClose',async()=>vault.lock())
}
