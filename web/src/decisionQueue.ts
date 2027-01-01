import {withSibling} from '../../shared/terminal-tabs'
import {extraId} from './tabScope'
import {progressKey,type useStore} from './store'
import {isLive} from './engineSession'
import type {SessionInfo,TerminalState,WakeCard} from './types'
import type {RemoteTarget} from '../../shared/remote'

export type Decision = {
  type: 'private' | 'question' | 'permission' | 'waiting' | 'wake'
  id: string
  restricted?:boolean
  revision?:string
  /** Ausente só no `wake` de um terminal sem sessão guardada: a linha abre o cartão. */
  localId?: string
  projectId: number
  project: string
  engine: string
  /** No `wake`, o texto sai do cartão. */
  preview?: string
  question?: SessionInfo['pendingQuestion']
  permission?: NonNullable<SessionInfo['pendingPermissions']>[number]
  expiresAt?: number
  wake?: { from: { projectId: number; engine: string; tabId?:string }; card: WakeCard }
}

type Source=Pick<ReturnType<typeof useStore.getState>,'sessions'|'projects'|'engines'|'decisions'|'me'>
  & {privatePending?:Record<string,string>;tabs?:ReturnType<typeof useStore.getState>['tabs'];terminalStates?:Record<string,TerminalState>}
export function decisionRows(source:Source,waking=Object.values(source.terminalStates??{})) {
  const {sessions,projects,decisions,engines,me}=source
  const names = new Map(projects.filter(p=>me?.isAdmin!==false || me.projectIds?.includes(p.id)).map(p => [p.id, p.name]))
  const rows: Decision[] = [], cards:Decision[]=[]
  const byTerminal = new Map<string, SessionInfo>()
  for (const session of Object.values(sessions)) {
    if (!isLive(session) || session.status === 'in_terminal' || !names.has(session.projectId)) continue
    const key = progressKey(session.projectId, session.engine, extraId(session))
    const actual = byTerminal.get(key)
    if (!actual || actual.updatedAt < session.updatedAt) byTerminal.set(key, session)
    const { localId, projectId, engine, pendingQuestion, pendingPermissions } = session
    const owner=[me?.id,projectId,session.tabId,localId,session.generation]
    const base = { localId, projectId, project: names.get(projectId)!, engine: withSibling(engines.find(e=>e.id===engine)?.label??engine,source.tabs?.[projectId],engine,session.tabId) }
    if(me?.isAdmin && session.generation && source.privatePending?.[localId]===session.generation)
      cards.push({...base,type:'private',id:JSON.stringify([...owner,'private'])})
    for (const p of pendingPermissions ?? []) {
      rows.push({ ...base, type: 'permission', permission: p, id: JSON.stringify([...owner,'p',p.requestId]),
        preview: [p.toolName, p.description || p.blockedPath].filter(Boolean).join(' · '), expiresAt: p.expiresAt })
    }
    if (pendingQuestion?.questions.length) {
      rows.push({ ...base, type: 'question', question: pendingQuestion, id: JSON.stringify([...owner,'q',pendingQuestion.toolUseId]),
        preview: pendingQuestion.questions.map(q => q.question || q.header).join(' · ') })
    }
  }
  // Licenças mais próximas do vencimento primeiro. As perguntas vêm em seguida.
  rows.sort((a,b)=>a.type===b.type ? (a.expiresAt??Infinity)-(b.expiresAt??Infinity) : a.type==='permission'?-1:1)
  rows.push(...cards)
  // Pedidos a um terminal offline: esperam o operador mesmo com quem pediu parado.
  for (const { projectId, engine, tabId, wakeRequests } of waking) {
    if (!names.has(projectId)) continue
    for (const card of wakeRequests??[]) {
      const local=Object.values(sessions).find(s=>s.projectId===projectId && s.engine===engine && extraId(s)===tabId && isLive(s))
        ?? Object.values(sessions).filter(s=>s.projectId===projectId && s.engine===engine && extraId(s)===tabId)
          .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0]
      const ids=card.requests.map(r=>r.id).sort((a,b)=>a-b)
      const restricted=!!card.restricted || card.projectId==null || !names.has(card.projectId)
      rows.push({type:'wake',restricted,id:JSON.stringify([me?.id,projectId,engine,tabId,'wake',card.projectId,
        card.requestedTabId,card.requestedEngine,ids,card.revision]),localId:local?.localId,projectId,
        project: names.get(projectId)!, engine: withSibling(engines.find(e=>e.id===engine)?.label??engine,source.tabs?.[projectId],engine,local?.tabId??tabId),
        wake: { from: { projectId, engine,tabId:local?.tabId??tabId }, card:restricted?{...card,restricted:true,projectName:undefined}:card } })
    }
  }
  for (const [key, { projectId, localId, engine }] of byTerminal) {
    const state = decisions[key]
    if (!state?.waiting.length) continue
    for (const text of new Set(state.waiting)) {
      if (state.done.includes(text)) continue
      const revision=state.itemIds?.[state.waiting.indexOf(text)]??state.revision
      rows.push({ type: 'waiting', id: JSON.stringify([me?.id,key,'w',localId,sessions[localId]?.generation,text,revision??state.waiting]), revision,localId,projectId, preview: text,
        project: names.get(projectId)!, engine: withSibling(engines.find(e=>e.id===engine)?.label??engine,source.tabs?.[projectId],engine,sessions[localId]?.tabId) })
    }
  }
  return rows
}

type Entry={id:string;restricted?:boolean}
export type Plan={id:string; following:string[]}
export type Outcome='confirmed'|'declined'|'dismissed'|'delegated'|'failed'|'uncertain'|'elsewhere'|'draft'|'explain'|'impact'|'verify'
export function beginDecision(rows:readonly Entry[],id:string):Plan|undefined {
  const i=rows.findIndex(r=>r.id===id && !r.restricted)
  if(i<0) return
  return {id,following:rows.slice(i+1).filter(r=>!r.restricted && r.id!==id).map(r=>r.id)}
}

// undefined mantém a decisão atual. null volta ao resumo.
export function successor(plan:Plan,rows:readonly Entry[],result:Outcome) {
  if(!['confirmed','declined','dismissed','delegated'].includes(result)) return
  const allowed=new Set(rows.filter(r=>!r.restricted).map(r=>r.id))
  return plan.following.find(id=>allowed.has(id))??null
}

export function phoneDecisions(targets:readonly Pick<RemoteTarget,'localId'|'questionDraftId'|'questionExpires'|'permissionRef'|'permissionExpires'>[],now=Date.now()){
  return targets.flatMap(t=>{
    if ((t.questionExpires??Infinity)<=now) return []
    const id=t.questionDraftId??(t.permissionExpires && t.permissionExpires>now?t.permissionRef:undefined)
    return id?[{id,localId:t.localId,expires:t.questionDraftId?Infinity:t.permissionExpires!}]:[]
  }).sort((a,b)=>a.expires-b.expires)
}
