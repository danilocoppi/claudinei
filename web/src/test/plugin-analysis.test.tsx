import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react'
import { Sidebar } from '../components/Sidebar'
import { PluginAnalysisDialog } from '../components/PluginAnalysisDialog'
import { useStore } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import type { EngineMeta, PluginAnalysis, PluginInfo, Project } from '../types'

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [],
}
const PROJECT: Project = { id: 1, name: 'Alpha', path: '/home/u/alpha', color: '#fff', icon: '🅰️' }

const info = (id: string, o: Partial<PluginInfo> = {}): PluginInfo => ({
  id, name: id.split('@')[0], marketplace: id.split('@')[1], builtin: false, enabledInProject: true, description: '',
  skills: [{ name: 's', description: '' }, { name: 't', description: '' }], agents: [], commands: [], mcpServers: [], hooks: [], missing: false, ...o,
})
const ANALYSIS: PluginAnalysis = {
  analyzedAt: '2026-12-03T15:00:00.000Z', projectSessions: 9, backfill: { done: 10, total: 10 },
  items: [
    { plugin: info('design-skills@d'), usage: null, rule: 'disable' },
    { plugin: info('superpowers@o'), usage: { userUses: 1, modelUses: 6, modelSessions: 4, lastAt: '2026-12-02T10:00:00.000Z' }, rule: 'keep' },
    { plugin: info('cc-plugin-you-should-know@builtin', { builtin: true, skills: [] }), usage: null, rule: 'protected' },
  ],
}

type Handler = (url: string, init?: RequestInit) => unknown
let calls: Array<{ url: string; method: string; body?: unknown }>
const stub = (h: Handler) => vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => {
  const url = String(u)
  const method = init?.method ?? 'GET'
  calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
  const out = h(url, init)
  if (out instanceof Response) return out
  return new Response(JSON.stringify(out ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } })
})
const json = (b: unknown, status: number) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  calls = []
  useStore.setState({
    projects: [PROJECT], groups: [], sectors: [], schedules: [], sessions: {}, chat: {}, unread: {}, streaming: {}, historyLoadedFor: {},
    view: 'dashboard', engines: [CLAUDE], appearance: DEFAULT_APPEARANCE,
    me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const openMenu = async () => {
  render(<Sidebar />)
  const card = await screen.findByTestId('term-card')
  fireEvent.click(within(card).getByTitle('Opções'))
  return within(document.querySelector('.sess-pop') as HTMLElement)
}

describe('item no ⋯ do terminal', () => {
  it('sem análise: "nunca analisado"', async () => {
    stub((url) => (url.includes('plugin-analysis') ? { analysis: null, backfill: { done: 0, total: 0 } } : {}))
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByTestId('menu-plugins').textContent).toContain('nunca analisado'))
  })
  it('com análise: "última em 03/12"', async () => {
    stub((url) => (url.includes('plugin-analysis') ? { analysis: ANALYSIS, backfill: ANALYSIS.backfill } : {}))
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByTestId('menu-plugins').textContent).toContain('última em 03/12'))
  })
  it('terminal sem Claude não tem o item', async () => {
    useStore.setState({ projects: [{ ...PROJECT, engines: ['codex'] }] })
    stub(() => ({}))
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/copiar caminho/i)).toBeTruthy())
    expect(pop.queryByTestId('menu-plugins')).toBeNull()
  })
})

