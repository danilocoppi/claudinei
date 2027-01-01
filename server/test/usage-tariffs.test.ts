import { createCodexParser, readClaudeLine } from '../src/usage-index/readers.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createUsageIndexStore, type UsageRow } from '../src/usage-index/store.js'
import { buildUsageReport } from '../src/usage-index/report.js'
import { createReportReader } from '../src/usage-index/report-reader.js'
import { ensureTariffs, readTariffs, publishTariff } from '../src/usage-index/prices.js'
import { gap } from '../src/usage-index/quality.js'
import type { UsageTariff } from '../../shared/usage-pricing.js'

let dir: string, db: Db, seq = 0
const now = new Date('2026-12-30T15:20:00Z')
const options = { now, period: '7d' as const, projects: [], tzOffsetMin: 0 }
const rate: UsageTariff = {
  provider: 'anthropic', model: 'synthetic', revision: 'v1', effectiveFrom: '2026-12-30T08:00:00Z',
  source: 'https://example.test/pricing', consultedOn: '2026-12-30', unit: 'USD/1M', fallback: false,
  prices: { input: 2, output: 10, cacheRead: 0.2, write5m: 2.5, write1h: 4 },
}
const publish = (patch: Partial<UsageTariff> = {}) => publishTariff(db, { ...rate, ...patch }, { repriceHistory: true })
const report = () => buildUsageReport(db, options)
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tarifas-'))
  db = openDb(join(dir, 'test.db'))
  createUsageIndexStore(db)
})
afterEach(() => { if (db.open) db.close(); rmSync(dir, { recursive: true, force: true }) })
function add(values: Partial<UsageRow> & { writeUnknown?: number } = {}) {
  const key = 'f' + ++seq
  const r: UsageRow = { engine: 'claude', model: 'synthetic', hour: '2026-12-30T10', cwd: '/synthetic',
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, ...values }
  const writeUnknown = values.writeUnknown ?? 0
  createUsageIndexStore(db).commitSlice({ path: key, engine: r.engine, offset: 1, size: 1, mtimeMs: 1, parser: null },
    [{ row: r }], [], r.engine === 'claude' ? [{ ...r, key, kind: 'main', cold: false,
      writeUnknown, write5m: r.cacheWrite - writeUnknown, write1h: 0 }] : [])
}

it('calcula custo, diferença bruta e comparação líquida sem arredondar', () => {
  publish()
  add({ input: 1e6, output: 1e5, reasoning: 10 })
  expect(report().cost.total).toBe(3)
  add({ cacheRead: 500000, cacheWrite: 100000 })
  const r = report()
  expect(r.pricing).toMatchObject({ knownUsd: 3.35, estimatedUsd: 0, knownTokens: 1700000, coverage: 1,
    grossReadUsd: 0.9, writeUsd: 0.25, netUsd: 0.85, partial: false })
  expect(r.pricing.hypothesis).toContain('fresh')
  expect(r.pricing.rates).toMatchObject([rate])
  for (const slice of [r.terminals[0], r.models[0], r.series.at(-1)!]) {
    expect(slice.coverage).toMatchObject({ knownTokens: 1700000, coverage: 1 })
    expect(slice.coverage.rateIds).toEqual(r.pricing.rateIds)
  }
  add({ output: 1 })
  expect(report().cost.total).toBeCloseTo(3.35001, 12)
})

it('mantém o mesmo nome separado por provedor, sem inventar preço para zero ausente', () => {
  publish({ prices: { input: 0, output: 10 } })
  add({ input: 100, cacheRead: 200 })
  add({ engine: 'codex', input: 100 })
  const r = report()
  expect(r.pricing).toMatchObject({ knownTokens: 100, zeroTokens: 100, unpricedTokens: 300, coverage: 0.25,
    partial: true, netUsd: null, grossReadUsd: null })
  expect(r.models.find(m => m.engine === 'codex')?.cost).toBeNull()
  expect(r.models.find(m => m.engine === 'claude')?.cost).toBe(0)
  expect(r.pricing.parts).toContainEqual(expect.objectContaining({ category: 'cacheRead', tokens: 200, reason: 'missingCategory', usd: null }))
  expect(r.pricing.parts).toContainEqual(expect.objectContaining({ engine: 'codex', reason: 'missingModel', tokens: 100 }))
})

