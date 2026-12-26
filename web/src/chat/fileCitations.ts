import type {} from 'remark-parse'
import type {} from 'mdast-util-to-hast'
import type { Plugin } from 'unified'
import type { State } from 'micromark-util-types'
import { fileCitations, followup, type Directive } from '../../../shared/file-references'
export { fileCitations }

declare module 'micromark-util-types' {
  interface TokenTypeMap { codexFileCitation: 'codexFileCitation' }
}

// O preview de streaming é texto simples e não monta o Markdown por delta.
export function followupPreview(text: string) {
  if (!text.includes(':codex-followup')) return text
  const cleaned = text.replace(followup, (_, label: string) => label)
  const partial = cleaned.lastIndexOf(':codex-followup[')
  if (partial === -1 || cleaned.indexOf('\n', partial) !== -1) return cleaned
  const tail = cleaned.slice(partial)
  if (tail.endsWith('}')) return cleaned
  return cleaned.slice(0, partial) + tail.slice(16).split(']')[0] + '…'
}

// Consome a citação como uma unidade antes de o Markdown interpretar o nome
// do arquivo. O próprio parser exclui exemplos em código e destinos de links.
export const remarkFileCitations: Plugin<[Map<number, Directive>]> = function (ranges) {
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
        const { path, followup } = ranges.get(token.start.offset)!
        const label = followup?.label ?? (path.split('/').pop() || path)
        if (this.stack.some(node => node.type === 'link' || node.type === 'linkReference')) {
          this.enter({ type: 'text', value: label }, token)
        } else {
          this.enter({
            type: 'link', url: '#', title: followup ? null : path, children: [{ type: 'text', value: label }],
            data: { hProperties: followup ? { 'data-followup': String(token.start.offset) } : { 'data-file': path } },
          }, token)
        }
      },
    },
    exit: { codexFileCitation(token) { this.exit(token) } },
  })
}
