import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { QRCodeSVG } from 'qrcode.react'
import { remoteHours, type RemoteAdmin } from '../../../shared/remote'
import { withSibling } from '../../../shared/terminal-tabs'
import { displayStatusKey } from '../engineSession'
import { useStore } from '../store'
import { copyText } from '../clipboard'
import { post, time } from '../remoteApi'
import { deferred } from '../deferred'
import './remote.css'

const VpsSetup = deferred(() => import('./VpsSetup').then(m => m.VpsSetup))

function httpsOrigin(value: string) {
  try {
    const u = new URL(value)
    if (u.protocol === 'https:' && !u.username && !u.password && u.href === u.origin + '/') return u.origin
  } catch { /* incomplete input */ }
  return ''
}

/** No computador: escolhe os terminais, mostra o QR Code e encerra o acesso. */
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
