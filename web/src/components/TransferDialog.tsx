import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { effortsForModel } from '../../../shared/engine-options'
import type { ContextBudget } from '../../../shared/context-budget'
import { MODE_KEY } from '../permissionLabels'
import { req, reviveSession, stopSession } from '../api'
import { useStore } from '../store'
import type { SessionInfo } from '../types'
import { tabName } from '../tabDirectory'
import { ReviewedTextarea } from './ReviewedField'
import { useDialogKeys } from './undo/useDialogKeys'

interface Preview {
  permissionMode:keyof typeof MODE_KEY; maxChars:number; operationId:string; text:string; summary?:string; budget:ContextBudget; identified:boolean
  reserve:number; overhead:number; included:string[]; omissions:Record<string,number>; gap:boolean
  model:string; effort:string; target?:string
}
interface Receipt { tabId?:string; stopped?:string; state:'received_closed'|'turn_failed'|'sent'|'uncertain'|'failed'; localId?:string }

export function TransferDialog({source,close}:{source:SessionInfo;close:()=>void}) {
  const {t,i18n}=useTranslation()
  const {projectId,localId,engine:from,tabId:fromTabId}=source
  const engines=useStore(s=>s.engines)
  const tabs=useStore(s=>s.tabs[projectId]) ?? []
  const project=useStore(s=>s.projects.find(p=>p.id===projectId))
  const owner=useStore(s=>s.me?.id)
  const targets=tabs.filter(tab=>!tab.archived && tab.tabId!==fromTabId && project?.engines?.includes(tab.engine)
    && engines.some(e=>e.id===tab.engine && e.available!==false))
  const label=(id?:string)=>{
    const tab=tabs.find(r=>r.tabId===id)
    if(!tab) return ''
    const engine=engines.find(e=>e.id===tab.engine)?.label ?? tab.engine
    const name=tabName(tab,engine)
    const same=tabs.filter(r=>r.engine===tab.engine && r.name===tab.name)
    return (name===engine?name:name+' · '+engine)+(same.length>1 ? ' · '+id?.slice(0,8) : '')
  }
  const key='claudinei:handoff:'+owner+':'+localId
  const [pending,remember]=useState(()=>{try{return localStorage.getItem(key)}catch{return null}})
  const [toTabId,pick]=useState(()=>{
    try{if(pending)return localStorage.getItem(key+':target:'+pending)??''}catch{}
    return targets[0]?.tabId
  })
  const to=targets.find(r=>r.tabId===toTabId)?.engine
  const meta=engines.find(e=>e.id===to)
  const [guide,setGuide]=useState(false)
  const [model,setModel]=useState<string>()
  const [effort,setEffort]=useState<string>()
  const draftKey=key+':summary'
  const [draft,setDraft]=useState<string|undefined>(()=>{
    try{return sessionStorage.getItem(draftKey)??undefined}catch{return undefined}
  })
  const [completed,finish]=useState<Receipt>()
  const [automatic,setAutomatic]=useState<string>()
  const [manual,setManual]=useState(draft!==undefined)
  const [unavailable,noHistory]=useState(false)
  // Experimentar outra prévia não substitui o que foi digitado até a primeira alteração.
  const draftBase=useRef<string|undefined>(undefined)
  const [fresh,startFromPreview]=useState(false)
  const brief=manual?(fresh?automatic:draft):undefined
  const [destination,setDestination]=useState<string>()
  const targetSession=useStore(s=>destination?s.sessions[destination]:undefined)
  const active=targetSession && !['dead','stopped','in_terminal'].includes(targetSession.status)
  const [stopped,setStopped]=useState<string>()
  const previous=useStore(s=>stopped?s.sessions[stopped]:undefined)
  const canResume=stopped && (!previous || ['dead','stopped'].includes(previous.status))
  const [max,setMax]=useState(64000)
  function edit(value?:string){
    if(value===undefined || fresh || !manual)draftBase.current=automatic
    startFromPreview(false)
    setDraft(value)
    setManual(value!==undefined)
    try{if(value===undefined)sessionStorage.removeItem(draftKey);else sessionStorage.setItem(draftKey,value)}catch{}
  }
  const [round,refresh]=useState(0)
  const [busy,lock]=useState(false)
  const [notice,show]=useState('')
  const [checked,review]=useState(false)
  function acknowledge(){
    try {if(localStorage.getItem(key)===pending)localStorage.removeItem(key)} catch {}
    try{localStorage.removeItem(key+':target:'+pending)}catch{}
    remember(null)
    finish(undefined)
    setStopped(undefined)
    setDestination(undefined)
    review(false)
    // Nunca reutilizar o bilhete nem o botão de confirmação anterior.
    refresh(r=>r+1)
  }
  function startOver(){
    // Só desvincula o recibo deste formulário. O registro da operação fica no servidor.
    acknowledge()
    edit(undefined)
    setAutomatic(undefined)
    noHistory(false)
    setGuide(false)
    setModel(undefined)
    setEffort(undefined)
    pick(targets[0]?.tabId)
    setMax(64000)
    show('')
  }
  const [response,set]=useState<{input:string;round:number;preview?:Preview;error?:string}>()
  const input=JSON.stringify({from,sourceLocalId:localId,fromTabId,to,toTabId,mode:guide?'guide':'new',
    ...(!guide && {model,effort}),brief})
  const current=response?.input===input && response.round===round ? response : undefined
  const preview=current?.preview
  const box=useRef<HTMLDivElement>(null)
  function dismiss(){
    if(completed?.state==='sent'){
      edit(undefined)
      acknowledge()
    }
    close()
  }
  const keys=useDialogKeys(box,()=>{if(!busy)dismiss()})
  const excess=(brief?.length??0)-max
  const url='/api/projects/'+projectId+'/handoff/'
  const reason=(e:{serverError?:string;status?:number;params?:{unit:string;excess:number}})=>{
    if(!e.status || e.status>=500)return t('transferReview.offline')
    if(e.status===403||e.status===401)return t('transferReview.denied')
    switch(e.serverError){
      case 'transfer_raw':return t('transferReview.raw')
      case 'engine_missing':return t('transferReview.missing')
      case 'transfer_disabled':return t('transferReview.disabled')
      case 'handoff_target_busy':return t('transfer.busy')
      case 'transfer_private':return t('transfer.private')
      case 'transfer_full':return e.params?.excess?t(e.params.unit==='chars'?'transferReview.excess':e.params.unit==='bytes'?'transferReview.bytes':'transferReview.tokens',{count:e.params.excess}):t('transfer.full')
      case 'transfer_empty':return t('transfer.empty')
      default:return t('transfer.changed')
    }
  }
  useEffect(()=>{
    if(!to || pending || completed || excess>0 || !brief?.trim() && brief!==undefined) return
    const abort=new AbortController()
    const timer=setTimeout(()=>{
      req<Preview>(url+'preview',{method:'POST',body:input,signal:abort.signal}).then(
        preview=>{if(!abort.signal.aborted){if(brief===undefined){setAutomatic(preview.summary);noHistory(false)}setMax(preview.maxChars??64000);set({input,round,preview})}},
        e=>{
          if(abort.signal.aborted)return
          if(e.serverError==='transfer_empty' && brief===undefined){
            show(reason(e))
            noHistory(true)
            setAutomatic(undefined)
            setDraft(old=>old??'')
            setManual(true)
          }else set({input,round,error:reason(e)})
        })
    },brief===undefined ? 0 : 420)
    return ()=>{clearTimeout(timer);abort.abort()}
  },[input,url,round,pending,to,brief,completed,excess>0])

  async function confirm(){
    const operationId=pending || preview?.operationId
    if(!operationId || busy || completed || (!pending && excess>0)) return
    lock(true)
    setStopped(undefined)
    show('')
    let checking=!!pending
    try { if(!pending)localStorage.setItem(key+':target:'+operationId,toTabId);localStorage.setItem(key,operationId) } catch { /* O recibo também existe no servidor. */ }
    try {
      let receipt=await req<Receipt>(url+(pending?'status':'confirm'),{method:'POST',
        body:JSON.stringify({...(pending ? {from} : JSON.parse(input)),operationId})})
      checking=true
      // Somente leitura do recibo. Nunca repete o envio.
      const until=Date.now()+120000
      let delay=400
      while(!pending && receipt.state==='uncertain' && receipt.localId && Date.now()<until){
        const target=useStore.getState().sessions[receipt.localId]
        if(target && ['dead','stopped','in_terminal'].includes(target.status))break
        await new Promise(resolve=>setTimeout(resolve,Math.min(delay,until-Date.now())))
        delay=Math.min(5000,delay*1.5)
        if(!box.current || useStore.getState().me?.id!==owner)return
        receipt=await req<Receipt>(url+'status',{method:'POST',body:JSON.stringify({from,operationId})})
      }
      const state=useStore.getState()
      if(!box.current || state.me?.id!==owner)return
      setStopped(receipt.stopped)
      setDestination(receipt.localId)
      if(receipt.tabId)pick(receipt.tabId)
      if(receipt.state==='uncertain'){
        setStopped(receipt.stopped);remember(operationId);review(!!pending);return
      }
      if(receipt.state==='turn_failed'||receipt.state==='received_closed'||receipt.state==='sent' &&
        (state.activeLocalId!==localId || !receipt.localId || !state.sessions[receipt.localId])){
        remember(operationId)
        finish(receipt)
        return
      }
      try {localStorage.removeItem(key+':target:'+operationId);if(localStorage.getItem(key)===operationId)localStorage.removeItem(key)} catch {}
      remember(null)
      if(receipt.state==='failed'){setStopped(receipt.stopped);show(t('transfer.failed')); refresh(r=>r+1);return}
      edit(undefined)
      if(receipt.localId)state.openSession(receipt.localId)
      close()
    }catch(e){
      if(!checking && [401,403,409].includes((e as {status:number}).status)){
        try {localStorage.removeItem(key+':target:'+operationId);if(localStorage.getItem(key)===operationId)localStorage.removeItem(key)}catch{}
        show(reason(e as {serverError?:string}));refresh(r=>r+1)
      }else {remember(operationId);show(reason(e as {status?:number}))}
    }finally{lock(false)}
  }
  useEffect(()=>{
    if(box.current && (pending||completed||notice))box.current.scrollTop=0
  },[pending,completed,notice])
  const omitted=preview?.omissions ?? {}
  const suppressed=['private','attachment','credentials','automatic','tool'].reduce((n,k)=>n+(omitted[k]??0),0)
  const cuts=Object.values(omitted).reduce((n,x)=>n+x,0)-suppressed
  const value=(n:number|null)=>n?.toLocaleString(i18n.language) ?? t('transfer.unknown')
  return createPortal(<div className="waiting-overlay">
    <div className="waiting-dialog tab-dialog transfer-dialog" ref={box} role="dialog" aria-modal="true"
      aria-label={t('transfer.title')} tabIndex={-1} onKeyDown={keys}>
      <h3>{t('transfer.title')}</h3>
      <small>{t('transfer.from')} · {label(fromTabId)}</small>
      {!pending && !completed && <>
        <fieldset disabled={busy}>
          <label>{t('transfer.to')}
            <select value={toTabId} onChange={e=>{pick(e.target.value);noHistory(false);setAutomatic(undefined);setMax(64000);setModel(undefined);setEffort(undefined);show('')}}>
              {!to && <option value={toTabId}>—</option>}
              {targets.map(tab=><option key={tab.tabId} value={tab.tabId}>{label(tab.tabId)}</option>)}
            </select>
          </label>
          <label>{t('transfer.action')}
            <select value={guide?'guide':'new'} onChange={e=>{setGuide(e.target.value==='guide');show('')}}>
              <option value="new">{t('transfer.new')}</option><option value="guide">{t('transfer.guide')}</option>
            </select>
          </label>
          <small>{t(guide?'transfer.keep':'transfer.replace')}</small>
          {!guide && <div className="transfer-pair">
            <label>{t('tabs.model')}<select value={model ?? '@'} onChange={e=>setModel(e.target.value==='@'?undefined:e.target.value)}>
              <option value="@">{t('transfer.saved')}</option><option value="">Auto</option>
              {meta?.models.filter(Boolean).map(m=><option key={m}>{m}</option>)}
            </select></label>
            <label>{t('tabs.effort')}<select value={effort ?? '@'} onChange={e=>setEffort(e.target.value==='@'?undefined:e.target.value)}>
              <option value="@">{t('transfer.saved')}</option><option value="auto">Auto</option>
              {effortsForModel(meta,model??preview?.model??'').filter(x=>x && x!=='auto').map(e=><option key={e}>{e}</option>)}
            </select></label>
          </div>}
          {brief===undefined ? <>
            <button className="ghost" disabled={!preview} onClick={()=>{
              startFromPreview(draft===undefined || draftBase.current!==automatic)
              setManual(true)
            }}>{t('transfer.edit')}</button>
            {draft!==undefined && <button className="ghost" onClick={()=>setManual(true)}>{t('transferReview.back')}</button>}
          </> :
            <><label>{t('transferReview.summary')}<ReviewedTextarea pasteField="brief" reviewKey={key} value={brief} autoFocus rows={5}
              onChange={e=>edit(e.target.value)}/></label>
              <button className="ghost" disabled={unavailable} onClick={()=>{startFromPreview(false);setManual(false)}}>{t('transferReview.auto')}</button>
              {unavailable && <small>{t('transferReview.noAuto')}</small>}</>}
        </fieldset>
        {preview && <>
          <strong>{preview.model||'Auto'} · {preview.effort} · {preview.identified?t('transfer.account'):t('transfer.unknownAccount')}</strong>
          <small>{t('transferReview.permission')} · {preview.permissionMode && t(MODE_KEY[preview.permissionMode])}</small>
          <small>{t('transfer.budget',{window:preview.budget.window.value==null?t('transferReview.window'):value(preview.budget.window.value),room:value(preview.budget.available.value),
            reserve:value(preview.reserve),overhead:value(preview.overhead),used:value(preview.budget.history.tokens.value)})}</small>
          <small>{t('transfer.parts',{n:preview.included.length,suppressed,cuts})} {preview.gap && t('transfer.gap')}</small>
          <details open={brief===undefined}><summary>{t('transfer.content')}</summary><pre>{preview.text}</pre></details>
        </>}
        <div role="status">{!to? t(targets.length?'transfer.changed':'transferReview.missing') : excess>0?t('transferReview.excess',{count:excess}):current?.error || notice || (!current && (brief===undefined||!!brief.trim()) && t('transfer.reading'))}</div>
      </>}
       {pending && <strong>{t('transfer.to')} · {label(toTabId)||'—'}</strong>}
       {completed && <p role="status">{completed.state==='received_closed'?t(active?'transferReview.resumed':'transferReview.ended'):completed.state==='turn_failed'?t('transferReview.turnFailed'):t('transferReview.delivered',{name:label(completed.tabId??toTabId)})}</p>}
       {pending && !completed && <p role="status">{notice} {t('transfer.uncertain')}</p>}
       {completed && notice && <p role="alert">{notice}</p>}
       {canResume && active && targetSession.status==='working' && <p>{t('transferReview.running')}</p>}
       {canResume && <p>{t('transferReview.stopped')} <button className="ghost" disabled={busy} onClick={async()=>{
          if(active && !window.confirm(t(targetSession.status==='working'?'transferReview.stopConfirm':'transferReview.stopIdle')))return
          lock(true)
          try{
            if(active)await stopSession(targetSession.localId)
            if(!box.current || useStore.getState().me?.id!==owner)return
            const s=await reviveSession(stopped);if(box.current && useStore.getState().me?.id===owner){useStore.getState().openSession(s.localId);close()}}
          catch(e){show(reason(e as {status?:number}))}finally{lock(false)}
        }}>{t(active?'transferReview.stopResume':'transferReview.resume')}</button></p>}
       {pending && completed?.state!=='sent' && destination && !completed && <button className="ghost" onClick={()=>{useStore.getState().openSession(destination);close()}}>{t('transferReview.open')}</button>}
       {pending && completed?.state!=='sent' && <button className="ghost" disabled={busy} onClick={()=>{
         if(window.confirm(t('transferReview.duplicate')))acknowledge()
       }}>{t('transferReview.resend')}</button>}
       {(pending || stopped) && <button className="ghost" disabled={busy} onClick={startOver}>{t('transferReview.startOver')}</button>}
       {pending && !completed && brief && <details><summary>{t('transferReview.summary')}</summary><pre>{brief}</pre></details>}
      <footer><button className="ghost" disabled={busy} onClick={dismiss}>{t('common.close')}</button>
        {!pending && current?.error && <button onClick={()=>refresh(r=>r+1)}>{t('transfer.check')}</button>}
        {pending && checked && !destination && !toTabId && <button className="ghost" disabled={busy} onClick={acknowledge}>{t('transfer.checked')}</button>}
        {completed ? <button className="primary" disabled={!completed.localId} onClick={()=>{
          if(completed.localId && useStore.getState().me?.id===owner){
            useStore.getState().openSession(completed.localId)
            dismiss()
          }
        }}>{t('transferReview.open')}</button> :
        <button className="primary" disabled={busy||(!pending && (!to||!preview||excess>0))} onClick={confirm}>
          {busy?t('transferReview.working'):t(pending?'transfer.check':guide?'transfer.guide':'transfer.new')}</button>}
      </footer>
    </div>
  </div>,document.body)
}
