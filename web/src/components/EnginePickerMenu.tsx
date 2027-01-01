import {useEngineOrder} from '../engineOrder'
import { lazy, Loading } from '../deferred'
import { Suspense, useState } from 'react'
import { useStore, isAdminMe } from '../store'
import { readDraft } from '../drafts'
import { expandRefs, useRefChips } from '../chat/refChips'
import type { SessionInfo } from '../types'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { EngineMeta } from '../types'
import { EngineIcon } from './EngineIcon'
import { ViewportPopover } from './ViewportPopover'

/**
 * Popover "qual engine?" usado onde Reviver antes reanimava direto a última
 * engine (Sidebar term-card, ProjectCard) — 1 Claude + 1 Codex podem coexistir
 * por projeto, então reviver precisa perguntar qual das duas. Visual: mesmo
 * padrão do menu de opções da Sidebar (`.sess-pop`).
 */
export function EnginePickerMenu({ session, engines, x, y, onPick, onClose }: {
  session?:SessionInfo
  engines: EngineMeta[]
  x: number
  y: number
  onPick: (engineId: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const {order,hidden,more,expand}=useEngineOrder()
  const list=order(engines).filter(e=>more||!hidden.includes(e.id))
  return createPortal(
    <div className="sess-pop__overlay" onClick={onClose}>
      <ViewportPopover x={x} y={y} minWidth={170}>
        <div className="sess-pop__eyebrow">{t('session.engine')}</div>
        {list.length<engines.length&&<button className="ghost" onClick={()=>expand(true)}>{t('motors.more')}</button>}
        {list.map((e) => {
          const missing = e.available === false
          return (
            <div
              key={e.id}
              className={`sess-pop__item${missing ? ' sess-pop__item--disabled' : ''}`}
              title={missing ? `${t('chat.engineNotInstalledHint')}${e.installHint ? ` — ${e.installHint}` : ''}` : undefined}
              onClick={missing ? undefined : () => onPick(e.id)}
            >
              <EngineIcon icon={e.icon} /><span>{e.label}{e.acp && ' · '+t('motors.unverified')}</span>
              {missing && <span className="engine-picker__missing">{t('chat.engineNotInstalled')}</span>}
            </div>
          )
        })}
        {session && <CompetitionButton session={session} close={onClose}/>}
      </ViewportPopover>
    </div>,
    document.body,
  )
}

const SetupDialog=lazy(()=>import('./RaceView').then(m=>({default:m.SetupDialog})))
export function CompetitionButton({session,close,prepare,disabled}:{
  session:SessionInfo; close:()=>void; prepare?:()=>string; disabled?:boolean
}) {
  const {t}=useTranslation()
  const me=useStore(s=>s.me)
  const [preview,set]=useState<{text:string;user?:number;localId:string}>()
  const acp=useStore(s=>s.engines.find(e=>e.id===session.engine)?.acp)
  if(!isAdminMe(me)||acp) return null
  const cancel=()=>{set(undefined);close()}
  return <>
    <button type="button" className="ghost sess-pop__item race-prepare" disabled={disabled}
      onClick={e=>{
        e.stopPropagation()
        const id=session.localId
        const text=prepare?.()??expandRefs(useRefChips.getState().chips[id]??[],readDraft(id))
        set({text,user:me?.id,localId:id})
      }}>{t('competition.open')}</button>
    {preview && preview.user===me?.id && preview.localId===session.localId &&
      <Suspense fallback={<Loading />}><SetupDialog session={session} prompt={preview.text} cancel={cancel}/></Suspense>}
  </>
}
