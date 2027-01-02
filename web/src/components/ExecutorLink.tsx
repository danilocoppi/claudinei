import {sameAccess} from '../sameAccess'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { useTranslation } from 'react-i18next'
import { req, fetchTasks, type Task } from '../api'
import { useStore, type FindState } from '../store'
import { held } from '../browser/leaving'
import type { HistoryPage, SessionInfo } from '../types'
import { reducePage } from '../chat/reconcile'
import { MessageBlock } from './MessageBlock'
import { Guidance } from './Guidance'
import { isLive } from '../engineSession'

type Visit = {id:string; user?:number; find:FindState|null; anchor:HTMLElement|null; block?:string}
export const useExecutorVisit=create<{visit?:Visit}>(()=>({}))

// O painel continua montado, com filtro, comparação e rolagem próprios.
export function ExecutorReturn() {
  const {t}=useTranslation()
  const visit=useExecutorVisit(s=>s.visit)
  const view=useStore(s=>s.view)
  const active=useStore(s=>s.activeLocalId)
  const user=useStore(s=>s.me?.id)
  const here=visit && visit.id===active && view==='chat' && visit.user===user
  useLayoutEffect(()=>{
    if (!visit) return
    if (!here) {useExecutorVisit.setState({visit:undefined});return}
    if (visit.block) {
      const card=document.querySelector<HTMLElement>(visit.block)
      if (card) {card.tabIndex=-1;card.focus();card.scrollIntoView?.({block:'nearest'})}
    }
  },[here,visit])
  if (!here) return null
  const back=()=>{
    useStore.setState({view:'tasks',activeLocalId:undefined,find:visit.find})
    requestAnimationFrame(()=>visit.anchor?.focus({preventScroll:true}))
  }
  return <button className="ghost execution-nav" onClick={()=>{if(!held(back))back()}}>‹ {t('execution.back')}</button>
}

type Live = NonNullable<Task['executor']> & {kind:'live';conversation:string|null;question?:string;permission?:string}
type Archive = {kind:'archive';attempt:string;page:HistoryPage}
function target(task:Task,s?:SessionInfo){
  const l=task.executor
  return !!l && !!s && isLive(s) && s.generation===l.generation && s.projectId===task.toProjectId &&
    s.tabId===task.toTabId && l.tabId===s.tabId && s.localId===l.localId
}
function blocker(s:SessionInfo){
  const permission=s.pendingPermissions?.slice().sort((a,b)=>a.createdAt-b.createdAt)[0]
  if (permission && permission.expiresAt>Date.now()) return {permission:permission.requestId}
  if (s.pendingQuestion) return {question:s.pendingQuestion.toolUseId}
}

