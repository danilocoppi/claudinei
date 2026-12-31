import { describe, expect, it } from 'vitest'
import { openDb } from '../src/db.js'
import { createCreditHistory, readCredits } from '../src/engine/codex/credits.js'
import { createCodexMetadataService } from '../src/engine/codex/codex-metadata.js'

describe('Créditos do Codex', () => {
  it('distingue saldo ausente, zero, ilimitado e bloqueio', () => {
    for (const balance of [null, ' ', 'NaN', undefined]) {
      expect(readCredits({ rateLimits: { credits: { balance } } })).toBeUndefined()
    }
    expect(readCredits({ rateLimitsByLimitId: { codex: { credits: { balance: '0' } } } })?.balance).toBe(0)
    expect(readCredits({ rateLimits: { credits: { unlimited: true, balance: '0' } } })).toMatchObject({ balance: null, unlimited: true })
    expect(readCredits({ rateLimits: { spendControlReached: true } })?.blocked).toBe(true)
  })

  it('separa contas, ignora recargas e só projeta após um dia', () => {
    const db = openDb(':memory:')
    const record = createCreditHistory(db)
    const hour = 3_600_000
    expect(record('a', 100, 0)).toBeUndefined()
    expect(record('b', 500, hour)).toBeUndefined()
    expect(record('a', 90, hour)).toEqual({ hours: 1, decrease: 10 })
    record('a', 110, 2 * hour)
    expect(record('a', 100, 24 * hour)?.daysLeft).toBeUndefined()
    for (let i = 1; i < 22 * 20; i++) record('a', 110, 2 * hour + i * 180000)
    expect(record('a', 100, 24 * hour)).toEqual({ hours: 24, decrease: 20, perDay: 20, daysLeft: 5 })
    expect(record('a', 0, 200 * hour)).toBeUndefined()
    db.close()
  })

  it('mantém saldo e cota semanal independentes e descarta dados indisponíveis', async () => {
    let online = true
    const service = createCodexMetadataService({ cacheMs: 0, read: async () => online ? {
      rateLimits: { rateLimits: { credits: { balance: '123.456' }, primary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1800000000 } } },
    } : {} })
    expect(await service.getLimits()).toMatchObject([{ group: 'weekly', percent: 0 }])
    expect(service.getCodexCredits()?.balance).toBe(123.456)
    online = false
    await service.refresh()
    expect(service.getCodexCredits()).toBeUndefined()
  })
})

it('uso coleta saldo e cota da mesma leitura mesmo esperando outro provedor', async () => {
  const { default: Fastify } = await import('fastify')
  const { registerUsageRoutes } = await import('../src/routes/usage.js')
  let value = 21
  const service = createCodexMetadataService({ cacheMs: 0, read: async () => ({
    accountHash: String(value),
    rateLimits: { rateLimits: { credits: { balance: value }, primary: { usedPercent: value, resetsAt: 1800000000 } } },
  }) })
  const app = Fastify()
  await registerUsageRoutes(app, { extraUsage: [service], usage: { getLimits: async () => {
    await service.refresh()
    value = 42
    await service.refresh()
    return []
  } } })
  const body = (await app.inject('/api/usage')).json()
  expect(body).toMatchObject({ limits: [{ percent: 42 }], codexCredits: { balance: 42 } })
  await app.close()
})

it('recusa dos limites mantém o aviso de cotas mesmo sem tokens', async () => {
  const { default: Fastify } = await import('fastify')
  const { registerUsageRoutes } = await import('../src/routes/usage.js')
  const service = createCodexMetadataService({read:async()=>({limitsFailed:true})})
  const app=Fastify()
  try {
    await registerUsageRoutes(app,{extraUsage:[service],usage:{getLimits:async()=>[]}})
    expect((await app.inject('/api/usage')).json()).toEqual({
      limits:[],tokens:{},active:['codex'],codexLimitsUnavailable:true,
    })
  } finally { await app.close() }
})
