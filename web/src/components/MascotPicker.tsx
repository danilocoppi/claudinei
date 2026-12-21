import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { families, type Family } from '../appearance'
import { AgentFace } from './AgentFace'

export function MascotPicker({ value, pick }: { value?: string; pick: (id?: string) => void }) {
  const { t } = useTranslation()
  const groups = Object.keys(families) as Family[]
  const [group, browse] = useState(
    () => groups.find((k) => k === value || families[k].some((v) => v === value)) ?? 'grove',
  )
  return (
    <section className="ap-field companions" aria-label={t('studio.companions')}>
      <span>{t('studio.companions')}</span>
      <div className="ap-pills">
        {groups.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={group === k}
            className={'ap-pill' + (group === k ? ' on' : '')}
            onClick={() => browse(k)}
          >
            {t(`studio.${k}`)}
          </button>
        ))}
      </div>
      <div className="companions__choices">
        {[undefined, ...families[group]].map((id) => (
          <button key={id ?? 'classic'} type="button" aria-pressed={value === id} onClick={() => pick(id)}>
            <AgentFace state="idle" mascot={id} size={38} />
            <strong>{t(`studio.${id ?? 'classic'}`)}</strong>
          </button>
        ))}
      </div>
      <button
        type="button"
        className="companions__mix"
        aria-pressed={value === group}
        onClick={() => pick(group)}
      >
        {t('studio.vary', { group: t(`studio.${group}`) })}
      </button>
      <p className="ap-hint">
        {t('studio.selected')} <strong>{t(`studio.${value ?? 'classic'}` as 'studio.classic')}</strong> ·{' '}
        {t('studio.varyHint')}
      </p>
    </section>
  )
}
