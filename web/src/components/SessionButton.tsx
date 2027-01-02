import { forwardRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ControlsProps } from './SessionControls'
import type { SessionInfo, PermissionMode } from '../types'
import { MODE_COLOR } from '../permissionLabels'
import { deferred } from '../deferred'
import { claudeModelName } from '../claudeModel'

const Controls = deferred(() => import('./SessionControls').then(m => m.SessionControls))

// Só o acionador participa da abertura. Depois do primeiro clique a sessão
// conserva o painel e seu estado, inclusive ao fechar e abrir de novo.
export function SessionButton(props: ControlsProps) {
  const [initial, show] = useState<{ bottom: number; right: number }>()
  if (initial) return <Controls {...props} initial={initial} closeLoad={() => show(undefined)} />
  return <ControlsTrigger session={props.session} toggle={show} />
}

type TriggerProps = {
  session: SessionInfo
  toggle: (pos: { bottom: number; right: number }) => void
  flash?: boolean
}

export const ControlsTrigger = forwardRef<HTMLButtonElement, TriggerProps>(function ControlsTrigger({session, toggle, flash}, ref) {
  const { t } = useTranslation()
  const title = t('controls.title') + (session.answeredModel ? ` · ${t('controls.modelAnswered', { real: claudeModelName(session.answeredModel) })}` : '')
  return <button ref={ref} data-testid="session-controls-pill" className="input-action sess-pill"
    title={session.status === 'working' ? title + ' — ' + t('controls.workingHint') : title}
    onClick={e => {
      const r = e.currentTarget.getBoundingClientRect()
      toggle({ bottom: window.innerHeight - r.top + 8, right: window.innerWidth - r.right })
    }}>
    {session.resting && <span aria-label={t('studio.resting')} title={t('studio.resting')}>☾</span>}
    <span className="sess-pill__gear" style={{ ['--mode' as string]: MODE_COLOR[(session.permissionMode ?? 'bypassPermissions') as PermissionMode] }}>⚙</span>
    {session.modelDiffers && <span aria-hidden="true" data-testid="model-differs-mark">⚠</span>}
    {flash && <span className="sess-pill__flash">✓</span>}
  </button>
})
