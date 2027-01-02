import { useEffect, useRef, useState } from 'react'
import { VoiceVocabulary } from './VoiceVocabulary'
import { useTranslation } from 'react-i18next'
import { micSupported, startMicCapture } from '../speech/recorder'
import { req } from '../api'
import { useStore } from '../store'
import { rmsOf } from '../speech/audio'
import { speechModes, type SpeechModels } from '../../../shared/speech'
import { LOCALES } from '../i18n'
import type { VoicePrefs } from '../speech/preferences'

interface Props {
  value: VoicePrefs
  onChange: (prefs: VoicePrefs) => void
}

export function VoiceTab({ value, onChange }: Props) {
  const { t } = useTranslation()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [testing, setTesting] = useState(false)
  const [active, setActive] = useState<{ name: string; settings: MediaTrackSettings }>()
  const [error, setError] = useState('')
  const meter = useRef<HTMLMeterElement>(null)
  const supported = micSupported()
  const admin = useStore(s => s.me?.isAdmin)
  const [models, setModels] = useState<SpeechModels>()
  useEffect(() => {
    if (!supported) return
    void req<SpeechModels>('/api/speech/models')
      .then(setModels).catch(() => setModels({ parakeet: true, turbo: false, tagarela: false }))
  }, [supported])
  const [music, setMusic] = useState(false)
  useEffect(() => {
    if (!admin || !supported) return
    void req<{ available: boolean }>('/api/speech/music').then(r => setMusic(!!r.available)).catch(() => {})
  }, [admin, supported])
  const constraints = navigator.mediaDevices?.getSupportedConstraints?.()

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    let disposed = false
    const refresh = async () => {
      const list = await navigator.mediaDevices.enumerateDevices().catch(() => [])
      if (!disposed) setDevices(list.filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'))
    }
    void refresh()
    navigator.mediaDevices.addEventListener?.('devicechange', refresh)
    return () => {
      disposed = true
      navigator.mediaDevices.removeEventListener?.('devicechange', refresh)
    }
  }, [active])

  useEffect(() => {
    if (!testing) return
    let disposed = false
    const controller = new AbortController()
    const finish = () => setTesting(false)
    const timeout = setTimeout(finish, 15000)
    const hide = () => { if (document.hidden) finish() }
    document.addEventListener('visibilitychange', hide)
    void startMicCapture(pcm => {
      if (!disposed && meter.current) meter.current.value = 20 * Math.log10(Math.max(0.001, rmsOf(pcm)))
    }, 100, {
      prefs: value, preview: true, signal: controller.signal,
      onInput: track => {
        if (!disposed) setActive({ name: track.label, settings: track.getSettings?.() ?? {} })
      },
      onEnd: () => {
        if (!disposed) { setError(t('mic.errCapture')); finish() }
      },
    }).catch(err => {
      if (disposed) return
      setError(t(err.name === 'NotAllowedError' ? 'mic.errPermission'
        : err.name === 'OverconstrainedError' ? 'voice.missing' : 'mic.errCapture'))
      finish()
    })
    return () => {
      disposed = true
      clearTimeout(timeout)
      document.removeEventListener('visibilitychange', hide)
      controller.abort()
      setActive(undefined)
      if (meter.current) meter.current.value = -60
    }
  }, [testing, value, t])

  const dictionary = <div data-set="dictionary"><VoiceVocabulary language={value.language} /></div>
  if (!supported) return <>{dictionary}<p className="ap-hint">{t('voice.unavailable')}</p></>
  const whisper = value.mode === 'hybrid' || value.mode === 'balanced'
  const useTagarela = models?.tagarela && (!models.parakeet || value.mode === 'economy' ||
    (whisper && (value.language === 'pt' || value.language === 'auto')))
  const engine = useTagarela ? 'TAGARELA v2' : 'Parakeet'
  const change = (patch: Partial<VoicePrefs>) => {
    setError('')
    setTesting(false)
    onChange({ ...value, ...patch })
  }

  return <>
    {dictionary}
    <label className="ap-field" data-set="microphone">
      <span>{t('voice.input')}</span>
      <select value={value.deviceId} onChange={e => change({ deviceId: e.target.value })}>
        <option value="">{t('voice.default')}</option>
        {value.deviceId && !devices.some(d => d.deviceId === value.deviceId) &&
          <option value={value.deviceId}>{t('voice.saved')}</option>}
        {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || t('voice.input') + ' ' + (i + 1)}</option>)}
      </select>
      <small className="ap-hint">{t('voice.hint')}</small>
    </label>
    <div className="ap-field">
      <div className="voice-test">
        <button type="button" className="ghost" onClick={() => { setError(''); setTesting(!testing) }}>
          {testing ? t('voice.stop') : t('voice.test')}
        </button>
        <meter ref={meter} aria-label={t('voice.level')} min={-60} max={0} low={-42} high={-5} optimum={-20} value={-60} />
      </div>
      <p className="ap-hint">{active?.name || t('voice.private')}</p>
      {error && <p role="alert" className="ap-error">{error}</p>}
    </div>
    <div className="ap-field">
      <div className="ap-row">
        <label className="ap-field" data-set="voiceMode">
          <span>{t('voice.mode')}</span>
          <select value={value.mode} onChange={e => change({ mode: e.target.value as VoicePrefs['mode'] })}>
            {speechModes.map(mode => {
              if (mode === 'multilingual' && value.mode !== mode && !(models?.tagarela && models.parakeet)) return null
              const gpu = mode === 'hybrid' || mode === 'balanced'
              return <option key={mode} value={mode} disabled={gpu && !models?.turbo}>
                {mode === 'economy' && models?.tagarela ? 'TAGARELA v2 (pt-BR)' : t(`voice.${mode}`)}
              </option>
            })}
          </select>
        </label>
        {whisper && <label className="ap-field">
          <span>{t('voice.language')}</span>
          <select value={value.language} onChange={e => change({ language: e.target.value as VoicePrefs['language'] })}>
            <option value="auto">{t('voice.auto')}</option>
            {LOCALES.map(l => <option key={l.code} value={l.code.slice(0, 2)}>{l.name}</option>)}
          </select>
        </label>}
      </div>
      <p className="ap-hint">{t(`voice.${value.mode}Hint`, { engine })}</p>
      {models && !models.tagarela && <p className="ap-hint">{t('voice.noTagarela')}</p>}
      {models && !models.parakeet && (!models.tagarela || value.mode === 'multilingual') &&
        <p className="ap-hint">{t('voice.noParakeet')}</p>}
      {models && (!models.turbo || whisper) &&
        <p className="ap-hint">{t(!models.turbo ? 'voice.noTurbo' : 'voice.fallback', { engine })}</p>}
    </div>
    {(['echoCancellation', 'noiseSuppression', 'autoGainControl', 'detectSpeech'] as const).map(field => {
      const unsupported = field !== 'detectSpeech' && constraints && !constraints[field]
      const actual = field !== 'detectSpeech' ? active?.settings[field] : undefined
      return <label key={field} className="ap-toggle">
        <input type="checkbox" disabled={unsupported} checked={!unsupported && value[field]}
               onChange={e => change({ [field]: e.target.checked })} />
        <span>
          <strong>{t(`voice.${field}`)}</strong>
          <em>{unsupported ? t('voice.unsupported') : t(`voice.${field}Hint`)}</em>
          {typeof actual === 'boolean' && <em>{t(actual ? 'voice.enabled' : 'voice.disabled')}</em>}
        </span>
      </label>
    })}
    {admin && (music || value.lowerMusic) && <label className="ap-toggle">
      <input type="checkbox" checked={value.lowerMusic} disabled={!music && !value.lowerMusic}
             onChange={e => change({ lowerMusic: e.target.checked })} />
      <span>
        <strong>{t('voice.music')}</strong>
        <em>{music ? t('voice.musicHint') : t('voice.unsupported')}</em>
      </span>
    </label>}
  </>
}
