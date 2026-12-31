import { describe, expect, it } from 'vitest'
import { contextBudget, measured, estimated, unknownCount, type BudgetInput } from '../../shared/context-budget.js'
import type { ModelCatalog } from '../../shared/engine-options.js'

const catalog: ModelCatalog = {
  catalogConfirmed: true, models: ['', 'small'], defaultModel: 'small', efforts: ['auto', 'medium'],
  modelOptions: { small: { efforts: ['medium'], defaultEffort: 'medium', contextWindow: { tokens: 32000, kind: 'known' } } },
}
const base: BudgetInput = {
  catalog, model: 'small', effort: 'medium', session: { kind: 'recreate' },
  instructions: measured(0), tools: measured(0), attachments: measured(0), reserve: measured(12000),
  request: { text: '', tokens: measured(0) },
}
const run = (patch: Partial<BudgetInput> = {}) => contextBudget({ ...base, ...patch })
describe('orçamento de contexto do destino', () => {
  it('reserva a saída antes do histórico e só desconta ocupação preservada', () => {
    expect(run()).toMatchObject({ available: measured(20000), limiting: 'window', status: 'fits' })
    const patch = { instructions: measured(500), tools: measured(900), attachments: measured(600),
      request: { text: 'pedido', tokens: measured(1000) } }
    expect(run({ ...patch, session: { kind: 'recreate', occupied: measured(28000) } }).available).toEqual(measured(17000))
    expect(run({ ...patch, session: { kind: 'continue', occupied: measured(5000) } }).available).toEqual(measured(12000))
    expect(run({ ...patch, session: { kind: 'continue', occupied: measured(6000), includesRequest: true } }).available)
      .toEqual(measured(12000))
    expect(run({ ...patch, session: { kind: 'continue', occupied: unknownCount } }).available).toEqual(unknownCount)
  })

  it('preserva incerteza e não substitui modelo, esforço ou catálogo ausente', () => {
    for (const opts of [{ catalog: undefined }, { catalog: { ...catalog, catalogConfirmed: false } },
      { catalog: { ...catalog, configuredIssue: { model: 'missing', reason: 'not_listed' as const } }, model: '' },
      { model: 'missing' }, { effort: 'max' }]) {
      expect(run(opts)).toMatchObject({ window: unknownCount, available: unknownCount, status: 'review', limiting: 'window' })
    }
    const small = catalog.modelOptions!.small
    const result = run({ model: '', catalog: { ...catalog, modelOptions: {
      small: { ...small, contextWindow: { tokens: 32000, kind: 'estimated' } },
    } } })
    expect(result.available).toEqual(estimated(20000))
    expect(run({ tools: estimated(300) }).available).toEqual(estimated(19700))
    expect(run({ instructions: unknownCount, policyTokens: measured(800) }).available).toEqual(unknownCount)
    expect(run({ request: { text: 'não sei', tokens: unknownCount } }).available).toEqual(unknownCount)
  })

  it.each([-1, 0.3, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])('valor inválido %s não libera espaço', n => {
    const result = run({ tools: { kind: 'measured', value: n } })
    expect(result).toMatchObject({ available: unknownCount, status: 'review' })
    expect(run({ cli: { tokens: measured(n) } }).available).toEqual(unknownCount)
  })

  it('zero exato é conhecido, excesso obrigatório bloqueia mesmo sem histórico', () => {
    expect(run({ reserve: measured(32000) })).toMatchObject({ available: measured(0), status: 'fits' })
    expect(run({ tools: measured(3000000) })).toMatchObject({ available: measured(0), limiting: 'window', status: 'blocked' })
    expect(run({ request: { text: 'pedido', tokens: measured(20001) } })).toMatchObject({ status: 'blocked', limiting: 'window' })
    expect(run({ request: { text: '漢字' }, cli: { bytes: measured(5) } })).toMatchObject({ status: 'blocked', limiting: 'cliBytes' })
    expect(run({ policyTokens: measured(0), history: { blocks: ['x'] } })).toMatchObject({ available: measured(0), status: 'cut', limiting: 'policy' })
  })

  it('cruza política, CLI e janela sem descontar duas vezes o pedido', () => {
    const patch = { request: { text: 'novo', tokens: measured(5) }, policyTokens: measured(100),
      cli: { tokens: measured(80), chars: measured(20), bytes: measured(30) },
      history: { header: 'H', blocks: ['A', 'B'], summary: 'S', separator: '|', tokens: measured(9) } }
    const r = run(patch)
    expect(r).toMatchObject({ status: 'fits', limiting: 'cliTokens', available: measured(75), remaining: measured(66),
      history: { tokens: measured(9), chars: measured(9), bytes: measured(9) } })
    expect(r.limits.find(l => l.id === 'cliChars')?.remaining).toEqual(measured(7))
    expect(run({ ...patch, policyTokens: measured(7) })).toMatchObject({ limiting: 'policy', status: 'cut' })
    expect(run({ ...patch, cli: { chars: measured(12) } })).toMatchObject({ limiting: 'cliChars', status: 'cut' })
  })

  it.each([
    ['a'.repeat(63997), 'historyChars'],
    ['界'.repeat(34133), 'historyBytes'],
    ['🌙'.repeat(25599), 'historyBytes'],
  ])('conta o cabeçalho e separadores em UTF-16 e UTF-8 %#', (block, limiting) => {
    const history = { header: 'H', blocks: [block, 'x'], tokens: measured(10) }
    const result = run({ history })
    const framed = ['H', block, 'x'].join('\n\n')
    expect(result).toMatchObject({ limiting, status: 'cut', history: {
      chars: measured(framed.length), bytes: measured(Buffer.byteLength(framed)),
    } })
  })

  it('mede o resumo editável separadamente e mantém todos os tetos ativos', () => {
    const history = { summary: '🌙'.repeat(6000), blocks: [], tokens: measured(5) }
    expect(run({ history })).toMatchObject({ limiting: 'summaryChars', status: 'fits' })
    expect(run({ history: { ...history, summary: history.summary + 'a' } })).toMatchObject({ limiting: 'summaryChars', status: 'cut' })
    const big = run({ catalog: undefined, history: { ...history, blocks: ['語'.repeat(70000)], tokens: unknownCount } })
    expect(big.limits.filter(l => l.exceeded).map(l => l.id)).toEqual(expect.arrayContaining(['historyChars', 'historyBytes']))
    expect(big.status).toBe('cut')
    expect(big.available).toEqual(unknownCount)
  })

  it('marca a estimativa de texto sem medições, inclusive as divisórias', () => {
    const r = run({ history: { header: 'H', blocks: ['字', '🌙'] }, request: { text: 'oi' } })
    expect(r.available.kind).toBe('estimated')
    expect(r.history.tokens.kind).toBe('estimated')
    expect(r.history.tokens.value).toBeGreaterThan(3)
    expect(r.history.bytes.value).toBe(Buffer.byteLength('H\n\n字\n\n🌙\n\n'))
    expect(run({ history: { blocks: ['🌙'.repeat(25600)], tokens: measured(2) } }).status).toBe('fits')
  })
})

it('o pedido já incluído excede a janela mesmo sem telemetria da ocupação', () => {
  const r = run({ session: { kind: 'continue', occupied: unknownCount, includesRequest: true },
    request: { text: 'muito grande', tokens: measured(35000) } })
  expect(r).toMatchObject({ status: 'blocked', limiting: 'window', available: unknownCount })
})

it('uma janela inválida não zera a folga e o resumo vazio não cria separador', () => {
  for (const tokens of [-1, 0, NaN, 0.2]) {
    const small = { ...catalog.modelOptions!.small, contextWindow: { tokens, kind: 'known' as const } }
    const r = run({ catalog: { ...catalog, modelOptions: { small } }, history: { summary: '', blocks: [] },
      request: { text: 'pedido' } })
    expect(r).toMatchObject({ window: unknownCount, status: 'review', history: { bytes: measured(0) } })
  }
})
