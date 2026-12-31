// Só um campo montado para cada sessão. O segundo painel não desloca o primeiro.
const editors = new Map<string, (text: string) => void>()
export function listenReview(id: string, append: (text: string) => void) {
  editors.set(id, append)
  return () => { if (editors.get(id) === append) editors.delete(id) }
}
export function reviewDraft(id: string, text: string) {
  const append = editors.get(id)
  if (!append) return false
  append(text)
  return true
}
