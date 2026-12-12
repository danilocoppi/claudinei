import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, createEvent, act } from '@testing-library/react'
import { useRef } from 'react'

vi.mock('../chat/selection', async (importOriginal) => {
  const real = await importOriginal<typeof import('../chat/selection')>()
  return { ...real, readChatSelection: vi.fn(real.readChatSelection) }
})

import i18n from '../i18n'
import { MessageBlock } from '../components/MessageBlock'
import { SelectionMenu } from '../components/SelectionMenu'
import { SelectionBar, placeSelectionBar } from '../components/SelectionBar'
import { useSelectionMenu } from '../chat/useSelectionMenu'
import { readChatSelection } from '../chat/selection'
import { useStore } from '../store'
import { useRefChips } from '../chat/refChips'
import type { ChatItem, SessionInfo } from '../types'

/**
 * Barrinha de ações na seleção por toque: só com ponteiro grosso, depois de a
 * seleção assentar por 300 ms, com Citar, Conversar sobre, Explicar e Mais.
 */

const sess = (o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId: 'c1', projectId: 1, status: 'idle', engineSessionId: 'c', engine: 'claude', updatedAt: 'x', ...o,
})
const assistant = (text: string): ChatItem => ({ kind: 'assistant_text', text })
const operator = (text: string): ChatItem => ({ kind: 'user_text', text })

/** Como o ChatView liga o hook, o menu e a barrinha. */
function Harness({ items, localId = 'c1' }: { items: ChatItem[]; localId?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const { menu, open, close, bar, closeBar } = useSelectionMenu(ref, localId)
  return (
    <>
      <div ref={ref} data-testid="scroller">
        {items.map((it, i) => (
          <div key={i} className="chat-entry" data-key={`k${i}`}><MessageBlock item={it} currentLocalId={localId} /></div>
        ))}
      </div>
      <p data-testid="outside">Texto fora da conversa.</p>
      {menu && <SelectionMenu state={menu} localId={localId} onClose={close} />}
      {bar && <SelectionBar state={bar} localId={localId} onClose={closeBar} onMore={open} />}
    </>
  )
}

function textNode(needle: string, within: ParentNode = document.body): Text {
  const walker = document.createTreeWalker(within as Node, NodeFilter.SHOW_TEXT)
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

/** Seleciona `needle` e avisa o documento, como o navegador faz a cada passo do arrasto. */
function selectText(needle: string, within?: ParentNode) {
  const node = textNode(needle, within)
  const at = node.data.indexOf(needle)
  selectRange(node, at, node, at + needle.length)
  selectionChanged()
}

function selectionChanged() {
  act(() => { document.dispatchEvent(new Event('selectionchange')) })
}

function clearSelection() {
  window.getSelection()?.removeAllRanges()
  selectionChanged()
}

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const barEl = () => screen.queryByRole('toolbar')
const barButtons = () => [...barEl()!.querySelectorAll('button')].map((b) => b.textContent)
const button = (name: string) => screen.getByRole('button', { name })

/** `matchMedia` que responde `pointer: coarse` conforme `coarse`. */
function fakePointer(coarse: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query === '(pointer: coarse)' ? coarse : false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

const realMatchMedia = window.matchMedia

beforeEach(async () => {
  await i18n.changeLanguage('pt-BR')
  vi.useFakeTimers()
  vi.mocked(readChatSelection).mockClear()
  useStore.setState({ sessions: { c1: sess(), c2: sess({ localId: 'c2' }) }, chat: {}, activeLocalId: 'c1', fieldRequests: {}, progressOpen: false })
  useRefChips.setState({ chips: {} })
  fakePointer(true)
})
afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
  vi.useRealTimers()
  window.matchMedia = realMatchMedia
})

describe('quando aparece', () => {
  it('toque + seleção numa mensagem: a barrinha vem depois de 300 ms, não antes', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    wait(299)
    expect(barEl()).toBeNull()
    wait(1)
    expect(barEl()).not.toBeNull()
    expect(barButtons()).toEqual(['Citar', 'Conversar sobre', 'Explicar', 'Mais'])
  })

  it('arrastar a seleção reinicia a espera e lê a seleção uma vez só, quando assenta', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    for (const needle of ['re', 'resp', 'respos', 'resposta']) {
      selectText(needle)
      wait(200)
    }
    expect(barEl()).toBeNull()
    expect(readChatSelection).not.toHaveBeenCalled()
    wait(100)
    expect(barEl()).not.toBeNull()
    expect(readChatSelection).toHaveBeenCalledTimes(1)
  })

  it('mouse (ponteiro fino): nunca aparece e nem escuta selectionchange', () => {
    fakePointer(false)
    const add = vi.spyOn(document, 'addEventListener')
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    wait(1000)
    expect(barEl()).toBeNull()
    expect(add.mock.calls.some(([type]) => type === 'selectionchange')).toBe(false)
    add.mockRestore()
  })

  it('seleção fora da conversa: nada, e sem ler a conversa', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('fora', screen.getByTestId('outside'))
    wait(300)
    expect(barEl()).toBeNull()
    expect(readChatSelection).not.toHaveBeenCalled()
  })
})

