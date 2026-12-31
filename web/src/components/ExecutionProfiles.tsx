import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { suggestedEffort, effortsForModel, modelDisplayName } from '../../../shared/engine-options'
import { useStore } from '../store'
import type { EngineMeta } from '../types'
import '../studio.css'

const modes = { quick: 'low', development: 'medium', architecture: 'high', review: 'high', testing: 'low', autonomous: 'high' }
type Mode = keyof typeof modes
export function suggestedStage(prompt:string): Mode {
  const text=prompt.slice(0,1200).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  if (/\b(revis\w*|review\w*|audit\w*|verific\w*|check)\b/.test(text)) return 'review'
  if (/\b(test\w*|pytest|vitest|playwright|prueba\w*)\b/.test(text)) return 'testing'
  if (/\b(plan\w*|arquitet\w*|arquitect\w*|architect\w*|design|analis\w*|analiz\w*)\b/.test(text)) return 'architecture'
  if (/\b(resum\w*|traduz\w*|translate|summar\w*|explique|explain)\b/.test(text)) return 'quick'
  return 'development'
}
type Choice = { model: string; effort: string; contextCap?:number }
type Profiles = Partial<Record<Mode,Choice>>
function read(key: string): Profiles {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      return Object.fromEntries(Object.entries(saved as Profiles).filter(([, v]) =>
        typeof v?.model === 'string' && typeof v?.effort === 'string'))
    }
  } catch { /* opcional */ }
  return {}
}
export function ExecutionProfiles({ engine, model, busy, apply, prompt='' }: {
  prompt?: string
  engine: EngineMeta; model: string; busy: boolean; apply: (choice: Choice) => Promise<void>
}) {
  const { t } = useTranslation()
  const user = useStore(s => s.me?.id ?? 0)
  const key = 'claudinei.profiles.' + user + '.' + engine.id
  const [expanded, expand] = useState(false)
  const stage = suggestedStage(prompt)
  const [mode, select] = useState<Mode>(stage)
  const [saved, store] = useState(() => read(key))
  const [draft, change] = useState<Choice>()
  const [pending, sending] = useState(false)
  const [error, fail] = useState('')
  const options = (m: string) => [...new Set(['auto', ...effortsForModel(engine, m)])].filter(v => v !== 'ultracode')
  const suggest = (m: string) => options(m).includes(modes[mode]) ? modes[mode] : 'auto'
  const choice = draft ?? saved[mode] ?? { model, effort: suggest(model) }
  const unlisted = engine.id === 'codex' && (engine.catalogConfirmed === false || engine.allowUnlisted)
  const alternative = engine.models.includes(choice.model) && suggestedEffort(engine,choice.model,choice.effort)
  const valid = (engine.models.includes(choice.model) || unlisted) && options(choice.model).includes(choice.effort)
  return <details onToggle={e => expand(e.currentTarget.open)} className="studio" style={{padding:'6px 10px', maxWidth:320, width: expanded ? 'min(288px, 75vw)' : undefined}}>
    <summary>{t('studio.profiles')}</summary>
    {expanded && <div className="studio">
      <small>{engine.label} · {t('studio.profileHelp')}</small>
      {prompt.trim() && <button type="button" className="ghost" onClick={()=>{select(stage);change(undefined);fail('')}}>
        {t('studio.suggested')} · {t(`studio.${stage}`)} · {saved[stage]?.model || model || t('studio.default')}
      </button>}
      <select aria-label={t('studio.profiles')} value={mode} disabled={pending}
        onChange={e => { select(e.target.value as Mode); change(undefined); fail('') }}>
        {(Object.keys(modes) as Mode[]).map(m => <option key={m} value={m}>{t(`studio.${m}`)}{saved[m] && ' ✓'}</option>)}
      </select>
      <select aria-label={t('controls.model')} value={choice.model} disabled={pending}
        onChange={e => change({...choice,model:e.target.value})}>
        {!engine.models.includes(choice.model) && <option disabled value={choice.model}>{choice.model} · {t(engine.catalogConfirmed ? 'studio.notListed' : 'studio.unconfirmed')}</option>}
        {engine.models.map(m => <option key={m} value={m}>{m ? modelDisplayName(engine, m) : t('studio.default')}</option>)}
      </select>
      <select aria-label={t('controls.effort')} value={choice.effort} disabled={pending}
        onChange={e => change({...choice, effort:e.target.value})}>
        {!options(choice.model).includes(choice.effort) && <option disabled value={choice.effort}>{choice.effort} · {t('studio.notListed')}</option>}
        {options(choice.model).map(v => <option key={v}>{v}</option>)}
      </select>
      {engine.contextManagement && <label>{t('studio.cap')}
        <select disabled={pending} value={choice.contextCap??0} onChange={e=>change({...choice,contextCap:Number(e.target.value)})}>
          <option value={0}>{t('studio.inheritCap')}</option>
          {[32000,64000,128000,256000].map(n=><option key={n} value={n}>{n.toLocaleString()} tokens</option>)}
        </select>
        <small>{t('studio.capHint')}</small>
      </label>}
      <small>{model || t('studio.default')} → {choice.model || t('studio.default')} · {choice.effort}</small>
      {choice.model && engine.catalogConfirmed === false && engine.models.includes(choice.model) && <small>{t('studio.unconfirmed')}</small>}
      {!valid && <small>{t('studio.mismatch')}</small>}
      {alternative && <button type="button" disabled={busy || pending} onClick={async()=>{
        sending(true); fail('')
        try { await apply({...choice,effort:alternative}) } catch(e) { fail((e as Error).message) } finally { sending(false) }
      }}>{t('tabs.applyModel',{model:choice.model || t('studio.default'),effort:alternative})}</button>}
      <div className="studio-row">
        <button type="button" disabled={!valid || pending} className="ghost" onClick={() => {
          const updated = { ...saved, [mode]:choice }
          try { localStorage.setItem(key, JSON.stringify(updated)); store(updated); fail('') }
          catch (e) { fail((e as Error).message) }
        }}>{t('common.save')}</button>
        <button type="button" disabled={busy || pending || !valid} onClick={async () => {
          sending(true); fail('')
          try { await apply(choice) } catch (e) { fail((e as Error).message) } finally { sending(false) }
        }}>{t('studio.apply')}</button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>}
  </details>
}
