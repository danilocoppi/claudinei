import type { MutableRefObject } from 'react'
import type { VirtuosoHandle } from 'react-virtuoso'
import type { ChatItem } from '../types'
import { startsTurn } from './roles'

/**
 * Handle da lista virtual da conversa aberta (só há um ChatView montado), para
 * quem precisa rolar de fora dela — a busca leva a tela até uma ocorrência.
 *
 * `scrollToIndex` recebe a posição no array de nós (0 = primeiro nó carregado),
 * não o índice absoluto com `firstItemIndex`. Os nós se derivam de
 * `buildChatRows`, e `nodeIndexOfItem`
 * (chat/nodes.ts) acha o nó que contém a chave de um item.
 */
export const chatListRef: MutableRefObject<VirtuosoHandle | null> = { current: null }
export const chatScroller: MutableRefObject<HTMLElement | null> = { current: null }

/**
 * O "grudado no fim" da conversa aberta. Quem registra é o ChatView.
 *
 * `release` solta: quem chama é a busca, ao levar a tela a uma ocorrência —
 * pedido do operador, e evento novo que chegar depois não pode arrancá-lo de lá.
 *
 * `grew` avisa que algo dentro de um item cresceu `px` (a página viva, pela
 * altura que ela manda): com a tela presa no fim, puxa junto, como o rodapé do
 * streaming. A lista virtual só puxa quando o crescimento passa da folga do
 * "no fim"; abaixo dela, a tela ficaria parada a alguns pixels do fim.
 */
export const chatFollow: { release: () => void; grew: (px: number) => void } = { release: () => {}, grew: () => {} }

/**
 * Gestos de rolagem do operador na conversa aberta (roda, toque, teclas de
 * rolar, clique na caixa), contados pelo ChatView. A busca compara com o valor
 * no Enter: se mudou, o operador voltou a ler e a primeira ocorrência que
 * chegar depois não o arranca de lá.
 */
export const chatUserScroll = { n: 0 }

/** A lista pode adiar a dobra do turno em leitura. Busca e paginação
 * consultam o mesmo limite, apenas enquanto essa conversa está montada. */
export const readingTurn: { current?: { localId: string; key?: string } } = {}

export const parallelReading: typeof readingTurn = {}

/** Somente quem aguarda confirmação registra a chave provisória. A marca
 * pode receber o id do servidor antes ou depois da releitura. */
type LiveRef = { localId: string; key: string; confirm: (key?: string) => void }
const waiting = new Set<LiveRef>()
export function onConfirmed(localId: string, key: string, confirm: LiveRef['confirm']) {
  const ref = { localId, key, confirm }
  waiting.add(ref)
  return () => waiting.delete(ref)
}

/** Uma só atualização durante setHistoryTail. O caminho normal só
 * consulta renamed. Conferir as chaves restantes apenas se faltar o par. */
export function confirmKeys(localId: string, before: ChatItem[], after: ChatItem[],
  renamed: Record<string, string>, changed: boolean) {
  let keys: Set<string | undefined> | undefined
  const resolve = (key?: string) => {
    if (!key || changed) return
    if (renamed[key]) return renamed[key]
    keys ??= new Set(after.map(it => it.key))
    return keys.has(key) ? key : undefined
  }
  for (const ref of waiting) {
    if (ref.localId !== localId) continue
    const next = resolve(ref.key)
    if (next === ref.key) continue
    waiting.delete(ref)
    ref.confirm(next)
  }
  const reading = parallelReading.current?.localId === localId ? parallelReading : readingTurn
  const held = reading.current
  if (held?.localId !== localId) return
  if (changed) { reading.current = undefined; return }

  // O Claude não grava as ações dos filhos. Se a chave sumiu, recuar
  // até o vizinho anterior que sobreviveu, sem atravessar outro turno.
  let key = resolve(held.key)
  if (!key && held.key) {
    const at = before.findIndex(it => it.key === held.key)
    for (let i = at; i > 0 && !key && !startsTurn(before[i], before[i - 1]); i--) {
      key = resolve(before[i - 1].key)
    }
  }
  reading.current = { localId, key }
}

export function pruneConfirmations(sessions: Record<string, unknown>) {
  for (const ref of waiting) {
    if (sessions[ref.localId]) continue
    waiting.delete(ref)
    ref.confirm()
  }
}
