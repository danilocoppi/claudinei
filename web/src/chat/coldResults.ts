import { deflateSync, inflateSync } from 'fflate'
import type { ChatItem } from '../types'

type Call = Extract<ChatItem, { kind: 'tool_call' }>
const visited = new WeakSet<Call>()
const minimum = 8192

// Guarda exatamente as unidades UTF-16, inclusive BOM e surrogates isolados.
// O getter fica no objeto novo e não fecha sobre o item original. Dessa forma
// nem o histórico inteiro nem a saída ficam presos na fila ao trocar de conta.
function lazyResult(fields: Omit<Call, 'result'>, packed: Uint8Array, length: number): Call {
  return {
    ...fields,
    get result() {
      const units = new Uint16Array(length)
      inflateSync(packed, { out: new Uint8Array(units.buffer) })
      let text = ''
      for (let i = 0; i < units.length; i += 8192) {
        text += String.fromCharCode(...units.subarray(i, i + 8192))
      }
      return text
    },
  }
}

function compact(item: Call, result: string): Call {
  const { result: _result, ...fields } = item
  const units = new Uint16Array(result.length)
  for (let i = 0; i < units.length; ++i) units[i] = result.charCodeAt(i)
  const packed = deflateSync(new Uint8Array(units.buffer), { level: 1, mem: 4 })
  if (packed.byteLength >= result.length * 0.8) return item
  const next = lazyResult(fields, packed, result.length)
  visited.add(next)
  return next
}

// Só revisita o que ganhou um novo resultado (applyEvent troca o objeto).
// Uma fatia por vez, sem truncar dados nem gravar conversas no navegador.
export function compactSlice(items: ChatItem[], start = 0, budgetMs = 4) {
  const end = performance.now() + budgetMs
  let next = items
  for (let i = start; i < items.length; i++) {
    const item = items[i]
    if (item.kind !== 'tool_call' || visited.has(item)) continue
    visited.add(item)
    if (!item.result || item.result.length < minimum || item.result.length > 512 * 1024) continue
    const cold = compact(item, item.result)
    if (cold !== item) {
      if (next === items) next = items.slice()
      next[i] = cold
    }
    if (performance.now() >= end) return { items: next, cursor: i + 1 }
  }
  return { items: next, cursor: items.length }
}
