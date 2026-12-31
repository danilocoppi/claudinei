import {sameAccess} from '../sameAccess'
import { siblingName } from '../../../shared/terminal-tabs'
import { useResumeModel } from './ResumeModel'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project, SessionInfo } from '../types'
import { useStore } from '../store'
import { displayStatusKey, dotClassOf, startOrReviveEngine } from '../engineSession'
import { StartSessionModal } from './StartSessionModal'
import { DeleteProjectDialog } from './DeleteProjectDialog'
import { EnginePickerMenu } from './EnginePickerMenu'
import { Worktree } from './Worktree'
import { Icon } from './Icon'
import { listedOf, pickableEngines } from '../terminalEngines'

export function ProjectCard({ project, session, unread }: {
  project: Project
  session?: SessionInfo
  unread: number
}) {
  const { t } = useTranslation()
  const openSession = useStore((s) => s.openSession)
  const sibling=useStore(s=>siblingName(s.tabs[project.id],session?.engine,session?.tabId))
  const engines = useStore((s) => s.engines)
  const [showStart, setShowStart] = useState(false)
  const [showDelete, setShowDelete] = useState(false)
  const resumeModel=useResumeModel()
  const [reviveMenu, setReviveMenu] = useState<{ x: number; y: number } | null>(null)

  const canOpen = session && session.status !== 'stopped'

  return (
    <div className="card" style={{ borderLeft: `4px solid ${project.color}` }}
         onClick={() => canOpen && openSession(session.localId)}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon value={project.icon} size={22} />
        <strong style={{ flex: 1 }}>{project.name}</strong>
        {unread > 0 && <span className="badge">{unread}</span>}
        <button
          className="ghost"
          title={t('projectCard.deleteTitle')}
          onClick={(e) => { e.stopPropagation(); setShowDelete(true) }}
        >
          🗑
        </button>
      </div>
      <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-dim)' }}>
        {session ? (
          <>
            <span className={dotClassOf(session)} />
            <span>{sibling && sibling+" · "}{t(`status.${displayStatusKey(session)}` as 'status.in_terminal')}</span>
            {(session.status === 'dead' || session.status === 'stopped') && (
              <button className="ghost" onClick={(e) => {
                e.stopPropagation()
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setReviveMenu({ x: r.left, y: r.bottom + 4 })
              }}>
                {t('projectCard.revive')}
              </button>
            )}
          </>
        ) : (
          <button onClick={(e) => { e.stopPropagation(); setShowStart(true) }}>{t('projectCard.startSession')}</button>
        )}
      </div>
      {session?.status === 'dead' && session.detail && (
        <div style={{ marginTop: 6, fontSize: 12, color: 'var(--err)' }}>
          {session.detail.slice(0, 140)}
        </div>
      )}
      <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-dim)' }}>{project.path}</div>
      <Worktree project={project} />
      {showStart && <StartSessionModal project={project} onClose={() => setShowStart(false)} />}
      {resumeModel.dialog}
      {reviveMenu && session && (
        <EnginePickerMenu session={session}
          engines={pickableEngines(engines, listedOf(project))}
          x={reviveMenu.x}
          y={reviveMenu.y}
          onClose={() => setReviveMenu(null)}
          onPick={(engineId) => {
            setReviveMenu(null)
            const before=useStore.getState()
            const here=()=>before.activeLocalId===useStore.getState().activeLocalId && before.view===useStore.getState().view && sameAccess(before.me,useStore.getState().me)
            void startOrReviveEngine(project.id, engineId, useStore.getState().sessions)
              .then(localId=>{if(here()) openSession(localId)})
              .catch(error=>{if(here()) resumeModel.recover(error)})
          }}
        />
      )}
      {showDelete && (
        <DeleteProjectDialog project={project} onDeleted={() => setShowDelete(false)} onClose={() => setShowDelete(false)} />
      )}
    </div>
  )
}
