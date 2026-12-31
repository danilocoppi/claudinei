import type { TFunction } from 'i18next'
import { TIME_SELECTOR } from './times'

/** Acima deste tamanho (em caracteres) as ações que enviam o trecho ficam desligadas. */
export const QUOTE_LIMIT = 4000

/**
 * Quantos caracteres de contexto guardar de cada lado do trecho. Um contexto
 * mais curto chegou à ponta da mensagem (marks/anchor.ts conta com isso).
 */
export const CONTEXT_CHARS = 32

export interface ChatSelection {
  /** O texto selecionado (`Selection.toString()`), sem espaço nas pontas. */
  text: string
  /** `data-key` das `.chat-entry` que a seleção toca, na ordem da conversa. */
  entryKeys: string[]
  /** Uma mensagem só, com os dois extremos dentro do mesmo `[data-msg-text]`. */
  single: boolean
  /** Até 32 caracteres antes do trecho, no texto da mensagem (vazio se não for `single`). */
  prefix: string
  /** Até 32 caracteres depois do trecho (vazio se não for `single`). */
  suffix: string
  /**
   * A marca do operador que contém o trecho, quando há uma. Quem lê a seleção
   * (`readChatSelection`) não a preenche: é o `useSelectionMenu` que confere.
   */
  markId?: number
}

/** O `[data-msg-text]` dentro de `root` que contém `node`, se houver. */
function msgTextOf(root: HTMLElement, node: Node): Element | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  const msg = el?.closest('[data-msg-text]') ?? null
  return msg && root.contains(msg) ? msg : null
}

/** O texto entre dois pontos do DOM (concatenação dos nós de texto, como `Range.toString`). */
function textBetween(startNode: Node, startOffset: number, endNode: Node, endOffset: number): string {
  const r = document.createRange()
  r.setStart(startNode, startOffset)
  r.setEnd(endNode, endOffset)
  return r.toString()
}

/**
 * Do fim de `msg` até o ponto dado só há espaço, a hora da mensagem ou uma linha
 * de dia? Nenhuma delas é selecionável, mas o `Range` atravessa as duas.
 */
function nothingBetween(msg: Element, endNode: Node, endOffset: number): boolean {
  const r = document.createRange()
  r.setStart(msg, msg.childNodes.length)
  r.setEnd(endNode, endOffset)
  if (r.toString().trim() === '') return true
  const between = r.cloneContents()
  for (const el of between.querySelectorAll(TIME_SELECTOR)) el.remove()
  return (between.textContent ?? '').trim() === ''
}

/**
 * O triplo clique do Chromium no último parágrafo de uma mensagem termina a
 * seleção no começo (deslocamento 0) do bloco seguinte: fora do texto da
 * mensagem ou já dentro do texto da mensagem seguinte. Quando nada desse bloco
 * foi de fato selecionado (`nothingBetween` o fim da mensagem anterior e o
 * ponto final), o fim conta como o fim do conteúdo dessa mensagem. Devolve a
 * mensagem ou `null` quando não se aplica.
 */
function msgEndingBefore(root: HTMLElement, endNode: Node, endOffset: number): Element | null {
  if (endOffset !== 0) return null
  let prev: Element | null = null
  for (const msg of root.querySelectorAll('[data-msg-text]')) {
    const pos = msg.compareDocumentPosition(endNode)
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING && !(pos & Node.DOCUMENT_POSITION_CONTAINED_BY)) prev = msg
  }
  if (!prev) return null
  return nothingBetween(prev, endNode, endOffset) ? prev : null
}

/**
 * Lê a seleção do documento quando ela cai na conversa de `root`. Devolve
 * `null` sem seleção, com seleção vazia ou quando nenhum dos extremos está no
 * texto de uma mensagem (`[data-msg-text]`) dentro de `root`. Extremos em
 * mensagens diferentes, ou um deles fora do texto de mensagem (num cartão de
 * ferramenta, por exemplo), dão `single: false` e contexto vazio.
 */
