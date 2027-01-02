import { useTranslation } from 'react-i18next'
import { claudeModelName } from '../claudeModel'
import type { SessionInfo } from '../types'

/** O nome da escolha do operador, para frases. Vazio = o padrão da CLI. */
export function useChosenModel(session: SessionInfo): string {
  const { t } = useTranslation()
  const model = session.model ?? ''
  return model === '' ? t('session.modelDefault')
    : /^[a-z]+$/.test(model) ? model[0].toUpperCase() + model.slice(1) : claudeModelName(model)
}

/**
 * Quem respondeu não é o modelo escolhido (a CLI trocou sozinha, ou um `/model` no chat).
 * Não dá para dispensar: some quando a resposta voltar a vir do modelo certo. Estático, sem GPU.
 */
export function ModelNotice({ session }: { session: SessionInfo }) {
  const { t } = useTranslation()
  const chosen = useChosenModel(session)
  if (!session.modelDiffers || !session.answeredModel) return null
  const real = claudeModelName(session.answeredModel)
  return <div className="notice-warn" role="status" data-testid="model-notice" data-dock="⚠" data-word={t('controls.model')} data-note={real}>
    <span aria-hidden="true">⚠</span>
    <span className="dock-title">{t('controls.modelDiffers', { chosen, real })}</span>
  </div>
}
