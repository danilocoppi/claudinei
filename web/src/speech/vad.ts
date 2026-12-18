// Versão JS sem eval ou WebAssembly, compatível com a CSP do Claudinei.
const load = async () => (await import('@ennuicastr/webrtcvad.js/webrtcvad.asm.js')).default()
let modulePromise: ReturnType<typeof load> | undefined

/** Uma instância por gravação. Só filtra prévias, nunca recorta a gravação final. */
export async function createDetector() {
  const vad = await (modulePromise ??= load())
  const handle = vad.Create()
  const size = 320 // 20 ms em 16 kHz
  const ptr = vad.malloc(size * 2)
  function close() {
    if (handle) vad.Free(handle)
    if (ptr) vad.free(ptr)
  }
  if (!handle || !ptr || vad.Init(handle) !== 0 || vad.set_mode(handle, 2) !== 0) {
    close()
    throw new Error('VAD')
  }
  const frame = new Int16Array(vad.heap.buffer, ptr, size)
  let offset = 0
  return {
    hasNewSpeech(pcm: Float32Array) {
      let count = 0
      for (; offset + size <= pcm.length; offset += size) {
        for (let i = 0; i < size; i++) frame[i] = Math.max(-32768, Math.min(32767, pcm[offset + i] * 32768))
        const active = vad.Process(handle, 16000, ptr, size)
        if (active < 0) return true
        count += active
      }
      return count >= 3
    },
    close,
  }
}
