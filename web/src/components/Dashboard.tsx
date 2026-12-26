import { useState } from 'react'
import { ConversationTree } from './ConversationTree'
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
  const [tree,show]=useState(false)
  const sessionOf = (projectId: number) => primarySessionOf(projectId, sessions)

  return (
    <div className="project-home" data-large-grid={projects.length >= 50 ? '' : undefined}>
      <Decisions />
      <AwaySummary />
      <div className="studio-row" style={{justifyContent:'space-between', marginBottom: 16}}>
        <h2 style={{ margin: 0 }}>{t(tree?'studio.tree':'dashboard.projects')}</h2>
        <button className="ghost" aria-pressed={tree} onClick={()=>show(!tree)}>{tree?t('dashboard.projects'):t('studio.tree')}</button>
      </div>
      {tree?<ConversationTree/>:<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))', gap: 16 }}>
        {projects.map((p) => {
          const session = sessionOf(p.id)
          return <ProjectCard key={p.id} project={p} session={session} unread={session ? (unread[session.localId] ?? 0) : 0} />
        })}
      </div>}
      {projects.length === 0 && <p style={{ color: 'var(--text-dim)' }}>{t('dashboard.empty')}</p>}
      <Diagnostics />
    </div>
  )
}
