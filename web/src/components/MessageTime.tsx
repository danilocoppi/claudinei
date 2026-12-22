import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { dayLabel, durationLabel, fullLabel, timeLabel } from '../chat/times'

/**
 * A hora da mensagem, com a duração do turno ao lado quando há. A data completa
 * aparece ao passar o mouse e, no toque, ao clicar. Sem hora conhecida, nada.
 */
export function MessageTime({ at, took }: { at?: number; took?: number }) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  if (at === undefined) return null
  const full = fullLabel(at, i18n.language)
  const duration = took === undefined ? null : t('chat.took', { duration: durationLabel(took) })
  return (
    <button type="button" className="msg-time" title={full} aria-label={duration ? `${full}, ${duration}` : full} onClick={() => setOpen(!open)}>
      {open ? full : timeLabel(at, i18n.language)}{duration && ` · ${duration}`}
    </button>
  )
}

/**
 * A linha da troca de dia. Sem relógio próprio: "Hoje" é o dia de quando a
 * conversa foi desenhada. Não memoizar: depois da meia-noite, a primeira
 * mensagem nova redesenha a lista e a linha de ontem deixa de dizer "Hoje".
 */
export function DayLine({ at }: { at: number }) {
  const { t, i18n } = useTranslation()
  return <div className="chat-day">{dayLabel(at, i18n.language, Date.now(), t)}</div>
}