describe('PluginAnalysisDialog', () => {
  it('sem análise mostra Analisar; ao clicar lista os plugins com uso e regra', async () => {
    stub((url, init) => (init?.method === 'POST' ? ANALYSIS : { analysis: null, backfill: { done: 10, total: 10 } }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    fireEvent.click(await screen.findByTestId('plugins-analyze'))
    const rows = await screen.findAllByTestId('plugin-row')
    expect(rows).toHaveLength(3)
    expect(rows[0].textContent).toContain('design-skills')
    expect(rows[0].textContent).toContain('2 skills')
    expect(rows[0].textContent).toContain('nunca usado aqui')
    expect(rows[0].textContent).toContain('desligar?')
    expect(rows[1].textContent).toContain('usado 7 vezes')
    expect(rows[1].textContent).toContain('manter')
    expect(rows[2].textContent).toContain('protegido')
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/projects/1/plugin-analysis'))).toBe(true)
  })

  it('interruptores começam pela sugestão; o protegido fica travado ligado', async () => {
    stub(() => ({ analysis: ANALYSIS, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const toggles = (await screen.findAllByTestId('plugin-toggle')) as HTMLInputElement[]
    expect(toggles.map((t) => t.checked)).toEqual([false, true, true])
    expect(toggles[2].disabled).toBe(true)
  })

  it('índice incompleto mostra o aviso com a porcentagem', async () => {
    stub(() => ({ analysis: { ...ANALYSIS, backfill: { done: 3, total: 10 } }, backfill: { done: 3, total: 10 } }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    expect((await screen.findByTestId('plugins-pending')).textContent).toContain('30%')
  })

  it('opinião do agente mostra veredito, motivo e tokens; e reposiciona os interruptores', async () => {
    const withAgent: PluginAnalysis = {
      ...ANALYSIS, agentAskedAt: '2026-12-03T15:01:00.000Z', agentTokens: 5281,
      items: ANALYSIS.items.map((i) => i.rule === 'protected' ? i : { ...i, agent: { verdict: 'keep' as const, reason: `fica ${i.plugin.name}` } }),
    }
    stub((url, init) => (init?.method === 'POST' && url.endsWith('/agent') ? withAgent : { analysis: ANALYSIS, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    fireEvent.click(await screen.findByTestId('plugins-agent'))
    await vi.waitFor(() => expect(screen.getByTestId('plugins-tokens').textContent).toContain('5281'))
    expect(screen.getAllByTestId('plugin-row')[0].textContent).toContain('fica design-skills')
    expect((screen.getAllByTestId('plugin-toggle') as HTMLInputElement[]).map((t) => t.checked)).toEqual([true, true, true])
    expect(calls.find((c) => c.url.endsWith('/agent'))?.body).toEqual({ lang: 'pt-BR' })
  })

  it('erro do agente aparece', async () => {
    stub((url, init) => (init?.method === 'POST' && url.endsWith('/agent')
      ? json({ error: 'o agente não respondeu a tempo', code: 'agent_failed' }, 502)
      : { analysis: ANALYSIS, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    fireEvent.click(await screen.findByTestId('plugins-agent'))
    expect((await screen.findByTestId('plugins-error')).textContent).toBeTruthy()
  })

  it('Aplicar manda os desligados e avisa que vale na próxima conversa; mostra o aviso do gitignore', async () => {
    stub((url, init) => (init?.method === 'POST' && url.endsWith('/apply')
      ? { ...ANALYSIS, appliedAt: '2026-12-03T15:02:00.000Z', applied: ['design-skills@d'], gitignoreWarning: true }
      : { analysis: ANALYSIS, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    fireEvent.click(await screen.findByTestId('plugins-apply'))
    await vi.waitFor(() => expect(screen.getByTestId('plugins-applied').textContent).toContain('próxima conversa'))
    expect(calls.find((c) => c.url.endsWith('/apply'))?.body).toEqual({ disabled: ['design-skills@d'], enabled: [] })
    expect(screen.getByTestId('plugins-gitignore')).toBeTruthy()
  })

  it('depois de Aplicar os interruptores mostram o que foi gravado e o estado aparece no texto', async () => {
    stub((url, init) => (init?.method === 'POST' && url.endsWith('/apply')
      ? { ...ANALYSIS, appliedAt: '2026-12-03T15:02:00.000Z', applied: ['superpowers@o'] }
      : { analysis: ANALYSIS, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const toggles = (await screen.findAllByTestId('plugin-toggle')) as HTMLInputElement[]
    fireEvent.click(toggles[0]) // liga o design-skills (a regra sugeria desligar)
    fireEvent.click(toggles[1]) // desliga o superpowers (a regra sugeria manter)
    fireEvent.click(screen.getByTestId('plugins-apply'))
    await vi.waitFor(() => expect(screen.getByTestId('plugins-applied')).toBeTruthy())
    expect((screen.getAllByTestId('plugin-toggle') as HTMLInputElement[]).map((t) => t.checked)).toEqual([true, false, true])
    expect(screen.getAllByTestId('plugin-row')[1].textContent).toContain('desligado neste projeto')
    expect(screen.getAllByTestId('plugin-row')[0].textContent).not.toContain('desligado neste projeto')
  })

  it('ao reabrir, uma análise já aplicada parte do que foi gravado', async () => {
    stub(() => ({ analysis: { ...ANALYSIS, appliedAt: '2026-12-03T15:02:00.000Z', applied: ['superpowers@o'] }, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const toggles = (await screen.findAllByTestId('plugin-toggle')) as HTMLInputElement[]
    expect(toggles.map((t) => t.checked)).toEqual([true, false, true])
  })

  it('sem aplicar, plugin já desligado no projeto mostra o estado', async () => {
    const a = { ...ANALYSIS, items: ANALYSIS.items.map((i, k) => (k === 1 ? { ...i, plugin: { ...i.plugin, enabledInProject: false } } : i)) }
    stub(() => ({ analysis: a, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    await screen.findAllByTestId('plugin-row')
    expect(screen.getAllByTestId('plugin-row')[1].textContent).toContain('desligado neste projeto')
  })
})

describe('PluginAnalysisDialog — desligados no global', () => {
  const OFF = { plugin: info('figma@m', { enabledGlobally: false, enabledInProject: false }), usage: null, rule: 'globally_off' as const }
  const WITH_OFF: PluginAnalysis = { ...ANALYSIS, items: [...ANALYSIS.items, OFF] }

  it('aparece com o rótulo próprio, sem uso, e o interruptor "ligar neste projeto" começa desligado', async () => {
    stub(() => ({ analysis: WITH_OFF, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const rows = await screen.findAllByTestId('plugin-row')
    expect(rows[3].textContent).toContain('figma')
    expect(rows[3].textContent).toContain('desligado no global')
    expect(rows[3].textContent).not.toContain('nunca usado aqui')
    expect(rows[3].textContent).not.toContain('desligado neste projeto')
    const toggle = screen.getAllByTestId('plugin-toggle')[3] as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(toggle.disabled).toBe(false)
    expect(toggle.closest('label')?.getAttribute('title')).toBe('Ligar neste projeto')
  })

  it('Aplicar manda os ligados neste projeto em `enabled`', async () => {
    stub((url, init) => (init?.method === 'POST' && url.endsWith('/apply')
      ? { ...WITH_OFF, appliedAt: '2026-12-03T15:02:00.000Z', applied: ['design-skills@d'], appliedEnabled: ['figma@m'] }
      : { analysis: WITH_OFF, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const toggles = (await screen.findAllByTestId('plugin-toggle')) as HTMLInputElement[]
    fireEvent.click(toggles[3])
    fireEvent.click(screen.getByTestId('plugins-apply'))
    await vi.waitFor(() => expect(screen.getByTestId('plugins-applied')).toBeTruthy())
    expect(calls.find((c) => c.url.endsWith('/apply'))?.body).toEqual({ disabled: ['design-skills@d'], enabled: ['figma@m'] })
    // Depois de aplicar, o interruptor mostra o que foi gravado; o texto diz que está ligado aqui.
    expect((screen.getAllByTestId('plugin-toggle')[3] as HTMLInputElement).checked).toBe(true)
    expect(screen.getAllByTestId('plugin-row')[3].textContent).toContain('ligado neste projeto')
  })

  it('ao reabrir, parte do que foi gravado', async () => {
    stub(() => ({ analysis: { ...WITH_OFF, appliedAt: '2026-12-03T15:02:00.000Z', applied: [], appliedEnabled: ['figma@m'] }, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const toggles = (await screen.findAllByTestId('plugin-toggle')) as HTMLInputElement[]
    expect(toggles[3].checked).toBe(true)
  })

  it('a opinião do agente diz "ligar" só no texto: o interruptor parte do estado atual', async () => {
    const withAgent: PluginAnalysis = {
      ...WITH_OFF, agentAskedAt: '2026-12-03T15:01:00.000Z', agentTokens: 100,
      items: WITH_OFF.items.map((i) => i.rule === 'globally_off' ? { ...i, agent: { verdict: 'keep' as const, reason: 'o projeto tem telas' } } : i),
    }
    stub(() => ({ analysis: withAgent, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const rows = await screen.findAllByTestId('plugin-row')
    expect(rows[3].textContent).toContain('Agente: ligar — o projeto tem telas')
    // Aplicar para desligar os ligados no global não pode ligar este sem a pessoa marcar.
    expect((screen.getAllByTestId('plugin-toggle')[3] as HTMLInputElement).checked).toBe(false)
  })

  it('com a opinião do agente, Aplicar sem tocar no desligado no global não o liga', async () => {
    const withAgent: PluginAnalysis = {
      ...WITH_OFF, agentAskedAt: '2026-12-03T15:01:00.000Z', agentTokens: 100,
      items: WITH_OFF.items.map((i) => i.rule === 'protected' ? i : { ...i, agent: { verdict: i.rule === 'disable' ? 'disable' as const : 'keep' as const, reason: 'r' } }),
    }
    stub((url, init) => (init?.method === 'POST' && url.endsWith('/apply')
      ? { ...withAgent, appliedAt: '2026-12-03T15:02:00.000Z', applied: ['design-skills@d'], appliedEnabled: [] }
      : { analysis: withAgent, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    await screen.findAllByTestId('plugin-toggle')
    fireEvent.click(screen.getByTestId('plugins-apply'))
    await vi.waitFor(() => expect(screen.getByTestId('plugins-applied')).toBeTruthy())
    expect(calls.find((c) => c.url.endsWith('/apply'))?.body).toEqual({ disabled: ['design-skills@d'], enabled: [] })
  })

  it('já ligado no projeto (settings do projeto) começa ligado, mesmo com o agente dizendo deixar desligado', async () => {
    const on = { ...OFF, plugin: { ...OFF.plugin, enabledInProject: true }, agent: { verdict: 'disable' as const, reason: 'não precisa' } }
    stub(() => ({ analysis: { ...WITH_OFF, agentAskedAt: '2026-12-03T15:01:00.000Z', items: [...ANALYSIS.items, on] }, backfill: ANALYSIS.backfill }))
    render(<PluginAnalysisDialog project={PROJECT} onClose={() => {}} />)
    const rows = await screen.findAllByTestId('plugin-row')
    expect(rows[3].textContent).toContain('Agente: deixar desligado — não precisa')
    expect((screen.getAllByTestId('plugin-toggle')[3] as HTMLInputElement).checked).toBe(true)
  })
})
