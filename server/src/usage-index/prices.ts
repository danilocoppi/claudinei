/**
 * Preços de API dos modelos Claude, em US$ por milhão de tokens, para a página Uso estimar o
 * custo equivalente (com assinatura, vale como proporção). Fonte: tabela de modelos da
 * Anthropic (cache de 10/12/2026); as leituras de cache sem valor publicado seguem 0,1 ×
 * entrada. Gravação de cache: 5 min = 1,25 × entrada, 1 h = 2 × entrada.
 */
export interface Price { input: number; output: number; cacheRead: number }

const TABLE: Array<[prefix: string, price: Price]> = [
  ['claude-fable-5-2', { input: 8, output: 40, cacheRead: 0.2 }],
  ['claude-fable-5-1', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-fable-5', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-mythos-5-2', { input: 8, output: 40, cacheRead: 0.2 }],
  ['claude-mythos-5-1', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-opus-5-6', { input: 4, output: 20, cacheRead: 0.2 }],
  ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.2 }],
  ['claude-opus-5', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-sonnet-5-6', { input: 2, output: 10, cacheRead: 0.1 }],
  ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.1 }],
  ['claude-sonnet-5', { input: 2, output: 10, cacheRead: 0.2 }],
  ['claude-sonnet-4-6', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-haiku-5-5', { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  ['claude-haiku-4-5', { input: 1, output: 5, cacheRead: 0.1 }],
]
// O prefixo mais longo primeiro: `claude-opus-5` é prefixo de `claude-opus-5-5`.
const ORDERED = [...TABLE].sort((a, b) => b[0].length - a[0].length)

/** Preço do modelo pelo id gravado no histórico (aceita sufixos como `-20251001` e `[1m]`); null sem preço. */
export function priceFor(model: string): Price | null {
  const id = model.trim().toLowerCase()
  for (const [prefix, price] of ORDERED) {
    if (id === prefix || (id.startsWith(prefix) && /^[-[@]/.test(id.slice(prefix.length)))) return price
  }
  return null
}

/** Custo em US$ de um conjunto de tokens. */
export function costUsd(
  t: { input: number; output: number; cacheRead: number; write5m: number; write1h: number },
  p: Price,
): { input: number; output: number; read: number; write: number; total: number } {
  const input = (t.input * p.input) / 1e6
  const output = (t.output * p.output) / 1e6
  const read = (t.cacheRead * p.cacheRead) / 1e6
  const write = (t.write5m * p.input * 1.25 + t.write1h * p.input * 2) / 1e6
  return { input, output, read, write, total: input + output + read + write }
}
