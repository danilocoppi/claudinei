import { useTemporaryText } from '../temporaryText'
import {pruneMedia,type MediaPost} from '../phoneMedia'
import {phoneLength} from '../../../shared/phone-queue'
import {phoneNow,syncPhoneClock} from '../phoneClock'
import {DeviceQueue,holdsPlace,pruneOutboxes,storedAccess} from '../phoneOutbox'
import {PhoneOutbox,type OutboxError} from './PhoneOutbox'
import {phoneOperations,type PhoneOutcome} from '../phoneOperation'
import {beginDecision,successor,phoneDecisions,type Plan} from '../decisionQueue'
import type {Begin} from '../decisionFlow'
import {createQuestionChannel} from '../questionChannel'
import {withSibling} from '../../../shared/terminal-tabs'
import { RemoteComposer } from './RemoteComposer'
import { QuestionNotice } from './QuestionPanel'
import { reconcileRemote } from '../questionDrafts'
import { RemoteActions } from './RemoteActions'
import { RemoteMessage, type Destination } from './RemoteMessages'
import { remoteHours } from '../../../shared/remote'
import type { Draft } from '../speech/dictation'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { QRCodeSVG } from 'qrcode.react'
import type { RemoteAdmin, RemoteState } from '../../../shared/remote'
import { displayStatusKey } from '../engineSession'
import { useStore } from '../store'
import { copyText } from '../clipboard'
import './remote.css'
import { deferred } from '../deferred'
import { context, sight } from '../sight'

const FlowAnswerCard=deferred(()=>import('./WorkflowDecision').then(m=>m.FlowAnswerCard))
// Só o administrador abre, no computador: não pesa na abertura do celular.
const VpsSetup = deferred(() => import('./VpsSetup').then(m => m.VpsSetup))
const RemotePopup = deferred(() => import('./RemotePopup').then(m => m.RemotePopup))

async function request(body: object, token?: string, signal?: AbortSignal) {
  const phone = token !== undefined
  const response = await fetch('/api/remote/' + (phone ? 'phone' : 'manage'), {
    method: 'POST', credentials: phone ? 'omit' : 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(phone ? { 'X-Remote-Token': token } : {}) },
    body: JSON.stringify(body), redirect: 'error',
    signal: signal && AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : signal ?? AbortSignal.timeout(16000),
  })
  if (!response.ok) {
    if (!phone && response.status === 502) throw (await response.json()).error
    throw response.status
  }
  return response
}
async function post<T>(body: object, token?: string, signal?: AbortSignal): Promise<T> {
  return (await request(body, token, signal)).json()
}

