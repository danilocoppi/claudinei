import { useState } from 'react'
import { useTranslation } from 'react-i18next'

/** Compartilhado pela imagem avulsa e pela prévia dentro de parágrafos Markdown. */
export function FileImage({ url, name, title, embedded }: {
  url: string; name: string; title?: string; embedded?: boolean
}) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  if (failed) return <span role="status">
    {embedded && name && <>{name} · </>}{t('fileViewer.noPreview')}{' '}
    <button type="button" className="ghost" onClick={e => {
      e.preventDefault()
      e.stopPropagation()
      setFailed(false)
    }}>{t('fileViewer.retryImage')}</button>
  </span>
  return <img src={url} alt={name} title={title} onError={() => setFailed(true)}
    loading={embedded ? 'lazy' : undefined} decoding="async"
    style={embedded ? { maxWidth: '100%', height: 'auto', verticalAlign: 'middle' }
      : { maxWidth: '100%', display: 'block', margin: '0 auto' }} />
}
