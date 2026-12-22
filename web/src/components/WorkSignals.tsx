import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { req, type Task } from '../api'
import { useStore } from '../store'

export function Overlap({ localId }: { localId: string }) {
  const { t } = useTranslation()
  const warning = useStore((s) => s.overlap?.[localId])
  if (!warning) return null
  return (
    <div role="status" className="studio-row studio-box" style={{ overflowWrap: 'anywhere' }}>
      <small>
        {new Date(warning.at).toLocaleTimeString()} · {t('studio.overlap', { path: warning.path })}
      </small>
      <button type="button" className="ghost" onClick={() => useStore.getState().openSession(warning.peerId)}>
        {t('studio.inspect')}
      </button>
      <button
        type="button"
        className="ghost"
        aria-label={t('studio.dismissSignal')}
        onClick={() =>
          useStore.setState((s) => {
            const overlap = { ...s.overlap }
            delete overlap[localId]
            return { overlap }
          })
        }
      >
        ×
      </button>
    </div>
  )
}
type Silent = { localId: string; projectId: number; engine: string; minutes: number }
export function SilentTasks({ tasks }: { tasks: Task[] }) {
  const { t } = useTranslation()
  const [rows, set] = useState<Silent[]>([])
  const running = tasks.some((task) => task.status === 'in_progress')
  useEffect(() => {
    if (!running) {
      set([])
      return
    }
    const ctrl = new AbortController()
    const refresh = () => {
      if (document.hidden) return
      void req<Silent[]>('/api/sessions/silent', { signal: ctrl.signal })
        .then((data) => {
          if (!ctrl.signal.aborted && Array.isArray(data)) set(data)
        })
        .catch(() => {
          if (!ctrl.signal.aborted) set([])
        })
    }
    refresh()
    const timer = setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      ctrl.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [running])
  return (
    <>
      {running &&
        rows.map((row) => {
          const task = tasks.find(
            (k) => k.status === 'in_progress' && k.toProjectId === row.projectId && k.toEngine === row.engine,
          )
          return (
            task && (
              <div key={row.localId} role="status" className="studio-row studio-box">
                <span>{t('studio.silence', { id: task.id, minutes: row.minutes })}</span>
                <button className="ghost" onClick={() => useStore.getState().openSession(row.localId)}>
                  {t('studio.inspect')}
                </button>
              </div>
            )
          )
        })}
    </>
  )
}
