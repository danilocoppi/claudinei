import type {Db} from '../db.js'
import type {FlowNotice,FlowDecision} from '../../../shared/workflows.js'
import type {Scope,Run,Entry} from './journal.js'
import {units} from './plan.js'

// O aviso nunca leva o código, arquivos, argumentos nem resultados anteriores.
export function attention(db:Db,enabled:()=>boolean,allowed:(s:Scope)=>boolean){
  function list(owner:number,project?:number):FlowNotice[]{
    if(!enabled())return []
    const where=project==null?'':' AND r.project=?'
    const params=project==null?[owner]:[owner,project]
    const rows=db.prepare(`SELECT r.project,r.snapshot,s.body FROM flow_runs r JOIN flow_steps s ON s.run=r.id
      WHERE r.owner=? ${where} AND r.active=1 AND r.slot=1 AND json_valid(s.body) AND json_valid(r.snapshot) AND
      (json_extract(s.body,'$.state') IN ('approval','uncertain') OR
      (json_extract(s.body,'$.state')='waiting' AND json_extract(s.body,'$.error') IN ('vault','daily')) OR
      (json_extract(s.body,'$.kind')='signal' AND json_extract(s.body,'$.state')='waiting'))
      ORDER BY r.rowid,s.step,s.rank`).all(...params) as {project:number;snapshot:string;body:string}[]
    const notices:FlowNotice[]=[]
    for(const row of rows){
      if(!allowed({owner,project:row.project}))continue
      const r:Run=JSON.parse(row.snapshot),e:Entry=JSON.parse(row.body)
      const u=units(r.plan).find(p=>p.name===e.name)?.unit
      if(!u||r.step!==e.step||!['waiting','approval','uncertain'].includes(r.state))continue
      if(e.state==='waiting'&&(e.error==='vault'||e.error==='daily')){
        if(project==null)notices.push({project:row.project,label:r.plan.name,key:JSON.stringify([r.id,e.name,e.error,e.vault]),
          decision:{kind:'vault',vault:e.vault,run:r.id,name:e.name,label:r.plan.name,revision:r.revision,title:e.error}})
        continue
      }
      const kind=e.state==='uncertain'?'uncertain':u.kind
      if(kind!=='uncertain'&&kind!=='approval'&&kind!=='signal'&&kind!=='ask')continue
      const decision:FlowDecision={kind,run:r.id,name:e.name,revision:r.revision,label:r.plan.name,title:u.text,
        choices:u.kind==='ask'?u.choices:undefined,signal:u.kind==='signal'?u.signal:undefined,
        json:u.kind==='code'||u.kind==='agent'&&!!(u.schema||u.returns)}
      notices.push({project:row.project,label:r.plan.name,key:JSON.stringify([r.id,e.name,e.attempt,kind]),decision})
    }
    if(project==null){
      const drafts=db.prepare(`SELECT id,project,review FROM flow_code_drafts WHERE owner IN (0,?) AND
        id NOT IN (SELECT flow FROM flow_archived) AND published IS NOT json_extract(review,'$.hash')
        AND json_extract(review,'$.header.name') IS NOT NULL AND json_extract(review,'$.issue') IS NULL`)
        .all(owner) as {id:string;project:number;review:string}[]
      for(const row of drafts){
        if(!allowed({owner,project:row.project}))continue
        const {hash,header}=JSON.parse(row.review)
        notices.push({key:row.id+'/'+hash,project:row.project,label:header.name,draft:row.id,hash})
      }
    }
    return notices
  }
  // O QR recebe só pendências de execução do projeto da sessão concedida.
  function phone(s:Scope){
    return list(s.owner,s.project).flatMap(row=>'decision' in row?[row.decision]:[]).slice(0,12)
  }
  return {list,phone}
}
