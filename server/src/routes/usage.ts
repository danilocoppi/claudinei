import type { FastifyInstance } from 'fastify'
import type { CodexCredits } from '../../../shared/codex-credits.js'
import type { UsageService, UsageLimit } from '../usage.js'
import type { EngineUsageService } from '../engine-usage.js'
import { requireAdmin } from '../auth/guards.js'

interface LimitSource extends Pick<UsageService, 'getLimits'> {
  getCodexCredits?: () => CodexCredits | undefined
  limitsUnavailable?: () => boolean
  currentLimits?: () => UsageLimit[]
}

export interface UsageRouteDeps {
  usage: LimitSource
  /** Limites de plano de outros provedores (Codex, Kimi) — entram na mesma lista. */
  extraUsage?: LimitSource[]
  /** Ausente (ex.: testes legados) → tokens devolve {}. */
  engineUsage?: Pick<EngineUsageService, 'all'> & Partial<Pick<EngineUsageService, 'recentEngines'>>
}

export async function registerUsageRoutes(app: FastifyInstance, deps: UsageRouteDeps): Promise<void> {
  app.get('/api/usage', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    // Um provedor fora do ar não pode sumir com as barras dos outros: cada fonte
    // já engole o próprio erro devolvendo [], e o allSettled é o cinto extra.
    const sources = [deps.usage, ...(deps.extraUsage ?? [])]
    const results = await Promise.allSettled(sources.map((s) => s.getLimits()))
    // O Codex pode ter trocado de conta enquanto outro provedor respondia.
    const limits = results.flatMap((r, i) => sources[i].currentLimits?.()
      ?? (r.status === 'fulfilled' ? r.value : []))
    // `active`: motores que o cartão da lateral mostra — tokens nas últimas 24 h
    // OU alguma janela de plano acima de 0% (o Claude só entra pelo plano, já que
    // não reporta tokens aqui). A página de uso continua mostrando todos.
    const active = new Set(deps.engineUsage?.recentEngines?.() ?? [])
    for (const l of limits) if (l.percent > 0) active.add(l.provider ?? 'claude')
    const codexCredits = deps.extraUsage?.find(s => s.getCodexCredits)?.getCodexCredits?.()
    const codexLimitsUnavailable = deps.extraUsage?.some(s => s.limitsUnavailable?.()) || undefined
    if (codexCredits?.blocked || codexLimitsUnavailable) active.add('codex')
    return { limits, codexCredits, codexLimitsUnavailable, tokens: deps.engineUsage?.all(typeof req.headers['x-time-zone']==='string'?req.headers['x-time-zone']:undefined) ?? {}, active: [...active].sort() }
  })
}
