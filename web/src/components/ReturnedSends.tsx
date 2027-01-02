import {Evidence,evidence,joinEvidenceDrafts} from '../browser/Evidence'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { isCommand, removeReturn, useReturns, watchReturns } from '../chat/restoreSend'
import { useRefChips, expandRefs } from '../chat/refChips'
import { type Draft } from '../speech/dictation'

export function ReturnedSends({ localId, draft, uploading, restore, focus }: {
  localId: string
  draft: Draft
  uploading: boolean
  restore: (next: Draft) => void
  focus: () => void
}) {
  const { t } = useTranslation()
  const owner = useStore(s => s.authStatus === 'ready' ? s.me?.id : undefined)
  const rows = useReturns()
  const [error, setError] = useState<string>()
  useEffect(watchReturns, [])
  const items = rows.filter(r => r.owner === owner && r.localId === localId)
  if (!items.length) return null
  return <ul className="queue-panel returned-sends" aria-label={t('chat.returns.title')} aria-live="polite">
    {items.map(item => {
      const blocked = uploading || !!draft.text.trim() && (item.kind === 'command' || isCommand(item.draft.text) || isCommand(draft.text))
      const preview = expandRefs(item.refs, item.draft.text)
      const take = (put: boolean) => {
        if (put && blocked) return
        if (!removeReturn(item)) { setError(item.id); return }
        if (put) {
          restore(joinEvidenceDrafts(item.draft, draft))
          useRefChips.getState().restore(localId, item.refs)
        }
        focus()
      }
      return <li key={item.id}>
        <div className="returned-sends__detail">
          <strong>{t(item.reason === 'uncertain' ? 'chat.returns.uncertain' : 'chat.returns.unsent')}</strong>
          <div className="queue-panel__text" title={evidence(preview).plain}>{evidence(preview).plain}<Evidence text={preview}/></div>
          {item.volatile && <div>{t('chat.returns.temporary')}</div>}
          {blocked && <div id={'blocked-' + item.id}>{t(uploading ? 'chat.returns.uploading' : 'chat.returns.blocked')}</div>}
          {error === item.id && <div role="alert">{t('chat.returns.removeFailed')}</div>}
        </div>
        <div className="queue-panel__actions">
          <button type="button" disabled={blocked} aria-describedby={blocked ? 'blocked-' + item.id : undefined}
            onClick={() => take(true)}>{t('chat.returns.put')}</button>
          <button type="button" className="ghost" onClick={() => take(false)}>{t('chat.returns.discard')}</button>
        </div>
      </li>
    })}
  </ul>
}
