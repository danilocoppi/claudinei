import { realpathSync, statSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { brief, type AgentAction, type AgentProgress } from '../../../shared/subagent-progress.js'
import type { BackgroundTask } from '../../../shared/background-tasks.js'
import type { LinkedTask } from './execution-links.js'
import type { Task } from '../tasks.js'
import type { AuthUser } from '../auth/plugin.js'
import { canAccessProject } from '../auth/guards.js'
import { fileOfAction } from '../engine/subagent-activity.js'
import type { ProjectsService } from '../projects.js'

export function visibleTask(user:AuthUser|undefined,t:Pick<Task,'toProjectId'|'fromProjectId'>) {
  return canAccessProject(user,t.toProjectId)
}

// A tarefa pertence ao destino. Não expomos conteúdo nem referências
// cruzadas a quem vê apenas o lado que recebeu o pedido.
export function publicTask(user:AuthUser|undefined,t:LinkedTask,evidence=false) {
  const limited = user?.kind==='user' && !user.isAdmin
  const hidden=t.fromProjectId!=null && !canAccessProject(user,t.fromProjectId)
  const {id,toProjectId,toProjectName,toEngine,requestedEngine,requestedTabId,toTabId,
    createdAt,updatedAt,spentTokens,status} = t
  return {id,toProjectId,toProjectName,toEngine,requestedEngine,requestedTabId,toTabId,
    createdAt,updatedAt,spentTokens,status,
    fromProjectId:hidden?null:t.fromProjectId,fromProjectName:hidden?null:t.fromProjectName,
    fromEngine:hidden?null:t.fromEngine,fromTabId:hidden?null:t.fromTabId,
    ...(!hidden && t.executor && {executor:t.executor}),...(hidden && {restricted:true,guidanceAttempt:t.executor?.attempt}),description:hidden?'':t.description,
    result:hidden||evidence?null:t.result, parentTaskId:limited?null:t.parentTaskId,
    rootTaskId:limited && t.rootTaskId!==id?null:t.rootTaskId,depth:limited?null:t.depth}
}

function publicFile(a:AgentAction,root?:string) {
  const file=fileOfAction.get(a)
  if (!file || a.state!=='finished' || !root) return
  try {
    const base=realpathSync(root)
    const target=realpathSync(resolve(base,file.path))
    if (!target.startsWith(base+sep) || !statSync(target).isFile()) return
    return {kind:file.kind,path:relative(base,target)}
  } catch { return }
}

export function publicReports(agents:readonly AgentProgress[], projectId:number, projects?:ProjectsService) {
  const root = agents.some(p=>p.recent.some(a=>fileOfAction.has(a))) ? projects?.get(projectId)?.path : undefined
  return agents.map(({id,taskId,runId,engine,description,type,model,lastActivityAt,toolCount,
      planDeclared,steps,recent,waitingFor,unavailable})=>({
    id,taskId,runId,engine,description:brief(description),type:brief(type),model:brief(model,80)||undefined,
    lastActivityAt,toolCount,planDeclared,unavailable:unavailable===true||undefined,waitingFor:waitingFor==='operator'||waitingFor==='tool'?waitingFor:undefined,
    steps:steps.map(({id,name,status})=>({id,name:brief(name),status})),
    recent:recent.slice(0,5).map(a=>({id:a.id,name:brief(a.name,60),state:a.state,category:a.category,
      detail:'',file:publicFile(a,root)})),
  }))
}

// Campos legados do chat autorizado. O registro comum de evidências não os absorve.
export function chatReports(agents:readonly AgentProgress[],projectId:number,projects?:ProjectsService) {
  return publicReports(agents,projectId,projects).map((report,i)=>({
    ...report,summary:brief(agents[i].summary)||undefined,lastTool:brief(agents[i].lastTool,60)||undefined,
    recent:report.recent.map((a,j)=>({...a,detail:brief(agents[i].recent[j].detail)})),
  }))
}

export function publicBackground(tasks:readonly BackgroundTask[]) {
  return tasks.map(({id,runId,toolUseId,description,type,taskType,ambient,prompt})=>({
    id,runId,toolUseId,description:brief(description),type:brief(type),taskType,ambient,prompt,
  }))
}

export function publicSession<T extends {projectId:number; subagentProgress?:AgentProgress[]; backgroundTasks?:BackgroundTask[]}>(s:T,projects?:ProjectsService) {
  if (!s.subagentProgress && !s.backgroundTasks) return s
  return {...s,subagentProgress:s.subagentProgress && chatReports(s.subagentProgress,s.projectId,projects),
    backgroundTasks:s.backgroundTasks && publicBackground(s.backgroundTasks)}
}
