import { isBackgroundOnly } from '../../shared/background-tasks'
import { create } from 'zustand'
import type { SessionInfo } from './types'

type State = { since: number; returned: boolean; results: Record<string, { failed: boolean; summary: string }> }
const empty = (): State => ({ since: 0, returned: false, results: {} })
export const useAway = create<State>(empty)
let key = ''
function save(time: number) {
  try {
    if (time) sessionStorage.setItem(key, String(time))
    else sessionStorage.removeItem(key)
  } catch { /* armazenamento opcional */ }
}
export function dismissAway() {
  save(0)
  useAway.setState(empty())
}

// A aba guarda apenas o instante. O conteúdo das respostas é efêmero.
export function observeAway(user: number) {
  key = 'claudinei.away.' + user
  let since = 0
  try { since = Number(sessionStorage.getItem(key)) } catch { /* opcional */ }
  const leave = () => {
    const time = useAway.getState().since || Date.now()
    useAway.setState({ since: time, returned: false })
    save(time)
  }
  const arrive = () => {
    const { since, results } = useAway.getState()
    if (!since) return
    if (Date.now() - since < 30000 && !Object.keys(results).length) dismissAway()
    else useAway.setState({ returned: true })
  }
  if (since > 0 && since <= Date.now()) useAway.setState({ since })
  const changed = () => document.hidden ? leave() : arrive()
  changed()
  document.addEventListener('visibilitychange', changed)
  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', changed)
  return () => {
    document.removeEventListener('visibilitychange', changed)
    window.removeEventListener('pagehide', leave)
    window.removeEventListener('pageshow', changed)
    useAway.setState(empty())
    key = ''
  }
}
export function awayResult(id: string, failed: boolean, text: string) {
  const { since, returned, results } = useAway.getState()
  if (!since || returned) return
  useAway.setState({ results: { ...results, [id]: { failed, summary: text.trim().slice(0, 200) } } })
}

const parsed = (date: string | null | undefined) =>
  date ? Date.parse(date.includes('T') ? date : date.replace(' ', 'T') + 'Z') : 0

export function awayRows(sessions: SessionInfo[], state: State, waiting: (s: SessionInfo) => boolean) {
  if (!state.returned) return []
  return sessions.flatMap(session => {
    const result = state.results[session.localId]
    // A morte sem resposta não é fim de turno, mas aconteceu na ausência: também conta.
    const ended = Math.max(parsed(session.turnEndedAt), parsed(session.stillbornAt))
    const pending = session.pendingQuestion || session.pendingPermissions?.length || waiting(session)
    const working = session.status === 'working' || isBackgroundOnly(session)
    if (session.status === 'stopped' || session.status === 'in_terminal') return []
    if (!result && !working && !pending && !(ended >= Math.floor(state.since / 1000) * 1000)) return []
    const status = session.status === 'dead' || session.authExpired ? 'failed'
      : pending ? 'pending' : working ? 'working' : result?.failed ? 'failed' : 'ended'
    return [{ session, status, summary: !working && !pending ? result?.summary : undefined }] as const
  })
}
