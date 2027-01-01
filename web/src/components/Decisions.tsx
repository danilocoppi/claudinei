import {BudgetRows,useBudgetNotices} from './BudgetNotices'
import {useWorkflowNotices} from '../workflowInbox'
import {deferred} from '../deferred'
import {useLogins} from '../browser/loginState'
const LoginRequests=deferred(()=>import('../browser/LoginRequests').then(m=>m.LoginRequests))
import {SiteRequests,useSiteRequests} from '../browser/SiteRequests'
import {usePrivatePending} from '../privateState'
import {begin,selectDecision,useJourney,visitWaiting} from '../decisionFlow'
import {decisionRows,type Decision} from '../decisionQueue'
import { PermissionCard } from './PermissionCard'
import { QuestionPanel } from './QuestionPanel'
import { WakeRequestCard } from './WakeRequestCard'
import { useEffect, useLayoutEffect, useRef, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../store'
import { WaitingStrip } from './WorkingStrip'
import { isLive } from '../engineSession'
import { useColumnStore } from '../browser/columnStore'
// Uma sessão concluída também pode estar em needs_attention. Só pedidos explícitos
// entram aqui. As marcas pessoais continuam na coluna de acompanhamento.
const WorkflowRows=deferred(()=>import('./WorkflowDecision').then(m=>m.WorkflowRows))
function useDecisions() {
  const {sessions,projects,decisions,engines,me,tabs}=useStore(useShallow(s=>({
    sessions:s.sessions,projects:s.projects,decisions:s.decisions,engines:s.engines,me:s.me,tabs:s.tabs,
  })))
  const privatePending=usePrivatePending()
  const waking=useStore(useShallow(s=>Object.values(s.terminalStates).filter(st=>st.wakeRequests?.length)))
  return useMemo(()=>decisionRows({sessions,projects,decisions,engines,me,tabs,privatePending},waking),
    [sessions,projects,decisions,engines,me,waking,tabs,privatePending])
}

/** `list`: as linhas de quem espera vêm logo abaixo, com título próprio se o botão não aparece. */
export function DecisionShortcut({ list = false }: { list?: boolean }) {
  const { t } = useTranslation()
  const count = useDecisions().length+useWorkflowNotices().length+useBudgetNotices(true).length+useSiteRequests().length+useLogins().length
  const open = useStore(s => s.openDashboard)
  const dashboard = useStore(s => s.view === 'dashboard')
  const shown = count > 0 && !dashboard
  const label = t('dashboard.decisions', { count })
  return <>
    {shown && <button type="button" className="decision-shortcut" onClick={open} aria-label={label} title={label}>
      <span>{t('dashboard.needsMe')}</span><strong>{count}</strong>
    </button>}
    {list && <WaitingStrip titled={!shown} />}
  </>
}

function goToDecision(row: Decision) {
  const store = useStore.getState()
  const session = row.localId ? store.sessions[row.localId] : undefined
  if (!session) return
  // O pedido a um terminal offline abre a conversa de quem pediu, viva ou parada.
  if (row.type !== 'wake' && (!isLive(session) || session.status === 'in_terminal')) return
  store.openSession(session.localId)
  const column = useColumnStore.getState()
  if (row.type === 'waiting') {
    if (store.zen) store.toggleZen()
    column.selectView('progress')
  } else if (column.fullscreen || window.matchMedia?.('(max-width: 768px)').matches) {
    column.closeColumn()
  }
}

export function Decisions() {
  const { t } = useTranslation()
  const fresh=useDecisions()
  const budgets=useBudgetNotices()
  const flows=useWorkflowNotices()
  const logins=useLogins()
  const sites=useSiteRequests()
  const {current:expanded,notice,pending,order,after,focus}=useJourney()
  const [enabled,enable]=useState(()=>{try{return sessionStorage.getItem('decisions:advance')!=='off'}catch{return true}})
  const heading=useRef<HTMLHeadingElement>(null)
  const summary=useRef<HTMLHeadingElement>(null)
  const opener=useRef<HTMLButtonElement|null>(null)
  const rows=useMemo(()=>{
    if (!order) return fresh
    const priority=new Map(order.map((id,i)=>[id,i]))
    return [...fresh].sort((a,b)=>(priority.get(a.id)??Infinity)-(priority.get(b.id)??Infinity))
  },[order,fresh])
  useLayoutEffect(()=>{
    if (!focus) return
    const target=heading.current??summary.current
    target?.focus()
    target?.scrollIntoView?.({block:'nearest'})
    useJourney.setState({focus:undefined})
  },[focus])
  useEffect(()=>{
    if (!expanded || pending || rows.some(row=>row.id===expanded && !row.restricted)) return
    useJourney.setState({current:undefined,notice:useJourney.getState().late?'uncertain':'elsewhere',after:false,focus:{}})
  },[expanded,pending,rows])
  const result=notice && <p role="status">{t(`advance.${notice}`,{count:rows.length})}</p>
  if (!rows.length&&!flows.length&&!budgets.length&&!sites.length&&!logins.length) return pending || notice ? <div className="decisions">
    <h2 ref={summary} tabIndex={-1}>{t('dashboard.decisions',{count:0})}</h2>
    {pending?<span role="status">{t('answerDraft.sending')}</span>:result}
  </div>:null
  return (
    <section className="decisions" aria-labelledby="decisions-title" onKeyDownCapture={e=>{
      if (e.key==='Enter' && e.repeat) {e.preventDefault();e.stopPropagation()}
    }} onKeyDown={e=>{
      if (e.key==='Escape' && expanded && !pending && !e.defaultPrevented) {
        e.preventDefault()
        e.stopPropagation()
        selectDecision()
        opener.current?.focus()
      }
    }}>
      <h2 id="decisions-title" tabIndex={-1} ref={summary}>{t('dashboard.decisions', { count: rows.length+flows.length+budgets.length+sites.length+logins.length })}</h2>
      <SiteRequests/>
      {!!logins.length&&<LoginRequests/>}
      <label className="advance-toggle"><input type="checkbox" disabled={!!pending} checked={enabled}
        onChange={e=>{
          enable(e.target.checked)
          useJourney.setState({after:false})
          try{sessionStorage.setItem('decisions:advance',e.target.checked?'on':'off')}catch{}
        }}/>{t('advance.enable')}</label>
      {result}
      {pending && !rows.some(r=>r.id===expanded) && <p role="status">{t('answerDraft.sending')}</p>}
      <ul>
        {rows.map(row => (
          <li key={row.id}>
            <div className="decision-head"><button type="button" className="decision-row"
              ref={el=>{if(el && row.type==='waiting' && expanded===row.id) opener.current=el}}
              onClick={() => row.localId ? goToDecision(row) : selectDecision(row.id)}>
              <span className="decision-row__source">
                <strong>{row.project}</strong>
                <span>{row.engine}</span>
              </span>
              <span className="decision-row__request">
                {!row.wake?.card.restricted && <strong>{row.type==='private'?t('privateCard.title'):t(`dashboard.${row.type}`)}</strong>}
                <span>{row.wake?.card.restricted ? t('wakeRequest.restricted') : row.wake ? t('wakeRequest.title', { project: row.wake.card.projectName }) : row.preview}</span>
              </span>
              <span className="decision-row__open">{t(row.type === 'waiting' ? 'dashboard.seeProgress' : 'dashboard.seeChat')} ›</span>
            </button>
            {row.type !== 'waiting' && row.type !== 'private' && <button className="ghost" aria-expanded={expanded === row.id}
              disabled={!!pending} ref={el=>{if(el && expanded===row.id) opener.current=el}}
              onClick={e=>{opener.current=e.currentTarget;selectDecision(expanded===row.id?undefined:row.id)}}>
              {expanded === row.id ? t('common.close') : t('studio.resolveHere')}</button>}
            {row.type==='waiting' && expanded!==row.id && enabled && row.revision && <button className="ghost" disabled={!!pending}
              onClick={()=>{visitWaiting(row);goToDecision(row)}}>{t('advance.resolve')}</button>}
            </div>
            {expanded === row.id && row.type!=='private' && <div className="decision-detail">
              <h3 tabIndex={-1} ref={heading}>{row.project} · {row.engine} · {t(`dashboard.${row.type}`)}</h3>
              {row.type==='waiting' && enabled && row.revision && <button className="ghost" onClick={()=>{visitWaiting(row);goToDecision(row)}}>{t('advance.resolve')}</button>}
              {enabled && !row.restricted && (row.permission || row.wake) && <label className="advance-toggle">
                <input type="checkbox" checked={after} disabled={!!pending} onChange={e=>useJourney.setState({after:e.target.checked})}/>
                {t('advance.after')}</label>}
              {row.question && row.localId && <QuestionPanel advance={enabled} decide={next=>begin(row,next)} onChat={() => goToDecision(row)} pending={row.question} localId={row.localId} />}
              {row.permission && row.localId && <PermissionCard decide={()=>begin(row,enabled&&after)} pending={row.permission} localId={row.localId} />}
              {row.wake && <WakeRequestCard decide={()=>begin(row,enabled&&after)} {...row.wake} />}
            </div>}
          </li>
        ))}
        {!!budgets.length&&<BudgetRows items={budgets}/>}
        {!!flows.length&&<WorkflowRows items={flows}/>}
      </ul>
    </section>
  )
}
