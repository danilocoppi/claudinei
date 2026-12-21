import { PermissionCard } from './PermissionCard'
import { QuestionPanel } from './QuestionPanel'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { progressKey, useStore } from '../store'
import { isLive } from '../engineSession'
import { useColumnStore } from '../browser/columnStore'
import type { SessionInfo } from '../types'

type Decision = {
  type: 'question' | 'permission' | 'waiting'
  id: string
  localId: string
  project: string
  engine: string
  preview: string
  question?: SessionInfo['pendingQuestion']
  permission?: NonNullable<SessionInfo['pendingPermissions']>[number]
  expiresAt?: number
}

// Uma sessão concluída também pode estar em needs_attention. Só pedidos explícitos
// entram aqui. As marcas pessoais continuam na coluna de acompanhamento.
function useDecisions() {
  const { sessions, projects, decisions, engines } = useStore(useShallow(s => ({
    sessions: s.sessions, projects: s.projects, decisions: s.decisions, engines: s.engines,
  })))
  return useMemo(() => {
    const names = new Map(projects.map(p => [p.id, p.name]))
    const rows: Decision[] = []
    const byTerminal = new Map<string, SessionInfo>()
    for (const session of Object.values(sessions)) {
      if (!isLive(session) || session.status === 'in_terminal' || !names.has(session.projectId)) continue
      const key = progressKey(session.projectId, session.engine)
      const actual = byTerminal.get(key)
      if (!actual || actual.updatedAt < session.updatedAt) byTerminal.set(key, session)
      const { localId, projectId, engine, pendingQuestion, pendingPermissions } = session
      const base = { localId, project: names.get(projectId)!, engine: engines.find(e => e.id === engine)?.label ?? engine }
      for (const p of pendingPermissions ?? []) {
        rows.push({ ...base, type: 'permission', permission: p, id: localId + ':p:' + p.requestId,
          preview: [p.toolName, p.description || p.blockedPath].filter(Boolean).join(' · '), expiresAt: p.expiresAt })
      }
      if (pendingQuestion?.questions.length) {
        rows.push({ ...base, type: 'question', question: pendingQuestion, id: localId + ':q:' + pendingQuestion.toolUseId,
          preview: pendingQuestion.questions.map(q => q.question || q.header).join(' · ') })
      }
    }
    // Licenças mais próximas do vencimento primeiro. As perguntas vêm em seguida.
    rows.sort((a, b) => (a.expiresAt ?? Number.MAX_SAFE_INTEGER) - (b.expiresAt ?? Number.MAX_SAFE_INTEGER))
    for (const [key, { projectId, localId, engine }] of byTerminal) {
      const state = decisions[key]
      if (!state?.waiting.length) continue
      for (const text of new Set(state.waiting)) {
        if (state.done.includes(text)) continue
        rows.push({ type: 'waiting', id: key + ':w:' + text, localId, preview: text,
          project: names.get(projectId)!, engine: engines.find(e => e.id === engine)?.label ?? engine })
      }
    }
    return rows
  }, [sessions, projects, decisions, engines])
}

export function DecisionShortcut() {
  const { t } = useTranslation()
  const count = useDecisions().length
  const open = useStore(s => s.openDashboard)
  const dashboard = useStore(s => s.view === 'dashboard')
  if (!count || dashboard) return null
  const label = t('dashboard.decisions', { count })
  return (
    <button type="button" className="decision-shortcut" onClick={open} aria-label={label} title={label}>
      <span>{t('dashboard.needsMe')}</span><strong>{count}</strong>
    </button>
  )
}

function goToDecision(row: Decision) {
  const store = useStore.getState()
  const session = store.sessions[row.localId]
  if (!session || !isLive(session) || session.status === 'in_terminal') return
  store.openSession(row.localId)
  const column = useColumnStore.getState()
  if (row.type === 'waiting') {
    if (store.zen) store.toggleZen()
    column.selectView('progress')
  } else if (column.fullscreen || window.matchMedia?.('(max-width: 768px)').matches) {
    column.closeColumn()
  }
}

export function Decisions() {
  const { t } = useTranslation()
  const rows = useDecisions()
  const [expanded, setExpanded] = useState<string>()
  if (!rows.length) return null
  return (
    <section className="decisions" aria-labelledby="decisions-title">
      <h2 id="decisions-title">{t('dashboard.decisions', { count: rows.length })}</h2>
      <ul>
        {rows.map(row => (
          <li key={row.id}>
            <div className="decision-head"><button type="button" className="decision-row" onClick={() => goToDecision(row)}>
              <span className="decision-row__source">
                <strong>{row.project}</strong>
                <span>{row.engine}</span>
              </span>
              <span className="decision-row__request">
                <strong>{t(`dashboard.${row.type}`)}</strong>
                <span>{row.preview}</span>
              </span>
              <span className="decision-row__open">{t(row.type === 'waiting' ? 'dashboard.seeProgress' : 'dashboard.seeChat')} ›</span>
            </button>
            {row.type !== 'waiting' && <button className="ghost" aria-expanded={expanded === row.id}
              onClick={() => setExpanded(expanded === row.id ? undefined : row.id)}>
              {expanded === row.id ? t('common.close') : t('studio.resolveHere')}</button>}
            </div>
            {expanded === row.id && <div className="decision-detail">
              {row.question && <QuestionPanel onChat={() => goToDecision(row)} pending={row.question} localId={row.localId} />}
              {row.permission && <PermissionCard pending={row.permission} localId={row.localId} />}
            </div>}
          </li>
        ))}
      </ul>
    </section>
  )
}
