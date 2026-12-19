import type {} from 'remark-parse'
import type {} from 'mdast-util-to-hast'
import type { Plugin } from 'unified'
import type { State } from 'micromark-util-types'
import type { PathRange } from '../files'

declare module 'micromark-util-types' {
  interface TokenTypeMap { codexFileCitation: 'codexFileCitation' }
}

// Atributos entre aspas podem conter espaços, chaves e caracteres de Markdown.
// Só o path é um destino. Nenhum atributo da mensagem vira HTML ou URL.
const directive = /:codex-file-citation\{((?:[^{}"'\r\n]|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')*)\}/g
const attribute = /\s*([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"']+))/y

function localPath(attrs: string): string | undefined {
  let path: string | undefined
  attribute.lastIndex = 0
  while (attribute.lastIndex < attrs.length) {
    const match = attribute.exec(attrs)
    if (!match) return
    if (match[1] !== 'path') continue
    if (path !== undefined) return
    path = (match[2] ?? match[3] ?? match[4]).replace(/\\(["'\\])/g, '$1')
  }
  if (!path?.trim() || /[\x00-\x1f]/.test(path) || /^\s*(?:[a-z][\w+.-]*:|\/\/)/i.test(path)) return
  return path
}

export function fileCitations(text: string) {
  const ranges = new Map<number, PathRange>()
  const plain = text.replace(directive, (raw, attrs: string, start: number) => {
    const path = localPath(attrs.trim())
    if (!path) return raw
    ranges.set(start, { start, end: start + raw.length, path })
    return ' '
  })
  return { ranges, plain }
}

// Consome a citação como uma unidade antes de o Markdown interpretar o nome
// do arquivo. O próprio parser exclui exemplos em código e destinos de links.
export const remarkFileCitations: Plugin<[Map<number, PathRange>]> = function (ranges) {
  const data = this.data()
  const syntax = data.micromarkExtensions ??= []
  const handlers = data.fromMarkdownExtensions ??= []
  syntax.push({
    text: {
      58: { // ':'
        tokenize(effects, ok, nok) {
          const range = ranges.get(this.now().offset)
          if (!range) return nok
          const consume: State = code => {
            if (this.now().offset === range.end) {
              effects.exit('codexFileCitation')
              return ok(code)
            }
            if (code === null) return nok(code)
            effects.consume(code)
            return consume
          }
          return code => {
            effects.enter('codexFileCitation')
            return consume(code)
          }
        },
      },
    },
  })
  handlers.push({
    enter: {
      codexFileCitation(token) {
        const { path } = ranges.get(token.start.offset)!
        const label = path.split('/').pop() || path
        if (this.stack.some(node => node.type === 'link' || node.type === 'linkReference')) {
          this.enter({ type: 'text', value: label }, token)
        } else {
          this.enter({
            type: 'link', url: '#', title: path, children: [{ type: 'text', value: label }],
            data: { hProperties: { 'data-file': path } },
          }, token)
        }
      },
    },
    exit: { codexFileCitation(token) { this.exit(token) } },
  })
}
