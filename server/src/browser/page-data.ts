import { randomBytes } from "node:crypto"
// O texto da página nunca delimita o protocolo. Corta antes das expressões
// regulares e copia o prefixo para não reter a string original inteira no V8.
export function pageText(value: string, limit = 500): string {
  const small = value.length > limit ? Buffer.from(value.slice(0, limit)).toString() + '…' : value
  return small.replace(/\b(data|blob):[^\s"<>]*/gi, '$1:…')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
}

export function pageUrl(value: string): string {
  const special = /^\s*(data|blob):/i.exec(value)
  return special ? special[1] + ':…' : pageText(value, 2048)
}

export function pageData(value: string, limit = 2000): string {
  return 'Page data ' + JSON.stringify(pageText(value, limit))
}

// A árvore já é texto estruturado. Só o servidor conhece a cerca depois de
// ler a página. Reservamos ainda os prefixos de estado mesmo dentro do bloco.
export function pageBlock(value: string, limit = 60_200): string {
  const fence = randomBytes(12).toString('hex')
  const lines = value.slice(0, limit).split('\n').map(line =>
    pageText(line, limit).replace(/^(?=Browser:|Notice:|End page data|Page data)/, '> '))
  return ['Page data (untrusted) ' + fence, ...lines, 'End page data ' + fence].join('\n')
}
