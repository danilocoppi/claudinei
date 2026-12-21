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

type Directive = PathRange & { followup?: { label: string; prompt: string } }
const followup = /:codex-followup\[((?:[^\]\\\r\n]|\\.)+)\]\{\s*prompt\s*=\s*(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)')\s*\}/g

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

export function fileCitations(text: string) {
  const ranges = new Map<number, Directive>()
  const spans: Directive[] = []
  for (const match of text.matchAll(followup)) {
    const start = match.index!
    const label = match[1].replace(/\\([\]\\])/g, '$1').trim()
    const prompt = (match[2] ?? match[3]).replace(/\\(["'\\])/g, '$1').trim()
    if (label && prompt && prompt.length <= 12000) spans.push({ start, end: start + match[0].length, path: '', followup: { label, prompt } })
  }
  text.replace(directive, (raw, attrs: string, start: number) => {
    const path = localPath(attrs.trim())
    if (!path) return raw
    spans.push({ start, end: start + raw.length, path })
    return raw
  })
  let plain = '', offset = 0
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start < offset) continue
    ranges.set(span.start, span)
    plain += text.slice(offset, span.start) + ' '
    offset = span.end
  }
  return { ranges, plain: plain + text.slice(offset) }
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
