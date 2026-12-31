import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { SessionInfo, SessionManager } from '../claude/manager.js'
import { canAccessProject } from '../auth/guards.js'
import type { Db } from '../db.js'
import { getEngine } from '../engine/index.js'
import { lastEventsOf, readPage } from '../history-page.js'
import { createProjectsService } from '../projects.js'
import { createTasksService, type Task } from '../tasks.js'

export type Executor = { attempt:string; tabId:string; localId:string; generation:string }
type Link = Executor & {task:number; project:number; engine:string; conversation:string|null}
export type LinkedTask = Task & {executor?:Executor}

export function matches(t:Task, link:Link) {
  return t.status!=='queued' && t.toProjectId===link.project && t.toTabId===link.tabId && t.toEngine===link.engine
}
export function same(link:Link,s?:SessionInfo):s is SessionInfo {
  return !!s && s.projectId===link.project && s.engine===link.engine && s.tabId===link.tabId &&
    s.localId===link.localId && s.generation===link.generation &&
    (!link.conversation || s.engineSessionId===link.conversation)
}

// A tarefa aponta somente à entrega atual. Nova reserva invalida o identificador
// anterior, inclusive se as duas ocorreram dentro do mesmo segundo.
export function executionLinks(db:Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS task_execution_links(
    task INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    attempt TEXT NOT NULL,project INTEGER NOT NULL,engine TEXT NOT NULL,tabId TEXT NOT NULL,
    localId TEXT NOT NULL,generation TEXT NOT NULL,conversation TEXT)`)
  const get=(id:number)=>db.prepare('SELECT * FROM task_execution_links WHERE task=?').get(id) as Link|undefined
  function start(t:Task,s?:SessionInfo) {
    db.prepare('DELETE FROM task_execution_links WHERE task=?').run(t.id)
    if (!s?.generation || !s.tabId || s.tabId!==t.toTabId || s.projectId!==t.toProjectId || s.engine!==t.toEngine) return
    const attempt=randomUUID()
    db.prepare('INSERT INTO task_execution_links VALUES (?,?,?,?,?,?,?,?)')
      .run(t.id,attempt,s.projectId,s.engine,s.tabId,s.localId,s.generation,s.engineSessionId)
    return get(t.id)
  }
  function remember(link:Link,s?:SessionInfo) {
    if (!link.conversation && same(link,s) && s.engineSessionId)
      db.prepare('UPDATE task_execution_links SET conversation=? WHERE task=? AND attempt=? AND conversation IS NULL')
        .run(s.engineSessionId,link.task,link.attempt)
  }
  function attach(rows:Task[]):LinkedTask[] {
    const links=db.prepare('SELECT * FROM task_execution_links WHERE task IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(rows.map(t=>t.id))) as Link[]
    const byId=new Map(links.map(l=>[l.task,l]))
    return rows.map(t=>{
      const l=byId.get(t.id)
      if (!l || !matches(t,l)) return t
      const {attempt,tabId,localId,generation}=l
      return {...t,executor:{attempt,tabId,localId,generation}}
    })
  }
  function reattach(t:Task,s?:SessionInfo){
    const old=get(t.id)
    if(!old)return start(t,s)
    if(!s?.generation || !matches(t,old) || old.tabId!==s.tabId || old.project!==s.projectId ||
       old.engine!==s.engine || old.conversation && old.conversation!==s.engineSessionId)return
    db.prepare('UPDATE task_execution_links SET localId=?,generation=?,conversation=? WHERE task=? AND attempt=?')
      .run(s.localId,s.generation,s.engineSessionId,t.id,old.attempt)
    return get(t.id)
  }
  return {get,start,attach,remember,reattach}
}

export function registerExecutionLinks(app:FastifyInstance,db:Db,manager:SessionManager) {
  const links=executionLinks(db),tasks=createTasksService(db),projects=createProjectsService(db)
  app.get('/api/orchestrator/tasks/:id/execution',async(req,reply)=>{
    const id=Number((req.params as {id:string}).id)
    const {attempt,before} = req.query as {attempt?:string;before?:string}
    const missing=()=>reply.code(404).send({error:'not_found'})
    if (!Number.isSafeInteger(id) || !attempt) return missing()
    const link=links.get(id)
    function allowed(l:Link){
      const t=tasks.get(id)
      return (!req.accessAllowed || req.accessAllowed()) && t && matches(t,l) && canAccessProject(req.authUser,t.toProjectId) &&
        (t.fromProjectId===null || canAccessProject(req.authUser,t.fromProjectId)) && links.get(id)?.attempt===attempt
    }
    if (!link || !allowed(link)) return missing()
    const unavailable=()=>allowed(link)?{kind:'unavailable',attempt}:missing()
    const s=manager.get(link.localId)
    if (before===undefined && same(link,s) && !['stopped','dead','in_terminal'].includes(s.status)) {
      links.remember(link,s)
      const current=tasks.get(id)?.status==='in_progress'
      return {kind:'live',attempt,localId:s.localId,tabId:s.tabId,generation:s.generation,conversation:s.engineSessionId,
        ...(current && {question:s.pendingQuestion?.toolUseId,permission:s.pendingPermissions?.[0]?.requestId})}
    }
    const project=projects.get(link.project)
    if (!project || !link.conversation || (before!=null && (!Number.isSafeInteger(+before)||+before<0))) return unavailable()
    try {
      const page=await readPage(getEngine(link.engine),project.path,link.conversation,
        {before:before==null?undefined:Number(before),minItems:80})
      if (!allowed(link)) return missing()
      return {kind:'archive',attempt,page:lastEventsOf(page,80)}
    } catch { return unavailable() }
  })
  return links
}
