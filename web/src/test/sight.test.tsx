import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { context, hold, sight } from '../sight'
import { Decisions } from '../components/Decisions'
import { RemotePhone } from '../components/RemoteControl'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { resetJourney } from '../decisionFlow'
import { useWorkflowInbox } from '../workflowInbox'
import type { SessionInfo } from '../types'

/** O jsdom não desenha: aqui, o que está à vista é o que o teste diz que está. */
let visible: (e: Element) => boolean
let brought: Element[]
const initial = useStore.getState()
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 420)) })

beforeEach(() => {
  visible = () => true
  brought = []
  localStorage.clear(); sessionStorage.clear()
  // Cada elemento ocupa o próprio x; o ponto acerta o que está ali (ou, acima de um rodapé, o
  // que vem antes dele), se estiver à vista.
  const all = () => [...document.querySelectorAll('*')]
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const x = all().indexOf(this) * 100
    return { left: x, right: x, width: 0, top: 50, bottom: 50, height: 0, x, y: 50, toJSON: () => ({}) }
  })
  document.elementFromPoint = (x, y) => { const on = all()[Math.floor(x / 100)], e = y < 50 ? on?.closest('footer, .qpanel__foot')?.previousElementSibling : on; return e && visible(e) ? e : document.documentElement }
  Element.prototype.scrollIntoView = function (this: Element) { brought.push(this); visible = () => true }
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); resetJourney(); useStore.setState(initial, true)
  delete (document as Partial<Document>).elementFromPoint
  delete (Element.prototype as Partial<Element>).scrollIntoView
  for (const k of ['showModal', 'close']) Reflect.deleteProperty(HTMLDialogElement.prototype, k)
})

