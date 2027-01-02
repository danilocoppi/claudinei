import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ConversationTree } from './ConversationTree'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { liveSessionsOf, primarySessionOf, unreadOf } from '../engineSession'
import { usePlace } from '../decisionFlow'
import type { SessionInfo } from '../types'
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
  const byProject = useMemo(() => {
    const map: Record<number, Record<string, SessionInfo>> = {}
    for (const s of Object.values(sessions)) (map[s.projectId] ??= {})[s.localId] = s
    return map
  }, [sessions])

  // Ir a uma conversa e voltar devolve o painel no mesmo ponto.
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current!
    el.scrollTop = usePlace.getState().scroll
    return () => usePlace.setState({ scroll: el.scrollTop })
  }, [])

  return (
    <div className="project-home" ref={box} data-large-grid={projects.length >= 50 ? '' : undefined}>
      <Decisions />
      <AwaySummary />
      <div className="studio-row project-home__head">
        <h2>{t(tree?'studio.tree':'dashboard.projects')}</h2>
        <button className="ghost" aria-pressed={tree} onClick={()=>show(!tree)}>{tree?t('dashboard.projects'):t('studio.tree')}</button>
      </div>
      {tree?<ConversationTree/>:<div className="project-home__grid">
        {projects.map((p) => {
          const own = byProject[p.id] ?? {}
          return <ProjectCard key={p.id} project={p} session={primarySessionOf(p.id, own)} live={liveSessionsOf(p.id, own)} unread={unreadOf(p.id, own, unread)} />
        })}
      </div>}
      {projects.length === 0 && <p style={{ color: 'var(--text-dim)' }}>{t('dashboard.empty')}</p>}
      <Diagnostics />
    </div>
  )
}
