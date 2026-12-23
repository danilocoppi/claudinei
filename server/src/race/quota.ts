import type { Race, RaceQuota, QuotaReading, QuotaWindow } from '../../../shared/race.js'
import type { UsageLimit } from '../usage.js'

interface Sample {
  limits: UsageLimit[]
  accountHash?: string
}
export interface RaceUsage {
  read: (engine: string) => Promise<Sample>
  observe?: (info: unknown) => void
}

// Não bloquear os participantes quando a API da conta estiver indisponível.
async function sample(usage: RaceUsage, engine: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const data = await Promise.race([
      usage.read(engine),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 4000)
      }),
    ])
    const now = Date.now()
    function pick(group: 'session' | 'weekly'): QuotaReading | undefined {
      const limit = data?.limits.find(
        (l) =>
          l.group === group &&
          (l.provider ?? 'claude') === engine &&
          (engine === 'codex'
            ? /^codex_codex_(primary|secondary)$/.test(l.kind)
            : engine === 'claude'
              ? l.kind === (group === 'session' ? 'session' : 'weekly_all') && !l.label
              : !l.label),
      )
      if (!limit || !Number.isFinite(limit.percent) || limit.percent < 0 || limit.percent > 100) return
      const resetsAt = Date.parse(limit.resetsAt)
      const at = limit.updatedAt ? Date.parse(limit.updatedAt) : now
      if (!(resetsAt > now) || !Number.isFinite(at)) return
      return { kind: limit.kind, percent: limit.percent, resetsAt, at }
    }
    return { session: pick('session'), weekly: pick('weekly'), account: data?.accountHash }
  } catch {
    return { session: undefined, weekly: undefined, account: undefined }
  } finally {
    clearTimeout(timer)
  }
}

function compare(window: QuotaWindow, after: QuotaReading | undefined, accountChanged: boolean, start: number) {
  const { before } = window
  window.after = after
  if (accountChanged) window.issue = 'account'
  else if (before && before.resetsAt <= Date.now()) window.issue = 'reset'
  else if (!before || !after || before.kind !== after.kind) window.issue = 'missing'
  else if (before.resetsAt !== after.resetsAt || after.percent < before.percent) window.issue = 'reset'
  else if (after.at < start || after.at <= before.at || start - before.at > 10 * 60_000) window.issue = 'stale'
  else window.delta = Number((after.percent - before.percent).toFixed(6))
}

// Uma leitura inicial por provedor, antes de enviar qualquer prompt. O identificador
// da conta só vive nesta função e nunca vai para o histórico ou o navegador.
export async function measureQuota(race: Race, quota: RaceQuota, usage: RaceUsage) {
  const before = await sample(usage, quota.engine)
  quota.session.before = before.session
  quota.weekly.before = before.weekly
  return async () => {
    const participants = race.lanes.filter((l) => l.engine === quota.engine && l.started != null)
    const start = Math.min(...participants.map((l) => l.started!))
    const after = participants.length ? await sample(usage, quota.engine) : undefined
    const changed = !!after && before.account !== after.account
    for (const key of ['session', 'weekly'] as const) compare(quota[key], after?.[key], changed, start)
    quota.finished = true
    if (quota.overlap || !participants.length || (quota.session.delta == null && quota.weekly.delta == null))
      return
    if (participants.length === 1) {
      participants[0].quotaShare = 1
      return
    }
    if (participants.some((l) => l.status !== 'completed' || !l.tokens)) return
    const sum = participants.reduce((n, l) => n + l.tokens!, 0)
    for (const l of participants) l.quotaShare = l.tokens! / sum
  }
}
