import { useEffect, useState } from 'react'
import { fetchPermissionTimeout } from './api'

/** Prazo padrão do servidor, mostrado enquanto o valor real não chega (ou se a consulta falhar). */
export const DEFAULT_PERMISSION_TIMEOUT = 15

/** Prazo global das licenças, lido quando `active` fica verdadeiro. */
export function usePermissionTimeout(active: boolean): [number, (m: number) => void] {
  const [minutes, setMinutes] = useState(DEFAULT_PERMISSION_TIMEOUT)
  useEffect(() => {
    if (!active) return
    let alive = true
    fetchPermissionTimeout().then((r) => { if (alive && typeof r.minutes === 'number') setMinutes(r.minutes) }).catch(() => {})
    return () => { alive = false }
  }, [active])
  return [minutes, setMinutes]
}
