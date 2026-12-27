import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { remoteCaps, type RemoteControls } from '../../../shared/remote'
import { QuestionPanel } from './QuestionPanel'

interface Props {
  id: string
  controls: RemoteControls
  disabled: boolean
  perform: (body: object) => Promise<boolean>
}

export function RemoteActions({ id, controls: c, disabled, perform }: Props) {
  const { t, i18n } = useTranslation()
  const [panel, show] = useState<'options' | 'pending' | 'stop'>()
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, fail] = useState(false)
  const ctx = c.context
  const pct = ctx?.tokens != null && ctx.window ? Math.min(100, Math.round(ctx.tokens / ctx.window * 100)) : undefined
  const { question, permission } = c
  const pending = question || permission
  const stop = c.turn !== undefined
  const close = () => show(undefined)
  useEffect(() => {
    if (!panel) return
    fail(false)
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [panel])
  // Uma confirmação nunca deve atingir o turno ou cartão seguinte.
  const identity = panel === 'stop' ? c.turn : panel === 'pending' ? question?.toolUseId ?? permission?.requestId : undefined
  const displayed = useRef(identity)
  useEffect(() => {
    if (panel && panel !== 'options' && identity !== displayed.current) close()
  }, [panel, identity])
  async function run(body: object) {
    if (disabled) return
    fail(false)
    if (await perform(body)) close()
    else fail(true)
  }
  const title = panel === 'stop' ? t('chat.stop') : panel === 'pending'
    ? (question ? t('status.question') : t('perm.title')) : t('controls.title')
  const notice = ctx?.compacting ? t('status.compacting') : ctx?.result === 'failed' ? t('remote.compactFailed')
    : ctx?.result === 'interrupted' ? t('chat.interrupted') : ctx?.full ? t('remote.full')
      : ctx?.result === 'done' ? t('chat.compactSummary') : undefined
  return <>
    <div className="rc-actions">
      <button className="rc-context" aria-label={t('controls.title')} onClick={() => show('options')}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>
        </svg>
        {pct != null ? <span className={pct >= 85 ? 'rc-danger' : ''}>{pct}%</span> : t('remote.options')}
      </button>
      {pending && <button className="rc-primary" disabled={disabled} onClick={() => {
        displayed.current = question?.toolUseId ?? permission?.requestId
        show('pending')
      }}>{question ? t('remote.answer') : t('controls.permission')}</button>}
      {ctx?.result === 'done' && !ctx.full && c.ready && <button className="rc-primary" disabled={disabled}
        onClick={() => void run({ action: 'send', text: t('restart.continue') })}>{t('restart.continue')}</button>}
      {stop ? <button className="rc-danger" disabled={disabled} onClick={() => {
        displayed.current = c.turn
        show('stop')
      }}>{t('chat.stop')}</button> : ctx && (ctx.result !== 'done' || ctx.full) && <button disabled={disabled || !c.canCompact}
        className={ctx.full ? 'rc-primary' : ''} onClick={() => void run({ action: 'compact' })}>{t('controls.compactNow')}</button>}
    </div>
    {notice && <small className="rc-context-status" role="status">{notice}</small>}
    {panel && <dialog className="rc-popup rc-controls" ref={dialog} aria-label={title} onCancel={close}
      onClick={e => { if (e.target === e.currentTarget) close() }}>
      <div>
        <header><strong>{title}</strong><button aria-label={t('common.close')} onClick={close}>×</button></header>
        {error && <p role="alert">{t('remote.failed')}</p>}
        {panel === 'stop' && <>
          <p>{t('remote.stopHint')}</p>
          <footer><button onClick={close}>{t('common.cancel')}</button>
            <button className="rc-danger" disabled={disabled || !stop || identity !== displayed.current}
              onClick={() => void run({ action: 'interrupt', turn: c.turn })}>{t('chat.stop')}</button></footer>
        </>}
        {panel === 'pending' && identity === displayed.current && (question ?
          <fieldset disabled={disabled}><QuestionPanel localId={id} pending={question}
            respond={answers => void run({ action: 'question', toolUseId: question.toolUseId, answers })} /></fieldset>
          : permission && <>
            <strong>{permission.tool}</strong><pre dir="ltr">{permission.input}</pre>
            <footer>{(['deny', 'once'] as const).map(decision => <button key={decision}
              disabled={disabled || permission.expiresAt <= Date.now()} className={decision === 'once' ? 'rc-primary' : ''}
              onClick={() => void run({ action: 'permission', requestId: permission.requestId, decision })}>
              {t(decision === 'once' ? 'perm.once' : 'perm.deny')}</button>)}</footer>
          </>)}
        {panel === 'options' && <>
          {ctx && <>
            <strong>{t('controls.context')} {pct != null && '· ' + pct + '%'}</strong>
            {ctx.tokens != null && <p>{ctx.tokens.toLocaleString(i18n.language)}{ctx.window ? ' / ' + ctx.window.toLocaleString(i18n.language) : ''} tokens</p>}
            <p>{t('controls.autoCompact')} {ctx.auto == null ? t('controls.autoCompactNative') : ctx.auto === 0 ? t('controls.autoCompactOff') : ctx.auto + '%'}</p>
            <small>{ctx.auto !== 0 && (ctx.auto || ctx.cap) ? t('remote.thresholdHint') : t('controls.autoCompactHint')}</small>
            <button className="rc-primary" disabled={disabled || !c.canCompact}
              onClick={() => void run({ action: 'compact' })}>{t('controls.compactNow')}</button>
            <label>{t('remote.cap')}
              <select disabled={disabled || !c.ready || ctx.auto === 0} value={ctx.cap ?? 0}
                onChange={e => void run({ action: 'cap', cap: Number(e.target.value) })}>
                {remoteCaps.map(n => <option key={n} value={n}>{n ? n / 1000 + 'k' : t('session.modelDefault')}</option>)}
              </select></label>
          </>}
          {!c.ready && <small>{t('controls.workingHint')}</small>}
          {c.models.length > 0 && <label>{t('controls.model')}
            <select value={c.model} disabled={disabled || !c.ready}
              onChange={e => void run({ action: 'model', model: e.target.value })}>
              {!c.models.some(m => m.id === c.model) && <option disabled value={c.model}>{c.model || t('session.modelDefault')}</option>}
              {c.models.map(m => <option key={m.id} value={m.id}>{m.name || t('session.modelDefault')}</option>)}
            </select></label>}
          {c.efforts.length > 0 && <label>{t('controls.effort')}
            <select value={c.effort} disabled={disabled || !c.ready}
              onChange={e => void run({ action: 'effort', effort: e.target.value })}>
              {c.efforts.map(v => <option key={v} value={v}>{v === 'auto' ? t('session.effortAuto') : v}</option>)}
            </select></label>}
        </>}
      </div>
    </dialog>}
  </>
}
