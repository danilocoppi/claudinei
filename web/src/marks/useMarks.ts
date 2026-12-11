import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { progressKey, useStore } from '../store'
import type { OperatorMark } from '../types'
import { fetchMarks, patchMark } from './api'

const NENHUMA: OperatorMark[] = []

/** As marcas do terminal (projeto + motor); a mesma lista enquanto nada muda. */
export function useMarks(projectId: number, engine: string): OperatorMark[] {
  return useStore((s) => s.marks[progressKey(projectId, engine)] ?? NENHUMA)
}

/**
 * Lê do servidor as marcas do terminal ao montar, ao trocar de terminal e a
 * cada reconexão (`progressEpoch`): o que chegou pelo WebSocket durante a queda
 * se perdeu. Como no `useQueueSync`, uma lista que o WebSocket trouxe enquanto a
 * leitura estava a caminho é mais nova que a resposta e fica.
 */
export function useMarksSync(projectId: number, engine: string): void {
  const ready = useStore((s) => s.authStatus === 'ready')
  const epoch = useStore((s) => s.progressEpoch)
  useEffect(() => {
    if (!ready || !projectId || !engine) return
    let alive = true
    const key = progressKey(projectId, engine)
    const antes = useStore.getState().marks[key]
    fetchMarks(projectId, engine)
      .then((marks) => {
        // Resposta sem a forma de uma lista (servidor antigo, proxy) não entra no store.
        if (!alive || !Array.isArray(marks) || useStore.getState().marks[key] !== antes) return
        useStore.getState().setMarks(projectId, engine, marks)
      })
      .catch(() => { /* fica o que já havia: o WebSocket continua atualizando */ })
    return () => { alive = false }
  }, [ready, epoch, projectId, engine])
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
    const marks = s.marks[progressKey(projectId, engine)]
    if (!marks || pos === undefined || !engineSessionId) return NENHUMA
    const out = marks.filter((m) => m.origin === 'message' && m.pos === pos && m.engineSessionId === engineSessionId)
    return out.length > 0 ? out : NENHUMA
  }))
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
  if (ancorando.has(id)) return
  ancorando.add(id)
  patchMark(projectId, id, { pos }).catch(() => { ancorando.delete(id) })
}
