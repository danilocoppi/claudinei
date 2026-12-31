import type { SessionManager } from '../claude/manager.js'

/**
 * As sessões que estão respondendo a uma pergunta de outro agente agora, com o
 * nível dela na cadeia de perguntas. Marcada quando a pergunta vai à sessão
 * principal (na hora, pela rota do Hermes, ou guardada, pelo orchestrator) e
 * solta no fim do turno dela. Só na memória: uma por servidor, para as duas
 * rotas contarem a mesma profundidade.
 */
export function createAnswering(manager: Pick<SessionManager, 'list'>) {
  const levels = new Map<string, { level: number }>()
  return {
    /** Marca a sessão e devolve quem solta; soltar não tira a marca de outra pergunta. */
    mark(localId: string, level: number): () => void {
      const mark = { level }
      levels.set(localId, mark)
      return () => { if (levels.get(localId) === mark) levels.delete(localId) }
    },

    /** O nível da pergunta que o terminal responde; sem motor, o maior do projeto. */
    levelOf(projectId: number | undefined, engine: string | undefined, tabId?:string): number | undefined {
      if (projectId == null) return undefined
      let level: number | undefined
      for (const s of manager.list()) {
        if (s.projectId !== projectId || (tabId && s.tabId!==tabId) || (engine && s.engine !== engine)) continue
        const l = levels.get(s.localId)?.level
        if (l !== undefined && (level === undefined || l > level)) level = l
      }
      return level
    },
  }
}

export type Answering = ReturnType<typeof createAnswering>
