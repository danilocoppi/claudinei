import { PermissionCard } from './PermissionCard'
import { QuestionPanel } from './QuestionPanel'
import { WakeRequestCard } from './WakeRequestCard'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { progressKey, useStore } from '../store'
import { isLive, sessionForEngine } from '../engineSession'
import { useColumnStore } from '../browser/columnStore'
import type { SessionInfo, WakeCard } from '../types'

type Decision = {
  type: 'question' | 'permission' | 'waiting' | 'wake'
  id: string
  /** Ausente só no `wake` de um terminal sem sessão guardada: a linha abre o cartão. */
  localId?: string
  project: string
  engine: string
  /** No `wake`, o texto sai do cartão. */
  preview?: string
  question?: SessionInfo['pendingQuestion']
  permission?: NonNullable<SessionInfo['pendingPermissions']>[number]
  expiresAt?: number
  wake?: { from: { projectId: number; engine: string }; card: WakeCard }
}

// Uma sessão concluída também pode estar em needs_attention. Só pedidos explícitos
// entram aqui. As marcas pessoais continuam na coluna de acompanhamento.
function useDecisions() {
  const { sessions, projects, decisions, engines } = useStore(useShallow(s => ({
    sessions: s.sessions, projects: s.projects, decisions: s.decisions, engines: s.engines,
  })))
  // Só os terminais com cartão: o atalho mora na lateral, que não se redesenha com o estado dos outros.
  const waking = useStore(useShallow(s => Object.values(s.terminalStates).filter(st => st.wakeRequests?.length)))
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
    // Pedidos a um terminal offline: esperam o operador mesmo com quem pediu parado.
    for (const { projectId, engine, wakeRequests } of waking) {
      if (!names.has(projectId)) continue
      for (const card of wakeRequests) {
        rows.push({ type: 'wake', id: progressKey(projectId, engine) + ':wake:' + card.projectId + ':' + (card.restricted ? card.requests[0]?.id : card.requestedEngine ?? 'any'), localId: sessionForEngine(projectId, engine, sessions)?.localId,
          project: names.get(projectId)!, engine: engines.find(e => e.id === engine)?.label ?? engine,
          wake: { from: { projectId, engine }, card } })
      }
    }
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
  }, [sessions, projects, decisions, engines, waking])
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
  const session = row.localId ? store.sessions[row.localId] : undefined
  if (!session) return
  // O pedido a um terminal offline abre a conversa de quem pediu, viva ou parada.
  if (row.type !== 'wake' && (!isLive(session) || session.status === 'in_terminal')) return
  store.openSession(session.localId)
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
            <div className="decision-head"><button type="button" className="decision-row"
              onClick={() => row.localId ? goToDecision(row) : setExpanded(row.id)}>
              <span className="decision-row__source">
                <strong>{row.project}</strong>
                <span>{row.engine}</span>
              </span>
              <span className="decision-row__request">
                <strong>{t(`dashboard.${row.type}`)}</strong>
                <span>{row.wake ? t('wakeRequest.title', { project: row.wake.card.projectName }) : row.preview}</span>
              </span>
              <span className="decision-row__open">{t(row.type === 'waiting' ? 'dashboard.seeProgress' : 'dashboard.seeChat')} ›</span>
            </button>
            {row.type !== 'waiting' && <button className="ghost" aria-expanded={expanded === row.id}
              onClick={() => setExpanded(expanded === row.id ? undefined : row.id)}>
              {expanded === row.id ? t('common.close') : t('studio.resolveHere')}</button>}
            </div>
            {expanded === row.id && <div className="decision-detail">
              {row.question && row.localId && <QuestionPanel onChat={() => goToDecision(row)} pending={row.question} localId={row.localId} />}
              {row.permission && row.localId && <PermissionCard pending={row.permission} localId={row.localId} />}
              {row.wake && <WakeRequestCard {...row.wake} />}
            </div>}
          </li>
        ))}
      </ul>
    </section>
  )
}
