import { isBackgroundAgent, type BackgroundTask } from './background-tasks.js'
import { brief, type AgentAction, type AgentProgress, type AgentStep } from './subagent-progress.js'
import type { TabAddress, TabBinding, TaskAttempt } from './terminal-tabs.js'

/** A primeira confirmação do ID da conversa não cria outra execução. */
export type ParentExecution = TabAddress & Pick<TabBinding,'localId'|'generation'>
type Status = 'missing' | 'queued' | 'running' | 'completed' | 'failed' | 'stopped'
type Identity =
  | { provider:'claude'; ids:{call?:string; task?:string}; attempt:string|null }
  | { provider:'codex'; ids:{thread:string}; attempt:string|null }
  | { provider:'process'; ids:{process:string}; attempt:string|null }
  | { provider:'hermes'; ids:{hermes:number; parentTask?:number; requestedTab?:string; executorTab?:string}; attempt:number|null }

export interface ObservationStamp {
  /** Posição estável na origem, preservada na reentrega. Não usar hora de chegada. */
  sequence:number
  via:'event'|'snapshot'|'reconnect'
  status?:Status
  blocked?:'operator'|'tool'|null
  lastActivityAt?:number
}

export type Signal = Identity & ObservationStamp & {
  parent:ParentExecution
  name:string
  model?:string
  plan?:AgentStep[]
  actions?:AgentAction[]
}

export type ObservedExecution = Identity & {
  key:string
  parent:ParentExecution
  name:string
  model?:string
  status:Status
  plan:{steps:AgentStep[]; completed:number; total:number}|null
  actions:AgentAction[]
  blocked:'operator'|'tool'|'plan'|null
  lastActivityAt?:number
  sequence:number
  via:Signal['via']
}

const validTime = (at?:number):at is number => at!==undefined && Number.isSafeInteger(at) && at>0

/** Não congelar a idade no recebimento nem converter uma hora futura em zero. */
export function freshness({lastActivityAt}:Pick<ObservedExecution,'lastActivityAt'>,now:number) {
  if (!validTime(lastActivityAt) || !Number.isFinite(now)) return {kind:'unknown'} as const
  const elapsedMs = now-lastActivityAt
  if (elapsedMs<0) return {kind:'ahead'} as const
  return {kind:elapsedMs>=600000?'quiet':'recent',elapsedMs} as const
}

// Os chamadores podem ter SessionInfo ou eventos mais ricos em mãos.
// Conservar só a identificação do pai e os sinais públicos.
function evidence(p:ParentExecution,s:ObservationStamp) {
  const {projectId,tabId,localId,generation} = p
  return {parent:{projectId,tabId,localId,generation},sequence:s.sequence,via:s.via,
    blocked:s.blocked,status:s.status??'running'}
}

export function nativeObservation(parent:ParentExecution,p:AgentProgress,stamp:ObservationStamp):Signal {
  const identity:Identity = p.engine==='codex'
    ? {provider:'codex',ids:{thread:p.id},attempt:p.runId??null}
    : {provider:'claude',ids:{call:p.id!==p.taskId?p.id:undefined,task:p.taskId},attempt:p.runId??null}
  return {...identity,...evidence(parent,stamp),...(p.unavailable && !stamp.status ? {status:'missing' as const}:{}),name:brief(p.description),model:brief(p.model,80)||undefined,
    blocked:stamp.blocked!==undefined ? stamp.blocked : p.waitingFor,lastActivityAt:stamp.lastActivityAt??p.lastActivityAt,
    // Um relatório legado sem passos também pode significar falta de telemetria.
    plan:p.steps.length || p.planDeclared ? p.steps.map(({id,name,status})=>({id,name:brief(name),status})) : undefined,
    actions:p.recent.map(({id,name,category,file,state})=>({id,name:brief(name),category,detail:'',state,
      file:state==='finished' && file ? {kind:file.kind,path:file.path}:undefined}))}
}

export function backgroundObservation(parent:ParentExecution,task:BackgroundTask,stamp:ObservationStamp):Signal {
  const info = {...evidence(parent,stamp),name:brief(task.description),attempt:task.runId??null,lastActivityAt:stamp.lastActivityAt}
  return isBackgroundAgent(task) ? {...info,provider:'claude',ids:{task:task.id,call:task.toolUseId}}
    : {...info,provider:'process',ids:{process:task.id}}
}

/** Projeção dos campos públicos da Task. Não ler o resultado nem inferir a
 * tentativa pelo número de mensagens, pelo destino ou pelo horário. */
export interface HermesTask {
  id:number
  parentTaskId:number|null
  requestedTabId?:string|null
  toTabId?:string|null
  status:'queued'|'in_progress'|'completed'|'failed'
  description:string
  updatedAt:string
}

