import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useEngineFor, useStore } from '../store'
import type { SessionInfo } from '../types'
import { bannerStep, crossedStep, readDismissed, tokenLevel, writeDismissed } from '../contextAlert'
import { fmtK } from './ContextMeter'
import { useCompactNow } from './useCompactNow'

/**
 * Faixa do aviso de contexto, logo acima do campo: a conversa passou de uma
 * faixa em tokens e cada chamada do agente relê tudo isso. Aparece uma vez por
 * faixa cruzada (a primeira amarela, as seguintes vermelhas); "Dispensar" e
 * "Compactar agora" guardam aquela faixa como vista. Abaixo da primeira faixa
 * (compactou, conversa nova) o visto zera. Só avisa — nada compacta sozinho.
 * Estática de propósito (front sem GPU).
 */
export function ContextAlertBanner({ session }: { session: SessionInfo }) {
  const { t } = useTranslation()
  const engine = useEngineFor(session)
  const limits = useStore((s) => s.contextAlert)
  const limitsLoaded = useStore((s) => s.contextAlertLoaded)
  const { canCompact, compactNow } = useCompactNow(session)
  const [dismissed, setDismissed] = useState<number>(() => readDismissed(session.localId))
  useEffect(() => setDismissed(readDismissed(session.localId)), [session.localId])

  const current = crossedStep(session.contextTokens, limits.steps)
  // Zera o visto só com uma medição real abaixo da primeira faixa e com as faixas do
  // servidor: contexto desconhecido (processo reiniciado, compactando, sessão no
  // terminal) ou o padrão antes do GET não dizem que a conversa encolheu.
  const measured = typeof session.contextTokens === 'number'
  useEffect(() => {
    if (measured && limitsLoaded && current === 0 && dismissed !== 0) {
      writeDismissed(session.localId, 0)
      setDismissed(0)
    }
  }, [measured, limitsLoaded, current, dismissed, session.localId])

  if (engine?.contextManagement !== true || session.status === 'in_terminal') return null
  const step = bannerStep(current, dismissed)
  if (step === 0) return null

  const level = tokenLevel(session.contextTokens, limits)
  const markSeen = () => { writeDismissed(session.localId, step); setDismissed(step) }
  const limit = fmtK(step)
  return (
    <div className={`ctx-alert ctx-alert--${level}`} data-testid="ctx-alert" role="status" data-dock="⚠" data-word={t('controls.context')} data-note={limit}>
      <span aria-hidden="true">⚠</span>
      <span className="ctx-alert__text dock-title">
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
