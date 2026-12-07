import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { ContextAlertBanner } from '../components/ContextAlertBanner'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import type { EngineMeta, SessionInfo } from '../types'

const base = { models: [''], efforts: [], permissions: [], slashSource: 'protocol', slashCommands: [] } as const
const CLAUDE = { ...base, contextManagement: true, id: 'claude', label: 'Claude Code', icon: 'claude' } as unknown as EngineMeta
const CODEX = { ...base, contextManagement: true, id: 'codex', label: 'Codex', icon: '◆' } as unknown as EngineMeta
const KIMI = { ...base, contextManagement: false, id: 'kimi', label: 'Kimi Code', icon: 'k' } as unknown as EngineMeta

const sess = (o: Partial<SessionInfo> = {}): SessionInfo =>
  ({ localId: 's1', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude', contextTokens: 250_000, contextWindow: 1_000_000, ...o })

let send: ReturnType<typeof vi.fn>
const ui = (session: SessionInfo) => (
  <WsContext.Provider value={{ send }}><ContextAlertBanner session={session} /></WsContext.Provider>
)

beforeEach(() => {
  localStorage.clear()
  send = vi.fn()
  useStore.setState({ engines: [CLAUDE, CODEX, KIMI], chat: {} })
  useStore.getState().setContextAlert({ warn: 200_000, danger: 400_000 })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const banner = () => screen.queryByTestId('ctx-alert')

describe('ContextAlertBanner', () => {
  it('acima de 200k mostra a faixa com o limite', () => {
    render(ui(sess()))
    expect(banner()?.textContent).toContain('200k')
  })
  it('abaixo do limite não mostra nada', () => {
    render(ui(sess({ contextTokens: 150_000 })))
    expect(banner()).toBeNull()
  })
  it('acima de 400k fala do limite forte', () => {
    render(ui(sess({ contextTokens: 450_000 })))
    expect(banner()?.textContent).toContain('400k')
  })
  it('Dispensar esconde o degrau; o degrau seguinte volta a avisar', () => {
    const { rerender } = render(ui(sess()))
    fireEvent.click(screen.getByTestId('ctx-alert-dismiss'))
    expect(banner()).toBeNull()
    rerender(ui(sess({ contextTokens: 260_000 })))
    expect(banner()).toBeNull()
    rerender(ui(sess({ contextTokens: 410_000 })))
    expect(banner()?.textContent).toContain('400k')
  })
  it('depois de compactar (abaixo do limite) o dispensado zera e pode avisar de novo', () => {
    const { rerender } = render(ui(sess()))
    fireEvent.click(screen.getByTestId('ctx-alert-dismiss'))
    rerender(ui(sess({ contextTokens: 120_000 })))
    expect(localStorage.getItem('claudinei.ctxAlert.s1')).toBeNull()
    rerender(ui(sess({ contextTokens: 210_000 })))
    expect(banner()).not.toBeNull()
  })
  it('contexto desconhecido (processo reiniciado, compactando) não zera o dispensado', () => {
    const { rerender } = render(ui(sess()))
    fireEvent.click(screen.getByTestId('ctx-alert-dismiss'))
    rerender(ui(sess({ contextTokens: undefined })))
    rerender(ui(sess({ contextTokens: 250_000 })))
    expect(banner()).toBeNull()
    expect(localStorage.getItem('claudinei.ctxAlert.s1')).toBe('warn')
  })
  it('antes de os limites do servidor chegarem, o padrão não zera o dispensado', () => {
    localStorage.setItem('claudinei.ctxAlert.s1', 'warn')
    useStore.setState({ contextAlertLoaded: false })
    render(ui(sess({ contextTokens: 180_000 })))
    expect(localStorage.getItem('claudinei.ctxAlert.s1')).toBe('warn')
    useStore.getState().setContextAlert({ warn: 150_000, danger: 300_000 })
    expect(useStore.getState().contextAlertLoaded).toBe(true)
    expect(banner()).toBeNull()
  })
  it('o dispensado sobrevive a uma recarga', () => {
    render(ui(sess()))
    fireEvent.click(screen.getByTestId('ctx-alert-dismiss'))
    cleanup()
    render(ui(sess()))
    expect(banner()).toBeNull()
  })
  it('Compactar agora envia /compact e esconde a faixa', () => {
    render(ui(sess()))
    fireEvent.click(screen.getByTestId('ctx-alert-compact'))
    expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's1', text: '/compact' })
    expect(banner()).toBeNull()
  })
  it('sessão trabalhando: botão desabilitado e nada enviado', () => {
    render(ui(sess({ status: 'working' })))
    const btn = screen.getByTestId('ctx-alert-compact') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    expect(send).not.toHaveBeenCalled()
  })
  it('Codex sem engineSessionId: botão desabilitado', () => {
    render(ui(sess({ engine: 'codex', engineSessionId: undefined as unknown as string })))
    expect((screen.getByTestId('ctx-alert-compact') as HTMLButtonElement).disabled).toBe(true)
  })
  it('engine sem gestão de contexto ou sessão no terminal: nada', () => {
    render(ui(sess({ engine: 'kimi' })))
    expect(banner()).toBeNull()
    cleanup()
    render(ui(sess({ status: 'in_terminal' })))
    expect(banner()).toBeNull()
  })
  it('limites desligados: nada, mesmo com 500k', () => {
    useStore.getState().setContextAlert({ warn: 0, danger: 0 })
    render(ui(sess({ contextTokens: 500_000 })))
    expect(banner()).toBeNull()
  })
})
