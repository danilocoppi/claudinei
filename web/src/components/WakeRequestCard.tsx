import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { wakeRequest } from '../api'
import { lastUsedLabel } from '../lastUsed'
import { useChatKey } from '../tabScope'
import { useStore } from '../store'
import type { WakeCard } from '../types'

type Action = 'wake' | 'leave' | 'cancel'

/**
 * Os cartões "B está offline. Posso acordar?" do terminal da aba (projeto +
 * motor), logo acima do campo do chat: um por destino e motor solicitado.
 */
export function WakeRequestCards({ projectId, engine }: { projectId: number; engine: string }) {
  const key = useChatKey(projectId, engine)
  const cards = useStore((s) => s.terminalStates[key]?.wakeRequests)
  // A key leva quem pediu: ao trocar de aba, a escolha de motor não passa ao cartão de outro terminal.
  return <>{cards?.map((card) => <WakeRequestCard key={`${key}:${card.projectId}:${card.restricted ? card.requests[0]?.id : card.requestedTabId ?? card.requestedEngine ?? 'any'}`} from={{ projectId, engine }} card={card} />)}</>
}

/**
 * Um pedido deste terminal (`from`, o A) a um terminal offline (`card`, o B). Só
 * o clique acorda o B. O mesmo cartão aparece no chat e em "Precisa de mim".
 *
 * Ele some quando o servidor publica o estado sem ele (`terminal_state`), e não
 * pela resposta da chamada. Quem não tem acesso ao B vê o cartão sem os botões.
 * Nome e trecho vêm de agentes: saem sempre como texto puro.
 *
 * Estático de propósito: a interface precisa andar sem GPU (AGENTS.md).
 */
