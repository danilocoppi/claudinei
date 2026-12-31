import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { combineVocabulary, correctDictation, type VocabularyEdit } from '../../../shared/dictation-vocabulary'
import { trackVocabularyEdit, undoVocabulary, type VocabularyUndo } from '../../../shared/dictation-undo'
import type { SpeechOptions } from '../../../shared/speech'
import { fetchVocabulary } from '../api'
import { useStore } from '../store'
import { dictate, replaceSpoken, type Draft } from './dictation'
import { mergeTranscript } from './insert'
import './transcript.css'

type Language = SpeechOptions['language']
type Result = { text: string; changes?: VocabularyEdit[]; warning?: boolean }
interface Destination {
  name: string
  projectId?: number
  localId?: string
  remote?: boolean
  transient?:boolean
  disabled?: boolean
  field: RefObject<HTMLTextAreaElement>
  draft: Draft
  change: (value: Draft) => void
}

// Só texto, só em memória. Um resultado tardio pode chegar com o componente
// desmontado. A chave inclui a conta e o campo estável, mesmo após /clear.
const waiting = new Map<string, (string | null)[]>()
const listeners = new Set<() => void>()
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
function offer(key: string, text?: string | null) {
  const queue = waiting.get(key) ?? []
  if (text !== undefined) queue.push(text)
  else queue.shift()
  if (queue.length) waiting.set(key, [...queue])
  else waiting.delete(key)
  listeners.forEach(fn => fn())
}

async function vocabulary(userId: number, projectId?: number) {
  try {
    const signal = AbortSignal.timeout(3500)
    const [personal, project] = await Promise.all([
      fetchVocabulary({ userId, projectId: null }, signal),
      projectId ? fetchVocabulary({ userId, projectId }, signal) : undefined,
    ])
    return combineVocabulary(personal, project)
  } catch { return { entries: [], warning: true } }
}

function selection(el: HTMLTextAreaElement) {
  return { selectionStart: el.selectionStart, selectionEnd: el.selectionEnd, selectionDirection: el.selectionDirection }
}

export type Capture = {
  before: string
  sameUser: () => boolean
  partial: (text: string) => void
  finish: (text: string, remoteResult?: Result) => Promise<boolean>
  failed: () => void
  clear: () => void
}

