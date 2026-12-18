/** O servidor encerra a redução assim que esta conexão fecha. */
export function lowerMusicUntilStop() {
  const controller = new AbortController()
  const stop = () => controller.abort()
  window.addEventListener('pagehide', stop, { once: true })
  void fetch('/api/speech/music', { method: 'POST', signal: controller.signal })
    .then(response => response.text())
    .catch(() => { /* opcional, não interrompe a transcrição */ })
    .finally(() => window.removeEventListener('pagehide', stop))
  return stop
}