it('preserva o passado, respeita a hora UTC e separa a hora atravessada por uma mudança', () => {
  publish()
  const second = { ...rate, revision: 'v2', effectiveFrom: '2026-12-30T11:30:00Z', prices: { input: 3 } }
  expect(() => publishTariff(db, second, { now })).toThrow()
  publish(second)
  for (const h of ['07', '10', '11', '12']) add({ hour: '2026-12-30T' + h, input: 1e6 })
  const r = buildUsageReport(db, { ...options, tzOffsetMin: 330 })
  expect(r.cost.total).toBe(5)
  expect(r.pricing).toMatchObject({ partial: true, coverage: 0.5, unpricedTokens: 2e6, netUsd: null })
  expect(r.pricing.parts.map(p => p.reason)).toEqual(expect.arrayContaining(['notEffective', 'rateChange']))
  expect(r.pricing.rates.map(t => t.revision).sort()).toEqual(['v1', 'v2'])
})

it('gravação Claude sem validade entra como estimativa de 5 min e impede comparação líquida', () => {
  publish()
  add({ cacheWrite: 1e6, writeUnknown: 800000, cacheRead: 500000 })
  expect(report().pricing).toMatchObject({ estimatedUsd: 2, knownUsd: 0.6, estimatedTokens: 800000,
    coverage: 1, netUsd: null, grossReadUsd: 0.9, writeUsd: 2.5 })
  expect(report().cost.total).toBe(2.6)
  expect(report().unpriced.tokens).toBe(0)
})

it('não atribui zeros a categorias sem contador e admite tarifa de escrita sem preço de entrada', () => {
  publish({ prices: { write5m: 1 } })
  add({ cacheWrite: 1e6, flags: gap.cacheRead })
  expect(report().pricing).toMatchObject({ partial: true, incompleteCounters: true, grossReadUsd: null, netUsd: null, knownUsd: 1 })
})

it('não casa sufixo livre nem herda preço de outro provedor, e aceita alias exato', () => {
  publish({ aliases: ['synthetic-20261230'] })
  add({ model: 'synthetic-20261230', input: 1e6 })
  for (const model of ['synthetic-other', 'claude-opus-5-inventado', 'gpt-6.3-astra']) add({ model, input: 1e6 })
  expect(report().pricing).toMatchObject({ knownUsd: 2, unpricedTokens: 3e6 })
  expect(() => publish({ model: 'other', aliases: ['synthetic'] })).toThrow()
})

it('Codex usa preço publicado e não empresta validade de escrita do Claude nem adivinha contexto longo', () => {
  add({ engine: 'codex', model: 'gpt-6.1-sol', input: 100000, cacheRead: 100000, cacheWrite: 1000, output: 10000 })
  const r = report()
  expect(r.cost.total).toBeCloseTo(0.31, 12)
  expect(r.pricing.rates[0]).toMatchObject({ provider: 'openai', fallback: true, source: expect.stringContaining('developers.openai.com') })
  expect(r.pricing.unpricedTokens).toBe(1000)
  add({ engine: 'codex', model: 'gpt-6.1-sol', hour: '2026-12-30T12', input: 272001 })
  expect(report().pricing.parts).toContainEqual(expect.objectContaining({ reason: 'contextUnknown', status: 'estimated', tokens: 372001 }))
})

it.each([-1, NaN, Infinity, '1', null])('recusa tarifa inválida %s', value => {
  expect(() => publish({ prices: { output: value as number } })).toThrow()
})
it.each(['2026-13-30T13:00:00Z', '2026-02-30T10:00:00Z', '2026-12-30T11:00:00'])('recusa vigência inválida %s', effectiveFrom => {
  expect(() => publish({ effectiveFrom })).toThrow()
})

it('a regra explícita substitui a contingência na vigência e sobrevive à reabertura', () => {
  const model = 'claude-opus-5-5'
  publish({ model, effectiveFrom: '2026-12-30T11:00:00Z' })
  for (const h of ['10', '11']) add({ model, hour: '2026-12-30T' + h, input: 1e6 })
  db.close()
  db = openDb(join(dir, 'test.db'))
  createUsageIndexStore(db)
  expect(report().cost.total).toBe(6)
  expect(report().pricing.rates).toHaveLength(2)
})

it('invalida o relatório por preço e revisão, inclusive no leitor de 30 dias', async () => {
  add({ input: 1e6 })
  const reader = createReportReader(db)
  try {
    const read = () => reader.read('30d', 0, now)
    const missing = await read()
    expect(missing.pricing.unpricedTokens).toBe(1e6)
    expect(await read()).toBe(missing)
    publish()
    const first = await read()
    expect(first.cost.total).toBe(2)
    publish({ revision: 'v2' })
    const second = await read()
    expect(first.pricing.revision).not.toBe(second.pricing.revision)
    expect(second.pricing.rates[0].revision).toBe('v2')
    publish({ revision: 'v3', prices: { input: 5 } })
    expect((await read()).cost.total).toBe(5)
  } finally { reader.close() }
})

