import {sameAccess} from '../sameAccess'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { effortsForModel, modelDisplayName } from '../../../shared/engine-options'
import { reviveSession, setSessionOptions } from '../api'
import { useStore } from '../store'
import type { SessionInfo } from '../types'
import { useDialogKeys } from './undo/useDialogKeys'

export function useResumeModel() {
  const [session, set] = useState<SessionInfo>()
  const recover = (err:unknown) => {
    const {code, stoppedSession} = err as {code?:string; stoppedSession?:SessionInfo}
    if (!stoppedSession || (code!=='model_unavailable' && code!=='effort_not_supported')) return false
    set(stoppedSession)
    return true
  }
  return {recover, dialog:session && <ResumeModel session={session} close={()=>set(undefined)}/>}
}

function ResumeModel({session,close}:{session:SessionInfo;close():void}) {
  const {t}=useTranslation()
  const root=useRef<HTMLDivElement>(null)
  const keys=useDialogKeys(root,close)
  const engine=useStore(s=>s.engines.find(e=>e.id===session.engine))
  const [model,choose]=useState('')
  const [effort,pick]=useState(session.effort || 'auto')
  const [error,fail]=useState('')
  const [busy,wait]=useState(false)
  const levels=effortsForModel(engine,model)
  const apply=async()=>{
    const before=useStore.getState()
    const current=()=>root.current?.isConnected && sameAccess(before.me,useStore.getState().me) &&
      before.activeLocalId===useStore.getState().activeLocalId && before.view===useStore.getState().view
    wait(true)
    try {
      await setSessionOptions(session.localId,{model,effort,catalogRevision:engine?.catalogRevision})
      if(!current())return
      await reviveSession(session.localId)
      if(current()){close();before.openSession(session.localId)}
    } catch(e){fail((e as Error).message)} finally {wait(false)}
  }
  return createPortal(<div className="waiting-overlay">
    <div className="waiting-dialog tab-dialog" ref={root} role="dialog" aria-modal="true" aria-label={t('tabs.resume')} tabIndex={-1} onKeyDown={keys}>
      <p>{session.model} · {t('tabs.fixModel')}</p>
      <label>{t('tabs.model')}<select value={model} disabled={busy} onChange={e=>choose(e.target.value)}>
        <option value="" disabled>{t('tabs.model')}</option>
        {engine?.models.filter(Boolean).map(m=><option key={m} value={m}>{modelDisplayName(engine,m)}</option>)}
      </select></label>
      <label>{t('tabs.effort')}<select value={effort} disabled={busy} onChange={e=>pick(e.target.value)}>
        <option value="auto">{t('tabs.auto')}</option>
        {effort!=='auto' && !levels.includes(effort) && <option disabled value={effort}>{effort} · {t('studio.notListed')}</option>}
        {levels.filter(l=>l && l!=='auto' && l!=='ultracode').map(l=><option key={l}>{l}</option>)}
      </select></label>
      {error && <p role="alert">{error}</p>}
      <footer><button className="ghost" onClick={close}>{t('common.cancel')}</button>
        <button disabled={busy || !model || !engine?.models.includes(model) || (effort!=='auto' && !levels.includes(effort))} onClick={apply}>{t('tabs.resume')}</button>
      </footer>
    </div>
  </div>,document.body)
}
