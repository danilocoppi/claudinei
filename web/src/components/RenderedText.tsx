import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import type { Components } from 'react-markdown'
import type { FileKind } from '../files'
import { fileContentUrl, kindOfPath, langOfPath } from '../files'
import { isWebHref, localProtocol, normalizeHref } from '../../../shared/file-references'
import { useStore } from '../store'
import { MarkdownPre } from './MarkdownPre'
import { FileImage } from './FileImage'

// Em docs/guia.md, "capturas/a.png" é relativo a docs/. O servidor resolve
// os segmentos ../ e valida o escopo e os symlinks ao servir o arquivo.
function documentImagePath(document: string, src: string) {
  if (!src || isWebHref(src) || /^file:\/\/[^/]/i.test(src)) return
  const target = normalizeHref(src.split(/[?#]/, 1)[0])
  if (!target || kindOfPath(target) !== 'image') return
  if (target.startsWith('/') || target.startsWith('~/')) return target
  return document.slice(0, document.lastIndexOf('/') + 1) + target
}

/**
 * Só a renderização de um texto JÁ carregado — quem busca o conteúdo (e trata
 * loading, erro e gravação) é o TextDocument. Ficam separados porque o editor
 * precisa renderizar o mesmo texto sem repetir a busca, e porque o
 * TextDocument não pode importar do FileViewerModal, que importa dele.
 */
export function RenderedText({ kind, text, name, path, projectId }: {
  kind: FileKind; text: string; name: string; path: string; projectId?: number
}) {
  const openExternalLink = useStore((s) => s.openExternalLink)
  // Links do markdown visualizado também passam pela confirmação de link externo.
  const mdComponents: Components = {
    pre: MarkdownPre,
    img: ({ src, alt, title }) => {
      const image = documentImagePath(path, src ?? '')
      if (!image) return <>{alt || title}</>
      const url = fileContentUrl(image, projectId)
      return <FileImage key={url} url={url} name={alt ?? ''} title={title} embedded />
    },
    a: ({ href, children }) => (
      href && !href.startsWith('#')
        ? <a href={href} rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternalLink(href) }}>{children}</a>
        : <a href={href}>{children}</a>
    ),
  }

  if (kind === 'markdown') {
    return (
      <div className="markdown" style={{ lineHeight: 1.6 }}>
        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={mdComponents}
          urlTransform={(url, key) => key === 'src' && localProtocol.test(url) ? url : defaultUrlTransform(url)}>
          {text}
        </ReactMarkdown>
      </div>
    )
  }

  // Código: colore com o MESMO pipeline do chat (fence markdown → rehypeHighlight,
  // sem innerHTML). Fence maior que qualquer sequência de ``` do arquivo (não
  // quebra em arquivos que contêm markdown); cap de 300KB — acima disso o
  // highlight travaria a UI e cai no <pre> puro.
  const lang = kind === 'code' ? langOfPath(name) : null
  if (lang && text.length <= 300_000) {
    const runs = text.match(/`{3,}/g)
    const fence = '`'.repeat(Math.max(3, ...(runs?.map((r) => r.length + 1) ?? [0])))
    return (
      <div className="markdown code-preview" style={{ lineHeight: 1.55 }}>
        <ReactMarkdown rehypePlugins={[rehypeHighlight]} components={{ pre: MarkdownPre }}>
          {`${fence}${lang}\n${text}\n${fence}`}
        </ReactMarkdown>
      </div>
    )
  }

  return (
    <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: 0, fontFamily: 'monospace', fontSize: 13 }}>
      {text}
    </pre>
  )
}
