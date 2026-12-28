import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
vi.mock('../notifications', () => ({ notifySessionChange: vi.fn(), notifyQuestion: vi.fn() }))
vi.mock('../branch/api', async (orig) => ({
  ...(await orig<typeof import('../branch/api')>()),
  openSide: vi.fn(),
  sendSide: vi.fn(),
}))
import { openSide, sendSide, type SideInfo } from '../branch/api'
import { asideState, sendAside } from '../branch/aside'
import { useSideStore } from '../branch/sideStore'
import { useColumnStore } from '../browser/columnStore'
import { progressKey, useStore } from '../store'
import type { SessionStatus } from '../types'

/**
 * "À parte": o trecho selecionado vai para a conversa lateral do terminal.
 * Sem lateral, abre uma com ele; com a lateral parada, manda nela; com ela
 * trabalhando, não manda (o menu nem oferece).
 */

const info = (status: SessionStatus, id = 's1'): SideInfo => ({
  id, projectId: 1, engine: 'claude', status, mode: 'native', cutAt: null,
  files: 'no_edit_tools', question: null, openedAt: '2026-12-11T12:00:00Z',
})

const withSide = (status: SessionStatus) =>
  useSideStore.setState({ sides: { [progressKey(1, 'claude')]: { info: info(status), items: [] } } })

const tab = () => {
  const c = useColumnStore.getState()
  return useStore.getState().progressOpen ? c.view : null
}

beforeEach(() => {
  vi.mocked(openSide).mockReset()
  vi.mocked(sendSide).mockReset()
  useStore.setState({ sessions: {}, chat: {}, activeLocalId: undefined, view: 'chat', progressOpen: false })
  useColumnStore.setState({ view: 'progress', previous: null, fullscreen: false, marks: {} })
  useSideStore.setState({ sides: {}, replaceAsk: null, appendRequest: null, readAt: {} })
})
afterEach(() => { vi.restoreAllMocks() })

describe('asideState', () => {
  it('sem lateral, parada ou trabalhando', () => {
    expect(asideState(undefined)).toBe('none')
    expect(asideState({ info: info('idle'), items: [] })).toBe('idle')
    expect(asideState({ info: info('needs_attention'), items: [] })).toBe('idle')
    expect(asideState({ info: info('working'), items: [] })).toBe('busy')
  })
})

describe('sendAside', () => {
  it('sem lateral: abre uma com o texto, sem replace, e a registra no store', async () => {
    vi.mocked(openSide).mockResolvedValue(info('starting', 'nova'))
    await sendAside(1, 'claude', '> trecho\n\nPor quê?')
    expect(openSide).toHaveBeenCalledTimes(1)
    expect(vi.mocked(openSide).mock.calls[0]).toEqual([1, 'claude', '> trecho\n\nPor quê?'])
    expect(sendSide).not.toHaveBeenCalled()
    expect(useSideStore.getState().sides[progressKey(1, 'claude')]?.info.id).toBe('nova')
    expect(tab()).toBe('side')
    // Como no `/side`: fechar a lateral devolve a coluna ao que havia (aqui, fechada).
    expect(useColumnStore.getState().previous).toBe('closed')
  })

  it('sem lateral no store, mas com uma no servidor (409): manda nela, sem substituí-la', async () => {
    vi.mocked(openSide).mockRejectedValue(Object.assign(new Error('já há'), { code: 'side_exists', status: 409 }))
    vi.mocked(sendSide).mockResolvedValue(undefined)
    await sendAside(1, 'claude', 'x')
    expect(openSide).toHaveBeenCalledTimes(1)
    expect(vi.mocked(openSide).mock.calls[0]).toEqual([1, 'claude', 'x'])
    expect(sendSide).toHaveBeenCalledWith(1, 'claude', 'x')
    expect(useSideStore.getState().replaceAsk).toBeNull()
    expect(tab()).toBe('side')
  })

  it('outro erro ao abrir: rejeita, sem mandar e sem mexer na coluna', async () => {
    vi.mocked(openSide).mockRejectedValue(Object.assign(new Error('falhou'), { code: 'no_conversation' }))
    await expect(sendAside(1, 'claude', 'x')).rejects.toThrow('falhou')
    expect(sendSide).not.toHaveBeenCalled()
    expect(tab()).toBeNull()
  })

  it('se o operador mudou de terminal, registra a lateral sem tomar a coluna do novo terminal', async () => {
    useStore.setState({ activeLocalId: 'antes' })
    vi.mocked(openSide).mockResolvedValue(info('starting'))
    const received = sendAside(1, 'claude', 'explique')
    useStore.setState({ activeLocalId: 'depois' })
    await received
    expect(useSideStore.getState().sides[progressKey(1, 'claude')]?.info.id).toBe('s1')
    expect(tab()).toBeNull()
  })

  it('lateral parada: manda nela, sem abrir outra', async () => {
    withSide('idle')
    vi.mocked(sendSide).mockResolvedValue(undefined)
    await sendAside(1, 'claude', 'x')
    expect(sendSide).toHaveBeenCalledWith(1, 'claude', 'x')
    expect(openSide).not.toHaveBeenCalled()
    expect(tab()).toBe('side')
  })

  it('lateral trabalhando: rejeita sem chamar nenhuma rota e sem mexer na coluna', async () => {
    withSide('working')
    await expect(sendAside(1, 'claude', 'x')).rejects.toThrow()
    expect(openSide).not.toHaveBeenCalled()
    expect(sendSide).not.toHaveBeenCalled()
    expect(tab()).toBeNull()
  })

  it('a lateral de outro motor do mesmo terminal não conta', async () => {
    useSideStore.setState({ sides: { [progressKey(1, 'codex')]: { info: { ...info('working'), engine: 'codex' }, items: [] } } })
    vi.mocked(openSide).mockResolvedValue(info('starting'))
    await sendAside(1, 'claude', 'x')
    expect(openSide).toHaveBeenCalledTimes(1)
  })
})
