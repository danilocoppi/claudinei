import { create } from 'zustand'
import { toQuote } from './selection'

/**
 * Etiquetas de "Conversar sobre": trechos da conversa guardados acima do campo,
 * por terminal, que viram citações no começo da próxima mensagem enviada pelo
 * campo. Ficam no navegador com o mesmo tempo de vida do rascunho: trocar de
 * terminal (o `ChatInput` é remontado) ou recarregar a página não as perde.
 */
export const REF_CHIPS_KEY = 'claudinei.refChips'

export interface RefChip { id: string; text: string }

type Chips = Record<string, RefChip[]>

interface RefChipsState {
  /** Etiquetas por `localId`, na ordem de adição. Terminal sem etiqueta não tem chave. */
  chips: Chips
  add: (localId: string, text: string) => void
  remove: (localId: string, id: string) => void
  clear: (localId: string) => void
  /**
   * Devolve etiquetas tiradas por um envio que falhou: elas voltam na frente
   * das que entraram depois, sem repetir as que ainda estão lá.
   */
  restore: (localId: string, chips: RefChip[]) => void
}

const isChip = (v: unknown): v is RefChip =>
  !!v && typeof v === 'object' && typeof (v as RefChip).id === 'string' && typeof (v as RefChip).text === 'string'

function readAll(): Chips {
  try {
    const raw = localStorage.getItem(REF_CHIPS_KEY)
    if (!raw) return {}
    const v = JSON.parse(raw) as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    // Só listas de etiquetas bem formadas: o resto é lixo de outra versão.
    const out: Chips = {}
    for (const [localId, list] of Object.entries(v as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      const chips = list.filter(isChip)
      if (chips.length) out[localId] = chips
    }
    return out
  } catch {
    return {}
  }
}

function writeAll(chips: Chips): void {
  try { localStorage.setItem(REF_CHIPS_KEY, JSON.stringify(chips)) } catch { /* só não persiste */ }
}

/** Troca a lista de um terminal (lista vazia tira a chave) e grava. */
function withList(chips: Chips, localId: string, list: RefChip[]): Chips {
  const next = { ...chips }
  if (list.length) next[localId] = list
  else delete next[localId]
  writeAll(next)
  return next
}

export const reloadRefChips = () => useRefChips.setState({chips:readAll()})

let seq = 0
/** `crypto.randomUUID` só existe em contexto seguro, e o Claudinei também roda por http na rede local. */
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export const useRefChips = create<RefChipsState>((set) => ({
  chips: readAll(),
  add: (localId, text) => {
    if (!text.trim()) return
    set((s) => ({ chips: withList(s.chips, localId, [...(s.chips[localId] ?? []), { id: newId(), text }]) }))
  },
  remove: (localId, id) => {
    set((s) => ({ chips: withList(s.chips, localId, (s.chips[localId] ?? []).filter((c) => c.id !== id)) }))
  },
  clear: (localId) => {
    set((s) => (s.chips[localId] ? { chips: withList(s.chips, localId, []) } : s))
  },
  restore: (localId, chips) => {
    if (!chips.length) return
    set((s) => {
      const atuais = s.chips[localId] ?? []
      const voltam = chips.filter((c) => !atuais.some((a) => a.id === c.id))
      return { chips: withList(s.chips, localId, [...voltam, ...atuais]) }
    })
  },
}))

/**
 * A mensagem com as etiquetas: as citações na ordem de adição, separadas por
 * uma linha em branco, e depois o texto digitado (sem texto, só as citações).
 */
export function expandRefs(chips: RefChip[], typed: string): string {
  const quotes = chips.map((c) => toQuote(c.text)).join('\n\n')
  if (!quotes) return typed
  return typed.trim() ? `${quotes}\n\n${typed}` : quotes
}
