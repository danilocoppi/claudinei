import type { ClaudeEvent } from '../claude/events.js'

/** Mesma unidade do relatório: não soma leituras do cache nem raciocínio duas vezes. */
export function taskSpent(event: Extract<ClaudeEvent, { kind: 'result' }>): number | undefined {
  const t = event.tokens
  const u = (event.raw as { usage?: Record<string, unknown> } | null)?.usage
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  if (t && valid(t.input) && valid(t.output) && valid(t.cachedInput)) return Math.max(0, t.input - t.cachedInput) + t.output
  if (!u || !valid(u.input_tokens) || !valid(u.output_tokens)) return
  const write = u.cache_creation_input_tokens ?? 0
  if (valid(write)) return u.input_tokens + u.output_tokens + write
}