it('não confunde revisões futuras, sufixos inválidos e tarifas da OpenAI sem limite de contexto', () => {
  add({ engine: 'codex', model: 'gpt-5.3-codex', input: 1e6, cacheRead: 500000, output: 100000 })
  add({ engine: 'codex', model: 'gpt-6.3-astra', input: 272000 })
  add({ model: 'claude-sonnet-5-20269999', input: 30 })
  add({ model: 'claude-opus-5-5', input: 10, hour: '2026-12-29T06' })
  const r = report()
  expect(r.cost.total).toBeCloseTo(1.75 + 0.0875 + 1.4 + 2.176 + 0.00004, 12)
  expect(r.pricing.unpricedTokens).toBe(30)
  expect(r.pricing.rates.every(t => t.unit === 'USD/1M' && t.source.startsWith('https://'))).toBe(true)
})

it('uma tarifa futura não afeta uma consulta anterior, mesmo com o novo id do catálogo', async () => {
  publish()
  add({ input: 1e6 })
  const reader = createReportReader(db)
  try {
    const read = () => reader.read('7d', 0, now)
    const first = await read()
    publishTariff(db, { ...rate, revision: 'future', effectiveFrom: '2027-01-01T00:00:00Z', prices: { input: 12 } }, { now })
    const next = await read()
    expect(next.pricing.revision).not.toBe(first.pricing.revision)
    expect(next.cost).toEqual(first.cost)
    // Mesmo uma alteração direta sem troca de rótulo invalida a chave na mesma conexão.
    db.prepare("UPDATE usage_tariffs SET data=? WHERE json_extract(data, '$.revision')='v1'")
      .run(JSON.stringify({ ...rate, prices: { input: 3 } }))
    expect((await read()).cost.total).toBe(3)
  } finally { reader.close() }
})

it('um motor futuro com o mesmo modelo no banco não herda tarifa da OpenAI', () => {
  add({ engine: 'codex', model: 'gpt-6.1-sol', input: 1000 })
  db.exec("UPDATE usage_v2_hourly SET engine='outro'")
  expect(report().pricing.unpricedTokens).toBe(1000)
})

it('classifica cada solicitação, inclusive a leitura de cache, antes de acumular a hora', () => {
  const parser = createCodexParser()
  const model = 'gpt-5.6-sol'
  const timestamp = '2026-12-30T10:00:00Z'
  parser.feed(JSON.stringify({ type: 'turn_context', payload: { model, service_tier:'default' } }))
  const hits = Array.from({ length: 101 }, (_, i) => ({ row: parser.feed(JSON.stringify({
    type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
      last_token_usage: { input_tokens: i === 100 ? 272001 : 245000, cached_input_tokens: 200000, output_tokens: 100 },
      total_token_usage: { total_tokens: (i + 1) * 245100 },
    } },
  }))! }))
  createUsageIndexStore(db).commitSlice({ path: 'x', engine: 'codex', offset: 1, size: 1, mtimeMs: 1, parser: null }, hits)
  const pricing = report().pricing
  expect(pricing).toMatchObject({ knownTokens: 24510000, estimatedTokens: 272101, unpricedTokens: 0 })
  expect(pricing.knownUsd).toBeCloseTo(32.8, 10)
  expect(pricing.parts.filter(p => p.status === 'estimated').every(p => p.reason === 'contextAbove')).toBe(true)
  expect(db.prepare('SELECT count(*) AS n FROM usage_v2_hourly').get()).toEqual({ n: 2 })
})

it('Haiku considera criação e leitura no limite de cada pedido', () => {
  for (const input_tokens of [10000, 10000, 10001]) {
    const hit = readClaudeLine(JSON.stringify({ type: 'assistant', timestamp: '2026-12-30T10:00:00Z',
      message: { id: 'x', model: 'claude-haiku-5-5', usage: { speed:'standard', inference_geo:'global', input_tokens, cache_read_input_tokens: 80000,
        cache_creation_input_tokens: 10000, cache_creation: { ephemeral_5m_input_tokens: 10000 }, output_tokens: 1 } } }))!
    add(hit.row)
  }
  expect(report().pricing).toMatchObject({ knownTokens: 200002, estimatedTokens: 100002, unpricedTokens: 0 })
})

