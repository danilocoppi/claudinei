import type { Db } from '../db.js'
import type { SessionManager } from '../claude/manager.js'
import type { RestartService } from '../restart/boot.js'
import type { TerminalStateStore, WakeCard } from '../restart/terminal-state.js'
import type { TriageWaker } from '../triage/wake.js'
import { holdsForNotice, type NextSend } from '../queue/next-send.js'
import { createOperatorQueueStore } from '../queue/operator-queue.js'
import { RUNNING as GOAL_RUNNING } from '../goal/goal.js'
import { createProjectsService } from '../projects.js'
import { createTasksService, type Task } from '../tasks.js'
import { UserError } from '../user-error.js'
import { CANCELLED_TEXT } from './chain.js'
import { engineUses, isOffline } from './offline.js'
import { ACTIVE, createOrigins, keyOf, type Terminal } from './origin.js'
import { cutText, wakeErrorText } from './texts.js'

/**
 * O cartão "B está offline, posso acordar?" no terminal A que mandou a tarefa
 * ou a pergunta, e as ações do operador nele: acordar, deixar na fila, cancelar.
 *
 * O cartão é calculado, e não gravado: há pedido na fila, sem a marca de
 * "deixar na fila", com terminal de origem conhecido, e o destino está offline.
 * Se o B sobe por outro caminho, ele some; se cai antes de receber, volta.
 *
 * Nada aqui acorda sozinho: só o `wake`, que a rota restringe a um usuário. A
 * entrega continua sendo do árbitro do próximo envio, com as travas de sempre.
 */

/** Trecho do pedido mostrado no cartão, em caracteres. */
const EXCERPT_MAX = 200

function excerptOf(description: string): string {
  const line = description.replace(/\s+/g, ' ').trim()
  return line.length > EXCERPT_MAX ? `${cutText(line, EXCERPT_MAX)}…` : line
}

/** O motivo da falha mais recente; no empate de data, o do pedido que sai primeiro. */
function latestError(requests: Task[]): string | null {
  let last: Task | undefined
  for (const t of requests) if (t.wakeError && (!last || t.updatedAt > last.updatedAt)) last = t
  return last?.wakeError ?? null
}