export function hermesObservation(parent:ParentExecution,t:HermesTask,attempt:TaskAttempt['attempt']|null,stamp:ObservationStamp):Signal {
  if (attempt!==null && (!Number.isSafeInteger(attempt)||attempt<1)) throw new RangeError('attempt')
  // SQLite devolve UTC sem designador de fuso.
  const at = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(t.updatedAt) ? t.updatedAt.replace(' ','T')+'Z' : t.updatedAt)
  return {...evidence(parent,stamp),provider:'hermes',ids:{hermes:t.id,parentTask:t.parentTaskId??undefined,
    requestedTab:t.requestedTabId??undefined,executorTab:t.toTabId??undefined},
    attempt,name:brief(t.description),lastActivityAt:stamp.lastActivityAt??(validTime(at)?at:undefined),
    status:t.status==='in_progress'?'running':t.status}
}

const terminal = (state?:Status) => state==='completed'||state==='failed'||state==='stopped'
const scope = (p:ParentExecution) => [p.projectId,p.tabId,p.localId,p.generation]
const alias = (p:ParentExecution,call:string) => JSON.stringify([...scope(p),call])
const compare = (a:string,b:string) => a===b?0:a<b?-1:1

function providerKey(s:Signal,calls:Map<string,string>) {
  const group = [...scope(s.parent),s.provider]
  switch (s.provider) {
    case 'claude': {
      const task = s.ids.task ?? calls.get(alias(s.parent,s.ids.call!))
      return [...group,task?'task':'call',task??s.ids.call]
    }
    case 'codex': return [...group,s.ids.thread]
    case 'hermes': return [...group,s.ids.hermes]
    case 'process': return [...group,s.ids.process]
  }
}

function apply(row:ObservedExecution,s:Signal) {
  if (terminal(row.status)) return
  row.sequence = s.sequence
  row.via = s.via
  if (s.name) row.name = s.name
  if (s.model) row.model = s.model
  for (const [key,value] of Object.entries(s.ids)) if (value!=null) Object.assign(row.ids,{[key]:value})
  if (s.status) row.status = s.status
  if (validTime(s.lastActivityAt)) row.lastActivityAt = s.lastActivityAt
  if (s.plan) {
    row.plan = s.plan.length ? {steps:s.plan.map(step=>({...step})),
      completed:s.plan.filter(step=>step.status==='done').length,total:s.plan.length} : null
    if (row.blocked==='plan') row.blocked = null
  }
  if (s.blocked!==undefined) row.blocked = s.blocked
  if (!row.blocked && row.plan?.steps.some(step=>step.status==='blocked')) row.blocked='plan'
  if (terminal(row.status)) row.blocked = null
  // A lista do provedor vem da mais recente para a mais antiga.
  for (const action of [...s.actions??[]].reverse()) {
    const old = row.actions.find(a=>a.id===action.id)
    if (old && old.state!=='started' && action.state==='started') continue
    row.actions = [{...action},...row.actions.filter(a=>a.id!==action.id)].slice(0,5)
  }
}

/** Redução pura de um lote de sinais do pai, incluindo os sinais anteriores
 * que ainda interessam. Ausência de um filho em uma leitura parcial não é fim.
 * Só juntar IDs iguais ou publicados juntos. A descrição nunca é uma chave. */
export function executionRegistry(signals:readonly Signal[]):ObservedExecution[] {
  const ordered = [...signals].sort((a,b)=>a.sequence-b.sequence ||
    Number(terminal(a.status))-Number(terminal(b.status)) || compare(JSON.stringify(a),JSON.stringify(b)))
  const calls = new Map<string,string>()
  for (const s of ordered) if (s.provider==='claude' && s.ids.task) {
    // Antes do tool_use_id, a chamada podia chegar identificada pelo task_id.
    calls.set(alias(s.parent,s.ids.call ?? s.ids.task),s.ids.task)
  }
  const rows = new Map<string,ObservedExecution>()
  const current = new Map<string,Signal['attempt']>()
  const first = new Map<string,Signal['attempt']>()
  const callRuns = new Map<string,string|null>()
  for (const s of ordered) {
    const group = JSON.stringify(providerKey(s,calls))
    if (!first.has(group) && (s.attempt!=null || terminal(s.status))) first.set(group,s.attempt)
    if (s.provider==='claude' && s.ids.call && s.attempt) {
      // Se a chamada foi reutilizada, prevalece a posição na sequência.
      const key = alias(s.parent,s.ids.call)
      const previous = callRuns.get(key)
      callRuns.set(key,previous===undefined || previous===s.attempt ? s.attempt : null)
    }
  }
  for (const s of ordered) {
    const base = providerKey(s,calls)
    const group = JSON.stringify(base)
    const run = s.provider==='claude' && s.ids.call ? callRuns.get(alias(s.parent,s.ids.call)) : undefined
    const attempt = s.attempt ?? run ?? current.get(group) ?? first.get(group) ?? null
    const key = JSON.stringify([...base,attempt])
    let row = rows.get(key)
    if (!row) {
      row = {key,parent:evidence(s.parent,s).parent,provider:s.provider,ids:{...s.ids},attempt,
        name:s.name,status:'running',blocked:null,plan:null,actions:[],sequence:s.sequence,via:s.via} as ObservedExecution
      rows.set(key,row)
      current.set(group,attempt)
    }
    apply(row,s)
  }
  return [...rows.values()].sort((a,b)=>compare(a.key,b.key))
}
