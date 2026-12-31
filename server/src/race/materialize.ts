import {createHash} from 'node:crypto'
import {mkdir,writeFile,lstat,readFile,readlink,readdir,symlink} from 'node:fs/promises'
import {dirname,join,posix} from 'node:path'
import type {RaceRecipe} from '../../../shared/race.js'
import {git,GitError} from '../checkpoint/git.js'

interface BlobFile {name:string; oid:string; size:number; mode:number}
type Reference = BlobFile & {sha256:string; destination?:string; dependency:boolean}
export type Seal=Reference[]
const manifest='.claudinei/race.json'
const bad=()=>Error('tree')
const hash=(data:Buffer)=>createHash('sha256').update(data).digest('hex')
const decode=(data:Buffer)=>new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(data)

export function entries(raw:Buffer,r:RaceRecipe){
  const rows=decode(raw).split('\0').filter(Boolean)
  if(rows.length>25000)throw Error('limits')
  let bytes=0,blocks=0
  return rows.map(row=>{
    const m=/^(100644|100755|120000) blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(row)
    if(!m)throw bad()
    const [,kind,oid,length,name]=m
    if(name.includes('\\') || /[\x00-\x1f\x7f]/.test(name) || name.split('/').some(s=>!s || s==='.' || s==='..' || s.toLowerCase()==='.git'))throw bad()
    const mode=kind==='100755'?0o700:kind==='100644'?0o600:0
    if(!mode && !(r.dependencies && name.startsWith(r.dependencies+'/')))throw bad()
    const size=Number(length)
    bytes+=size
    blocks+=Math.ceil(size/4096)*4096
    if(bytes>56*1024*1024 || blocks>(r.limits.memoryMiB-64)*1024*1024)throw Error('limits')
    return {name,oid,size,mode}
  })
}

async function list(top:string,tree:string,r:RaceRecipe) {
  if(!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree))throw bad()
  try{
    const raw=await git(top,['--no-replace-objects','ls-tree','-rlz','--full-tree',tree],{maxBuffer:8*1024*1024})
    return entries(raw.stdout,r)
  }catch(e){if(e instanceof GitError && e.overflow)throw Error('limits');throw e}
}

async function blobs(top:string,files:BlobFile[],visit:(f:BlobFile,data:Buffer)=>Promise<void>|void,signal?:AbortSignal){
  for(let i=0;i<files.length;){
    signal?.throwIfAborted()
    const first=i
    let total=0
    while(i<files.length && total<4*1024*1024 && i-first<256)total+=files[i++].size
    const batch=files.slice(first,i)
    const {stdout}=await git(top,['--no-replace-objects','cat-file','--batch'],{
      maxBuffer:total+batch.length*128,input:batch.map(f=>f.oid+'\n').join('')
    })
    let pos=0
    const writes:Array<()=>Promise<void>>=[]
    for(const f of batch){
      signal?.throwIfAborted()
      const line=stdout.indexOf(10,pos)
      if(line<0 || stdout.toString('ascii',pos,line)!==f.oid+' blob '+f.size)throw bad()
      const data=stdout.subarray(line+1,line+1+f.size)
      pos=line+1+f.size
      if(stdout[pos++]!==10)throw bad()
      const prefix=data.subarray(0,128).toString('ascii')
      if(/^version https:\/\/git-lfs.github.com\/spec\/v1\r?\n/.test(prefix))throw Error('lfs')
      if(f.name.endsWith('.gitattributes') && /\bfilter=lfs\b/.test(data.toString()))throw Error('lfs')
      writes.push(async()=>{await visit(f,data)})
    }
    for(let n=0;n<writes.length;n+=32){
      signal?.throwIfAborted()
      const group=await Promise.allSettled(writes.slice(n,n+32).map(fn=>fn()))
      for(const result of group)if(result.status==='rejected')throw result.reason
    }
  }
}

// Links relativos só podem terminar num arquivo regular da própria
// dependência. Não seguir cadeias, nem aceitar uma saída intermediária.
function linkTarget(f:BlobFile,data:Buffer,r:RaceRecipe,files:Map<string,BlobFile>){
  const target=decode(data),prefix=r.dependencies+'/'
  let dir=posix.dirname(f.name)
  if(!target || target.startsWith('/') || /[\\\x00-\x1f]/.test(target))throw Error('dependencies')
  for(const part of target.split('/')){
    dir=posix.join(dir,part)
    if(dir!==r.dependencies && !dir.startsWith(prefix))throw Error('dependencies')
  }
  if(!files.get(dir)?.mode)throw Error('dependencies')
  return target
}

