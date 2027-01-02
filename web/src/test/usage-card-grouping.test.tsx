import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, waitFor, fireEvent } from '@testing-library/react'

const IN_4H = new Date(Date.now() + 4 * 3_600_000).toISOString()

const LIMITS = [
  { kind: 'session', group: 'session', label: null, percent: 19, severity: 'normal', resetsAt: IN_4H },
  { kind: 'kimi_weekly', group: 'weekly', label: null, percent: 4, severity: 'normal', resetsAt: IN_4H, provider: 'kimi' },
  { kind: 'kimi_5h', group: 'session', label: null, percent: 4, severity: 'normal', resetsAt: IN_4H, provider: 'kimi' },
]
const TOKENS = {
  codex: { total: { input: 10, output: 2, reasoning: 0, total: 12 }, today: { input: 0, output: 0, reasoning: 0, total: 0 } },
  kimi: { total: { input: 5, output: 1, reasoning: 0, total: 6 }, today: { input: 0, output: 0, reasoning: 0, total: 0 } },
}

vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  fetchUsage: vi.fn(async () => ({ limits: LIMITS, tokens: TOKENS })),
}))

import { UsageCard } from '../components/UsageCard'
import { useStore } from '../store'

beforeEach(() => {
  localStorage.setItem('claudinei.usageAdvanced', '1')
  useStore.setState({
    engines: [
      { id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: [], permissions: [], slashSource: 'protocol', slashCommands: [] },
      { id: 'codex', label: 'Codex', icon: 'openai', models: [''], efforts: [], permissions: [], slashSource: 'curated', slashCommands: [] },
      { id: 'kimi', label: 'Kimi Code', icon: '🌙', models: [''], efforts: [], permissions: [], slashSource: 'none', slashCommands: [] },
    ],
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear() })

/**
 * As barras de plano do Kimi ficavam na lista de PLANS, junto das do Claude,
 * enquanto os tokens do Kimi apareciam num bloco próprio lá embaixo — a mesma
 * engine em dois lugares distantes.
 */
describe('UsageCard — barras agrupadas por engine', () => {
  it('exibe saldo, projeção e aviso configurável sem inventar barra de 5h', async () => {
    const { fetchUsage } = await import('../api')
    vi.mocked(fetchUsage).mockResolvedValueOnce({
      limits: [], codexCredits: { balance: 100.5, unlimited: false, blocked: false,
        history: { hours: 24, decrease: 10, perDay: 10, daysLeft: 10.05 } },
    })
    render(<UsageCard />)
    expect(await screen.findByText('100,5')).toBeTruthy()
    expect(screen.getByText(/5h não informada/)).toBeTruthy()
    expect(screen.getByText(/10,05 dias restantes/)).toBeTruthy()
    expect(document.querySelector('.usage-bar')).toBeNull()
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '101' } })
    expect(screen.getByText('Saldo baixo')).toBeTruthy()
    expect(localStorage.getItem('claudinei.codexLowBalance')).toBe('101')
  })
  const codexLimits = [
    { kind: 'codex_codex_primary', group: 'session', provider: 'codex', label: null, percent: 19, resetsAt: IN_4H, windowMinutes: 300 },
    { kind: 'codex_codex_secondary', group: 'weekly', provider: 'codex', label: null, percent: 3, resetsAt: IN_4H, windowMinutes: 10080 },
  ]
  it('Codex mostra limites de 5h/semanal e tokens no mesmo bloco', async () => {
    const { fetchUsage } = await import('../api')
    vi.mocked(fetchUsage).mockResolvedValueOnce({ limits: codexLimits.map((l) => ({ ...l, severity: 'normal' })), tokens: TOKENS as any })
    render(<UsageCard />)
    await waitFor(() => expect(screen.getByText('5h')).toBeTruthy())
    const block = screen.getByText('Codex').closest('.usage-engine')!
    expect(block.querySelectorAll('.usage-bar')).toHaveLength(2)
    expect(block.querySelector('.usage-tokens')).toBeTruthy()
    expect(block.textContent).toContain('19%')
    expect(block.textContent).toContain('semanal')
  })
  it('o total de tokens só aparece com os detalhes do cartão abertos', async () => {
    const { fetchUsage } = await import('../api')
    vi.mocked(fetchUsage).mockResolvedValueOnce({ limits: codexLimits.map((l) => ({ ...l, severity: 'normal' })), tokens: TOKENS as any, codexCredits: { balance: 9703.09, unlimited: false, blocked: false } })
    localStorage.setItem('claudinei.usageAdvanced', '0')
    render(<UsageCard />)
    const block = (await screen.findByText('Codex')).closest('.usage-engine')!
    expect(block.querySelectorAll('.usage-bar')).toHaveLength(1)
    expect(block.textContent).toContain('9.703,09')
    expect(document.querySelector('.usage-tokens')).toBeNull()
    fireEvent.click(screen.getByLabelText('Avançado'))
    expect(block.querySelector('.usage-tokens')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Avançado'))
    expect(document.querySelector('.usage-tokens')).toBeNull()
  })
  it('modo simples sem Claude não duplica a barra do Codex', async () => {
    const { fetchUsage } = await import('../api')
    vi.mocked(fetchUsage).mockResolvedValueOnce({ limits: codexLimits.map((l) => ({ ...l, severity: 'normal' })), tokens: {} })
    localStorage.removeItem('claudinei.usageAdvanced')
    render(<UsageCard />)
    await waitFor(() => expect(screen.getByText('19%')).toBeTruthy())
    expect(document.querySelectorAll('.usage-bar')).toHaveLength(1)
  })
  const blocoDoKimi = () =>
    [...document.querySelectorAll('.usage-engine')].find((el) => el.textContent?.includes('Kimi Code'))

  it('as barras do Kimi ficam dentro do bloco do Kimi', async () => {
    render(<UsageCard />)
    await waitFor(() => expect(blocoDoKimi()).toBeTruthy())
    const bloco = blocoDoKimi()!
    expect(bloco.textContent).toMatch(/semanal|weekly/i)
    expect(bloco.querySelectorAll('.usage-bar').length).toBe(2)
  })

  it('as barras do Claude NÃO entram no bloco de outra engine', async () => {
    render(<UsageCard />)
    await waitFor(() => expect(blocoDoKimi()).toBeTruthy())
    expect(blocoDoKimi()!.textContent).not.toMatch(/Sessão atual/i)
    expect(screen.getByText('Sessão atual')).toBeTruthy()
  })

  it('engine com barras mas ainda sem tokens continua aparecendo', async () => {
    const { fetchUsage } = await import('../api')
    ;(fetchUsage as unknown as { mockResolvedValue: (v: unknown) => void })
      .mockResolvedValue({ limits: LIMITS, tokens: { codex: TOKENS.codex } })
    render(<UsageCard />)
    await waitFor(() => expect(blocoDoKimi()).toBeTruthy())
    expect(blocoDoKimi()!.querySelectorAll('.usage-bar').length).toBe(2)
  })

  it('o Codex (só tokens) segue com seu bloco', async () => {
    render(<UsageCard />)
    await waitFor(() => expect(screen.getByText('Codex')).toBeTruthy())
  })
})

it.each([true,false])('explica a ausência da consulta sem dados antigos, página=%s',async page=>{
  const {fetchUsage}=await import('../api')
  vi.mocked(fetchUsage).mockResolvedValueOnce({limits:[],active:['codex'],codexLimitsUnavailable:true,tokens:{}})
  render(<UsageCard page={page}/>)
  expect(await screen.findByText(/Não foi possível consultar os limites desta conta/)).toBeTruthy()
  expect(document.querySelector('.usage-bar')).toBeNull()
})
