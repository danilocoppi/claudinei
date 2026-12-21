// O editor aceita o pedido somente enquanto o terminal correspondente estiver montado.
let editor: { id: string; append: (text: string) => void } | undefined
export function listenReview(id: string, append: (text: string) => void) {
  const active = { id, append }
  editor = active
  return () => { if (active === editor) editor = undefined }
}
export function reviewDraft(id: string, text: string) {
  if (editor?.id !== id) return false
  editor.append(text)
  return true
}