export async function freezeReferences(top:string,r:RaceRecipe,paths:string[]):Promise<Seal>{
  const files=await list(top,r.head,r), byName=new Map(files.map(f=>[f.name,f]))
  const required=new Set([...paths,manifest])
  for(const name of required)if(!byName.get(name)?.mode)throw Error('reference')
  if(r.dependencies && !files.some(f=>f.name.startsWith(r.dependencies+'/')))throw Error('dependencies')
  const seal:Seal=[]
  await blobs(top,files,(f,data)=>{
    const dependency=!!r.dependencies && f.name.startsWith(r.dependencies+'/')
    if(!dependency && !required.has(f.name))return
    if(dependency && required.has(f.name))throw Error('dependencies')
    const destination=f.name===manifest?undefined:dependency?f.name.slice(r.dependencies!.length+1):
      r.directory==='.'?f.name:f.name.slice(r.directory.length+1)
    if(destination==='.hosts'||destination==='.passwd')throw bad()
    if(!f.mode)linkTarget(f,data,r,byName)
    seal.push({...f,sha256:hash(data),dependency,destination})
  })
  return seal
}

export async function prepareCheck(top:string,root:string,tree:string,r:RaceRecipe,signal:AbortSignal,seal:Seal){
  const job={recipe:join(root,'recipe'),solution:join(root,'input'),dependencies:join(root,'dependencies'),dependencyPath:r.dependencies}
  for(const dir of [job.recipe,job.solution,job.dependencies])await mkdir(dir,{mode:0o700})
  const files=await list(top,tree,r)
  const candidate=new Map(files.map(f=>[f.name,f]))
  const expected=new Map(seal.map(f=>[f.name,f]))
  const changedReferences=seal.some(f=>candidate.get(f.name)?.oid!==f.oid || candidate.get(f.name)?.mode!==f.mode) ||
    !!r.dependencies && files.some(f=>f.name.startsWith(r.dependencies+'/')&&!expected.has(f.name))
  const mounted=new Map<string,{digest:string;mode:number}>()
  async function write(path:string,data:Buffer,mode:number){
    await mkdir(dirname(path),{recursive:true,mode:0o700})
    if(mode)await writeFile(path,data,{flag:'wx',mode})
    else await symlink(decode(data),path)
  }
  // Cada objeto é conferido contra o conteúdo fixado na largada, não
  // apenas contra o identificador que o próprio Git informou.
  await blobs(top,seal,(file,data)=>{
    const f=expected.get(file.name)!
    if(f.sha256!==hash(data))throw Error('reference')
    if(!f.destination)return
    const path=join(f.dependency?job.dependencies:job.recipe,f.destination)
    mounted.set(path,{digest:f.sha256,mode:f.mode})
    return write(path,data,f.mode)
  },signal)
  for(const [name,value] of [['.hosts','127.0.0.1 localhost\n'],['.passwd','test:x:'+process.getuid?.()+':'+process.getgid?.()+'::/tmp:/bin/sh\n']]){
    const path=join(job.recipe,name),data=Buffer.from(value)
    mounted.set(path,{digest:hash(data),mode:0o600})
    await write(path,data,0o600)
  }
  await blobs(top,files,(f,data)=>{
    if(!f.mode)linkTarget(f,data,r,candidate)
    const path=join(job.solution,f.name)
    mounted.set(path,{digest:hash(data),mode:f.mode})
    return write(path,data,f.mode)
  },signal)
  async function verify(){
    let count=0
    async function check(dir:string){
      if(!(await lstat(dir)).isDirectory())throw Error('reference')
      for(const d of await readdir(dir,{withFileTypes:true})){
        const path=join(dir,d.name)
        if(d.isDirectory()){await check(path);continue}
        const e=mounted.get(path),st=await lstat(path)
        if(!e || st.nlink!==1 || (e.mode ? !st.isFile() || (st.mode&0o777)!==e.mode : !st.isSymbolicLink()) ||
           hash(e.mode?await readFile(path):await readlink(path,{encoding:'buffer'}))!==e.digest)throw Error('reference')
        count++
      }
    }
    try {await check(job.recipe);await check(job.dependencies)} catch {throw Error('reference')}
    if(count!==mounted.size-files.length)throw Error('reference')
    try {await check(job.solution)}catch{throw Error('tree')}
    if(count!==mounted.size)throw Error('tree')
  }
  return {job,changedReferences,verify}
}
