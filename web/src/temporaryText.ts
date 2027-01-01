import { useLayoutEffect, useSyncExternalStore } from 'react'

// Só marcas de presença. Não copiar texto nem publicar mudanças a cada tecla.
type Field = 'workflow' | 'search' | 'side' | 'project' | 'phone' | 'dictionary'
const pending = new Map<object | string, {field: Field; owner?: number}>()
const listeners = new Set<() => void>()
let revision = 0
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function mark(key: object | string, field: Field, dirty: boolean, owner?: number) {
  if (dirty === pending.has(key)) return
  if (dirty) pending.set(key, {field, owner})
  else pending.delete(key)
  revision++
  for (const listener of listeners) listener()
}

/** Um texto que continua em memória com o campo fora da tela: quem o guarda também o desmarca. */
export const markText = (origin: string, field: Field, dirty: boolean) => mark(origin, field, dirty)

// O dicionário mantém a edição em memória mesmo ao sair do painel.
export function markDictionary(origin: string, userId: number, dirty: boolean) {
  mark(origin, 'dictionary', dirty, userId)
}

export function useTemporaryText(field: Exclude<Field, 'dictionary'>, dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return
    const key = {}
    mark(key, field, true)
    return () => mark(key, field, false)
  }, [field, dirty])
}

export function usePendingFields(userId?: number) {
  useSyncExternalStore(subscribe, () => revision)
  return new Set([...pending.values()].filter(p => p.owner === undefined || p.owner === userId).map(p => p.field))
}