export function useTranscript({ name, projectId, localId, remote, transient, disabled, draft, field, change }: Destination) {
  const { t } = useTranslation()
  const userId = useStore(s => s.me?.id ?? 0)
  const session = useStore(s => localId ? s.sessions[localId] : undefined)
  const active = useStore(s => localId ? s.activeLocalId : undefined)
  const project = projectId ?? session?.projectId
  const key = JSON.stringify([remote ? 'phone' : userId, project, localId, name])
  const take = useRef(0)
  useLayoutEffect(()=>()=>{
    if(transient){
      waiting.delete(key)
      take.current++
    }
  },[key,transient])
  const queue = useSyncExternalStore(subscribe, () => waiting.get(key))
  const [live, preview] = useState<{ key: string; value: string; base: string; start: number; end: number; stop: number }>()
  const shown = live?.key === key && live.base === draft.text ? live : undefined
  const [warning, warn] = useState<string>()
  const [undo, remember] = useState<{ key: string; state: VocabularyUndo }>()
  const revision = useRef(0)
  const beforeInput = useRef<ReturnType<typeof selection>>()
  const caret = useRef<ReturnType<typeof selection>>()

  useLayoutEffect(() => {
    preview(undefined)
    revision.current++
    return () => { revision.current++ }
  }, [key, draft.text, active])
  useLayoutEffect(() => {
    const el = field.current!
    const snapshot = () => { beforeInput.current = selection(el) }
    el.addEventListener('beforeinput', snapshot)
    return () => el.removeEventListener('beforeinput', snapshot)
  }, [field])
  useLayoutEffect(() => {
    const el = field.current!
    if (undo && (key !== undo.key || !draft.text)) remember(undefined)
    else if (undo && draft.text !== undo.state.text) {
      const state = trackVocabularyEdit({ ...undo.state, ...beforeInput.current }, { text: draft.text, ...selection(el) })
      remember(state.changes.length ? { key, state } : undefined)
    }
    beforeInput.current = undefined
    if (caret.current) {
      const { selectionStart, selectionEnd, selectionDirection } = caret.current
      el.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
      caret.current = undefined
    }
    if (!draft.text) warn(undefined)
  }, [draft, key, undo, live])

  const changes = undo?.key === key ? undo.state.changes : []
  function apply(next: Draft, state: VocabularyUndo) {
    caret.current = { selectionStart: state.selectionStart, selectionEnd: state.selectionEnd,
      selectionDirection: state.selectionDirection ?? 'none' }
    remember(state.changes.length ? { key, state } : undefined)
    change(next)
  }
  function insert(start: number, end: number, result: Result) {
    const next = dictate(draft, start, end, result.text)
    const pos = next.text.length - (draft.text.length - end)
    const state = trackVocabularyEdit({ changes, text: draft.text, selectionStart: start, selectionEnd: end },
      { text: next.text, selectionStart: pos, selectionEnd: pos })
    state.changes = [...state.changes, ...(result.changes ?? [])].sort((a, b) => a.start - b.start)
    apply(next, state)
    warn(result.warning ? key : undefined)
  }
  function restore(index?: number) {
    const el = field.current!
    const state = undoVocabulary({ text: draft.text, changes, ...selection(el) }, index)
    let next = draft
    for (let i = changes.length - 1; i >= 0; --i) {
      const e = changes[i]
      if ((index === undefined || index === i) && next.text.slice(e.start, e.end) === e.preferred)
        next = replaceSpoken(next, e.start, e.end, e.original)
    }
    apply(next, state)
    el.focus()
  }

  // A prévia é só o valor apresentado pelo textarea. Projete a primeira
  // edição manual de volta no rascunho, descartando o trecho provisório.
  function manual(value: string, cursor: number) {
    if (!shown) return { value, cursor }
    revision.current++
    preview(undefined)
    const { value: old, base, start, end, stop } = shown
    let left = 0, right = 0
    // Fixar primeiro o sufixo depois do cursor. O prefixo poderia consumir
    // um caractere idêntico ao que acabou de entrar (por exemplo, um espaço).
    while (right < value.length - cursor && right < old.length &&
      old[old.length - right - 1] === value[value.length - right - 1]) right++
    while (left < cursor && left < old.length - right && old[left] === value[left]) left++
    const map = (pos: number) => pos <= start ? pos : pos >= stop ? pos - stop + end : end
    const added = value.slice(left, value.length - right)
    const pos = map(left) + added.length
    caret.current = { selectionStart: pos, selectionEnd: pos, selectionDirection: 'none' }
    return { value: base.slice(0, map(left)) + added + base.slice(map(old.length - right)), cursor: pos }
  }

  function capture(language: Language): Capture {
    const el = field.current!
    const start = shown?.start ?? el.selectionStart, end = shown?.end ?? el.selectionEnd
    let provisional: string | undefined
    const rev = revision.current, id = ++take.current
    const sameUser = () => (useStore.getState().me?.id ?? 0) === userId
    const before = mergeTranscript(draft.text.slice(0, start), '', '')
    const rules = remote ? undefined : vocabulary(userId, project)
    const current = () => take.current === id && rev === revision.current && field.current === el &&
      (el.value === draft.text || el.value === provisional) && !el.disabled && (remote || (sameUser() &&
        (!localId || useStore.getState().activeLocalId === active)))
    preview(undefined)
    return {
      before, sameUser,
      failed() { offer(key, null) },
      partial(text) {
        if (!current() || remote) return
        provisional = before + text + draft.text.slice(end)
        const stop = before.length + text.length
        caret.current = { selectionStart: stop, selectionEnd: stop, selectionDirection: 'none' }
        preview({ key, value: provisional, base: draft.text, start, end, stop })
      },
      clear() {
        if (id !== take.current || !field.current) return
        if (transient) take.current++
        if (provisional && current() && !caret.current)
          caret.current = { selectionStart: start, selectionEnd: end, selectionDirection: 'none' }
        preview(undefined)
      },
      async finish(text, result) {
        const book = current() ? await rules : undefined
        if (transient && (id!==take.current || field.current!==el || !sameUser())) return false
        if (!current()) {
          // Ao oferecer em outro ponto só inserir o original sob escolha
          // explícita. A proteção de comando depende do prefixo novo.
          const raw = result?.changes?.length ? undoVocabulary({ text: before + text, changes: result.changes,
            selectionStart: 0, selectionEnd: 0 }).text.slice(before.length) : text
          offer(key, raw)
          return false
        }
        preview(undefined)
        if (result) insert(start, end, result)
        else if (!book || book.warning) insert(start, end, { text, warning: true })
        else insert(start, end, correctDictation(text, book.entries, language, before))
        return true
      },
    }
  }

  const controls = (changes.length || queue || warning === key) ? (
    <div className="voice-review">
      {warning === key && <small role="status">{t('mic.noDictionary')}</small>}
      {queue && (queue[0] === null ? <div role="alert">{t('mic.errTranscribe')}
        <button type="button" className="ghost" onClick={() => offer(key)}>{t('common.cancel')}</button>
      </div> : <div role="status">
        <small>{t('mic.held')}</small><p>{queue[0]}</p>
        <button type="button" className="ghost" disabled={disabled} onClick={() => {
          const el = field.current!
          insert(el.selectionStart, el.selectionEnd, { text: queue[0]! })
          offer(key)
          el.focus()
        }}>{t('mic.insertHere')}</button>
        <button type="button" className="ghost" onClick={() => offer(key)}>{t('common.cancel')}</button>
      </div>)}
      {!!changes.length && <div>
        <button type="button" disabled={disabled} className="ghost" onClick={() => restore()}>{t('mic.undoAll')}</button>
        {changes.map((edit, i) => <button type="button" disabled={disabled} className="ghost" key={edit.start}
          aria-label={t('mic.undoOne', { word: edit.preferred, n: i + 1 })} onClick={() => restore(i)}>
          {edit.preferred} ↩ {edit.original}
        </button>)}
      </div>}
    </div>
  ) : null
  return { capture, controls, value: shown?.value ?? draft.text, manual }
}
