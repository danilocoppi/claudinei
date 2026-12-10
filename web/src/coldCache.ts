/**
 * Aviso de cache frio: a conversa principal do Claude grava o cache com
 * validade de 1 h. Parada mais que isso, a primeira mensagem regrava o
 * contexto inteiro, ao dobro do preço de entrada. Com o contexto já na
 * primeira faixa do aviso de contexto, o Enviar pergunta antes de mandar.
 */
import type { SessionInfo } from './types'

/** Validade do cache das conversas principais do Claude. */
export const COLD_AFTER_MS = 60 * 60_000

/** Status em que a sessão está parada esperando o operador (o cache só esfria aí). */
const PARADA = new Set<SessionInfo['status']>(['idle', 'needs_attention'])

/**
 * Carimbo do servidor em epoch ms. O SQLite grava `datetime('now')` em UTC e
 * sem fuso ("2026-12-10 15:00:00"); lido cru, o navegador o tomaria como hora
 * local. Ilegível ou vazio: NaN.
 */
export function parseStamp(s: string): number {
  if (!s) return Number.NaN
  const sqlite = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)
  return Date.parse(sqlite ? `${s.replace(' ', 'T')}Z` : s)
}

/**
 * Última atividade conhecida: o fim do último turno, do servidor (sobrevive a
 * reinícios; abrir a conversa ou reviver não o movem, ao contrário do
 * `updatedAt`), ou a resposta ao aviso (`activeAt`, local), o mais recente.
 * NaN se não houver nenhum.
 */
export function lastActiveAt(session: SessionInfo): number {
  const banco = parseStamp(session.turnEndedAt ?? '')
  const local = session.activeAt ?? Number.NaN
  if (Number.isNaN(banco)) return local
  if (Number.isNaN(local)) return banco
  return Math.max(banco, local)
}

/** Contexto que o envio regravaria: a medição viva ou, sem ela (reinício), a última gravada no servidor. */
export function coldTokens(session: SessionInfo): number | undefined {
  return session.contextTokens ?? session.lastContextTokens ?? undefined
}

/**
 * Há quanto tempo (ms) a conversa está parada, se o próximo envio vai regravar
 * o cache: sessão Claude parada há mais de 60 min com `contextTokens` na
 * primeira faixa do aviso de contexto (a menor). Sem faixas, contexto
 * desconhecido ou carimbo ilegível: `null` (não avisa).
 */
export function coldCacheIdleMs(session: SessionInfo, steps: number[], now: number): number | null {
  if (session.engine !== 'claude' || !PARADA.has(session.status)) return null
  const primeira = Math.min(...steps.filter((s) => s > 0))
  const tokens = coldTokens(session)
  if (!Number.isFinite(primeira) || typeof tokens !== 'number' || !(tokens >= primeira)) return null
  const desde = lastActiveAt(session)
  if (Number.isNaN(desde)) return null
  const parado = now - desde
  return parado > COLD_AFTER_MS ? parado : null
}
