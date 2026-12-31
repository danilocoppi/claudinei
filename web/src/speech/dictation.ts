import { useState, type SetStateAction } from 'react'
import { mergeTranscript } from './insert'

// Intervalos do texto atual, não a transcrição original ou o áudio.
// Assim a marca acompanha correções e some ao apagar o último trecho falado.
export type Spoken = [number, number][]
export type Draft = { text: string; spoken?: Spoken }

export function validSpoken(text: string, ranges: unknown): ranges is Spoken {
  return Array.isArray(ranges) && ranges.every(r => Array.isArray(r) && r.length === 2 &&
    Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= 0 && r[0] < r[1] && r[1] <= text.length)
}

export function editDraft(old: Draft, text: string, cursor?: number): Draft {
  if (!old.spoken?.length || !text) return { text }
  if (text === old.text) return old
  const prev = old.text
  let left = 0, right = 0
  const limit = Math.min(prev.length, text.length, cursor ?? text.length)
  while (left < limit && prev[left] === text[left]) left++
  const suffixLimit = cursor == null ? text.length - left : text.length - cursor
  while (right < Math.min(prev.length - left, suffixLimit) &&
    prev[prev.length - 1 - right] === text[text.length - 1 - right]) right++
  const delta = text.length - prev.length
  const spoken: Spoken = []
  const keep = (a: number, b: number) => {
    if (a < b && text.slice(a, b).trim()) spoken.push([a, b])
  }
  for (const [a, b] of old.spoken) {
    keep(a, Math.min(left, b))
    keep(Math.max(text.length - right, a + delta), b + delta)
  }
  return { text, spoken }
}

export function dictate(base: Draft, start: number, end: number, tx: string): Draft {
  return replaceSpoken(base, start, end, tx, true)
}

export function replaceSpoken(base: Draft, start: number, end: number, tx: string, separate = false): Draft {
  const before = base.text.slice(0, start)
  const after = base.text.slice(end)
  const text = separate ? mergeTranscript(before, after, tx) : before + tx + after
  const stop = text.length - after.length
  // A seleção pode coincidir com o ditado novo. Use as posições conhecidas,
  // sem tentar inferir do texto o que o microfone substituiu.
  const spoken: Spoken = []
  for (const [a, b] of base.spoken ?? []) {
    if (a < start) spoken.push([a, Math.min(b, start)])
    if (b > end) spoken.push([Math.max(a, end) + stop - end, b + stop - end])
  }
  spoken.push([stop - tx.length, stop])
  return { text, spoken }
}

export function joinDrafts(first: Draft, second: Draft): Draft {
  if (!first.text.trim()) return second
  if (!second.text.trim()) return first
  const offset = first.text.length + 1
  const spoken: Spoken = [...(first.spoken ?? [])]
  for (const [a, b] of second.spoken ?? []) spoken.push([a + offset, b + offset])
  return { text: first.text + '\n' + second.text, spoken }
}

export function useDictation(initial: () => Draft) {
  const [draft, setDraft] = useState(initial)
  const setText = (value: SetStateAction<string>, cursor?: number) =>
    setDraft(old => editDraft(old, typeof value === 'function' ? value(old.text) : value, cursor))
  return { draft, setText, setDraft, dictated: !!draft.spoken?.length }
}
