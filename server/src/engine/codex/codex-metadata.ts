import { randomUUID } from 'node:crypto'
import { CODEX_EFFORTS, CODEX_FALLBACK_CATALOG } from '../../../../shared/codex-models.js'
import type { CatalogDiagnostics, ModelCatalog, ModelOptions } from '../../../../shared/engine-options.js'
import type { UsageLimit } from '../../usage.js'
import type { CodexCredits } from '../../../../shared/codex-credits.js'
import { readCredits, type createCreditHistory } from './credits.js'
import { codexInstallation, recordBalance, readCodexMetadata, type CodexMetadataSnapshot } from './codex-app-server.js'

export function validModel(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,255}$/.test(value)
}

function contextWindow(m: any): ModelOptions['contextWindow'] {
  const tokens = m.contextWindow ?? m.modelContextWindow ?? m.estimatedContextWindow
  if (!Number.isSafeInteger(tokens) || tokens <= 0) return
  return { tokens, kind: m.contextWindowEstimated === true || (m.contextWindow == null && m.modelContextWindow == null)
    ? 'estimated' : 'known' }
}

/** Não confundir o padrão anunciado pelo motor com um override local inválido. */
function configure(base: ModelCatalog, model?: string): ModelCatalog {
  if (!validModel(model)) return base
  const listed = base.models.includes(model)
  if (!listed || !base.catalogConfirmed) return {
    ...base, defaultModel: listed ? model : undefined,
    configuredIssue: { model, reason: base.catalogConfirmed ? 'not_listed' : 'unconfirmed' },
  }
  return { ...base, defaultModel: model }
}

export function codexCatalog(rows: unknown[], configuredModel?: string): ModelCatalog | null {
  let confirmed = true
  const modelOptions: Record<string, ModelOptions> = Object.create(null)
  let defaultModel: string | undefined
  for (const row of rows) {
    const m = row as any
    if (m?.hidden === true) continue
    if (!validModel(m?.model)) { confirmed = false; continue }
    const efforts: string[] = [...new Set<string>((Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
      .map((e: any) => e?.reasoningEffort).filter((e: unknown) => typeof e === 'string' && CODEX_EFFORTS.includes(e)))]
    if (!efforts.length) { confirmed = false; continue }
    const window = contextWindow(m)
    const displayName = typeof m.displayName === 'string' ? m.displayName.trim() : ''
    modelOptions[m.model] = {
      ...(window ? { contextWindow: window } : {}),
      ...(displayName ? { displayName } : {}),
      efforts, defaultEffort: efforts.includes(m.defaultReasoningEffort) ? m.defaultReasoningEffort : efforts[0],
    }
    if (m.isDefault) defaultModel = m.model
  }
  const models = Object.keys(modelOptions)
  if (!models.length) return null
  return configure({
    catalogConfirmed: confirmed, models: ['', ...models], modelOptions,
    defaultModel: defaultModel || models[0],
    efforts: ['auto', ...CODEX_EFFORTS.filter((e) => models.some((m) => modelOptions[m].efforts.includes(e)))],
  }, configuredModel)
}

/** Cotas são percentuais da conta, não um teto de tokens deduzido do histórico. */
export function codexLimits(body: unknown): UsageLimit[] {
  const r = body as any
  const buckets = new Map<string, any>()
  if (r?.rateLimits) buckets.set(r.rateLimits.limitId ?? 'codex', r.rateLimits)
  if (r?.rateLimitsByLimitId && typeof r.rateLimitsByLimitId === 'object') {
    for (const [id, bucket] of Object.entries(r.rateLimitsByLimitId)) buckets.set(id, bucket)
  }
  const limits: UsageLimit[] = []
  for (const [id, b] of buckets) {
    for (const key of ['primary', 'secondary']) {
      const w = b?.[key]
      if (!w || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)
        || typeof w.resetsAt !== 'number' || !Number.isFinite(w.resetsAt)) continue
      const reset = new Date(w.resetsAt * 1000)
      if (!Number.isFinite(reset.getTime())) continue
      const mins = w.windowDurationMins
      const group = mins === 300 ? 'session' : mins === 10080 ? 'weekly' : 'unknown'
      const duration = typeof mins === 'number' && Number.isFinite(mins) && mins > 0 ? mins : undefined
      const percent = Math.min(100, Math.max(0, w.usedPercent))
      const label = typeof b.limitName === 'string' && b.limitName ? b.limitName : id === 'codex' ? null : id
      limits.push({
        kind: `codex_${id}_${key}`, group, label, percent,
        severity: percent >= 90 ? 'critical' : percent >= 70 ? 'warning' : 'normal',
        resetsAt: reset.toISOString(), provider: 'codex', windowMinutes: duration,
      })
    }
  }
  return limits
}

const VALID_MS = 5 * 60_000
const fallback = CODEX_FALLBACK_CATALOG
const unavailable: ModelCatalog = { models: [''], efforts: ['auto'], catalogConfirmed: false }

