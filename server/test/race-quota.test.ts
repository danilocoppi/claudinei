import { expect, it } from 'vitest'
import type { Race, RaceQuota } from '../../shared/race.js'
import { measureQuota } from '../src/race/quota.js'

const time = Date.now()
const limit = {
  kind: 'codex_codex_primary',
  provider: 'codex',
  label: null,
  group: 'session',
  percent: 23,
  severity: 'normal',
  resetsAt: new Date(time + 3600000).toISOString(),
  updatedAt: new Date(time - 500).toISOString(),
}
async function measured(patch: Partial<typeof limit>, accountHash = 'a', overlap = false) {
  const race = { lanes: [{ engine: 'codex', started: time, status: 'completed', tokens: 12 }] } as Race
  const q: RaceQuota = { engine: 'codex', session: {}, weekly: {}, overlap }
  let first = true
  const finish = await measureQuota(race, q, {
    async read() {
      if (first) {
        first = false
        return { accountHash: 'a', limits: [{ ...limit, kind: 'codex_specific_primary', percent: 99 }, limit] }
      }
      return { accountHash, limits: [{ ...limit, updatedAt: new Date().toISOString(), ...patch }] }
    },
  })
  await finish()
  return { q, share: race.lanes[0].quotaShare }
}
it('separa ausência, cache repetido, troca de conta e janela virada de variação zero', async () => {
  const { q, share } = await measured({})
  expect(q.session.delta).toBe(0)
  expect(share).toBe(1)
  expect(q.weekly).toMatchObject({ issue: 'missing' })
  expect((await measured({ updatedAt: limit.updatedAt })).q.session.issue).toBe('stale')
  expect((await measured({ percent: 5 })).q.session.issue).toBe('reset')
  expect((await measured({ resetsAt: new Date(time + 7200000).toISOString() })).q.session.issue).toBe('reset')
  expect((await measured({}, 'b')).q.session.issue).toBe('account')
  expect((await measured({ percent: 26 }, 'a', true)).share).toBeUndefined()
})
it('uma falha do provedor não interrompe o Race nem fabrica percentuais', async () => {
  const q: RaceQuota = { engine: 'codex', session: {}, weekly: {} }
  const finish = await measureQuota({ lanes: [{ engine: 'codex', started: time }] } as Race, q, {
    async read() {
      throw new Error('offline')
    },
  })
  await finish()
  expect(q.session.issue).toBe('missing')
  expect(q.session.delta).toBeUndefined()
})

it('consulta apenas os limites do Codex sem pedir catálogo nem configuração', async () => {
  const { readCodexMetadata } = await import('../src/engine/codex/codex-app-server.js')
  const { fileURLToPath } = await import('node:url')
  const snapshot = await readCodexMetadata({
    bin: process.execPath,
    args: [fileURLToPath(new URL('./fake-codex-app-server.mjs', import.meta.url))],
    limitsOnly: true,
  })
  expect(snapshot.rateLimits).toBeTruthy()
  expect(snapshot.models).toBeUndefined()
  expect(snapshot.configuredModel).toBeUndefined()
})
