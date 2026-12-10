import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, within } from '@testing-library/react'
import { UsagePage } from '../components/UsagePage'
import { useStore } from '../store'

const T = (input: number, output: number, cacheRead: number, cacheWrite: number) =>
  ({ input, output, cacheRead, cacheWrite, reasoning: 0, spent: input + output + cacheWrite })
const C = (total: number, main: number, sub: number, cold: number) => ({ total, main, sub, cold })
const IDLE = { running: false, filesDone: 10, filesTotal: 10, lastPassAt: null, pluginBackfill: { done: 10, total: 10 }, claudeDetail: { done: 10, total: 10 } }

function report(over: Record<string, unknown> = {}) {
  return {
    period: '7d',
    totals: T(1000, 2000, 6000, 1000),
    cost: { ...C(7278, 1310, 5604, 364), byType: { read: 2900, write: 3130, output: 1240, input: 8 } },
    unpriced: { tokens: 0, models: [] },
    cachePct: 75,
    terminals: [
      { projectIds: [1], names: ['Alfa'], path: '/a/alfa', byEngine: { claude: T(1, 1, 1, 1) }, totals: T(1, 1, 1, 1), cost: C(1000, 600, 300, 100) },
      { projectIds: [2], names: ['Beta'], path: '/a/beta', byEngine: { claude: T(1, 1, 1, 1) }, totals: T(1, 1, 1, 1), cost: C(6278, 710, 5304, 264) },
    ],
    models: [{ model: 'claude-opus-5-5', engine: 'claude', totals: T(1, 1, 1, 1), cost: 7278 }],
    series: [{ bucket: '2026-12-09', spent: 1, cacheRead: 1, cost: 7278 }],
    oldestHour: '2026-01-01T00',
    index: IDLE,
    ...over,
  }
}
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })
let body: () => unknown
beforeEach(() => {
  body = () => report()
  vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => (String(u).startsWith('/api/usage/report') ? json(body()) : json({ limits: [] }))))
  useStore.setState({ view: 'dashboard', activeLocalId: undefined, sessions: {}, projects: [], engines: [] })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('UsagePage com custo', () => {
  it('custo em US$ com aviso de estimativa e a divisão em percentuais', async () => {
    render(<UsagePage />)
    const total = await screen.findByTestId('usage-total-cost')
    expect(total.textContent).toMatch(/7[.,]?278/)
    expect(screen.getByText(/estimativa pelo preço de API/)).toBeTruthy()
    const split = screen.getByTestId('usage-cost-split').textContent ?? ''
    expect(split).toContain('Subagentes 77%')
    expect(split).toContain('Regravação após pausa 5%')
    expect(split).toContain('Conversa principal 18%')
    const types = screen.getByTestId('usage-cost-types').textContent ?? ''
    expect(types).toContain('Leitura de cache 40%')
    expect(types).toContain('Gravação de cache 43%')
    expect(types).toContain('Saída 17%')
  })

  it('terminais ordenados pelo custo, com barra em três partes', async () => {
    render(<UsagePage />)
    await screen.findByTestId('usage-total-cost')
    const rows = screen.getAllByTestId('usage-term-row')
    expect(rows[0].textContent).toContain('Beta')
    const segs = within(rows[0]).getAllByTestId(/usage-seg-/)
    expect(segs.map((s) => s.getAttribute('data-testid'))).toEqual(['usage-seg-main', 'usage-seg-sub', 'usage-seg-cold'])
    expect(parseFloat((segs[1] as HTMLElement).style.width)).toBeGreaterThan(parseFloat((segs[0] as HTMLElement).style.width))
  })

  it('tokens sem preço, índice incompleto e nota dos 90 dias', async () => {
    body = () => report({
      unpriced: { tokens: 12_345, models: ['gpt-6'] },
      index: { ...IDLE, claudeDetail: { done: 4, total: 10 } },
      period: '90d',
    })
    render(<UsagePage />)
    expect((await screen.findByTestId('usage-unpriced')).textContent).toMatch(/12,3\smil/)
    expect(screen.getByTestId('usage-detail-progress').textContent).toContain('40%')
  })

  it('período vazio: nada de NaN', async () => {
    body = () => report({ cost: { ...C(0, 0, 0, 0), byType: { read: 0, write: 0, output: 0, input: 0 } }, terminals: [], models: [], series: [] })
    render(<UsagePage />)
    await screen.findByTestId('usage-total-cost')
    expect(document.body.textContent).not.toContain('NaN')
  })
})
