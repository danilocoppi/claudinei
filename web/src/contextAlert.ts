/**
 * Regras do aviso de contexto: a conversa ficou cara de manter porque cada
 * chamada do agente relê o contexto inteiro. As faixas são em tokens absolutos
 * (globais, do servidor; lista vazia desliga) e cada uma cruzada avisa uma vez.
 * Só avisa — nada compacta sozinho.
 */
import type { ContextAlertLimits } from './types'

export type AlertLevel = 'none' | 'warn' | 'danger'

/** Quantas faixas o servidor aceita. */
export const MAX_STEPS = 6

const RANK: Record<AlertLevel, number> = { none: 0, warn: 1, danger: 2 }

const crossed = (tokens: number | undefined, steps: number[]): number[] =>
  tokens === undefined || !Number.isFinite(tokens) || tokens < 0 ? [] : steps.filter((s) => s > 0 && tokens >= s)

/** Maior faixa já cruzada; 0 abaixo da primeira, sem faixas ou com dado ausente/inválido. */
export function crossedStep(tokens: number | undefined, steps: number[]): number {
  return crossed(tokens, steps).reduce((max, s) => Math.max(max, s), 0)
}

/** Cor do contexto: primeira faixa amarela, da segunda em diante vermelha. */
export function tokenLevel(tokens: number | undefined, limits: ContextAlertLimits): AlertLevel {
  const n = crossed(tokens, limits.steps).length
  return n === 0 ? 'none' : n === 1 ? 'warn' : 'danger'
}

/** Tom do medidor: o mais grave entre o % da janela (60/85) e as faixas em tokens. */
export function meterTone(pct: number, tokens: number, limits: ContextAlertLimits): 'ok' | 'warn' | 'danger' {
  const byPct: AlertLevel = pct >= 85 ? 'danger' : pct >= 60 ? 'warn' : 'none'
  const byTokens = tokenLevel(tokens, limits)
  const worst = RANK[byTokens] > RANK[byPct] ? byTokens : byPct
  return worst === 'none' ? 'ok' : worst
}

/** Faixa a mostrar: a cruzada, se estiver acima da já dispensada; senão 0. */
export function bannerStep(current: number, dismissed: number): number {
  return current > dismissed ? current : 0
}

const STEP_RE = /^(\d+(?:\.\d+)?)\s*([kKmM]?)$/

/**
 * Lê o campo "Avisar a cada" ("200k, 400k, 1M"; k = mil, M = milhão). Vazio
 * desliga (`[]`). Formato inválido, zero, repetido ou mais de 6 valores: `null`.
 */
export function parseSteps(text: string): number[] | null {
  const trimmed = text.trim()
  if (trimmed === '') return []
  const steps: number[] = []
  for (const part of trimmed.split(',')) {
    const m = STEP_RE.exec(part.trim())
    if (!m) return null
    const unit = m[2].toLowerCase()
    const n = Math.round(Number(m[1]) * (unit === 'm' ? 1_000_000 : unit === 'k' ? 1000 : 1) * 1000) / 1000
    if (!Number.isInteger(n) || n <= 0) return null
    steps.push(n)
  }
  if (steps.length > MAX_STEPS || new Set(steps).size !== steps.length) return null
  return steps.sort((a, b) => a - b)
}

/** Escreve as faixas para o campo, sem arredondar (volta igual pelo `parseSteps`). */
export function formatSteps(steps: number[]): string {
  return steps
    .map((n) => (n % 1_000_000 === 0 ? `${n / 1_000_000}M` : n % 1000 === 0 ? `${n / 1000}k` : String(n)))
    .join(', ')
}

const storageKey = (localId: string) => `claudinei.ctxAlert.${localId}`

/** Faixa já dispensada nesta sessão (em tokens); erro ou valor desconhecido contam como 0. */
export function readDismissed(localId: string): number {
  try {
    const v = localStorage.getItem(storageKey(localId))
    if (v === null || !/^\d+$/.test(v)) return 0
    return Number(v)
  } catch {
    return 0
  }
}

/** Grava a faixa dispensada; 0 apaga a chave. Falha do storage é ignorada. */
export function writeDismissed(localId: string, step: number): void {
  try {
    if (step <= 0) localStorage.removeItem(storageKey(localId))
    else localStorage.setItem(storageKey(localId), String(step))
  } catch {
    // Sem storage (modo privado, cota cheia): a faixa só não lembra o dispensado.
  }
}
