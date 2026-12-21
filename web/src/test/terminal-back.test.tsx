import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { act, render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../api', () => ({
  openTerminal: vi.fn(async () => ({ token: 'tk', wsUrl: 'ws://x' })),
  closeTerminal: vi.fn(async () => undefined),
  reviveSession: vi.fn(async () => ({ localId: 's1', status: 'idle' })),
}))
vi.mock('@xterm/xterm', () => ({ Terminal: vi.fn(() => ({ options: {}, open: vi.fn(), write: vi.fn(), dispose: vi.fn(), onData: vi.fn(() => ({ dispose: vi.fn() })), loadAddon: vi.fn(), focus: vi.fn() })) }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: vi.fn(() => ({ fit: vi.fn(), proposeDimensions: vi.fn() })) }))

class FakeWebSocket {
  static OPEN = 1
  readyState = 0
  binaryType = ''
  onopen: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: (() => void) | null = null
  send = vi.fn()
  close = vi.fn()
  constructor(_url: string) {}
}

import { TerminalView } from '../components/TerminalView'
import { openTerminal, closeTerminal, reviveSession } from '../api'
import { useStore } from '../store'

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket)
  useStore.setState({ view: 'terminal', activeLocalId: 's1', sessions: { s1: { localId: 's1', projectId: 1, status: 'in_terminal' } as never }, chat: {}, unread: {}, streaming: {}, historyLoadedFor: {} })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('atualiza a paleta sem recriar a sessão ou reabrir o transporte', async () => {
  const previous = useStore.getState().appearance
  const style = document.documentElement.style
  style.setProperty('--bg', '#051316')
  style.setProperty('--accent', '#47f5c8')
  try {
    render(<TerminalView />)
    await waitFor(() => expect(openTerminal).toHaveBeenCalledTimes(1))
    const term = vi.mocked(Terminal).mock.results[0].value
    act(() => useStore.setState({ appearance: { ...previous, theme: 'circuito' } }))
    expect(term.options.theme).toMatchObject({ background:'#051316',cursor:'#47f5c8' })
    expect(term.options.minimumContrastRatio).toBe(4.5)
    act(() => useStore.setState({ appearance: previous }))
    expect(term.options.theme).toEqual({ background:'#0b1020' })
    expect(term.options.minimumContrastRatio).toBe(1)
    expect(Terminal).toHaveBeenCalledTimes(1)
    expect(openTerminal).toHaveBeenCalledTimes(1)
    expect(term.dispose).not.toHaveBeenCalled()
  } finally {
    style.removeProperty('--bg')
    style.removeProperty('--accent')
  }
})

describe('voltar ao chat', () => {
  it('fecha o terminal, revive a sessão e navega para o chat', async () => {
    render(<TerminalView />)
    fireEvent.click(screen.getByText('← Voltar ao chat'))
    await waitFor(() => expect(useStore.getState().view).toBe('chat'))
    expect(closeTerminal).toHaveBeenCalledWith('s1')
    expect(reviveSession).toHaveBeenCalledWith('s1')
    expect(useStore.getState().activeLocalId).toBe('s1')
  })

  it('revive falhando ainda navega para o chat (fallback: botão Reviver lá)', async () => {
    ;(reviveSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('já viva'))
    render(<TerminalView />)
    fireEvent.click(screen.getByText('← Voltar ao chat'))
    await waitFor(() => expect(useStore.getState().view).toBe('chat'))
  })
})
