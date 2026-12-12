import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, createEvent, act, waitFor } from '@testing-library/react'
import { useRef } from 'react'

vi.mock('../clipboard', () => ({ copyText: vi.fn(async () => true) }))
vi.mock('../branch/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../branch/api')>()),
  openSide: vi.fn(),
  sendSide: vi.fn(),
}))

import i18n from '../i18n'
import { MessageBlock } from '../components/MessageBlock'
import { SelectionMenu } from '../components/SelectionMenu'
import { useSelectionMenu } from '../chat/useSelectionMenu'
import { progressKey, useStore } from '../store'
import { useSideStore } from '../branch/sideStore'
import { useColumnStore } from '../browser/columnStore'
import { useRefChips } from '../chat/refChips'
import { copyText } from '../clipboard'
import { openSide, sendSide, type SideInfo } from '../branch/api'
import type { ChatItem, SessionInfo, SessionStatus } from '../types'

/**
 * Menu do clique direito sobre um trecho selecionado na conversa principal:
 * abre só com seleção no texto de uma mensagem, mostra as ações na ordem
 * combinada, desliga (com o motivo) o que não cabe e despacha cada ação.
 */

const sess = (o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId: 'c1', projectId: 1, status: 'idle', engineSessionId: 'c', engine: 'claude', updatedAt: 'x', ...o,
})
const sideInfo = (status: SessionStatus): SideInfo => ({
  id: 's1', projectId: 1, engine: 'claude', status, mode: 'native', cutAt: null,
  files: 'no_edit_tools', question: null, openedAt: '2026-12-11T12:00:00Z',
})

/** A conversa principal (rolagem com o hook) e, fora dela, a lateral. */
function Harness({ items, side = [] }: { items: ChatItem[]; side?: ChatItem[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const { menu, close } = useSelectionMenu(ref, 'c1')
  return (
    <>
      <div ref={ref} data-testid="scroller">
        {items.map((it, i) => (
          <div key={i} className="chat-entry" data-key={`k${i}`}><MessageBlock item={it} currentLocalId="c1" /></div>
        ))}
      </div>
      <div className="side-col__body" data-testid="side">
        {side.map((it, i) => (
          <div key={i} className="chat-entry"><MessageBlock item={it} currentLocalId="c1" editable={false} /></div>
        ))}
      </div>
      {menu && <SelectionMenu state={menu} localId="c1" onClose={close} />}
    </>
  )
}

const assistant = (text: string): ChatItem => ({ kind: 'assistant_text', text })
const operator = (text: string): ChatItem => ({ kind: 'user_text', text })

/** O nó de texto que contém `needle`, dentro de `within` (o documento inteiro, se omitido). */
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

/** Seleciona `needle` dentro do nó de texto que o contém. */
function selectText(needle: string, within?: ParentNode): Text {
  const node = textNode(needle, within)
  const at = node.data.indexOf(needle)
  selectRange(node, at, node, at + needle.length)
  return node
}

/** Clique direito em `target`; devolve se o evento foi cancelado (menu nativo suprimido). */
function rightClick(target: Node, x = 40, y = 50): boolean {
  const ev = createEvent.contextMenu(target, { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true })
  fireEvent(target, ev)
  return ev.defaultPrevented
}

const menuEl = () => screen.queryByRole('menu')
const item = (name: string | RegExp) => screen.getByRole('menuitem', { name })
const labels = () => screen.getAllByRole('menuitem').map((el) => el.textContent)

beforeEach(async () => {
  await i18n.changeLanguage('pt-BR')
  vi.mocked(copyText).mockClear()
  vi.mocked(openSide).mockReset()
  vi.mocked(sendSide).mockReset()
  useStore.setState({ sessions: { c1: sess() }, chat: {}, activeLocalId: 'c1', fieldRequests: {}, progressOpen: false })
  useSideStore.setState({ sides: {}, replaceAsk: null, appendRequest: null, readAt: {} })
  useColumnStore.setState({ view: 'progress', previous: null, fullscreen: false, marks: {} })
  useRefChips.setState({ chips: {} })
})
afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
})

