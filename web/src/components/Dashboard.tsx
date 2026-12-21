import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { primarySessionOf } from '../engineSession'
import { ProjectCard } from './ProjectCard'
import { AwaySummary } from './AwaySummary'
import { Diagnostics } from './Diagnostics'
import { Decisions } from './Decisions'

export function Dashboard() {
  const { t } = useTranslation()
  const { projects, sessions, unread } = useStore(useShallow((s) => ({ projects: s.projects, sessions: s.sessions, unread: s.unread })))

  // Mesma regra da sidebar: a sessão de maior prioridade de status representa o
  // projeto (1 Claude idle + 1 Codex working → o card mostra working).
  const sessionOf = (projectId: number) => primarySessionOf(projectId, sessions)

  return (
    <div style={{ padding: 24, overflowY: 'auto' }}>
      <Decisions />
      <AwaySummary />
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>{t('dashboard.projects')}</h2>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))', gap: 16 }}>
        {projects.map((p) => {
          const session = sessionOf(p.id)
          return <ProjectCard key={p.id} project={p} session={session} unread={session ? (unread[session.localId] ?? 0) : 0} />
        })}
      </div>
      {projects.length === 0 && <p style={{ color: 'var(--text-dim)' }}>{t('dashboard.empty')}</p>}
      <Diagnostics />
    </div>
  )
}
