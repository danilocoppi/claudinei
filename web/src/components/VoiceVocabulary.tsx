import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LOCALES } from '../i18n'
import { useStore } from '../store'
import type { VoicePrefs } from '../speech/preferences'
import {
  affectsConsent, proposeVocabularyMode, type VocabularyEntry as Entry,
} from '../../../shared/dictation-vocabulary'
import { effective, useVocabularyEditor } from './useVocabularyEditor'
import { languageName, VocabularyPreview } from './VocabularyPreview'
import './voice-vocabulary.css'

type Editor = ReturnType<typeof useVocabularyEditor>

function Rule({ entry, project }: { entry?: Entry; project?: string }) {
  const { t } = useTranslation()
  if (!entry) return <span>{t('vocabulary.missing')}</span>
  return <div className="vd-rule">
    <div><span>{entry.heard}</span> → <strong>{entry.preferred}</strong></div>
    <p>{entry.scope === 'project' ? project : t('vocabulary.personal')} · {languageName(entry.language, t('vocabulary.any'))}
      {' · '}{t(`vocabulary.${effective(entry).mode}`)} · {t(entry.enabled ? 'vocabulary.on' : 'vocabulary.off')}</p>
    {affectsConsent(entry.heard, entry.preferred) && <p>{t('vocabulary.consent')}</p>}
  </div>
}

function EditRule({ editor, project }: { editor: Editor; project?: string }) {
  const { t } = useTranslation()
  const { draft, plan, error, update, discard, saving, submit } = editor
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) box.current?.querySelector<HTMLInputElement>('[aria-invalid=true]')?.focus()
    else if (plan?.conflict) box.current?.querySelector<HTMLElement>('[role=group]')?.focus()
  }, [error, plan?.conflict, editor.book?.revision])
  if (!draft || !plan) return null
  const { entry, action } = draft
  const locked = affectsConsent(entry.heard, entry.preferred)
  const proposal = proposeVocabularyMode(entry.heard, entry.preferred)
  const field = (name: 'heard' | 'preferred') => {
    const bad = name === 'preferred' ? error === 'invalidPreferred' : !!error && error !== 'invalidPreferred'
    return <label>{t(`vocabulary.${name}`)}
      <input maxLength={80} value={entry[name]} autoFocus={name === 'heard'} disabled={saving}
        aria-invalid={bad} aria-describedby={bad ? id : undefined}
        placeholder={name === 'heard' ? 'api' : 'API'} onChange={e => update({ [name]: e.target.value })} />
    </label>
  }
  return <div ref={box} className="vd-edit">
    <p>{t('vocabulary.pending')}</p>
    {action === 'edit' ? <form onSubmit={e => { e.preventDefault(); if (!plan.conflict) void submit() }}>
      <div className="vd-fields">{field('heard')}{field('preferred')}</div>
      <div className="vd-fields">
        <label>{t('vocabulary.lang')}
          <select disabled={saving} value={entry.language ?? ''} onChange={e => update({ language: (e.target.value || undefined) as Entry['language'] })}>
            <option value="">{t('vocabulary.any')}</option>
            {LOCALES.map(l => <option key={l.code} value={l.code.slice(0, 2)}>{l.name}</option>)}
          </select>
        </label>
        <label>{t('vocabulary.mode')}
          <select disabled={locked || saving} value={effective(entry).mode} aria-describedby={id + '-why'}
            onChange={e => update({ mode: e.target.value as Entry['mode'] })}>
            <option value="apply">{t('vocabulary.apply')}</option>
            <option value="suggest">{t('vocabulary.suggest')}</option>
          </select>
        </label>
      </div>
      <p id={id + '-why'}>{locked ? t('vocabulary.consent') : entry.heard && entry.preferred &&
        t(proposal === 'apply' ? 'vocabulary.reasonApply' : 'vocabulary.reasonSuggest')}</p>
      {!plan.conflict && <button type="submit" disabled={saving}>{t(saving ? 'vocabulary.saving' : 'vocabulary.save')}</button>}
    </form> : !plan.conflict && <>
      <Rule entry={entry} project={project} />
      <button type="button" autoFocus disabled={saving} onClick={() => void submit()}>
        {t(saving ? 'vocabulary.saving' : action === 'remove' ? 'vocabulary.confirmRemove' : 'vocabulary.save')}
      </button>
    </>}
    {error && <p className="vd-error" id={id} role="alert">{t(`vocabulary.${error}`)}</p>}
    {plan.conflict && <div role="group" tabIndex={-1} aria-label={t('vocabulary.conflict')} className="vd-conflict">
      <strong>{t('vocabulary.conflict')}</strong>
      <p>{t(plan.disputed ? 'vocabulary.conflictHint' : 'vocabulary.elsewhere')}</p>
      <div className="vd-fields">
        <div><b>{t('vocabulary.myVersion')}</b><Rule entry={action === 'remove' ? undefined : entry} project={project} /></div>
        <div><b>{t('vocabulary.otherVersion')}</b><Rule entry={plan.current} project={project} /></div>
      </div>
      <div className="vd-line">
        <button type="button" disabled={saving || !!error} onClick={() => void submit()}>{t('vocabulary.useMine')}</button>
        <button type="button" className="ghost" disabled={saving} onClick={discard}>{t('vocabulary.useOther')}</button>
      </div>
    </div>}
    {!plan.conflict && <button type="button" className="ghost" disabled={saving} onClick={discard}>{t('vocabulary.discard')}</button>}
  </div>
}

