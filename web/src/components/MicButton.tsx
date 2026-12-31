import { forwardRef, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useShortcutLabel } from '../shortcuts/active'
import { startMicCapture as defaultCapture, micSupported, type MicHandle } from '../speech/recorder'
import { rmsOf, normalizePeak } from '../speech/audio'
import { pcmToWav } from '../speech/wav'
import { transcribeAudio as defaultTranscribe } from '../api'
import { lowerMusicUntilStop } from '../speech/music'
import type { SpeechOptions, SpeechModels } from '../../../shared/speech'
import { readVoice } from '../speech/preferences'
import { useStore } from '../store'
import type { Capture } from '../speech/useTranscript'
import { useMicShortcut } from '../speech/shortcut'

export interface MicDeps {
  startMicCapture: typeof defaultCapture
  transcribeAudio: typeof defaultTranscribe
  /** Relógio do atalho (toque × segurar). Injetável nos testes. */
  now?: () => number
}

const engineNames: Record<keyof SpeechModels, string> = { tagarela: 'TAGARELA v2', turbo: 'Whisper Turbo', parakeet: 'Parakeet' }

const realDeps: MicDeps = { startMicCapture: defaultCapture, transcribeAudio: defaultTranscribe }

/** Abaixo deste RMS a gravação é ruído de fundo (mic mudo/ganho zerado): fala normal
 *  fica em 0.02–0.15; um mic surdo mede ~0.001. Transcrever isso só gera alucinação. */
const LOW_SIGNAL_RMS = 0.005