describe('data-msg-text no MessageBlock', () => {
  it('marca o texto da resposta e o do balão do operador; não o raciocínio', () => {
    render(<>
      <MessageBlock item={assistant('resposta do agente')} currentLocalId="c1" />
      <MessageBlock item={operator('pedido do operador')} currentLocalId="c1" />
      <MessageBlock item={{ kind: 'thinking', text: 'pensando alto' }} currentLocalId="c1" />
    </>)
    expect(textNode('resposta do agente').parentElement!.closest('[data-msg-text]')).not.toBeNull()
    expect(textNode('pedido do operador').parentElement!.closest('[data-msg-text]')).not.toBeNull()
    expect(document.querySelectorAll('[data-msg-text]')).toHaveLength(2)
  })
})

describe('abrir o menu', () => {
  it('clique direito sem seleção: menu nativo, nenhum menu do Claudinei', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    expect(rightClick(textNode('Uma resposta'))).toBe(false)
    expect(menuEl()).toBeNull()
  })

  it('com seleção numa mensagem: suprime o nativo e mostra os itens na ordem', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    const node = selectText('resposta')
    expect(rightClick(node)).toBe(true)
    expect(menuEl()).not.toBeNull()
    expect(labels()).toEqual([
      'Copiar', 'Citar e responder', 'Conversar sobre',
      'Explicar melhor', 'Explicar à parte', 'Detalhar', 'Detalhar à parte', 'Dar um exemplo', 'Por quê?',
      'Escolher esta', 'Aprovar / Executar',
      'Adicionar às pendências', 'Feito', 'Feito e avisar',
    ])
    expect(menuEl()!.querySelectorAll('.sess-pop__sep')).toHaveLength(3)
  })

  it('a conversa lateral não abre o menu', () => {
    render(<Harness items={[assistant('Principal.')]} side={[assistant('Texto da lateral.')]} />)
    const node = selectText('lateral', screen.getByTestId('side'))
    expect(rightClick(node)).toBe(false)
    expect(menuEl()).toBeNull()
  })

  it('tecla de menu e Shift+F10 com seleção abrem o menu; sem seleção, não', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    fireEvent.keyDown(document.body, { key: 'ContextMenu' })
    expect(menuEl()).toBeNull()
    selectText('resposta')
    fireEvent.keyDown(document.body, { key: 'ContextMenu' })
    expect(menuEl()).not.toBeNull()
    // O menu do sistema que a tecla dispara logo depois (sem botão do mouse) é engolido.
    const eco = createEvent.contextMenu(document.body, { button: 0, bubbles: true, cancelable: true })
    fireEvent(document.body, eco)
    expect(eco.defaultPrevented).toBe(true)
    expect(menuEl()).not.toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(menuEl()).toBeNull()
    selectText('resposta') // o jsdom desfaz a seleção ao focar o item do menu
    fireEvent.keyDown(document.body, { key: 'F10', shiftKey: true })
    expect(menuEl()).not.toBeNull()
  })
})

