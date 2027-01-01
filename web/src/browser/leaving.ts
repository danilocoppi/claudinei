/**
 * O trabalho que uma saída perderia: hoje, a anotação por terminar. Trocar de vista, de terminal ou
 * de tela passa por `held`: com trabalho, a saída espera a resposta de quem está na tela.
 *
 * Só vale para o que a pessoa pede. O que é forçado (a página trocada pelo agente, o terminal
 * encerrado, o acesso retirado) não passa por aqui: desmonta a anotação na hora.
 *
 * Fica fora do `Annotator` porque a store entra na abertura do App, e ele não.
 */
type Guard = (go?: () => void) => boolean
let guard: Guard | undefined

/** Quem tem o trabalho responde por ele enquanto está montado. Devolve como soltar. */
export function guardLeaving(next: Guard): () => void {
  guard = next
  return () => { if (guard === next) guard = undefined }
}
/** `true`: a saída ficou à espera, e `go` roda se a pessoa descartar. Sem `go`, só diz se há trabalho. */
export const held = (go?: () => void): boolean => !!guard?.(go)