describe('a regra comum', () => {
  const setup = () => {
    document.body.innerHTML = '<main><span data-told="Confira e acione de novo."></span><div class="card"><p>pedido</p><input type="checkbox"><textarea></textarea><textarea class="pcard__deny"></textarea><footer><button>sim</button></footer></div><button class="fora">outro</button></main>'
    const root = document.querySelector('main')!, done = vi.fn()
    root.querySelector('footer button')!.addEventListener('click', done)
    return { root, done, free: sight(root, '.card', () => true), yes: root.querySelector<HTMLElement>('footer button')!, told: root.querySelector('[data-told]')! }
  }
  afterEach(() => { document.body.innerHTML = '' })

  it('fora da vista só traz, avisa e espera; depois, o gesto passa uma vez por gesto', async () => {
    const { done, yes, told, root } = setup()
    visible = (e) => e !== yes
    yes.click()
    expect(done).not.toHaveBeenCalled()
    expect(brought[0].className).toBe('card')
    expect(told.textContent).toBe('Confira e acione de novo.')
    yes.click()
    expect(done).not.toHaveBeenCalled()
    await wait()
    expect(root.dataset.settling).toBeUndefined()
    yes.click()
    expect(done).toHaveBeenCalledTimes(1)
    expect(told.textContent).toBe('')
  })

  it('cortado pela borda, o botão ainda não está à vista; com o ponteiro em cima dele, está', () => {
    const { root, done, yes } = setup(), plain = document.elementFromPoint
    vi.spyOn(yes, 'getBoundingClientRect').mockImplementation(() => ({ left: 900, right: 940, width: 40, top: 100, bottom: 140, height: 40, x: 900, y: 100, toJSON: () => ({}) }))
    // Só os 24 px de cima aparecem.
    document.elementFromPoint = (x, y) => x >= 900 && x <= 940 && y >= 100 && y <= 124 ? yes : y < 100 ? root.querySelector('p') : plain.call(document, 0, 0)
    fireEvent.click(yes, { detail: 1, clientX: 910, clientY: 110 })
    expect(done).toHaveBeenCalledTimes(1)
    yes.click()
    expect(done).toHaveBeenCalledTimes(1)
    expect(brought).toContain(yes)
  })

  it('o que não é pedido, marcar opção e o motivo da negativa não passam por ela', () => {
    const { root } = setup(), other = vi.fn()
    visible = () => false
    root.querySelector('.fora')!.addEventListener('click', other)
    fireEvent.click(root.querySelector('.fora')!)
    expect(other).toHaveBeenCalledTimes(1)
    fireEvent.click(root.querySelector('input')!)
    expect(root.querySelector('input')!.checked).toBe(true)
    expect(fireEvent.keyDown(root.querySelector('.pcard__deny')!, { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(root.querySelector('textarea')!, { key: 'Enter' })).toBe(false)
  })

  it('solta os ouvintes ao sair da tela, e uma espera nova não acaba junto com a antiga', async () => {
    const { root, free, done, yes } = setup()
    hold(root)
    await new Promise((r) => setTimeout(r, 250))
    hold(root)
    await new Promise((r) => setTimeout(r, 250))
    expect(root.dataset.settling).toBeDefined()
    free()
    visible = () => false
    yes.click()
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('as ações só valem com o fim do pedido, logo acima delas, à vista', () => {
    const { root, yes } = setup(), card = root.querySelector('.card')!
    expect(context(card, yes)).toBe(true)
    visible = (e) => !card.contains(e)
    expect(context(card, yes)).toBe(false)
    expect(context(card, card.querySelector('textarea')!)).toBe(true)
  })
})

describe('nas telas', () => {
  const at = Date.now()
  const session: SessionInfo = { localId: 's', projectId: 1, status: 'working', engine: 'claude', tabId: 'r', generation: 'g', engineSessionId: 'e', updatedAt: '',
    pendingPermissions: [{ requestId: 'p', toolUseId: 't', toolName: 'Bash', input: { command: 'ls' }, rules: [], createdAt: at, expiresAt: at + 90_000 }] }

  it('Precisa de mim: a licença fora da vista não sai, e depois sai uma vez', async () => {
    useStore.setState({ me: { setupRequired: false, id: 1, username: 'u', isAdmin: true }, authStatus: 'ready', view: 'dashboard', sessions: { s: session },
      projects: [{ id: 1, name: 'Alpha', path: '/p', color: '#fff', icon: '📁' }], decisions: {}, terminalStates: {} } as never)
    const send = vi.fn()
    render(<WsContext.Provider value={{ send }}><Decisions /></WsContext.Provider>)
    fireEvent.click(screen.getByText('Responder aqui'))
    await wait()
    const yes = screen.getByRole('button', { name: 'Permitir uma vez' })
    yes.focus()
    visible = (e) => !yes.contains(e)
    fireEvent.click(yes)
    expect(send).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(yes)
    await wait()
    fireEvent.click(yes)
    fireEvent.click(yes)
    expect(send.mock.calls.map(([m]) => [m.requestId, m.decision])).toEqual([['p', 'once']])
  })

  it('Precisa de mim: só a troca de pedidos pausa; o que muda dentro de um deles, como um anexo, não', async () => {
    const more = (id: string) => ({ ...session, localId: id, pendingPermissions: [{ ...session.pendingPermissions![0], requestId: id }] })
    useStore.setState({ me: { setupRequired: false, id: 1, username: 'u', isAdmin: true }, authStatus: 'ready', view: 'dashboard', sessions: { s: session },
      projects: [{ id: 1, name: 'Alpha', path: '/p', color: '#fff', icon: '📁' }], decisions: {}, terminalStates: {} } as never)
    render(<Decisions />)
    fireEvent.click(screen.getByText('Responder aqui'))
    await wait()
    const root = document.querySelector<HTMLElement>('.decisions')!
    await act(async () => { root.querySelector('.qpanel__body')!.append(document.createElement('li')) })
    expect(root.dataset.settling).toBeUndefined()
    await act(async () => { useStore.setState({ sessions: { s: session, z: more('z') } } as never) })
    expect(root.dataset.settling).toBeDefined()
    await wait()
    expect(root.dataset.settling).toBeUndefined()
  })

  it('Precisa de mim: um pedido sem título próprio, como revisar um script, também passa pela regra', async () => {
    useStore.setState({ me: { setupRequired: false, id: 1, username: 'u', isAdmin: true }, authStatus: 'ready', view: 'dashboard', sessions: {}, projects: [{ id: 1, name: 'Alpha', path: '/p', color: '#fff', icon: '📁' }], decisions: {}, terminalStates: {} } as never)
    useWorkflowInbox.setState({ owner: 1, open: 'k', items: [{ project: 1, key: 'k', label: 'Script novo', draft: 'd', hash: 'h' }] })
    render(<Decisions />)
    const review = await screen.findByText('Revisar código', { selector: '.decision-detail button' }), press = vi.fn()
    await wait()
    review.addEventListener('click', press)
    visible = (e) => e !== review
    fireEvent.click(review)
    expect(press).not.toHaveBeenCalled()
    await wait()
    fireEvent.click(review)
    expect(press).toHaveBeenCalledTimes(1)
    act(() => useWorkflowInbox.setState({ owner: undefined, open: undefined, items: [] }))
  })

  it('controle remoto: a licença espera o toque que a abriu passar e o comando estar à vista', async () => {
    Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false } })
    sessionStorage.setItem('claudinei.remote', 'pareamento')
    const sent: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, opts) => {
      const b = JSON.parse(String(opts?.body))
      if (b.action !== 'read') { sent.push(b.action + ' ' + b.decision); return Response.json({}) }
      return Response.json({ selected: 'a', revision: 1, expires: Date.now() + 99999, targets: [{ localId: 'a', name: 'A', engine: 'claude', status: 'working', blocked: true }],
        controls: { ready: false, models: [], efforts: [], permission: sent.length ? undefined : { requestId: 'p1', tool: 'Bash', input: 'ls', expiresAt: Date.now() + 60000 } } })
    })
    render(<RemotePhone />)
    fireEvent.click(await screen.findByText('Permissão'))
    const yes = screen.getByText('Permitir uma vez')
    fireEvent.click(yes)
    expect(sent).toEqual([])
    await wait()
    const command = screen.getByText('ls')
    visible = (e) => !e.contains(command)
    fireEvent.click(yes)
    expect(sent).toEqual([])
    await wait()
    await act(async () => { fireEvent.click(yes) })
    expect(sent).toEqual(['permission once'])
  })
})
