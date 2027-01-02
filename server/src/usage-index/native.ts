// Os dois leitores só devolvem contadores e identificadores. O texto das mensagens
// não faz parte do índice nem do estado de retomada.
import { promises as fs, createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { basename, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { contextFlags, gap } from './quality.js'
import type { NativeMessage, FileState, UsageIndexStore, UsageRow } from './store.js'

export interface KimiSource { native:string; cwd:string; child:boolean }
type Hit={row:UsageRow;key:string}
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
function parse(text:string|null){
  try { return text?JSON.parse(text):null } catch { return null }
}
const text=(value:unknown)=>typeof value==='string'&&value.length<=512?value:''
const dirs=async (dir:string)=>(await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])).filter(e=>e.isDirectory())
export async function discoverKimi(roots:string[],stop:()=>boolean){
  const out:{path:string;engine:string;kimi:KimiSource}[]=[]
  for(const root of roots){
    // Só percorre pastas reais descobertas sob sessions. O índice de sessões
    // fornece a associação, nunca um caminho que autorize abrir outro arquivo.
    const homes=[root,...(await dirs(root)).map(e=>join(root,e.name))]
    for(const home of homes){
      if(stop())return out
      const sessions=join(home,'sessions')
      if(!(await fs.lstat(sessions).catch(()=>null))?.isDirectory())continue
      const known=new Map<string,string>(), file=join(home,'session_index.jsonl')
      if((await fs.lstat(file).catch(()=>null))?.isFile()){
        const input=createReadStream(file)
        try {
          for await(const line of createInterface({input,crlfDelay:Infinity})){
            if(stop())return out
            const s=parse(line)
            if(text(s?.sessionDir)&&text(s.workDir))known.set(resolve(home,s.sessionDir),s.workDir)
          }
        }finally{input.destroy()}
      }
      async function visit(path:string,level:number){
        if(stop())return
        const entries=await dirs(path)
        if(entries.some(e=>e.name==='agents')){
          for(const agent of await dirs(join(path,'agents'))){
            const wire=join(path,'agents',agent.name,'wire.jsonl')
            if((await fs.lstat(wire).catch(()=>null))?.isFile())
              out.push({path:wire,engine:'kimi',kimi:{native:basename(path),cwd:known.get(resolve(path))??'',child:agent.name!=='main'}})
          }
        }else if(level<2)for(const entry of entries)await visit(join(path,entry.name),level+1)
      }
      await visit(sessions,0)
    }
  }
  return out
}

function hour(v:unknown){
  const ms=typeof v==='number'?(v<1e11?v*1000:v):typeof v==='string'?Date.parse(v):NaN
  return Number.isFinite(ms)&&ms>0&&ms<8640000000000000?new Date(ms).toISOString().slice(0,13):''
}

function counts(input:unknown,output:unknown,read:unknown,write:unknown,thinking?:unknown){
  let flags=0
  function value(n:unknown,bit:number){
    if(typeof n==='number'&&Number.isSafeInteger(n)&&n>=0)return n
    flags|=bit
    return 0
  }
  const reasoning=value(thinking,gap.reasoning)
  const r={input:value(input,gap.input),output:value(output,gap.output)+reasoning,
    cacheRead:value(read,gap.cacheRead),cacheWrite:value(write,gap.cacheWrite),reasoning}
  if((flags&15)===15)return null
  return {...r,flags:flags|contextFlags(r.input+r.cacheRead+r.cacheWrite)}
}

export function kimiParser(source:KimiSource,mtime:number,previous:string|null|undefined){
  const saved=parse(previous??null)
  let recorded=!!saved?.recorded, prefix=text(saved?.prefix), model=text(saved?.model)
  return {
    state:()=>JSON.stringify({recorded,prefix,model}),
    feed(line:Buffer):Hit|undefined{
      const t=line.toString(), v=parse(t)
      if(!v)return
      const e=v.event, end=v.type==='context.append_loop_event'&&e?.type==='step.end'
      model=text(v.model)||text(v.modelId)||text(e?.model)||model
      const u=v.type==='usage.record'?v.usage:end&&!recorded?e.usage:null
      if(v.type==='usage.record'&&u)recorded=true
      if(end||e?.type==='step.begin')recorded=false
      if(!u)return
      const n=counts(u.inputOther,u.output,u.inputCacheRead,u.inputCacheCreation)
      if(!n)return
      // Um prefixo copiado conserva a cadeia. Dois pedidos seguidos e iguais
      // na mesma conversa têm posições diferentes.
      prefix=hash(prefix+t)
      const at=hour(v.time??v.timestamp??e?.timestamp)
      return {key:'kimi:'+(text(v.requestId)||text(e?.requestId)||prefix),
        row:{...n,flags:n.flags|(at?0:gap.estimated),engine:'kimi',hour:at||hour(mtime),model:model||'unknown',
          native:source.native,anchor:text(v.turnId)||text(e?.turnId),cwd:source.cwd,origin:source.child?'sub':'main'}}
    },
  }
}

