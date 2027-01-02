import { useTranslation } from 'react-i18next'
import { groupSummary } from '../chat/grouping'
import { FailureCount } from './FailureCount'
import { foldId } from '../chat/folds'
import { memberFolds, memberKey, type StepRow } from '../chat/rows'
import { durationLabel } from '../chat/times'
import { chatFollow } from '../chat/listHandle'
import { useStore } from '../store'

/** O corpo é da lista virtual. Este botão permanece montado nos dois estados. */
export function StepHeader({ row, localId, release }: { row: StepRow; localId: string; release?: () => void }) {
  const { t } = useTranslation()
  const current = useStore(s => s.find?.localId === localId ? s.find.currentKey : null)
  const hit = current && row.items.some(x => x.item.key === current)
  const tools = row.items.flatMap(({ item }) => item.kind === 'tool_call' || item.kind === 'thinking' ? [item] : [])
  const toggle = () => {
    const { setFold } = useStore.getState()
    if (!row.open) {
      ;(release ?? chatFollow.release)()
      setFold(localId, foldId(memberKey(row.items[0]), 'steps'), true)
      return
    }
    // Um único aviso ao store, mesmo com centenas de cartões.
    useStore.setState(s => {
      const next = { ...s.folds[localId] }
      for (const m of row.items) for (const name of memberFolds) delete next[foldId(memberKey(m), name)]
      return { folds: { ...s.folds, [localId]: next } }
    })
  }
  return <div className={'chat-activity step-header' + (hit ? ' action-group--hit' : '')}>
    <button type="button" className="chat-activity__toggle" aria-expanded={row.open} onClick={toggle}>
      <span aria-hidden="true">{row.open ? '▾' : '▸'}</span>
      <strong>{t('chat.stepsGroup', { count: row.items.length })}{row.duration && ' · ' + durationLabel(row.duration)}</strong>
      <FailureCount items={tools} />
      {tools.length > 0 && <span className="action-group__summary">{groupSummary(tools)}</span>}
    </button>
  </div>
}
