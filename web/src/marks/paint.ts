import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { keyPos } from '../chat/reconcile'
import type { OperatorMark } from '../types'
import { indexEntryText, matchInEntryText, rangeInEntryText, type EntryText } from './anchor'

/**
 * Pintura das marcas do operador nas entradas MONTADAS da conversa principal,
 * pela CSS Custom Highlight API, como o termo da busca (chat/findHighlight.ts):
 * os trechos viram `Range`s em dois `Highlight`s, um por estado, e o CSS
 * (`::highlight(op-mark-open)`, `::highlight(op-mark-done)`) pinta. Não mexe
 * no DOM das mensagens nem redesenha markdown.
 *
 * Sem a API (navegador antigo, jsdom), não pinta: o contador na mensagem segue.
 */
const ABERTA = 'op-mark-open'
const FEITA = 'op-mark-done'
/** Espera entre a mudança e a pintura: junta os avisos de faixa da lista numa só passada. */
const ESPERA_MS = 120

function suportado(): boolean {
  return typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight === 'function'
}

/** Marcas de trecho desta conversa: as únicas que se pintam ou se ancoram aqui. */
const daConversa = (marks: OperatorMark[], engineSessionId: string | null) =>
  engineSessionId ? marks.filter((m) => m.origin === 'message' && m.engineSessionId === engineSessionId) : []

function aplicar(nome: string, ranges: Range[]): void {
  if (ranges.length > 0) CSS.highlights.set(nome, new Highlight(...ranges))
  else CSS.highlights.delete(nome)
}

/**
 * Pinta as marcas de `engineSessionId` nas `.chat-entry` dentro de `root`: cada
 * uma só na entrada cuja chave confirmada tem a posição da marca. A marca ainda
 * sem posição (nasceu numa mensagem ao vivo) é procurada em todas as entradas
 * confirmadas, mas só conta onde o contexto bate dos dois lados: a mesma frase
 * citada noutra mensagem (o balão do operador) não a prende ali de vez. Achada
 * assim em uma posição só, é pintada ali e `onAnchor` grava a posição. Devolve
 * quantos trechos pintou.
 */
export function paintMarks(
  root: HTMLElement | null, marks: OperatorMark[], engineSessionId: string | null,
  onAnchor: (id: number, pos: number) => void,
): number {
  if (!suportado()) return 0
  const minhas = root ? daConversa(marks, engineSessionId) : []
  // Uma marca provisória pertence à cauda viva. Um texto idêntico no
  // histórico não pode atribuir a ela uma posição antiga.
  const visit = root?.closest('.history-visit')
  const abertas: Range[] = []
  const feitas: Range[] = []
  const porPos = new Map<number, OperatorMark[]>()
  const semPos: OperatorMark[] = []
  for (const m of minhas) {
    if (m.pos === null) { if (!visit) semPos.push(m); continue }
    const lista = porPos.get(m.pos)
    if (lista) lista.push(m)
    else porPos.set(m.pos, [m])
  }
  const destino = (m: OperatorMark) => (m.state === 'done' ? feitas : abertas)
  /** Marca sem posição → as posições onde foi achada com o contexto (e o `Range` da primeira). */
  const achadas = new Map<number, { pos: Set<number>; range: Range }>()
  if (root && minhas.length > 0) {
    for (const entry of root.querySelectorAll<HTMLElement>('.chat-entry[data-key]')) {
      const pos = keyPos(entry.dataset.key)
      if (pos === undefined) continue
      const daqui = porPos.get(pos)
      if (!daqui && semPos.length === 0) continue
      let texto: EntryText | null = null
      const indice = () => (texto ??= indexEntryText(entry))
      for (const m of daqui ?? []) {
        const r = rangeInEntryText(indice(), m.quote, m.prefix, m.suffix)
        if (r) destino(m).push(r)
      }
      for (const m of semPos) {
        const achou = matchInEntryText(indice(), m.quote, m.prefix, m.suffix)
        if (achou?.context !== 'both') continue
        const a = achadas.get(m.id)
        if (a) a.pos.add(pos)
        else achadas.set(m.id, { pos: new Set([pos]), range: achou.range })
      }
    }
  }
  for (const m of semPos) {
    const a = achadas.get(m.id)
    if (!a || a.pos.size !== 1) continue
    destino(m).push(a.range)
    onAnchor(m.id, [...a.pos][0])
  }
  aplicar(ABERTA, abertas)
  aplicar(FEITA, feitas)
  return abertas.length + feitas.length
}

/**
 * Agenda a pintura das marcas dentro de `rootRef`: quando as marcas ou a
 * conversa mudam e quando quem chama avisa (a faixa montada da lista mudou,
 * uma dobra abriu, um caminho virou link). Uma pintura pendente por vez — nada
 * a cada quadro, a cada rolagem ou a cada evento de streaming — e nenhuma sem
 * marcas desta conversa e sem nada pintado para apagar. Devolve o aviso.
 */
export function useMarksHighlight(
  rootRef: RefObject<HTMLElement | null>, marks: OperatorMark[], engineSessionId: string | null,
  onAnchor: (id: number, pos: number) => void,
): () => void {
  const atual = useRef({ rootRef, marks, engineSessionId, onAnchor })
  atual.current = { rootRef, marks, engineSessionId, onAnchor }
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pintado = useRef(false)
  const agendar = useCallback(() => {
    if (timer.current !== undefined || !suportado()) return
    const { marks: ms, engineSessionId: conv } = atual.current
    if (!pintado.current && !ms.some((m) => m.origin === 'message' && conv && m.engineSessionId === conv)) return
    timer.current = setTimeout(() => {
      timer.current = undefined
      const a = atual.current
      pintado.current = paintMarks(a.rootRef.current, a.marks, a.engineSessionId, a.onAnchor) > 0
    }, ESPERA_MS)
  }, [])
  useEffect(() => { agendar() }, [rootRef, marks, engineSessionId, agendar])
  useEffect(() => () => {
    clearTimeout(timer.current)
    if (suportado()) { CSS.highlights.delete(ABERTA); CSS.highlights.delete(FEITA) }
  }, [])
  return agendar
}
