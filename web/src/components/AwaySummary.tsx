import { usePrivatePending } from '../privateState'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useAway, dismissAway, awayRows } from '../away'
import { progressKey, useStore } from '../store'

export function AwaySummary({ shortcut = false }: {shortcut?: boolean}) {
  const { t } = useTranslation()
  const state = useAway()
  const cards=usePrivatePending()
  const { sessions, projects, decisions, dashboard } = useStore(useShallow(s => ({
    sessions:s.sessions, projects:s.projects, decisions:s.decisions, dashboard:s.view === 'dashboard',
  })))
  if (!state.returned || (shortcut && dashboard)) return null
  const names = new Map(projects.map(p => [p.id,p.name]))
  const rows = awayRows(Object.values(sessions).filter(s => names.has(s.projectId)), state, s => {
    const d = decisions[progressKey(s.projectId,s.engine)]
    return (!!s.generation && cards[s.localId]===s.generation) || !!d?.waiting.some(w => !d.done.includes(w))
  })
  if (!rows.length) return null
  const title = t('studio.away')
  if (shortcut) return <button className="decision-shortcut" title={title} aria-label={title} onClick={useStore.getState().openDashboard}>
    <span>{title}</span><strong>↶</strong>
  </button>
  return <section className="studio studio-box" style={{marginBottom:18}}>
    <div className="studio-row">
      <b>{title}</b><small>{new Date(state.since).toLocaleString()}</small>
      <button className="ghost" style={{marginLeft:'auto'}} onClick={dismissAway}>{t('studio.seen')}</button>
    </div>
    {(['failed','pending','ended','working'] as const).map(status => {
      const list = rows.filter(r => r.status === status)
      return list.length ? <details key={status} open={status === 'failed'}>
        <summary>{t(`studio.${status}`)} · {list.length}</summary>
        {list.map(({session:s,summary}) => <button key={s.localId} type="button" className="ghost"
          style={{width:'100%', textAlign:'left', whiteSpace:'normal'}} onClick={() => useStore.getState().openSession(s.localId)}>
          {names.get(s.projectId)} · {s.engine} {summary && <small> · {summary}</small>}
        </button>)}
      </details> : null
    })}
  </section>
}
