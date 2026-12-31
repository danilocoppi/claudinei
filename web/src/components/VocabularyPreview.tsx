import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { LOCALES } from '../i18n'
import { previewDictation, type VocabularyEntry as Entry } from '../../../shared/dictation-vocabulary'
import { effective } from './useVocabularyEditor'

export function languageName(language: Entry['language'], any: string) {
  return LOCALES.find(l => l.code.slice(0, 2) === language)?.name ?? any
}

const example: Entry = { scope: 'personal', heard: 'api', preferred: 'API', mode: 'apply', enabled: true }

export function VocabularyPreview({ entries, project, initial }: {
  entries: Entry[]
  project?: string
  initial: 'auto' | NonNullable<Entry['language']>
}) {
  const { t, i18n } = useTranslation()
  const [language, setLanguage] = useState(initial === 'auto' ? i18n.language.slice(0, 2) as typeof initial : initial)
  const [input, setInput] = useState('')
  const [demo, setDemo] = useState(false)
  const showExample = (text: string) => { setInput(text); setDemo(true) }
  const temporary = demo && !entries.some(e => e.enabled && (!e.language || e.language === language) && e.heard.toLowerCase() === 'api')
  const { text, spans } = useMemo(() => previewDictation(input, temporary ? [...entries, example] : entries, language),
    [input, entries, temporary, language])
  const parts: ReactNode[] = []
  let pos = 0
  for (const span of spans) {
    parts.push(text.slice(pos, span.start))
    parts.push(<mark key={span.start} data-kind={span.kind}>{text.slice(span.start, span.end)}</mark>)
    pos = span.end
  }
  parts.push(text.slice(pos))

  return <section className="vd-preview" aria-label={t('vocabulary.test')}>
    <h4>{t('vocabulary.test')}</h4>
    <p>{t('vocabulary.testHint')}</p>
    <div className="vd-line">
      <button type="button" className="ghost" onClick={() => showExample(t('vocabulary.proseText'))}>{t('vocabulary.prose')}</button>
      <button type="button" className="ghost" onClick={() => showExample('npm run api')}>{t('vocabulary.command')}</button>
    </div>
    <div className="vd-fields">
      <label>{t('vocabulary.sentence')}
        <textarea rows={2} maxLength={4000} value={input} onChange={e => { setDemo(false); setInput(e.target.value) }} />
      </label>
      <label>{t('vocabulary.testLang')}
        <select value={language} onChange={e => setLanguage(e.target.value as typeof language)}>
          {LOCALES.map(l => <option key={l.code} value={l.code.slice(0, 2)}>{l.name}</option>)}
          <option value="auto">{t('voice.auto')}</option>
        </select>
      </label>
    </div>
    <div aria-label={t('vocabulary.result')} role="status" aria-live="polite" aria-atomic="true">
      {input && <>
        {temporary && <p>{t('vocabulary.demo')}</p>}
        <div className="vd-output">{parts}</div>
        {!spans.length && <p>{t('vocabulary.unchanged')}</p>}
        {spans.map(({ kind, start, end, rule }) => <p key={start} className="vd-explanation" data-kind={kind}>
          {rule ? <>
            <strong>{kind === 'apply' ? t('vocabulary.applied') : effective(rule).mode === 'apply'
              ? t('vocabulary.uncertain') : t('vocabulary.suggest')}</strong>
            {' · '}{rule.heard} → {rule.preferred}
            {rule !== example && <> · {rule.scope === 'project' ? project : t('vocabulary.personal')} · {languageName(rule.language, t('vocabulary.any'))}</>}
          </> : <><strong>{t('vocabulary.protected')}</strong> · {text.slice(start, end)}</>}
        </p>)}
      </>}
    </div>
  </section>
}
