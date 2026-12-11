/**
 * Achar de novo, no texto renderizado de uma mensagem, o trecho que o operador
 * marcou. O `quote` veio do `Selection.toString()` (o Chromium põe `\n` entre
 * os blocos) e o `prefix`/`suffix` do `Range.toString()` (os nós de texto
 * colados, sem separador): os dois lados só batem ignorando TODO espaço em
 * branco. A busca roda sobre o texto sem espaços e cada caractere dele lembra
 * de que nó de texto e posição veio, para montar o `Range` de volta.
 */

/** O texto das mensagens de uma entrada, sem espaços, com a origem de cada caractere. */
export interface EntryText {
  /** Só os caracteres que não são espaço, na ordem do documento. */
  compact: string
  nodes: Text[]
  /** Para cada caractere de `compact`: o índice do nó em `nodes`... */
  node: number[]
  /** ...e a posição dentro dele. */
  offset: number[]
}

const ESPACO = /\s/
const semEspaco = (s: string) => s.replace(/\s+/g, '')

/** Junta os nós de texto dos `[data-msg-text]` de `entry` (fora deles não conta). */
export function indexEntryText(entry: Element): EntryText {
  const out: EntryText = { compact: '', nodes: [], node: [], offset: [] }
  const partes: string[] = []
  for (const msg of entry.querySelectorAll('[data-msg-text]')) {
    // Um `[data-msg-text]` dentro de outro já foi lido pelo de fora.
    if (msg.parentElement?.closest('[data-msg-text]')) continue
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
 * O `Range` do trecho dentro do texto já indexado. Com mais de uma ocorrência,
 * fica a que tem o `prefix` terminando logo antes e o `suffix` começando logo
 * depois (sem espaços); se nenhuma tiver os dois, a primeira.
 */
export function rangeInEntryText(t: EntryText, quote: string, prefix: string, suffix: string): Range | null {
  const q = semEspaco(quote)
  if (!q) return null
  const first = t.compact.indexOf(q)
  if (first < 0) return null
  const p = semEspaco(prefix)
  const s = semEspaco(suffix)
  let at = first
  for (let i = first; i >= 0; i = t.compact.indexOf(q, i + 1)) {
    const antes = i >= p.length && t.compact.slice(i - p.length, i) === p
    const depois = t.compact.startsWith(s, i + q.length)
    if (antes && depois) { at = i; break }
  }
  const fim = at + q.length - 1
  const r = document.createRange()
  r.setStart(t.nodes[t.node[at]], t.offset[at])
  r.setEnd(t.nodes[t.node[fim]], t.offset[fim] + 1)
  return r
}

/** O trecho `quote` no texto das mensagens de `entry`, ou null se não estiver lá. */
export function findQuoteRange(entry: Element, quote: string, prefix: string, suffix: string): Range | null {
  return rangeInEntryText(indexEntryText(entry), quote, prefix, suffix)
}
