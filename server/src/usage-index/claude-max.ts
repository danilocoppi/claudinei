import type { Db } from '../db.js'
import type { ClaudeDetail } from './store.js'
import { gap, incompleteInput, bandMask, contextFlags } from './quality.js'

// Uma entrada por mensagem, não por emissão parcial. Dimensões comuns à
// hora ficam fora dos contadores. Só as cópias precisam da tabela auxiliar.
export function ensureMaxima(db: Db) {
  if(!db.prepare("SELECT 1 FROM pragma_table_info('usage_v2_keys') WHERE name='counts'").get()){
    db.exec('ALTER TABLE usage_v2_keys ADD COLUMN counts BLOB')
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_dimensions(id INTEGER PRIMARY KEY, data TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS usage_copies(key INTEGER, file INTEGER, counts BLOB, anchor TEXT,
      PRIMARY KEY(key,file)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS usage_copies_file ON usage_copies(file);
  `)
}

const fields=['input','output','cacheRead','write5m','write1h','writeUnknown','reasoning'] as const
function pack(dim:number,d:ClaudeDetail) {
  const out:number[]=[]
  for(let n of [dim,...fields.map(k=>d[k]??0)]){
    while(n>=128){out.push(128+n%128); n=Math.floor(n/128)}
    out.push(n)
  }
  return Buffer.from(out)
}
function unpack(data:Buffer) {
  const out:number[]=[]
  let n=0, factor=1
  for(const b of data){
    n+=(b&127)*factor
    if(b>=128) factor*=128
    else {out.push(n);n=0;factor=1}
  }
  return out
}
type Contribution={file:number;counts:Buffer}
type Apply=(file:number,d:ClaudeDetail,sign:number)=>void
export function maxima(db:Db,apply:Apply){
  const dim=db.prepare('INSERT INTO usage_dimensions(data) VALUES(?) ON CONFLICT(data) DO UPDATE SET data=excluded.data RETURNING id').pluck()
  const read=db.prepare('SELECT data FROM usage_dimensions WHERE id=?').pluck()
  const save=db.prepare('INSERT OR IGNORE INTO usage_v2_keys(key,file,counts) VALUES(?,?,?)')
  const owner=db.prepare('SELECT file,counts FROM usage_v2_keys WHERE key=?')
  const copies=db.prepare('SELECT file,counts FROM usage_copies WHERE key=? ORDER BY file')
  const update=db.prepare('UPDATE usage_v2_keys SET file=?,counts=? WHERE key=?')
  const copy=db.prepare('INSERT OR REPLACE INTO usage_copies VALUES(?,?,?,?)')
  const drop=db.prepare('DELETE FROM usage_copies WHERE key=? AND file=?')
  const anchorOf=db.prepare('SELECT anchor FROM usage_copies WHERE key=? LIMIT 1').pluck()
  const affected=db.prepare(`SELECT key FROM usage_copies WHERE file=?
    UNION SELECT key FROM usage_v2_keys WHERE file=? AND EXISTS
      (SELECT 1 FROM usage_copies c WHERE c.key=usage_v2_keys.key)`).pluck().safeIntegers()
  const path=db.prepare('SELECT path FROM usage_v2_files WHERE id=?').pluck()
  // O mesmo ID pode aparecer primeiro na segunda cópia durante um append.
  // Desempatar por caminho estável, sem usar a ordem de chegada das fatias.
  function choose(rows:Contribution[]){
    return rows.sort((a,b)=>String(path.get(a.file)) < String(path.get(b.file))?-1:1)
  }
  function decode(data:Buffer):ClaudeDetail {
    const [id,input,output,cacheRead,write5m,write1h,writeUnknown,reasoning]=unpack(data)
    return {...JSON.parse(read.get(id) as string),input,output,cacheRead,write5m,write1h,writeUnknown,reasoning}
  }
  function combine(a:ClaudeDetail,b:ClaudeDetail) {
    const d={...a}
    const write=(x:ClaudeDetail)=>x.write5m+x.write1h+(x.writeUnknown??0)
    for(const k of fields)d[k]=Math.max(a[k]??0,b[k]??0)
    d.writeUnknown=Math.max(0,Math.max(write(a),write(b))-d.write5m-d.write1h)
    const missing=incompleteInput|gap.output|gap.reasoning
    d.flags=((a.flags??0)&~missing)|((a.flags??0)&(b.flags??0)&missing)
    for(const [unknown,value] of [[gap.noSpeed,gap.fast],[gap.noRegion,gap.us]]){
      if((d.flags&unknown) && !((b.flags??0)&unknown))d.flags=(d.flags&~unknown)|((b.flags??0)&value)
    }
    return d
  }
  function total(items:Contribution[]){
    const d=items.map(c=>decode(c.counts)).reduce(combine)
    const write=d.write5m+d.write1h+(d.writeUnknown??0)
    const flags=(d.flags??0)&~bandMask
    d.flags=flags | (flags&incompleteInput?0:contextFlags(d.input+d.cacheRead+write))
    d.cold=!!d.afterFirst && d.kind==='main' && write>=30000 && write>d.cacheRead
    return d
  }
  const dimsByValue=new Map<string,number>()
  function encode(d:ClaudeDetail){
      const dims=JSON.stringify({native:d.native,hour:d.hour,model:d.model,cwd:d.cwd,kind:d.kind,flags:d.flags,afterFirst:d.afterFirst})
      // Atualizar o id também depois de rollback. Cache só dentro da fatia.
      let id=dimsByValue.get(dims)
      if(id===undefined){id=dim.get(dims) as number;dimsByValue.set(dims,id)}
      return pack(id,d)
  }
  return {
    // Só na conferência. Uma cópia fora da amostra pode ter a última
    // atualização dos contadores. Não usar o contador do próprio original.
    supplement(key:bigint,d:ClaudeDetail,sampled:ReadonlySet<number>){
      for(const row of copies.all(key) as Contribution[]){
        if(!sampled.has(row.file))d=combine(d,decode(row.counts))
      }
      return d
    },
    add(key:bigint,file:number,d:ClaudeDetail){
      const data=encode(d)
      if(save.run(key,file,data).changes){
        apply(file,d,1)
        return true
      }
      const first=owner.get(key) as Contribution
      if(!first.counts)return false // sem arquivo para recuperar o contador antigo
      const all=[first,...copies.all(key) as Contribution[]]
      const before=total(all)
      const existing=all.find(c=>c.file===file)
      if(existing){
        const merged=combine(decode(existing.counts),d)
        const updated=encode(merged)
        if(existing.counts.equals(updated))return false
        existing.counts=updated
        if(existing===first)update.run(file,updated,key)
        else copy.run(key,file,updated,d.anchor)
      }else{
        all.push({file,counts:data})
        copy.run(key,file,data,d.anchor)
      }
      const winner=choose(all)[0]
      if(first!==winner){
        copy.run(key,first.file,first.counts,d.anchor)
        drop.run(key,winner.file)
        update.run(winner.file,winner.counts,key)
      }
      const after=total(all)
      apply(first.file,{...before,anchor:d.anchor},-1)
      apply(winner.file,{...after,anchor:d.anchor},1)
      return false
    },
    begin(){dimsByValue.clear()},
    remove(file:number){
      for(const key of affected.all(file,file)){
        const first=owner.get(key) as Contribution
        const all=[first,...copies.all(key) as Contribution[]]
        const anchor=anchorOf.get(key) as string
        const rest=choose(all.filter(c=>c.file!==file))
        if(first.file===file){
          update.run(rest[0].file,rest[0].counts,key)
          drop.run(key,rest[0].file)
        }else{
          apply(first.file,{...total(all),anchor},-1)
          drop.run(key,file)
        }
        apply(rest[0].file,{...total(rest),anchor},1)
      }
    }
  }
}