function fmt(s: number): string {
  const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Botão de microfone: grava → parar → transcreve no servidor → preenche
 * o campo via `onText` com o texto completo. Só edita texto; o envio é do ChatInput.
 */
/** O que o ChatInput pode pedir ao microfone. */
export interface MicButtonHandle {
  /**
   * Encerra a gravação em curso. A transcrição final segue o caminho normal
   * (onText → onDone): é assim que o envio durante o ditado espera por ela.
   */
  finish: () => void
}

interface MicButtonProps {
  disabled?: boolean
  onText?: (t: string) => void
  capture?: (language: SpeechOptions['language']) => Capture
  onDeferred?: () => void
  onDone: () => void
  onError: (msg: string) => void
  onStart?: () => void
  /** Campo do chat: o atalho do microfone funciona com o foco nele (ou fora de campos) e o leva até lá. */
  field?: { readonly current: HTMLElement | null }
  /** Com vários chats visíveis, só o campo em foco responde ao atalho. */
  shortcutInFieldOnly?: boolean
  onOpening?: (opening: boolean) => void
  deps?: MicDeps
}

// A reserva começa antes do pedido de permissão. A transcrição posterior
// pertence à captura de origem e não precisa manter o dispositivo ocupado.
let recording: object | null = null
const listeners = new Set<()=>void>()
function subscribeMic(fn:()=>void){
  listeners.add(fn)
  return ()=>{listeners.delete(fn)}
}
function reserve(owner:object|null){
  recording=owner
  for(const fn of listeners)fn()
}

export const MicButton = forwardRef<MicButtonHandle, MicButtonProps>(function MicButton({
  disabled,
  onText, capture, onDeferred,
  onDone,
  onError,
  onStart,
  field,
  shortcutInFieldOnly,
  onOpening,
  deps = realDeps,
}, ref) {
  const { t } = useTranslation()
  const atalho = useShortcutLabel('chat.voice')
  const [state, setState] = useState<'idle' | 'recording' | 'transcribing'>('idle')
  const [secs, setSecs] = useState(0)
  const [lastEngine, setLastEngine] = useState('')
  const finalOptions = useRef<SpeechOptions | undefined>(undefined)
  const handleRef = useRef<MicHandle | null>(null)
  const occupied=useSyncExternalStore(subscribeMic,()=>!!recording && recording!==handleRef)
  function release(){if(recording===handleRef)reserve(null)}
  const delivery = useRef<Capture>()
  const genRef = useRef(0) // id da sessão de gravação; invalida resultados de sessões antigas
  const startingRef = useRef<AbortController | null>(null) // microfone abrindo (getUserMedia em curso)

  useEffect(() => {
    if (state !== 'recording') return
    setSecs(0)
    const id = setInterval(() => setSecs((s) => s + 1), 1000)
    return () => clearInterval(id)
  }, [state])

  // Ao desmontar: invalida a sessão em voo e libera o microfone.
  useEffect(() => () => {
    genRef.current++
    startingRef.current?.abort()
    release()
    const pcm = handleRef.current?.stop()
    handleRef.current = null
    const destination = delivery.current
    // Ao trocar de tela durante a fala, encerrar e guardar a final na
    // conversa anterior. Não iniciar um POST em nome de outra conta.
    if (pcm?.length && destination?.sameUser() && rmsOf(pcm) >= LOW_SIGNAL_RMS) {
      void deps.transcribeAudio(pcmToWav(normalizePeak(pcm)), finalOptions.current)
        .then(async ({ text }) => { if (text.trim()) await destination.finish(text); else destination.failed() })
        .catch(() => destination.failed())
    } else if (pcm && destination) destination.failed()
  }, [])

  // Antes do `return null`: hook não pode ser condicional.
  useMicShortcut({
    enabled: !disabled && !occupied && micSupported(),
    onlyInField: shortcutInFieldOnly,
    active: () => !!handleRef.current || !!startingRef.current,
    start: () => { field?.current?.focus(); void startRecording() },
    stop: () => encerrar(),
    field: () => field?.current ?? null,
    now: deps.now,
  })

  useImperativeHandle(ref, () => ({ finish: () => encerrar() }))

  if (!micSupported()) return null

  /** Para a gravação — ou, se o microfone ainda está abrindo, cancela a abertura. */
  function encerrar() {
    if (handleRef.current) void stopRecording()
    // Soltou antes de o microfone abrir: invalida a abertura, que libera o
    // microfone assim que chegar em vez de começar a gravar sozinha.
    else if (startingRef.current) {
      genRef.current++
      startingRef.current.abort()
      startingRef.current = null
      release()
      onOpening?.(false)
    }
  }

  async function startRecording() {
    if(recording)return
    reserve(handleRef)
    onOpening?.(true)
    const gen = ++genRef.current
    startingRef.current?.abort()
    const opening = new AbortController()
    startingRef.current = opening
    try {
      // Ao vivo: a cada tick do recorder (buffer ACUMULADO), transcreve e atualiza o
      // campo. Backpressure: com uma parcial em voo, o tick é ignorado — o próximo
      // pega o buffer maior. Falha de parcial é silenciosa (a FINAL do stop reporta).
      const prefs = readVoice(useStore.getState().me?.id)
      const { mode, language } = prefs
      const destination = delivery.current = capture?.(language)
      let liveBusy = false
      const onLiveBuffer = async (pcm: Float32Array) => {
        if (genRef.current !== gen || liveBusy || pcm.length === 0) return
        if (rmsOf(pcm) < LOW_SIGNAL_RMS) return // só ruído até aqui — não alucinar ao vivo
        liveBusy = true
        try {
          const { text } = await deps.transcribeAudio(pcmToWav(normalizePeak(pcm)), { mode, language, phase: 'live' })
          if (genRef.current === gen && text.trim()) {
            if (destination) destination.partial(text)
            else onText?.(text)
          }
        } catch {
          /* parcial falhou — silêncio; o próximo tick tenta e a final reporta se persistir */
        } finally {
          liveBusy = false
        }
      }
      const handle = await deps.startMicCapture(onLiveBuffer, 1500, {
        prefs, signal: opening.signal,
        onEnd: interrupted => {
          if (genRef.current !== gen) return
          if (interrupted) onError(t('mic.errCapture'))
          void stopRecording()
        },
      })
      if (genRef.current === gen) startingRef.current = null
      if (genRef.current !== gen) {
        handle.stop() // sessão abandonada durante o start → libera o microfone
        return
      }
      finalOptions.current = { mode, language, phase: 'final' }
      if (prefs.lowerMusic && useStore.getState().me?.isAdmin) {
        const restore = lowerMusicUntilStop()
        handleRef.current = { stop: () => { restore(); return handle.stop() } }
      } else handleRef.current = handle
      setState('recording')
      onOpening?.(false)
      onStart?.()
    } catch (err) {
      if (genRef.current !== gen) return
      startingRef.current = null
      release()
      onOpening?.(false)
      const name = (err as { name?: string })?.name
      onError(name === 'OverconstrainedError' ? t('voice.missing')
        : name === 'NotAllowedError' || name === 'SecurityError' ? t('mic.errPermission') : t('mic.errCapture'))
    }
  }

  async function stopRecording() {
    const handle = handleRef.current
    if (!handle) return
    handleRef.current = null
    const gen = genRef.current
    genRef.current++
    const destination = delivery.current
    const pcm = handle.stop()
    release()
    if (rmsOf(pcm) < LOW_SIGNAL_RMS) {
      setState('idle')
      destination?.clear()
      onError(t('mic.errLowSignal'))
      onDone()
      return
    }
    setState('transcribing')
    try {
      const { text, engine } = await deps.transcribeAudio(pcmToWav(normalizePeak(pcm)), finalOptions.current)
      // Mesmo se o campo desmontou, a captura sabe oferecer o resultado na origem.
      const inserted = destination && text.trim() ? await destination.finish(text) : true
      if (genRef.current === gen + 1) {
        setLastEngine(engine ? engineNames[engine] : '')
        if (!inserted) onDeferred?.()
        else if (!text.trim()) onError(t('voice.empty'))
        else if (!destination) onText?.(text)
      } else if (!text.trim()) destination?.failed()
    } catch {
      if (genRef.current === gen + 1) onError(t('mic.errTranscribe'))
      else destination?.failed()
    } finally {
      destination?.clear()
      if (genRef.current === gen + 1) {
        setState('idle')
        onDone()
      }
    }
  }

  const onClick = () => {
    if (state === 'recording') void stopRecording()
    else void startRecording() // idle OU transcribing: começar nova gravação invalida a anterior
  }

  const label = state === 'recording' ? t('mic.stop') : state === 'transcribing' ? t('mic.transcribing') : t('mic.start')
  const title = atalho === null ? label : `${label} — ${t('mic.shortcut', { combo: atalho })}`
  return (
    <button
      type="button"
      aria-label={label}
      title={state === 'idle' && lastEngine ? title + '\n' + t('voice.lastEngine', { engine: lastEngine }) : title}
      disabled={disabled || occupied}
      className={state === 'recording' ? 'input-action mic-btn--rec' : 'input-action'}
      onClick={onClick}
    >
      {state === 'transcribing' ? '…' : state === 'recording' ? `⏺ ${fmt(secs)}` : '🎤'}
    </button>
  )
})
