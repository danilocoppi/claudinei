import {Evidence,evidence} from '../browser/Evidence'
import {PhoneMedia,type MediaChannel} from './PhoneMedia'
import { ReviewedTextarea } from './ReviewedField'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {phoneLength} from '../../../shared/phone-queue'
import { remoteAudioSeconds } from '../../../shared/remote'
import { micSupported, startMicCapture, type MicHandle } from '../speech/recorder'
import { defaultVoice } from '../speech/preferences'
import { normalizePeak, rmsOf } from '../speech/audio'
import { pcmToWav } from '../speech/wav'
import { useTranscript, type Capture } from '../speech/useTranscript'
import {remoteVoice,type VoiceRequest} from '../speech/remoteVoice'
import { editDraft, type Draft } from '../speech/dictation'

interface Props {
  origin?: string
  media?: MediaChannel
  draft: Draft
  change: (d: Draft) => void
  outbox?:(busy:boolean)=>React.ReactNode
  /** Os controles do terminal, na mesma linha da fila e dos anexos. */
  tools?:React.ReactNode
  /** Sem poder enviar agora: guarda o texto na fila do aparelho. */
  later?:()=>void
  send: () => void
  disabled: boolean
  speech: boolean
  request: VoiceRequest
}

export function RemoteComposer({ origin = 'phone', draft, media, change, outbox, tools, later, send, disabled, speech, request }: Props) {
  const { t } = useTranslation()
  const field = useRef<HTMLTextAreaElement>(null)
  const [held,hold]=useState(false)
  const capture = useRef<MicHandle>()
  const operation = useRef<AbortController>()
  const [phase, setPhase] = useState<'opening' | 'recording' | 'transcribing'>()
  const [seconds, setSeconds] = useState(0)
  const [error, fail] = useState('')
  const voice = useTranscript({ name: origin, remote: true, draft, field, change, disabled })
  const destination = useRef<Capture>()
  const uploading = useRef(false)
  const supported = micSupported() && !!window.crypto?.randomUUID
  const recording = phase === 'recording'
  useLayoutEffect(() => {
    const el = field.current!
    el.style.height = 'auto'
    el.style.height = Math.max(46, el.scrollHeight + 2) + 'px'
  }, [draft.text])
  function clear() {
    uploading.current = false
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
    return () => { if (!uploading.current) clear(); document.removeEventListener('visibilitychange', hide) }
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
    destination.current = voice.capture('auto')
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
    const target = destination.current!
    uploading.current = true
    setPhase('transcribing')
    try {
      if (!pcm.length || rmsOf(pcm) < .005) return fail(t('mic.errLowSignal'))
      const result=await remoteVoice(request,pcmToWav(normalizePeak(pcm)),target.before,signal)
      if (!result.text) return fail(t('voice.empty'))
      await target.finish(result.text,result)
    } catch {
      if (!signal.aborted) fail(t('mic.errTranscribe'))
    } finally {
      if (!signal.aborted) { clear(); setPhase(undefined) }
    }
  }
  const total = phoneLength(draft.text,!!draft.spoken?.length)
  const over = total > 8000
  const micTitle = !speech ? t('remote.noSpeech') : !supported ? t('mic.errCapture') : t(recording ? 'mic.stop' : 'mic.start')
  return <div className="rc-compose">
    <div className="rc-local">
    {tools}
    {outbox?.(!!phase||held)}
    {media && <PhoneMedia key={media.to.owner+':'+media.to.conversationRevision} channel={media}
      disabled={disabled} speech={speech} busy={!!phase} hold={hold} capture={()=>voice.capture('auto')}/>}
    </div>
    {voice.controls}
    {error && <p role="alert">{error}</p>}
    {over && <p>
      {total>draft.text.trim().length && <>
        {draft.text.length>8000 && <><span>{draft.text.length} / 8000</span> · </>}
        {t('remote.withNote')} </>}
      <span role="alert">{total} / 8000</span>
    </p>}
    {phase && <div className="rc-record" role="status">
      {recording ? '● ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' / 3:00'
        : t(phase === 'opening' ? 'common.loading' : 'mic.transcribing')}
      <button type="button" onClick={() => { clear(); setPhase(undefined) }}>{t('common.cancel')}</button>
    </div>}
    <Evidence text={draft.text} change={phase?undefined:v=>change(editDraft(draft,v))}/>
    {/* Tocar nos botões não tira o foco do campo: o teclado fica aberto para a próxima mensagem. */}
    <form onMouseDown={e => { if (e.target === e.currentTarget || (e.target as Element).closest('form > button')) e.preventDefault() }} onSubmit={e => { e.preventDefault(); if (!held && !phase && !over && draft.text.trim()) later ? later() : !disabled && send() }}>
      <button type="button" className={recording ? 'rc-danger' : ''} aria-label={micTitle} title={micTitle}
        disabled={held||!!phase && !recording || (!recording && disabled)}
        onClick={() => recording ? void stop() : !speech || !supported ? fail(micTitle) : void start()}>
        <svg viewBox="0 0 24 24" aria-hidden="true" width="23" height="23" stroke="currentColor" strokeWidth="1.8" fill="none">
          {recording ? <rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor"/> :
            <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></>}
        </svg>
      </button>
      <ReviewedTextarea pasteField="remote" reviewKey="remote" ref={field} rows={1} maxLength={8000} aria-label={t('remote.message')} placeholder={t('remote.message')}
        value={evidence(draft.text).plain} readOnly={!!phase} onChange={e => { fail(''); change(editDraft(draft, evidence(draft.text).join(e.target.value), e.target.selectionStart)) }}/>
      <button className={later?'rc-later':'rc-primary'} aria-label={t(later?'outbox.save':'common.send')} title={t(later?'outbox.save':'common.send')}
        disabled={held||!later&&disabled || !!phase || over || !draft.text.trim()}>
        <svg viewBox="0 0 24 24" aria-hidden="true" width="23" height="23" stroke="currentColor" strokeWidth={later?1.8:2.2} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d={later?'M12 3v9m-4-4 4 4 4-4M4 14v5h16v-5h-4l-2 2h-4l-2-2z':'M12 20V4m-7 7 7-7 7 7'}/></svg>
      </button>
    </form>
  </div>
}
