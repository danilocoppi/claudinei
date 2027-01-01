import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID,scrypt} from 'node:crypto'
import {closeSync,constants as C,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import type {VaultInfo} from '../../shared/vault.js'
import type {Db} from './db.js'

type Box={nonce:string;ciphertext:string;tag:string}
export type Meta=Omit<VaultInfo,'last'|'changed'>&{pins:(string|null)[]}
export type Row={meta:Meta;box:Box}
const profile={N:131072,r:8,p:2}
type Header={format:1;id:string;kdf:typeof profile&{salt:string}}
type Data={header:Header;wrapped:Box;rows:Row[];manifest:Box}
const hash=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex')
const bad=():never=>{throw Error('integrity')}
const maxFile=8*1024*1024
const aad=(data:object)=>Buffer.from(JSON.stringify(data))
export function seal(key:Buffer,value:Buffer,meta:object):Box{
  const nonce=randomBytes(12)
  const c=createCipheriv('aes-256-gcm',key,nonce)
  c.setAAD(aad(meta))
  return {nonce:nonce.toString('base64'),ciphertext:Buffer.concat([c.update(value),c.final()]).toString('base64'),tag:c.getAuthTag().toString('base64')}
}
export function unseal(key:Buffer,box:Box,meta:object){
  const nonce=Buffer.from(box.nonce,'base64')
  if(nonce.length!==12)return bad()
  const c=createDecipheriv('aes-256-gcm',key,nonce,{authTagLength:16})
  c.setAAD(aad(meta))
  c.setAuthTag(Buffer.from(box.tag,'base64'))
  const buf=c.update(box.ciphertext,'base64')
  try{c.final();return buf}catch{buf.fill(0);return bad()}
}
const params=()=>({...profile,salt:randomBytes(32).toString('base64')})
async function derive(pass:Buffer,{N,r,p,salt}:Header['kdf']){
  // Só perfis conhecidos, antes de alocar memória por indicação do arquivo.
  if(N!==131072||r!==8||p!==2||Buffer.from(salt,'base64').length!==32)return bad()
  return new Promise<Buffer>((ok,fail)=>scrypt(pass,Buffer.from(salt,'base64'),32,{N,r,p,maxmem:160*1024*1024},
    (e,b)=>e?fail(e):ok(b)))
}
function check(s:ReturnType<typeof fstatSync>,dir=false){
  if(s.uid!==process.getuid?.()||(Number(s.mode)&0o7777)!==(dir?0o700:0o600)||
    (dir?!s.isDirectory():!s.isFile()||s.nlink!==1||s.size>maxFile))bad()
}
const fingerprint=(d:Omit<Data,'manifest'>)=>({format:1,id:d.header.id,rows:hash(JSON.stringify(d.rows))})
// O pragma é da conexão. A janela é síncrona e não atravessa await.
// A entrega de um fluxo já abre sua transação externa com a mesma proteção.
export function vaultWrite<T>(db:Db,fn:()=>T):T{
  if(db.inTransaction)return fn()
  const previous=Number(db.pragma('synchronous',{simple:true}))
  if(previous>=2)return fn()
  db.pragma('synchronous=FULL')
  try{return fn()}finally{db.pragma('synchronous='+previous)}
}
type Anchor={current:string|null;pending:string|null}
// A transação serializa processos diferentes. O SQLite guarda dois resumos,
// nunca um segredo ou um embrulho antigo. Um rename interrompido é concluído
// apenas se o conteúdo for exatamente o da intenção persistida.
export class VaultFile {
  readonly directory:string
  readonly path:string
  private master?:Buffer
  private version:string|null=null
  private epoch=0
  private review?:{key:Buffer;identity:string;ticket:string;owner:number;timer:NodeJS.Timeout;expires:number}
  private get staging(){return this.path+'.next'}
  constructor(private db:Db,dir?:string){
    this.directory=resolve(dir??db.name+'.vault')
    this.path=join(this.directory,'vault.json')
    db.exec('CREATE TABLE IF NOT EXISTS vault_anchor(id INTEGER PRIMARY KEY,current TEXT,pending TEXT)')
  }
  get open(){return !!this.master}
  lock(){
    this.epoch++
    this.master?.fill(0);this.master=undefined
    if(this.review){clearTimeout(this.review.timer);this.review.key.fill(0);this.review=undefined}
  }
  key(){if(!this.master)throw Error('locked');return this.master}
  private dir(create=false){
    if(this.db.memory&&this.directory===resolve(this.db.name+'.vault')||process.platform==='win32')bad()
    let info=lstatSync(this.directory,{throwIfNoEntry:false})
    if(!info&&create){
      mkdirSync(this.directory,{mode:0o700})
      const parent=openSync(dirname(this.directory),C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW)
      try{fsyncSync(parent)}finally{closeSync(parent)}
      info=lstatSync(this.directory)
    }
    if(!info)return false
    check(info,true)
    if(realpathSync(this.directory)!==this.directory)bad()
    return true
  }
  private sync(){
    const fd=openSync(this.directory,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW)
    try{check(fstatSync(fd),true);fsyncSync(fd)}finally{closeSync(fd)}
  }
  private read(path:string){
    const s=lstatSync(path,{throwIfNoEntry:false})
    if(!s)return
    check(s)
    const fd=openSync(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)
    try{check(fstatSync(fd));return readFileSync(fd)}finally{closeSync(fd)}
  }
  private anchor(){
    return this.db.prepare('SELECT current,pending FROM vault_anchor WHERE id=1').get() as Anchor|undefined
  }
  // Apenas para o diagnóstico do administrador. Nunca mude o modo de
  // um caminho recebido do disco e nunca entre numa pasta insegura.
  permissions(){
    for(const path of [this.directory,this.path,this.staging]){
      const folder=path===this.directory
      const s=lstatSync(path,{throwIfNoEntry:false})
      if(!s)continue
      if(s.uid!==process.getuid?.()||realpathSync(path)!==path||
        (folder?!s.isDirectory():!s.isFile()||s.nlink!==1))return bad()
      const mode=s.mode&0o7777
      if(mode!==(folder?0o700:0o600))return {folder,path,mode:mode.toString(8).padStart(4,'0')}
    }
  }
  private recover(diagnose=false){
    let anchor=this.anchor()
    const found=this.dir()
    let raw=found?this.read(this.path):undefined
    let sum=raw?hash(raw):null
    const next=found?this.read(this.staging):undefined
    if(anchor?.pending){
      if(sum===anchor.current&&next&&hash(next)===anchor.pending){
        renameSync(this.staging,this.path)
        raw=next;sum=anchor.pending
      }
      if(sum===anchor.pending){
        this.sync()
        this.db.prepare('UPDATE vault_anchor SET current=pending,pending=NULL WHERE id=1').run()
        anchor={current:sum,pending:null}
      }
    }else if(next&&sum===(anchor?.current??null))unlinkSync(this.staging)
    const mismatch=!!anchor?.pending||(anchor?.current??null)!==sum
    if(this.master&&(this.version!==sum||mismatch))this.lock()
    this.version=sum
    const identity=JSON.stringify([sum,anchor])
    let data:Data|undefined
    if(raw){
      try{
        const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)) as Data
        if(parsed.header?.format!==1||!parsed.header.kdf||!parsed.wrapped||!parsed.manifest||
          !Array.isArray(parsed.rows)||parsed.rows.length>256||parsed.rows.some(r=>!r?.meta||!r.box))bad()
        data=parsed
      }catch{
        if(!diagnose)return bad()
        this.lock()
        return {identity,mismatch,data:undefined,damaged:true}
      }
    }
    return {identity,mismatch,data,damaged:false}
  }
  inspect(diagnose=false){
    try{
      const read=this.db.transaction(()=>this.recover(diagnose))
      if(!this.anchor()?.pending)return read.immediate()
      return vaultWrite(this.db,()=>read.immediate())
    }catch{this.lock();return bad()}
  }
  private load(){
    const s=this.inspect()
    if(s.mismatch)return bad()
    return s.data
  }
  accept(ticket:string,owner:number){
    const q=this.review
    if(!q||q.owner!==owner||q.ticket!==ticket||q.expires<=Date.now())throw Error('changed')
    try{
      vaultWrite(this.db,()=>this.db.transaction(()=>{
        const state=this.recover()
        if(!state.mismatch||!state.data||state.identity!==q.identity)throw Error('changed')
        this.db.prepare('INSERT OR REPLACE INTO vault_anchor VALUES(1,?,NULL)').run(this.version)
      }).immediate())
      clearTimeout(q.timer)
      this.review=undefined
      this.master=q.key
    }catch(e){this.lock();throw e}
  }
  erase(identity:string){
    return vaultWrite(this.db,()=>this.db.transaction(()=>{
      const state=this.recover(true)
      if(state.identity!==identity)throw Error('changed')
      this.lock()
      const backup=state.damaged?this.path+'.'+randomUUID()+'.bak':undefined
      if(this.dir()){
        if(this.read(this.staging))unlinkSync(this.staging)
        if(backup)renameSync(this.path,backup)
        else if(this.read(this.path))unlinkSync(this.path)
        this.sync()
      }
      this.db.prepare('DELETE FROM vault_anchor WHERE id=1').run()
      this.version=null
      return backup
    }).immediate())
  }
  private save(version:string|null,key:Buffer,body:Omit<Data,'manifest'>){
    const raw=JSON.stringify({...body,manifest:seal(key,Buffer.alloc(0),fingerprint(body))})
    if(Buffer.byteLength(raw)>maxFile)throw Error('full')
    if(this.db.inTransaction)throw Error('busy')
    vaultWrite(this.db,()=>this.db.transaction(()=>{
      if(this.recover().mismatch||version!==this.version)throw Error('changed')
      this.dir(true)
      const fd=openSync(this.staging,C.O_CREAT|C.O_EXCL|C.O_WRONLY|C.O_NOFOLLOW,0o600)
      try{check(fstatSync(fd));writeFileSync(fd,raw);fsyncSync(fd)}finally{closeSync(fd)}
      this.sync()
      this.db.prepare('INSERT OR REPLACE INTO vault_anchor VALUES(1,?,?)').run(version,hash(raw))
    }).immediate())
    this.version=hash(raw)
    this.load()
    if(this.version!==hash(raw))throw Error('changed')
  }
  get created(){return !!this.load()}
  rows(){return this.load()?.rows??[]}
  write(rows:Row[]){
    const version=this.version,d=this.load()
    if(!d||this.version!==version)throw Error('changed')
    this.save(version,this.key(),{header:d.header,wrapped:d.wrapped,rows})
  }
  async create(pass:Buffer,allowed=()=>true){
    const epoch=this.epoch
    const header:Header={format:1,id:randomUUID(),kdf:params()}
    const wrapping=await derive(pass,header.kdf)
    const key=randomBytes(32)
    try{
      if(epoch!==this.epoch||!allowed())throw Error('changed')
      this.save(null,key,{header,wrapped:seal(wrapping,key,header),rows:[]})
      this.master=key
    }finally{wrapping.fill(0);if(this.master!==key)key.fill(0)}
  }
  private async verify(pass:Buffer,d:Data){
    const wrapping=await derive(pass,d.header.kdf)
    let key:Buffer
    try{key=unseal(wrapping,d.wrapped,d.header)}catch{throw Error('password')}
    finally{wrapping.fill(0)}
    try{
      unseal(key,d.manifest,fingerprint(d))
      for(const row of d.rows)unseal(key,row.box,row.meta).fill(0)
      return key
    }catch{key.fill(0);return bad()}
  }
  async unlock(pass:Buffer,allowed=()=>true,owner=0){
    const {data:d,identity,mismatch}=this.inspect()
    if(!d)throw Error('missing')
    const epoch=this.epoch,key=await this.verify(pass,d)
    try{
      if(this.inspect().identity!==identity||epoch!==this.epoch||!allowed())throw Error('changed')
      this.lock()
      if(mismatch){
        const ticket=randomUUID(),at=lstatSync(this.path).mtimeMs
        const timer=setTimeout(()=>this.lock(),120000).unref()
        this.review={ticket,key,owner,identity,timer,expires:Date.now()+120000}
        return {ticket,count:d.rows.length,at}
      }
      this.master=key
    }finally{if(this.master!==key&&this.review?.key!==key)key.fill(0)}
  }
  async rewrap(pass:Buffer,next:Buffer,allowed=()=>true){
    const d=this.load(),version=this.version,epoch=this.epoch
    if(!d||!this.open)throw Error('locked')
    const key=await this.verify(pass,d)
    try{
      const header={...d.header,kdf:params()}
      const wrapping=await derive(next,header.kdf)
      try{
        if(epoch!==this.epoch||!allowed())throw Error('changed')
        this.save(version,key,{header,wrapped:seal(wrapping,key,header),rows:d.rows})
      }finally{wrapping.fill(0)}
    }finally{key.fill(0)}
  }
}