export interface CodexWait { reason: 'refused' | 'offline'; until: number }

interface Reading {
  source: CatalogDiagnostics['source']
  base: ModelCatalog
  readAt: number | null
  configured?: string
  account?: string
  credits?: CodexCredits
  denied?: boolean
  limits: UsageLimit[]
}

function empty(): Reading {
  return { source: 'fallback', base: fallback, readAt: null, limits: [] }
}

export function createCodexMetadataService(opts: {
  read?: typeof readCodexMetadata
  cacheMs?: number
  now?: () => number
  installation?: () => string
} = {}) {
  const read = opts.read ?? readCodexMetadata
  const now = opts.now ?? (() => Date.now())
  const installation = opts.installation ?? codexInstallation
  const interval = opts.cacheMs ?? 60_000
  let epoch = 0
  // Recusa de turno pertence ao processo que a recebeu. Nunca a outros terminais.
  let refused = new WeakMap<object, { delay: number; until: number }>()
  let evidence = 0, lastAccepted = 0
  const listeners = new Set<() => void>()
  const changed = () => { for (const update of listeners) update() }
  let nextCheck = -Infinity
  let polling = false
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  // Versão da escolha, aleatória inclusive entre duas partidas na mesma conta.
  let revision = randomUUID()
  function advance() { epoch++; revision = randomUUID() }
  let owner: string | undefined
  let refusedAt = -Infinity
  let scope: string | undefined
  let state = empty()
  let history: ReturnType<typeof createCreditHistory> | undefined
  let refreshedAt = -Infinity
  let pending: Promise<void> | undefined
  let active: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  // A consulta após um 401 desloca também o relógio da coleta. O painel
  // e o servidor usam o mesmo prazo, inclusive se a leitura já estava em cache.
  function schedule() {
    if (!polling) return
    clearTimeout(pollTimer)
    pollTimer = setTimeout(() => { void refresh() }, Math.max(1, nextCheck - now()))
    pollTimer.unref()
  }

  function reset() {
    clearTimeout(pollTimer)
    nextCheck = -Infinity
    // Limpa dados privados imediatamente, mas mantém a última identidade
    // como testemunha de uma troca real, inclusive durante a reconsulta.
    refusedAt = -Infinity
    refused = new WeakMap()
    active?.abort()
    active = undefined
    state = empty()
    pending = undefined
    refreshedAt = -Infinity
    changed()
  }

  // Vários terminais podem observar a mesma troca. Limpa já e agrupa
  // os avisos em uma consulta, antecipada por qualquer refresh explícito.
  function invalidate() {
    reset()
    if (retry) return
    retry = setTimeout(() => { void refresh() }, 1000)
    retry.unref()
  }

  function checkInstallation() {
    const current = installation()
    if (scope !== current) {
      const changed = scope !== undefined
      scope = current
      if (changed) invalidate()
    }
  }

  // Nunca estende o prazo por falha. Não reutiliza cotas nem saldo do cache.
  function current(): Reading {
    if (state.readAt === null || now() - state.readAt < VALID_MS) return state
    // A lista anterior venceu, mas /rateLimits pode ter respondido agora.
    return { ...state, source: 'fallback', base: fallback, readAt: null }
  }

  function publish(snapshot: CodexMetadataSnapshot, atStart: number) {
    if (snapshot.authRejected) {
      if (atStart < lastAccepted) return
      state = { ...empty(), source: 'unavailable', base: unavailable }
      return
    }
    if (state.source === 'unavailable' && (snapshot.loginUnanswered || (snapshot.accountUnanswered && !snapshot.limitsFailed))) {
      return
    }
    // Falha em uma consulta não invalida as respostas das outras nesta leitura.
    const previous = current()
    const base = !snapshot.incomplete && snapshot.models && codexCatalog(snapshot.models)
    // A lista completa vale nesta leitura mesmo sem ID. Só o cache exige
    // identidade prévia, sem troca de instalação nem resposta contraditória.
    const account = snapshot.accountHash || undefined
    if (account && owner && account !== owner) advance()
    if (account) owner = account
    const sameAccount = !!account && account === previous.account
    const unanswered = snapshot.accountUnanswered && !account && !snapshot.rateLimits
    const reuse = !snapshot.catalogDenied && !base && !!previous.account && (sameAccount || unanswered)
      && (previous.source === 'cache' || previous.base.catalogConfirmed)
    const credits = readCredits(snapshot.rateLimits)
    const limits = codexLimits(snapshot.rateLimits)
    if (history && account && credits && credits.balance !== null) {
      try { credits.history = recordBalance(snapshot, history, credits.balance, now()) }
      catch { /* A falha no histórico não invalida o saldo atual. */ }
    }
    state = {
      source: base ? 'live' : reuse ? 'cache' : 'fallback',
      base: base || (reuse ? { ...previous.base, catalogConfirmed: false } : fallback),
      readAt: base ? now() : reuse ? previous.readAt : null,
      configured: snapshot.configuredModel ?? ((!snapshot.configDenied && snapshot.configFailed && sameAccount) || (reuse && unanswered)
        ? previous.configured : undefined),
      account: reuse ? previous.account : account, limits, credits, denied: snapshot.limitsFailed,
    }
  }

  function refresh(): Promise<void> {
    clearTimeout(retry)
    retry = undefined
    checkInstallation()
    if (pending) return pending
    const started = now(), atStart = evidence
    if (started < nextCheck) {
      schedule()
      return Promise.resolve()
    }
    nextCheck = started + interval
    active = new AbortController()
    const { signal } = active
    // Uma lista sem identidade não atravessa uma nova geração de consulta.
    if (!state.account && state.source !== 'unavailable' && !state.denied) state = empty()
    const onAccount = (account?: string) => {
      if (active?.signal !== signal) return
      if (owner && account && owner !== account) advance()
      if (account) owner = account
      // Não solte a fila no intervalo entre dois métodos da mesma leitura.
      if (state.source !== 'unavailable' && (!account || state.account !== account)) state = empty()
    }
    pending = Promise.resolve().then(() => read({ onAccount, signal }))
      .catch(() => ({ accountUnanswered: true, loginUnanswered:true }))
      .then(snapshot => {
        if (signal.aborted) return
        checkInstallation()
        if (!signal.aborted) {
          const offline = state.source === 'unavailable'
          publish(snapshot, atStart)
          if (offline || state.source === 'unavailable') changed()
        }
      }).finally(() => {
        if (signal.aborted) return
        refreshedAt = started
        active = undefined
        pending = undefined
        schedule()
      })
    // A hora anunciada chegou. Enquanto a CLI responde, mostre a próxima.
    if (state.source === 'unavailable') changed()
    return pending
  }

  function automaticWait(session?: object): CodexWait | undefined {
    if (state.source === 'unavailable') return { reason: 'offline', until: nextCheck }
    const refusal = session && refused.get(session)
    if (refusal && refusal.until > now()) return { reason: 'refused', until: refusal.until }
  }

  return {
    automaticWait(session?: object) {
      if (state.source === 'unavailable' || (session && refused.has(session))) checkInstallation()
      return automaticWait(session)
    },
    // O gestor arma um relógio por sessão que espera. A leitura periódica da
    // conta avisa sobre login mesmo sem navegador e sem uma cota disponível.
    watchAccess(session: object, onChange: (wait?: CodexWait) => void) {
      let previous = automaticWait(session)
      let timer: ReturnType<typeof setTimeout> | undefined
      function update() {
        const wait = automaticWait(session)
        if (wait?.until === previous?.until && wait?.reason === previous?.reason) return
        previous = wait
        arm()
        onChange(wait)
      }
      function arm() {
        clearTimeout(timer)
        if (previous?.reason !== 'refused') return
        timer = setTimeout(() => {
          if (previous && previous.until > now()) arm()
          else update()
        }, Math.max(1, previous.until - now()))
        timer.unref?.()
      }
      arm()
      listeners.add(update)
      return () => { listeners.delete(update); clearTimeout(timer) }
    },
    revision() { checkInstallation(); return revision },
    selection() {
      checkInstallation()
      const { base, configured, account, source } = current()
      return { epoch, identified: !!account, rejected: source === 'unavailable', catalog: configure(base, configured) }
    },
    limitsUnavailable() { return current().denied === true },
    turnDenied(session: object) {
      const delay = Math.min(900_000, (refused.get(session)?.delay ?? 30_000) * 2)
      refused.set(session, { delay, until: now() + delay })
      changed()
    },
    turnAccepted(session: object) {
      lastAccepted = ++evidence
      const wasOffline = state.source === 'unavailable'
      if (wasOffline) state = empty()
      if (refused.delete(session) || wasOffline) changed()
    },
    afterRefusal() {
      checkInstallation()
      if (pending) { refusedAt = now(); return pending }
      if (now() - refusedAt < 5000) return Promise.resolve()
      refusedAt = now()
      if (state.source !== 'unavailable') nextCheck = -Infinity
      return refresh()
    },
    catalog() {
      const { base, configured } = current()
      return configure(base, configured)
    },
    diagnostics() {
      const { source, readAt, account } = current()
      return {
        source, readAt, ageMs: readAt === null ? null : Math.max(0, now() - readAt),
        validUntil: readAt === null ? null : readAt + VALID_MS,
        account: !!account, liveCatalog: source === 'live',
        checked: Number.isFinite(refreshedAt) ? refreshedAt : null,
      }
    },
    setHistory(store: ReturnType<typeof createCreditHistory>) { history = store },
    getCodexCredits: () => current().credits,
    currentLimits: () => current().limits,
    invalidate,
    refresh,
    startPolling() {
      polling = true
      void refresh()
      return () => {
        polling = false
        clearTimeout(retry)
        retry = undefined
        reset()
      }
    },
    async getLimits(): Promise<UsageLimit[]> { await refresh(); return current().limits },
  }
}

export const codexMetadata = createCodexMetadataService()
