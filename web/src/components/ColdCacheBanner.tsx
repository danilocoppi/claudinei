import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import type { SessionInfo } from '../types'
import { coldTokens } from '../coldCache'
import { fmtK } from './ContextMeter'
import { useCompactNow } from './useCompactNow'

/** Tempo parado: "1 h 30 min", "2 h" ou, de um dia em diante, "3 dias". */
function tempoParado(t: TFunction, ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min >= 24 * 60) return t('chat.coldIdleDays', { count: Math.floor(min / (24 * 60)) })
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? t('chat.coldIdleHM', { h, m }) : t('chat.coldIdleH', { h })
}

/**
 * Faixa do aviso de cache frio, acima do campo: o Enviar foi segurado porque a
 * conversa ficou parada mais que a validade do cache, e a mensagem regravaria o
 * contexto inteiro. "Enviar assim" e "Compactar antes" contam como resposta (a
 * sessão volta a ser ativa agora e não pergunta de novo até esfriar outra vez);
 * "Cancelar" só fecha. O campo mantém texto e anexos — quem envia é o ChatInput.
 * Estática de propósito (front sem GPU).
 */
export function ColdCacheBanner({ session, idleMs, onSendAnyway, onCompacted, onClose }: {
  session: SessionInfo
  idleMs: number
  /** Envia o que foi segurado (o campo como está, ou a ação do menu); quem envia marca a sessão como ativa, se algo sair. */
  onSendAnyway: () => void
  /** O `/compact` saiu (Compactar antes), logo antes do `onClose`. */
  onCompacted?: () => void
  /** Fecha a faixa sem enviar (Cancelar, e depois do Compactar antes). */
  onClose: () => void
}) {
  const { t } = useTranslation()
  const markActive = useStore((s) => s.markActive)
  const { canCompact, compactNow } = useCompactNow(session)
  return (
    <div className="ctx-alert cold-alert" data-testid="cold-alert" role="alert">
      <span aria-hidden="true">⚠</span>
      <span className="ctx-alert__text">
        {t('chat.coldAlert', { time: tempoParado(t, idleMs), tokens: fmtK(coldTokens(session) ?? 0) })}
      </span>
      <span className="ctx-alert__actions">
        <button type="button" className="ghost" data-testid="cold-send"
                onClick={onSendAnyway}>
          {t('chat.coldSendAnyway')}
        </button>
        <button type="button" className="ghost" data-testid="cold-compact" disabled={!canCompact}
                onClick={() => { if (!canCompact) return; markActive(session.localId); compactNow(); onCompacted?.(); onClose() }}>
          {t('chat.coldCompactFirst')}
        </button>
        <button type="button" className="ghost" data-testid="cold-cancel" onClick={onClose}>
          {t('chat.coldCancel')}
        </button>
      </span>
    </div>
  )
}
