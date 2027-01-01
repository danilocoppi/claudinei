// O bastão de uma aba: quem pode mexer na página agora. Livre, agente agindo
// (só durante uma ferramenta que muda a página) ou operador no comando (com o
// nome). A ação do operador toma o bastão na hora; a ferramenta do agente que
// encontra o operador no comando é recusada. Vive na memória, como a aba.
import { TEXTS } from './types.js'

export type BatonState = { kind: 'free' } | { kind: 'agent' } | { kind: 'operator'; userId: number | null; name: string }

/** A ferramenta que muda a página encontrou o operador no comando. */
export class OperatorInControlError extends Error {
  readonly code = 'operator_in_control' as const
  constructor() {
    super(TEXTS.OPERATOR_IN_CONTROL)
    this.name = 'OperatorInControlError'
  }
}

export interface Baton {
  waiting(): { elapsedSeconds: number; warning: boolean } | undefined
  state(): BatonState
  /** Avança a cada ação do operador: referência de snapshot anterior fica velha. */
  epoch(): number
  /**
   * Operador no comando → OperatorInControlError. Chame `endAgent` (no `finally`)
   * só depois de `beginAgent` ter voltado sem lançar.
   */
  beginAgent(): void
  /** Fim da ação do agente: volta a livre se o agente ainda tinha o bastão. */
  endAgent(): void
  /** Toma o bastão na hora (ou troca o dono) e avança o epoch. */
  operatorAct(user: { userId: number | null; name: string }): void
  /** Operador → livre; anota 'control returned to the agent' para o agente. Sem operador: no-op. */
  release(): void
  /** O dono sem coluna visível por `graceMs` devolve o bastão; presença de outro usuário não conta. */
  presence(userId: number | null, hasVisibleColumn: boolean): void
  onChange(fn: () => void): () => void
  /** A aba fechou: para o relógio e desliga os ouvintes. */
  dispose(): void
}

const GRACE_MS = 30_000
const RETURNED = 'control returned to the agent'

export function createBaton(o: { onNotice: (agentText: string) => void; graceMs?: number; protectedInput?: () => Promise<boolean> }): Baton {
  const graceMs = o.graceMs ?? GRACE_MS
  const listeners = new Set<() => void>()
  let operator: { userId: number | null; name: string } | null = null
  /**
   * Ações do agente em curso. Um contador, não um sinal: ferramentas em paralelo
   * do mesmo terminal não devolvem o bastão quando a primeira termina.
   */
  let agentActive = 0
  let epoch = 0
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  /**
   * A última presença conhecida de cada usuário, dono ou não: o `operatorAct`
   * pode chegar depois do "sem coluna" de quem age (ação já em trânsito quando a
   * coluna fechou), e esse dono novo precisa nascer com o relógio contando.
   */
  const presenceOf = new Map<number | null, boolean>()

  function emit(): void {
    for (const fn of [...listeners]) {
      try { fn() } catch { /* um ouvinte não impede os outros */ }
    }
  }

  function stopGrace(): void {
    if (graceTimer) { clearTimeout(graceTimer); graceTimer = undefined }
  }

  // O primeiro pedido dá um minuto inteiro para a pessoa terminar.
  // Novas tentativas do agente não prolongam a espera.
  let since: number | undefined
  let idleFrom = 0
  let tick: ReturnType<typeof setInterval> | undefined
  let checking = false
  const waiting = () => since === undefined ? undefined : {
    elapsedSeconds: Math.floor((Date.now() - since) / 1000),
    warning: Date.now() - idleFrom >= 50_000,
  }

  function clearWait() {
    clearInterval(tick)
    tick = undefined
    since = undefined
  }

  async function tryReturn(hidden: boolean) {
    if (checking || disposed || !operator) return
    const before = epoch
    if (o.protectedInput) {
      checking = true
      const busy = await o.protectedInput().catch(() => true)
      checking = false
      if (disposed || before !== epoch || !operator) return
      if (hidden && presenceOf.get(operator.userId) !== false) return
      if (busy) {
        if (hidden) startGrace()
        else { idleFrom = Date.now() - 45_000; emit() }
        return
      }
    }
    release()
  }

  function waitForOperator() {
    if (disposed || tick) return
    since = idleFrom = Date.now()
    tick = setInterval(() => {
      emit()
      if (Date.now() - idleFrom >= 60_000) void tryReturn(false)
    }, 1000)
    tick.unref?.()
    emit()
  }

  /** Liga o relógio do dono; já contando, não reinicia. */
  function startGrace(): void {
    if (graceTimer || disposed) return
    graceTimer = setTimeout(() => { graceTimer = undefined; void tryReturn(true) }, graceMs)
    graceTimer.unref?.()
  }

  function release(): void {
    if (!operator) return
    stopGrace()
    clearWait()
    operator = null
    o.onNotice(RETURNED)
    emit()
  }

  return {
    waiting,
    state: (): BatonState => (operator
      ? { kind: 'operator', userId: operator.userId, name: operator.name }
      : agentActive > 0 ? { kind: 'agent' } : { kind: 'free' }),

    epoch: () => epoch,

    beginAgent() {
      if (operator) { waitForOperator(); throw new OperatorInControlError() }
      agentActive++
      if (agentActive === 1) emit()
    },

    endAgent() {
      if (agentActive === 0) return
      agentActive--
      // Com o operador no comando, a ação que já estava em curso termina sem mexer no bastão.
      if (!operator && agentActive === 0) emit()
    },

    operatorAct(user) {
      epoch++
      idleFrom = Date.now()
      const ownerChanged = !operator || operator.userId !== user.userId
      const changed = ownerChanged || operator!.name !== user.name
      // Outro dono: o relógio do antigo para.
      if (ownerChanged) stopGrace()
      operator = { userId: user.userId, name: user.name }
      // O relógio segue a última presença conhecida do dono: sem coluna, conta
      // (sem reiniciar se já contava); com coluna ou sem notícia, para.
      if (presenceOf.get(user.userId) === false) startGrace()
      else stopGrace()
      if (changed) emit()
    },

    release,

    presence(userId, hasVisibleColumn) {
      if (disposed) return
      presenceOf.set(userId, hasVisibleColumn)
      if (!operator || userId !== operator.userId) return
      if (hasVisibleColumn) stopGrace()
      // Já contando: repetir o "sem coluna" não reinicia o relógio.
      else startGrace()
    },

    onChange(fn) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },

    dispose() {
      disposed = true
      clearWait()
      stopGrace()
      listeners.clear()
      presenceOf.clear()
    },
  }
}
