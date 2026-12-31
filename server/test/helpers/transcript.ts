/** Linhas sintéticas do Claude, com UUID e relógio determinísticos. */
export const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const T0 = Date.parse('2026-12-22T10:00:00.000Z')
const hora = (n: number) => new Date(T0 + n * 60_000).toISOString()

export type Linha = { n: number; json: string }
export const linha = (n: number, extra: object): Linha =>
  ({ n, json: JSON.stringify({ parentUuid: n > 1 ? U(n - 1) : null, isSidechain: false, ...extra, uuid: U(n), timestamp: hora(n), gitBranch: 'main' }) })
export const op = (n: number, text: string) => linha(n, { type: 'user', message: { role: 'user', content: text } })
export const ag = (n: number, text: string) => linha(n, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
export const fronteira = (n: number) => linha(n, { type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 9 } })
/** O que a CLI grava em volta, sem `uuid`. */
const meta = (texto: string): Linha => ({ n: 0, json: JSON.stringify({ type: 'bridge-session', sessionId: texto }) })
/** A cópia: o mesmo registro, às vezes com o ramo do git de agora. */
export const copia = (l: Linha): Linha => ({ n: l.n, json: l.json.replace('"gitBranch":"main"', '"gitBranch":"outra"') })
export const texto = (ls: Linha[]) => ls.map((l) => `${l.json}\n`).join('')

/** Duas compactações: a segunda regrava o bloco da primeira, com a fronteira dentro. */
export const a = [op(1, 'continue'), ag(2, 'um'), op(3, 'continue'), ag(4, 'dois é ação'), op(5, 'outra'), ag(6, 'três')]
export const b = [fronteira(7), op(8, 'continue'), ag(9, 'quatro'), op(10, 'fim'), ag(11, 'cinco')]
export const c = [fronteira(12), op(13, 'depois'), ag(14, 'seis')]
export const conversa = [
  ...a, meta('m1'), ...a.slice(0, 4).map(copia), ...b,
  ...a.slice(2, 4).map(copia), meta('m2'), ...a.slice(0, 2).map(copia), ...b.slice(0, 3).map(copia), ...c,
]
export const originais = [...a, ...b, ...c].map((l) => l.n)

/** O corte cai entre dois bytes do emoji da última linha. */
export function bordaUtf8() {
  const inicio = texto([op(1, 'ação')])
  const completo = Buffer.from(inicio + texto([ag(2, 'antes 🎯 depois')]))
  const corte = completo.indexOf('🎯') + 2
  return { completo, corte, truncado: completo.subarray(0, corte), pos: Buffer.byteLength(inicio) }
}
