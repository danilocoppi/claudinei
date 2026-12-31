import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { timeLabel } from '../chat/times'

/** A espera acompanha a sessão de destino, inclusive no instantâneo da reconexão. */
export function CodexWaitNotice({ projectId, tabId, engine }: {
  projectId: number; tabId?: string | null; engine?: string | null
}) {
  const { t, i18n } = useTranslation()
  const wait = useStore(s => {
    if (engine && engine !== 'codex') return
    const live = Object.values(s.sessions).filter(item => item.projectId === projectId &&
      (tabId ? item.tabId === tabId : !item.extraTab) &&
      ['starting','working','idle','needs_attention'].includes(item.status))
    if (!engine && !tabId && live.length !== 1) return
    return live.find(item => item.engine === 'codex')?.codexWait
  })
  if (!wait) return null
  return <small role="status">{t(wait.reason === 'offline' ? 'usage.codexOffline' : 'usage.codexRetry',
    { time: timeLabel(wait.until, i18n.language) })}</small>
}
