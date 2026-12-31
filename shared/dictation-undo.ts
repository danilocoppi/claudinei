import type { VocabularyEdit } from './dictation-vocabulary.js'

export interface VocabularyField {
  text: string
  selectionStart: number
  selectionEnd: number
  selectionDirection?: 'forward' | 'backward' | 'none'
}

/** Texto completo após inserir. Os índices do corretor já incluem o prefixo e o espaço. */
export interface VocabularyUndo extends VocabularyField {
  changes: readonly VocabularyEdit[]
}

/** Chamar a cada alteração manual. Descarta as trocas tocadas, sem buscar outra
 * ocorrência igual no campo. Se várias edições vierem juntas, prevalece a pessoa
 * em todo o intervalo entre a primeira e a última diferença. */
export function trackVocabularyEdit(previous: VocabularyUndo, field: VocabularyField): VocabularyUndo {
  const old = previous.text, next = field.text
  const delta = next.length - old.length
  // A seleção de antes do input desambigua trechos repetidos e substituições
  // que começam com a mesma grafia. Sem ela, só usar as diferenças observáveis.
  let from = previous.selectionStart, to = previous.selectionEnd
  const caret = field.selectionStart
  const replaced = caret === field.selectionEnd && caret === to + delta && caret >= from &&
    old.slice(0, from) === next.slice(0, from) && old.slice(to) === next.slice(caret)
  if (!replaced) {
    if (old === next) return { ...field, changes: previous.changes }
    from = 0
    while (from < old.length && old[from] === next[from]) from++
    to = old.length
    let end = next.length
    while (to > from && end > from && old[to - 1] === next[end - 1]) { to--; end-- }
  }
  const changes = previous.changes.flatMap(e => {
    if (e.end <= from) return [e]
    if (e.start >= to) return [{ ...e, start: e.start + delta, end: e.end + delta }]
    return []
  })
  return { ...field, changes }
}

/** Índice em changes ou, sem índice, todas. Conservar o estado devolvido para o próximo desfazer. */
export function undoVocabulary(state: VocabularyUndo, index?: number): VocabularyUndo {
  let { text, selectionStart, selectionEnd } = state
  const changes: VocabularyEdit[] = []
  for (let i = state.changes.length - 1; i >= 0; i--) {
    const edit = state.changes[i]
    const { start, end, preferred, original } = edit
    if (start < 0 || end > text.length || end - start !== preferred.length || text.slice(start, end) !== preferred) continue
    if (index !== undefined && i !== index) {
      changes.push(edit)
      continue
    }
    const delta = original.length - preferred.length
    text = text.slice(0, start) + original + text.slice(end)
    const move = (p: number) => p <= start ? p : p >= end ? p + delta : Math.min(p, start + original.length)
    selectionStart = move(selectionStart)
    selectionEnd = move(selectionEnd)
    for (let j = 0; j < changes.length; j++) {
      const e = changes[j]
      changes[j] = { ...e, start: e.start + delta, end: e.end + delta }
    }
  }
  return { ...state, text, changes: changes.reverse(), selectionStart, selectionEnd }
}
