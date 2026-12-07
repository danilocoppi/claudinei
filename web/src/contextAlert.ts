/**
 * Regras do alerta de contexto: a conversa ficou cara de manter porque cada
 * chamada do agente relê o contexto inteiro. Os limites são em tokens absolutos
 * (globais, do servidor; 0 desliga o degrau). Só avisa — nada compacta sozinho.
 */
import type { ContextAlertLimits } from './types'

export type AlertLevel = 'none' | 'warn' | 'danger'

const RANK: Record<AlertLevel, number> = { none: 0, warn: 1, danger: 2 }

/** Degrau do contexto pelos limites em tokens; dado ausente ou inválido é `none`. */
export function tokenLevel(tokens: number | undefined, limits: ContextAlertLimits): AlertLevel {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens < 0) return 'none'
  if (limits.danger > 0 && tokens >= limits.danger) return 'danger'
  if (limits.warn > 0 && tokens >= limits.warn) return 'warn'
  return 'none'
}

/** Tom do medidor: o mais grave entre o % da janela (60/85) e os limites em tokens. */
export function meterTone(pct: number, tokens: number, limits: ContextAlertLimits): 'ok' | 'warn' | 'danger' {
  const byPct: AlertLevel = pct >= 85 ? 'danger' : pct >= 60 ? 'warn' : 'none'
  const byTokens = tokenLevel(tokens, limits)
  const worst = RANK[byTokens] > RANK[byPct] ? byTokens : byPct
  return worst === 'none' ? 'ok' : worst
}

/** Degrau a mostrar na faixa: o atual, se for mais grave que o já dispensado. */
export function bannerLevel(current: AlertLevel, dismissed: AlertLevel): AlertLevel {
  return RANK[current] > RANK[dismissed] ? current : 'none'
}

const storageKey = (localId: string) => `claudinei.ctxAlert.${localId}`

/** Degrau já dispensado nesta sessão; erro ou valor desconhecido contam como `none`. */
export function readDismissed(localId: string): AlertLevel {
  try {
    const v = localStorage.getItem(storageKey(localId))
    return v === 'warn' || v === 'danger' ? v : 'none'
  } catch {
    return 'none'
  }
}

/** Grava o degrau dispensado; `none` apaga a chave. Falha do storage é ignorada. */
export function writeDismissed(localId: string, level: AlertLevel): void {
  try {
    if (level === 'none') localStorage.removeItem(storageKey(localId))
    else localStorage.setItem(storageKey(localId), level)
  } catch {
    // Sem storage (modo privado, cota cheia): a faixa só não lembra o dispensado.
  }
}
