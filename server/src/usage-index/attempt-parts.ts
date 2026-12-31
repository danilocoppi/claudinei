import type { Db } from '../db.js'
import type { UsagePart } from '../../../shared/usage-tabs.js'
import { portionDetails, type Portion } from './portion-store.js'

export type Attempt = Pick<UsagePart,'task'|'attempt'|'chain'>
type Slice = [string,Attempt|null,number,number,number,number,number,number,number]
type Splits = Map<number,Map<string,Slice[]>>

// Os preços e o dono da conversa podem mudar. O único dado derivado aqui é
// a divisão dos contadores do grupo, por aba que declarou âncoras e tentativa.
export function ensureAttemptTables(db:Db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_attempts(
      turn INTEGER PRIMARY KEY, tab TEXT, engine TEXT, task INTEGER, chain INTEGER, attempt TEXT);
    CREATE TABLE IF NOT EXISTS usage_anchors(
      turn INTEGER, native TEXT, anchor TEXT, PRIMARY KEY(turn,native,anchor)) WITHOUT ROWID;`)
}

export function ensureSplits(db:Db) {
  const first=!db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_portion_parts'").get()
  ensureAttemptTables(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_portion_revision(revision INTEGER NOT NULL);
    INSERT INTO usage_portion_revision SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM usage_portion_revision);
    CREATE TABLE IF NOT EXISTS usage_portion_parts(
      portion INTEGER, tab TEXT, parts TEXT, PRIMARY KEY(portion,tab)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS usage_portion_pending(native TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS usage_split_drop AFTER DELETE ON usage_portions BEGIN
        UPDATE usage_portion_revision SET revision=revision+1;
      DELETE FROM usage_portion_parts WHERE portion=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS usage_split_append AFTER INSERT ON usage_portion_blocks BEGIN
        UPDATE usage_portion_revision SET revision=revision+1;
      INSERT INTO usage_portion_pending SELECT native FROM usage_portions WHERE id=NEW.portion
        ON CONFLICT DO NOTHING;
    END;
  `)
  for(const action of ['INSERT','UPDATE','DELETE']) {
    const refs=action==='INSERT'?['NEW']:action==='DELETE'?['OLD']:['OLD','NEW']
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS usage_split_anchor_${action} AFTER ${action} ON usage_anchors BEGIN
        UPDATE usage_portion_revision SET revision=revision+1;
        ${refs.map(r=>`INSERT INTO usage_portion_pending SELECT ${r}.native WHERE ${r}.native IS NOT NULL ON CONFLICT DO NOTHING;`).join(' ')}
      END;
      CREATE TRIGGER IF NOT EXISTS usage_split_attempt_${action} AFTER ${action} ON usage_attempts BEGIN
        UPDATE usage_portion_revision SET revision=revision+1;
        ${refs.map(r=>`INSERT INTO usage_portion_pending SELECT native FROM usage_anchors WHERE turn=${r}.turn ON CONFLICT DO NOTHING;`).join(' ')}
      END;
    `)
  }
  if(first)db.exec('INSERT OR IGNORE INTO usage_portion_pending SELECT native FROM usage_anchors')
}

function split(db:Db) {
  const jobs=new Map<string,Map<string,Map<string,Attempt|null>>>()
  for(const r of db.prepare(`SELECT a.tab,h.native,h.anchor,a.task,a.attempt,a.chain FROM usage_anchors h
    JOIN usage_portion_pending d USING(native) JOIN usage_attempts a ON a.turn=h.turn WHERE a.tab IS NOT NULL`).iterate() as Iterable<Attempt&{tab:string;native:string;anchor:string}>){
    let tabs=jobs.get(r.native)
    if(!tabs) jobs.set(r.native,tabs=new Map())
    let chat=tabs.get(r.tab)
    if(!chat) tabs.set(r.tab,chat=new Map())
    chat.set(r.anchor,chat.has(r.anchor)?null:{task:r.task,attempt:r.attempt,chain:r.chain})
  }
  const changed:Splits=new Map()
  if(!jobs.size)return changed
  const entries=portionDetails(db)
  for(const {id,native} of db.prepare('SELECT id,native FROM usage_portions JOIN usage_portion_pending USING(native)').iterate() as Iterable<{id:number;native:string}>) {
    const tabs=jobs.get(native)
    if(!tabs)continue
    const rows=entries(id)
    for(const [tab,chat] of tabs) {
      const parts=new Map<string,Slice>()
      for(const [anchor,input,output,read,short,long,extra,reasoning] of rows) {
        const job=chat.get(anchor)??null
        const key=job?JSON.stringify([job.task,job.attempt]):''
        const prior=parts.get(key)
        if(!prior)parts.set(key,[anchor,job,input,output,read,short,long,extra,reasoning])
        else {
          if(anchor<prior[0]) { prior[0]=anchor; prior[1]=job }
          prior[2]+=input; prior[3]+=output; prior[4]+=read
          prior[5]+=short; prior[6]+=long; prior[7]+=extra; prior[8]+=reasoning
        }
      }
      if(parts.size===1 && parts.has(''))continue
      let group=changed.get(id)
      if(!group)changed.set(id,group=new Map())
      group.set(tab,[...parts.values()])
    }
  }
  return changed
}

export function splitRevision(db:Db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_portion_revision'").get()) return
  return db.prepare('SELECT revision FROM usage_portion_revision').pluck().get() as number
}

export const dirty=(db:Db)=>!!db.prepare('SELECT 1 FROM usage_portion_pending LIMIT 1').get()

export function refreshSplits(db:Db) {
  if(db.readonly || !dirty(db))return
  // Descompactar sem tomar a trava de escrita. Se a base mudar no meio,
  // o leitor resolve as pendências no próprio instantâneo, sem publicar dados velhos.
  const {revision,changes}=db.transaction(()=>({revision:splitRevision(db),changes:split(db)}))()
  db.transaction(()=>{
    if(splitRevision(db)!==revision)return
    db.exec(`DELETE FROM usage_portion_parts WHERE portion IN
      (SELECT id FROM usage_portions JOIN usage_portion_pending USING(native))`)
    const save=db.prepare('INSERT INTO usage_portion_parts VALUES(?,?,?)')
    for(const [id,tabs] of changes)for(const [tab,parts] of tabs)save.run(id,tab,JSON.stringify(parts))
    db.exec('DELETE FROM usage_portion_pending')
  }).immediate()
}

export function readSplits(db:Db,start:string) {
  refreshSplits(db)
  // Uma escrita pode ocorrer entre a preparação e a transação do leitor.
  const pending=dirty(db)
  const result:Splits=pending?split(db):new Map()
  for(const r of db.prepare(`SELECT s.portion,s.tab,s.parts FROM usage_portion_parts s
    JOIN usage_portions p ON p.id=s.portion WHERE p.hour>=?
    ${pending?'AND p.native NOT IN (SELECT native FROM usage_portion_pending)':''}`).iterate(start) as Iterable<{portion:number;tab:string;parts:string}>){
    let group=result.get(r.portion)
    if(!group)result.set(r.portion,group=new Map())
    group.set(r.tab,JSON.parse(r.parts))
  }
  return result
}

type Item = {row:Portion; first:string; job?:Attempt}
export function partsFor(groups:Portion[],splits:Splits,tab:string):Item[] {
  const items:Item[]=[]
  for(const group of groups) {
    const slices=splits.get(group.id)?.get(tab)
    if(!slices)items.push({row:group,first:group.first_anchor})
    else for(const [first,job,input,output,cacheRead,write5m,write1h,writeUnknown,reasoning] of slices)
      items.push({first,job:job??undefined,row:{...group,input,output,cacheRead,write5m,write1h,writeUnknown,reasoning}})
  }
  const compare=(a:string,b:string)=>a<b?-1:a>b?1:0
  return items.sort((a,b)=>compare(a.first,b.first)||compare(a.row.model,b.row.model)||
    a.row.flags-b.row.flags||compare(a.row.kind,b.row.kind))
}
