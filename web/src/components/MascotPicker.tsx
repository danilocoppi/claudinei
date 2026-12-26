import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { families, type Family } from '../appearance'
import { AgentFace, type FaceState } from './AgentFace'

const samples = ['palette', 'idle', 'working', 'attention', 'waiting', 'uploading', 'sleeping', 'terminal', 'compacting'] as const
type Sample = FaceState | 'palette'

export function MascotPicker({ value, pick }: { value?: string; pick: (id?: string) => void }) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState<Sample>('palette')
  const groups = Object.keys(families) as Family[]
  const [group, browse] = useState(
    () => groups.find((k) => k === value || families[k].some((v) => v === value)) ?? 'shapes',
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
      <label className="companions__preview">
        {t('studio.previewState')}
        <select value={preview} onChange={e => setPreview(e.target.value as Sample)}>
          {samples.map(state => (
            <option key={state} value={state}>{t(`studio.samples.${state}`)}</option>
          ))}
        </select>
      </label>
      <div className="companions__choices" data-preview={preview}>
        {[undefined, ...families[group]].map((id, index) => (
          <button key={id ?? 'classic'} type="button" aria-pressed={value === id} onClick={() => pick(id)}>
            <AgentFace state={preview === 'palette' ? 'idle' : preview} projectId={index} mascot={id} size={42} />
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
        {t('studio.varyHint')} {group === 'shapes' && t('studio.colorHint')}
      </p>
    </section>
  )
}
