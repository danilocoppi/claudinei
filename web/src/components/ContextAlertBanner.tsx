import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useEngineFor, useStore } from '../store'
import type { SessionInfo } from '../types'
import { bannerLevel, readDismissed, tokenLevel, writeDismissed, type AlertLevel } from '../contextAlert'
import { fmtK } from './ContextMeter'
import { useCompactNow } from './useCompactNow'

/**
 * Faixa do alerta de contexto, logo acima do campo: a conversa passou de um
 * limite em tokens e cada chamada do agente relê tudo isso. Aparece uma vez por
 * degrau (amarelo, depois vermelho); "Dispensar" e "Compactar agora" guardam o
 * degrau como visto. Abaixo do amarelo (compactou, conversa nova) o visto zera.
 * Só avisa — nada compacta sozinho. Estática de propósito (front sem GPU).
 */
export function ContextAlertBanner({ session }: { session: SessionInfo }) {
  const { t } = useTranslation()
  const engine = useEngineFor(session)
  const limits = useStore((s) => s.contextAlert)
  const limitsLoaded = useStore((s) => s.contextAlertLoaded)
  const { canCompact, compactNow } = useCompactNow(session)
  const [dismissed, setDismissed] = useState<AlertLevel>(() => readDismissed(session.localId))
  useEffect(() => setDismissed(readDismissed(session.localId)), [session.localId])

  const current = tokenLevel(session.contextTokens, limits)
  // Zera o visto só com uma medição real abaixo do amarelo e com os limites do
  // servidor: contexto desconhecido (processo reiniciado, compactando, sessão no
  // terminal) ou o padrão antes do GET não dizem que a conversa encolheu.
  const measured = typeof session.contextTokens === 'number'
  useEffect(() => {
    if (measured && limitsLoaded && current === 'none' && dismissed !== 'none') {
      writeDismissed(session.localId, 'none')
      setDismissed('none')
    }
  }, [measured, limitsLoaded, current, dismissed, session.localId])

  if (engine?.contextManagement !== true || session.status === 'in_terminal') return null
  const level = bannerLevel(current, dismissed)
  if (level === 'none') return null

  const markSeen = () => { writeDismissed(session.localId, level); setDismissed(level) }
  const limit = fmtK(level === 'danger' ? limits.danger : limits.warn)
  return (
    <div className={`ctx-alert ctx-alert--${level}`} data-testid="ctx-alert" role="status">
      <span aria-hidden="true">⚠</span>
      <span className="ctx-alert__text">
        <strong>{t('chat.ctxAlertTitle', { limit })}</strong> {t('chat.ctxAlertBody')}
      </span>
      <span className="ctx-alert__actions">
        <button type="button" className="ghost" data-testid="ctx-alert-compact" disabled={!canCompact}
                title={canCompact ? t('controls.compactHint') : t('controls.workingHint')}
                onClick={() => { if (!canCompact) return; compactNow(); markSeen() }}>
          {t('controls.compactNow')}
        </button>
        <button type="button" className="ghost" data-testid="ctx-alert-dismiss" onClick={markSeen}>
          {t('chat.ctxAlertDismiss')}
        </button>
      </span>
    </div>
  )
}
