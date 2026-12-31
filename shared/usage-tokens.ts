export type UsageEngine = 'claude' | 'codex'
export type UsageOrigin = 'main' | 'sub' | 'task' | 'auxiliary' | 'unknown'
export type Measurement = 'known' | 'unknown' | 'estimated'

/**
 * Claude: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
 * https://platform.claude.com/docs/en/build-with-claude/thinking/pricing
 * Codex: https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/sse/responses.rs
 * https://developers.openai.com/api/docs/guides/prompt-caching
 * O token_count do Codex traz cache_write_input_tokens agregado, sem as validades da API.
 */
export const usageSources = {
  claude: { inputIncludesRead: false, inputIncludesWrite: false, outputIncludesReasoning: true,
    writeLifetimes: ['5m', '1h'], reasoningField: 'output_tokens_details.thinking_tokens' },
  codex: { inputIncludesRead: true, inputIncludesWrite: true, outputIncludesReasoning: true,
    writeLifetimes: [], reasoningField: 'reasoning_output_tokens' },
} as const

/** Só estas quatro parcelas são aditivas. Um número com qualidade desconhecida
 * contém o subtotal medido, que pode estar incompleto. */
export interface TokenCounts { input: number; cacheRead: number; cacheWrite: number; output: number }
export interface NormalizedUsage {
  engine: UsageEngine
  model: string
  origin: UsageOrigin
  tokens: TokenCounts
  details: { reasoning: number; write5m: number; write1h: number; writeUnknown: number }
  quality: Record<keyof TokenCounts | 'reasoning' | 'writeLifetime' | 'counting', Measurement>
}

/** Fração sem arredondamento. Somar as parcelas antes de dividir. */
export function cacheReuse(t: Pick<TokenCounts, 'input' | 'cacheRead' | 'cacheWrite'>, complete: boolean): number | null {
  const base = t.input + t.cacheRead + t.cacheWrite
  return complete && Number.isSafeInteger(base) && base > 0 ? t.cacheRead / base : null
}