interface Message {seq:number;id:string;session_id:string;time_created:number;data:string;directory:string;parent_id:string|null}
export async function readOpenCode(path:string,store:UsageIndexStore,stop:()=>boolean,yieldNow:()=>Promise<void>,sample?:FileState){
  const stat=await fs.lstat(path).catch(()=>null)
  if(!stat?.isFile() || (sample && (String(stat.ino)!==sample.identity || stat.size<sample.size)))return
  const wal=await fs.lstat(path+'-wal').catch(()=>null)
  const stamp=[stat.dev,stat.ino,stat.mtimeMs,stat.size,wal?.mtimeMs,wal?.size].join(':')
  const saved=store.file(path)
  if(saved?.parser===stamp)return
  const db=new Database(path,{readonly:true,fileMustExist:true,timeout:30})
  try {
    db.pragma('query_only=ON')
    // rowid cobre importações com hora antiga. Relê a cauda para incluir
    // mensagens que ainda estavam em curso na passada anterior.
    const page=db.prepare(`SELECT m.rowid seq,m.id,m.session_id,m.time_created,m.data,s.directory,s.parent_id
      FROM message m LEFT JOIN session s ON s.id=m.session_id WHERE m.rowid>? AND m.rowid<=? ORDER BY m.rowid LIMIT 128`)
    const parts=db.prepare(`SELECT data FROM part WHERE message_id=? AND json_valid(data)
      AND json_extract(data,'$.type')='step-finish' ORDER BY id`)
    const end=sample?.offset ?? db.prepare('SELECT coalesce(max(rowid),0) FROM message').pluck().get() as number
    const prior=saved?.identity===String(stat.ino)&&saved.offset<=end?saved.offset:0
    // Só revisitar a cauda ao iniciar uma passada, nunca ao retomar uma fatia.
    let cursor=saved?.parser?Math.max(0,prior-128):prior
    do{
      const rows=page.all(cursor,end) as Message[], batch:NativeMessage[]=[]
      for(const m of rows){
        cursor=m.seq
        const v=parse(m.data)
        if(v?.role!=='assistant')continue
        const steps=(parts.all(m.id) as {data:string}[]).map(p=>parse(p.data)).filter(p=>p?.type==='step-finish'&&p.tokens)
        const at=hour(v.time?.created)||hour(m.time_created)
        if(!at)continue
        const model=[text(v.providerID),text(v.modelID)].filter(Boolean).join('/')||'unknown'
        const legacy:Hit[]=[], measured:UsageRow[]=[]
        for(const [i,p] of [...steps,v].entries()){
          const u=p.tokens
          if(!u)continue
          const n=counts(u.input,u.output,u.cache?.read,u.cache?.write,u.reasoning)
          if(!n)continue
          const key=hash(JSON.stringify([v.time?.created??m.id,model,p===v?0:i,n]))
          const row:UsageRow={...n,engine:'opencode',hour:at,model,cwd:text(m.directory),
            native:String(m.session_id),anchor:String(m.id),origin:m.parent_id?'sub':'main',
            reportedUsd:Number.isFinite(p.cost)&&p.cost>=0?p.cost:undefined}
          legacy.push({key:'opencode:'+key,row})
          if(!steps.length||p!==v)measured.push(row)
        }
        if(measured.length)batch.push({message:String(m.id),session:String(m.session_id),parent:m.parent_id,
          signature:hash(JSON.stringify(legacy.slice(0,measured.length).map(h=>h.key))),rows:measured,legacy})
      }
      store.commitOpenCode({engine:'opencode',path,offset:cursor,identity:String(stat.ino),size:stat.size,mtimeMs:stat.mtimeMs,
        parser:cursor>=end?stamp:null,complete:cursor>=end},batch)
      if(!rows.length||cursor>=end)return
      await yieldNow()
    }while(!stop())
  }finally{db.close()}
}
