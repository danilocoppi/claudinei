import {randomBytes,randomUUID,createHash,createHmac} from 'node:crypto'
import {z} from 'zod'
import {type EventReason,type TriggerSpec,type TriggerList,type NewTrigger,githubTypes,triggerTypes} from '../../../shared/workflow-events.js'
import type {Flow} from '../../../shared/workflows.js'
import type {SessionManager} from '../claude/manager.js'
import type {Db} from '../db.js'
import {digest,type Scope,type Run} from './journal.js'
import {clean,conflict} from './plan.js'
import {sources} from './sources.js'

const field=z.string().max(100).regex(/^[a-zA-Z][\w-]*(\.[a-zA-Z][\w-]*){0,5}$/)
  .refine(k=>!/(?:password|secret|token|authorization|credential|prototype|constructor|cookie|api.?key)/i.test(k))
const label=z.string().trim().min(1).max(80).refine(v=>clean(v)===v)
const repository=z.string().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/)
  .refine(s=>!s.endsWith('/.')&&!s.endsWith('/..'))
export const spec=z.strictObject({
  type:z.enum(triggerTypes),fields:z.array(field).max(16),hourly:z.number().int().min(1).max(1000),
  pinned:z.boolean().optional(),trustedLabel:label.optional(),
  repo:repository.optional(),outsiders:z.boolean().optional(),signed:z.boolean().optional(),trustSigned:z.boolean().optional(),
  group:field.optional(),key:field.optional(),signal:label.optional(),
  project:z.number().int().positive().optional(),engine:label.optional(),result:label.optional()
}).refine(v=>githubTypes.some(t=>t===v.type)===!!v.repo && !!v.signal===!!v.key &&
  (!v.trustedLabel||v.type==='issue.labeled'&&!v.outsiders)&&(!v.outsiders||v.repo)&&(!v.signed||v.type==='webhook')&&(!v.trustSigned||!!v.signed))
