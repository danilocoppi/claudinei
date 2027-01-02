import type { SetStateAction } from 'react'
import { create } from 'zustand'
import { useSideStore } from './sideStore'
import { markText } from '../temporaryText'
import { editDraft, type Draft } from '../speech/dictation'

/**
 * O que estava escrito em cada lateral, com os anexos, o envio em curso e onde a
 * leitura parou: trocar de vista ou de terminal desmonta a coluna. Pela chave do
 * terminal, para o texto de um nunca aparecer no campo de outro (e para continuar
 * lá quando uma lateral substitui a outra), e num store, para o recibo de um envio
 * ou de um anexo valer mesmo com a coluna fora da tela. Só em memória; some com a
 * lateral.
 */
interface Writing { draft: Draft; sending: boolean }
const NOTHING: Writing = { draft: { text: '' }, sending: false }
const useWriting = create<Record<string, Writing>>(() => ({}))

const write = (key: string, patch: Partial<Writing>) => {
  const next = { ...(useWriting.getState()[key] ?? NOTHING), ...patch }
  useWriting.setState({ [key]: next })
  markText('side:' + key, 'side', !!next.draft.text)
}
const resolve = <T,>(value: SetStateAction<T>, old: T): T => (typeof value === 'function' ? (value as (old: T) => T)(old) : value)

/** O campo da lateral do terminal: o mesmo texto, esteja a coluna à vista ou não. */
export function useSideDraft(key: string) {
  const { draft, sending } = useWriting((s) => s[key] ?? NOTHING)
  const now = () => useWriting.getState()[key]?.draft ?? NOTHING.draft
  const setDraft = (value: SetStateAction<Draft>) => write(key, { draft: resolve(value, now()) })
  const setText = (value: SetStateAction<string>, cursor?: number) => setDraft((old) => editDraft(old, resolve(value, old.text), cursor))
  return { draft, sending, setDraft, setText, setSending: (sending: boolean) => write(key, { sending }), dictated: !!draft.spoken?.length }
}

/** Fora do render: os anexos (token → caminho) e a rolagem de quem não está no fim. */
const rest = new Map<string, { side: string; files: Map<string, string>; top?: number }>()
export function sideRest(key: string, side: string) {
  let it = rest.get(key)
  // Outra lateral no mesmo terminal: os anexos do texto ficam, a rolagem é dela.
  if (it?.side !== side) rest.set(key, it = { side, files: it?.files ?? new Map() })
  return it
}

useSideStore.subscribe(({ sides }, before) => {
  if (sides === before.sides) return
  const alive = new Set(Object.keys(sides)), all = useWriting.getState()
  for (const key of rest.keys()) if (!alive.has(key)) rest.delete(key)
  const gone = Object.keys(all).filter((key) => !alive.has(key))
  if (!gone.length) return
  useWriting.setState(Object.fromEntries(Object.entries(all).filter(([key]) => alive.has(key))), true)
  for (const key of gone) markText('side:' + key, 'side', false)
})
