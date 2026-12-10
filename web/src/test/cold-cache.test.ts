import { describe, it, expect } from 'vitest'
import { COLD_AFTER_MS, coldCacheIdleMs, coldTokens, lastActiveAt, parseStamp } from '../coldCache'
import type { SessionInfo } from '../types'

const AGORA = Date.parse('2026-12-10T15:00:00Z')
const MIN = 60_000
/** Carimbo como o SQLite grava (`datetime('now')`: UTC, sem fuso). */
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
const STEPS = [200_000, 400_000, 600_000]

const sess = (o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId: 's1', projectId: 1, status: 'idle', engineSessionId: 'c', engine: 'claude',
  updatedAt: sql(AGORA - 2 * MIN), turnEndedAt: sql(AGORA - 90 * MIN), contextTokens: 250_000, ...o,
})

describe('parseStamp', () => {
  it('lê o carimbo do SQLite como UTC', () => {
    expect(parseStamp('2026-12-10 15:00:00')).toBe(AGORA)
  })
  it('lê ISO com fuso', () => {
    expect(parseStamp('2026-12-10T15:00:00.000Z')).toBe(AGORA)
  })
  it('vazio ou lixo: NaN', () => {
    expect(parseStamp('')).toBeNaN()
    expect(parseStamp('x')).toBeNaN()
  })
})

describe('lastActiveAt', () => {
  it('o relógio é o fim do último turno, não o updatedAt (abrir a conversa ou reviver o movem)', () => {
    expect(lastActiveAt(sess({ updatedAt: sql(AGORA) }))).toBe(AGORA - 90 * MIN)
  })
  it('o mais recente entre o fim do turno e o carimbo local', () => {
    expect(lastActiveAt(sess())).toBe(AGORA - 90 * MIN)
    expect(lastActiveAt(sess({ activeAt: AGORA - 10 * MIN }))).toBe(AGORA - 10 * MIN)
    expect(lastActiveAt(sess({ activeAt: AGORA - 200 * MIN }))).toBe(AGORA - 90 * MIN)
  })
  it('sem nenhum dos dois: NaN', () => {
    expect(lastActiveAt(sess({ turnEndedAt: null }))).toBeNaN()
    expect(lastActiveAt(sess({ turnEndedAt: undefined }))).toBeNaN()
  })
})

describe('coldCacheIdleMs', () => {
  it('Claude parado há mais de 60 min com contexto na primeira faixa: devolve o tempo parado', () => {
    expect(coldCacheIdleMs(sess(), STEPS, AGORA)).toBe(90 * MIN)
    expect(coldCacheIdleMs(sess({ status: 'needs_attention' }), STEPS, AGORA)).toBe(90 * MIN)
  })
  it('exatamente 60 min ainda não conta; um segundo a mais conta', () => {
    expect(coldCacheIdleMs(sess({ turnEndedAt: sql(AGORA - COLD_AFTER_MS) }), STEPS, AGORA)).toBeNull()
    expect(coldCacheIdleMs(sess({ turnEndedAt: sql(AGORA - COLD_AFTER_MS - 1000) }), STEPS, AGORA)).toBe(COLD_AFTER_MS + 1000)
  })
  it('carimbo local recente (status visto, ou já respondeu ao aviso) vence o banco', () => {
    expect(coldCacheIdleMs(sess({ activeAt: AGORA - 5 * MIN }), STEPS, AGORA)).toBeNull()
  })
  it('contexto abaixo da primeira faixa, desconhecido ou sem faixas: nunca', () => {
    expect(coldCacheIdleMs(sess({ contextTokens: 199_999 }), STEPS, AGORA)).toBeNull()
    expect(coldCacheIdleMs(sess({ contextTokens: undefined }), STEPS, AGORA)).toBeNull()
    expect(coldCacheIdleMs(sess(), [], AGORA)).toBeNull()
  })
  it('a primeira faixa é a menor, qualquer que seja a ordem', () => {
    expect(coldCacheIdleMs(sess({ contextTokens: 300_000 }), [400_000, 300_000], AGORA)).toBe(90 * MIN)
  })
  it('só Claude', () => {
    expect(coldCacheIdleMs(sess({ engine: 'codex' }), STEPS, AGORA)).toBeNull()
  })
  it('só sessão parada (trabalhando, o cache está quente; morta ou no terminal, o campo não envia)', () => {
    for (const status of ['working', 'starting', 'dead', 'stopped', 'in_terminal'] as const) {
      expect(coldCacheIdleMs(sess({ status }), STEPS, AGORA), status).toBeNull()
    }
  })
  it('carimbo ilegível: não avisa', () => {
    expect(coldCacheIdleMs(sess({ turnEndedAt: 'x' }), STEPS, AGORA)).toBeNull()
  })
  it('depois do reinício (sem medição viva), vale o último contexto gravado no servidor', () => {
    const revivida = sess({ contextTokens: undefined, lastContextTokens: 300_000, updatedAt: sql(AGORA) })
    expect(coldCacheIdleMs(revivida, STEPS, AGORA)).toBe(90 * MIN)
    expect(coldTokens(revivida)).toBe(300_000)
    expect(coldCacheIdleMs(sess({ contextTokens: undefined, lastContextTokens: null }), STEPS, AGORA)).toBeNull()
  })
  it('a medição viva vence a gravada', () => {
    expect(coldTokens(sess({ contextTokens: 150_000, lastContextTokens: 300_000 }))).toBe(150_000)
    expect(coldCacheIdleMs(sess({ contextTokens: 150_000, lastContextTokens: 300_000 }), STEPS, AGORA)).toBeNull()
  })
})
