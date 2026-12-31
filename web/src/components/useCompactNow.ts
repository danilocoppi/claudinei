import {sendTracked} from '../chat/restoreSend'
import { useContext } from 'react'
import { useStore } from '../store'
import { WsContext } from '../wsContext'
import type { SessionInfo } from '../types'

/**
 * "Compactar agora", compartilhado pelo ⚙ da sessão e pela faixa do alerta de
 * contexto: só com a sessão parada (no meio do turno o servidor recusa) e, no
 * Codex, só depois de a thread existir. Envia `/compact` como mensagem de chat.
 */
export function useCompactNow(session: SessionInfo): { canCompact: boolean; compactNow: () => void } {
  const ws = useContext(WsContext)
  const addLocalUserText = useStore((st) => st.addLocalUserText)
  const canCompact = ['idle', 'needs_attention'].includes(session.status) && (session.engine !== 'codex' || !!session.engineSessionId)
  const compactNow = () => {
    if (!canCompact) return
    const text = '/compact'
    sendTracked(ws,session.localId,text)
    addLocalUserText(session.localId, text)
  }
  return { canCompact, compactNow }
}
