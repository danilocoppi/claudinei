import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, createEvent, act, waitFor } from '@testing-library/react'
import { useRef } from 'react'

vi.mock('../marks/api', () => ({
  fetchMarks: vi.fn(),
  createMark: vi.fn(),
  patchMark: vi.fn(),
  deleteMark: vi.fn(),
}))

import i18n from '../i18n'
import { MessageBlock } from '../components/MessageBlock'
import { SelectionMenu } from '../components/SelectionMenu'
import { useSelectionMenu } from '../chat/useSelectionMenu'
import { useStore } from '../store'
import { useColumnStore } from '../browser/columnStore'
import { anchorMark } from '../marks/useMarks'
import { createMark, deleteMark, patchMark } from '../marks/api'
import type { ChatItem, OperatorMark, SessionInfo } from '../types'

/**
 * Marcas pelo menu do trecho: Adicionar às pendências, Feito e Feito e avisar
 * num trecho sem marca (só numa mensagem); Feito, Reabrir e Remover num trecho
 * já marcado, inclusive pelo clique direito sem seleção sobre a pintura; e o
 * contador de marcas no pé da mensagem, que abre o Acompanhamento.
 */

const sess = (o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId: 'c1', projectId: 1, status: 'idle', engineSessionId: 'conv-1', engine: 'claude', updatedAt: 'x', ...o,
})

let seq = 0
const marca = (over: Partial<OperatorMark> = {}): OperatorMark => ({
  id: ++seq, projectId: 1, engine: 'claude', engineSessionId: 'conv-1', pos: 20,
  quote: 'trecho marcado', prefix: '', suffix: '', origin: 'message', state: 'open',
  everOpen: true, createdAt: '2026-12-11T10:00:00.000Z', doneAt: null, ...over,
})

const assistant = (text: string, key?: string): ChatItem => ({ kind: 'assistant_text', text, key })

/** A conversa principal, com as entradas confirmadas nas posições 20, 21, ... */
function Harness({ items }: { items: ChatItem[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const { menu, close } = useSelectionMenu(ref, 'c1')
  return (
    <>
      <div ref={ref} data-testid="scroller">
        {items.map((it, i) => (
          <div key={i} className="chat-entry" data-key={it.key ?? `p${20 + i}`}>
            <MessageBlock item={it} currentLocalId="c1" />
          </div>
        ))}
      </div>
      {menu && <SelectionMenu state={menu} localId="c1" onClose={close} />}
    </>
  )
}

function textNode(needle: string): Text {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.includes(needle)) return n as Text
  throw new Error(`texto não achado: ${needle}`)
}

function selectRange(startNode: Node, startOffset: number, endNode: Node, endOffset: number) {
  const sel = window.getSelection() as Selection
  sel.removeAllRanges()
  const r = document.createRange()
  r.setStart(startNode, startOffset)
  r.setEnd(endNode, endOffset)
  sel.addRange(r)
}

function selectText(needle: string): Text {
  const node = textNode(needle)
  const at = node.data.indexOf(needle)
  selectRange(node, at, node, at + needle.length)
  return node
}

function rightClick(target: Node, x = 40, y = 10): boolean {
  const ev = createEvent.contextMenu(target, { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true })
  fireEvent(target, ev)
  return ev.defaultPrevented
}

const menuEl = () => screen.queryByRole('menu')
const item = (name: string | RegExp) => screen.getByRole('menuitem', { name })
const labels = () => screen.getAllByRole('menuitem').map((el) => el.textContent)
const MARK_ITEMS = ['Adicionar às pendências', 'Feito', 'Feito e avisar']

/**
 * O jsdom não mede texto: o `Range` cujo texto é `quote` ocupa o retângulo
 * (0,0)–(100,20) da tela; os outros, nenhum.
 */
function layoutQuote(quote: string) {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range) {
      return this.toString() === quote ? [{ left: 0, right: 100, top: 0, bottom: 20, width: 100, height: 20 }] : []
    },
  })
}

