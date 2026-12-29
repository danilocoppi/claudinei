import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useDialogKeys } from './undo/useDialogKeys'
import { useStore } from '../store'
import { listedOf } from '../terminalEngines'
import { displayStatusKey, isLive } from '../engineSession'
import { matchesSearch } from '../mentions'
import type { SessionInfo } from '../types'
import { EngineIcon } from './EngineIcon'

export type WaitingSubmission =
  | { kind: 'conditional'; conditions: string }
  | { kind: 'delegate'; targetId: number; targetEngine: string; note: string }

type Props = {
  projectId: number; engine: string; item: string; kind: WaitingSubmission['kind']
  pending: boolean; disabled: boolean; error: string | null
  onClose(): void
  onSubmit(data: WaitingSubmission): void
}

export function WaitingDialog(props: Props) {
  const { t } = useTranslation()
  const { item, kind, pending, onClose, error } = props
  const dialog = useRef<HTMLDivElement>(null)
  const onKeyDown = useDialogKeys(dialog, onClose)
  const title = t(kind === 'conditional' ? 'progress.conditionalLabel' : 'progress.delegateTitle')
  useEffect(() => { dialog.current?.querySelector<HTMLElement>('input,textarea')?.focus() }, [])
  return createPortal(
    <div className="waiting-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={title} className="waiting-dialog"
           tabIndex={-1} onKeyDown={onKeyDown} aria-busy={pending}>
        <h3>{title}</h3>
        <blockquote>{item}</blockquote>
        {error && <p className="waiting__error" role="alert">{error}</p>}
        {kind === 'conditional' ? <Conditions {...props} /> : <Delegate {...props} />}
      </div>
    </div>, document.body)
}

function Actions({ onClose, disabled, submit, label }: Pick<Props, 'onClose' | 'disabled'> & { submit(): void; label: string }) {
  const { t } = useTranslation()
  return <footer>
    <button type="button" className="ghost" onClick={onClose}>{t('common.cancel')}</button>
    <button type="button" disabled={disabled} onClick={submit}>{label}</button>
  </footer>
}

function Conditions({ onSubmit, onClose, disabled, pending }: Props) {
  const { t } = useTranslation()
  const [conditions, setConditions] = useState('')
  return <>
    <label>{t('progress.conditions')}
      <textarea rows={4} maxLength={3000} required disabled={pending} placeholder={t('progress.conditionHint')}
                value={conditions} onChange={e => setConditions(e.target.value)} />
    </label>
    <Actions onClose={onClose} disabled={disabled || !conditions.trim()} label={t('progress.approveConditional')}
             submit={() => onSubmit({ kind: 'conditional', conditions })} />
  </>
}

/** Cada opção fixa o par terminal + engine, inclusive com uma única sessão ativa. */
function Delegate({ projectId, engine, pending, disabled, onClose, onSubmit }: Props) {
  const { t } = useTranslation()
  const projects = useStore(s => s.projects)
  const engines = useStore(s => s.engines)
  const sessions = useStore(s => s.sessions)
  const [query, setQuery] = useState('')
  const [choice, setChoice] = useState('')
  const [note, setNote] = useState('')
  const options = useMemo(() => {
    const live = new Map<string, SessionInfo>()
    for (const session of Object.values(sessions)) {
      if (isLive(session)) live.set(session.projectId + ':' + session.engine, session)
    }
    return projects.flatMap(project => {
      const listed = listedOf(project)
      return engines.flatMap(meta => {
        const key = project.id + ':' + meta.id
        const session = live.get(key)
        if ((project.id === projectId && meta.id === engine) || session?.status === 'in_terminal') return []
        if (!session && (meta.available === false || !listed.includes(meta.id))) return []
        return [{ key, project, meta, session }]
      })
    }).sort((a, b) => Number(!!b.session) - Number(!!a.session))
  }, [projects, engines, sessions, projectId, engine])
  const rows = options.filter(({ project, meta }) =>
    matchesSearch(`${project.name} #${project.id} ${meta.label} ${meta.id}`, query))
  const chosen = rows.find(row => row.key === choice)

  return <>
    <input type="search" aria-label={t('progress.targetSearch')} placeholder={t('progress.targetSearch')}
           disabled={pending} value={query} onChange={e => { setChoice(''); setQuery(e.target.value) }} />
    <div className="waiting-targets" role="radiogroup" aria-label={t('progress.delegateTitle')}>
      {!rows.length && <small>{t('progress.targetEmpty')}</small>}
      {rows.map(({ key, project, meta, session }) =>
        <label key={key} className={choice === key ? 'selected' : undefined} title={project.path}>
          <input type="radio" name="waiting-destination" checked={choice === key} disabled={pending}
                 onChange={() => setChoice(key)} />
          <span>{project.name} <small>#{project.id}</small></span>
          <span><EngineIcon icon={meta.icon} /> {meta.label}</span>
          <small>{session ? t(`status.${displayStatusKey(session)}`, { defaultValue: session.status }) : t('chat.mentionOffline')}</small>
        </label>)}
    </div>
    {chosen && <div className="waiting-target" role="status">
      <strong>{chosen.project.name} #{chosen.project.id} · {chosen.meta.label}</strong>
      {!chosen.session && <small>{t('progress.targetOffline')}</small>}
    </div>}
    <label>{t('progress.targetNote')}
      <textarea rows={2} maxLength={3000} value={note} disabled={pending} onChange={e => setNote(e.target.value)} />
    </label>
    <small>{t('progress.targetHint')}</small>
    <Actions onClose={onClose} disabled={disabled || !chosen} label={t('progress.delegateSend')}
             submit={() => chosen && onSubmit({ kind: 'delegate', targetId: chosen.project.id, targetEngine: chosen.meta.id, note: note.trim() })} />
  </>
}
