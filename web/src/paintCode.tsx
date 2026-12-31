import { VFile } from 'vfile'
import rehypeHighlight from 'rehype-highlight'
import type { Element, ElementContent } from 'hast'

// Uma única instância com as mesmas linguagens do visualizador. Reconstrói
// somente spans com classes de cor e texto, sem interpretar HTML da conversa.
const highlight = rehypeHighlight()
function token(child: ElementContent, index: number): React.ReactNode {
  if (child.type === 'text') return child.value
  if (child.type !== 'element') return null
  const names = child.properties.className
  return <span key={index} className={Array.isArray(names) ? names.join(' ') : undefined}>{child.children.map(token)}</span>
}

export function paintCode(lang: string, text: string) {
  const code: Element = {
    type: 'element', tagName: 'code', properties: { className: ['language-' + lang] },
    children: [{ type: 'text', value: text }],
  }
  highlight({ type: 'root', children: [{ type: 'element', tagName: 'pre', properties: {}, children: [code] }] },
    new VFile())
  return code.children.map(token)
}