export function ExecutorLink({task,inspect=false}:{task:Task;inspect?:boolean}){
  const {t}=useTranslation()
  const l=task.executor
  const session=useStore(s=>l && s.sessions[l.localId])
  const block=task.status==='in_progress' && target(task,session) && session && blocker(session)
  const [history,setHistory]=useState<HistoryPage>()
  const [busy,setBusy]=useState(false)
  const [error,fail]=useState(false)
  const dialog=useRef<HTMLDialogElement>(null)
  const request=useRef<AbortController|undefined>(undefined)
  useLayoutEffect(()=>{
    const off=useStore.subscribe((s,prev)=>{
      if(s.view!==prev.view || s.activeLocalId!==prev.activeLocalId || !sameAccess(s.me,prev.me)) {
        request.current?.abort()
        setBusy(false)
        setHistory(undefined)
      }
    })
    return ()=>{off(); request.current?.abort()}
  },[l?.attempt])
  useEffect(()=>{if (history && !dialog.current?.open) dialog.current?.showModal?.()},[history])
  if (!inspect && task.restricted && task.guidanceAttempt)
    return <Guidance source={{task:task.id,attempt:task.guidanceAttempt}} finished={task.status!=='in_progress'}/>
  if (!l || !task.toTabId || l.tabId!==task.toTabId || task.restricted)
    return inspect?null:<small>{t('execution.summaryOnly')}</small>
  async function open(jump:boolean,before?:number) {
    if (busy || !l) return
    const start=useStore.getState()
    const anchor=document.activeElement as HTMLElement|null
    const controller=new AbortController()
    request.current=controller
    setBusy(true)
    fail(false)
    try {
      const r=await req<Live|Archive|{kind:'unavailable';attempt:string}>('/api/orchestrator/tasks/'+task.id+'/execution?attempt='+encodeURIComponent(l.attempt)
        +(before==null?'':'&before='+before),{signal:controller.signal})
      const s=useStore.getState()
      const current=s.tasks.find(x=>x.id===task.id)
      if (controller.signal.aborted || !sameAccess(s.me,start.me) || s.view!=='tasks' || s.activeLocalId!==start.activeLocalId ||
        !current || current.restricted || current.executor?.attempt!==l.attempt || r.attempt!==l.attempt) return
      if (r.kind==='archive' && !jump) {setHistory(r.page);return}
      const live=s.sessions[l.localId]
      if (r.kind!=='live' || !target(current,live) || live.engineSessionId!==r.conversation ||
        r.localId!==l.localId || r.generation!==l.generation || r.tabId!==l.tabId) {fail(true);return}
      if (jump && (!block || current.status!=='in_progress' ||
          (block.question ? block.question!==r.question || live.pendingQuestion?.toolUseId!==r.question :
          block.permission!==r.permission || blocker(live)?.permission!==r.permission))) {fail(true);return}
      useExecutorVisit.setState({visit:{id:l.localId,user:s.me?.id,find:s.find,anchor,
        block:jump && block ? block.question?'.qpanel':'.pcard':undefined}})
      s.openSession(l.localId)
    } catch (err) {
      if (!controller.signal.aborted) {
        fail(true)
        setHistory(undefined)
        const status=(err as {status:number}).status
        // O 404 também protege recursos sem acesso. Consultar a lista permitida
        // evita apagar uma tarefa apenas porque o histórico não existe.
        if(status===404) {
          const rows=await fetchTasks().catch(()=>undefined)
          if(rows && !controller.signal.aborted && sameAccess(useStore.getState().me,start.me)) {
            const fresh=rows.find(t=>t.id===task.id)
            useStore.setState(s=>({tasks:s.tasks.flatMap(x=>x.executor?.attempt===l.attempt ? fresh?[fresh]:[] : [x])}))
          }
        } else if ([401,403].includes(status)) {
          useStore.setState(s=>({tasks:s.tasks.filter(x=>x.executor?.attempt!==l.attempt)}))
        }
      }
    } finally {if (!controller.signal.aborted) setBusy(false)}
  }
  return <>
    <button className="ghost execution-nav" disabled={busy} onClick={()=>void open(false)}>
      {t(inspect?'studio.inspect':'execution.open')}
    </button>
    {block && !inspect && <button className="ghost execution-nav" disabled={busy} onClick={()=>void open(true)}>{t('execution.go')}</button>}
    {!inspect && <Guidance source={{task:task.id,attempt:l.attempt}} finished={task.status!=='in_progress'}/>}
    {error && <span role="status">{t('execution.missing')}</span>}
    {history && <dialog className="execution-archive" ref={dialog} aria-label={t('execution.archive')}
      onClose={()=>{request.current?.abort();setBusy(false);setHistory(undefined)}}>
      <button className="ghost execution-nav" onClick={()=>dialog.current?.close()}>{t('common.close')}</button>
      <h3>{t('execution.archive')}</h3>
      {!history.atStart && <button className="ghost execution-nav" disabled={busy}
        onClick={()=>void open(false,history.before)}>{t('execution.older')}</button>}
      {!history.events.length && <p>{t('execution.missing')}</p>}
      {reducePage(history.events).items.map((item,i)=><MessageBlock key={item.key??i} item={item}/>)}
    </dialog>}
  </>
}
