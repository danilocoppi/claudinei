import {useEngineOrder} from '../engineOrder'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { effortsForModel, modelDisplayName } from '../../../shared/engine-options'
import { req, fetchHistory } from '../api'
import { closeSplit, useStore } from '../store'
import { tabsUrl, type TabLabel } from '../tabDirectory'
import { useDialogKeys } from './undo/useDialogKeys'
import { applyEventInto } from '../chat/applyEvent'
import { useReturns, watchReturns } from '../chat/restoreSend'
import { readDraft } from '../drafts'
import type { ChatItem, SessionInfo } from '../types'
import { parseStamp } from '../coldCache'
import { AssistantMarkdown } from './MessageBlock'

export type TabDialogAction = {kind:'list'|'create'} | {kind:'remove'|'rename'|'archive';tab:TabLabel}
type Impact = {queue:number; tasks:number; schedules:number}

export function TabDialog({action,projectId,close,start,children,onList}:{
  action:TabDialogAction; projectId:number; close():void
  start(engine:string,tabId:string):Promise<void>; children:ReactNode
  /** Ao criar: a porta da lista completa, onde está o histórico das abas removidas. */
  onList?():void
}) {
  const {t}=useTranslation()
  const box=useRef<HTMLDivElement>(null)
  const keys=useDialogKeys(box,close)
  const {order,hidden,more,expand}=useEngineOrder()
  const installed=order(useStore(s=>s.engines)).filter(e=>e.available!==false)
  const engines=installed.filter(e=>more||!hidden.includes(e.id))
  const project=useStore(s=>s.projects.find(p=>p.id===projectId))
  const sessions=useStore(s=>s.sessions)
  const owner=useStore(s=>s.me?.id)
  const tab='tab' in action ? action.tab : undefined
  const [engine,pick]=useState(project?.engines?.find(id=>engines.some(e=>e.id===id)) ?? engines[0]?.id)
  const [model,setModel]=useState('')
  const [effort,setEffort]=useState('')
  const [name,setName]=useState(tab?.name ?? '')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [impact,setImpact]=useState<Impact>()
  const [confirmLegacyRisk,askConfirmation]=useState(false)
  const [warning,setWarning]=useState(false)
  const meta=engines.find(e=>e.id===engine)
  const [revision,rememberRevision]=useState(meta?.catalogRevision)
  const changed = !!revision && revision!==meta?.catalogRevision
  const mismatch = !!effort && !effortsForModel(meta,model).includes(effort)
  const base=tabsUrl(projectId)
  const url=base+'/'+tab?.tabId
  const related=Object.values(sessions).filter(s=>s.projectId===projectId && s.tabId===tab?.tabId)
  const returns=useReturns()
  const mine=returns.filter(r=>r.owner===owner && related.some(s=>s.localId===r.localId))
  const {kind}=action
  useEffect(()=>{
    let live=true
    if(kind==='remove'){
      const stop=watchReturns()
      req<Impact>(url+'/impact').then(v=>{if(live)setImpact(v)}).catch(()=>{if(live)setError(t('tabs.changed'))})
      return ()=>{live=false;stop()}
    }
    if(kind==='create') req<{warning?:{code:string}}[]>(base).then(rows=>{
      if(live && rows.some(row=>row.warning?.code==='shared_worktree')) setWarning(true)
    }).catch(()=>{})
    return ()=>{live=false}
  },[kind,base,url,t])
  const save=async()=>{
    if(busy)return
    setBusy(true)
    const current=()=>box.current?.isConnected && owner===useStore.getState().me?.id
    try {
      if(kind==='create'){
        if(!project?.engines?.includes(engine)){
          await req('/api/projects/'+projectId+'/engines',{method:'PATCH',body:JSON.stringify({add:engine})})
          if(!current())return
        }
        const result=await req<TabLabel>(base,{method:'POST',body:JSON.stringify({engine,name,model,confirmLegacyRisk,catalogRevision:meta?.catalogRevision,effort:effort||undefined})})
        if(current()){close(); await start(engine,result.tabId)}
        return
      }
      if(kind==='rename') await req(url,{method:'PATCH',body:JSON.stringify({name})})
      if(kind==='remove') await req(url,tab?.extra ? {method:'DELETE'} : {method:'PATCH',body:JSON.stringify({hidden:true})})
      if(!current())return
      close()
      const s=useStore.getState()
      if(kind==='remove' && tab){
        if(s.beside && s.sessions[s.beside]?.tabId===tab.tabId) closeSplit()
        else if(s.activeLocalId && s.sessions[s.activeLocalId]?.tabId===tab.tabId) s.openDashboard()
      }
    } catch (err) {
      if(current()){
        setBusy(false)
        if ((err as {code?:string})?.code==='tab_confirm_legacy') {
          askConfirmation(true)
          setError('')
          return
        }
        setError(kind==='create' && err instanceof Error ? err.message : t('tabs.changed'))
      }
    }
  }
  const title=t(`tabs.${kind}`)
  return createPortal(<div className="waiting-overlay" onClick={e=>{if(e.target===e.currentTarget)close()}}>
    <div className="waiting-dialog tab-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box} onKeyDown={keys}>
      <h3>{title}{tab && ' · '+tab.name}</h3>
      {kind==='list' && children}
      {kind==='archive' && <Archive sessions={related}/>}
      {kind==='create' && <>
        {installed.length>engines.length&&<button type="button" className="ghost" onClick={()=>expand(true)}>{t('motors.more')}</button>}
        <label>{t('tabs.engine')}<select value={engine} onChange={e=>{pick(e.target.value);rememberRevision(engines.find(m=>m.id===e.target.value)?.catalogRevision);setModel('');setEffort('')}}>
          {engines.map(e=><option key={e.id} value={e.id}>{e.label}{e.acp ? ' · ACP · '+t('motors.unverified') : ''}</option>)}
        </select></label>
        {(warning || Object.values(sessions).some(s=>s.projectId===projectId && !['stopped','dead'].includes(s.status))) &&
          <small>{t('tabs.shared')}</small>}
      </>}
      {(kind==='create'||kind==='rename') && <>
        <label>{t('tabs.name')}<input maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label>
        <small>{t('tabs.hint')}</small>
      </>}
      {kind==='create' && <>
        {changed && <div role="alert">
          {t('session.accessChanged')}
          <button type="button" className="ghost" onClick={()=>rememberRevision(meta?.catalogRevision)}>{t('session.confirmAccount')}</button>
        </div>}
        {meta?.acp ? <small>{t('chat.acpIntro')}</small> : <>
        <label>{t('tabs.model')}<select value={model} onChange={e=>{setModel(e.target.value);rememberRevision(meta?.catalogRevision)}}>
          <option value="">{t('tabs.auto')}</option>
          {meta?.models.filter(Boolean).map(m=><option key={m} value={m}>{modelDisplayName(meta,m)}</option>)}
        </select></label>
        <label>{t('tabs.effort')}<select value={effort} onChange={e=>setEffort(e.target.value)}>
          <option value="">{t('tabs.auto')}</option>
          {mismatch && <option value={effort} disabled>{effort} · {t('studio.notListed')}</option>}
          {effortsForModel(meta,model).filter(x=>x && x!=='auto' && x!=='ultracode').map(e=><option key={e}>{e}</option>)}
        </select></label>
        </>}
      </>}
      {kind==='remove' && impact && <>
        {tab?.extra && Object.entries({...impact,drafts:related.filter(s=>readDraft(s.localId)).length,
          unsent:mine.filter(r=>r.reason==='unsent').length,uncertain:mine.filter(r=>r.reason==='uncertain').length})
          .filter(([,n])=>n>0).map(([key,n])=><p key={key}>{t(`tabs.impact.${key as 'queue'|'tasks'|'schedules'|'drafts'|'unsent'|'uncertain'}`,{n})}</p>)}
        <small>{t(tab?.extra?'tabs.kept':'tabs.hiddenInfo')}</small>
      </>}
      {confirmLegacyRisk && <div role="alert">{t('tabs.firstExtra')}</div>}
      {error && <div role="alert">{error}</div>}
      <footer>{kind==='create' && onList && <button type="button" className="ghost" onClick={onList}>{t('tabs.list')}</button>}
        <button className="ghost" onClick={close}>{t(kind==='list'||kind==='archive'?'common.close':'common.cancel')}</button>
        {kind!=='list' && kind!=='archive' && <button disabled={busy || (kind==='remove'?!impact:!name.trim()) || (kind==='create' && (!meta || mismatch || changed))}
          onClick={save}>{confirmLegacyRisk ? t('tabs.confirmCreate') : title}</button>}</footer>
    </div>
  </div>,document.body)
}

