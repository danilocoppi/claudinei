import {sameAccess} from '../sameAccess'
import { withSibling } from '../../../shared/terminal-tabs'
import { ownTabName } from '../tabDirectory'
import { useResumeModel } from './ResumeModel'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project, SessionInfo } from '../types'
import { useStore } from '../store'
import { displayStatusKey, dotClassOf, isLive, isWaitingForYou, startOrReviveEngine } from '../engineSession'
import { StartSessionModal } from './StartSessionModal'
import { DeleteProjectDialog } from './DeleteProjectDialog'
import { EnginePickerMenu } from './EnginePickerMenu'
import { Worktree } from './Worktree'
import { Icon } from './Icon'
import { EngineIcon } from './EngineIcon'
import { listedOf, pickableEngines } from '../terminalEngines'

/**
 * Um projeto no painel: o nome abre a sessão principal, e cada aba viva tem o seu botão,
 * na ordem das abas. Pasta, worktree e excluir ficam na linha de baixo, sem destaque.
 */
export function ProjectCard({ project, session, live = session && isLive(session) ? [session] : [], unread }: {
  project: Project
  /** A que representa o projeto: viva ou, sem nenhuma viva, a última. */
  session?: SessionInfo
  live?: SessionInfo[]
  unread: number
}) {
  const { t } = useTranslation()
  const openSession = useStore((s) => s.openSession)
  const tabs = useStore((s) => s.tabs[project.id])
  const engines = useStore((s) => s.engines)
  const [showStart, setShowStart] = useState(false)
  const [showDelete, setShowDelete] = useState(false)
  const resumeModel=useResumeModel()
  const [reviveMenu, setReviveMenu] = useState<{ x: number; y: number } | null>(null)

  const canOpen = session && session.status !== 'stopped'
  const place = (x: SessionInfo) => tabs?.findIndex((tab) => tab.tabId === x.tabId) ?? 0
  const open = [...live].sort((a, b) => place(a) - place(b))
  const engineOf = (x: SessionInfo) => engines.find((e) => e.id === x.engine)

  return (
    <div className="card project-card" style={{ ['--c' as string]: project.color }}
         onClick={() => canOpen && openSession(session.localId)}>
      <div className="project-card__head">
        <Icon value={project.icon} size={18} />
        {/* O clique sobe até o cartão. */}
        <button type="button" className="project-card__name" aria-disabled={!canOpen || undefined}>{project.name}</button>
        {unread > 0 && <span className="badge">{unread}</span>}
      </div>
      <div className="project-card__tabs">
        {open.map((x) => {
          const key = displayStatusKey(x), name = ownTabName(tabs, x), meta = engineOf(x)
          const full = withSibling(meta?.label ?? x.engine, tabs, x.engine, x.tabId) + ' · ' + t(`status.${key}` as 'status.idle')
          return <button key={x.localId} type="button" title={full} aria-label={full}
            className={'project-card__tab' + (isWaitingForYou(x) ? ' project-card__tab--waiting' : '')}
            onClick={(e) => { e.stopPropagation(); openSession(x.localId) }}>
            <span className={dotClassOf(x)} />
            {name ? <span className="project-card__tab-name">{name}</span> : meta && <EngineIcon icon={meta.icon} />}
            <span>{t(`tabStatus.${key}` as 'tabStatus.idle')}</span>
          </button>
        })}
        {session && !isLive(session) && <>
          <span className="project-card__ended"><span className={dotClassOf(session)} /> {t(`status.${displayStatusKey(session)}` as 'status.idle')}</span>
          <button className="ghost project-card__start" onClick={(e) => {
            e.stopPropagation()
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
            setReviveMenu({ x: r.left, y: r.bottom + 4 })
          }}>
            {t('projectCard.revive')}
          </button>
        </>}
        {!session && <button className="ghost project-card__start" onClick={(e) => { e.stopPropagation(); setShowStart(true) }}>{t('projectCard.startSession')}</button>}
      </div>
      {session?.status === 'dead' && session.detail && <div className="project-card__error">{session.detail.slice(0, 140)}</div>}
      <div className="project-card__foot">
        <span title={project.path}>{project.path}</span>
        <Worktree project={project} />
        <button
          className="ghost"
          title={t('projectCard.deleteTitle')}
          aria-label={t('projectCard.deleteTitle') + ' · ' + project.name}
          onClick={(e) => { e.stopPropagation(); setShowDelete(true) }}
        >
          🗑
        </button>
      </div>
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
