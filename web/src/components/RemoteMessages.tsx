import { memo, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { RemoteLine } from '../../../shared/remote'
import { isWebHref, localProtocol, normalizeHref } from '../../../shared/file-references'
import { remarkFileCitations, fileCitations } from '../chat/fileCitations'
import rehypeFilePaths from '../rehypeFilePaths'
import { copyText } from '../clipboard'
import { MarkdownPre } from './MarkdownPre'

export interface Destination { type: 'web' | 'file'; value: string }

export const RemoteMessage = memo(function RemoteMessage({ role, text, dictated, open }: RemoteLine & {
  open: (link: Destination) => void
}) {
  const { t } = useTranslation()
  // Operator text and pasted commands should retain their literal formatting.
  if (role === 'user') return <article className="rc-user">
    {dictated && <small>{t('mic.dictated')}</small>}{text}
  </article>
  const citations = text.includes(':codex-') ? fileCitations(text).ranges : undefined
  function link(value: string, label: React.ReactNode, local = false) {
    const web = !local && /^https?:\/\//i.test(value)
    if (!value || (!local && !web && isWebHref(value))) return <>{label}</>
    const target: Destination = web ? { type: 'web', value } : { type: 'file', value: local ? value : normalizeHref(value) }
    return <button className="rc-link" type="button" onClick={() => open(target)}>{label || target.value}</button>
  }
  return <article className={'markdown rc-' + role}>
    <ReactMarkdown skipHtml
      remarkPlugins={citations?.size ? [remarkGfm, [remarkFileCitations, citations]] : [remarkGfm]}
      rehypePlugins={[rehypeFilePaths]}
      urlTransform={url => localProtocol.test(url) ? url : defaultUrlTransform(url)}
      components={{
        pre: MarkdownPre,
        a: ({ href, children, node }) => {
          const path = node?.properties['data-file']
          if (typeof path === 'string') return link(path, children, true)
          return link(href ?? '', children)
        },
        img: ({ src, alt }) => link(src ?? '', alt || src),
      }}>{text}</ReactMarkdown>
  </article>
})

const images: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' }

export function RemotePopup({ link, close, load }: {
  link: Destination; close: () => void; load: (path: string, signal: AbortSignal) => Promise<Response>
}) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const [file, setFile] = useState<{ url: string; text?: string; image?: boolean }>()
  const [error, fail] = useState(false)
  const [copied, copy] = useState(false)
  const web = link.type === 'web'
  const name = link.value.split('/').pop() || link.value
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    const control = new AbortController()
    let url: string | undefined
    if (!web) void load(link.value, control.signal).then(async res => {
      const kind = res.headers.get('X-File-Kind') || ''
      const blob = await res.blob()
      const image = kind === 'image' && images[name.split('.').pop()!.toLowerCase()]
      const text = ['text', 'markdown', 'code'].includes(kind) && blob.size <= 300000 ? await blob.text() : undefined
      if (control.signal.aborted) return
      url = URL.createObjectURL(blob.slice(0, blob.size, image || 'application/octet-stream'))
      setFile({ url, text, image: !!image })
    }).catch(() => { if (!control.signal.aborted) fail(true) })
    return () => {
      control.abort()
      if (url) URL.revokeObjectURL(url)
      el.close()
    }
  }, [link])
  return <dialog ref={dialog} className="rc-popup" aria-labelledby="rc-popup-title" onCancel={close}
    onClick={e => { if (e.target === e.currentTarget) close() }}>
    <div>
      <header><strong id="rc-popup-title">{web ? t('externalLink.title') : name}</strong>
        <button onClick={close} aria-label={t('common.close')}>×</button></header>
      <p dir="ltr">{link.value}</p>
      {!web && (error ? <p role="alert">{t('remote.unavailableFile')}</p> : !file ? <p>{t('common.loading')}</p>
        : file.image ? <img alt={name} src={file.url}/> : file.text != null ? <pre>{file.text}</pre> : <p>{t('fileViewer.noPreview')}</p>)}
      <footer>
        <button onClick={() => void copyText(link.value).then(copy)}>{t(copied ? 'common.copied' : 'common.copy')}</button>
        {web && <a className="rc-primary" href={link.value} target="_blank" rel="noopener noreferrer">{t('externalLink.open')}</a>}
        {file && <a className="rc-primary" download={name} href={file.url}>{t('fileViewer.download')}</a>}
      </footer>
    </div>
  </dialog>
}