export const tokenHash=(token:string)=>createHash('sha256').update(token).digest('hex')
// O endereço, isoladamente, não permite deduzir a segunda chave. O banco
// conserva o sal independente e o hash do endereço, nunca as chaves mostradas.
export const signingKey=(token:string,salt:string)=>createHmac('sha256',salt).update(token).digest('hex')
function fieldValue(data:unknown,path:string){
  let v=data
  for(const k of path.split('.')){
    if(!v||typeof v!=='object'||!Object.hasOwn(v,k))return
    v=(v as Record<string,unknown>)[k]
  }
  // Filtros e correlação comparam o valor integral. Só a cópia que vai ao
  // diário e ao agente é filtrada. Chaves de agrupamento só deixam o hash.
  if(typeof v==='string')return v
  if(typeof v==='number' && Number.isFinite(v)||typeof v==='boolean')return v
}
// Somente campos escalares selecionados. Nenhum cabeçalho, argumento ou corpo cru.
export function select(config:TriggerSpec,data:object){
  const picked:Record<string,unknown>={}
  for(const k of config.fields){
    const v=fieldValue(data,k)
    if(v!==undefined)picked[k]=typeof v==='string'?clean(v).slice(0,1024):v
  }
  const text=JSON.stringify(picked)
  if(Buffer.byteLength(text)>32768)throw Error('size')
  return text
}
type Store=Scope & {id:string;target:number;flow:string;revision:number;active:number;spec:string;repo:string|null;type:string}
type Delivery={watcher:string;event:string;chain:string;input:string;correlation:string|null;at:number}
type Options={
  guard:ReturnType<typeof import('./faults.js').scanGuard>['guard']
  now:()=>number;allowed:(s:Scope,p?:number)=>boolean;enabled:()=>boolean;definition:(s:Scope,id:string)=>Flow
  create:(s:Scope,id:string,rev:number,op:string,parent?:Run,input?:string,pinned?:boolean)=>Run
  deliver:(s:Scope,id:string,signal:string,correlation:string,value:string,chain:string[])=>string|undefined
  sessions?:SessionManager['list']
}
export function eventsFor(db:Db,opts:Options){
  const {now,allowed,definition}=opts
  const enabled=()=>opts.enabled() && process.env.CLAUDINEI_WORKFLOW_TRIGGERS!=='0'
  db.exec(`
    CREATE TABLE IF NOT EXISTS flow_triggers(
      id TEXT PRIMARY KEY,flow TEXT NOT NULL REFERENCES flow_plans(id) ON DELETE CASCADE,owner INTEGER,project INTEGER,
      revision INTEGER,active INTEGER,type TEXT,target INTEGER,repo TEXT,spec TEXT,secret TEXT UNIQUE,created INTEGER);
    CREATE TABLE IF NOT EXISTS flow_hook_salts(
      watcher TEXT PRIMARY KEY REFERENCES flow_triggers(id) ON DELETE CASCADE,salt TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS flow_listen ON flow_triggers(type,target) WHERE active=1;
    CREATE INDEX IF NOT EXISTS flow_repository ON flow_triggers(repo) WHERE active=1;
    CREATE TABLE IF NOT EXISTS flow_events(
      watcher TEXT REFERENCES flow_triggers(id) ON DELETE CASCADE,event TEXT,origin TEXT,type TEXT,at INTEGER,
      input TEXT,chain TEXT,correlation TEXT,batch TEXT,due INTEGER,reason TEXT,run TEXT,started INTEGER,
      PRIMARY KEY(watcher,event));
    CREATE INDEX IF NOT EXISTS flow_pending ON flow_events(due) WHERE reason='pending';
    CREATE INDEX IF NOT EXISTS flow_quota ON flow_events(watcher,started);
    CREATE INDEX IF NOT EXISTS flow_recent ON flow_events(watcher,at);
    CREATE TABLE IF NOT EXISTS flow_causes(run TEXT PRIMARY KEY REFERENCES flow_runs(id) ON DELETE CASCADE,chain TEXT);
    CREATE TABLE IF NOT EXISTS flow_repos(repo TEXT PRIMARY KEY,due INTEGER,state TEXT,cursor TEXT,failures INTEGER);
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS flow_delivery(
      watcher TEXT,event TEXT,revision INTEGER,unsafe INTEGER,PRIMARY KEY(watcher,event),
      FOREIGN KEY(watcher,event) REFERENCES flow_events(watcher,event) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS flow_unsafe(root TEXT PRIMARY KEY REFERENCES flow_runs(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS flow_starts(watcher TEXT,event TEXT,started INTEGER,PRIMARY KEY(watcher,event));
    CREATE INDEX IF NOT EXISTS flow_starts_hour ON flow_starts(watcher,started);
    INSERT OR IGNORE INTO flow_starts SELECT watcher,event,started FROM flow_events WHERE started IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS flow_clear_delivery AFTER UPDATE OF reason ON flow_events
      WHEN NEW.reason<>'pending' BEGIN DELETE FROM flow_delivery WHERE watcher=NEW.watcher AND event=NEW.event; END;
    UPDATE flow_events SET input='{}' WHERE reason<>'pending' AND input<>'{}';
    CREATE TRIGGER IF NOT EXISTS flow_follow AFTER UPDATE OF revision ON flow_plans WHEN NEW.enabled=1 BEGIN
      UPDATE flow_triggers SET revision=NEW.revision WHERE flow=NEW.id AND active AND json_valid(spec) AND NOT coalesce(json_extract(spec,'$.pinned'),0);
    END;
    UPDATE flow_triggers AS t SET revision=(SELECT revision FROM flow_plans WHERE id=t.flow)
      WHERE active AND json_valid(spec) AND NOT coalesce(json_extract(spec,'$.pinned'),0);
  `)
  const exceeded=(id:string,n:number)=>Number(db.prepare('SELECT count(*) FROM flow_starts WHERE watcher=? AND started>?').pluck().get(id,now()-3600000))>=n
  function trim(id:string){
    db.prepare(`DELETE FROM flow_events WHERE rowid IN (SELECT rowid FROM flow_events
      WHERE watcher=? AND reason<>'pending' ORDER BY rowid DESC LIMIT -1 OFFSET 1024)`).run(id)
  }
  for(const id of db.prepare('SELECT DISTINCT watcher FROM flow_events').pluck().all() as string[])trim(id)
  const collect=sources(db,()=>process.env.CLAUDINEI_WORKFLOW_TRIGGERS!=='0'&&process.env.CLAUDINEI_WORKFLOWS!=='0',opts.sessions)
  // A mesma transação fecha inclusive os pedidos que ainda não viraram eventos.
  const closeArchived=`
    DELETE FROM flow_faults WHERE kind='inbox' AND item IN (SELECT CAST(i.id AS TEXT) FROM flow_inbox i
      JOIN flow_triggers t ON t.id=i.watcher WHERE t.flow=NEW.flow);
    DELETE FROM flow_faults WHERE kind='event' AND item IN (SELECT e.watcher||':'||e.event FROM flow_events e
      JOIN flow_triggers t ON t.id=e.watcher WHERE t.flow=NEW.flow);
    UPDATE flow_triggers SET active=0,secret=NULL WHERE (active OR secret IS NOT NULL) AND flow=NEW.flow;
    UPDATE flow_events SET reason='archived',input='{}' WHERE reason='pending'
      AND watcher IN (SELECT id FROM flow_triggers WHERE flow=NEW.flow);
    INSERT OR IGNORE INTO flow_events(watcher,event,at,reason,input,chain,type)
      SELECT i.watcher,'inbox:'||i.id,i.at,'archived','{}','[]',t.type FROM flow_inbox i
      JOIN flow_triggers t ON t.id=i.watcher WHERE t.flow=NEW.flow;
    DELETE FROM flow_inbox WHERE watcher IN (SELECT id FROM flow_triggers WHERE flow=NEW.flow);
    DELETE FROM flow_faults WHERE kind='plan' AND item=NEW.flow;
  `
  db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS archive_events AFTER INSERT ON flow_archived BEGIN ${closeArchived} END;`)
  // Antes deste gatilho o arquivo podia deixar entregas pendentes no banco.
  if(db.prepare('SELECT 1 FROM flow_archived LIMIT 1').get()){
    db.transaction(()=>db.exec(closeArchived.replaceAll('=NEW.flow',' IN (SELECT flow FROM flow_archived)')))()
  }
  function list(s:Scope):TriggerList{
    const rows=db.prepare(`SELECT t.*,g.state AS poll FROM flow_triggers t LEFT JOIN flow_repos g ON t.repo=g.repo
      WHERE t.owner=? AND t.project=? AND json_valid(t.spec) ORDER BY t.rowid DESC`).all(s.owner,s.project) as (Store & {poll?:'baseline'|'ready'|'backoff'})[]
    return {enabled:enabled(),items:rows.map(t=>({
      id:t.id,flow:t.flow,revision:t.revision,active:!!t.active,poll:t.poll,spec:JSON.parse(t.spec),
      events:db.prepare('SELECT at,reason,run FROM flow_events WHERE watcher=? ORDER BY at DESC,rowid DESC LIMIT 12')
        .all(t.id) as TriggerList['items'][number]['events']
    }))}
  }
  function owned(s:Scope,id:string){
    const t=db.prepare('SELECT * FROM flow_triggers WHERE id=? AND owner=? AND project=?').get(id,s.owner,s.project) as Store|undefined
    if(!t||!allowed(s))return conflict()
    return t
  }
  function rotate(s:Scope,id:string):NewTrigger{
    const t=owned(s,id)
    if(!enabled()||t.type!=='webhook'||!t.active)return conflict()
    const token=randomBytes(32).toString('hex')
    const salt=randomBytes(32).toString('hex')
    db.transaction(()=>{
      db.prepare('UPDATE flow_triggers SET secret=? WHERE id=?').run(tokenHash(token),id)
      db.prepare('INSERT OR REPLACE INTO flow_hook_salts VALUES(?,?)').run(id,salt)
    })()
    return {id,path:'/api/hooks/'+token,signingKey:JSON.parse(t.spec).signed?signingKey(token,salt):undefined}
  }
  function revoke(s:Scope,id:string){
    owned(s,id)
    db.prepare('UPDATE flow_triggers SET active=0,secret=NULL WHERE id=?').run(id)
  }
  function add(s:Scope,flow:string,revision:number,input:TriggerSpec):NewTrigger{
    const f=definition(s,flow),q=spec.parse(input),target=q.project??s.project
    if(!enabled()||!allowed(s)||!allowed(s,target)||!f.enabled||f.revision!==revision)return conflict()
    if(q.type==='pr.updated'&&!q.group)q.group='number'
    const id=randomUUID()
    return db.transaction(()=>{
      if(q.repo){
        if(!db.prepare('SELECT 1 FROM flow_triggers WHERE active=1 AND repo=?').get(q.repo))
          db.prepare("INSERT OR REPLACE INTO flow_repos VALUES(?,0,'baseline','{}',0)").run(q.repo)
      }
      db.prepare('INSERT INTO flow_triggers VALUES(?,?,?,?,?,1,?,?,?,?,NULL,?)')
        .run(id,flow,s.owner,s.project,revision,q.type,target,q.repo??null,JSON.stringify(q),now())
      return q.type==='webhook'?rotate(s,id):{id}
    }).immediate()
  }
  function check(t:Store,chain:string[]):EventReason|undefined{
    if(!t.active)return 'disabled'
    if(!allowed(t)||!allowed(t,t.target))return 'access'
    const f=definition(t,t.flow)
    if(!f.enabled)return 'disabled'
    if(f.revision!==t.revision&&!JSON.parse(t.spec).pinned)return 'version'
    if(chain.length>=8 || chain.includes(t.flow))return 'cycle'
  }
  function webhook(hash:string){
    if(!enabled())return
    const t=db.prepare("SELECT * FROM flow_triggers WHERE active=1 AND type='webhook' AND secret=?").get(hash) as Store|undefined
    if(t&&!check(t,[])){
      const salt=db.prepare('SELECT salt FROM flow_hook_salts WHERE watcher=?').pluck().get(t.id)
      if(typeof salt==='string')return {id:t.id,signed:!!JSON.parse(t.spec).signed,salt}
    }
  }
  function trial(q:TriggerSpec,data:object){
    if(q.trustedLabel&&q.trustedLabel!==fieldValue(data,'label'))return {reason:'filtered' as const,input:'{}'}
    if(q.engine&&q.engine!==fieldValue(data,'engine')||q.result&&q.result!==fieldValue(data,'result'))
      return {reason:'filtered' as const,input:'{}'}
    const ref=q.key?fieldValue(data,q.key):undefined
    if(q.key&&(ref==null||ref===''))return {reason:'unmatched' as const,input:'{}'}
    return {input:select(q,data),reason:'pending' as const}
  }
  const receive=db.transaction((id:string,key:string,data:object,chain:string[]=[],reason?:EventReason,at=now(),unsafe=false,verified=false)=>{
    if(!enabled())return
    const event=digest(key)
    if(db.prepare('SELECT 1 FROM flow_events WHERE watcher=? AND event=?').get(id,event))return
    const t=db.prepare('SELECT * FROM flow_triggers WHERE id=?').get(id) as Store|undefined
    if(!t)return
    if(!t.active){
      if(db.prepare('SELECT 1 FROM flow_archived WHERE flow=?').get(t.flow)){
        db.prepare("INSERT OR IGNORE INTO flow_events(watcher,event,at,reason,input,chain,type) VALUES(?,?,?,'archived','{}','[]',?)").run(id,event,at,t.type)
        trim(id)
      }
      return
    }
    const q:TriggerSpec=JSON.parse(t.spec)
    const op='event-'+digest([id,event])
    if(db.prepare('SELECT 1 FROM flow_runs WHERE id=? UNION ALL SELECT 1 FROM flow_retired WHERE id=?').get(op,op))return
    const why=check(t,chain)??reason??(exceeded(id,q.hourly)?'hourly':undefined)
    let status:EventReason=why??'pending'
    let input='{}',batch:string|null=null,due=now()
    const correlation=q.key?fieldValue(data,q.key):undefined
    if(status==='pending'){
      try{
        const sample=trial(q,data)
        status=sample.reason
        input=sample.input
      }catch{status='invalid'}
    }
    const group=q.group && fieldValue(data,q.group)
    if(status==='pending' && group!=null && q.group){
      batch=digest([group,correlation,chain])
      const old=db.prepare("SELECT due FROM flow_events WHERE watcher=? AND batch=? AND reason='pending' AND due>?")
        .pluck().get(id,batch,now())
      due=Number(old??now()+60000)
      if(old)db.prepare("UPDATE flow_events SET reason='joined',input='{}' WHERE watcher=? AND batch=? AND reason='pending' AND due=?")
        .run(id,batch,due)
    }
    if(status==='pending'&&Number(db.prepare("SELECT count(*) FROM flow_events WHERE watcher=? AND reason='pending'").pluck().get(id))>=1024)status='hourly'
    if(status!=='pending')input='{}'
    db.prepare('INSERT INTO flow_events VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)').run(id,event,
      q.repo??(q.type==='webhook'?'webhook':'claudinei'),q.type,at,input,JSON.stringify(chain),
      correlation==null?null:digest(String(correlation)),batch,due,status)
    if(status==='pending')db.prepare('INSERT INTO flow_delivery VALUES(?,?,?,?)').run(id,event,t.revision,+(unsafe||q.type==='webhook'&&!(verified&&q.signed&&q.trustSigned)))
    trim(id)
  })
  function cause(run:string){
    if(!run)return []
    const r=db.prepare('SELECT root,flow FROM flow_runs WHERE id=?').get(run) as {root:string;flow:string}|undefined
    if(!r)return []
    const ids=JSON.parse(String(db.prepare('SELECT chain FROM flow_causes WHERE run=?').pluck().get(r.root)??'[]')) as string[]
    for(const v of db.prepare('SELECT flow FROM flow_runs WHERE root=?').pluck().all(r.root) as string[])if(!ids.includes(v))ids.push(v)
    return ids
  }
  const waitingInbox=db.prepare("SELECT * FROM flow_inbox WHERE id NOT IN (SELECT item FROM flow_faults WHERE kind='inbox' AND due>?) ORDER BY id LIMIT 128")
  const waitingEvents=db.prepare("SELECT * FROM flow_events WHERE reason='pending' AND due<=? AND watcher||':'||event NOT IN (SELECT item FROM flow_faults WHERE kind='event' AND due>?) ORDER BY due,rowid LIMIT 64")
  function drain(){
    if(!enabled())return
    db.prepare('DELETE FROM flow_starts WHERE started<=?').run(now()-3600000)
    collect()
    const owner=(id:string)=>()=>db.prepare('SELECT owner,project FROM flow_triggers WHERE id=?').get(id) as Scope
    const inbox=waitingInbox.all(now()) as
      {id:number;watcher:string;engine:string;result:string;source:string;task:number;cause:string;at:number}[]
    for(const row of inbox)opts.guard('inbox',String(row.id),owner(row.watcher),db.transaction(()=>{
      const origin=row.cause || (row.task && db.prepare('SELECT run FROM flow_effects WHERE task=?').pluck().get(row.task))
      const t=db.prepare('SELECT type FROM flow_triggers WHERE id=?').pluck().get(row.watcher)
      const key=String(t)+':'+(t==='terminal.waiting'||t==='flow.finished'||String(t).startsWith('task.')?row.source:row.id)
      receive(row.watcher,key,{id:row.source,engine:row.engine,result:row.result},cause(String(origin??'')),undefined,row.at,!!(origin&&db.prepare("SELECT 1 FROM flow_runs r JOIN flow_unsafe u ON u.root=r.root WHERE r.id=?").get(origin)))
      db.prepare('DELETE FROM flow_inbox WHERE id=?').run(row.id)
    }))
    const rows=waitingEvents.all(now(),now()) as Delivery[]
    for(const row of rows)opts.guard('event',row.watcher+':'+row.event,owner(row.watcher),db.transaction(()=>{
      const {watcher,event,input,correlation}=row
      if(!db.prepare("SELECT 1 FROM flow_events WHERE watcher=? AND event=? AND reason='pending'").get(watcher,event))return
      const t=db.prepare('SELECT * FROM flow_triggers WHERE id=?').get(watcher) as Store
      const config:TriggerSpec=JSON.parse(t.spec)
      const chain:string[]=JSON.parse(row.chain)
      let why=check(t,chain),run:string|undefined
      const meta=db.prepare('SELECT revision,unsafe FROM flow_delivery WHERE watcher=? AND event=?').get(watcher,event) as {revision:number;unsafe:number}|undefined
      if(meta&&meta.revision!==t.revision)why='version'
      if(!why && exceeded(watcher,config.hourly))
        why='hourly'
      if(!why){
        try{
          db.transaction(()=>{
            if(config.signal&&correlation){
              run=opts.deliver(t,t.flow,config.signal,correlation,input,chain)
              why=run?'signal':'unmatched'
            }else{
              const r=opts.create(t,t.flow,t.revision,'event-'+digest([watcher,event]),undefined,input,config.pinned)
              db.prepare('INSERT INTO flow_causes VALUES(?,?)').run(r.id,row.chain)
              run=r.id
              const count=Number(db.prepare(`SELECT count(*) FROM flow_runs WHERE flow=? AND active=1
                AND id<>? AND (slot=1 OR json_extract(snapshot,'$.state')='queued')`).pluck().get(t.flow,r.id))
              const pool=r.plan.queue
              const full=pool&&Number(db.prepare('SELECT count(*) FROM flow_runs WHERE pool=? AND slot=1')
                .pluck().get(pool.name))>=pool.limit
              why=full||count>=(r.plan.concurrency??1)?'queued':'started'
            }
          })()
        }catch(e){why=e instanceof Error&&e.message==='financeLimit'?'financeLimit':'invalid';run=undefined}
      }
      if(run){
        // O sinal usa a execução que já existe. Conserve sua identidade após a rotação.
        if(why==='signal')db.prepare('INSERT OR IGNORE INTO flow_retired VALUES(?)').run('event-'+digest([watcher,event]))
        db.prepare('INSERT INTO flow_starts VALUES(?,?,?)').run(watcher,event,now())
        if(!meta||meta.unsafe)db.prepare('INSERT OR IGNORE INTO flow_unsafe SELECT root FROM flow_runs WHERE id=?').run(run)
      }
      db.prepare("UPDATE flow_events SET input='{}',reason=?,run=?,started=? WHERE watcher=? AND event=? AND reason='pending'")
        .run(why,run??null,run?now():null,watcher,event)
      trim(watcher)
    }).immediate)
  }
  return {add,rotate,revoke,list,enabled,webhook,receive,drain,check,trial}
}
