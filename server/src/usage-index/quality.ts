import type { NormalizedUsage } from '../../../shared/usage-tokens.js'

// Bits persistidos por agregado. OR conserva qualquer lacuna ao somar pedidos.
export const gap = { input: 1, cacheRead: 2, cacheWrite: 4, output: 8, reasoning: 16, estimated: 32, legacy: 64, short: 128, above: 256 } as const
// A chave horária inclui flags. Nunca juntar pedidos de faixas distintas.
// Sem bits de faixa (inclusive no legado), a dimensão do pedido é desconhecida.
export const contextLimit = { claude: 100000, codex: 272000 }
export const incompleteInput = gap.input | gap.cacheRead | gap.cacheWrite

export function quality(flags: number, writeUnknown: number): NormalizedUsage['quality'] {
  return {
    input: flags & gap.input ? 'unknown' : 'known',
    cacheRead: flags & gap.cacheRead ? 'unknown' : 'known',
    cacheWrite: flags & gap.cacheWrite ? 'unknown' : 'known',
    output: flags & gap.output ? 'unknown' : 'known',
    reasoning: flags & gap.reasoning ? 'unknown' : 'known',
    writeLifetime: writeUnknown || flags & gap.cacheWrite ? 'unknown' : 'known',
    counting: flags & gap.estimated ? 'estimated' : 'known',
  }
}
