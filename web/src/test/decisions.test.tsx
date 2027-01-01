import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useStore } from '../store'
import { useColumnStore } from '../browser/columnStore'
import { Decisions, DecisionShortcut } from '../components/Decisions'
import { Dashboard } from '../components/Dashboard'
import type { SessionInfo, TerminalState } from '../types'

const session: SessionInfo = { localId: 'a', projectId: 1, status: 'working', engineSessionId: 'thread', updatedAt: '', engine: 'codex' }
const question = { toolUseId: 'q1', questions: [{ header: 'Projeto', question: 'Qual versão?', options: [], multiSelect: false }] }
const permission = { requestId: 'p1', toolUseId: 't1', toolName: 'Bash', input: { command: 'dado privado' },
  description: 'Rodar testes', rules: [], createdAt: 10, expiresAt: Date.now() + 60000 }
const snapshot = (sessions: SessionInfo[], waiting: string[] = [], done: string[] = []) =>
  useStore.getState().applyWsMessage({ type: 'sessions_snapshot', sessions, decisions: [{ projectId: 1, engine: 'codex', waiting, done }] })

beforeEach(() => {
  useStore.setState({ projects: [{ id: 1, name: 'Catálogo', path: '/tmp', color: '#fff', icon: 'C' }],
    view: 'dashboard', sessions: {}, activeLocalId: undefined, decisions: {}, progress: {}, marks: {},
    terminalStates: {}, progressOpen: false, authStatus: 'ready', zen: false, unread: {} })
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

  it('o pedido entra em Precisa de mim com o A parado, conta no atalho e abre com os mesmos botões', () => {
    const state: TerminalState = {
      projectId: 1, engine: 'codex', autostart: false, autoResume: false, interruption: null, autoResumeLimit: false,
      usageLimit: null, taskResults: [], taskResultsHeld: false, goal: null,
      wakeRequests: [{ projectId: 2, projectName: 'Agencia-IA', suggested: 'claude', otherRequests: 0, error: null,
        engines: [{ id: 'claude', lastUsedAt: null, blocked: null, operatorMessages: 0, taskResults: 0, goal: false }],
        requests: [{ id: 7, kind: 'task', excerpt: 'Revise o contrato' }] }],
    }
    useStore.setState(s => ({ projects: [...s.projects, { id: 2, name: 'Agencia-IA', path: '/b', color: '', icon: '' }] }))
    snapshot([{ ...session, status: 'stopped' }])
    act(() => useStore.getState().setTerminalState(state))
    render(<><DecisionShortcut /><Decisions /></>)
    const region = screen.getByRole('region', { name: 'Precisa de mim (1)' })
    expect(region.querySelector('.decision-row')?.textContent).toContain('Agencia-IA está offline. Posso acordar?')
    expect(region.querySelector('.decision-row')?.textContent).toContain('Catálogo')
    act(() => useStore.getState().setTerminalState({ ...state, wakeRequests: [{
      ...state.wakeRequests[0], restricted:true, projectName:undefined, projectId:undefined,
      suggested:null, engines:[],
    }] }))
    expect(region.querySelector('.decision-row')?.textContent).toContain('Pedido pendente em um terminal com acesso restrito.')
    expect(region.textContent).not.toMatch(/offline|Agencia-IA/)
    act(() => useStore.getState().setTerminalState(state))
    fireEvent.click(screen.getByText('Responder aqui'))
    expect(screen.getByText('Tarefa #7: "Revise o contrato"')).toBeTruthy()
    for (const name of ['Acordar e enviar', 'Deixar na fila', 'Cancelar']) expect(screen.getByRole('button', { name })).toBeTruthy()
    fireEvent.click(region.querySelector('.decision-row')!)
    expect(useStore.getState()).toMatchObject({ view: 'chat', activeLocalId: 'a' })
    expect(screen.getByRole('button', { name: 'Precisa de mim (1)' })).toBeTruthy()
    // Outro caminho resolveu: a linha sai.
    act(() => useStore.getState().setTerminalState({ ...state, wakeRequests: [] }))
    expect(screen.queryByRole('region')).toBeNull()
    // Quem pediu não tem sessão guardada para abrir: a linha abre o cartão.
    act(() => { snapshot([]); useStore.getState().setTerminalState(state) })
    fireEvent.click(document.querySelector('.decision-row')!)
    expect(screen.getByRole('button', { name: 'Acordar e enviar' })).toBeTruthy()
    // Terminal que o usuário não vê: sem linha.
    act(() => { useStore.setState({ terminalStates: {} }); useStore.getState().setTerminalState({ ...state, projectId: 9 }) })
    expect(screen.queryByRole('region')).toBeNull()
  })
})

it('o snapshot mantém as decisões da extra separadas', () => {
  const me = {id:1,isAdmin:true} as any
  useStore.getState().setAuth('ready',me)
  const extra = {...session,localId:'b',extraTab:true,tabId:'segunda'}
  useStore.getState().applyWsMessage({type:'sessions_snapshot',sessions:[session,extra],decisions:[
    {projectId:1,engine:'codex',waiting:['A'],done:[]},
    {projectId:1,engine:'codex',tabId:'segunda',waiting:['B'],done:[]},
  ]})
  expect(useStore.getState().decisions['1:codex'].waiting).toEqual(['A'])
  expect(useStore.getState().decisions['1:codex:segunda'].waiting).toEqual(['B'])
})
it('a troca de conta não preserva as sessões e marcas do usuário anterior', () => {
  useStore.getState().setAuth('ready',{id:1,isAdmin:true} as any)
  snapshot([session], ['A'])
  useStore.getState().setMarks(1,'codex',[],'segunda')
  useStore.getState().setAuth('ready',{id:2,isAdmin:true} as any)
  expect(useStore.getState().sessions).toEqual({})
  expect(useStore.getState().marks).toEqual({})
  expect(useStore.getState().decisions).toEqual({})
})

it('a pendência privada mostra só o estado ao administrador da execução atual',async()=>{
  const {usePrivatePending}=await import('../privateState')
  const original=useStore.getState().me
  try {
    useStore.setState({me:{setupRequired:false,id:1,isAdmin:true,username:'admin',projectIds:[1]}})
    snapshot([{...session,generation:'one'}])
    usePrivatePending.setState({a:'other'},true)
    render(<Decisions/>)
    expect(screen.queryByText('Cartão privado')).toBeNull()
    act(()=>usePrivatePending.setState({a:'one'},true))
    expect(screen.getByText('Cartão privado')).toBeTruthy()
    expect(screen.queryByText('Responder aqui')).toBeNull()
    act(()=>useStore.setState({me:{setupRequired:false,id:2,isAdmin:false,username:'other',projectIds:[1]}}))
    expect(screen.queryByText('Cartão privado')).toBeNull()
  } finally {
    act(()=>{usePrivatePending.setState({},true);useStore.setState({me:original})})
  }
})
