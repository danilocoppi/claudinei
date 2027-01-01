import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { RightColumn } from '../browser/RightColumn'
import { columnHidesChat, setRoom, useChatLayoutClass, useColumnStore } from '../browser/columnStore'
import { agentOpened, covers } from '../browser/columnModel'
import { useBrowserStore } from '../browser/browserStore'
import { useSideStore } from '../branch/sideStore'
import { useStore } from '../store'

vi.mock('../components/ProgressColumn', () => ({ ProgressColumn: () => <div className="progress__body">lista</div> }))
vi.mock('../components/SideColumn', () => ({ SideColumn: () => <textarea aria-label="campo da lateral" /> }))
vi.mock('../browser/BrowserColumn', () => ({ BrowserColumn: () => <div>tela</div> }))

const session = (localId: string, projectId: number, more = {}) => ({ localId, projectId, status: 'idle', engineSessionId: localId, updatedAt: 'x', engine: 'claude', ...more })
let area = 515
beforeEach(() => {
  localStorage.clear(); area = 515
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) { return this.classList.contains('chat-layout') ? area : 0 })
  useSideStore.setState({ sides: {}, replaceAsk: null, appendRequest: null, readAt: {} })
  useBrowserStore.setState({ tabs: {}, failed: {} })
  useColumnStore.setState({ view: 'progress', previous: null, fullscreen: false, marks: {}, widths: {}, area: 0, phone: false, front: null })
  useStore.setState({ authStatus: 'ready', progressOpen: true, view: 'chat', activeLocalId: 'a', projects: [{ id: 1, name: 'Loja' }, { id: 2, name: 'Site' }] as any,
    sessions: { a: session('a', 1), b: session('b', 2) } as any })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

function Chat({ project = 1, id = 'a' }) {
  return <div className={useChatLayoutClass(project, 'claude')}><div className="chat-main"><button>abrir</button></div><RightColumn projectId={project} engine="claude" localId={id} /></div>
}
const column = () => document.querySelector<HTMLElement>('.right-column')
const store = () => useColumnStore.getState()

describe('coluna onde não cabe ao lado da conversa', () => {
  it('o limite deixa 320 px à conversa e o mínimo de cada vista', () => {
    expect([covers('side', 599), covers('side', 600), covers('browser', 679), covers('browser', 680), covers('side', 0)]).toEqual([true, false, true, false, false])
  })
  it('entrar no terminal mostra a conversa, mesmo com a coluna lembrada aberta; pedida, ela cobre', () => {
    render(<Chat />)
    expect(column()).toBeNull()
    expect(useStore.getState().progressOpen).toBe(true)
    act(() => store().toggleView('progress'))
    expect(column()!.className).toContain('right-column--over')
    expect(document.querySelector('.chat-layout')!.className).toBe('chat-layout chat-layout--column-over chat-layout--over-progress')
    expect(column()!.textContent).toContain('Loja')
  })
  it('Conversa volta, com o foco em quem abriu; por cima não há × nem tela cheia', async () => {
    render(<Chat />)
    const opener = screen.getByText('abrir')
    opener.focus()
    act(() => store().toggleView('progress'))
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Acompanhamento' }))
    expect(screen.queryByRole('button', { name: 'Fechar a coluna' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Tela cheia' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Voltar à conversa' }))
    expect(column()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })
  it('a volta avisa quando a conversa está parada à espera de quem olha a coluna', () => {
    useStore.setState({ sessions: { a: session('a', 1, { pendingPermissions: [{}] }) } as any })
    render(<Chat />)
    act(() => store().toggleView('progress'))
    expect(screen.getByRole('button', { name: /Voltar à conversa · ela espera você/ })).toBeTruthy()
  })
  it('trocar de terminal mostra a conversa do outro, e a do primeiro ao voltar', () => {
    const view = render(<Chat />)
    act(() => store().toggleView('progress'))
    act(() => useStore.setState({ activeLocalId: 'b' })); view.rerender(<Chat project={2} id="b" />)
    expect(column()).toBeNull()
    act(() => useStore.setState({ activeLocalId: 'a' })); view.rerender(<Chat />)
    expect(column()).toBeNull()
  })
  it('estreitar a janela fica com a conversa; alargar traz a coluna de volta ao lado', () => {
    area = 1200
    render(<Chat />)
    act(() => store().selectView('progress'))
    expect(column()!.className).toBe('right-column')
    act(() => setRoom({ area: 515 }))
    expect(column()).toBeNull()
    act(() => setRoom({ area: 1200 }))
    expect(column()!.className).toBe('right-column')
  })
  it('o agente abrir o navegador só marca a aba: não cobre quem lê ou digita', () => {
    render(<Chat />)
    act(() => { useBrowserStore.setState({ tabs: { '1:claude': true } }); store().agentOpened() })
    expect(column()).toBeNull()
    expect(store().marks['1:claude']).toEqual(['browser'])
    expect(agentOpened({ open: false, view: 'progress', previous: null, fullscreen: false, marked: [] })).toMatchObject({ open: true, view: 'browser' })
  })
  it('tela cheia lembrada do computador não conta: por cima, a conversa continua montada', () => {
    useColumnStore.setState({ fullscreen: true })
    render(<Chat />)
    act(() => store().toggleView('progress'))
    expect(columnHidesChat()).toBe('over')
    expect(document.querySelector('.chat-layout')!.className).not.toContain('column-full')
  })
})
