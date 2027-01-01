import {inspectSource} from '../../../shared/workflow-source.js'
import {spawn,spawnSync} from 'node:child_process'
import {existsSync,constants,closeSync,fstatSync,lstatSync,openSync,opendirSync,readFileSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {z} from 'zod'
import {detectPasteCredentials} from '../../../shared/pasteCredentials.js'
import type {Access,Files,Header,Issue,Review} from '../../../shared/workflow-code.js'
import {agentEnv} from '../agent-env.js'
import {resolveRuntime} from '../race/isolation.js'
import {digest} from './journal.js'
import {planSchema,operation} from './plan.js'
import {loader,sdk} from './child.js'

const slug=/^[A-Za-z0-9_-]{1,64}$/
const file=/^(?:[A-Za-z0-9_-]+\/){0,4}[A-Za-z0-9_-]+\.ts$/
const plain=z.string().regex(slug)
const origin=z.string().max(512).refine(v=>{
  const url=URL.parse(v)
  return url?.protocol==='https:' && !url.port && !url.username && !url.password && url.href===v
})
const capacity=64*1024
// Apenas nomes simples, dentro do mapa literal de referências. A proteção
// geral de colagem permanece ativa, inclusive no editor.
function sensitive(source:string){
  const text=source.replace(/(?:\bsecrets|["']secrets["'])\s*:\s*\{[^{}]{1,1024}\}/g,map=>
    map.replace(/([,{]\s*["']?[A-Za-z_]\w{0,63}["']?\s*:\s*)(["'])([a-z][a-z_.-]{0,63})\2(?=\s*[,}])/g,
      (match,key,_quote,name)=>detectPasteCredentials(name).ranges.length?match:key[0]+'alias:0'))
  const result=detectPasteCredentials(text)
  return result.partial||!!result.ranges.length||source.includes('op://')
}
export const bundle=z.record(z.string().regex(file),z.string().max(capacity)).refine(o=>
  !!o['index.ts'] && Object.keys(o).length<=24 && Buffer.byteLength(JSON.stringify(o))<=capacity &&
  !Object.values(o).some(sensitive))
const header = z.lazy(() => planSchema.omit({steps:true}).extend({
  version:z.number().int().positive(),
  permissions:z.strictObject({operations:z.record(z.string().min(1).max(80),operation).optional(),read:z.array(plain).max(8).optional(),write:z.array(plain).max(8).optional(),
    command:z.boolean().optional(),network:z.array(origin).max(8).optional()}).default({}),
  budget:planSchema.shape.budget.default(50000),cron:planSchema.shape.cron.default(''),
  triggers:z.array(z.string().max(60)).length(1).optional()
}).strict())
function parseHeader(raw:unknown):Header{
  const {triggers,...meta}=header.parse(raw)
  if(!triggers)return meta
  const m=/^(\d+)\s*(minute|hour|day)s?$/.exec(triggers[0])
  if(!m || meta.cron)throw Error('every')
  const interval=Number(m[1])*(m[2]==='minute'?60000:m[2]==='hour'?3600000:86400000)
  if(!interval||interval>365*86400000)throw Error('every')
  return {...meta,interval}
}

export function sourceFiles(project:string,folder:string):Files{
  if(!slug.test(folder))throw Error('folder')
  const root=join(realpathSync(project),'.claudinei','flows',folder)
  if(realpathSync(root)!==root)throw Error('link')
  const files:Files={}
  let bytes=0,count=0
  function walk(dir:string,prefix:string){
    const stream=opendirSync(dir)
    try{
      for(let d;(d=stream.readSync());){
        const name=prefix+d.name,path=join(dir,d.name)
        if(++count>48||realpathSync(path)!==path)throw Error('folder')
        if(d.isDirectory() && slug.test(d.name) && prefix.split('/').length<=4){walk(path,name+'/');continue}
        if(!file.test(name)||!d.isFile())throw Error('file')
        const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        try{
          const st=fstatSync(fd)
          if(st.nlink!==1||!st.isFile()||realpathSync('/proc/self/fd/'+fd)!==path||(bytes+=st.size)>capacity)throw Error('file')
          files[name]=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(fd))
        }finally{closeSync(fd)}
      }
    }finally{stream.closeSync()}
  }
  walk(root,'')
  return bundle.parse(files)
}

const issueSchema=z.strictObject({message:z.string().max(300),line:z.number().int(),column:z.number().int(),
  file:z.string().max(512),step:z.string().max(80).optional()})
const hash=z.string().regex(/^[\da-f]{64}$/)
const logs=z.array(z.string().max(256)).max(16).optional()
const answer = z.lazy(() => z.union([z.strictObject({issue:issueSchema,logs}),z.strictObject({meta:z.unknown()}),
  z.strictObject({type:z.literal('failure'),hash,message:z.string().max(240),logs}),
  z.strictObject({type:z.literal('end'),logs}),z.strictObject({type:z.literal('value'),logs,hash,result:z.string().max(4000)}),
  z.strictObject({type:z.literal('request'),logs,name:z.string().min(1).max(80),unit:z.record(z.string(),z.unknown()),
    input:z.string().max(32768),hash,at:z.string().regex(/^[\w./-]+\.ts:\d+:\d+$/)})]))
export type Packet=z.infer<typeof answer>
export type Past={hash:string;result:string;ok:boolean;error?:string}
export type Replay={past:Past[];start:number;seed:number;input?:string;grant?:string}
export const issue=(message:string,at='index.ts:1:1',step?:string):Issue=>{
  const [file,line,column]=at.split(':')
  return {file,line:Number(line),column:Number(column),message,step}
}

let libraryCache:{key:string;args:string[]}|undefined
function libraries(node:string){
  const key=node+':'+lstatSync(node).ctimeMs
  if(libraryCache?.key===key)return libraryCache.args
  // Consulte somente o Node que o servidor já verificou. Nunca herde LD_*.
  const report=spawnSync('/usr/bin/ldd',[node],{cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:2000,encoding:'utf8'})
  if(report.status!==0||report.stdout.includes('not found'))throw Error('libraries')
  const files=Array.from(report.stdout.matchAll(/(?:=>\s*|^\s*)(\/[^\s]+)\s+\(0x/gm),m=>m[1])
  if(!files.length)throw Error('libraries')
  const dirs=[...new Set(files.map(f=>f.slice(0,f.lastIndexOf('/'))))]
  const args=[...files.flatMap(f=>['--ro-bind',f,f]),'--setenv','LD_LIBRARY_PATH',dirs.join(':')]
  libraryCache={key,args}
  return args
}
function command(root?:string,access:Access={}){
  if(process.platform!=='linux'||!['x64','arm64'].includes(process.arch))throw Error('architecture')
  if(!existsSync('/usr/bin/bwrap'))throw Error('bubblewrap')
  const {node}=resolveRuntime(false)
  const runtime=libraries(node)
  const mounts:string[]=[], permissions:string[]=[]
  if(root){
    for(const name of new Set([...(access.read??[]),...(access.write??[])])){
      const path=join(realpathSync(root),name)
      if(!slug.test(name)||realpathSync(path)!==path||!lstatSync(path).isDirectory())throw Error('folder')
      const to='/work/'+name,write=access.write?.includes(name)
      mounts.push(write?'--bind':'--ro-bind',path,to)
      if(write)permissions.push('--allow-fs-write='+to)
      if(access.read?.includes(name))permissions.push('--allow-fs-read='+to)
    }
  }
  return ['--core=0','--as=1400000000','--cpu=3:5','--nofile=64','--fsize=65536','--',
    '/usr/bin/bwrap','--unshare-user','--unshare-pid','--unshare-net','--unshare-ipc','--unshare-uts','--unshare-cgroup','--disable-userns','--new-session','--die-with-parent','--cap-drop','ALL',
    ...runtime,'--ro-bind',node,'/bin/node','--dev','/dev','--proc','/proc','--size','1048576','--tmpfs','/tmp',
    '--dir','/work',...mounts,'--remount-ro','/','--chdir','/tmp','--','/bin/node','--permission',...permissions,
    '--disable-sigusr1','--no-addons','--no-warnings','--disable-wasm-trap-handler','--max-old-space-size=48',
    '--experimental-vm-modules','--input-type=commonjs','-e',loader]
}

// Dois filhos ativos no máximo. Uma execução em espera não tem processo.
let active=0
const pending:Array<()=>void>=[]
export function executeCode(files:Files,replay?:Replay,signal?:AbortSignal,root?:string,access?:Access,valid?:()=>boolean):Promise<Packet>{
  let offset=0
  for(const [file,src] of Object.entries(files)){
    const scan=inspectSource(src)
    if(scan.error){
      const before=src.slice(0,scan.index).split('\n')
      return Promise.resolve({issue:{message:scan.error,file,line:before.length,column:before.at(-1)!.length+1}})
    }
    if(file==='index.ts')offset=scan.offset!
  }
  if(pending.length>=128)return Promise.resolve({issue:issue('busy')})
  return new Promise(resolve=>{
    const start=()=>{
      if(signal?.aborted || valid&&!valid()){resolve({issue:issue('cancelled')});pending.shift()?.();return}
      active++
      function done(out:Packet){active--;resolve(out);pending.shift()?.()}
      try{
        const child=spawn('/usr/bin/prlimit',command(root,access),{
          env:agentEnv({LANG:'C.UTF-8',HOME:'/tmp',TMPDIR:'/tmp'}),cwd:'/',stdio:['pipe','pipe','pipe']
        })
        const kill=()=>{child.kill('SIGKILL')}
        let reason='',length=0,err=''
        const chunks:Buffer[]=[]
        const timer=setTimeout(()=>{reason='timeout';kill()},20000)
        signal?.addEventListener('abort',kill,{once:true})
        child.stdout.on('data',(b:Buffer)=>{
          if((length+=b.length)>65536){reason='size';kill()}
          else chunks.push(b)
        })
        child.stderr.on('data',(b:Buffer)=>{if(err.length<8192)err+=b.toString()})
        child.on('error',()=>{reason='isolation'})
        child.stdin.on('error',()=>{})
        child.on('close',(status,killedBy)=>{
          clearTimeout(timer)
          signal?.removeEventListener('abort',kill)
          if(!reason && status===0){
            try{
              const parsed=answer.safeParse(JSON.parse(Buffer.concat(chunks).toString()))
              if(parsed.success)return done(parsed.data)
            }catch{/* O filho caiu ou não concluiu a resposta. */}
          }
          done({issue:issue(reason||(/bwrap:/.test(err)?'namespaces':/prlimit:/.test(err)?'isolation':killedBy==='SIGKILL'||killedBy==='SIGTERM'||status===137||status===143?'interrupted':'child'))})
        })
        child.stdin.end(JSON.stringify({files,replay,sdk,offset}))
      }catch(e){const msg=e instanceof Error?e.message:'';done({issue:issue(['folder','node','bubblewrap','libraries','architecture'].includes(msg)?msg:'isolation')})}
    }
    if(active<2)start()
    else pending.push(start)
  })
}
export async function checkCode(files:Files):Promise<Review>{
  bundle.parse(files)
  const hash=digest(files)
  const packet=await executeCode(files)
  if('issue' in packet)return {hash,issue:packet.issue}
  if('meta' in packet){
    try{
      const header=parseHeader(packet.meta)
      return {hash:digest([files,header]),header}
    }catch{/* sinalizar no cabeçalho */}
  }
  return {hash,issue:issue('header')}
}
