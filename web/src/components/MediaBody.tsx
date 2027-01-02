import { useState } from 'react'
import { useTranslation } from 'react-i18next'

export function DownloadOnly({ url, message }: { url: string; message: string }) {
  const { t } = useTranslation()
  return (
    <div style={{ textAlign: 'center', color: 'var(--text-dim)', padding: '24px 0' }}>
      <p>{message}</p>
      <a href={url} download style={{ color: 'var(--accent)' }}>{t('fileViewer.download')}</a>
    </div>
  )
}

/**
 * Vídeo e áudio no player nativo do navegador. `preload="metadata"` busca só o
 * cabeçalho (duração, dimensões) — o resto vem por Range quando der play — e
 * nada toca sozinho. A extensão diz pouco sobre o codec (um .mov pode trazer um
 * que o navegador não decodifica): se o player falhar, sobra o download.
 */
export function MediaBody({ kind, url }: { kind: 'video' | 'audio'; url: string }) {
  const { t } = useTranslation()
  const [falhou, setFalhou] = useState(false)
  if (falhou) return <DownloadOnly url={url} message={t('fileViewer.unsupportedMedia')} />
  const onError = () => setFalhou(true)
  return kind === 'video'
    ? <video className="file-media file-media--video" src={url} controls preload="metadata" onError={onError} />
    : <audio className="file-media file-media--audio" src={url} controls preload="metadata" onError={onError} />
}
