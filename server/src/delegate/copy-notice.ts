import type { SessionManager } from '../claude/manager.js'
import type { NextSend, NextSendProvider } from '../queue/next-send.js'
import { copyNoticeText, type CopyNoticeItem } from './texts.js'

/**
 * O aviso ao agente principal depois de a cópia escondida responder por ele
 * (ask_agent a um terminal ocupado): a pergunta e o que a cópia respondeu, para
 * ele corrigir quem perguntou se a resposta estiver errada ou desatualizada.
 *
 * Sai pelo árbitro do próximo envio, no mesmo lugar (4) do aviso de resultado
 * de tarefa, registrado depois dele: com os dois pendentes, o resultado de
 * tarefa sai numa folga e este na seguinte; nenhum apaga o outro. A fila é só
 * da memória: o reinício perde os avisos (a pergunta não tem linha no banco).
 */

type Terminal = { projectId: number; engine: string }
const keyOf = (t: Terminal) => `${t.projectId}:${t.engine}`

export function createCopyNotices(deps: {
  manager: Pick<SessionManager, 'sendAsClaudinei'>
  nextSend: () => NextSend | undefined
  /**
   * O terminal segura os avisos do Claudinei agora (o Esc do operador ou o
   * limite de uso, como o aviso de resultado de tarefa). O árbitro já segura os
   * avisos abertos por conta própria; este é o que só o lugar 4 respeita.
   */
  holds: (projectId: number, engine: string) => boolean
}) {
  /** Avisos por terminal (chave `projeto:motor`), na ordem das respostas. */
  const pending = new Map<string, CopyNoticeItem[]>()

  const provider: NextSendProvider = {
    name: 'copy-answers',
    slot: 4,
    /** Todos os avisos do terminal numa mensagem só. */
    offer(ctx) {
      const key = keyOf(ctx)
      const items = pending.get(key)
      if (!items || items.length === 0) return false
      if (deps.holds(ctx.projectId, ctx.engine)) return false
      // Se o envio lança, os avisos ficam para a próxima folga.
      deps.manager.sendAsClaudinei(ctx.localId, copyNoticeText(items))
      // Já mandou: daqui em diante nada pode lançar (o árbitro ofereceria a
      // sessão ao lugar seguinte e sairiam duas mensagens na mesma folga).
      pending.delete(key)
      return true
    },
  }

  return {
    provider,

    /** A cópia respondeu: guarda o aviso do terminal copiado e cutuca o árbitro (livre recebe agora). */
    add(projectId: number, engine: string, item: CopyNoticeItem): void {
      const key = keyOf({ projectId, engine })
      pending.set(key, [...(pending.get(key) ?? []), item])
      deps.nextSend()?.poke(projectId, engine)
    },
  }
}

export type CopyNotices = ReturnType<typeof createCopyNotices>
