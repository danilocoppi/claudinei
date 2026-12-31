import { markDictionary } from '../temporaryText'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { fetchVocabulary, saveVocabulary } from '../api'
import {
  affectsConsent, combineVocabulary, proposeVocabularyMode, validateVocabulary, validVocabularyHeard, vocabularyKey,
  type VocabularyEntry as Entry, type VocabularyRead, type VocabularySnapshot,
} from '../../../shared/dictation-vocabulary'

type Books = { personal: VocabularyRead; project?: VocabularyRead }
type Draft = {
  action: 'edit' | 'remove' | 'toggle'
  revision: number
  original?: Entry
  entry: Entry
  modeChosen: boolean
}

// Só em memória nesta janela. Nunca publicar o rascunho de outra conta ou de
// outro projeto. Reabrir requer uma leitura autorizada antes de mostrar a edição.
const drafts = new Map<string, Draft>()
const same = (a?: Entry, b?: Entry) => a === b || !!(a && b && a.heard === b.heard && a.preferred === b.preferred &&
  a.enabled === b.enabled && a.language === b.language && a.mode === b.mode)

export function effective(entry: Entry): Entry {
  return affectsConsent(entry.heard, entry.preferred) ? { ...entry, mode: 'suggest' } : entry
}

// A chave de B1 é termo ouvido + idioma dentro da lista. Sempre partir da
// versão mais recente e alterar uma única regra, inclusive após um 409.
function prepare(book: VocabularySnapshot, draft: Draft) {
  const { original, action } = draft
  const entry = effective(draft.entry)
  const conflict = draft.revision !== book.revision
  const key = vocabularyKey(original ?? entry)
  const index = book.entries.findIndex(e => vocabularyKey(e) === key)
  const current = book.entries[index]
  const entries = [...book.entries]
  if (action === 'remove') {
    if (index >= 0) entries.splice(index, 1)
  } else if (index < 0 || (!original && !conflict)) entries.push(entry)
  else entries[index] = entry
  const issue = validateVocabulary(entries)
  const error = issue === 'invalid' ? (!validVocabularyHeard(entry.heard) ? 'invalidHeard' : 'invalidPreferred') : issue
  return { entries, conflict, current, error, disputed: !same(current, original) } as const
}

export function useVocabularyEditor(userId: number, projectId: number | null) {
  const origin = JSON.stringify([userId, projectId])
  const [draft, setDraft] = useState(() => drafts.get(origin))
  const [scope, setScope] = useState<Entry['scope']>(draft?.entry.scope ?? 'personal')
  const [books, setBooks] = useState<Books>()
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const write = useRef<AbortController>()

  useLayoutEffect(() => {
    if (draft) drafts.set(origin, draft)
    else drafts.delete(origin)
    markDictionary(origin, userId, !!draft && draft.action === 'edit' && (draft.original
      ? !same(draft.entry, draft.original)
      : !!(draft.entry.heard || draft.entry.preferred)))
  }, [origin, draft, userId])
  useEffect(() => {
    if (!draft) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [!!draft])

  useEffect(() => {
    const read = new AbortController()
    const { signal } = read
    void Promise.all([
      fetchVocabulary({ userId, projectId: null }, signal),
      projectId === null ? undefined : fetchVocabulary({ userId, projectId }, signal),
    ]).then(([personal, project]) => {
      if (!signal.aborted) setBooks({ personal, project })
    })
    return () => { read.abort(); write.current?.abort() }
  }, [userId, projectId, attempt])

  const combined = useMemo(() => books && combineVocabulary(books.personal, books.project), [books])
  const warning = failed ? 'failed' as const : combined?.warning
  const selected = books?.[scope]
  const book = !warning && selected?.revision != null ? selected : undefined
  const plan = book && draft && prepare(book, draft)

  function retry() {
    setFailed(false)
    setBooks(undefined)
    setAttempt(n => n + 1)
  }
  function edit(original?: Entry, action: Draft['action'] = 'edit') {
    if (!book) return
    const entry: Entry = original ?? { scope, heard: '', preferred: '', enabled: true, mode: 'apply' }
    const next = { revision: book.revision, original, entry, action, modeChosen: !!original }
    setSaved(false)
    setSubmitted(false)
    if (action === 'toggle') next.entry = { ...entry, enabled: !entry.enabled }
    setDraft(next)
    if (action === 'toggle') void submit(next)
  }
  function update(change: Partial<Entry>) {
    if (!draft) return
    const entry = { ...draft.entry, ...change }
    const modeChosen = draft.modeChosen || change.mode !== undefined
    if (!modeChosen) entry.mode = proposeVocabularyMode(entry.heard, entry.preferred)
    setDraft({ ...draft, entry, modeChosen })
  }
  async function submit(pending = draft) {
    if (!book || !pending || write.current) return
    const next = prepare(book, pending)
    setSubmitted(true)
    if (next.error) return
    const controller = new AbortController()
    write.current = controller
    setSaving(true)
    try {
      const result = await saveVocabulary(book, next.entries, controller.signal)
      if (controller.signal.aborted) return
      setBooks(old => old && { ...old, [scope]: result.current })
      if (result.status === 'saved') {
        setSaved(true)
        setDraft(undefined)
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (!controller.signal.aborted) {
        write.current = undefined
        setSaving(false)
      }
    }
  }
  return {
    scope, book, combined, draft, plan, saved, saving, warning, retry,
    select: (next: Entry['scope']) => { setScope(next); setSaved(false) },
    edit, update, discard: () => setDraft(undefined), submit: () => submit(),
    error: submitted || plan?.conflict ? plan?.error : null,
  }
}
