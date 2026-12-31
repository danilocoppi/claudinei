import { isValidElement, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import 'highlight.js/styles/github-dark.css'
import { CopyButton } from './CopyButton'

// Texto cru do bloco, inclusive quando a busca dividiu o conteúdo para destacar um trecho.
type HastNode = { type?: string; value?: string; children?: HastNode[] }
export function hastText(node: HastNode | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(hastText).join('')
}

// Só o bloco colorido redesenha quando chega o realce. A classe hljs
// reserva o padding e a rolagem desde a primeira pintura.
type Painter = typeof import('../paintCode').paintCode
let paint: Painter | undefined
function ColoredCode({ lang, text, className }: { lang: string; text: string; className: string }) {
  const [state, set] = useState(paint ? 'ready' : 'loading')
  useEffect(() => {
    if (state !== 'loading') return
    let current = true
    void import('../paintCode').then(m => {
      paint = m.paintCode
      if (current) set('ready')
    }, () => { if (current) set('error') })
    return () => { current = false }
  }, [state])
  return <code className={'hljs ' + className}>{paint ? paint(lang, text) : text}</code>
}

/**
 * `<pre>` do markdown (chat e visualizador) com botão de copiar: sugestões de
 * comandos/códigos em bloco são copiáveis com 1 clique (o texto vem do nó hast,
 * cru, sem os spans de highlight).
 */
export function MarkdownPre({ node, children, ...props }: ComponentProps<'pre'> & { node?: unknown; children?: ReactNode }) {
  const raw = hastText(node as HastNode)
  const text = raw.replace(/\n$/, '')
  const code = isValidElement(children) && children.type === 'code' ? children.props : undefined
  const lang = /(?:^|\s)language-(\S+)/.exec(code?.className ?? '')?.[1]
  return (
    <div className="copy-wrap">
      <pre {...props}>{lang && typeof code.children === 'string'
        ? <ColoredCode lang={lang} text={raw} className={code.className} /> : children}</pre>
      {text && <CopyButton text={text} />}
    </div>
  )
}
