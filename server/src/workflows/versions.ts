import {randomUUID} from 'node:crypto'
import type {Db} from '../db.js'
import type {CodeCard,Files,Header,Review,Source} from '../../../shared/workflow-code.js'
import type {approvals} from './grants.js'
import type {Flow,Plan,GrantOptions} from '../../../shared/workflows.js'
import {digest,type Scope} from './journal.js'
import {conflict,schedule} from './plan.js'
import {checkCode,sourceFiles} from './code.js'

type Row={id:string;owner:number;project:number;tabId:string|null;origin:string|null;files:string;review:string;published:string|null}
export function nextDue(plan:Plan,now:number){
  return plan.code?.interval?now+plan.code.interval:schedule(plan.cron,now)
}

export function versions(db:Db,now:()=>number,allowed:(s:Scope)=>boolean,path:(project:number)=>string,definition:(s:Scope,id:string)=>Flow,grants:ReturnType<typeof approvals>){
  db.exec(`
    CREATE TABLE IF NOT EXISTS flow_archived(flow TEXT PRIMARY KEY REFERENCES flow_plans(id) ON DELETE CASCADE,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS flow_code_drafts(
      id TEXT PRIMARY KEY,owner INTEGER NOT NULL,project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      tabId TEXT,origin TEXT,files TEXT NOT NULL,review TEXT NOT NULL,published TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS flow_folder ON flow_code_drafts(project,owner,origin) WHERE origin IS NOT NULL;
    CREATE TABLE IF NOT EXISTS flow_code_versions(
      flow TEXT REFERENCES flow_plans(id) ON DELETE CASCADE,hash TEXT,files TEXT NOT NULL,header TEXT NOT NULL,
      approvedBy INTEGER NOT NULL,approvedAt INTEGER NOT NULL,PRIMARY KEY(flow,hash));
  `)
  function row(s:Scope,id:string){
    const r=db.prepare('SELECT * FROM flow_code_drafts WHERE id=? AND project=? AND owner IN (0,?)').get(id,s.project,s.owner) as Row|undefined
    if(!r || !allowed(s))return conflict()
    return r
  }
  function card(r:Row):CodeCard{
    const review:Review=JSON.parse(r.review)
    return {...review,id:r.id,tabId:r.tabId??undefined,origin:r.origin??undefined,published:r.published??undefined,
      label:review.header?.name??r.origin??'index.ts'}
  }
  function cards(s:Scope){
    return (db.prepare('SELECT id,review,origin,published,tabId FROM flow_code_drafts WHERE project=? AND owner IN (0,?) AND id NOT IN (SELECT flow FROM flow_archived) ORDER BY rowid DESC')
      .all(s.project,s.owner) as Row[]).map(card)
  }
  function pinned(id:string,hash:string){
    const r=db.prepare('SELECT files,header FROM flow_code_versions WHERE flow=? AND hash=?').get(id,hash) as {files:string;header:string}|undefined
    if(!r)throw Error('changed')
    const files:Files=JSON.parse(r.files)
    const header:Header=JSON.parse(r.header)
    if(digest([files,header])!==hash)throw Error('changed')
    return {files,header}
  }
  function read(s:Scope,id:string):Source{
    const r=row(s,id)
    const followers=Number(db.prepare("SELECT count(*) FROM flow_triggers WHERE active AND flow=? AND NOT coalesce(json_extract(spec,'$.pinned'),0)").pluck().get(id))
    return {...card(r),followers,files:JSON.parse(r.files),before:r.published?pinned(id,r.published).files:undefined}
  }
  async function put(s:Scope,files:Files,id?:string,previous?:string,origin?:string,tabId?:string,valid=()=>true){
    if(!id && Number(db.prepare('SELECT count(*) FROM flow_code_drafts WHERE project=? AND owner=? AND published IS NULL').pluck().get(s.project,s.owner))>=100)throw Error('draftLimit')
    const review=await checkCode(files)
    if(!valid() || (s.owner!==0 && !allowed(s)))return conflict()
    return db.transaction(()=>{
      if(id){
        const before=row(s,id)
        if(card(before).hash!==previous || (before.origin && before.origin!==origin))return conflict()
        db.prepare('UPDATE flow_code_drafts SET files=?,review=?,owner=? WHERE id=?')
          .run(JSON.stringify(files),JSON.stringify(review),s.owner,id)
      }else{
        if(Number(db.prepare('SELECT count(*) FROM flow_code_drafts WHERE project=? AND owner=? AND published IS NULL').pluck().get(s.project,s.owner))>=100)throw Error('draftLimit')
        id=randomUUID()
        db.prepare('INSERT INTO flow_code_drafts VALUES(?,?,?,?,?,?,?,NULL)')
          .run(id,s.owner,s.project,tabId??null,origin??null,JSON.stringify(files),JSON.stringify(review))
      }
      return {...review,id}
    }).immediate()
  }
  function draft(s:Scope,files:Files,id?:string,previous?:string){
    if(!allowed(s))return conflict()
    return put(s,files,id,previous)
  }
  function propose(project:number,tabId:string,files:Files,valid:()=>boolean){
    return put({project,owner:0},files,undefined,undefined,undefined,tabId,valid)
  }
  function sync(s:Scope,folder:string){
    if(!allowed(s))return conflict()
    const r=cards(s).find(d=>d.origin===folder)
    return put(s,sourceFiles(path(s.project),folder),r?.id,r?.hash,folder)
  }
  function approve(s:Scope,id:string,hash:string,grant?:GrantOptions){
    return db.transaction(()=>{
      const r=row(s,id),d=card(r),h=d.header
      if(db.prepare('SELECT 1 FROM flow_archived WHERE flow=?').get(id))return conflict()
      if(!h||d.issue||hash!==d.hash||hash===d.published||digest([JSON.parse(r.files),h])!==hash)return conflict()
      if(r.origin && digest([sourceFiles(path(s.project),r.origin),h])!==hash)return conflict()
      const {version,interval,permissions,...options}=h
      const plan:Plan={...options,steps:[],code:{hash,version,interval,tabId:d.tabId}}
      const due=nextDue(plan,now())
      if(r.published){
        if(!db.prepare('UPDATE flow_plans SET revision=revision+1,definition=?,enabled=1,due=? WHERE id=? AND owner=? AND project=?')
          .run(JSON.stringify(plan),due,id,s.owner,s.project).changes)return conflict()
      }else db.prepare('INSERT INTO flow_plans VALUES(?,?,?,1,?,1,?)').run(id,s.owner,s.project,JSON.stringify(plan),due)
      db.prepare('INSERT OR IGNORE INTO flow_code_versions VALUES(?,?,?,?,?,?)')
        .run(id,hash,r.files,JSON.stringify(h),s.owner,now())
      db.prepare('UPDATE flow_code_drafts SET published=?,owner=? WHERE id=?').run(hash,s.owner,id)
      const approved=definition(s,id)
      grants.approve(s,approved,grant,permissions.operations)
      return approved
    }).immediate()
  }
  function toggle(s:Scope,id:string,revision:number,on:boolean){
    const f=definition(s,id)
    if(!allowed(s)||!f.code||f.revision!==revision)return conflict()
    db.prepare('UPDATE flow_plans SET enabled=?,due=?,revision=revision+1 WHERE id=?')
      .run(+on,on?nextDue(f,now()):null,id)
  }
  function discard(s:Scope,id:string,hash:string){
    db.transaction(()=>{
      const r=row(s,id)
      if(card(r).hash!==hash||hash===r.published)return conflict()
      if(r.published){
        const {files,header}=pinned(id,r.published)
        db.prepare('UPDATE flow_code_drafts SET files=?,review=? WHERE id=?')
          .run(JSON.stringify(files),JSON.stringify({header,hash:r.published}),id)
      }else db.prepare('DELETE FROM flow_code_drafts WHERE id=?').run(id)
    }).immediate()
  }
  function archive(s:Scope,id:string,revision:number){
    if(!allowed(s))return conflict()
    db.transaction(()=>{
      if(definition(s,id).revision!==revision)return conflict()
      db.prepare('INSERT INTO flow_archived VALUES(?,?)').run(id,now())
      db.prepare('UPDATE flow_plans SET enabled=0,due=NULL,revision=revision+1 WHERE id=?').run(id)
    }).immediate()
  }
  // Restaurar nunca religa o cron nem autoriza efeitos de uma versão arquivada.
  function restore(s:Scope,id:string,revision:number){
    if(!allowed(s))return conflict()
    db.transaction(()=>{
      const ok=db.prepare('DELETE FROM flow_archived WHERE flow=? AND flow IN (SELECT id FROM flow_plans WHERE project=? AND owner=? AND revision=?)')
        .run(id,s.project,s.owner,revision)
      if(!ok.changes)return conflict()
      db.prepare('UPDATE flow_plans SET revision=revision+1 WHERE id=?').run(id)
    }).immediate()
  }
  return {discard,archive,restore,draft,propose,sync,read,approve,pinned,cards,toggle}
}
