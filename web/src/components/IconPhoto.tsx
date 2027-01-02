import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { req } from '../api'
import { Icon } from './Icon'

const SIDE = 96
const MAX_BYTES = 5 * 1024 * 1024

// A extensão e o tipo informado pelo aparelho podem não corresponder ao arquivo.
async function decode(file: File) {
  if (!file.size || file.size > MAX_BYTES) throw Error()
  const bytes = new Uint8Array(await file.arrayBuffer())
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (!(header.startsWith('\x89PNG\r\n\x1a\n') ||
      header.startsWith('\xff\xd8\xff') ||
      (header.startsWith('RIFF') && header.endsWith('WEBP')))) throw Error()
  const image = await createImageBitmap(file)
  if (image.width * image.height > 24_000_000) { image.close(); throw Error() }
  return image
}

export function IconPhoto({value, pick}: {value?: string; pick: (token: string) => void}) {
  const { t } = useTranslation()
  const [image, setImage] = useState<ImageBitmap>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [zoom, scale] = useState(1)
  const [x, panX] = useState(50)
  const [y, panY] = useState(50)
  const canvas = useRef<HTMLCanvasElement>(null)
  const compact = useRef<HTMLCanvasElement>(null)
  const serial = useRef(0)
  useEffect(() => () => { serial.current++ }, [])
  useEffect(() => () => image?.close(), [image])
  useEffect(() => {
    if (!image) return
    const edge = Math.min(image.width, image.height) / zoom
    for (const ref of [canvas, compact]) {
      const ctx = ref.current!.getContext('2d')!
      ctx.clearRect(0, 0, SIDE, SIDE)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, (image.width-edge)*x/100, (image.height-edge)*y/100, edge, edge, 0, 0, SIDE, SIDE)
    }
  }, [image, zoom, x, y])

  async function choose(file: File) {
    const id = ++serial.current
    setError('')
    setImage(undefined)
    try {
      const bitmap = await decode(file)
      if (id !== serial.current) return bitmap.close()
      scale(1); panX(50); panY(50); setImage(bitmap)
    } catch { if (id === serial.current) setError(t('icons.invalid')) }
  }
  async function save() {
    if (!image || busy) return
    const id = ++serial.current
    setBusy(true)
    try {
      const pixels = canvas.current!.getContext('2d')!.getImageData(0, 0, SIDE, SIDE)
      const {token} = await req<{token:string}>('/api/icons/photo', {
        method:'POST', headers:{'Content-Type':'application/x-claudinei-rgba'}, body:pixels.data.buffer,
      })
      if (serial.current === id) pick(token)
    } catch { if (serial.current === id) setError(t('icons.failed')) }
    finally { if (serial.current === id) setBusy(false) }
  }
  return <div className="icon-photo">
    {value?.startsWith('photo:') && !image && <div className="icon-photo__current">
      <Icon value={value} size={56} />
      <button type="button" className="ghost" onClick={() => pick('📁')}>{t('icons.remove')}</button>
    </div>}
    <label className="icon-photo__file">
      {t('icons.choose')}
      <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
        onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if (f) void choose(f) }} />
      <small>PNG · JPEG · WebP · 5 MB · 24 MP</small>
    </label>
    {image && <>
      <div className="icon-photo__previews">
        <canvas ref={canvas} width={SIDE} height={SIDE} aria-label={t('common.preview')} />
        <canvas ref={compact} width={SIDE} height={SIDE} style={{width:20,height:20}} aria-label={t('icons.compact')} />
      </div>
      <label>Zoom<input type="range" min="1" max="4" step=".05" value={zoom} onChange={e=>scale(+e.target.value)} /></label>
      <label>↔<input aria-label={t('icons.horizontal')} type="range" value={x} onChange={e=>panX(+e.target.value)} /></label>
      <label>↕<input aria-label={t('icons.vertical')} type="range" value={y} onChange={e=>panY(+e.target.value)} /></label>
      <button type="button" disabled={busy} onClick={save}>{busy ? t('common.loading') : t('icons.apply')}</button>
    </>}
    {error && <span role="alert">{error}</span>}
  </div>
}
