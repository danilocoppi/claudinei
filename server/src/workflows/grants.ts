import {operationUse,type LocalVault} from '../local-vault.js'
import {privateHttp} from '../private-http.js'
import type {Db} from '../db.js'
import {command,folder,fileIdentity} from '../private-command.js'
import type {Flow,GrantInfo,GrantOptions,PrivateSpec,VaultWait,CredentialReview} from '../../../shared/workflows.js'
import {digest,type Scope,type Run} from './journal.js'
import {conflict,grantOptions,units} from './plan.js'

export class WaitingCredential extends Error{
  constructor(readonly detail:VaultWait){super('vault')}
}
type Seal={operation:string;stamp:string;refs:(string|null)[]}
type Grant={until:number;daily:number;revoked:number;approved:string;internal:number}
const day=86400000
const switches=()=>process.env.CLAUDINEI_WORKFLOW_SECRETS!=='0'&&process.env.CLAUDINEI_PRIVATE_CARDS!=='0'

export function commandSpec(q:PrivateSpec){
  if('url' in q)return privateHttp.parse({operation:'http',purpose:'workflow',...q})
  return command.parse({operation:'command',purpose:'workflow',argv:q.argv,cwd:q.cwd,
    fields:Object.entries(q.secrets).map(([name,entry])=>({name,label:name,
      ...(typeof entry==='string'?{credential:entry,delivery:'env'}:entry)}))})
}

