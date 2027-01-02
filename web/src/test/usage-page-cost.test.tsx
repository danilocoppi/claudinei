import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, cleanup, screen, within } from '@testing-library/react'
import { UsagePage } from '../components/UsagePage'
import { useBudgetNotices } from '../components/BudgetNotices'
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

describe('UsagePage: o que pede atenção', () => {
  const full = { rateIds: [], knownUsd: 1000, estimatedUsd: 0, knownTokens: 4, estimatedTokens: 0, zeroTokens: 0, unpricedTokens: 0, incompleteCounters: false, partial: false, coverage: 1 }
  const pricing = { ...full, revision: 'r', rates: [], parts: [], grossReadUsd: 1, writeUsd: 1, netUsd: null, hypothesis: 'all-input-fresh-same-output' }
  const Sync = () => { useBudgetNotices(true); return null }

  it('limite atingido aparece no alto, com o período por extenso, e leva ao orçamento', async () => {
    const finance = { zone: 'UTC', days: 3, coverage: 1, alerts: [], compare: [], plans: [], forecast: null, budgets: [
      { kind: 'budget', id: 'b', name: 'Teto', limit: 100, unit: 'USD', period: 'week', cycle: '2026-12-28', zone: 'UTC', value: 120, block: true, held: true, partial: false },
      { kind: 'budget', id: 'c', name: 'Folga', limit: 100, unit: 'USD', period: 'month', cycle: '2027-01', zone: 'UTC', value: 85, block: false, held: false, partial: false }] }
    useStore.setState({ authStatus: 'ready', me: { setupRequired: false, id: 1, username: 'u', isAdmin: true } } as never)
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => json(String(u).startsWith('/api/usage/report') ? report({ pricing })
      : String(u).endsWith('/alerts') ? [{ id: 'b', name: 'Teto', cycle: '2026-12-28', level: 100, decision: true }] : String(u).startsWith('/api/usage/finance') ? finance : { limits: [] })))
    render(<><Sync /><UsagePage /></>)
    const alert = (await screen.findByText('Teto atingiu 100% do limite')).closest('.sx-state')!
    expect(alert.textContent).toContain('Semana de 28/12/2026')
    fireEvent.click(await within(alert as HTMLElement).findByText('Ver orçamento'))
    expect(document.activeElement?.closest('details')?.className).toContain('finance')
    const cards = (await screen.findByText(/Folga ·/)).closest('.finance-budgets')!.querySelectorAll('section')
    expect([...cards].map((c) => [c.querySelector('progress')!.dataset.level, /Restam/.test(c.textContent!)])).toEqual([['err', false], ['warn', true]])
    expect(cards[1].textContent).toMatch(/janeiro de 2027.*85\s?%.*Restam US\$\s*15,00/)
  })

  it('a falha oferece tentar de novo, e o novo relatório tira o aviso', async () => {
    let down = true
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => String(u).startsWith('/api/usage/report') ? down ? new Response('{"error":"fora do ar"}', { status: 503 }) : json(report()) : json({ limits: [] })))
    render(<UsagePage />)
    const box = await screen.findByRole('alert')
    down = false
    fireEvent.click(within(box).getByText('Tentar de novo'))
    await screen.findByTestId('usage-total-cost')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a explicação da cobertura só entra na linha quando há o que explicar', async () => {
    const base = report().terminals
    body = () => report({ pricing, terminals: [{ ...base[0], coverage: full }, { ...base[1], coverage: { ...full, unpricedTokens: 2, coverage: .5 } }] })
    render(<UsagePage />)
    await screen.findByTestId('usage-total-cost')
    const [beta, alfa] = screen.getAllByTestId('usage-term-row')
    expect(alfa.textContent).not.toMatch(/Cobertura/)
    expect(beta.textContent).toMatch(/Cobertura 50%/)
  })
})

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

  it('com custo, a nota de retenção diz que as conversas apagadas não entram', async () => {
    body = () => report({ period: '90d' })
    render(<UsagePage />)
    expect((await screen.findByTestId('usage-deleted-note')).textContent).toContain('Conversas que o Claude Code já apagou não entram')
    expect(document.body.textContent).not.toContain('os números mais antigos são os que o Claudinei já tinha indexado')
  })

  it('modelos e terminais sem preço aparecem marcados; barras dos modelos medidas pelo custo', async () => {
    body = () => report({
      terminals: [
        { projectIds: [1], names: ['Alfa'], path: '/a/alfa', byEngine: { claude: T(1, 1, 1, 1) }, totals: T(1, 1, 1, 1), cost: C(100, 100, 0, 0) },
        { projectIds: [2], names: ['Só Codex'], path: '/a/codex', byEngine: { codex: T(500, 500, 0, 0) }, totals: T(500, 500, 0, 0), cost: C(0, 0, 0, 0) },
      ],
      models: [
        { model: 'claude-opus-5-5', engine: 'claude', totals: T(10, 10, 0, 0), cost: 100 },
        { model: 'claude-haiku-5-5', engine: 'claude', totals: T(9000, 9000, 0, 0), cost: 10 },
        { model: 'gpt-6', engine: 'codex', totals: T(500, 500, 0, 0), cost: null },
      ],
    })
    render(<UsagePage />)
    await screen.findByTestId('usage-total-cost')
    const modelRows = screen.getAllByTestId('usage-model-row')
    expect(modelRows[2].textContent).toContain('sem preço')
    expect(modelRows[0].textContent).not.toContain('sem preço')
    const width = (row: HTMLElement) => parseFloat((row.querySelector('.usage-page__seg') as HTMLElement).style.width)
    expect(width(modelRows[0])).toBe(100)
    expect(width(modelRows[1])).toBe(10)
    const codexRow = screen.getAllByTestId('usage-term-row').find((r) => r.textContent?.includes('Só Codex'))!
    expect(codexRow.textContent).toContain('sem preço')
  })

  it('legenda das três partes com cores próprias, diferentes das dos motores', async () => {
    render(<UsagePage />)
    const legend = await screen.findByTestId('usage-cost-legend')
    const swatches = within(legend).getAllByTestId(/usage-legend-/)
    expect(swatches).toHaveLength(3)
    const colors = swatches.map((s) => (s.querySelector('.usage-page__swatch') as HTMLElement).style.background)
    expect(new Set(colors).size).toBe(3)
    for (const c of colors) expect(['var(--accent)', 'var(--engine-teal)']).not.toContain(c)
  })
})