describe('itens e motivos', () => {
  it('seleção atravessando duas mensagens: só Copiar, Citar e Conversar sobre ativos', () => {
    render(<Harness items={[assistant('Primeira resposta.'), operator('Segundo pedido.')]} />)
    const a = textNode('Primeira')
    const b = textNode('Segundo')
    selectRange(a, 3, b, 4)
    rightClick(b)
    for (const el of screen.getAllByRole('menuitem')) {
      const on = ['Copiar', 'Citar e responder', 'Conversar sobre'].includes(el.textContent ?? '')
      expect(el.getAttribute('aria-disabled'), el.textContent ?? '').toBe(on ? null : 'true')
      if (!on) expect(el.getAttribute('title')).toBe('Selecione um trecho de uma mensagem só')
    }
  })

  it('"Escolher (b)" para um trecho que começa com rótulo', () => {
    render(<Harness items={[assistant('Opções: (b) Só marca')]} />)
    selectText('(b) Só marca')
    rightClick(textNode('(b)'))
    expect(item('Escolher (b)')).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Escolher esta' })).toBeNull()
  })

  it('Sim e Não só para pergunta; Aprovar / Executar sempre, depois deles', () => {
    render(<Harness items={[assistant('Faço o merge? Ou espero.')]} />)
    selectText('Ou espero.')
    rightClick(textNode('Ou espero'))
    expect(screen.queryByRole('menuitem', { name: 'Sim' })).toBeNull()
    expect(labels().slice(-5, -3)).toEqual(['Escolher esta', 'Aprovar / Executar'])
    fireEvent.keyDown(document.body, { key: 'Escape' })
    selectText('Faço o merge?')
    rightClick(textNode('Faço'))
    expect(labels().slice(-7, -3)).toEqual(['Escolher esta', 'Sim', 'Não', 'Aprovar / Executar'])
  })

  it('trecho de 4.001 caracteres: Explicar desligado com o motivo, Citar ativo', () => {
    const long = 'a'.repeat(4001)
    render(<Harness items={[assistant(long)]} />)
    selectText(long)
    rightClick(textNode(long))
    expect(item('Explicar melhor').getAttribute('aria-disabled')).toBe('true')
    expect(item('Explicar melhor').getAttribute('title')).toMatch(/grande demais/)
    expect(item('Explicar à parte').getAttribute('aria-disabled')).toBe('true')
    expect(item('Aprovar / Executar').getAttribute('aria-disabled')).toBe('true')
    expect(item('Aprovar / Executar').getAttribute('title')).toMatch(/grande demais/)
    expect(item('Citar e responder').getAttribute('aria-disabled')).toBeNull()
    expect(item('Conversar sobre').getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(item('Explicar melhor'))
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    fireEvent.click(item('Aprovar / Executar'))
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(menuEl()).not.toBeNull()
  })

  it('terminal parado: tudo o que envia fica desligado, inclusive "à parte"', () => {
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    render(<Harness items={[assistant('Faço o merge?')]} />)
    selectText('merge?')
    rightClick(textNode('merge'))
    for (const name of [
      'Explicar melhor', 'Explicar à parte', 'Detalhar', 'Por quê?', 'Escolher esta', 'Sim', 'Não', 'Aprovar / Executar',
    ]) {
      expect(item(name).getAttribute('aria-disabled'), name).toBe('true')
      expect(item(name).getAttribute('title'), name).toBe('Este terminal não está recebendo mensagens')
    }
    fireEvent.click(item('Aprovar / Executar'))
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(item('Citar e responder').getAttribute('aria-disabled')).toBeNull()
  })

  it('Explicar à parte com a lateral respondendo: desligado com o motivo', () => {
    useSideStore.setState({ sides: { [progressKey(1, 'claude')]: { info: sideInfo('working'), items: [] } } })
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    expect(item('Explicar à parte').getAttribute('aria-disabled')).toBe('true')
    expect(item('Explicar à parte').getAttribute('title')).toBe('A conversa lateral está respondendo')
    expect(item('Detalhar à parte').getAttribute('aria-disabled')).toBe('true')
    expect(item('Explicar melhor').getAttribute('aria-disabled')).toBeNull()
  })
})

describe('ações', () => {
  function openOn(text: string, needle: string) {
    render(<Harness items={[assistant(text)]} />)
    selectText(needle)
    rightClick(textNode(needle))
  }

  it('Explicar melhor: pedido de envio pela fila com o texto exato, e o menu fecha', () => {
    openOn('Uma resposta qualquer.', 'resposta')
    fireEvent.click(item('Explicar melhor'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({
      kind: 'send', mode: 'queue', text: '> resposta\n\nExplique melhor este trecho.',
    })
    expect(menuEl()).toBeNull()
  })

  it('Sim: pedido de envio como o Enter', () => {
    openOn('Faço o merge?', 'Faço o merge?')
    fireEvent.click(item('Sim'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'send', mode: 'enter', text: '> Faço o merge?\n\nSim.' })
  })

  it('Aprovar / Executar: pedido de envio como o Enter, com o trecho citado, e o menu fecha', () => {
    openOn('Vou apagar a branch antiga e refazer o build.', 'apagar a branch antiga')
    fireEvent.click(item('Aprovar / Executar'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({
      kind: 'send', mode: 'enter', text: '> apagar a branch antiga\n\nAprovado, pode executar.',
    })
    expect(menuEl()).toBeNull()
  })

  it('Escolher (b): como o Enter, com o rótulo', () => {
    openOn('Opções: (b) Só marca', '(b) Só marca')
    fireEvent.click(item('Escolher (b)'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'send', mode: 'enter', text: 'Vou de (b): Só marca' })
  })

  it('Citar e responder: pedido de citação no campo', () => {
    openOn('Uma resposta qualquer.', 'resposta')
    fireEvent.click(item('Citar e responder'))
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'quote', text: 'resposta' })
    expect(menuEl()).toBeNull()
  })

  it('Conversar sobre: vira etiqueta do terminal', () => {
    openOn('Uma resposta qualquer.', 'resposta')
    fireEvent.click(item('Conversar sobre'))
    expect(useRefChips.getState().chips.c1?.map((c) => c.text)).toEqual(['resposta'])
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('Copiar: copia o trecho', () => {
    openOn('Uma resposta qualquer.', 'resposta')
    fireEvent.click(item('Copiar'))
    expect(copyText).toHaveBeenCalledWith('resposta')
    expect(menuEl()).toBeNull()
  })

  it('Detalhar à parte com a lateral parada: manda nela o mesmo texto e fecha', async () => {
    useSideStore.setState({ sides: { [progressKey(1, 'claude')]: { info: sideInfo('idle'), items: [] } } })
    vi.mocked(sendSide).mockResolvedValue(undefined as never)
    openOn('Uma resposta qualquer.', 'resposta')
    fireEvent.click(item('Detalhar à parte'))
    await waitFor(() => expect(menuEl()).toBeNull())
    expect(sendSide).toHaveBeenCalledWith(1, 'claude', '> resposta\n\nDetalhe este trecho.')
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('à parte que falha: o menu fica aberto com o erro; o side_busy sai pelo texto da interface', async () => {
    useSideStore.setState({ sides: { [progressKey(1, 'claude')]: { info: sideInfo('idle'), items: [] } } })
    vi.mocked(sendSide).mockRejectedValue(Object.assign(new Error('side_busy cru'), { code: 'side_busy' }))
    openOn('Uma resposta qualquer.', 'resposta')
    fireEvent.click(item('Explicar à parte'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('A conversa lateral está respondendo')
    expect(menuEl()).not.toBeNull()
  })
})

describe('à parte que responde tarde', () => {
  it('menu fechado antes da resposta: a resposta não fecha o menu aberto depois', async () => {
    useSideStore.setState({ sides: { [progressKey(1, 'claude')]: { info: sideInfo('idle'), items: [] } } })
    let responder!: () => void
    vi.mocked(sendSide).mockReturnValue(new Promise((r) => { responder = () => r(undefined as never) }))
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    fireEvent.click(item('Explicar à parte'))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(menuEl()).toBeNull()
    // Outro menu, aberto antes de a lateral responder.
    selectText('qualquer')
    rightClick(textNode('qualquer'))
    expect(menuEl()).not.toBeNull()
    await act(async () => { responder() })
    expect(menuEl()).not.toBeNull()
  })

  it('falha depois de fechado: nada de erro no menu aberto depois', async () => {
    useSideStore.setState({ sides: { [progressKey(1, 'claude')]: { info: sideInfo('idle'), items: [] } } })
    let falhar!: () => void
    vi.mocked(sendSide).mockReturnValue(new Promise((_, rej) => { falhar = () => rej(new Error('caiu')) }))
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    fireEvent.click(item('Explicar à parte'))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    selectText('qualquer')
    rightClick(textNode('qualquer'))
    await act(async () => { falhar() })
    expect(menuEl()).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('fechar e teclado', () => {
  it('Esc fecha', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(menuEl()).toBeNull()
  })

  it('rolar a conversa fecha', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    fireEvent.wheel(screen.getByTestId('scroller'))
    expect(menuEl()).toBeNull()
  })

  it('clique fora fecha; clique dentro do menu não', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    fireEvent.pointerDown(menuEl()!)
    expect(menuEl()).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(menuEl()).toBeNull()
  })

  it('trocar de terminal fecha', () => {
    function Switcher({ localId }: { localId: string }) {
      const ref = useRef<HTMLDivElement>(null)
      const { menu, close } = useSelectionMenu(ref, localId)
      return (
        <>
          <div ref={ref}><div className="chat-entry" data-key="k0"><MessageBlock item={assistant('Uma resposta qualquer.')} currentLocalId={localId} /></div></div>
          {menu && <SelectionMenu state={menu} localId={localId} onClose={close} />}
        </>
      )
    }
    const { rerender } = render(<Switcher localId="c1" />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    expect(menuEl()).not.toBeNull()
    rerender(<Switcher localId="c2" />)
    expect(menuEl()).toBeNull()
  })

  it('setas percorrem os itens e Enter aciona', () => {
    render(<Harness items={[assistant('Uma resposta qualquer.')]} />)
    selectText('resposta')
    rightClick(textNode('resposta'))
    expect(document.activeElement).toBe(item('Copiar'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('Citar e responder'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(item('Feito e avisar'))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    act(() => { fireEvent.keyDown(document.activeElement!, { key: 'Enter' }) })
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'quote', text: 'resposta' })
    expect(menuEl()).toBeNull()
  })
})
