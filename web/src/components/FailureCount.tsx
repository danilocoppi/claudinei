import { useTranslation } from 'react-i18next'
import { failuresIn } from '../chat/grouping'
import type { ChatItem } from '../types'

/** Quantas ferramentas falharam dentro de um grupo: recolhido, é o que ainda as denuncia. */
export function FailureCount({ items }: { items: ChatItem[] }) {
  const { t } = useTranslation()
  const count = failuresIn(items)
  return count > 0 ? <strong className="chat-activity__error">{t('chat.failures', { count })}</strong> : null
}