it('atualiza só revisões ausentes, sem sobrescrever publicação nem a contingência anterior', () => {
  const model = 'gpt-5.6-terra'
  publish({ provider: 'openai', model, prices: { input: 7 } })
  db.prepare("DELETE FROM usage_tariffs WHERE json_extract(data,'$.model')=? AND json_extract(data,'$.fallback')=1").run(model)
  db.exec("UPDATE usage_tariffs SET data=json_set(data,'$.prices.input',91) WHERE json_extract(data,'$.model')='claude-opus-5'")
  const before = readTariffs(db)
  ensureTariffs(db)
  const after = readTariffs(db)
  expect(after.rates.slice(0, -1)).toEqual(before.rates)
  expect(after.rates.at(-1)).toMatchObject({ model, prices: { input: 2, output: 12, cacheRead: 0.2 } })
  ensureTariffs(db)
  expect(readTariffs(db)).toEqual(after)
  add({ engine: 'codex', model, input: 1e6 })
  expect(report().cost.total).toBe(7)
})

it('adianta a nova revisão embutida à próxima hora sem alterar o passado já tarifado', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(+now)
  try {
    db.exec("UPDATE usage_tariffs SET data=json_set(data,'$.revision','antiga','$.prices.input',81) WHERE json_extract(data,'$.model')='gpt-5.6-sol'")
    ensureTariffs(db)
    const model = 'gpt-5.6-sol'
    add({ model, engine: 'codex', input: 1e6 })
    expect(report().cost.total).toBe(81)
    expect(readTariffs(db).rates.at(-1)?.effectiveFrom).toBe('2026-12-30T16:00:00.000Z')
  } finally { clock.mockRestore() }
})

const today = '2026-12-31T12'
const updated = () => buildUsageReport(db,{...options, now:new Date(today+':30:00Z')}).pricing

it('separa faixas Standard na mesma hora e calcula a diferença pelo preço usado no pedido',()=>{
  const model='gpt-5.6-sol'
  const parser=createCodexParser()
  parser.feed(JSON.stringify({type:'turn_context',payload:{model,service_tier:'default'}}))
  for(const input_tokens of [272000,272000,272001]) {
    const row=parser.feed(JSON.stringify({type:'event_msg',timestamp:today+':00:00Z',payload:{
      type:'token_count',info:{last_token_usage:{input_tokens,cached_input_tokens:200000,output_tokens:100},
      total_token_usage:{total_tokens:++seq*273000}}}}))!
    add(row)
  }
  const p=updated()
  expect(p.knownUsd).toBeCloseTo((2*(72000*5+200000*.5+100*30)+72001*10+200000+100*45)/1e6,10)
  expect(p.grossReadUsd).toBeCloseTo(3.6)
  expect(p.estimatedTokens).toBe(0)
  expect(p.parts).toContainEqual(expect.objectContaining({band:'long',category:'input',tokens:72001,usdPerMillion:10}))
  expect(p.parts).toContainEqual(expect.objectContaining({band:'short',category:'input',tokens:144000,usdPerMillion:5}))
})

it('Haiku longo inclui leitura e gravação e usa a faixa longa também na saída',()=>{
  const hit=readClaudeLine(JSON.stringify({type:'assistant',timestamp:today+':00:00Z',
    message:{id:'x',model:'claude-haiku-5-5',usage:{speed:'standard',inference_geo:'global',input_tokens:10001,cache_read_input_tokens:80000,
      cache_creation_input_tokens:10000,cache_creation:{ephemeral_1h_input_tokens:10000},output_tokens:1}}}))!
  createUsageIndexStore(db).commitSlice({path:'h',engine:'claude',offset:1,size:1,mtimeMs:1,parser:null},
    [{row:hit.row}],[],[{...hit.row,key:hit.key,kind:'main',cold:false,write5m:hit.write5m,write1h:hit.write1h}])
  const p=updated()
  expect(p.knownUsd).toBeCloseTo((10001*.5+80000*.05+10000+2.5)/1e6,10)
  expect(p.writeUsd).toBeCloseTo(.01,10)
  expect(p.netUsd).toBeCloseTo(.031,10)
  expect(p.parts.every(x=>x.band==='long')).toBe(true)
})

it('publicação sem faixa longa não herda a do provedor e permanece estimada',()=>{
  publish({provider:'openai',model:'gpt-6-sol',maxInput:272000,prices:{input:9}})
  add({engine:'codex',model:'gpt-6-sol',hour:today,input:300000,flags:gap.above})
  expect(updated().parts[0]).toMatchObject({reason:'contextAbove',usd:2.7,status:'estimated',band:'short'})
})

