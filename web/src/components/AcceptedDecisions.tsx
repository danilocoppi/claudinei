import { ReviewedInput } from './ReviewedField'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { req } from '../api'

type Decision = {
  id: number
  version: number
  date: string
  engine: string
  files: string[]
  criterion: string
  evidence: string
}

export function AcceptedDecisions({ projectId, append }: { projectId: number; append: (value: string) => void }) {
  const { t } = useTranslation()
  const [generation, close] = useState(0)
  const [q, query] = useState('')
  const [days, period] = useState('90')
  const [rows, show] = useState<Decision[]>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState(false)
  const search = async (remove?: Decision) => {
    setBusy(true)
    fail(false)
    show(undefined)
    try {
      if (remove)
        await req('/api/deliveries/' + remove.id + '/decision', {
          method: 'DELETE',
          body: JSON.stringify({ version: remove.version }),
        })
      show(await req<Decision[]>('/api/projects/' + projectId + '/decisions?' + new URLSearchParams({ q, days })))
    } catch {
      fail(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details onToggle={e => { if (!e.currentTarget.open) close(n => n + 1) }}>
      <summary>{t('studio.decisions')}</summary>
      <div className="studio-box">
        <ReviewedInput pasteField="decisions" reviewKey={[projectId, generation].join(':')}
          disabled={busy}
          value={q}
          maxLength={120}
          aria-label={t('studio.decisionQuery')}
          placeholder={t('studio.decisionQuery')}
          onChange={(e) => {
            query(e.target.value)
            show(undefined)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.stopPropagation()
              void search()
            }
          }}
        />
        <select
          disabled={busy}
          value={days}
          aria-label={t('studio.decisionAll')}
          onChange={(e) => {
            period(e.target.value)
            show(undefined)
          }}
        >
          {['30', '90', '365', 'all'].map((n) => (
            <option key={n} value={n}>
              {n === 'all' ? t('studio.decisionAll') : t('studio.decisionDays', { n })}
            </option>
          ))}
        </select>
        <button type="button" className="ghost" disabled={busy} onClick={() => void search()}>
          {busy ? t('common.loading') : t('studio.decisionFind')}
        </button>
        {error && <small role="alert">{t('studio.decisionError')}</small>}
        {rows?.length === 0 && <small>{t('studio.noMatch')}</small>}
        {rows?.map((r) => {
          const title = '#' + r.id + ' · ' + r.engine + ' · ' + r.date + ' UTC'
          const content = [r.criterion, r.evidence, r.files.join(', ')].filter(Boolean).join('\n')
          return (
            <div key={r.id} style={{ overflowWrap: 'anywhere' }}>
              <small>{title}</small>
              <div style={{ whiteSpace: 'pre-wrap' }}>{content}</div>
              <button
                type="button"
                className="ghost"
                onClick={() => append(t('studio.decisionRef') + ' ' + title + '\n' + content)}
              >
                {t('studio.addDraft')}
              </button>
              <button type="button" className="ghost" onClick={() => void search(r)}>
                {t('studio.forgetDecision')}
              </button>
            </div>
          )
        })}
      </div>
    </details>
  )
}