it('não apresenta o consumo inteiro sem tarifa como custo zero nem atribui a ausência a um provedor', async () => {
  body = () => report({ cost: { ...C(0, 0, 0, 0), byType: { read: 0, write: 0, output: 0, input: 0 } },
    pricing: { coverage: 0, partial: true, parts: [] }, unpriced: { tokens: 1300, models: ['x'] } })
  render(<UsagePage />)
  expect((await screen.findByTestId('usage-total-cost')).textContent).toMatch(/sem preço/i)
  expect(screen.getByTestId('usage-unpriced').textContent).not.toContain('Codex')
  expect(screen.queryByTestId('usage-cost-types')).toBeNull()
})

it('informa a estimativa por validade desconhecida e preserva históricos já indexados', async () => {
  body = () => report({ period: '90d', pricing: { coverage: 1, estimatedTokens: 100, estimatedUsd: 2, parts: [{ reason: 'assumed5m' }] } })
  render(<UsagePage />)
  expect((await screen.findByTestId('usage-deleted-note')).textContent).toMatch(/já indexad/)
  expect(screen.getByTestId('usage-price-coverage').textContent).toMatch(/5 min/)
})

it('separa a conta, a vigência, o preço zero e a parcela sem preço do Codex', async () => {
  body = () => report({ pricing: { coverage: .5, knownUsd:2, estimatedUsd:1, estimatedTokens:50, knownTokens:50,
    zeroTokens:30, unpricedTokens:100, grossReadUsd:.9, writeUsd:1, netUsd:null, rates:[{provider:'openai',model:'sol',revision:'r',prices:{input:1},id:1,
      effectiveFrom:'2026-12-30T00:00:00Z',consultedOn:'2026-11-28',source:'https://example.test'}], parts:[
      { engine:'codex', model:'sol', category:'input', tokens:100, usd:null, status:'unpriced', reason:'notEffective' },
      { engine:'codex', model:'sol', category:'input', tokens:50, usd:1, status:'estimated', reason:'contextUnknown' },
      { engine:'claude', model:'opus', category:'output', tokens:20, usd:2, status:'known' },
      { engine:'claude', model:'opus', category:'input', tokens:30, usd:0, status:'known' },
    ] } })
  render(<UsagePage />)
  const details = await screen.findByTestId('usage-pricing')
  expect(details.textContent).toMatch(/Codex.*ainda não val/i)
  expect(details.textContent).toContain('30/12/2026')
  expect(details.textContent).toContain('28/11/2026')
  expect(details.textContent).not.toMatch(/2026-\d\d-/)
  expect(details.textContent).toMatch(/30 tokens.*zero/i)
  expect(details.textContent).toMatch(/tamanho.*pedido/i)
  expect(details.textContent).toMatch(/0,90/)
  expect(details.textContent).not.toMatch(/diferença líquida/i)
})

it('mostra a conta uma vez, distingue leitura velha de janela vencida e separa saldo', async () => {
  const stamp = (minutes: number) => new Date(Date.now()+minutes*60000).toISOString()
  const limit = {provider:'codex',kind:'session',group:'session',windowMinutes:300,percent:36,resetsAt:stamp(45),updatedAt:stamp(-40)}
  vi.stubGlobal('fetch',vi.fn(async u => String(u) === '/api/usage' ? json({limits:[limit,limit,
    {...limit,kind:'weekly',group:'weekly',windowMinutes:10080,resetsAt:stamp(-10),percent:99}],
    codexCredits:{balance:17}}) : json(report())))
  render(<UsagePage />)
  const account = await screen.findByTestId('usage-account')
  expect(account.textContent?.match(/36%/g)).toHaveLength(1)
  expect(account.textContent).toMatch(/40 min/)
  expect(account.textContent).toMatch(/vencida/i)
  expect(account.textContent).toMatch(/saldo.*17/i)
})

