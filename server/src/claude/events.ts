export interface ContentBlock {
  type: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
  sessionGrant?: boolean
  is_error?: boolean
  exitCode?: number
}

export interface ApiMessage {
  role: string
  content: ContentBlock[] | string
  id?: string
  model?: string
}

/**
 * `at`: quando aconteceu (epoch em ms). Do histórico, a hora gravada pelo motor;
 * ao vivo, a de chegada no servidor (ver engine/event-time.ts). Ausente quando
 * o motor não a gravou.
 *
 * `midTurn`: a mensagem entrou com o turno já andando (só o transcript do Claude
 * diz isso, ver `queuedMessage` em history.ts). Ela não abre turno, e o `at` dela
 * é o de quando entrou na fila: pode ser anterior ao do que vem antes na lista.
 */
export type ClaudeEvent =
  | { kind: 'init'; sessionId: string; model: string; slashCommands: string[]; raw: unknown }
  | { kind: 'assistant'; message: ApiMessage; raw: unknown; contextTokens?: number; at?: number }
  | { kind: 'user'; message: ApiMessage; fromEngine?: boolean; midTurn?: true; raw: unknown; at?: number }
  | { kind: 'system'; subtype: string; raw: unknown; at?: number }
  | { kind: 'result'; subtype: string; authRetry?: boolean; isError: boolean; resultText: string; costUsd: number; costUnknown?:boolean; reported?:import('../../../shared/usage-pricing.js').ReportedCharge; inputExcludesRead?:boolean; extraSpent?:number; raw: unknown; tokens?: { input: number; cachedInput: number; output: number; reasoning: number; total: number } }
  | { kind: 'raw'; raw: unknown }
  | { kind: 'parse_error'; line: string }
  | { kind: 'stream'; text: string; raw: unknown }
  | { kind: 'context'; contextTokens?: number; contextWindow?: number; raw: unknown }
