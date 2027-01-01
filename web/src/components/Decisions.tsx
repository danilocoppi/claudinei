import {BudgetRows,useBudgetNotices} from './BudgetNotices'
import {useWorkflowNotices} from '../workflowInbox'
import {deferred} from '../deferred'
import {useLogins} from '../browser/loginState'
const LoginRequests=deferred(()=>import('../browser/LoginRequests').then(m=>m.LoginRequests))
import {SiteRequests,useSiteRequests} from '../browser/SiteRequests'
import {usePrivatePending} from '../privateState'
import {begin,openPanel,selectDecision,useJourney,usePlace,visitWaiting} from '../decisionFlow'
import {decisionRows,type Decision} from '../decisionQueue'
import { PermissionCard } from './PermissionCard'
import { QuestionPanel } from './QuestionPanel'
import { WakeRequestCard } from './WakeRequestCard'
import { memo, useEffect, useLayoutEffect, useRef, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../store'
import { Capped, StripRow } from './WorkingStrip'
import { Icon } from './Icon'
import { context, hold, seen, sight } from '../sight'
import { useTelaEstreita } from '../useTelaEstreita'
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

/** O pedido para o agente: enquanto ele não sai, aquele terminal não anda. */
const blocks=(d:Decision)=>d.type!=='waiting'

// Precisa de mim recolhido (estado de VISÃO, por navegador). O número continua no título.
const FOLDED_KEY='claudinei:needsFolded'
const loadFolded=()=>{try{return localStorage.getItem(FOLDED_KEY)==='1'}catch{return false}}

/** Uma linha por aba e tipo de pedido; `n` é quantos ela junta. A soma dos `n` é o número do título. */
type Need={id:string;projectId:number;engine:string;tabId?:string;label:string;n:number;blocked:boolean}

/** Lê uma string, comparada por valor: o status de quem não pediu nada não a renderiza. */
const NeedsRows=memo(function NeedsRows({list,others,go}:{list:string;others:number;go:(id:string)=>void}){
  const {t}=useTranslation()
  const projects=useStore(s=>s.projects)
  const narrow=useTelaEstreita()
  const rows=(JSON.parse(list) as Need[]).flatMap(r=>{
    const project=projects.find(p=>p.id===r.projectId)
    return project?[<StripRow key={r.id} kind="needs" row={{...r,project}} state={r.n>1?r.label+' · '+r.n:r.label} blocked={r.blocked} open={()=>go(r.id)}/>]:[]
  })
  return <div className="needs-rows"><Capped rows={rows} max={narrow?3:5}
    tail={others>0&&<button type="button" className="needs__more" onClick={openPanel}>{t('dashboard.others',{count:others})}</button>}/></div>
})

/** O título de Precisa de mim, que abre o painel. `list`: com as linhas logo abaixo, recolhíveis. */
export function DecisionShortcut({ list = false }: { list?: boolean }) {
  const { t } = useTranslation()
  const rows = useDecisions()
  const others = useWorkflowNotices().length+useBudgetNotices(true).length+useSiteRequests().length+useLogins().length
  const sessions = useStore(s => s.sessions)
  const dashboard = useStore(s => s.view === 'dashboard')
  const narrow = useTelaEstreita()
  const [folded,fold]=useState(loadFolded)
  const needs = useMemo(()=>{
    const groups=new Map<string,Need>()
    for (const d of rows) {
      const from=d.localId?sessions[d.localId]:d.wake?.from
      if (!from) continue
      const key=[d.projectId,from.engine,from.tabId,d.type].join(), same=groups.get(key)
      if (same) same.n++
      else groups.set(key,{id:d.id,projectId:d.projectId,engine:from.engine,tabId:from.tabId,n:1,blocked:blocks(d),
        label:d.type==='private'?t('privateCard.title'):t(`dashboard.${d.restricted?'waiting':d.type}`)})
    }
    return JSON.stringify([...groups.values()])
  },[rows,sessions,t])
  const latest=useRef(rows)
  latest.current=rows
  const go=useRef((id:string)=>{
    const row=latest.current.find(r=>r.id===id)
    if (row?.localId) goToDecision(row)
    else if (row) {openPanel();selectDecision(row.id)}
  }).current
  const count = rows.length+others
  // No computador, o painel já está na tela com tudo isto. No celular a gaveta cobre o painel.
  if (!count || dashboard && !(list && narrow)) return null
  const label = t('dashboard.decisions', { count })
  const title = t('dashboard.needsMe')
  return <>
    <div className="needs">
      <button type="button" className="decision-shortcut needs__open" onClick={openPanel} aria-label={label} title={label}>
        <span>{title}</span><strong>{count}</strong>
      </button>
      {list && rows.length>0 && <button type="button" className="ghost needs__fold" aria-expanded={!folded}
        aria-label={t(folded?'sidebar.expandCard':'sidebar.collapseCard')+' · '+title} title={t(folded?'sidebar.expandCard':'sidebar.collapseCard')}
        onClick={()=>{fold(!folded);try{localStorage.setItem(FOLDED_KEY,folded?'0':'1')}catch{}}}>
        <svg className={`triage-caret${folded?'':' open'}`} width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L9.52 3.64A1 1 0 0 0 8 4.5Z" /></svg>
      </button>}
    </div>
    {list && !folded && <NeedsRows list={needs} others={rows.length?others:0} go={go} />}
  </>
}

/** Os pedidos que se decidem aqui mesmo. A linha de cada um, que só leva à conversa, fica de fora. */
const REQUESTS='.decision-detail, .browser-login, .site-request, .finance-notice'
/** Além do que `context` confere, o nome de quem pede, quando cabe na tela junto com a decisão. */
function known(card:HTMLElement,control:HTMLElement) {
  const title=card.querySelector('h3, legend, strong'), room=card.closest('.project-home')?.clientHeight ?? innerHeight
  return context(card,control) && (!title || control.getBoundingClientRect().bottom-title.getBoundingClientRect().top>room-12 || seen(title,[.2,.5,.8]))
}

const shownRows=(root:ParentNode|null)=>[...root?.querySelectorAll<HTMLElement>('.decision-row')??[]]

function goToDecision(row: Decision) {
  const store = useStore.getState()
  const session = row.localId ? store.sessions[row.localId] : undefined
  if (!session) return
  // O pedido a um terminal offline abre a conversa de quem pediu, viva ou parada.
  if (row.type !== 'wake' && (!isLive(session) || session.status === 'in_terminal')) return
  if (store.view==='dashboard') {
    usePlace.setState({row:row.id,from:session.localId,index:Math.max(0,shownRows(document).findIndex(e=>e.dataset.row===row.id))})
    // A linha some com o painel: o foco segue para o pedido na conversa ou, sem ele, para o
    // campo. No toque o campo fica de fora, porque abriria o teclado.
    requestAnimationFrame(()=>{
      if (document.activeElement!==document.body) return
      const card=document.querySelector<HTMLElement>('.chat-main :is(.pcard,.qpanel)')
      if (card) card.tabIndex=-1
      const field=window.matchMedia?.('(hover: none)').matches?null:document.querySelector<HTMLElement>('.chat-compose__area')
      ;(card??field)?.focus({preventScroll:true})
    })
  }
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
  const { t, i18n } = useTranslation()
  const projects=useStore(s=>s.projects)
  const root=useRef<HTMLElement>(null)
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
  // De volta de uma conversa: o foco na linha de onde se saiu ou, resolvida, na que ficou no lugar.
  useLayoutEffect(()=>{
    const {row,index,back}=usePlace.getState()
    if (!row && !back) return
    usePlace.setState({row:undefined,back:false,from:undefined})
    // Em Resolver e avançar quem manda no foco é a próxima decisão (o efeito de cima).
    if (focus) return
    const shown=shownRows(root.current)
    const at=row?shown.find(e=>e.dataset.row===row)??shown[Math.min(index,shown.length-1)]:undefined
    ;(at??summary.current)?.focus({preventScroll:true})
  },[])
  useEffect(()=>{
    if (!expanded || pending || rows.some(row=>row.id===expanded && !row.restricted)) return
    useJourney.setState({current:undefined,notice:useJourney.getState().late?'uncertain':'elsewhere',after:false,focus:{}})
  },[expanded,pending,rows])
  const open=rows.length+flows.length+budgets.length+sites.length+logins.length>0
  useLayoutEffect(()=>{
    const el=root.current
    if (!el) return
    // Um pedido que entra, sai ou avança empurra os outros: por um instante, nada decide.
    const placed=()=>[...el.querySelectorAll('.decisions__list > li, '+REQUESTS)]
    let before=placed(), last:Element|null=null
    const moves=new MutationObserver(()=>{
      const now=placed()
      if (now.length!==before.length || now.some((e,i)=>e!==before[i])) {
        if (document.activeElement!==document.body) last=document.activeElement
        // O segundo toque de um duplo cai no vazio e leva o foco embora: ele volta ao título do próximo.
        hold(el,()=>{if (document.activeElement===document.body && el.contains(last)) (last as HTMLElement).focus({preventScroll:true})})
      }
      before=now
    })
    moves.observe(el,{childList:true,subtree:true})
    const free=sight(el,REQUESTS,known)
    return ()=>{moves.disconnect();free()}
  },[open])
  const result=notice && <p role="status">{t(`advance.${notice}`,{count:rows.length})}</p>
  if (!open) return pending || notice ? <div className="decisions">
    <h2 ref={summary} tabIndex={-1}>{t('dashboard.decisions',{count:0})}</h2>
    {pending?<span role="status">{t('answerDraft.sending')}</span>:result}
  </div>:null
  // Quem parou por causa de uma resposta vem antes e separado do que pode esperar.
  const parts=[
    {id:'blocking' as const,rows:rows.filter(blocks),flows:!!flows.length,budgets:false},
    {id:'calm' as const,rows:rows.filter(d=>!blocks(d)),flows:false,budgets:!!budgets.length},
  ].filter(p=>p.rows.length||p.flows||p.budgets)
  return (
    <section className="decisions" ref={root} aria-labelledby="decisions-title" onKeyDownCapture={e=>{
      if (e.key==='Enter' && e.repeat) {e.preventDefault();e.stopPropagation()}
    }} onKeyDown={e=>{
      if (e.key==='Escape' && expanded && !pending && !e.defaultPrevented) {
        e.preventDefault()
        e.stopPropagation()
        selectDecision()
        opener.current?.focus()
      }
    }}>
      <div className="decisions__head">
      <h2 id="decisions-title" tabIndex={-1} ref={summary}>{t('dashboard.decisions', { count: rows.length+flows.length+budgets.length+sites.length+logins.length })}</h2>
      <label className="advance-toggle"><input type="checkbox" disabled={!!pending} checked={enabled}
        onChange={e=>{
          enable(e.target.checked)
          useJourney.setState({after:false})
          try{sessionStorage.setItem('decisions:advance',e.target.checked?'on':'off')}catch{}
        }}/>{t('advance.enable')}</label>
      </div>
      <SiteRequests/>
      {!!logins.length&&<LoginRequests/>}
      {result}
      {pending && !rows.some(r=>r.id===expanded) && <p role="status">{t('answerDraft.sending')}</p>}
      {parts.map(part=><div className="decisions__part" key={part.id}>
      {parts.length>1 && <h3 className="decisions__kind">{t(`dashboard.${part.id}`)}</h3>}
      <ul className="decisions__list">
        {part.rows.map(row => (
          <li key={row.id}>
            <div className={'decision-head'+(blocks(row)?'':' decision-head--calm')}><button type="button" className="decision-row" data-row={row.id}
              ref={el=>{if(el && row.type==='waiting' && expanded===row.id) opener.current=el}}
              onClick={() => row.localId ? goToDecision(row) : selectDecision(row.id)}>
              <span className="decision-row__source">
                <strong><Icon value={projects.find(p=>p.id===row.projectId)?.icon??''} size={14}/> {row.project}</strong>
                <span>{row.engine}</span>
              </span>
              <span className="decision-row__request">
                {!row.wake?.card.restricted && <strong>{row.type==='private'?t('privateCard.title'):t(`dashboard.${row.type}`)}
                  {row.permission && <small> · {t('dashboard.until',{time:new Date(row.permission.expiresAt).toLocaleTimeString(i18n.language,{hour:'2-digit',minute:'2-digit'})})}</small>}</strong>}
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
        {part.flows && <WorkflowRows items={flows}/>}
        {part.budgets && <BudgetRows items={budgets}/>}
      </ul></div>)}
      <span className="told" aria-live="polite" data-told={t('chat.dockUnseen')}/>
    </section>
  )
}
