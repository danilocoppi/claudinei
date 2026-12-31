import { ReviewedTextarea } from './ReviewedField'
import { AcceptedDecisions } from './AcceptedDecisions'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { req } from '../api'

import { useStore } from '../store'
const key = (id: string) => 'claudinei.pin.' + (useStore.getState().me?.id ?? 0) + '.' + id
export function readPin(id: string) {
  try {
    return sessionStorage.getItem(key(id)) ?? ''
  } catch {
    return ''
  }
}

export function ContextTools({
  localId,
  projectId,
  text,
  append,
}: {
  localId: string
  projectId: number
  text: string
  append: (value: string) => void
}) {
  const { t } = useTranslation()
  const [pin, change] = useState(() => readPin(localId))
  const [failed, fail] = useState(false)
  const [expanded, show] = useState(false)
  return (
    <details className="studio context-tools" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        {t('studio.contextTools')}
        {pin && ' •'}
      </summary>
      {expanded && (
        <div className="studio studio-box">
          <ContextMap localId={localId} projectId={projectId} query={pin + ' ' + text} append={append} />
          <AcceptedDecisions key={projectId} projectId={projectId} append={append} />
          <label>
            {t('studio.pin')}
            <ReviewedTextarea pasteField="dossier" reviewKey={localId}
              maxLength={1600}
              value={pin}
              onChange={(e) => {
                const v = e.target.value
                change(v)
                try {
                  sessionStorage.setItem(key(localId), v)
                  fail(false)
                } catch {
                  fail(true)
                }
              }}
            />
          </label>
          {failed && <small role="alert">{t('studio.pinError')}</small>}
          <button className="ghost" type="button" onClick={() => append(t('studio.criterion') + ' ')}>
            {t('studio.criterion')}
          </button>
          {pin && (
            <button type="button" className="ghost" onClick={() => append(pin)}>
              {t('studio.addDraft')}
            </button>
          )}
        </div>
      )}
    </details>
  )
}

type Match = { lines?: number[]; covered?: boolean; path: string; symbols: string[]; changed: boolean }
export function ContextMap({
  localId,
  projectId,
  query,
  append,
}: {
  projectId: number
  query: string
  localId?: string
  append: (text: string) => void
}) {
  const { t } = useTranslation()
  const [results, set] = useState<Match[]>()
  const [busy, loading] = useState(false)
  const [error, fail] = useState(false)
  const scan = async () => {
    if (results || error) {
      set(undefined)
      fail(false)
      return
    }
    loading(true)
    try {
      set(
        await req<Match[]>('/api/projects/' + projectId + '/context-map', {
          method: 'POST',
          body: JSON.stringify({ localId, query: query.slice(0, 4000) }),
        }),
      )
    } catch {
      fail(true)
    } finally {
      loading(false)
    }
  }
  return (
    <div className="studio">
      <button type="button" className="ghost" disabled={busy} onClick={scan} aria-expanded={!!results || error}>
        {busy ? t('common.loading') : t('studio.map')}
      </button>
      {error && <small role="alert">{t('studio.mapError')}</small>}
      {results && (
        <>
          <small>{results.length ? t('studio.mapHint') : t('studio.noMatch')}</small>
          {results.map((r) => {
            const value =
              JSON.stringify('./' + r.path) +
              (r.symbols.length
                ? ' · ' + r.symbols.map((name, i) => name + (r.lines?.[i] ? ' L' + r.lines[i] : '')).join(', ')
                : '')
            return (
              <button
                type="button"
                className="ghost context-match"
                key={r.path}
                onClick={() => {
                  append(value)
                  set(undefined)
                }}
              >
                + {value}{' '}
                <small>
                  {r.covered && t('studio.readEarlier') + ' · '}
                  {r.changed && t('studio.changedFile') + ' · '}≈ {Math.ceil(value.length / 4)} tokens
                </small>
              </button>
            )
          })}
        </>
      )}
    </div>
  )
}
