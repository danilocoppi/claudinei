/**
 * O trabalho que uma saída perderia: hoje, a anotação por terminar. Trocar de vista, de terminal ou
 * de tela passa por `held`: com trabalho, a saída espera a resposta de quem está na tela.
 *
 * Só vale para o que a pessoa pede. O que é forçado (a página trocada pelo agente, o terminal
 * encerrado, o acesso retirado) não passa por aqui: desmonta a anotação na hora.
 *
 * Na tela dividida cada lado tem o seu trabalho: trocar só a conversa de um não pergunta pelo outro.
 *
 * Fica fora do `Annotator` porque a store entra na abertura do App, e ele não.
 */
type Guard = (go?: () => void) => boolean
/** 0: a conversa principal; 1: a segunda da tela dividida. */
type Side = 0 | 1
const guards: [Guard?, Guard?] = []

/** Quem tem o trabalho responde por ele enquanto está montado. Devolve como soltar. */
export function guardLeaving(next: Guard, side: Side = 0): () => void {
  guards[side] = next
  return () => { if (guards[side] === next) guards[side] = undefined }
}
/** `true`: a saída ficou à espera, e `go` roda se a pessoa descartar. Sem `go`, só diz se há trabalho. Sem `side`, vale para os dois. */
export function held(go?: () => void, side?: Side): boolean {
  if (side !== undefined) return !!guards[side]?.(go)
  return held(go && (() => { if (!held(go, 1)) go() }), 0) || held(go, 1)
}