export function createWakeOffline(deps: {
  db: Db
  manager: Pick<SessionManager, 'list' | 'hasActiveSession' | 'isShuttingDown' | 'onStillborn'>
  store: Pick<TerminalStateStore, 'get'>
  restart: Pick<RestartService, 'bringUp' | 'publish'>
  nextSend: () => Pick<NextSend, 'poke'> | undefined
  /** O fim do pedido cancelado: grava o aviso e tenta entregá-lo a quem pediu. */
  onTaskEnded: (taskId: number) => void
  /** Quantos resultados de tarefas do destino saem se ele subir com este motor. */
  resultsOnStart: (projectId: number, engine: string) => number
  broadcast?: (msg: object) => void
  /** Um pedido passou a ter cartão: o terminal que pediu volta à atenção. */
  triageWaker?: Pick<TriageWaker, 'wake'>
  /** O motor está instalado? Injetável para o teste não depender da máquina. */
  installed?: (engine: string) => boolean
  log?: (msg: string) => void
}) {
  const { db, manager, store } = deps
  const log = deps.log ?? ((msg: string) => console.error(msg))
  const tasks = createTasksService(db)
  const projects = createProjectsService(db)
  const queue = createOperatorQueueStore(db)
  const { originOf } = createOrigins(db, manager)

  /** Uma falha de fora (tela, triagem, aviso) vai ao log e não desfaz o que já foi feito. */
  const attempt = (what: string, fn: () => void): void => {
    try { fn() } catch (err) { log(`[terminal offline] ${what} falhou: ${(err as Error)?.message ?? err}`) }
  }

  /** Os pedidos que têm cartão agora, com o terminal que o mostra, do mais antigo para o mais novo. */
  const carded = (): { task: Task; origin: Terminal }[] => {
    const offline = new Map<number, boolean>()
    const out: { task: Task; origin: Terminal }[] = []
    for (const task of tasks.queuedWithOrigin()) {
      const to = task.toProjectId
      if (!offline.has(to)) offline.set(to, isOffline(db, manager, to))
      const origin = offline.get(to) ? originOf(task, true) : null
      if (origin) out.push({ task, origin })
    }
    return out
  }

  const cardOf = (toProjectId: number, requests: Task[]): WakeCard => {
    const { engines, suggested } = engineUses(db, toProjectId, deps.installed)
    return {
      projectId: toProjectId, projectName: requests[0].toProjectName, suggested,
      engines: engines.map((e) => {
        const goal = store.get(toProjectId, e.id).goalStatus
        return {
          ...e, blocked: blockedBy(toProjectId, e.id),
          operatorMessages: queue.state(toProjectId, e.id).paused ? 0 : queue.list(toProjectId, e.id).length,
          goal: goal != null && GOAL_RUNNING.has(goal),
          taskResults: deps.resultsOnStart(toProjectId, e.id),
        }
      }),
      requests: requests.map((t) => ({ id: t.id, kind: t.kind, excerpt: excerptOf(t.description) })),
      otherRequests: tasks.queuedTo(toProjectId).length - requests.length,
      error: latestError(requests),
    }
  }

  /** O aviso aberto que seguraria o pedido neste motor. */
  const blockedBy = (projectId: number, engine: string): 'interrupted' | 'usage_limit' | null => {
    const row = store.get(projectId, engine)
    if (row.interruptedAt != null) return 'interrupted'
    return holdsForNotice(row) ? 'usage_limit' : null
  }

  /** O pedido é deste terminal para este destino? */
  const isFrom = (t: Task, from: Terminal, toProjectId: number): boolean => {
    if (t.toProjectId !== toProjectId) return false
    const origin = originOf(t, true)
    return origin != null && keyOf(origin) === keyOf(from)
  }

  /** Dos ids pedidos, os que são deste cartão e seguem na fila; os outros são ignorados. */
  const queuedOf = (from: Terminal, toProjectId: number, ids: number[]): number[] =>
    tasks.queuedTo(toProjectId).filter((t) => ids.includes(t.id) && isFrom(t, from, toProjectId)).map((t) => t.id)

  /**
   * O `bringUp` volta antes de o processo provar que funciona. Se a sessão morre
   * sem o agente responder, os pedidos do clique que seguem na fila levam o motivo:
   * o entregue a ela pode ter sido outro (a mensagem do operador, o pedido de outro
   * terminal), e só ele voltaria à fila com o motivo.
   */
  const watchWake = (localId: string, toProjectId: number, ids: number[]): void => {
    if (ids.length === 0) return
    manager.onStillborn(localId, (reason) => {
      const waiting = tasks.queuedTo(toProjectId).filter((t) => ids.includes(t.id)).map((t) => t.id)
      tasks.setWakeError(waiting, wakeErrorText(reason))
      refresh(toProjectId)
    })
  }

  const refuseWhileShuttingDown = (): void => {
    if (manager.isShuttingDown()) throw new UserError('shutting_down', 'o Claudinei está reiniciando; tente de novo quando ele voltar')
  }

  /**
   * Os pedidos com cartão na última publicação: dizem quem precisa ser
   * republicado sem ele e qual cartão é novo. Nasce com tudo o que já estava na
   * fila, que não acorda a triagem: o serviço só reiniciou. `loose`: sem motor de
   * origem, o cartão muda de terminal quando as sessões de quem pediu mudam.
   */
  interface Known { toProjectId: number; origin: Terminal; loose: boolean }
  const known = new Map<number, Known>()
  const knownOf = (task: Task, origin: Terminal): Known => ({ toProjectId: task.toProjectId, origin, loose: task.fromEngine == null })
  for (const task of tasks.queuedWithOrigin()) {
    const origin = originOf(task, true)
    if (origin) known.set(task.id, knownOf(task, origin))
  }

  /** O que mudou desde a última publicação: os projetos, ou tudo. */
  let dirty: Set<number> | 'all' = new Set()
  let scheduled = false
  let publishing = false

  const flush = (): void => {
    const scope = dirty
    dirty = new Set()
    scheduled = false
    // Encerrando, toda sessão cai: nenhum destino ficou offline de verdade.
    if (manager.isShuttingDown()) return
    const inScope = (k: Known) =>
      scope === 'all' || scope.has(k.toProjectId) || (k.loose && scope.has(k.origin.projectId))
    const now = new Map(carded().map(({ task, origin }) => [task.id, knownOf(task, origin)]))
    const targets = new Map<string, Terminal>()
    const wokenProjects = new Set<number>()
    for (const [id, k] of [...known]) {
      if (!inScope(k)) continue
      targets.set(keyOf(k.origin), k.origin)
      if (!now.has(id)) known.delete(id)
    }
    for (const [id, k] of now) {
      if (!inScope(k)) continue
      targets.set(keyOf(k.origin), k.origin)
      if (!known.has(id)) wokenProjects.add(k.origin.projectId)
      known.set(id, k)
    }
    for (const projectId of wokenProjects) attempt('acordar a triagem', () => deps.triageWaker?.wake(projectId, 'wake_request'))
    publishing = true
    for (const t of targets.values()) {
      if (projects.get(t.projectId)) attempt(`publicar ${keyOf(t)}`, () => { deps.restart.publish(t.projectId, t.engine) })
    }
    publishing = false
  }

  /**
   * Republica os terminais com cartão para este destino (sem ele, todos), os que
   * acabaram de perdê-lo inclusive. Junta as chamadas do mesmo tique e sai depois
   * das microtarefas dele: a morte de uma sessão chega aqui antes de o pedido
   * voltar à fila, e a ida do chat ao terminal embutido para a sessão antes de
   * marcar `in_terminal`. A publicação que sai daqui não volta para cá.
   */
  const refresh = (toProjectId?: number): void => {
    if (publishing) return
    if (toProjectId === undefined) dirty = 'all'
    else if (dirty !== 'all') dirty.add(toProjectId)
    if (scheduled) return
    scheduled = true
    // Sem dono acima: uma exceção aqui derrubaria o processo.
    setImmediate(() => attempt('atualizar os cartões', flush))
  }

  return {
    /** Os cartões do terminal, um por destino offline. */
    cardsFor(projectId: number, engine: string): WakeCard[] {
      const byTarget = new Map<number, Task[]>()
      for (const { task, origin } of carded()) {
        if (keyOf(origin) !== keyOf({ projectId, engine })) continue
        byTarget.set(task.toProjectId, [...(byTarget.get(task.toProjectId) ?? []), task])
      }
      return [...byTarget].map(([to, requests]) => cardOf(to, requests))
    },

    /** Terminais com cartão: entram na lista de estados mesmo sem linha própria. */
    terminals(): Terminal[] {
      return [...new Map(carded().map(({ origin }) => [keyOf(origin), origin])).values()]
    },

    /** O operador está vendo a pergunta deste pedido? Encerrando, todo terminal parece offline, e nenhum cartão sai. */
    hasCard(taskId: number): boolean {
      return !manager.isShuttingDown() && carded().some(({ task }) => task.id === taskId)
    },

    refresh,

    /**
     * O agente do destino respondeu: o motor está de pé, e a falha de antes já não
     * vale para nenhum pedido que espera por ele, de quem quer que seja. Só aqui, e
     * não na subida: o processo que sobe ainda pode morrer sem responder. Ligado,
     * o destino não tem cartão a republicar.
     */
    onAgentAnswered(toProjectId: number): void {
      tasks.clearWakeErrors(toProjectId)
    },

    /**
     * Sobe o destino com o motor escolhido (sem ele, o sugerido) e cutuca o
     * árbitro, que entrega o que espera. Tudo no mesmo passo síncrono: o segundo
     * clique já encontra o destino ligado e só cutuca, e nunca sobem dois motores.
     */
    wake(from: Terminal, toProjectId: number, ids: number[], engine?: string): void {
      refuseWhileShuttingDown()
      const mine = queuedOf(from, toProjectId, ids)
      if (!isOffline(db, manager, toProjectId)) {
        const live = manager.list().filter((s) => s.projectId === toProjectId && ACTIVE.has(s.status))
        for (const s of live) {
          watchWake(s.localId, toProjectId, mine)
          deps.nextSend()?.poke(toProjectId, s.engine)
        }
        return
      }
      if (mine.length === 0) throw new UserError('wake_gone', 'estes pedidos não estão mais na fila')
      const uses = engineUses(db, toProjectId, deps.installed)
      const chosen = engine ?? uses.suggested
      if (chosen == null || !uses.engines.some((e) => e.id === chosen)) {
        throw new UserError('wake_engine_unavailable', 'este motor não está na lista do terminal ou não está instalado')
      }
      if (blockedBy(toProjectId, chosen)) {
        throw new UserError('wake_engine_blocked', 'há um aviso aberto neste motor; resolva-o ou escolha outro motor')
      }
      tasks.setWakeError(mine, null)
      refresh(toProjectId)
      try {
        watchWake(deps.restart.bringUp(toProjectId, chosen, null), toProjectId, mine)
      } catch (err) {
        tasks.setWakeError(mine, wakeErrorText((err as Error)?.message ?? String(err)))
        throw err
      }
      deps.nextSend()?.poke(toProjectId, chosen)
    },

    /** O cartão some, e os pedidos esperam até o destino subir por qualquer motivo. */
    leave(from: Terminal, toProjectId: number, ids: number[]): void {
      refuseWhileShuttingDown()
      tasks.park(queuedOf(from, toProjectId, ids))
      refresh(toProjectId)
    },

    /**
     * Encerra os pedidos que ainda estão na fila e avisa quem pediu. `delivered`:
     * os que foram entregues antes do clique, e por isso seguem como estão. O já
     * cancelado (clique repetido) conta como cancelado, sem um segundo aviso.
     */
    cancel(from: Terminal, toProjectId: number, ids: number[]): { cancelled: number[]; delivered: number[] } {
      refuseWhileShuttingDown()
      const cancelled: number[] = []
      const delivered: number[] = []
      const closed: number[] = []
      for (const id of new Set(ids)) {
        const task = tasks.get(id)
        if (!task || !isFrom(task, from, toProjectId)) continue
        if (tasks.cancelQueued(id)) { cancelled.push(id); closed.push(id) }
        else if (task.status === 'failed' && task.result === CANCELLED_TEXT) cancelled.push(id)
        else delivered.push(id)
      }
      for (const id of closed) {
        attempt('publicar o cancelamento', () => deps.broadcast?.({ type: 'task_update', task: tasks.get(id) }))
        attempt('avisar o cancelamento', () => deps.onTaskEnded(id))
      }
      refresh(toProjectId)
      return { cancelled, delivered }
    },
  }
}

export type WakeOffline = ReturnType<typeof createWakeOffline>
