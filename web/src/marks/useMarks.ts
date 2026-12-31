import { chatKey, extraId } from '../tabScope'
import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../store'
import type { OperatorMark } from '../types'
import { onConfirmed } from '../chat/listHandle'
import { keyPos } from '../chat/reconcile'
import { createMark, fetchMarks, patchMark, type NewMarkBody } from './api'

const NENHUMA: OperatorMark[] = []

/** As marcas do terminal (projeto + motor); a mesma lista enquanto nada muda. */
export function useMarks(projectId: number, engine: string): OperatorMark[] {
  return useStore((s) => s.marks[chatKey(projectId, engine, s)] ?? NENHUMA)
}

/**
 * Lê do servidor as marcas do terminal ao montar, ao trocar de terminal e a
 * cada reconexão (`progressEpoch`): o que chegou pelo WebSocket durante a queda
 * se perdeu. Como no `useQueueSync`, uma lista que o WebSocket trouxe enquanto a
 * leitura estava a caminho é mais nova que a resposta e fica.
 */
export function useMarksSync(projectId: number, engine: string): void {
  const ready = useStore((s) => s.authStatus === 'ready')
  const extra = useStore(s => extraId(s.activeLocalId ? s.sessions[s.activeLocalId] : undefined))
  const epoch = useStore((s) => s.progressEpoch)
  useEffect(() => {
    if (!ready || !projectId || !engine) return
    let alive = true
    const key = chatKey(projectId, engine)
    const antes = useStore.getState().marks[key]
    fetchMarks(projectId, engine)
      .then((marks) => {
        // Resposta sem a forma de uma lista (servidor antigo, proxy) não entra no store.
        if (!alive || !Array.isArray(marks) || useStore.getState().marks[key] !== antes) return
        useStore.getState().setMarks(projectId, engine, marks, extra)
      })
      .catch(() => { /* fica o que já havia: o WebSocket continua atualizando */ })
    return () => { alive = false }
  }, [ready, epoch, projectId, engine, extra])
}

/**
 * As marcas de trecho (`origin: 'message'`) da mensagem de posição `pos` da
 * conversa `engineSessionId`. Mensagem ao vivo (sem `pos`) não tem nenhuma. Só
 * redesenha quem usa quando as marcas DESTA mensagem mudam.
 */
export function useMarksForPos(
  projectId: number, engine: string, engineSessionId: string | null | undefined, pos: number | undefined,
): OperatorMark[] {
  return useStore(useShallow((s) => {
    const marks = s.marks[chatKey(projectId, engine, s)]
    if (!marks || pos === undefined || !engineSessionId) return NENHUMA
    const out = marks.filter((m) => m.origin === 'message' && m.pos === pos && m.engineSessionId === engineSessionId)
    return out.length > 0 ? out : NENHUMA
  }))
}

// Enquanto existe a chave exata, uma cópia do mesmo texto em outra
// mensagem montada não pode ganhar a corrida para gravar a posição.
const liveMarks = new Set<number>()

export async function createMessageMark(projectId: number, localId: string, key: string,
  body: Omit<NewMarkBody, 'pos'>) {
  if (!key?.startsWith('l')) return createMark(projectId, { ...body, pos: keyPos(key) ?? null })
  // A confirmação da chave pode chegar antes da resposta do POST.
  let id: number | undefined
  let confirmed: string | undefined
  let waiting = true
  const stop = onConfirmed(localId, key, next => {
    waiting = false
    confirmed = next
    if (id === undefined) return
    liveMarks.delete(id)
    const pos = keyPos(next)
    if (pos !== undefined) anchorMark(projectId, id, pos)
  })
  try {
    const created = await createMark(projectId, { ...body, pos: null })
    if (created.pos !== null) { stop(); return created }
    id = created.id
    if (waiting) liveMarks.add(id)
    const pos = keyPos(confirmed)
    if (pos !== undefined) anchorMark(projectId, id, pos)
    return created
  } catch (err) {
    stop()
    throw err
  }
}

/** Âncoras em voo ou já gravadas, por id da marca: cada uma vai ao servidor uma vez. */
const ancorando = new Set<number>()

/**
 * Âncora tardia: a marca que nasceu numa mensagem ao vivo (sem `pos`) foi
 * achada numa mensagem confirmada — grava o `pos` no servidor, uma vez por id
 * (as pinturas seguintes não repetem o pedido). Falhou: libera para a próxima
 * pintura tentar de novo. O servidor só grava se ainda estiver nulo e difunde
 * a lista (`operator_marks`); a resposta não entra no store, porque pode
 * chegar depois de uma difusão mais nova (a marca feita no meio-tempo).
 */
export function anchorMark(projectId: number, id: number, pos: number): void {
  if (liveMarks.has(id) || ancorando.has(id)) return
  ancorando.add(id)
  patchMark(projectId, id, { pos }).catch(() => { ancorando.delete(id) })
}
