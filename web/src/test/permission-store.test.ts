import { describe, it, expect, beforeEach, vi } from 'vitest'
vi.mock('../notifications', () => ({ notifySessionChange: vi.fn(), notifyQuestion: vi.fn(), notifyPermission: vi.fn() }))
import { useStore } from '../store'
import { notifyPermission } from '../notifications'
import { isWaitingForYou, dotClassOf, displayStatusKey } from '../engineSession'
import { faceStateOf } from '../components/AgentFace'
import type { PendingPermission, SessionInfo } from '../types'

const perm = (requestId: string): PendingPermission => ({
  requestId, toolUseId: `tu_${requestId}`, toolName: 'Bash', input: { command: 'ls' },
  rules: [{ toolName: 'Bash', ruleContent: 'ls:*' }], createdAt: 1000, expiresAt: 2000,
})
const status = (extra: object) => ({ type: 'session_status', localId: 'l1', projectId: 1, status: 'working', engineSessionId: 'c1', engine: 'claude', ...extra })
const sess = (over: Partial<SessionInfo> = {}): SessionInfo =>
  ({ localId: 'a', projectId: 1, status: 'working', engineSessionId: 'c', updatedAt: 'x', engine: 'claude', ...over })

beforeEach(() => {
  useStore.setState({ projects: [{ id: 1, name: 'Alpha', path: '/tmp', color: '#fff', icon: '📁' }], sessions: {}, chat: {}, unread: {}, streaming: {}, historyLoadedFor: {}, activeLocalId: undefined, view: 'dashboard', board: [], tasks: [], sessionEffort: {} })
  vi.mocked(notifyPermission).mockClear()
})

describe('permissão pendente = esperando você', () => {
  it('âmbar, rótulo próprio e cara de atenção — mesmo com a sessão em working', () => {
    const s = sess({ pendingPermissions: [perm('r1')] })
    expect(isWaitingForYou(s)).toBe(true)
    expect(displayStatusKey(s)).toBe('permission')
    expect(dotClassOf(s)).toBe('status-dot status-needs_attention')
    expect(faceStateOf(s)).toBe('attention')
  })

  it('lista vazia não conta como espera', () => {
    const s = sess({ pendingPermissions: [] })
    expect(isWaitingForYou(s)).toBe(false)
    expect(displayStatusKey(s)).toBe('working')
  })
})

describe('permissões pendentes no store', () => {
  it('guarda a lista e notifica só quando surge um requestId novo', () => {
    const { applyWsMessage } = useStore.getState()
    applyWsMessage(status({ pendingPermissions: [perm('r1')] }))
    expect(useStore.getState().sessions['l1'].pendingPermissions).toEqual([perm('r1')])
    expect(notifyPermission).toHaveBeenCalledTimes(1)
    expect(notifyPermission).toHaveBeenCalledWith('Alpha')
    applyWsMessage(status({ pendingPermissions: [perm('r1')] }))
    expect(notifyPermission).toHaveBeenCalledTimes(1)
    applyWsMessage(status({ pendingPermissions: [perm('r1'), perm('r2')] }))
    expect(notifyPermission).toHaveBeenCalledTimes(2)
    // Resolver uma (some da lista) não é pendência nova.
    applyWsMessage(status({ pendingPermissions: [perm('r2')] }))
    expect(notifyPermission).toHaveBeenCalledTimes(2)
  })

  it('session_status sem pendingPermissions zera o campo', () => {
    const { applyWsMessage } = useStore.getState()
    applyWsMessage(status({ pendingPermissions: [perm('r1')] }))
    applyWsMessage(status({}))
    expect(useStore.getState().sessions['l1'].pendingPermissions).toBeUndefined()
  })

  it('sessions_snapshot traz as pendências (reload / outra aba)', () => {
    useStore.getState().applyWsMessage({ type: 'sessions_snapshot', sessions: [
      { localId: 'l1', projectId: 1, status: 'working', engineSessionId: 'c1', updatedAt: 'x', engine: 'claude', pendingPermissions: [perm('r1')] },
    ] })
    expect(useStore.getState().sessions['l1'].pendingPermissions?.[0].requestId).toBe('r1')
  })
})