describe('quando some', () => {
  it('seleção limpa: some', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    wait(300)
    expect(barEl()).not.toBeNull()
    clearSelection()
    wait(300)
    expect(barEl()).toBeNull()
  })

  it('a conversa rola: some; a seleção que fica traz a barrinha de volta quando a rolagem para', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    wait(300)
    act(() => { fireEvent.scroll(screen.getByTestId('scroller')) })
    expect(barEl()).toBeNull()
    wait(300)
    expect(barEl()).not.toBeNull()
    // Reaproveita o trecho lido: rolar não relê a conversa.
    expect(readChatSelection).toHaveBeenCalledTimes(1)
  })

  it('trocar de terminal: some', () => {
    const { rerender } = render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    wait(300)
    rerender(<Harness items={[assistant('Uma resposta qualquer.')]} localId="c2" />)
    expect(barEl()).toBeNull()
  })
})

describe('ações', () => {
  function openBar(text: string, needle: string) {
    render(<Harness items={[assistant(text)]} />)
    selectText(needle)
    wait(300)
  }

  it('Explicar: o mesmo pedido de envio do menu, e a barrinha some', () => {
    openBar('Uma resposta qualquer.', 'resposta')
    fireEvent.click(button('Explicar'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({
      kind: 'send', mode: 'queue', text: '> resposta\n\nExplique melhor este trecho.',
    })
    expect(barEl()).toBeNull()
  })

  it('Citar: pedido de citação no campo', () => {
    openBar('Uma resposta qualquer.', 'resposta')
    fireEvent.click(button('Citar'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'quote', text: 'resposta' })
    expect(barEl()).toBeNull()
  })

  it('Conversar sobre: vira etiqueta do terminal', () => {
    openBar('Uma resposta qualquer.', 'resposta')
    fireEvent.click(button('Conversar sobre'))
    expect(useRefChips.getState().chips.c1?.map((c) => c.text)).toEqual(['resposta'])
  })

  it('a ação usa o trecho lido ao assentar, mesmo que o toque tenha desfeito a seleção', () => {
    openBar('Uma resposta qualquer.', 'resposta')
    window.getSelection()?.removeAllRanges()
    selectionChanged()
    fireEvent.click(button('Citar'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'quote', text: 'resposta' })
  })

  it('tocar num botão não tira a seleção (pointerdown sem o padrão)', () => {
    openBar('Uma resposta qualquer.', 'resposta')
    const ev = createEvent.pointerDown(button('Citar'), { bubbles: true, cancelable: true })
    fireEvent(button('Citar'), ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('duas mensagens: Explicar desligado com o motivo; Citar e Conversar sobre seguem', () => {
    render(<Harness items={[assistant('Primeira resposta.'), operator('Segundo pedido.')]} />)
    selectRange(textNode('Primeira'), 3, textNode('Segundo'), 4)
    selectionChanged()
    wait(300)
    expect((button('Explicar') as HTMLButtonElement).disabled).toBe(true)
    expect(button('Explicar').getAttribute('title')).toBe('Selecione um trecho de uma mensagem só')
    expect((button('Citar') as HTMLButtonElement).disabled).toBe(false)
    expect((button('Conversar sobre') as HTMLButtonElement).disabled).toBe(false)
  })

  it('Mais: abre o menu completo no lugar da barrinha, que não volta com ele aberto', () => {
    openBar('Faço o merge?', 'Faço o merge?')
    fireEvent.click(button('Mais'))
    expect(barEl()).toBeNull()
    const labels = screen.getAllByRole('menuitem').map((el) => el.textContent)
    expect(labels).toEqual([
      'Copiar', 'Citar e responder', 'Conversar sobre',
      'Explicar melhor', 'Explicar à parte', 'Detalhar', 'Detalhar à parte', 'Dar um exemplo', 'Por quê?',
      'Escolher esta', 'Sim', 'Não', 'Aprovar / Executar',
      'Adicionar às pendências', 'Feito', 'Feito e avisar',
    ])
    selectText('merge')
    wait(300)
    expect(barEl()).toBeNull()
    expect(screen.queryByRole('menu')).not.toBeNull()
  })
})

describe('placeSelectionBar', () => {
  const view = { left: 0, top: 0, width: 400, height: 800 }
  const size = { width: 300, height: 44 }

  it('abaixo da seleção, longe das alças, centrada nela', () => {
    const at = placeSelectionBar({ left: 100, right: 200, top: 300, bottom: 320 }, size, view)
    expect(at.top).toBeGreaterThanOrEqual(320 + 24)
    expect(at.left).toBe(8) // centro 150 - 150 = 0, preso na margem
  })

  it('acima quando não cabe abaixo', () => {
    const at = placeSelectionBar({ left: 100, right: 200, top: 700, bottom: 760 }, size, view)
    expect(at.top + size.height).toBeLessThanOrEqual(700 - 24)
  })

  it('seleção maior que a tela: fica dentro da tela, embaixo', () => {
    const at = placeSelectionBar({ left: 0, right: 400, top: -100, bottom: 900 }, size, view)
    expect(at.top).toBe(800 - 8 - 44)
  })

  it('seleção que já saiu por cima da tela: no topo, sem sair dela', () => {
    const at = placeSelectionBar({ left: 100, right: 200, top: -120, bottom: -100 }, size, view)
    expect(at.top).toBe(8)
  })

  it('respeita a área visível deslocada (zoom no celular)', () => {
    const at = placeSelectionBar({ left: 500, right: 520, top: 300, bottom: 320 },
      { width: 100, height: 44 }, { left: 300, top: 200, width: 200, height: 400 })
    expect(at.left).toBe(300 + 200 - 8 - 100)
  })
})