it('não consulta nem revela tarifas sem acesso', async () => {
  useStore.setState({ me: { id:83, isAdmin:false, setupRequired:false } })
  try {
    render(<UsagePage />)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(fetch).not.toHaveBeenCalled()
  } finally { cleanup(); useStore.setState({me:null}) }
})

it('exige confirmação do passado e invalida a prévia ao editar um preço', async () => {
  const { fireEvent } = await import('@testing-library/react')
  const rate = { provider:'openai', model:'sol', revision:'old', id:'5', prices:{input:4}, effectiveFrom:'2026-01-01T00:00:00Z',
    source:'https://example.test/prices', consultedOn:'2026-01-01' }
  const data = { revision:'base', rates:[rate] }
  const spy = vi.fn(async (url: string) => {
    if (url.endsWith('/preview')) return json({token:'ticket',past:true,before:{knownUsd:4,knownTokens:1e6},after:{knownUsd:0,knownTokens:1e6}})
    if (url.includes('/tariffs')) return json(data)
    if (url === '/api/usage') return json({limits:[]})
    return json(report({pricing:{revision:'base', coverage:1, parts:[],rates:[rate]}}))
  })
  vi.stubGlobal('fetch',spy)
  render(<UsagePage/>)
  fireEvent.click(await screen.findByText('Administrar tarifas'))
  fireEvent.change(await screen.findByLabelText('Usar uma tarifa anterior como base'),{target:{value:'5'}})
  fireEvent.change(screen.getByLabelText('Revisão'),{target:{value:'nova'}})
  fireEvent.change(screen.getByLabelText('Vigência em UTC'),{target:{value:'2026-01-01T00:00'}})
  fireEvent.click(screen.getByText('Ver efeito'))
  const publish = await screen.findByText('Publicar tarifa') as HTMLButtonElement
  expect(publish.disabled).toBe(true)
  fireEvent.click(screen.getByLabelText(/Confirmo o recálculo/))
  expect(publish.disabled).toBe(false)
  fireEvent.change(screen.getByLabelText('Entrada'),{target:{value:'0'}})
  expect(screen.queryByText('Publicar tarifa')).toBeNull()
  fireEvent.click(screen.getByText('Ver efeito'))
  fireEvent.click(await screen.findByLabelText(/Confirmo o recálculo/))
  fireEvent.click(screen.getByText('Publicar tarifa'))
  await screen.findByText(/Tarifa publicada/)
  expect(spy.mock.calls.filter(([url])=>url.endsWith('/publish'))).toHaveLength(1)
})

it('mostra preço gratuito e hipótese líquida só na conta completa', async () => {
  body = () => report({ pricing: { coverage:1, knownUsd:0, knownTokens:300, zeroTokens:300,
    estimatedTokens:0, unpricedTokens:0, grossReadUsd:0, writeUsd:0, netUsd:0, rates:[], parts:[
      {engine:'codex',model:'free',category:'input',tokens:300,usd:0,status:'known'}] },
      cost:{ ...C(0,0,0,0), byType:{read:0,write:0,input:0,output:0} } })
  render(<UsagePage/>)
  expect((await screen.findByTestId('usage-total-cost')).textContent).toMatch(/0,00/)
  expect(screen.getByTestId('usage-price-coverage').textContent).toMatch(/Conhecido.*0,00/)
  expect(screen.getByTestId('usage-pricing').textContent).toMatch(/Diferença líquida.*mesma saída/)
  expect(screen.queryByTestId('usage-cost-split')).toBeNull()
})

it('mostra o motor, identifica a aba removida e só desempata nomes repetidos',async()=>{
  useStore.setState({engines:[{id:'claude',label:'Claude Code'}] as any})
  body=()=>report({byTab:['claude','Extra','Extra'].map((name,i)=>({
    name,project:'Loja',engine:'claude',tabId:'abcdefg'+i+'-long',totals:T(1,2,3,4),parts:[],removed:i===2
  }))})
  render(<UsagePage/>)
  ;(await screen.findByText('Consumo por aba')).click()
  expect(await screen.findByText('Loja · Claude Code')).toBeTruthy()
  expect(screen.getByText('Loja · Extra · Claude Code · abcdefg2').parentElement?.textContent).toContain('Aba removida')
  expect(screen.queryByText(/abcdefg0/)).toBeNull()
})

it('mostra a faixa que precificou cada parte do pedido e o preço por milhão',async()=>{
  body=()=>report({pricing:{coverage:1,parts:[
    {engine:'codex',model:'sol',category:'input',tokens:120000,usd:1.2,status:'known',band:'long',usdPerMillion:10,rateId:'7'}
  ],rates:[{id:'7',provider:'openai',model:'sol',revision:'r',source:'https://example.test',
    consultedOn:'2026-12-31',effectiveFrom:'2026-12-31T00:00:00Z',prices:{input:5},longPrices:{input:10},maxInput:272000}]}})
  render(<UsagePage/>)
  const details=await screen.findByTestId('usage-pricing')
  expect(details.querySelector('details p')?.textContent).toMatch(/#7.*> 272.000.*10 USD\/1M/)
})
