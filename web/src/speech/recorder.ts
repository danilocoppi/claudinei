import workletUrl from './pcm-worklet.js?url&no-inline'
import { defaultVoice, micConstraints, type VoicePrefs } from './preferences'
import { createDetector } from './vad'

export interface MicHandle {
  /** Encerra a captura e devolve o buffer final acumulado. Idempotente. */
  stop: () => Float32Array
}

/** Teto de gravação: ~10 min a 16kHz. Atingido, a captura para sozinha (o último
 *  `onBuffer` entrega o acumulado) — sem teto, um mic esquecido ligado cresceria
 *  o buffer sem limite. */
export const MAX_CAPTURE_SAMPLES = 16000 * 600

/** Há suporte a captura de microfone neste navegador? */
export function micSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

/** Concatena chunks Float32 num único buffer, preservando a ordem. */
export function concatFloat32(chunks: Float32Array[]): Float32Array {
  let len = 0
  for (const c of chunks) len += c.length
  const out = new Float32Array(len)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

interface CaptureOptions {
  prefs?: VoicePrefs
  onEnd?: (interrupted: boolean) => void
  onInput?: (track: MediaStreamTrack) => void
  preview?: boolean
  signal?: AbortSignal
}

/** PCM mono de 16 kHz. Apenas a prévia do ditado pode ser pulada pelo VAD.
 * O teste do painel nunca acumula mais de um intervalo nem envia áudio. */
let reserved=false
export async function startMicCapture(
  onBuffer: (pcm: Float32Array) => void,
  intervalMs = 1500,
  { prefs = defaultVoice, onEnd, onInput, signal, preview = false }: CaptureOptions = {},
): Promise<MicHandle> {
  signal?.throwIfAborted()
  if(reserved) throw new DOMException('Microphone in use','NotReadableError')
  reserved=true
  let stream:MediaStream
  try { stream=await navigator.mediaDevices.getUserMedia({audio:micConstraints(prefs)}) }
  catch(error){ reserved=false; throw error }
  const track = stream.getTracks()[0]
  let ac: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let processor: AudioWorkletNode | ScriptProcessorNode | undefined
  let mute: GainNode | undefined
  let detector: Awaited<ReturnType<typeof createDetector>> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let buf = new Float32Array(preview ? 8192 : 16000 * 60)
  let len = 0
  let stopped = false

  function teardown() {
    if (stopped) return
    stopped = true
    reserved=false
    signal?.removeEventListener('abort', teardown)
    clearInterval(timer)
    track?.removeEventListener?.('ended', interrupted)
    detector?.close()
    source?.disconnect()
    processor?.disconnect()
    if (processor && 'port' in processor) processor.port.close()
    mute?.disconnect()
    stream.getTracks().forEach((t) => t.stop())
    void ac?.close().catch(() => {})
  }

  function interrupted() {
    if (stopped) return
    teardown()
    onEnd?.(true)
  }

  function append(chunk: Float32Array) {
    if (stopped) return
    if (preview && len + chunk.length > buf.length) len = 0
    const data = chunk.subarray(0, MAX_CAPTURE_SAMPLES - len)
    if (len + data.length > buf.length) {
      const bigger = new Float32Array(Math.min(MAX_CAPTURE_SAMPLES, Math.max(buf.length * 2, len + data.length)))
      bigger.set(buf.subarray(0, len))
      buf = bigger
    }
    buf.set(data, len)
    len += data.length
    if (len === MAX_CAPTURE_SAMPLES) {
      teardown()
      if (onEnd) onEnd(false)
      else onBuffer(buf.subarray(0, len))
    }
  }

  try {
    signal?.throwIfAborted()
    signal?.addEventListener('abort', teardown, { once: true })
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    ac = new Ctx({ sampleRate: 16000 })
    if (ac.state === 'suspended') await ac.resume()
    signal?.throwIfAborted()
    source = ac.createMediaStreamSource(stream)
    mute = ac.createGain()
    mute.gain.value = 0
    if (ac.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        await ac.audioWorklet.addModule(workletUrl)
        signal?.throwIfAborted()
        processor = new AudioWorkletNode(ac, 'pcm-capture', { channelCount: 1, channelCountMode: 'explicit' })
        processor.port.onmessage = (e) => append(e.data)
        processor.onprocessorerror = interrupted
      } catch { /* WebViews antigos e navegadores sem suporte usam o caminho abaixo */ }
    }
    signal?.throwIfAborted()
    if (!processor) {
      processor = ac.createScriptProcessor(2048, 1, 1)
      processor.onaudioprocess = (e) => append(e.inputBuffer.getChannelData(0))
    }
    if (track?.readyState === 'ended') throw new Error('Microfone desconectado')
    track?.addEventListener?.('ended', interrupted)
    onInput?.(track)
    source.connect(processor)
    processor.connect(mute)
    mute.connect(ac.destination)
    if (!preview && prefs.detectSpeech) {
      void createDetector().then(d => {
        if (stopped) d.close()
        else detector = d
      }).catch(() => { /* a falha do detector não impede o ditado */ })
    }
    timer = setInterval(() => {
      const pcm = buf.subarray(0, len)
      if (!detector || detector.hasNewSpeech(pcm)) onBuffer(pcm)
      if (preview) len = 0
    }, intervalMs)
    return { stop() { teardown(); return buf.subarray(0, len) } }
  } catch (error) {
    teardown()
    throw error
  }
}
