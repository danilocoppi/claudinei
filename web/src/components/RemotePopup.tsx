import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { copyText } from '../clipboard'
import type { Destination } from './RemoteMessages'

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
