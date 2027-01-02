import { deflateRawSync, inflateRawSync } from 'node:zlib'
import type { Db } from '../db.js'
import type { UsageEngine, UsageOrigin } from '../../../shared/usage-tokens.js'
import type { UsageRow, ClaudeDetail } from './store.js'

type Tokens = [number,number,number,number,number,number,number]
type Entry = [string,...Tokens]
type Group = [number,string,string,string,string,number,string]
export type Portion = {
  id:number; first_anchor:string; file:number; cold:number; engine:UsageEngine; native:string; model:string; hour:string; kind:UsageOrigin; flags:number
  input:number; output:number; cacheRead:number; write5m:number; write1h:number; writeUnknown:number; reasoning:number
}

// O relatório lê só os totais horários. Os IDs completos e os sete contadores
// ficam à parte para quando a tarefa for identificada depois da indexação.
// Blocos limitados à fatia de escrita, sem regravar a hora a cada mensagem.
export function ensurePortions(db: Db) {
  const previous = db.prepare("SELECT 1 FROM pragma_table_info('usage_portions') WHERE name='anchor'").get()
  if (previous) db.exec(`
    DROP TRIGGER IF EXISTS portions_reset;
    DROP INDEX IF EXISTS portions_hour;
    ALTER TABLE usage_portions RENAME TO old_portions;
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_portions (
      id INTEGER PRIMARY KEY, file INTEGER NOT NULL, hour TEXT NOT NULL, engine TEXT NOT NULL,
      native TEXT NOT NULL, model TEXT NOT NULL, flags INTEGER NOT NULL, kind TEXT NOT NULL,
      first_anchor TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, read INTEGER NOT NULL,
      short INTEGER NOT NULL, long INTEGER NOT NULL, extra INTEGER NOT NULL, reasoning INTEGER NOT NULL,
      UNIQUE(file,hour,engine,native,model,flags,kind));
    CREATE INDEX IF NOT EXISTS portions_hour ON usage_portions(hour,file,engine,native,first_anchor,model,flags,kind);
    CREATE TABLE IF NOT EXISTS usage_portion_blocks (portion INTEGER NOT NULL, data BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS portion_blocks_id ON usage_portion_blocks(portion);
    CREATE TRIGGER IF NOT EXISTS portions_reset AFTER DELETE ON usage_v2_files
      BEGIN
        DELETE FROM usage_portion_blocks WHERE portion IN (SELECT id FROM usage_portions WHERE file=OLD.id);
        DELETE FROM usage_portions WHERE file=OLD.id;
      END;
  `)
  // Formato experimental anterior. Converter na transação de ensureUsageSchema.
  if (previous) {
    const writer = batchWriter(db)
    const cols = 'file,hour,engine,native,anchor,model,flags,kind'
    const next = db.prepare(`SELECT * FROM old_portions WHERE (${cols}) > (?,?,?,?,?,?,?,?)
      ORDER BY ${cols} LIMIT 2048`).raw()
    let cursor = [-1,'','','','','',0,'']
    for (;;) {
      const rows = next.all(...cursor) as [number,string,string,string,string,string,number,string,...Tokens][]
      if (!rows.length) break
      for (const [file,hour,engine,native,anchor,model,flags,kind,...tokens] of rows)
        writer.add([file,hour,engine,native,model,flags,kind],anchor,tokens)
      cursor = rows[rows.length-1].slice(0,8)
    }
    writer.flush()
    db.exec('DROP TABLE old_portions')
  }
}

function batchWriter(db: Db) {
  const save = db.prepare(`INSERT INTO usage_portions VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET first_anchor=min(first_anchor,excluded.first_anchor),
      input=input+excluded.input,output=output+excluded.output,read=read+excluded.read,
      short=short+excluded.short,long=long+excluded.long,extra=extra+excluded.extra,
      reasoning=reasoning+excluded.reasoning RETURNING id`).pluck()
  const block = db.prepare('INSERT INTO usage_portion_blocks VALUES(?,?)')
  const groups = new Map<string,{key:Group; entries:Entry[]}>()
  let count = 0
  function flush() {
    for (const {key,entries} of groups.values()) {
      let first = entries[0][0]
      const sum = [0,0,0,0,0,0,0]
      for (const entry of entries) {
        if (entry[0]<first) first=entry[0]
        for (let j=0;j<7;j++) sum[j]+=entry[j+1] as number
      }
      const id = save.get(...key,first,...sum)
      block.run(id,deflateRawSync(JSON.stringify(entries),{level:1}))
    }
    groups.clear()
    count=0
  }
  return {
    flush, reset() { groups.clear(); count=0 },
    add(key:Group,anchor:string,tokens:Tokens) {
      const k=JSON.stringify(key)
      let group=groups.get(k)
      if(!group) groups.set(k,group={key,entries:[]})
      group.entries.push([anchor,...tokens])
      if(++count>=2048) flush()
    }
  }
}

export function portionWriter(db:Db) {
  const batch = batchWriter(db)
  function write(file:number,row:UsageRow|ClaudeDetail) {
    if(!row.native?.trim() || row.native.length>200) return
    const codex='engine' in row
    if(codex && row.engine==='claude') return
    batch.add([file,row.hour,codex?row.engine:'claude',row.native,row.model,row.flags??0,codex?row.origin??'unknown':row.kind],
      row.anchor?.length && row.anchor.length<=200?row.anchor:'',
      [row.input,row.output,row.cacheRead,codex?0:row.write5m,codex?0:row.write1h,
        codex?row.cacheWrite:row.writeUnknown??0,row.reasoning??0])
  }
  return Object.assign(write,{flush:batch.flush,reset:batch.reset})
}

export function portionDetails(db:Db) {
  const blocks=db.prepare('SELECT data FROM usage_portion_blocks WHERE portion=?').pluck()
  return (id:number) => {
    const entries:Entry[]=[]
    for(const data of blocks.iterate(id) as Iterable<Buffer>) {
      const batch=JSON.parse(inflateRawSync(data).toString()) as Entry[]
      for(const entry of batch) entries.push(entry)
    }
    return entries
  }
}