function httpsOrigin(value: string) {
  try {
    const u = new URL(value)
    if (u.protocol === 'https:' && !u.username && !u.password && u.href === u.origin + '/') return u.origin
  } catch { /* incomplete input */ }
  return ''
}
const time = (ts: number) => new Date(ts).toLocaleString(document.documentElement.lang || undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

export function RemoteDialog({ projectId, localId, close }: { projectId: number; localId?: string; close: () => void }) {
  const { t, i18n } = useTranslation()
  const projects = useStore(s => s.projects)
  const tabs=useStore(s=>s.tabs)
  const sessions = useStore(s => s.sessions)
  const options = Object.values(sessions).filter(s => ['starting', 'idle', 'working', 'needs_attention'].includes(s.status))
    .sort((a, b) => Number(b.projectId === projectId) - Number(a.projectId === projectId))
  const projectName = (id: number) => projects.find(p => p.id === id)?.name ?? ''
  const [filter, setFilter] = useState<string>()
  const query = filter ?? projectName(projectId)
  const visible = options.filter(s => filter === undefined ? s.projectId === projectId
    : projectName(s.projectId).toLowerCase().includes(query.trim().toLowerCase()))
  const initial = options.filter(s => s.projectId === projectId)
  const [selected, select] = useState<string[]>(localId ? [localId] : initial.length === 1 ? [initial[0].localId] : [])
  const [hours, duration] = useState(4)
  const [automations,allowFlows]=useState(false)
  const [decisions, allowDecisions] = useState(false)
  const [state, set] = useState<RemoteAdmin>()
  const [setup, configure] = useState(false)
  const [address, edit] = useState<string>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState(false)
  const [opening, openingTunnel] = useState(false)
  const [tunnelError, showTunnelError] = useState('')
  const [copied, copy] = useState(false)
  const seq = useRef(0)
  async function update(action: string, id?: string, tunnel = false) {
    const n = ++seq.current
    wait(true)
    openingTunnel(tunnel)
    if (action !== 'status') showTunnelError('')
    try {
      const next = await post<RemoteAdmin>({ action, id, hours, ids, tunnel, decisions,...(automations&&{automations}) })
      if (seq.current !== n) return
      if (state?.tunnelActive && !next.tunnelActive && action === 'status') showTunnelError('tunnelError')
      if (action === 'start' || !next.expires) allowDecisions(false)
      set(prev => ({ ...next, invite: next.invite ?? (!next.paired && next.expires === prev?.expires ? prev?.invite : undefined) }))
      fail(false)
      if (action !== 'status') copy(false)
    } catch (issue) {
      if (seq.current === n) {
        if (tunnel) showTunnelError(typeof issue === 'string' && issue !== 'tunnel_failed' ? issue : 'tunnelError')
        else fail(true)
      }
    } finally {
      if (seq.current === n) { wait(false); openingTunnel(false) }
    }
  }
  useEffect(() => {
    void update('status')
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', key)
    return () => { seq.current++; window.removeEventListener('keydown', key) }
  }, [])
  useEffect(() => {
    if (!busy && state?.expires) {
      const timer = setTimeout(() => void update('status'), 3000)
      return () => clearTimeout(timer)
    }
  }, [busy, state])
  const origin = state?.tunnelActive ? state.origin! : address ?? (state?.tunnelAvailable ? undefined : state?.origin) ?? httpsOrigin(location.origin)
  const ids = selected.filter(id => options.some(s => s.localId === id))
  const picker = <header><span>{t('remote.duration')}</span>
    <select aria-label={t('remote.duration')} value={hours} onChange={e => duration(Number(e.target.value))}>
      {remoteHours.map(n => <option key={n} value={n}>
        {n > 24 && n % 24 === 0 ? t('remote.durationDays', { days: n / 24 }) : `${n} h`}
      </option>)}
    </select></header>
  const hidden = ids.filter(id => !visible.some(s => s.localId === id))
  const link = state?.invite && httpsOrigin(origin) && httpsOrigin(origin) + '/remote#' + state.invite + '.' + i18n.language
  return createPortal(<div className="rc-overlay" onClick={close}>
    <section className="rc rc-dialog" role="dialog" aria-modal aria-label={t('remote.title')} onClick={e => e.stopPropagation()}>
      <header><strong>{t('remote.title')}</strong><button onClick={close}>{t('common.close')}</button></header>
      {error && <p role="alert">{t('remote.error')}</p>}
      {tunnelError && <p role="alert">{t('remote.' + tunnelError, { origin: state?.origin, defaultValue: t('remote.tunnelError') })}</p>}
      {setup ? <VpsSetup closeLoad={() => configure(false)} back={changed => {
        configure(false)
        if (changed) { edit(undefined); showTunnelError(''); set(undefined); void update('status') }
      }} /> : state?.expires ? <>
        {state.tunnelActive && <strong className="rc-online">{t('remote.tunnelOn')}</strong>}
        {state.automations&&<small>{t('flows.allowPhone')}</small>}
        {state.decisions && <small>{t('remote.decisions')}</small>}
        <p>{t(state.paired ? 'remote.connected' : 'remote.scan', { time: time(state.expires) })}</p>
        {link && <div className="rc-code">
          <QRCodeSVG value={link} size={196} marginSize={4} />
          <small>{origin}</small>
          <button onClick={async () => copy(await copyText(link))}>{t(copied ? 'common.copied' : 'remote.copy')}</button>
        </div>}
        {state.targets.map(s => <header key={s.localId}>
          <span>{s.name} · {s.engine}</span>
          <button disabled={busy} onClick={() => update('remove', s.localId)}>{t('remote.remove')}</button>
        </header>)}
        {state.paired && <>
          {picker}
          <button disabled={busy || state.expires >= Date.now() + hours * 3600000} onClick={() => update('extend')}>
            {t('remote.extend', { time: time(Date.now() + hours * 3600000) })}
          </button>
        </>}
        <button className="rc-danger" disabled={busy} onClick={() => update('stop')}>{t('remote.stop')}</button>
      </> : state ? <>
        <p>{t('remote.choose')}</p>
        <div className="rc-filter">
          <input aria-label={t('remote.filter')} placeholder={t('remote.filter')} value={query}
            onChange={e => setFilter(e.target.value)} />
          {query && <button type="button" aria-label={t('remote.clearFilter')} onClick={() => setFilter('')}>×</button>}
        </div>
        {hidden.length > 0 && <button type="button" onClick={() => setFilter('')}>{t('remote.hidden', { count: hidden.length })}</button>}
        <div className="rc-options">
          {visible.map(s => <label key={s.localId}>
            <input type="checkbox" checked={selected.includes(s.localId)} onChange={e => select(e.target.checked
              ? [...selected, s.localId] : selected.filter(i => i !== s.localId))} />
            <span>{withSibling(projectName(s.projectId),tabs[s.projectId],s.engine,s.tabId)} · {s.engine}</span>
            <small>{t('status.' + displayStatusKey(s), { defaultValue: s.status })}</small>
          </label>)}
          {!visible.length && <p>{t(options.length ? 'remote.noMatch' : 'remote.inactive')}</p>}
        </div>
        {picker}
        <label className="rc-decisions"><input type="checkbox" role="switch" checked={decisions}
          onChange={e => allowDecisions(e.target.checked)} />{t('remote.decisions')}</label>
        <small>{t('remote.decisionHint')}</small>
        <label className="rc-decisions"><input type="checkbox" role="switch" checked={automations}
          onChange={e=>allowFlows(e.target.checked)}/>{t('flows.allowPhone')}</label>
        <small>{t('flows.phoneWarning')}</small>
        <small>{t('remote.resume')}</small>
        <strong>{t('remote.tunnelOff')}</strong>
        {state.tunnelAvailable ? <>
          <small>{state.origin}</small>
          <button className="rc-primary" disabled={busy || !ids.length || ids.length > 12}
            onClick={() => update('start', undefined, true)}>{t(opening ? 'remote.opening' : 'remote.tunnelStart')}</button>
        </> : null}
        {state.setup === 'local' ? <button disabled={busy} onClick={() => configure(true)}>{t('remote.setup')}</button>
          : <small>{t(state.setup === 'localhost' ? 'remote.localOnly' : 'remote.tunnelSetup')}</small>}
        <details open={!state.tunnelAvailable}><summary>{t('remote.direct')}</summary>
        <label>{t('remote.address')}<input type="url" value={origin} onChange={e => edit(e.target.value.trim())} placeholder="https://…" /></label>
        <p>{t('remote.network')}</p>
        <button className="rc-primary" disabled={busy || !httpsOrigin(origin) || !ids.length || ids.length > 12}
          onClick={() => update('start')}>{t('remote.start')}</button>
        </details>
      </> : !error && t('common.loading')}
    </section>
  </div>, document.body)
}

// Exchange once, even across StrictMode's development remount.
const storageKey = 'claudinei.remote'
const queueOwnerKey = storageKey+'.outbox-owner'
function forgetQueue(replacing=false){
  const owner=sessionStorage.getItem(queueOwnerKey)
  for(const id of new Set([owner,replacing?storedAccess()?.owner:undefined])){
    if(id){new DeviceQueue(id,0).clear();pruneMedia(id)}
  }
  sessionStorage.removeItem(queueOwnerKey)
}
let pairing: Promise<string> | undefined
function connect() {
  const [invite] = location.hash.slice(1).split('.')
  if (!invite){
    const saved=storedAccess()
    if(!sessionStorage.getItem(storageKey)&&saved)sessionStorage.setItem(queueOwnerKey,saved.owner)
    return pairing ?? Promise.resolve(sessionStorage.getItem(storageKey) || saved?.token || '')
  }
  history.replaceState(null, '', location.pathname)
  sessionStorage.removeItem(storageKey)
  forgetQueue(true)
  sessionStorage.removeItem(storageKey + '.selected')
  pairing = post<{ token: string }>({ action: 'pair' }, invite).then(({ token }) => {
    sessionStorage.setItem(storageKey, token)
    return token
  }).finally(() => { pairing = undefined })
  return pairing
}

let phoneInstance = 0
export function RemotePhone() {
  const [instance] = useState(() => ++phoneInstance)
  const { t } = useTranslation()
  const [state, set] = useState<RemoteState>()
  const requestPlan=useRef<Plan|undefined>(undefined)
  const confirmed=useRef<Plan|undefined>(undefined)
  const visiting=useRef<string|undefined>(undefined)
  const [auto,openNext]=useState<string>()
  const [notice,announce]=useState<'uncertain'|'end'|'elsewhere'|'confirmed'>()
  const [switching, switchTo] = useState(false)
  const [ended, end] = useState(false)
  const [offline, disconnect] = useState(false)
  const [draft, edit] = useState<Record<string, Draft & {revision?:string;decision?:string;review?:boolean}>>({})
  const box=useRef<DeviceQueue>()
  useTemporaryText('phone', !ended && Object.values(draft).some(d => !!d.text))
  const [,redraw]=useState(0)
  const [hasMedia,markMedia]=useState(false)
  const [queueError,warn]=useState<OutboxError>()
  const queued=useRef(false)
  const latest=useRef<RemoteState>()
  const connected=useRef(false)
  const [submitMessage]=useState(phoneOperations)
  const inFlight=useRef('')
  const [link, open] = useState<Destination>()
  const main = useRef<HTMLElement>(null)
  const [away, setAway] = useState(false)
  const selectedKey = storageKey + '.selected'
  const [busy, wait] = useState(false)
  const [error, fail] = useState(false)
  const token = useRef('')
  const scroll = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const wanted = useRef('')
  const refresh = useRef<() => Promise<void>>(async () => {})
  function finish() {
    box.current?.clear()
    box.current=undefined
    latest.current=undefined
    connected.current=false
    forgetQueue()
    markMedia(false)
    requestPlan.current=confirmed.current=undefined
    visiting.current=undefined
    openNext(undefined)
    announce(undefined)
    reconcileRemote([])
    submitMessage.clear()
    token.current = ''
    sessionStorage.removeItem(storageKey)
    sessionStorage.removeItem(selectedKey)
    open(undefined)
    end(true)
    set(undefined)
    edit({})
  }
  function run(action:()=>Promise<void>,background=false){
    const active=box.current
    if(!background)warn(undefined)
    void action().catch(e=>{
      if(active!==box.current)return
      if(e===401)return finish()
      if(e===403){void refresh.current();return}
      warn(['full','review','unsafe','changed'].includes(e?.message)?e.message:'storage')
    })
  }
  function drain(){
    const queue=box.current,live=latest.current,key=token.current
    if(!queue||!live||!connected.current||document.hidden)return
    const targets=new Set(queue.rows.filter(r=>r.state==='waiting'||r.outcome==='retry').map(r=>r.target))
    // Também atualiza avisos de troca de conversa e retirada do QR sem envios.
    if(!targets.size)targets.add('')
    for(const target of targets)run(()=>queue.step(live.targets,
      (body,signal)=>post(body,key,signal),()=>key===token.current && latest.current===live &&
        connected.current && !document.hidden,500,id=>id!==target||inFlight.current===id||submitMessage.pending(id)),true)
  }
  useEffect(() => {
    let disposed = false
    let seq = 0
    let synced=false
    const changed=(ev:StorageEvent)=>{
      const queue=box.current
      if(queue&&(!ev.key||ev.key===queue.key))run(()=>queue.reload())
    }
    let last: RemoteState | undefined
    const lost=()=>{
      connected.current=false
      disconnect(true)
      // Sem rede só se pode compor para um destino da última resposta.
      // Não mostrar o histórico ou as decisões de outro terminal.
      const id=wanted.current
      if(last && last.targets.some(t=>t.localId===id)){
        set(id===last.selected?last:{...last,selected:id,lines:[],controls:undefined,automations:undefined})
        switchTo(false)
        open(undefined)
      }
    }
    const drainTimer=setInterval(()=>{
      const q=box.current
      if(!q||document.hidden||q.expires<=phoneNow())return
      if(q.rows.some(r=>r.until<=phoneNow()&&['draft','review','editing','waiting'].includes(r.state)))run(()=>q.reload(),true)
      if(connected.current && q.rows.some(r=>r.state==='waiting'||r.outcome==='retry'))drain()
    },850)
    let timer: ReturnType<typeof setTimeout>
    let reconnecting=false
    async function poll() {
      clearTimeout(timer)
      const n = ++seq
      if(document.hidden){connected.current=false;return}
      if (!token.current || disposed) return
      const id = wanted.current
      try {
        const next = await post<RemoteState>({ action: 'read', id, revision: last?.selected === id ? last.revision : -1 }, token.current)
        if (disposed || n !== seq || !token.current) return
        if (next.selected !== last?.selected) {
          sessionStorage.setItem(selectedKey, next.selected)
          open(undefined)
          setAway(false)
          stick.current = true
        }
        const owner=next.targets[0]?.questionOwner
        syncPhoneClock(next.serverNow)
        if(!Number.isFinite(next.expires) || next.expires<=phoneNow())return finish()
        if(!synced){pruneOutboxes(owner);synced=true}
        if(box.current && box.current.owner!==owner)return finish()
        if(owner && !box.current && next.targets.some(t=>t.conversationRevision)){
          const queue=box.current=new DeviceQueue(owner,next.expires,token.current)
          sessionStorage.setItem(queueOwnerKey,owner)
          queue.changed=()=>{if(!disposed)redraw(n=>n+1)}
          run(()=>queue.reload())
        }
        if(box.current && next.expires>box.current.expires){
          box.current.expires=next.expires
          run(()=>box.current?.reload()??Promise.resolve(),true)
        }
        latest.current=next
        connected.current=true
        if(box.current?.rows.length)drain()
        if(last?.targets.some(t=>!next.targets.some(now=>now.localId===t.localId))){
          const allowed=new Set(next.targets.map(t=>t.localId))
          edit(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>allowed.has(id))))
          for(const old of last.targets)if(!allowed.has(old.localId))submitMessage.release(old.localId)
        }
        reconcileRemote(next.targets,reconnecting)
        reconnecting=false
        if (visiting.current) {
          const target=phoneDecisions(next.targets).find(r=>r.localId===next.selected)
          if (id===next.selected && target?.id===visiting.current) openNext(target.id)
          else announce('elsewhere')
          visiting.current=undefined
        }
        if (confirmed.current && next.selected!==id) {
          confirmed.current=undefined
          announce('elsewhere')
        }
        if(confirmed.current) {
          const rows=phoneDecisions(next.targets)
          const key=successor(confirmed.current,rows,'confirmed')
          confirmed.current=undefined
          const nextTarget=rows.find(r=>r.id===key)
          if(nextTarget) {
            switchTo(true)
            wanted.current=nextTarget.localId
            visiting.current=nextTarget.id
            void poll()
            return
          }
          announce('end')
        }
        wanted.current = next.selected
        last = { ...next, lines: next.lines ?? last?.lines }
        set(last)
        switchTo(false)
        disconnect(false)
      } catch (err) {
        if (disposed || n !== seq) return
        if (err === 401) return finish()
        if (confirmed.current || visiting.current) {
          confirmed.current=undefined
          visiting.current=undefined
          announce('uncertain')
        }
        reconnecting=true
        lost()
      }
      timer = setTimeout(poll, last?.targets.some(s => s.status === 'working' || s.status === 'compacting') ? 1100 : 3000)
    }
    refresh.current = poll
    void connect().then(key => {
      if (disposed) return
      if (!key) return finish()
      wanted.current = sessionStorage.getItem(selectedKey) || ''
      token.current = key
      void poll()
    }).catch(() => { if (!disposed) finish() })
    document.addEventListener('visibilitychange', poll)
    window.addEventListener('storage',changed)
    window.addEventListener('online',poll)
    window.addEventListener('offline',lost)
    return () => {
      disposed=true
      connected.current=false
      requestPlan.current=confirmed.current=undefined
      clearTimeout(timer);clearInterval(drainTimer)
      document.removeEventListener('visibilitychange',poll)
      window.removeEventListener('storage',changed)
      window.removeEventListener('online',poll)
      window.removeEventListener('offline',lost)
    }
  }, [])
  function bottom() {
    if (scroll.current && stick.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }
  useLayoutEffect(bottom, [state?.lines])
  useEffect(() => sight(main.current!, '.rc-controls, .flow-answer', context), [])
  useEffect(() => {
    const vv = window.visualViewport
    function fit() {
      if (!vv || !main.current) return
      main.current.toggleAttribute('data-short-viewport',vv.height<520)
      main.current.style.setProperty('--phone-height', vv.height + 'px')
      main.current.style.setProperty('--phone-top', vv.offsetTop + 'px')
      main.current.toggleAttribute('data-keyboard',vv.height<=440)
      bottom()
    }
    fit()
    vv?.addEventListener('resize', fit)
    vv?.addEventListener('scroll', fit)
    return () => {
      vv?.removeEventListener('resize', fit)
      vv?.removeEventListener('scroll', fit)
    }
  }, [])
  useEffect(() => {
    if (!scroll.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(bottom)
    observer.observe(scroll.current)
    return () => observer.disconnect()
  }, [state?.selected])
  const id = state?.selected || ''
  const current = state?.targets.find(s => s.localId === id)
  const decisions=phoneDecisions(state?.targets??[])
  const decision=decisions.find(r=>r.localId===id)
  const decide:Begin=next=>{
    if (!decision || requestPlan.current || wanted.current!==id) return
    const plan=beginDecision(decisions,decision.id)
    if (!plan) return
    const origin=token.current
    requestPlan.current=plan
    announce(undefined)
    let late=false
    return outcome=>{
      if (token.current!==origin || wanted.current!==id) return
      if(late && !requestPlan.current && (outcome==='confirmed'||outcome==='dismissed')){
        announce(previous=>previous==='uncertain'?'confirmed':previous)
        return
      }
      if(requestPlan.current!==plan)return
      late=outcome==='uncertain'
      requestPlan.current=undefined
      if(outcome==='uncertain' || outcome==='failed') {announce('uncertain');return}
      if(next && ['confirmed','declined','dismissed'].includes(outcome)) {
        confirmed.current=plan
        void refresh.current()
      }
    }
  }
  const drafts=useRef(draft)
  drafts.current=draft
  const value = draft[id] ?? { text: '' }
  const text = value.text
  const disabled = switching || offline || busy
  const compacting = !!state?.controls?.context?.compacting
  const queue=box.current
  const waiting=queue?.rows.some(r=>r.target===id && (holdsPlace(r)||['waiting','sending','uncertain'].includes(r.state)))
  const [feedback,notify]=useState<{id:string;state:PhoneOutcome}>()
  async function sendMessage(body:object){
    const key=token.current
    if(!submitMessage.pending(id) && queue){
      await queue.reload()
      if(key!==token.current||id!==wanted.current||queue.rows.some(r=>r.target===id&&(holdsPlace(r)||['waiting','sending','uncertain'].includes(r.state))))return false
    }
    if(!current?.conversationRevision){await post({...body,id},key);return true}
    const outcome=await submitMessage(body=>post(body,key),id,current.conversationRevision,body)
    if(key!==token.current) return false
    notify({id,state:outcome})
    return outcome==='confirmed'
  }
  async function perform(body: object) {
    if (disabled || id !== wanted.current) return false
    wait(true)
    fail(false)
    try {
      if('action' in body && ['compact','send','effort'].includes(String(body.action))) return await sendMessage(body)
      await post({ ...body, id }, token.current)
      return true
    } catch (err) {
      if (err === 401) finish()
      else fail(true)
      return false
    } finally {
      await refresh.current()
      wait(false)
    }
  }
  async function submit(leave: boolean) {
    if (inFlight.current || busy || (!leave && (offline || !text.trim() || current?.blocked || compacting || id !== wanted.current))) return
    wait(true)
    fail(false)
    try {
      inFlight.current=id
      if (leave) {
        const key=token.current
        finish()
        await post({action:'leave'},key).catch(()=>{})
        return
      }
      if(!await sendMessage({action:'send',text,dictated:!!value.spoken?.length}))return
      edit(prev => prev[id] === value ? { ...prev, [id]: { text: '' } } : prev)
      stick.current = true
      refresh.current()
    } catch (err) {
      if (err === 401) finish()
      else fail(true)
    } finally { inFlight.current=''; wait(false) }
  }
  return <main ref={main} className="rc rc-phone">
    <header><div><strong>Claudinei</strong>
      {state && <small className={offline ? '' : 'rc-online'}>{t('remote.connected', { time: time(state.expires) })}</small>}</div>
      {state && hasMedia && <span className="rc-media-exit" id="rc-media-exit">{t('phoneMedia.leave')}</span>}
      {state && <button aria-describedby={hasMedia?'rc-media-exit':undefined} disabled={busy} onClick={() => submit(true)}>{t('remote.leave')}</button>}</header>
    <QuestionNotice owner={state?.targets[0]?.questionOwner} />
    {offline && <p role="alert">{t('remote.offline')} {queue&&t('outbox.offline')}</p>}
    {ended ? <p>{t('remote.ended')}</p> : !state || !current ? <p>{t('common.loading')}</p> : <>
      <select value={id} disabled={busy} aria-label={t('sidebar.terminals')} onChange={e => {
        switchTo(true)
        requestPlan.current=confirmed.current=undefined
        visiting.current=undefined
        openNext(undefined)
        announce(undefined)
        wanted.current = e.target.value
        if(offline){
          const selected=wanted.current
          set({...state,selected,lines:[],controls:undefined,automations:undefined})
          switchTo(false)
          open(undefined)
        }
        fail(false)
        refresh.current()
      }}>
        {state.targets.map(s => <option key={s.localId} value={s.localId}>{s.name} · {s.engine} · {t('status.' + s.status, { defaultValue: s.status })}</option>)}
      </select>
      <div className="rc-chat" ref={scroll} onScroll={e => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        setAway(!stick.current)
      }}>
        {state.lines?.map((l, i) => <RemoteMessage key={i} {...l} open={open} />)}
        {!state.lines?.length && <p>{t('remote.empty')}</p>}
      </div>
      {away && <button className="rc-bottom" aria-label={t('remote.latest')} onClick={() => { stick.current = true; bottom(); setAway(false) }}>↓</button>}
      {notice && <p role="status">{t(`advance.${notice}`,{count:decisions.length})}</p>}
      {!!state.automations?.length&&<details className="rc-flow" key={'flows/'+id}>
        <summary>{t('flows.title')} · {t('dashboard.decisions',{count:state.automations.length})}</summary>
        {state.automations.map(item=><details key={JSON.stringify([item.run,item.name])}>
          <summary>{item.label} · {item.title}</summary>
          <FlowAnswerCard decision={item} disabled={disabled} send={async body=>{
            if(!token.current||id!==wanted.current||latest.current?.selected!==id)throw 409
            const key=token.current
            try{await post({action:'workflow',id,...body},key)}
            finally{if(token.current===key)void refresh.current()}
          }}/>
        </details>)}
      </details>}
      {state.controls && <RemoteActions decide={decision?decide:undefined} activate={!!decision && decision.id===auto && !switching}
        onActivated={()=>openNext(undefined)} key={'actions:' + id} id={id} controls={state.controls} disabled={disabled} perform={perform}
        channel={createQuestionChannel({token:token.current,refresh:()=>void refresh.current(),
          voice:state.speech?(body,signal)=>post({...body,id},token.current,signal):undefined})} />}
      {current.blocked && !state.controls?.question && !state.controls?.permission && <p>{t('remote.blocked')}</p>}
      {error && <p role="alert">{t('remote.failed')}</p>}
      {waiting&&!offline&&!submitMessage.pending(id)&&<p role="status">{t('outbox.behind')}</p>}
      {compacting&&<p role="status">{t('outbox.compacting')}</p>}
      {feedback?.id===id && <p role="status">{t(`phoneDelivery.${feedback.state}`)}
        {feedback.state==='review' && <button disabled={busy} onClick={()=>{submitMessage.release(id);notify(undefined)}}>
          {t('phoneDelivery.release')}</button>}</p>}
      <RemoteComposer key={'composer:' + id} origin={instance + ':' + id} draft={value}
        change={d => edit(prev=>({...prev,[id]:{...d,revision:prev[id]?.text?prev[id].revision:current.conversationRevision,
          decision:prev[id]?.text?prev[id].decision:current.decisionRevision,
          review:current.blocked||!!current.questionDraftId||!!current.permissionRef||!!(prev[id]?.text&&prev[id].review)}}))}
        media={state.media && current.questionOwner && current.conversationRevision && window.crypto?.subtle ? {
          allowed:state.targets.map(t=>({owner:t.questionOwner??'',id:t.localId,conversationRevision:t.conversationRevision??'',expires:state.expires})),
          onStored:markMedia,
          to:{owner:current.questionOwner,id,conversationRevision:current.conversationRevision,expires:state.expires},
          current:()=>!!token.current && wanted.current===id && latest.current?.selected===id &&
            latest.current.expires>phoneNow() && latest.current.targets.some(t=>t.localId===id &&
              t.questionOwner===current.questionOwner && t.conversationRevision===current.conversationRevision),
          post:async(body,signal)=>{
            const key=token.current
            try{return await post<Awaited<ReturnType<MediaPost>>>(body,key,signal)}
            catch(e){if(key===token.current&&e===401)finish();else if(e===403)void refresh.current();throw e}
          }
        }:undefined}
        outbox={queue && current.conversationRevision ? recording=><PhoneOutbox box={queue} target={current}
          run={run} error={queueError} offline={offline} pending={submitMessage.pending(id)}
          disabled={recording||busy||switching||current.blocked||!text.trim()||phoneLength(text,!!value.spoken?.length)>8000}
          restore={r=>{
            if(box.current!==queue||id!==wanted.current||drafts.current[id]?.text||r.target!==id)return false
            const restored={text:r.text,revision:r.revision,decision:r.decisionRevision,
              ...(r.dictated?{spoken:[[0,r.text.length] as [number,number]]}:{})}
            drafts.current={...drafts.current,[id]:restored}
            edit(prev=>({...prev,[id]:restored}))
            return true
          }}
          hasText={!!text}
          post={body=>post(body,token.current)}
          save={async()=>{
            if(queued.current)return
            queued.current=true
            try{
              await queue.add({...current,conversationRevision:value.revision??current.conversationRevision},text,!!value.spoken?.length,value.decision,
                value.review||value.decision!==current.decisionRevision)
              edit(prev=>prev[id]===value?{...prev,[id]:{text:''}}:prev)
            }finally{queued.current=false}
          }}/> : undefined}
        disabled={disabled || current.blocked || compacting || !!waiting && !submitMessage.pending(id)} send={() => void submit(false)}
        speech={!!state.speech} request={(body, signal) => post({ ...body, id }, token.current, signal)}/>
      {link && <RemotePopup link={link} close={() => open(undefined)}
        load={(path, signal) => request({ action: 'file', id, path }, token.current, signal)} />}
    </>}
  </main>
}
