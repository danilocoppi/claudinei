import type { ClaudeEvent } from '../claude/events.js'

import type { TurnUsage } from '../../../shared/turn-usage.js'

export function measuredUsage(event: Extract<ClaudeEvent, { kind: 'result' }>): TurnUsage | undefined {
  const tokens = taskSpent(event)
  if (tokens == null) return
  const raw = event.raw as { usage?: Record<string, number> } | null
  const output = (event.tokens?.output ?? raw!.usage!.output_tokens)+(event.tokens && event.extraSpent ? event.tokens.reasoning : 0)
  const cache = event.tokens?.cachedInput ?? raw?.usage?.cache_read_input_tokens
  return { ...(event.costUnknown && {costUnknown:true}), tokens, output, input: tokens - output,
    ...(cache != null && Number.isSafeInteger(cache) && cache >= 0 ? { cache } : {}),
    ...(event.costUsd > 0 && Number.isFinite(event.costUsd) ? { costUsd: event.costUsd } : {}) }
}

/** Mesma unidade do relatório: não soma leituras do cache nem raciocínio duas vezes. */
export function taskSpent(event: Extract<ClaudeEvent, { kind: 'result' }>): number | undefined {
  const t = event.tokens
  const u = (event.raw as { usage?: Record<string, unknown> } | null)?.usage
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  if (t && valid(t.input) && valid(t.output) && valid(t.cachedInput)) return Math.max(0, t.input - (event.inputExcludesRead?0:t.cachedInput)) + t.output + (event.extraSpent??0)
  if (!u || !valid(u.input_tokens) || !valid(u.output_tokens)) return
  const write = u.cache_creation_input_tokens ?? 0
  if (valid(write)) return u.input_tokens + u.output_tokens + write
}
