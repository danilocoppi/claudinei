import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { QRCodeSVG } from 'qrcode.react'
import type { RemoteAdmin, RemoteState } from '../../../shared/remote'
import { displayStatusKey } from '../engineSession'
import { useStore } from '../store'
import { copyText } from '../clipboard'
import { VpsSetup } from './VpsSetup'
import './remote.css'

async function post<T>(body: object, token?: string): Promise<T> {
  const phone = token !== undefined
  const response = await fetch('/api/remote/' + (phone ? 'phone' : 'manage'), {
    method: 'POST', credentials: phone ? 'omit' : 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(phone ? { 'X-Remote-Token': token } : {}) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(16000), redirect: 'error',
  })
  if (!response.ok) {
    if (!phone && response.status === 502) throw (await response.json()).error
    throw response.status
  }
  return response.json()
}

function httpsOrigin(value: string) {
  try {
    const u = new URL(value)
    if (u.protocol === 'https:' && !u.username && !u.password && u.href === u.origin + '/') return u.origin
  } catch { /* incomplete input */ }
  return ''
}
const time = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function RemoteDialog({ projectId, localId, close }: { projectId: number; localId?: string; close: () => void }) {
  const { t, i18n } = useTranslation()
  const projects = useStore(s => s.projects)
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
      const next = await post<RemoteAdmin>({ action, id, hours, ids, tunnel })
      if (seq.current !== n) return
      if (state?.tunnelActive && !next.tunnelActive && action === 'status') showTunnelError('tunnelError')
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
  const hidden = ids.filter(id => !visible.some(s => s.localId === id))
  const link = state?.invite && httpsOrigin(origin) && httpsOrigin(origin) + '/remote#' + state.invite + '.' + i18n.language
  return createPortal(<div className="rc-overlay" onClick={close}>
    <section className="rc rc-dialog" role="dialog" aria-modal aria-label={t('remote.title')} onClick={e => e.stopPropagation()}>
      <header><strong>{t('remote.title')}</strong><button onClick={close}>{t('common.close')}</button></header>
      {error && <p role="alert">{t('remote.error')}</p>}
      {tunnelError && <p role="alert">{t('remote.' + tunnelError, { origin: state?.origin, defaultValue: t('remote.tunnelError') })}</p>}
      {setup ? <VpsSetup back={changed => {
        configure(false)
        if (changed) { edit(undefined); showTunnelError(''); set(undefined); void update('status') }
      }} /> : state?.expires ? <>
        {state.tunnelActive && <strong className="rc-online">{t('remote.tunnelOn')}</strong>}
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
            <span>{projectName(s.projectId)} · {s.engine}</span>
            <small>{t('status.' + displayStatusKey(s), { defaultValue: s.status })}</small>
          </label>)}
          {!visible.length && <p>{t(options.length ? 'remote.noMatch' : 'remote.inactive')}</p>}
        </div>
        <header><span>{t('remote.duration')}</span><select value={hours} onChange={e => duration(Number(e.target.value))}>
          {[1,4,8].map(n => <option key={n} value={n}>{n} h</option>)}
        </select></header>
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
let pairing: Promise<string> | undefined
function connect() {
  const [invite] = location.hash.slice(1).split('.')
  if (!invite) return pairing ?? Promise.resolve(sessionStorage.getItem(storageKey) || '')
  history.replaceState(null, '', location.pathname)
  sessionStorage.removeItem(storageKey)
  pairing = post<{ token: string }>({ action: 'pair' }, invite).then(({ token }) => {
    sessionStorage.setItem(storageKey, token)
    return token
  }).finally(() => { pairing = undefined })
  return pairing
}

export function RemotePhone() {
  const { t, i18n } = useTranslation()
  const [state, set] = useState<RemoteState>()
  const [switching, switchTo] = useState(false)
  const [ended, end] = useState(false)
  const [offline, disconnect] = useState(false)
  const [draft, edit] = useState<Record<string, string>>({})
  const [busy, wait] = useState(false)
  const [error, fail] = useState(false)
  const token = useRef('')
  const scroll = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const wanted = useRef('')
  const refresh = useRef(() => {})
  function finish() {
    token.current = ''
    sessionStorage.removeItem(storageKey)
    end(true)
    set(undefined)
    edit({})
  }
  useEffect(() => {
    let disposed = false
    let seq = 0
    let timer: ReturnType<typeof setTimeout>
    let last: RemoteState | undefined
    async function poll() {
      clearTimeout(timer)
      const n = ++seq
      if (document.hidden || !token.current || disposed) return
      const id = wanted.current
      try {
        const next = await post<RemoteState>({ action: 'read', id, revision: last?.selected === id ? last.revision : -1 }, token.current)
        if (disposed || n !== seq || !token.current) return
        if (next.selected !== last?.selected) stick.current = true
        wanted.current = next.selected
        last = { ...next, lines: next.lines ?? last?.lines }
        set(last)
        switchTo(false)
        disconnect(false)
      } catch (err) {
        if (disposed || n !== seq) return
        if (err === 401 || err === 403) return finish()
        disconnect(true)
      }
      timer = setTimeout(poll, last?.targets.some(s => s.status === 'working') ? 1100 : 3000)
    }
    refresh.current = poll
    const lang = location.hash.split('.')[1]
    if (['pt-BR','en','es'].includes(lang)) void i18n.changeLanguage(lang)
    void connect().then(key => {
      if (disposed) return
      if (!key) return finish()
      token.current = key
      void poll()
    }).catch(() => { if (!disposed) finish() })
    document.addEventListener('visibilitychange', poll)
    return () => { disposed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', poll) }
  }, [])
  useEffect(() => {
    if (scroll.current && stick.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [state?.lines])
  const id = state?.selected || ''
  const current = state?.targets.find(s => s.localId === id)
  const text = draft[id] ?? ''
  async function submit(leave: boolean) {
    if (busy || (!leave && (offline || !text.trim() || current?.blocked || id !== wanted.current))) return
    wait(true)
    fail(false)
    try {
      await post(leave ? { action: 'leave' } : { action: 'send', id, text }, token.current)
      if (leave) return finish()
      edit(prev => ({ ...prev, [id]: '' }))
      stick.current = true
      refresh.current()
    } catch (err) {
      if (err === 401) finish()
      else fail(true)
    } finally { wait(false) }
  }
  return <main className="rc rc-phone">
    <header><strong>Claudinei · {t('remote.title')}</strong>
      {state && <button disabled={busy} onClick={() => submit(true)}>{t('remote.leave')}</button>}</header>
    {offline && <p role="alert">{t('remote.offline')}</p>}
    {ended ? <p>{t('remote.ended')}</p> : !state || !current ? <p>{t('common.loading')}</p> : <>
      <select value={id} disabled={busy} aria-label={t('sidebar.terminals')} onChange={e => {
        switchTo(true)
        wanted.current = e.target.value
        fail(false)
        refresh.current()
      }}>
        {state.targets.map(s => <option key={s.localId} value={s.localId}>{s.name} · {s.engine} · {t('status.' + s.status, { defaultValue: s.status })}</option>)}
      </select>
      <small>{t('remote.connected', { time: time(state.expires) })}</small>
      <div className="rc-chat" ref={scroll} onScroll={e => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}>
        {state.lines?.map((l, i) => <article key={i} className={'rc-' + l.role}>{l.text}</article>)}
        {!state.lines?.length && <p>{t('remote.empty')}</p>}
      </div>
      {current.blocked && <p>{t('remote.blocked')}</p>}
      {error && <p role="alert">{t('remote.failed')}</p>}
      <form onSubmit={e => { e.preventDefault(); void submit(false) }}>
        <textarea rows={2} maxLength={8000} placeholder={t('remote.message')} value={text} disabled={busy}
          onChange={e => edit({ ...draft, [id]: e.target.value })} />
        <button className="rc-primary" disabled={switching || offline || busy || current.blocked || !text.trim()}>{t('common.send')}</button>
      </form>
    </>}
  </main>
}
