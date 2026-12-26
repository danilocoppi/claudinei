import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { audioBlockBytes, remoteAudioSeconds } from '../../../shared/remote'
import { micSupported, startMicCapture, type MicHandle } from '../speech/recorder'
import { defaultVoice } from '../speech/preferences'
import { normalizePeak, rmsOf } from '../speech/audio'
import { pcmToWav } from '../speech/wav'
import { dictate, editDraft, type Draft } from '../speech/dictation'

interface Props {
  draft: Draft
  change: (d: Draft) => void
  send: () => void
  disabled: boolean
  speech: boolean
  request: (body: object, signal: AbortSignal) => Promise<{ pending?: boolean; text?: string }>
}

export function RemoteComposer({ draft, change, send, disabled, speech, request }: Props) {
  const { t } = useTranslation()
  const field = useRef<HTMLTextAreaElement>(null)
  const capture = useRef<MicHandle>()
  const operation = useRef<AbortController>()
  const [phase, setPhase] = useState<'opening' | 'recording' | 'transcribing'>()
  const [seconds, setSeconds] = useState(0)
  const [error, fail] = useState('')
  const range = useRef<[number, number]>([0, 0])
  const cursor = useRef<number>()
  const supported = micSupported() && !!window.crypto?.randomUUID
  const recording = phase === 'recording'
  useLayoutEffect(() => {
    const el = field.current!
    el.style.height = 'auto'
    el.style.height = Math.max(46, el.scrollHeight + 2) + 'px'
    if (cursor.current !== undefined) {
      el.setSelectionRange(cursor.current, cursor.current)
      cursor.current = undefined
    }
  }, [draft.text])
  function clear() {
    operation.current?.abort()
    operation.current = undefined
    capture.current?.stop()
    capture.current = undefined
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden && capture.current) { clear(); setPhase(undefined); fail(t('mic.errCapture')) }
    }
    document.addEventListener('visibilitychange', hide)
    return () => { clear(); document.removeEventListener('visibilitychange', hide) }
  }, [])
  useEffect(() => {
    if (!recording) return
    const start = Date.now()
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - start) / 1000)
      setSeconds(elapsed)
      if (elapsed >= remoteAudioSeconds) void stop()
    }, 500)
    return () => clearInterval(timer)
  }, [recording])

  async function start() {
    if (disabled || operation.current) return
    const el = field.current!
    range.current = [el.selectionStart, el.selectionEnd]
    fail('')
    setSeconds(0)
    setPhase('opening')
    operation.current = new AbortController()
    const { signal } = operation.current
    try {
      const mic = await startMicCapture(() => {}, 60000, {
        signal, prefs: { ...defaultVoice, detectSpeech: false },
        onEnd: () => { if (!signal.aborted) void stop() },
      })
      if (signal.aborted) return void mic.stop()
      if (document.hidden) { mic.stop(); throw Error('hidden') }
      capture.current = mic
      setPhase('recording')
    } catch (err) {
      if (signal.aborted) return
      fail(t((err as Error).name === 'NotAllowedError' ? 'mic.errPermission' : 'mic.errCapture'))
      clear()
      setPhase(undefined)
    }
  }
  async function stop() {
    const signal = operation.current?.signal
    if (!signal || !capture.current) return
    const pcm = capture.current.stop().subarray(0, 16000 * remoteAudioSeconds)
    capture.current = undefined
    setPhase('transcribing')
    try {
      if (!pcm.length || rmsOf(pcm) < .005) return fail(t('mic.errLowSignal'))
      const recording = crypto.randomUUID()
      const wav = new Uint8Array(await pcmToWav(normalizePeak(pcm)).arrayBuffer())
      for (let offset = 0; offset < wav.length; offset += audioBlockBytes) {
        const part = wav.subarray(offset, offset + audioBlockBytes)
        const data = btoa(String.fromCharCode(...part))
        await request({ action: 'voice', recording, index: offset / audioBlockBytes, data,
          final: offset + part.length === wav.length }, signal)
      }
      const deadline = Date.now() + 90000
      while (!signal.aborted && Date.now() < deadline) {
        const result = await request({ action: 'voiceResult', recording }, signal)
        if (signal.aborted) return
        if (!result.pending) {
          const tx = result.text?.trim()
          if (!tx) return fail(t('voice.empty'))
          const next = dictate(draft, ...range.current, tx)
          cursor.current = next.text.length - (draft.text.length - range.current[1])
          change(next)
          return
        }
        await new Promise(resolve => setTimeout(resolve, 650))
      }
      if (!signal.aborted) fail(t('mic.errTranscribe'))
    } catch {
      if (!signal.aborted) fail(t('mic.errTranscribe'))
    } finally {
      if (!signal.aborted) { clear(); setPhase(undefined) }
    }
  }
  const over = draft.text.length > 8000
  const micTitle = !speech ? t('remote.noSpeech') : !supported ? t('mic.errCapture') : t(recording ? 'mic.stop' : 'mic.start')
  return <div className="rc-compose">
    {error && <p role="alert">{error}</p>}
    {over && <p role="alert">{draft.text.length} / 8000</p>}
    {phase && <div className="rc-record" role="status">
      {recording ? '● ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' / 3:00'
        : t(phase === 'opening' ? 'common.loading' : 'mic.transcribing')}
      <button type="button" onClick={() => { clear(); setPhase(undefined) }}>{t('common.cancel')}</button>
    </div>}
    <form onSubmit={e => { e.preventDefault(); if (!phase && !over && !disabled) send() }}>
      <button type="button" className={recording ? 'rc-danger' : ''} aria-label={micTitle} title={micTitle}
        disabled={!!phase && !recording || (!recording && disabled)}
        onClick={() => recording ? void stop() : !speech || !supported ? fail(micTitle) : void start()}>
        <svg viewBox="0 0 24 24" aria-hidden="true" width="23" height="23" stroke="currentColor" strokeWidth="1.8" fill="none">
          {recording ? <rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor"/> :
            <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></>}
        </svg>
      </button>
      <textarea ref={field} rows={1} maxLength={8000} aria-label={t('remote.message')} placeholder={t('remote.message')}
        value={draft.text} readOnly={!!phase} onChange={e => { fail(''); change(editDraft(draft, e.target.value, e.target.selectionStart)) }}/>
      <button className="rc-primary" aria-label={t('common.send')} disabled={disabled || !!phase || over || !draft.text.trim()}>
        <svg viewBox="0 0 24 24" aria-hidden="true" width="23" height="23" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
      </button>
    </form>
  </div>
}
