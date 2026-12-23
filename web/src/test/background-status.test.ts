import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import { notifyPermission, notifyQuestion, notifySessionChange } from '../notifications'
import { displayStatusKey, dotClassOf, isWaitingForYou, primarySessionOf } from '../engineSession'
import { faceStateOf } from '../components/AgentFace'
import { awayRows } from '../away'
import type { SessionInfo } from '../types'

vi.mock('../notifications', () => ({ notifySessionChange: vi.fn(), notifyQuestion: vi.fn(), notifyPermission: vi.fn() }))

const task = { id: 'b1', description: 'Publicar', taskType: 'local_bash', type: '', prompt: '' }
const base: SessionInfo = { localId: 'a', engine: 'claude', projectId: 1, status: 'working', updatedAt: '', engineSessionId: 'c1' }
const session = () => useStore.getState().sessions.a
const publish = (status: SessionInfo['status'], extra = {}) => useStore.getState().applyWsMessage({
  type: 'session_status', ...base, status, backgroundTasks: [], ...extra,
})
const background = { backgroundTasks: [task], backgroundOnly: true }

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  useStore.setState({ sessions: { a: base }, projects: [{ id: 1, name: 'Projeto', path: '/p', icon: '', color: '' }] })
})
afterEach(() => {
  useStore.getState().applyWsMessage({ type: 'sessions_snapshot', sessions: [] })
  vi.useRealTimers()
})

it('mantém a espera durante mark_read, reconexão e resumo da ausência', () => {
  publish('needs_attention', background)
  vi.advanceTimersByTime(2000)
  expect(notifySessionChange).not.toHaveBeenCalled()
  publish('idle', background)
  useStore.getState().applyWsMessage({ type: 'sessions_snapshot', sessions: [session()] })
  expect(displayStatusKey(session())).toBe('background')
  expect(faceStateOf(session())).toBe('working')
  expect(isWaitingForYou(session())).toBe(false)
  expect(awayRows([session()], { since: 1, returned: true, results: {} }, () => false)[0].status).toBe('working')
  publish('idle')
  expect(displayStatusKey(session())).toBe('idle')
  vi.advanceTimersByTime(2000)
  expect(notifySessionChange).not.toHaveBeenCalled()
})

it('lista tardia, fim parcial, retomada automática e resposta final geram só um aviso', () => {
  publish('needs_attention')
  vi.advanceTimersByTime(100)
  publish('needs_attention', { backgroundTasks: [task, { ...task, id: 'b2' }] })
  publish('needs_attention', background)
  vi.advanceTimersByTime(2000)
  publish('needs_attention')
  vi.advanceTimersByTime(100)
  publish('working')
  vi.advanceTimersByTime(2000)
  expect(notifySessionChange).not.toHaveBeenCalled()
  publish('needs_attention')
  publish('needs_attention')
  vi.advanceTimersByTime(2000)
  expect(notifySessionChange).toHaveBeenCalledExactlyOnceWith('Projeto', 'needs_attention', 'working')
})

it('o fim da última tarefa sem nova resposta avisa uma vez se o chat não foi lido', () => {
  publish('needs_attention', background)
  publish('needs_attention')
  publish('needs_attention')
  vi.advanceTimersByTime(2000)
  expect(notifySessionChange).toHaveBeenCalledTimes(1)
})

it('pedidos explícitos e morte da sessão continuam imediatos', () => {
  publish('needs_attention', { ...background, pendingQuestion: { toolUseId: 'q', questions: [] } })
  expect(displayStatusKey(session())).toBe('question')
  expect(isWaitingForYou(session())).toBe(true)
  expect(notifyQuestion).toHaveBeenCalledOnce()
  publish('idle', { ...background, pendingPermissions: [{ requestId: 'r' }] })
  expect(displayStatusKey(session())).toBe('permission')
  expect(faceStateOf(session())).toBe('attention')
  expect(dotClassOf(session())).toContain('status-needs_attention')
  expect(notifyPermission).toHaveBeenCalledOnce()
  publish('dead', background)
  expect(displayStatusKey(session())).toBe('dead')
  expect(session().backgroundTasks).toEqual([])
  expect(notifySessionChange).toHaveBeenCalledExactlyOnceWith('Projeto', 'dead', 'idle')
})

it('uma tarefa ambiental não segura o aviso e outra engine pode pedir atenção', () => {
  publish('needs_attention', { backgroundTasks: [{ ...task, ambient: true }] })
  expect(displayStatusKey(session())).toBe('needs_attention')
  vi.advanceTimersByTime(2000)
  expect(notifySessionChange).toHaveBeenCalledOnce()
  const b = { ...session(), engine: 'codex', localId: 'b' }
  publish('needs_attention', background)
  expect(primarySessionOf(1, { a: session(), b })).toBe(b)
})

it('trocar de usuário ou reconectar cancela o aviso anterior', () => {
  publish('needs_attention')
  useStore.getState().applyWsMessage({ type: 'sessions_snapshot', sessions: [session()] })
  vi.advanceTimersByTime(2000)
  publish('working')
  publish('needs_attention')
  useStore.getState().setAuth('login')
  vi.advanceTimersByTime(2000)
  expect(notifySessionChange).not.toHaveBeenCalled()
})
