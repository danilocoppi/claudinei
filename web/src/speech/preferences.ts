import { speechLanguages, speechModes, type SpeechOptions } from '../../../shared/speech'

/** O ID do microfone pertence à origem deste navegador. Nunca vai ao servidor. */
export const defaultVoice = {
  deviceId: '',
  mode: 'economy' as SpeechOptions['mode'],
  language: 'auto' as SpeechOptions['language'],
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  detectSpeech: true,
  lowerMusic: false,
}
export type VoicePrefs = typeof defaultVoice
const key = (user?: number) => 'claudinei.voice.' + (user ?? 'local')

export function readVoice(user?: number): VoicePrefs {
  const result = { ...defaultVoice }
  try {
    const raw = JSON.parse(localStorage.getItem(key(user)) ?? '{}')
    if (typeof raw?.deviceId === 'string') result.deviceId = raw.deviceId
    if (speechModes.includes(raw?.mode)) result.mode = raw.mode
    if (speechLanguages.includes(raw?.language)) result.language = raw.language
    for (const field of ['echoCancellation', 'noiseSuppression', 'autoGainControl', 'detectSpeech', 'lowerMusic'] as const) {
      if (typeof raw?.[field] === 'boolean') result[field] = raw[field]
    }
  } catch { /* sem armazenamento, usa o padrão */ }
  return result
}

export function saveVoice(value: VoicePrefs, user?: number) {
  localStorage.setItem(key(user), JSON.stringify(value))
}

export function micConstraints(prefs: VoicePrefs): MediaTrackConstraints {
  return {
    channelCount: 1,
    ...(prefs.deviceId ? { deviceId: { exact: prefs.deviceId } } : {}),
    echoCancellation: prefs.echoCancellation,
    noiseSuppression: prefs.noiseSuppression,
    autoGainControl: prefs.autoGainControl,
  }
}