it('confere as duas faixas por modelo, sem promover um pedido sem contagem de entrada',()=>{
  const rates=readTariffs(db).rates.filter(r=>r.longPrices)
  expect(rates).toHaveLength(12)
  for(const r of rates) {
    const claude=r.provider==='anthropic'
    expect(r.maxInput).toBe(claude?100000:272000)
    for(const key of ['input','output','cacheRead'] as const)
      expect(r.longPrices![key]).toBeCloseTo(r.prices[key]!*(claude?5:key==='output'?1.5:2),10)
    add({engine:claude?'claude':'codex',model:r.model,hour:today,input:500000})
  }
  expect(updated().estimatedTokens).toBe(6000000)
  expect(updated().parts.every(p=>p.band==='short' && p.reason==='contextUnknown')).toBe(true)
})

it('retifica as quatro linhas antigas sem apagar os registros anteriores',()=>{
  db.exec(`UPDATE usage_tariffs SET data=json_set(data,'$.revision','antiga','$.prices.cacheRead',1)
    WHERE json_extract(data,'$.model') in ('claude-fable-5-1','claude-mythos-5-1','claude-opus-4','claude-opus-4-1')`)
  ensureTariffs(db)
  for(const model of ['claude-fable-5-1','claude-mythos-5-1','claude-opus-4','claude-opus-4-1'])add({model,cacheRead:1e6})
  expect(report().pricing.knownUsd).toBe(3.5)
  expect(readTariffs(db).rates.filter(r=>r.revision==='antiga')).toHaveLength(4)
})
it('separa velocidade e região sem promover ausência à tarifa conhecida',()=>{
  for(const [i,mode] of [{speed:'fast',inference_geo:'us'},{speed:'standard',inference_geo:'global'},{}].entries()){
    const hit=readClaudeLine(JSON.stringify({type:'assistant',timestamp:today+':00:00Z',
      message:{id:'m'+i,model:'claude-opus-5-6',usage:{...mode,input_tokens:1e6,cache_read_input_tokens:0,cache_creation_input_tokens:0,output_tokens:0}}}))!
    add(hit.row)
  }
  expect(updated().knownUsd).toBeCloseTo(12.8)
  expect(updated().estimatedUsd).toBe(4)
  expect(updated().parts).toHaveLength(3)
})
it('resolve o provedor qualificado e a faixa por tarifa mesmo em outro motor',()=>{
  add({engine:'opencode',model:'openai/gpt-6-sol',hour:today,input:300000,flags:gap.above})
  expect(updated().knownUsd).toBe(1.2)
})
it('distingue as duas horas locais iguais no fim do horário de verão',()=>{
  for(const hour of ['2026-11-01T05','2026-11-01T06'])add({hour,input:1})
  const series=buildUsageReport(db,{...options,now:new Date('2026-11-01T09:15Z'),period:'24h',tzOffsetMin:300,timeZone:'America/New_York'}).series
  expect(series.filter(s=>s.bucket==='2026-11-01T01').map(s=>s.input)).toEqual([1,1])
})
it('mantém o valor do motor separado do equivalente sem misturar unidades',async()=>{
  const {recordReported}=await import('../src/usage-index/reported.js')
  const at=new Date('2026-12-30T10:30Z')
  for(const unit of ['USD','credits','requests'] as const)
    recordReported(db,'opencode',{value:2,unit,source:'engine'},at)
  expect(report().reported?.map(x=>[x.unit,x.value])).toEqual([['USD',2],['credits',2],['requests',2]])
  expect(report().cost.total).toBe(0)
})

it('preserva a prioridade Codex entre fatias e aplica o custo de saída rápido',()=>{
  const first=createCodexParser()
  first.feed(JSON.stringify({type:'turn_context',payload:{model:'gpt-6-sol',service_tier:'priority'}}))
  const next=createCodexParser(first.state())
  add(next.feed(JSON.stringify({type:'event_msg',timestamp:today+':00:00Z',payload:{
    type:'token_count',info:{last_token_usage:{input_tokens:0,cached_input_tokens:0,output_tokens:1e6},
      total_token_usage:{total_tokens:1e6}}}}))!)
  expect(updated().parts).toMatchObject([{speed:'fast',usd:20,status:'known'}])
})

it('uma tarifa com limite de 200 mil escolhe a faixa antes de somar',()=>{
  publish({maxInput:200000,longPrices:{input:6}})
  for(const input of [200000,200001]){
    const hit=readClaudeLine(JSON.stringify({type:'assistant',timestamp:'2026-12-30T10:00Z',
      message:{id:'x',model:'synthetic',usage:{input_tokens:input,cache_creation_input_tokens:0,cache_read_input_tokens:0,output_tokens:0,speed:'standard',inference_geo:'global'}}}))!
    add(hit.row)
  }
  expect(report().pricing.knownUsd).toBeCloseTo(1.600006,8)
})
