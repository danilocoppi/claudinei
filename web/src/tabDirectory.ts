import {sameAccess} from './sameAccess'
import type { TabLabel } from '../../shared/terminal-tabs'
import { req } from './api'
import { useStore } from './store'

export type { TabLabel }
export const tabsUrl = (id:number) => '/api/projects/'+id+'/tabs'
export const multi = (tabs?:TabLabel[]) => tabs?.some(t=>t.extra && !t.archived)
/** O nome que a pessoa deu à aba da sessão. Vazio quando a aba só leva o nome do motor. */
export const ownTabName = (tabs:TabLabel[]|undefined,session?:{tabId?:string;engine:string}) => {
  const name=session?.tabId ? tabs?.find(t=>t.tabId===session.tabId)?.name : undefined
  return name && name!==session?.engine ? name : ''
}
/** De quem é um pedido, numa linha: "Executor · Codex", ou só o motor quando a aba não tem nome próprio. */
export const useTabLine = (localId?:string) => useStore(s=>{
  const session=localId ? s.sessions[localId] : undefined
  if(!session)return ''
  const own=ownTabName(s.tabs[session.projectId],session), engine=s.engines.find(e=>e.id===session.engine)?.label??session.engine
  return own ? own+' · '+engine : engine
})
export const tabName = (tab:TabLabel,label:string) => tab.name===tab.engine ? label : tab.name

// Um 409 não autoriza repetir o envio. Atualiza as escolhas para uma decisão explícita.
export async function refreshChoices(projectId:number) {
  const before=useStore.getState()
  const rows=await req<TabLabel[]>(tabsUrl(projectId))
  const now=useStore.getState()
  if (!sameAccess(before.me,now.me) || now.authStatus!=='ready' || before.tabs[projectId]!==now.tabs[projectId]) return
  const tabs=rows.map(({engine,name,extra,tabId,hidden})=>({engine,name,extra,tabId,...(hidden && {hidden})}))
  now.applyWsMessage({type:'terminal_tabs',projectId,tabs:[...tabs,...(now.tabs[projectId]??[]).filter(t=>t.archived)]})
}
