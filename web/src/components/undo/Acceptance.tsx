import { localStamp } from '../../chat/times'
import { ReviewedTextarea } from '../ReviewedField'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { req } from '../../api'
import type { ReviewResult, Review } from '../../../../shared/reviews'
import type { TurnDto } from '../../../../shared/undo'

async function screenshot(file?: File) {
  const stream = file ? null : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  const video = document.createElement('video')
  let photo: ImageBitmap | undefined
  try {
    if (file) {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('image')
      photo = await createImageBitmap(file)
    } else {
      video.srcObject = stream
      await video.play()
    }
    const w = photo?.width ?? video.videoWidth,
      h = photo?.height ?? video.videoHeight
    const scale = Math.min(1, 1200 / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    canvas.getContext('2d')!.drawImage(photo ?? video, 0, 0, canvas.width, canvas.height)
    const url = canvas.toDataURL('image/jpeg', 0.75)
    if (!w || !h || !url.startsWith('data:image/jpeg;') || url.length > 710000) throw new Error('image')
    return url
  } finally {
    stream?.getTracks().forEach((track) => track.stop())
    video.srcObject = null
    photo?.close()
  }
}
export function Acceptance({ turn, turns, objective }: { turn: TurnDto; turns: TurnDto[]; objective: string }) {
  const { t, i18n } = useTranslation()
  const [open, show] = useState(false)
  const [data, set] = useState<ReviewResult>()
  const [saved, remember] = useState<ReviewResult>()
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  const [generation, reload] = useState(0)
  const url = '/api/deliveries/' + turn.id + '/review'
  const prior = turns.filter((item) => item.id < turn.id && item.localId === turn.localId && item.endedAt)
  function update(next: ReviewResult) {
    set(next)
    remember(next)
  }
  useEffect(() => {
    if (!open || data) return
    let alive = true
    fail('')
    req<ReviewResult>(url)
      .then((d) => {
        if (alive) update(d)
      })
      .catch((e) => {
        if (alive) fail(e.message)
      })
    return () => {
      alive = false
    }
  }, [url, open, !!data, generation])
  async function save(state: Review['state']) {
    if (!data || busy) return
    lock(true)
    fail('')
    try {
      update(await req<ReviewResult>(url, { method: 'PUT', body: JSON.stringify({ ...data, state }) }))
    } catch (e) {
      fail((e as Error).message)
    } finally {
      lock(false)
    }
  }
  async function capture(file?: File) {
    if (!data || busy) return
    lock(true)
    fail('')
    try {
      set({ ...data, capture: await screenshot(file) })
    } catch {
      fail(t('studio.captureError'))
    } finally {
      lock(false)
    }
  }
  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        {t('studio.acceptance')}
        {saved && ' · ' + t(`studio.${saved.state}`)}
      </summary>
      {error && (
        <div role="alert">
          {error}{' '}
          <button
            className="ghost"
            disabled={busy}
            onClick={() => {
              set(undefined)
              reload((n) => n + 1)
            }}
          >
            {t(data ? 'studio.discardReload' : 'studio.refreshTree')}
          </button>
        </div>
      )}
      {open && data && (
        <fieldset className="studio" disabled={busy}>
          <label>
            {t('studio.criterion')}
            <ReviewedTextarea pasteField="criterion" reviewKey={turn.id}
              maxLength={800}
              value={data.criterion}
              onChange={(e) => set({ ...data, criterion: e.target.value })}
            />
          </label>
          {objective && (
            <button
              className="ghost"
              onClick={() =>
                set({
                  ...data,
                  criterion: (objective.split(t('studio.criterion')).at(-1)?.trim() || objective).slice(0, 800),
                })
              }
            >
              {t('studio.useRequest')}
            </button>
          )}
          <label>
            {t('studio.evidence')}
            <ReviewedTextarea pasteField="evidence" reviewKey={turn.id}
              maxLength={1600}
              value={data.evidence}
              onChange={(e) => set({ ...data, evidence: e.target.value })}
            />
          </label>
          <small>{t('studio.privateCapture')}</small>
          <div className="studio-row">
            {typeof navigator.mediaDevices?.getDisplayMedia === 'function' && (
              <button className="ghost" onClick={() => void capture()}>
                {t('studio.capture')}
              </button>
            )}
            <input
              aria-label={t('studio.capture')}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file && file.size < 15000000) void capture(file)
                else if (file) fail(t('studio.captureError'))
              }}
            />
          </div>
          {data.capture && (
            <>
              <a href={data.capture} download={'review-' + turn.id + '.jpg'}>
                <img src={data.capture} alt={t('studio.capture')} />
              </a>
              <button className="ghost" onClick={() => set({ ...data, capture: '' })}>
                {t('common.delete')}
              </button>
            </>
          )}
          {prior.length > 0 && (
            <details>
              <summary>
                {t('studio.retries')} · {data.attempts.length}
              </summary>
              <div className="attempts">
                {prior
                  .slice()
                  .reverse()
                  .map((x) => (
                    <label key={x.id}>
                      <input
                        type="checkbox"
                        checked={data.attempts.includes(x.id)}
                        disabled={!data.attempts.includes(x.id) && data.attempts.length >= 30}
                        onChange={(e) =>
                          set({
                            ...data,
                            attempts: e.target.checked
                              ? [...data.attempts, x.id]
                              : data.attempts.filter((i) => i !== x.id),
                          })
                        }
                      />
                      #{x.id} · {localStamp(x.startedAt, i18n.language)} · {x.usage?.tokens ?? '—'} tokens
                    </label>
                  ))}
              </div>
            </details>
          )}
          <b>
            {t('studio.measured')} · {data.measured ? data.tokens.toLocaleString() : '—'} tokens (
            {data.measured}/{data.parts})
            {' · ' + (data.priced > 0 ? 'API US$ ' + data.usd.toFixed(4) : t('usagePage.noPrice')) +
              ' (' + (data.priced ?? 0) + '/' + data.parts + ')'}
          </b>
          <small>
            {t('studio.costScope')} · {t('studio.reopened')} ×{data.reopened}
          </small>
          <div className="studio-row">
            <button className="ghost" onClick={() => void save(data.state)}>
              {t('common.save')}
            </button>
            <button onClick={() => void save(data.state === 'accepted' ? 'reopened' : 'accepted')}>
              {t(data.state === 'accepted' ? 'studio.reopen' : 'studio.accept')}
            </button>
            {saved !== data && <small>{t('studio.unsavedReview')}</small>}
          </div>
        </fieldset>
      )}
    </details>
  )
}