export function approvals(db:Db,now:()=>number,allowed:(s:Scope)=>boolean,root:(id:number)=>string,
  abort:(id:string)=>void,local?:LocalVault){
  db.exec(`
    CREATE TABLE IF NOT EXISTS private_credentials(
      project_id INTEGER NOT NULL,name TEXT NOT NULL,label TEXT NOT NULL,ref TEXT NOT NULL,fields TEXT NOT NULL,
      PRIMARY KEY(project_id,name));
    CREATE TABLE IF NOT EXISTS flow_grants(
      flow TEXT REFERENCES flow_plans(id) ON DELETE CASCADE,revision INTEGER,owner INTEGER,project INTEGER,
      until INTEGER,daily INTEGER,internal INTEGER,approved TEXT,revoked INTEGER,PRIMARY KEY(flow,revision));
    CREATE TABLE IF NOT EXISTS flow_uses(
      run TEXT,name TEXT,attempt INTEGER,at INTEGER,flow TEXT,revision INTEGER,operation TEXT,state TEXT,
      PRIMARY KEY(run,name,attempt),FOREIGN KEY(flow,revision) REFERENCES flow_grants(flow,revision) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS flow_uses_at ON flow_uses(flow,revision,at);
  `)
  const get=(s:Scope,id:string,rev:number)=>db.prepare('SELECT * FROM flow_grants WHERE owner=? AND project=? AND flow=? AND revision=?')
    .get(s.owner,s.project,id,rev) as Grant|undefined
  function identify(project:number,spec:PrivateSpec){
    const op=commandSpec(spec)
    const localNames=(()=>{try{return local?.names(project)??[]}catch{throw Error('vault')}})()
    const refs=op.fields.map(f=>{
      const own=localNames.find(n=>n.name===f.credential)
      if(own)return 'local:'+own.id
      const row=db.prepare('SELECT ref,fields FROM private_credentials WHERE project_id=? AND name=?')
        .get(project,f.credential!) as {ref:string;fields:string}|undefined
      return row&&JSON.parse(row.fields).includes(f.name)?row.ref:null
    })
    const base=root(project),cwd=op.operation==='http'?base:folder(base,op.cwd)
    if(!cwd)return conflict()
    const stamp=op.operation==='http'?digest(op):digest([op,cwd,fileIdentity(base,cwd,op.argv)])
    const seal:Seal={operation:JSON.stringify(spec),stamp,refs:refs.map(v=>v?digest(v):null)}
    return {refs,seal,op,cwd}
  }
  function approve(s:Scope,f:Flow,grant?:GrantOptions,declared?:Record<string,PrivateSpec>){
    const specs:Record<string,PrivateSpec>=declared??Object.fromEntries(units(f).flatMap<[string,PrivateSpec]>(({unit:u,name})=>
      u.kind==='http'?[[name,{method:u.method,url:u.url,fields:u.fields}]]:
      u.kind==='command'&&u.secrets?[[name,{argv:u.argv,cwd:u.cwd,secrets:u.secrets}]]:[]))
    if(!Object.keys(specs).length||!f.enabled)return
    if(!allowed(s)||!switches())return conflict()
    const q=grantOptions.parse(grant)
    const approved=Object.fromEntries(Object.entries(specs).map(([name,spec])=>[name,identify(s.project,spec).seal]))
    db.prepare('INSERT INTO flow_grants VALUES(?,?,?,?,?,?,?,?,0)').run(f.id,f.revision,s.owner,s.project,now()+q.days*day,q.daily,+!!q.internal,JSON.stringify(approved))
  }
  // Reserva curta para a leitura externa. O uso durável nasce apenas com a intenção.
  const reading=new Map<string,number>()
  const scope=(r:Run)=>r.flow+'/'+r.approvedRevision
  function hold(r:Run){
    const k=scope(r)
    reading.set(k,(reading.get(k)??0)+1)
    return ()=>{
      const n=reading.get(k)!
      if(n>1)reading.set(k,n-1)
      else reading.delete(k)
    }
  }
  function inspect(r:Run,name:string,spec:PrivateSpec,renew?:string[]){
    const rev=r.approvedRevision??0
    const g=get(r,r.flow,rev)
    if(!g||g.revoked||!allowed(r))throw Error('revoked')
    if(now()>=g.until)throw Error('expiredGrant')
    if(!switches())throw Error('vault')
    if(db.prepare('SELECT 1 FROM flow_unsafe WHERE root=?').get(r.root))throw Error('untrusted')
    if(Number(db.prepare('SELECT count(*) FROM flow_uses WHERE flow=? AND revision=? AND at>?').pluck()
      .get(r.flow,rev,now()-day))+(reading.get(scope(r))??0)>=g.daily)throw Error('daily')
    const entry:Seal=JSON.parse(g.approved)[name]
    const actual=identify(r.project,spec)
    if(!entry||entry.stamp!==actual.seal.stamp)throw Error('changed')
    for(const [i,v] of actual.refs.entries()){
      const credential=actual.op.fields[i].credential!
      if(!v||v.startsWith('local:')){
        const reason=local?.permission(r.project,credential,operationUse(actual.op))??'missing'
        if(reason!=='allowed')throw new WaitingCredential({reason,credential})
        if(!v)throw Error('vault')
        if(entry.refs[i]&&entry.refs[i]!==actual.seal.refs[i]){
          if(!renew)throw new WaitingCredential({reason:'renew',credential})
          renew.push(credential)
        }
      }else{
        if(!v.startsWith('op://')||process.env.CLAUDINEI_OP_DISABLED==='1')throw Error('vault')
        if(entry.refs[i]&&entry.refs[i]!==actual.seal.refs[i])throw Error('changed')
      }
    }
    return {...actual,refs:actual.refs as string[],internal:!!g.internal}
  }
  // Só a associação do nome ao novo cadastro muda. Versão, operação,
  // cota, prazo e revogação da autorização original continuam valendo.
  function review(r:Run,name:string,expected?:string):CredentialReview{
    const version=r.approvedRevision!,g=get(r,r.flow,version)
    if(!g)return conflict()
    const approved=JSON.parse(g.approved)
    const entry:Seal=approved[name]
    if(!entry)return conflict()
    const operation:PrivateSpec=JSON.parse(entry.operation),credentials:string[]=[]
    const {seal}=inspect(r,name,operation,credentials)
    if(!credentials.length)return conflict()
    const revisions=local?.names(r.project).filter(c=>credentials.includes(c.name)).map(c=>[c.id,c.revision])
    const proof=digest([r.id,r.revision,version,name,entry,seal,revisions])
    if(expected!==undefined){
      if(expected!==proof)return conflict()
      approved[name]=seal
      if(!db.prepare('UPDATE flow_grants SET approved=? WHERE flow=? AND revision=? AND approved=? AND revoked=0')
        .run(JSON.stringify(approved),r.flow,version,g.approved).changes)return conflict()
    }
    return {version,credentials,operation,proof,until:g.until,daily:g.daily}
  }
  function reserve(r:Run,name:string,attempt:number,seal:Seal){
    const g=get(r,r.flow,r.approvedRevision!)!
    const approved=JSON.parse(g.approved)
    // Vincule uma referência antes ausente no primeiro uso autorizado.
    if(approved[name].refs.includes(null)){
      approved[name]=seal
      db.prepare('UPDATE flow_grants SET approved=? WHERE flow=? AND revision=?').run(JSON.stringify(approved),r.flow,r.approvedRevision!)
    }
    db.prepare("INSERT INTO flow_uses VALUES(?,?,?,?,?,?,?,'unknown')").run(r.id,name,attempt,now(),r.flow,r.approvedRevision!,seal.operation)
  }
  function outcome(run:string,name:string,attempt:number,state:string){
    db.prepare('UPDATE flow_uses SET state=? WHERE run=? AND name=? AND attempt=?').run(state,run,name,attempt)
  }
  function revoke(s:Scope,id:string,rev:number){
    if(!allowed(s)||!get(s,id,rev))return conflict()
    db.prepare('UPDATE flow_grants SET revoked=1 WHERE flow=? AND revision=?').run(id,rev)
    for(const r of db.prepare("SELECT id FROM flow_runs WHERE active=1 AND flow=? AND json_extract(snapshot,'$.approvedRevision')=?")
      .pluck().all(id,rev) as string[]){
      db.prepare('UPDATE flow_runs SET wake=0 WHERE id=? AND wake IS NOT NULL').run(r)
      abort(r)
    }
    db.prepare('UPDATE flow_marks SET catalog=catalog+1').run()
  }
  function list(s:Scope){
    if(!allowed(s))return conflict()
    const rows=db.prepare("SELECT g.flow,g.revision,g.until,g.daily,g.revoked,json_extract(v.definition,'$.name') AS name FROM flow_grants g JOIN flow_revisions v ON v.flow=g.flow AND v.revision=g.revision WHERE g.owner=? AND g.project=? ORDER BY g.rowid DESC")
      .all(s.owner,s.project) as GrantInfo[]
    return rows.map(g=>({...g,uses:db.prepare("SELECT at,name,operation,state,json_type(operation,'$.url') IS NOT NULL AS http FROM flow_uses WHERE flow=? AND revision=? ORDER BY rowid DESC LIMIT 12").all(g.flow,g.revision) as GrantInfo['uses']}))
  }
  return {approve,inspect,review,hold,reserve,outcome,revoke,list}
}