export function WakeRequestCard({ from, card, decide }: { from: { projectId: number; engine: string;tabId?:string }; card: WakeCard; decide?:import('../decisionFlow').Begin }) {
  const { t, i18n } = useTranslation()
  const blockedId = useId()
  const engines = useStore((s) => s.engines)
  const canAct = useStore((s) => s.projects.some((p) => p.id === card.projectId)) && !card.restricted
  // A escolha do operador vale enquanto o motor estiver na lista; sem ela, o sugerido.
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // O erro é dos pedidos em que aconteceu: com outros no cartão, ele sai.
  const [failure, setFailure] = useState<{ ids: string; message: string; raw: string } | null>(null)

  const labelOf = (id: string) => engines.find((e) => e.id === id)?.label ?? id
  const suggested = card.engines.find((e) => e.id === card.suggested)
  const chosen = card.engines.find((e) => e.id === picked) ?? suggested
  const blockedText = (blocked: 'interrupted' | 'usage_limit') =>
    t(blocked === 'usage_limit' ? 'wakeRequest.blockedLimit' : 'wakeRequest.blockedInterrupted')

  const ids = card.requests.map((r) => r.id)
  const project = card.requestedEngine ? `${card.projectName} · ${labelOf(card.requestedEngine)}` : card.projectName
  const title = card.restricted ? t('wakeRequest.restricted') : t('wakeRequest.title', { project })
  const otherRequests = chosen?.otherRequests ?? card.otherRequests
  // Na ordem em que o servidor entrega ao subir.
  const also = [
    ...(chosen?.operatorMessages ? [t('wakeRequest.alsoMessages', { count: chosen.operatorMessages })] : []),
    ...(chosen?.taskResults ? [t('wakeRequest.alsoResults', { count: chosen.taskResults })] : []),
    ...(otherRequests > 0 ? [t('wakeRequest.alsoRequests', { count: otherRequests })] : []),
    ...(chosen?.goal ? [t('wakeRequest.alsoGoal')] : []),
  ].join(', ')

  const callError = failure?.ids === ids.join(',') ? failure : null
  // A subida que falha na hora chega pela chamada e pelo cartão (que guarda o fim do texto): mostra uma vez só.
  const sameError = callError != null && card.error != null && callError.raw.trim().endsWith(card.error)

  const run = async (action: Action) => {
    if (!canAct || card.projectId == null) return
    const finish=decide?.(false)
    if (decide && !finish) return
    setBusy(true); setFailure(null)
    try {
      const response=await wakeRequest(from.projectId, from.engine, {
        projectId: card.projectId, action, ids, revision: card.revision, ...(action === 'wake' && chosen ? { engine: chosen.id } : {}),
      },...(from.tabId?[from.tabId] as const:[]))
      finish?.('ok' in response && response.ok || 'cancelled' in response && ids.every(id=>response.cancelled.includes(id)) ?
        action==='wake'?'confirmed':'dismissed':'elsewhere')
    } catch (err) {
      finish?.((err as {status?:number}).status?'failed':'uncertain')
      const e = err as Error & { serverError?: string }
      setFailure({ ids: ids.join(','), message: e.message, raw: e.serverError ?? e.message })
    } finally { setBusy(false) }
  }

  return (
    <div className="restart-notice wake-card" role="status" data-dock="☾" data-word={t('dashboard.wake')}>
      <div className="wake-card__title dock-title">{title}</div>
      {canAct && (!card.requestedEngine || !suggested) && <div className="wake-card__engine-line">
        {!suggested ? t('wakeRequest.noEngine')
          : suggested.id === from.engine ? t('wakeRequest.sourceEngine', { engine: labelOf(suggested.id) })
          : suggested.lastUsedAt
            ? t('wakeRequest.lastEngine', { engine: labelOf(suggested.id), when: lastUsedLabel(suggested.lastUsedAt, i18n.language) })
            : t('wakeRequest.neverUsed', { engine: labelOf(suggested.id) })}
      </div>}
      <ul className="wake-card__requests">
        {card.requests.map((r) => (
          <li key={r.id}>{t(r.kind === 'question' ? 'wakeRequest.question' : 'wakeRequest.task', { id: r.id, text: r.excerpt })}</li>
        ))}
      </ul>
      {canAct && also && <div className="wake-card__also">{t('wakeRequest.also', { list: also })}</div>}
      {canAct && chosen?.blocked && (
        <div id={blockedId} className="wake-card__blocked">{`${labelOf(chosen.id)}: ${blockedText(chosen.blocked)}`}</div>
      )}
      {canAct && card.error && (
        <div className="restart-notice__error">{t('wakeRequest.failed', { error: sameError ? callError.message : card.error })}</div>
      )}
      {canAct && callError && !sameError && <div className="restart-notice__error">{callError.message}</div>}
      {canAct && (
        <div className="wake-card__actions" role="group" aria-label={title}>
          <button type="button" disabled={busy || !chosen || chosen.blocked != null}
                  aria-describedby={chosen?.blocked ? blockedId : undefined}
                  onClick={() => void run('wake')}>{t('wakeRequest.wake')}</button>
          {card.engines.length > 1 && chosen && (
            <label className="wake-card__pick">
              <span>{t('wakeRequest.engine')}</span>
              <select value={chosen.id} disabled={busy}
                      onChange={(e) => { setPicked(e.target.value); setFailure(null) }}>
                {card.engines.map((e) => (
                  <option key={e.id} value={e.id}>
                    {[
                      labelOf(e.id),
                      e.lastUsedAt ? lastUsedLabel(e.lastUsedAt, i18n.language) : t('wakeRequest.noRecentUse'),
                      ...(e.blocked ? [blockedText(e.blocked)] : []),
                    ].join(' · ')}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="ghost" disabled={busy} title={t('wakeRequest.leaveHint')}
                  onClick={() => void run('leave')}>{t('wakeRequest.leave')}</button>
          <button type="button" className="ghost" disabled={busy}
                  onClick={() => void run('cancel')}>{t('wakeRequest.cancel')}</button>
        </div>
      )}
    </div>
  )
}
