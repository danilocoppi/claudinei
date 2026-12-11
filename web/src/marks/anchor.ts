/**
 * Achar de novo, no texto renderizado de uma mensagem, o trecho que o operador
 * marcou. O `quote` veio do `Selection.toString()` (o Chromium põe `\n` entre
 * os blocos) e o `prefix`/`suffix` do `Range.toString()` (os nós de texto
 * colados, sem separador): os dois lados só batem ignorando TODO espaço em
 * branco. A busca roda sobre o texto sem espaços e cada caractere dele lembra
 * de que nó de texto e posição veio, para montar o `Range` de volta.
 */
import { CONTEXT_CHARS } from '../chat/selection'

/** O texto das mensagens de uma entrada, sem espaços, com a origem de cada caractere. */
export interface EntryText {
  /** Só os caracteres que não são espaço, na ordem do documento. */
  compact: string
  nodes: Text[]
  /** Para cada caractere de `compact`: o índice do nó em `nodes`... */
  node: number[]
  /** ...e a posição dentro dele. */
  offset: number[]
  /** Onde cada `[data-msg-text]` começa em `compact`. */
  starts: Set<number>
}

const ESPACO = /\s/
const semEspaco = (s: string) => s.replace(/\s+/g, '')

/** Junta os nós de texto dos `[data-msg-text]` de `entry` (fora deles não conta). */
export function indexEntryText(entry: Element): EntryText {
  const out: EntryText = { compact: '', nodes: [], node: [], offset: [], starts: new Set() }
  const partes: string[] = []
  for (const msg of entry.querySelectorAll('[data-msg-text]')) {
    // Um `[data-msg-text]` dentro de outro já foi lido pelo de fora.
    if (msg.parentElement?.closest('[data-msg-text]')) continue
    out.starts.add(partes.length)
    const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const text = n.nodeValue ?? ''
      const i = out.nodes.length
      out.nodes.push(n)
      for (let k = 0; k < text.length; k++) {
        if (ESPACO.test(text[k])) continue
        partes.push(text[k])
        out.node.push(i)
        out.offset.push(k)
      }
    }
  }
  out.compact = partes.join('')
  return out
}

/**
 * Quanto do contexto bateu na ocorrência escolhida: `both` (o `prefix` termina
 * logo antes e o `suffix` começa logo depois), `one` (só um dos lados) ou
 * `none` (nenhum).
 */
export type ContextMatch = 'both' | 'one' | 'none'

export interface QuoteMatch {
  range: Range
  context: ContextMatch
}

/**
 * O trecho dentro do texto já indexado, com quanto do contexto bateu. Com mais
 * de uma ocorrência, fica a que tem os dois lados; sem nenhuma assim, a que tem
 * um lado só; sem essa também, a primeira.
 *
 * Um `prefix` mais curto que o contexto guardado (`CONTEXT_CHARS`) chegou ao
 * começo da mensagem: só bate na ocorrência que começa uma mensagem — a mesma
 * frase citada no meio de outra (o `> trecho` do balão do operador) não. O
 * `suffix` curto não diz nada assim: a mensagem ao vivo ainda cresce no fim.
 */
export function matchInEntryText(t: EntryText, quote: string, prefix: string, suffix: string): QuoteMatch | null {
  const q = semEspaco(quote)
  if (!q) return null
  const first = t.compact.indexOf(q)
  if (first < 0) return null
  const p = semEspaco(prefix)
  const s = semEspaco(suffix)
  const noComeco = prefix.length < CONTEXT_CHARS
  let at = first
  let context: ContextMatch = 'none'
  for (let i = first; i >= 0; i = t.compact.indexOf(q, i + 1)) {
    const antes = i >= p.length && t.compact.slice(i - p.length, i) === p && (!noComeco || t.starts.has(i - p.length))
    const depois = t.compact.startsWith(s, i + q.length)
    if (antes && depois) { at = i; context = 'both'; break }
    if ((antes || depois) && context === 'none') { at = i; context = 'one' }
  }
  const fim = at + q.length - 1
  const range = document.createRange()
  range.setStart(t.nodes[t.node[at]], t.offset[at])
  range.setEnd(t.nodes[t.node[fim]], t.offset[fim] + 1)
  return { range, context }
}

/** O `Range` do trecho dentro do texto já indexado (ver `matchInEntryText`), ou null. */
export function rangeInEntryText(t: EntryText, quote: string, prefix: string, suffix: string): Range | null {
  return matchInEntryText(t, quote, prefix, suffix)?.range ?? null
}

/** O trecho `quote` no texto das mensagens de `entry`, ou null se não estiver lá. */
export function findQuoteRange(entry: Element, quote: string, prefix: string, suffix: string): Range | null {
  return rangeInEntryText(indexEntryText(entry), quote, prefix, suffix)
}
