import { useEffect, useReducer } from 'react'

const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined
function tick() {
  for (const refresh of listeners) refresh()
}
function visibilityChanged() {
  clearInterval(timer)
  if (document.hidden) return
  tick()
  timer = setInterval(tick, 60_000)
}

/** O painel e a coluna compartilham um relógio. A volta à aba atualiza imediatamente. */
export function useMinuteTick(enabled = true) {
  const [minute, refresh] = useReducer(n => n + 1, 0)
  useEffect(() => {
    if (!enabled) return
    if (!listeners.size) {
      document.addEventListener('visibilitychange', visibilityChanged)
      visibilityChanged()
    }
    listeners.add(refresh)
    return () => {
      listeners.delete(refresh)
      if (!listeners.size) {
        document.removeEventListener('visibilitychange', visibilityChanged)
        clearInterval(timer)
      }
    }
  }, [enabled])
  return minute
}
