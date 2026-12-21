import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useStore } from '../store'
import { useColumnStore } from '../browser/columnStore'
import { Decisions, DecisionShortcut } from '../components/Decisions'
import { Dashboard } from '../components/Dashboard'
import type { SessionInfo } from '../types'

const session: SessionInfo = { localId: 'a', projectId: 1, status: 'working', engineSessionId: 'thread', updatedAt: '', engine: 'codex' }
const question = { toolUseId: 'q1', questions: [{ header: 'Projeto', question: 'Qual versão?', options: [], multiSelect: false }] }
const permission = { requestId: 'p1', toolUseId: 't1', toolName: 'Bash', input: { command: 'dado privado' },
  description: 'Rodar testes', rules: [], createdAt: 10, expiresAt: Date.now() + 60000 }
const snapshot = (sessions: SessionInfo[], waiting: string[] = [], done: string[] = []) =>
  useStore.getState().applyWsMessage({ type: 'sessions_snapshot', sessions, decisions: [{ projectId: 1, engine: 'codex', waiting, done }] })

beforeEach(() => {
  useStore.setState({ projects: [{ id: 1, name: 'Catálogo', path: '/tmp', color: '#fff', icon: 'C' }],
    view: 'dashboard', sessions: {}, activeLocalId: undefined, decisions: {}, progress: {}, marks: {},
    progressOpen: false, authStatus: 'ready', zen: false, unread: {} })
  useColumnStore.setState({ fullscreen: false, view: 'side' })
})

describe('Precisa de mim', () => {
  it('distingue motores no mesmo projeto, prioriza permissões e abre a sessão certa', () => {
    snapshot([{ ...session, status: 'needs_attention' }, { ...session, localId: 'b', engine: 'claude',
      pendingQuestion: question, pendingPermissions: [permission] }], ['Aprovar layout', 'Escolher cor'], ['Escolher cor'])
    render(<Dashboard />)
    const rows = screen.getByRole('region', { name: 'Precisa de mim (3)' }).querySelectorAll('.decision-row')
    expect(rows[0].textContent).toContain('Rodar testes')
    expect(rows[0].textContent).not.toContain('dado privado')
    expect(rows[1].textContent).toContain('Qual versão?')
    expect(rows[2].textContent).toContain('Aprovar layout')
    expect(screen.queryByText('Escolher cor')).toBeNull()
    fireEvent.click(screen.getAllByText('Responder aqui')[1])
    expect(screen.getByTestId('question-panel')).toBeTruthy()
    fireEvent.click(screen.getAllByText('Responder aqui')[0])
    expect(screen.getByTestId('permission-card')).toBeTruthy()
    expect(screen.queryByTestId('question-panel')).toBeNull()
    fireEvent.click(rows[1])
    expect(useStore.getState()).toMatchObject({ view: 'chat', activeLocalId: 'b' })
    expect(useStore.getState().sessions.b.pendingQuestion).toBeTruthy()
  })

  it('abre diretamente o acompanhamento e remove a pendência ao receber a marca de feito', () => {
    snapshot([session], ['Conferir'])
    render(<><DecisionShortcut /><Decisions /></>)
    fireEvent.click(screen.getByText('Conferir'))
    expect(useStore.getState()).toMatchObject({ activeLocalId: 'a', progressOpen: true })
    expect(useColumnStore.getState().view).toBe('progress')
    fireEvent.click(screen.getByRole('button', { name: 'Precisa de mim (1)' }))
    expect(useStore.getState().view).toBe('dashboard')
    act(() => useStore.getState().applyWsMessage({ type: 'operator_marks', projectId: 1, engine: 'codex',
      marks: [{ origin: 'agent_waiting', state: 'done', quote: 'Conferir' }] }))
    expect(screen.queryByRole('region')).toBeNull()
    act(() => useStore.getState().applyWsMessage({ type: 'progress', projectId: 1, engine: 'codex',
      progress: { waiting: ['Enviar texto', 'Enviar texto'] } }))
    expect(screen.getByText('Enviar texto')).toBeTruthy()
    act(() => snapshot([session]))
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('ignora conclusão comum, terminal interativo, sessão encerrada e projetos ausentes', () => {
    snapshot([{ ...session, status: 'needs_attention' },
      ...(['stopped', 'in_terminal', 'dead'] as const).map(status => ({ ...session, status, localId: status, pendingQuestion: question })),
      { ...session, localId: 'other', projectId: 2, pendingQuestion: question }])
    render(<Decisions />)
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('retira uma solicitação já atendida em outra aba', () => {
    snapshot([{ ...session, pendingQuestion: question }])
    render(<Decisions />)
    expect(screen.getByText('Qual versão?')).toBeTruthy()
    act(() => useStore.getState().applyWsMessage({ type: 'session_status', ...session }))
    expect(screen.queryByRole('region')).toBeNull()
  })
})
