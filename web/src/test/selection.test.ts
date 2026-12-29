import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import i18n from '../i18n'
import {
  QUOTE_LIMIT, toQuote, optionLabel, isQuestion, actionMessage, actionMode, approveAllMessage, readChatSelection,
  type SendActionId,
} from '../chat/selection'

const t = i18n.t.bind(i18n)

beforeEach(async () => { await i18n.changeLanguage('pt-BR') })

describe('toQuote', () => {
  it('prefixa cada linha com "> "', () => {
    expect(toQuote('a\nb')).toBe('> a\n> b')
    expect(toQuote('uma linha')).toBe('> uma linha')
  })
})

describe('QUOTE_LIMIT', () => {
  it('é 4.000 caracteres', () => {
    expect(QUOTE_LIMIT).toBe(4000)
  })
})

describe('optionLabel', () => {
  it('reconhece os rótulos de opção no começo do trecho', () => {
    expect(optionLabel('(b) Só marca')).toEqual({ label: '(b)', rest: 'Só marca' })
    expect(optionLabel('b) x')).toEqual({ label: 'b)', rest: 'x' })
    expect(optionLabel('b. x')).toEqual({ label: 'b.', rest: 'x' })
    expect(optionLabel('B) x')).toEqual({ label: 'B)', rest: 'x' })
    expect(optionLabel('1. x')).toEqual({ label: '1.', rest: 'x' })
    expect(optionLabel('1) x')).toEqual({ label: '1)', rest: 'x' })
    expect(optionLabel('(1) x')).toEqual({ label: '(1)', rest: 'x' })
    expect(optionLabel('Opção 2: x')).toEqual({ label: 'Opção 2', rest: 'x' })
    expect(optionLabel('Option 2 x')).toEqual({ label: 'Option 2', rest: 'x' })
    expect(optionLabel('Opción 2 x')).toEqual({ label: 'Opción 2', rest: 'x' })
  })

  it('devolve null sem rótulo', () => {
    expect(optionLabel('banana')).toBeNull()
    expect(optionLabel('1.5 GB livres')).toBeNull()
    expect(optionLabel('(b)')).toBeNull() // rótulo sem o texto da opção
  })
})

describe('isQuestion', () => {
  it('é pergunta quando termina em "?", ignorando espaço no fim', () => {
    expect(isQuestion('Faço o merge?')).toBe(true)
    expect(isQuestion('Faço.')).toBe(false)
    expect(isQuestion('Faço?  ')).toBe(true)
  })
})

describe('actionMessage', () => {
  it('monta os textos em pt-BR', () => {
    expect(actionMessage('choose', '(b) Só marca', t)).toBe('Vou de (b): Só marca')
    expect(actionMessage('choose', 'banana', t)).toBe('Vou de: banana')
    expect(actionMessage('explain', 'x', t)).toBe('> x\n\nExplique melhor este trecho.')
    expect(actionMessage('detail', 'x', t)).toBe('> x\n\nDetalhe este trecho.')
    expect(actionMessage('example', 'x', t)).toBe('> x\n\nDê um exemplo concreto deste trecho.')
    expect(actionMessage('why', 'x', t)).toBe('> x\n\nPor quê?')
    expect(actionMessage('yes', 'x', t)).toBe('> x\n\nSim.')
    expect(actionMessage('no', 'x', t)).toBe('> x\n\nNão.')
    expect(actionMessage('doneNotify', 'x', t)).toBe('Feito: x')
    expect(actionMessage('approve', 'x', t)).toBe('> x\n\nAprovado, pode executar.')
    expect(actionMessage('approveItem', 'x', t)).toBe('Aprovado: x. Pode executar.')
  })

  it('Aprovar cita o trecho inteiro, com todas as linhas', () => {
    expect(actionMessage('approve', 'a\nb', t)).toBe('> a\n> b\n\nAprovado, pode executar.')
  })

  it('Aprovar de um item tira a pontuação do fim do item, não a de dentro', () => {
    expect(actionMessage('approveItem', 'Rodar os testes.', t)).toBe('Aprovado: Rodar os testes. Pode executar.')
    expect(actionMessage('approveItem', 'Publicar? ', t)).toBe('Aprovado: Publicar. Pode executar.')
    expect(actionMessage('approveItem', 'Fazer isto: a; b!?', t)).toBe('Aprovado: Fazer isto: a; b. Pode executar.')
    expect(actionMessage('approveItem', 'v2.1 ok...', t)).toBe('Aprovado: v2.1 ok. Pode executar.')
    expect(actionMessage('approveItem', 'Esperar o deploy… ', t)).toBe('Aprovado: Esperar o deploy. Pode executar.')
  })

  it('Aprovar de um item que é só pontuação mantém o texto como veio', () => {
    expect(actionMessage('approveItem', '?', t)).toBe('Aprovado: ?. Pode executar.')
    expect(actionMessage('approveItem', '…', t)).toBe('Aprovado: …. Pode executar.')
  })

  it('cita todas as linhas de um trecho com várias linhas', () => {
    expect(actionMessage('why', 'a\nb', t)).toBe('> a\n> b\n\nPor quê?')
  })

  it('não escapa nem reinterpreta o trecho', () => {
    expect(actionMessage('doneNotify', '<b> & {{x}}', t)).toBe('Feito: <b> & {{x}}')
    expect(actionMessage('approveItem', '<b> & {{x}}', t)).toBe('Aprovado: <b> & {{x}}. Pode executar.')
  })

  it('tem os textos nas 3 línguas', async () => {
    const ids: SendActionId[] = [
      'explain', 'explainItem', 'detail', 'example', 'why', 'choose', 'yes', 'no', 'doneNotify', 'approve', 'approveItem',
      'denyItem', 'alternativeItem', 'skipItem', 'verifyItem', 'impactItem',
    ]
    for (const lng of ['en', 'es', 'pt-BR'] as const) {
      await i18n.changeLanguage(lng)
      for (const id of ids) {
        const msg = actionMessage(id, 'x', t)
        expect(msg, `${id} em ${lng}`).not.toContain('selection.msg')
        expect(msg, `${id} em ${lng}`).toContain('x')
      }
      expect(actionMessage('choose', '(b) y', t), `chooseLabel em ${lng}`).toContain('(b)')
      const all = approveAllMessage(['x', 'y'], t)
      expect(all, `approveAll em ${lng}`).not.toContain('selection.msg')
      expect(all, `approveAll em ${lng}`).toMatch(/\n- x\n- y$/)
    }
  })
})

