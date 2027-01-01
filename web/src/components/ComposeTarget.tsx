import { useTranslation } from 'react-i18next'
import { conversationTitle, useStore } from '../store'
import { ownTabName } from '../tabDirectory'
import type { SessionInfo } from '../types'
import { EngineIcon } from './EngineIcon'

/** O que o Enter faz com o texto: manda agora, põe na fila, entra no turno aberto ou roda na pasta. */
export type Arrival = 'send' | 'queue' | 'turn' | 'shell'
const NOTE = { queue: 'chat.toQueue', turn: 'chat.toTurn', shell: 'chat.toShell' } as const

/**
 * Quem recebe a próxima mensagem e como ela chega, na linha acima do campo. Fica
 * à vista com o campo cheio, quando o texto de exemplo já sumiu. Vale o nome que a
 * pessoa deu à aba; sem nome próprio, o do motor.
 */
export function ComposeTarget({ session, arrival }: { session: SessionInfo; arrival: Arrival }) {
  const { t } = useTranslation()
  const title = useStore(s => conversationTitle(s, session.localId))
  const engine = useStore(s => s.engines.find(e => e.id === session.engine))
  const tab = useStore(s => ownTabName(s.tabs[session.projectId], session))
  const label = engine?.label ?? session.engine
  return (
    <div className="compose-to" data-testid="compose-to" title={t('chat.toTitle', { name: title })}>
      {arrival !== 'shell' && <>
        <span className="compose-to__label">{t('chat.to')}</span>
        {engine && <EngineIcon icon={engine.icon} />}
        <strong>{tab || label}</strong>
      </>}
      {arrival !== 'send' && <span className={`compose-to__note compose-to__note--${arrival}`}>{t(NOTE[arrival])}</span>}
    </div>
  )
}