beforeEach(async () => {
  await i18n.changeLanguage('pt-BR')
  vi.mocked(createMark).mockReset()
  vi.mocked(patchMark).mockReset()
  vi.mocked(deleteMark).mockReset()
  useStore.setState({ sessions: { c1: sess() }, chat: {}, activeLocalId: 'c1', fieldRequests: {}, marks: {}, progressOpen: false })
  useColumnStore.setState({ view: 'browser', previous: null, fullscreen: false, marks: {} })
})
afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
  delete (Range.prototype as { getClientRects?: unknown }).getClientRects
})

describe('ações de marca num trecho sem marca', () => {
  it('seleção numa mensagem só: as três ações de marca no fim, depois de um separador', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    rightClick(selectText('resposta'))
    expect(labels().slice(-3)).toEqual(MARK_ITEMS)
    expect(menuEl()!.querySelectorAll('.sess-pop__sep')).toHaveLength(3)
  })

  it('seleção em duas mensagens: nenhuma ação de marca', () => {
    render(<Harness items={[assistant('Primeira resposta.'), assistant('Segunda resposta.')]} />)
    selectRange(textNode('Primeira'), 3, textNode('Segunda'), 4)
    rightClick(textNode('Segunda'))
    for (const name of [...MARK_ITEMS, 'Reabrir', 'Remover marca']) {
      expect(screen.queryByRole('menuitem', { name }), name).toBeNull()
    }
  })

  it('Adicionar às pendências: cria a marca aberta com o pos da entrada e o contexto, e fecha', async () => {
    vi.mocked(createMark).mockResolvedValue(marca())
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    rightClick(selectText('resposta'))
    fireEvent.click(item('Adicionar às pendências'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(createMark).toHaveBeenCalledWith(1, {
      engine: 'claude', engineSessionId: 'conv-1', pos: 20, quote: 'resposta',
      prefix: 'Uma ', suffix: ' qualquer.', origin: 'message', state: 'open',
    })
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('mensagem ao vivo (sem posição): a marca nasce com pos nulo', async () => {
    vi.mocked(createMark).mockResolvedValue(marca())
    render(<Harness items={[assistant('Uma resposta qualquer.', 'l3')]} />)
    rightClick(selectText('resposta'))
    fireEvent.click(item('Feito'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(createMark).toHaveBeenCalledWith(1, expect.objectContaining({ pos: null, state: 'done' }))
  })

  it('Feito e avisar: cria a marca feita e pede o envio como o Enter', async () => {
    vi.mocked(createMark).mockResolvedValue(marca({ state: 'done' }))
    render(<Harness items={[assistant('Rode o x agora.')]} />)
    rightClick(selectText('x'))
    fireEvent.click(item('Feito e avisar'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(createMark).toHaveBeenCalledWith(1, expect.objectContaining({ quote: 'x', state: 'done', pos: 20 }))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'send', text: 'Feito: x', mode: 'enter' })
  })

  it('terminal parado: Feito e avisar desligado com o motivo; marcar segue', () => {
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    rightClick(selectText('resposta'))
    expect(item('Feito e avisar').getAttribute('aria-disabled')).toBe('true')
    expect(item('Feito e avisar').getAttribute('title')).toBe('Este terminal não está recebendo mensagens')
    expect(item('Adicionar às pendências').getAttribute('aria-disabled')).toBeNull()
    expect(item('Feito').getAttribute('aria-disabled')).toBeNull()
  })

  it('conversa sem engineSessionId: as três ações de marca desligadas com o motivo', () => {
    useStore.setState({ sessions: { c1: sess({ engineSessionId: null }) } })
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    rightClick(selectText('resposta'))
    for (const nome of MARK_ITEMS) {
      expect(item(nome).getAttribute('aria-disabled')).toBe('true')
      expect(item(nome).getAttribute('title')).toBe('A conversa ainda não começou')
    }
    fireEvent.click(item('Adicionar às pendências'))
    expect(createMark).not.toHaveBeenCalled()
    // As outras ações seguem.
    expect(item('Explicar melhor').getAttribute('aria-disabled')).toBeNull()
  })

  it('falha ao criar: o menu fica aberto com o erro e nada é enviado', async () => {
    vi.mocked(createMark).mockRejectedValue(new Error('falhou a rede'))
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    rightClick(selectText('resposta'))
    fireEvent.click(item('Feito e avisar'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Não deu para marcar o trecho: falhou a rede')
    expect(menuEl()).not.toBeNull()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })
})

describe('trecho já marcado', () => {
  it('seleção dentro de uma marca aberta: Feito, Feito e avisar e Remover; Feito muda o estado', async () => {
    const m = marca({ quote: 'trecho marcado', prefix: 'Um ', suffix: ' aqui.' })
    useStore.getState().setMarks(1, 'claude', [m])
    vi.mocked(patchMark).mockResolvedValue({ ...m, state: 'done' })
    render(<Harness items={[assistant('Um trecho marcado aqui.')]} />)
    rightClick(selectText('marcado'))
    expect(labels().slice(-3)).toEqual(['Feito', 'Feito e avisar', 'Remover marca'])
    expect(screen.queryByRole('menuitem', { name: 'Adicionar às pendências' })).toBeNull()
    fireEvent.click(item('Feito'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(patchMark).toHaveBeenCalledWith(1, m.id, { state: 'done' })
    expect(createMark).not.toHaveBeenCalled()
  })

  it('Feito e avisar numa marca aberta: avisa com o trecho da marca', async () => {
    const m = marca({ quote: 'trecho marcado' })
    useStore.getState().setMarks(1, 'claude', [m])
    vi.mocked(patchMark).mockResolvedValue({ ...m, state: 'done' })
    render(<Harness items={[assistant('Um trecho marcado aqui.')]} />)
    rightClick(selectText('trecho marcado'))
    fireEvent.click(item('Feito e avisar'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(patchMark).toHaveBeenCalledWith(1, m.id, { state: 'done' })
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'send', text: 'Feito: trecho marcado', mode: 'enter' })
  })

  it('marca de outra mensagem não conta', () => {
    useStore.getState().setMarks(1, 'claude', [marca({ pos: 99 })])
    render(<Harness items={[assistant('Um trecho marcado aqui.')]} />)
    rightClick(selectText('marcado'))
    expect(labels().slice(-3)).toEqual(MARK_ITEMS)
  })

  it('clique direito sem seleção sobre uma marca feita: abre o menu dela, com Reabrir e Remover', async () => {
    const m = marca({ state: 'done' })
    useStore.getState().setMarks(1, 'claude', [m])
    layoutQuote('trecho marcado')
    vi.mocked(patchMark).mockResolvedValue(m)
    render(<Harness items={[assistant('Um trecho marcado aqui.')]} />)
    expect(rightClick(textNode('marcado'), 40, 10)).toBe(true)
    expect(labels().slice(-2)).toEqual(['Reabrir', 'Remover marca'])
    expect(screen.queryByRole('menuitem', { name: 'Feito' })).toBeNull()
    fireEvent.click(item('Reabrir'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(patchMark).toHaveBeenCalledWith(1, m.id, { reopen: true })
  })

  it('Remover marca apaga a marca', async () => {
    const m = marca({ state: 'done' })
    useStore.getState().setMarks(1, 'claude', [m])
    layoutQuote('trecho marcado')
    vi.mocked(deleteMark).mockResolvedValue(undefined)
    render(<Harness items={[assistant('Um trecho marcado aqui.')]} />)
    rightClick(textNode('marcado'), 40, 10)
    fireEvent.click(item('Remover marca'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(deleteMark).toHaveBeenCalledWith(1, m.id)
  })

  it('clique direito sem seleção fora da marca: menu nativo', () => {
    useStore.getState().setMarks(1, 'claude', [marca({ state: 'done' })])
    layoutQuote('trecho marcado')
    render(<Harness items={[assistant('Um trecho marcado aqui.')]} />)
    expect(rightClick(textNode('marcado'), 300, 10)).toBe(false)
    expect(menuEl()).toBeNull()
  })
})

describe('contador de marcas na mensagem', () => {
  const block = (key = 'p20') => (
    <div className="chat-entry" data-key={key}><MessageBlock item={assistant('Uma resposta.', key)} currentLocalId="c1" /></div>
  )

  it('abertas e feitas, omitindo o zero; nada sem marcas', () => {
    useStore.getState().setMarks(1, 'claude', [marca(), marca({ state: 'done' }), marca({ state: 'done' })])
    const { rerender } = render(block())
    expect(screen.getByRole('button', { name: /marcas/i }).textContent).toBe('○ 1 · ✓ 2')
    act(() => { useStore.getState().setMarks(1, 'claude', [marca({ state: 'done' })]) })
    expect(screen.getByRole('button', { name: /marcas/i }).textContent).toBe('✓ 1')
    rerender(block('p21'))
    expect(screen.queryByRole('button', { name: /marcas/i })).toBeNull()
  })

  it('clique no contador abre o Acompanhamento', () => {
    useStore.getState().setMarks(1, 'claude', [marca()])
    render(block())
    fireEvent.click(screen.getByRole('button', { name: /marcas/i }))
    expect(useColumnStore.getState().view).toBe('progress')
    expect(useStore.getState().progressOpen).toBe(true)
  })
})

it('confirma a posição da marca pela chave mesmo com o texto intermediário desmontado', async () => {
  const live = ['primeira', 'marcar esta', 'final'].map((t,i) => assistant(t, 'l' + i))
  useStore.setState({ chat: { c1: live }, historyCursor: {} })
  const m = marca({ pos: null, quote: 'marcar esta' })
  vi.mocked(createMark).mockResolvedValue(m)
  vi.mocked(patchMark).mockResolvedValue({ ...m, pos: 11 })
  const view = render(<Harness items={live} />)
  rightClick(selectText('marcar esta'))
  fireEvent.click(item('Adicionar às pendências'))
  await waitFor(() => expect(menuEl()).toBeNull())
  // A pintura encontrou a mesma frase em uma entrada anterior.
  anchorMark(1, m.id, 5)
  expect(patchMark).not.toHaveBeenCalled()
  view.rerender(<Harness items={[]} />)
  act(() => useStore.getState().setHistoryTail('c1', { before: 0, atStart: true, events:
    ['primeira', 'marcar esta', 'final'].map((text,i) => ({ kind: 'assistant', pos: i + 10, raw: {},
      message: { role: 'assistant', content: [{ type: 'text', text }] } })) }, 'conv-1'))
  await waitFor(() => expect(patchMark).toHaveBeenCalledWith(1, m.id, { pos: 11 }))
})

it('aceita confirmação anterior à resposta do POST e ignora a de outra conversa', async () => {
  for (const conv of ['conv-1', 'outra']) {
    useStore.setState({ chat: { c1: [assistant('passo', 'l7')] },
      historyCursor: { c1: { before: 0, atStart: true, conv: 'conv-1' } } })
    const m = marca({ pos: null, quote: 'passo' })
    let finish!: (value: OperatorMark) => void
    vi.mocked(createMark).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    vi.mocked(patchMark).mockResolvedValue({ ...m, pos: 0 })
    const view = render(<Harness items={[assistant('passo', 'l7')]} />)
    rightClick(selectText('passo'))
    fireEvent.click(item('Adicionar às pendências'))
    act(() => useStore.getState().setHistoryTail('c1', { before: 0, atStart: true, events: [
      { kind: 'assistant', pos: 0, raw: {}, message: { role: 'assistant', content: [{ type: 'text', text: 'passo' }] } },
    ] }, conv))
    await act(async () => finish(m))
    if (conv === 'conv-1') expect(patchMark).toHaveBeenCalledWith(1, m.id, { pos: 0 })
    expect(patchMark).toHaveBeenCalledTimes(1)
    view.unmount()
  }
})