describe('approveAllMessage', () => {
  it('lista os itens na ordem recebida, um por linha', () => {
    expect(approveAllMessage(['a', 'b'], t)).toBe('Aprovado, pode executar:\n- a\n- b')
  })

  it('item com várias linhas: as de continuação ficam recuadas sob o marcador', () => {
    expect(approveAllMessage(['a\nb', 'c'], t)).toBe('Aprovado, pode executar:\n- a\n  b\n- c')
  })

  it('não escapa nem reinterpreta os itens', () => {
    expect(approveAllMessage(['<b> & {{x}}', 'y'], t)).toBe('Aprovado, pode executar:\n- <b> & {{x}}\n- y')
  })
})

describe('actionMode', () => {
  it('Sim, Não, Escolher, Feito e Aprovar seguem o Enter; os pedidos de explicação vão para a fila', () => {
    for (const id of ['yes', 'no', 'choose', 'doneNotify', 'approve', 'approveItem', 'denyItem'] as const) {
      expect(actionMode(id), id).toBe('enter')
    }
    for (const id of ['explain', 'explainItem', 'detail', 'example', 'why', 'alternativeItem'] as const) expect(actionMode(id)).toBe('queue')
  })
})

describe('readChatSelection', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    document.body.innerHTML = ''
  })

  /** Conversa montada à mão: duas mensagens e um cartão de ferramenta sem `data-msg-text`. */
  function mount() {
    document.body.innerHTML = `
      <p id="outside">fora da conversa</p>
      <div id="root">
        <div class="chat-entry" data-key="m1"><div data-msg-text><p id="p1">Primeira mensagem com bastante texto para recortar o contexto antes e depois.</p></div></div>
        <div class="chat-entry" data-key="m2"><div data-msg-text><p id="p2a">Segunda <b id="b2">mensagem</b> curta.</p><p id="p2b">Outro parágrafo.</p></div></div>
        <div class="chat-entry" data-key="t1"><div class="tool-card" id="tool">Bash: ls -la</div></div>
      </div>`
    const root = document.getElementById('root') as HTMLElement
    const text = (id: string) => (document.getElementById(id) as HTMLElement).firstChild as Text
    return { root, text }
  }

  function select(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    const range = document.createRange()
    range.setStart(startNode, startOffset)
    range.setEnd(endNode, endOffset)
    sel.addRange(range)
    return sel
  }

  it('dentro de uma mensagem: single, uma chave e o contexto antes e depois', () => {
    const { root, text } = mount()
    const p1 = text('p1')
    const full = p1.data
    const start = full.indexOf('recortar')
    const end = start + 'recortar'.length
    const r = readChatSelection(root, select(p1, start, p1, end))
    expect(r).not.toBeNull()
    expect(r!.text).toBe('recortar')
    expect(r!.single).toBe(true)
    expect(r!.entryKeys).toEqual(['m1'])
    expect(r!.prefix).toBe(full.slice(Math.max(0, start - 32), start))
    expect(r!.prefix).toHaveLength(32)
    expect(r!.suffix).toBe(full.slice(end, end + 32))
  })

  it('espaço nas pontas da seleção entra no contexto: prefixo + texto + sufixo é contínuo', () => {
    const { root, text } = mount()
    const p1 = text('p1')
    const full = p1.data
    const at = full.indexOf('recortar')
    const r = readChatSelection(root, select(p1, at - 1, p1, at + 'recortar'.length + 1)) // ' recortar '
    expect(r!.text).toBe('recortar')
    expect(r!.prefix).toBe(full.slice(at - 32, at))
    expect(r!.suffix).toBe(full.slice(at + 'recortar'.length, at + 'recortar'.length + 32))
    expect(full).toContain(r!.prefix + r!.text + r!.suffix)
  })

  it('triplo clique no último parágrafo (fim no começo do bloco seguinte) conta como uma mensagem só', () => {
    const { root, text } = mount()
    const toolEntry = document.querySelector('[data-key="t1"]') as HTMLElement
    for (const [endNode, label] of [[toolEntry, 'entrada seguinte'], [text('tool'), 'texto do cartão']] as const) {
      const r = readChatSelection(root, select(text('p2b'), 0, endNode, 0))
      expect(r, label).not.toBeNull()
      expect(r!.text, label).toBe('Outro parágrafo.')
      expect(r!.single, label).toBe(true)
      expect(r!.entryKeys, label).toEqual(['m2'])
      expect(r!.prefix, label).toBe('Segunda mensagem curta.')
      expect(r!.suffix, label).toBe('')
    }
  })

  it('triplo clique terminando no começo do texto da mensagem seguinte conta como uma mensagem só', () => {
    const { root, text } = mount()
    const r = readChatSelection(root, select(text('p1'), 0, text('p2a'), 0))
    expect(r).not.toBeNull()
    expect(r!.text).toBe(text('p1').data)
    expect(r!.single).toBe(true)
    expect(r!.entryKeys).toEqual(['m1'])
    expect(r!.suffix).toBe('')
  })

  it('fim já dentro do texto da mensagem seguinte não é ajustado', () => {
    const { root, text } = mount()
    const r = readChatSelection(root, select(text('p1'), 0, text('p2a'), 1))
    expect(r!.single).toBe(false)
    expect(r!.entryKeys).toEqual(['m1', 'm2'])
  })

  it('fim além do começo do bloco seguinte não é ajustado', () => {
    const { root, text } = mount()
    const r = readChatSelection(root, select(text('p2b'), 0, text('tool'), 1))
    expect(r!.single).toBe(false)
    expect(r!.entryKeys).toEqual(['m2', 't1'])
  })

  it('contexto atravessa elementos da mesma mensagem e para nos limites dela', () => {
    const { root, text } = mount()
    // "mensagem" dentro do <b>: antes vem "Segunda ", depois " curta.Outro parágrafo."
    const r = readChatSelection(root, select(text('b2'), 0, text('b2'), 'mensagem'.length))
    expect(r!.single).toBe(true)
    expect(r!.entryKeys).toEqual(['m2'])
    expect(r!.prefix).toBe('Segunda ')
    expect(r!.suffix).toBe(' curta.Outro parágrafo.')
  })

  it('atravessando duas mensagens: não é single e traz as chaves em ordem', () => {
    const { root, text } = mount()
    const r = readChatSelection(root, select(text('p1'), 10, text('p2a'), 5))
    expect(r).not.toBeNull()
    expect(r!.single).toBe(false)
    expect(r!.entryKeys).toEqual(['m1', 'm2'])
    expect(r!.prefix).toBe('')
    expect(r!.suffix).toBe('')
  })

  it('um extremo no cartão de ferramenta: não é single', () => {
    const { root, text } = mount()
    const r = readChatSelection(root, select(text('p2a'), 2, text('tool'), 4))
    expect(r).not.toBeNull()
    expect(r!.single).toBe(false)
    expect(r!.entryKeys).toEqual(['m2', 't1'])
    expect(r!.prefix).toBe('')
    expect(r!.suffix).toBe('')
  })

  it('só o cartão de ferramenta, sem extremo em mensagem: null', () => {
    const { root, text } = mount()
    expect(readChatSelection(root, select(text('tool'), 0, text('tool'), 4))).toBeNull()
  })

  it('seleção fora de root: null', () => {
    const { root, text } = mount()
    expect(readChatSelection(root, select(text('outside'), 0, text('outside'), 4))).toBeNull()
  })

  it('seleção vazia ou ausente: null', () => {
    const { root, text } = mount()
    expect(readChatSelection(root, null)).toBeNull()
    expect(readChatSelection(root, select(text('p1'), 3, text('p1'), 3))).toBeNull()
  })
})
