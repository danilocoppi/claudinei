/** A existência de uma pergunta estruturada é anunciada por pendingQuestion.
 * Engines sem o recurso continuam usando a conversa normal. */
export interface AnswerCapabilities {
  freeText?: boolean
  dictation?: boolean
  files?: boolean
}

export interface Question {
  optional?: boolean
  booleanChoice?:boolean
  question: string
  header: string
  options: { label: string; description: string }[]
  multiSelect: boolean
  capabilities?: AnswerCapabilities
}

export interface PendingQuestion {
  elicitation?: boolean
  url?: string
  transport?: boolean
  toolUseId: string
  questions: Question[]
  capabilities?: AnswerCapabilities
  expiresAt?: number
}

export function answerCapabilities(engine: string, pending: PendingQuestion, question: Question) {
  const allowed = { ...pending.capabilities, ...question.capabilities }
  const freeText = allowed.freeText ?? engine === 'claude'
  return { freeText, dictation: freeText && allowed.dictation === true, files: allowed.files === true }
}

/** A CLI só aceita uma string por enunciado. A numeração é a mesma da tela. */
export function questionAnswers(questions: Question[], answers: string[]) {
  const groups = new Map<string, number[]>()
  questions.forEach((q,i) => {
    const indexes = groups.get(q.question) ?? []
    indexes.push(i)
    groups.set(q.question,indexes)
  })
  const duplicates: string[] = []
  const pairs = Array.from(groups, ([text, indexes]) => {
    if (indexes.length === 1) return [text, answers[indexes[0]]]
    const numbered = indexes.map(i => (i+1) + '. ' + answers[i]).join('\n')
    duplicates.push(numbered)
    return [text, numbered]
  })
  return { answers: Object.fromEntries(pairs) as Record<string,string>, duplicates }
}