const pageSize = 5
const lower = (value: string) => value.normalize('NFC').toLowerCase()

function Rules({ editor, project }: { editor: Editor; project?: string }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(0)
  const { entries } = editor.book!
  const search = lower(query.trim())
  const matches = entries.filter(e => (!search || lower(e.heard).includes(search) || lower(e.preferred).includes(search)) &&
    (filter === 'all' || filter === (e.enabled ? 'enabled' : 'disabled') || filter === effective(e).mode))
  const pages = Math.ceil(matches.length / pageSize)
  const current = Math.max(0, Math.min(page, pages - 1))
  const add = useRef<HTMLButtonElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const editing = !!editor.draft
  const wasEditing = useRef(editing)
  useEffect(() => {
    if (wasEditing.current && !editing) (add.current?.disabled ? searchField.current : add.current)?.focus()
    wasEditing.current = editing
  }, [editing])

  if (editing) return <EditRule editor={editor} project={project} />
  return <>
    <div className="vd-line">
      <button ref={add} type="button" disabled={entries.length >= 100} onClick={() => editor.edit()}>{t('vocabulary.add')}</button>
      <span>{entries.length} / 100</span>
      {editor.saved && <span role="status">{t('vocabulary.saved')}</span>}
    </div>
    {!entries.length ? <p>{t('vocabulary.empty')}</p> : <>
      {entries.length === 100 && <p>{t('vocabulary.limit')}</p>}
      <div className="vd-fields">
        <label>{t('vocabulary.search')}
          <input ref={searchField} type="search" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} />
        </label>
        <label>{t('vocabulary.filter')}
          <select value={filter} onChange={e => { setFilter(e.target.value); setPage(0) }}>
            {(['all', 'enabled', 'disabled', 'apply', 'suggest'] as const).map(f =>
              <option value={f} key={f}>{t(`vocabulary.${f}`)}</option>)}
          </select>
        </label>
      </div>
      {!matches.length && <p role="status">{t('vocabulary.none')}</p>}
      <ul>
        {matches.slice(current * pageSize, (current + 1) * pageSize).map(e => {
          const toggle = t(e.enabled ? 'vocabulary.disable' : 'vocabulary.enable')
          return <li key={JSON.stringify([e.heard, e.language])}>
            <Rule entry={e} project={project} />
            <div className="vd-line">
              <button type="button" className="ghost" aria-label={t('common.edit') + ' ' + e.heard} onClick={() => editor.edit(e)}>{t('common.edit')}</button>
              <button type="button" className="ghost" aria-label={toggle + ' ' + e.heard} onClick={() => editor.edit(e, 'toggle')}>{toggle}</button>
              <button type="button" className="ghost" aria-label={t('vocabulary.remove') + ' ' + e.heard} onClick={() => editor.edit(e, 'remove')}>{t('vocabulary.remove')}</button>
            </div>
          </li>
        })}
      </ul>
      {pages > 1 && <div className="vd-line">
        <button type="button" className="ghost" disabled={!current} aria-label={t('vocabulary.prev')} onClick={() => setPage(current - 1)}>←</button>
        <span aria-live="polite">{current + 1} / {pages}</span>
        <button type="button" className="ghost" disabled={current + 1 === pages} aria-label={t('vocabulary.next')} onClick={() => setPage(current + 1)}>→</button>
      </div>}
    </>}
  </>
}

function Dictionary({ userId, projectId, project, language }: {
  userId: number; projectId: number | null; project?: string; language: VoicePrefs['language']
}) {
  const { t } = useTranslation()
  const editor = useVocabularyEditor(userId, projectId)
  const { book, scope, combined, warning } = editor
  return <section className="voice-dictionary" aria-label={t('vocabulary.title')}>
    <h3>{t('vocabulary.title')}</h3>
    <p>{t('vocabulary.hint')}</p>
    <div className="vd-line" role="group" aria-label={t('vocabulary.where')}>
      {(['personal', 'project'] as const).map(s => (s === 'personal' || project) &&
        <button className="ghost" type="button" key={s} disabled={!!editor.draft} aria-pressed={scope === s}
          onClick={() => editor.select(s)}>{s === 'personal' ? t('vocabulary.personal') : project}</button>)}
    </div>
    <p>{scope === 'personal' ? t('vocabulary.personalHint') : t('vocabulary.projectHint', { name: project })}
      {!project && ' ' + t('vocabulary.noProject')}</p>
    {warning ? <div role="status" className="vd-error">
      <p>{t(`vocabulary.${warning}`)}</p>
      <button type="button" className="ghost" onClick={editor.retry}>{t('vocabulary.retry')}</button>
    </div> : book && combined ? <>
      <Rules key={scope} editor={editor} project={project} />
      <VocabularyPreview entries={combined.entries} project={project} initial={language} />
    </> : <p role="status">{t('vocabulary.loading')}</p>}
  </section>
}

export function VoiceVocabulary({ language }: { language: VoicePrefs['language'] }) {
  const userId = useStore(s => s.me?.id ?? 0)
  const project = useStore(s => {
    const id = s.activeLocalId && s.sessions[s.activeLocalId]?.projectId
    return s.projects.find(p => p.id === id)
  })
  const projectId = project?.id ?? null
  return <Dictionary key={JSON.stringify([userId, projectId])} userId={userId}
    projectId={projectId} project={project?.name} language={language} />
}