// Uma página por vez, só leitura. Uma conversa arquivada nunca chama revive.
function Archive({sessions}:{sessions:SessionInfo[]}){
  const {t,i18n}=useTranslation()
  const when=(s:SessionInfo)=>parseStamp(s.updatedAt) || parseStamp(s.turnEndedAt || '') || 0
  const ordered=sessions.slice().sort((a,b)=>when(b)-when(a))
  const [selected,pick]=useState('')
  const current=ordered.find(s=>s.localId===selected) ?? ordered[0]
  if(!current)return <p>{t('tabs.empty')}</p>
  return <>
    <select aria-label={t('tabs.archive')} value={current.localId} onChange={e=>pick(e.target.value)}>
      {ordered.map((s,i)=><option key={s.localId} value={s.localId}>
        {when(s)?new Date(when(s)).toLocaleString(i18n.language,{dateStyle:'medium',timeStyle:'short'}):t('tabs.archive')+' '+(i+1)}
      </option>)}
    </select>
    <ArchivePage key={current.localId} localId={current.localId}/>
  </>
}

function ArchivePage({localId}:{localId:string}){
  const {t}=useTranslation()
  const [page,setPage]=useState<{items:ChatItem[];before:number;atStart:boolean}>()
  const [cursor,older]=useState<number>()
  const [error,setError]=useState(false)
  useEffect(()=>{
    let live=true
    fetchHistory(localId,cursor).then(({events,before,atStart})=>{
      if(!live)return
      const items:ChatItem[]=[]
      for(const event of events) applyEventInto(items,event)
      setPage({items,before,atStart})
    }).catch(()=>{if(live)setError(true)})
    return ()=>{live=false}
  },[localId,cursor])
  if(error)return <p role="alert">{t('tabs.changed')}</p>
  if(!page)return <p>{t('common.loading')}</p>
  return <section>
    {!page.atStart && <button className="ghost" onClick={()=>older(page.before)}>{t('tabs.older')}</button>}
    {page.items.map((it,i)=>'text' in it && <article key={i}>
      <strong>{it.kind==='user_text' && !it.fromEngine && !it.fromSubagent?t('tabs.you'):t('tabs.agent')}</strong>
      {it.kind==='assistant_text'?<div className="markdown"><AssistantMarkdown text={it.text} currentLocalId={localId}/></div>:<p>{it.text}</p>}
    </article>)}
    {!page.items.length && t('tabs.empty')}
  </section>
}