export function readChatSelection(root: HTMLElement, sel: Selection | null): ChatSelection | null {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null
  const text = sel.toString().trim()
  if (!text) return null

  // Alguns navegadores guardam várias faixas: o começo é o da primeira, o fim o da última.
  const ranges: Range[] = []
  for (let i = 0; i < sel.rangeCount; i++) ranges.push(sel.getRangeAt(i))
  // A seleção pode ter extremos válidos e ainda assim atravessar conteúdo
  // omitido. Considere também o espaço entre faixas de uma seleção múltipla.
  for (const gap of root.querySelectorAll('[data-selection-gap]')) {
    if (ranges.some(r => r.intersectsNode(gap))) return null
    if (ranges.length > 1 && ranges.some(r => r.comparePoint(gap, 0) < 0)
        && ranges.some(r => r.comparePoint(gap, 0) > 0)) return null
  }
  const first = ranges[0]
  let last = ranges[ranges.length - 1]
  const startMsg = msgTextOf(root, first.startContainer)
  let endMsg = msgTextOf(root, last.endContainer)
  if (!endMsg || (startMsg && endMsg !== startMsg)) {
    const before = msgEndingBefore(root, last.endContainer, last.endOffset)
    if (before) {
      last = last.cloneRange()
      last.setEnd(before, before.childNodes.length)
      ranges[ranges.length - 1] = last
      endMsg = before
    }
  }
  if (!startMsg && !endMsg) return null

  const entryKeys: string[] = []
  for (const entry of root.querySelectorAll<HTMLElement>('.chat-entry[data-key]')) {
    if (ranges.some((r) => r.intersectsNode(entry))) entryKeys.push(entry.dataset.key as string)
  }

  const single = startMsg !== null && startMsg === endMsg
  let prefix = ''
  let suffix = ''
  if (single) {
    // O texto vem sem espaço nas pontas; o espaço aparado entra no contexto,
    // para que prefixo + texto + sufixo seja um trecho contínuo da mensagem.
    const inner = textBetween(first.startContainer, first.startOffset, last.endContainer, last.endOffset)
    const lead = inner.slice(0, inner.length - inner.trimStart().length)
    const trail = inner.slice(inner.trimEnd().length)
    prefix = (textBetween(startMsg, 0, first.startContainer, first.startOffset) + lead).slice(-CONTEXT_CHARS)
    suffix = (trail + textBetween(last.endContainer, last.endOffset, startMsg, startMsg.childNodes.length)).slice(0, CONTEXT_CHARS)
  }
  return { text, entryKeys, single, prefix, suffix }
}

/** O trecho como citação em markdown: cada linha prefixada com `> `. */
export function toQuote(text: string): string {
  return text.split(/\r?\n/).map((line) => `> ${line}`).join('\n')
}

/**
 * Rótulos de opção reconhecidos no começo do trecho: `(a)`, `a)`, `a.`, `A)`,
 * `1.`, `1)`, `(1)` e `Opção 2` / `Option 2` / `Opción 2` (com `:` opcional).
 * O rótulo precisa vir seguido de espaço e do texto da opção.
 */
const OPTION_LABEL = /^(\([a-z]\)|[a-z][.)]|\(\d{1,2}\)|\d{1,2}[.)]|(?:opção|option|opción)\s+(?:[a-z]|\d{1,2})):?\s+(\S[\s\S]*)$/iu

/** Separa o rótulo de opção do começo do trecho, ou `null` quando não há. */
export function optionLabel(text: string): { label: string; rest: string } | null {
  const m = OPTION_LABEL.exec(text.trim())
  return m ? { label: m[1], rest: m[2] } : null
}

/** O trecho termina com ponto de interrogação (ignorando espaço no fim). */
export function isQuestion(text: string): boolean {
  return text.trimEnd().endsWith('?')
}

/**
 * As ações que mandam uma mensagem ao agente. `approve` é o "Aprovar /
 * Executar" do menu (com o trecho citado); `approveItem` é o "Aprovar" de um
 * item do cartão "Esperando você" (com o texto do item, sem citação).
 */
export type SendActionId =
  | 'explain' | 'explainItem' | 'detail' | 'example' | 'why' | 'choose' | 'yes' | 'no' | 'doneNotify' | 'approve'
  | 'approveItem' | 'denyItem' | 'alternativeItem' | 'verifyItem' | 'skipItem' | 'impactItem'

/** A mensagem que a ação envia para o agente, na língua da interface. */
export function actionMessage(id: SendActionId, text: string, t: TFunction): string {
  switch (id) {
    case 'choose': {
      const opt = optionLabel(text)
      return opt
        ? t('selection.msg.chooseLabel', { label: opt.label, rest: opt.rest })
        : t('selection.msg.choose', { text })
    }
    case 'doneNotify':
      return t('selection.msg.doneNotify', { text })
    case 'approveItem': {
      // A frase já fecha com ponto: tira a pontuação do fim do item ("testes." não vira "testes..").
      // Item só de pontuação fica como veio.
      const trimmed = text.replace(/[.!?:;…\s]+$/, '')
      return t('selection.msg.approveItem', { text: trimmed || text })
    }
    default:
      return t(`selection.msg.${id}`, { quote: toQuote(text) })
  }
}

/**
 * A mensagem do "Aprovar todos" do cartão "Esperando você": um item por linha,
 * na ordem recebida (a do cartão); as linhas seguintes de um item com várias
 * ficam recuadas sob o marcador dele.
 */
export function approveAllMessage(items: string[], t: TFunction): string {
  return t('selection.msg.approveAll', {
    list: items.map((item) => `- ${item.split('\n').join('\n  ')}`).join('\n'),
  })
}

/**
 * Como a ação entra no meio do turno: respostas curtas (Sim, Não, Escolher,
 * Feito e avisar, Aprovar) seguem o Enter; pedidos de explicação vão sempre
 * para a fila.
 */
export function actionMode(id: SendActionId): 'enter' | 'queue' {
  switch (id) {
    case 'yes': case 'no': case 'choose': case 'doneNotify': case 'approve': case 'approveItem': case 'denyItem': case 'skipItem':
      return 'enter'
    default:
      return 'queue'
  }
}
