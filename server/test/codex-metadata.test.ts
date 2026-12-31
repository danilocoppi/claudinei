import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexCatalog, codexLimits, createCodexMetadataService } from '../src/engine/codex/codex-metadata.js'
import { readCodexMetadata, type CodexMetadataSnapshot } from '../src/engine/codex/codex-app-server.js'
import { effortsForModel } from '../../shared/engine-options.js'

const model = (id: string, efforts = ['low', 'max', 'ultra']) => ({
  model: id, supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
  defaultReasoningEffort: efforts[0], isDefault: true,
})
const window = { usedPercent: 19, windowDurationMins: 300, resetsAt: 1_800_000_000 }
const bucket = { limitId: 'codex', primary: window, secondary: { ...window, usedPercent: 3, windowDurationMins: 10080 } }

describe('Codex model catalog', () => {
  it('usa modelos visíveis, efforts por modelo e a escolha padrão do config', () => {
    const c = codexCatalog([model('new-model'), model('small', ['medium', 'high']), { ...model('hidden'), hidden: true }], 'small')!
    expect(c.models).toEqual(['', 'new-model', 'small'])
    expect(effortsForModel(c, 'new-model')).toEqual(['auto', 'low', 'max', 'ultra'])
    expect(effortsForModel(c, '')).toEqual(['auto', 'medium', 'high'])
    expect(c.modelOptions?.small.defaultEffort).toBe('medium')
  })
  it('não aceita flags como id de modelo nem valores arbitrários de effort', () => {
    expect(codexCatalog([null, model('--flag'), model('broken', ['evil'])])).toBeNull()
    expect(codexCatalog([model('valid', ['max', 'max', 'evil'])])?.modelOptions?.valid.efforts).toEqual(['max'])
  })
  it('preserva o nome publicado pela CLI separado do id e aceita catálogo futuro', () => {
    const c = codexCatalog([
      { ...model('gpt-next'), displayName: ' GPT Next ' },
      { ...model('unnamed'), displayName: { invalid: true } },
      { ...model('blank'), displayName: '  ' },
    ])!
    expect(c.models).toEqual(['', 'gpt-next', 'unnamed', 'blank'])
    expect(c.modelOptions?.['gpt-next'].displayName).toBe('GPT Next')
    expect(c.modelOptions?.unnamed.displayName).toBeUndefined()
    expect(c.modelOptions?.blank.displayName).toBeUndefined()
  })
})

describe('Codex account limits', () => {
  it('normaliza 5h e semanal e deduplica a visão legada', () => {
    const limits = codexLimits({ rateLimits: bucket, rateLimitsByLimitId: { codex: bucket } })
    expect(limits).toHaveLength(2)
    expect(limits[0]).toMatchObject({ percent: 19, provider: 'codex', group: 'session', windowMinutes: 300, resetsAt: '2027-01-15T08:00:00.000Z' })
    expect(limits[1]).toMatchObject({ percent: 3, group: 'weekly', windowMinutes: 10080 })
  })
  it('preserva cotas adicionais e janelas com outras durações', () => {
    const limits = codexLimits({ rateLimitsByLimitId: {
      codex: bucket,
      other: { limitName: 'Special model', primary: { ...window, windowDurationMins: 60, usedPercent: 0 } },
    } })
    expect(limits).toHaveLength(3)
    expect(limits[2]).toMatchObject({ label: 'Special model', group: 'unknown', windowMinutes: 60, percent: 0 })
  })
  it('ausência de dados e janelas inválidas não viram barras falsas', () => {
    expect(codexLimits(undefined)).toEqual([])
    expect(codexLimits({ rateLimits: { primary: { ...window, usedPercent: '19' }, secondary: { ...window, resetsAt: Infinity } } })).toEqual([])
  })
})

describe('Codex metadata cache', () => {
  it('compartilha consulta entre catálogo e uso e recupera depois de falha', async () => {
    let time = 0
    const read = vi.fn().mockResolvedValue({ models: [model('available')], rateLimits: { rateLimits: bucket } })
    const s = createCodexMetadataService({ read, now: () => time, cacheMs: 100 })
    await Promise.all([s.refresh(), s.getLimits(), s.refresh()])
    expect(read).toHaveBeenCalledTimes(1)
    expect(s.catalog().models).toContain('available')
    expect(await s.getLimits()).toHaveLength(2)
    time = 101
    read.mockRejectedValueOnce(new Error('offline'))
    expect(await s.getLimits()).toEqual([])
    expect(s.catalog().models).not.toContain('available')
    time = 202
    expect(await s.getLimits()).toHaveLength(2)
    expect(read).toHaveBeenCalledTimes(3)
  })
  it('sem CLI mantém fallback atualizado e não inventa limites', async () => {
    const s = createCodexMetadataService({ read: async () => ({}) })
    await s.refresh()
    expect(s.catalog().models[1]).toBe('gpt-6.3-astra')
    expect(s.catalog().models).toEqual(expect.arrayContaining(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra']))
    expect(effortsForModel(s.catalog(), 'gpt-6.3-astra')).toContain('persistent')
    expect(effortsForModel(s.catalog(), 'gpt-6.2-sol')).not.toContain('persistent')
    expect(s.catalog().defaultModel).toBe('gpt-6.1-sol')
    expect(s.catalog().modelOptions?.['gpt-6.1-sol']).toMatchObject({ displayName: 'GPT-6.1-Sol', defaultEffort: 'low' })
    expect(effortsForModel(s.catalog(), 'gpt-6.1-sol')).toContain('ultra')
    expect(s.catalog().models).toContain('gpt-6-astra')
    expect(s.catalog().models).toContain('gpt-6-sol')
    expect(s.catalog().models).toContain('gpt-6-luna')
    expect(s.catalog().models).not.toContain('gpt-5.4-mini')
    expect(s.catalog().modelOptions?.['gpt-6-sol']).toMatchObject({ displayName: 'GPT-6-Sol', defaultEffort: 'medium' })
    expect(effortsForModel(s.catalog(), 'gpt-6-sol')).toContain('ultra')
    expect(effortsForModel(s.catalog(), 'gpt-6-luna')).toContain('max')
    expect(effortsForModel(s.catalog(), 'gpt-6-luna')).not.toContain('ultra')
    expect(effortsForModel(s.catalog(), 'gpt-5.6-luna')).toContain('max')
    expect(effortsForModel(s.catalog(), 'gpt-5.6-luna')).not.toContain('ultra')
    expect(await s.getLimits()).toEqual([])
  })
})

const fake = fileURLToPath(new URL('./fake-codex-app-server.mjs', import.meta.url))
const query = (mode = '') => readCodexMetadata({ bin: process.execPath, args: [fake, mode] })

describe('Codex app-server metadata transport', () => {
  it('inicializa, pagina os modelos e retorna somente os metadados necessários', async () => {
    expect(await query()).toEqual({
      models: [{ model: 'first' }, { model: 'second' }], configuredModel: 'second',
      accountHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      rateLimits: { rateLimits: { limitId: 'codex' }, rateLimitsByLimitId: undefined },
    })
  })
  it('login sem limites não impede a lista de modelos', async () => {
    expect(await query('no-limits')).toEqual({ limitsFailed:true, models: [{ model: 'first' }, { model: 'second' }], configuredModel: 'second' })
  })
  it('CLI ausente ou inicialização recusada terminam sem rejeição', async () => {
    expect(await readCodexMetadata({ bin: '/does/not/exist/codex' })).toEqual({ accountUnanswered: true })
    expect(await query('init-error')).toEqual({})
  })
  it('timeout mata até um processo que ignora SIGTERM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-meta-'))
    const pidFile = join(dir, 'pid')
    try {
      expect(await readCodexMetadata({ bin: process.execPath, args: [fake, 'hang', pidFile], timeoutMs: 500 })).toEqual({ accountUnanswered: true })
      const pid = Number(readFileSync(pidFile, 'utf8'))
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 3000 })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

const snapshot = (id: string, percent = 23) => ({
  accountHash: id, models: [model('exclusive-' + id, [id === 'a' ? 'high' : 'low'])],
  rateLimits: { rateLimits: { primary: { ...window, usedPercent: percent }, credits: { balance: percent } } },
})

describe('isolamento da leitura do Codex', () => {
  it.each([
    ['confirmada', snapshot('b', 7), 'live'],
    ['falha de modelos', { accountHash: 'b' }, 'fallback'],
    ['vazia', { accountHash: 'b', models: [] }, 'fallback'],
    ['negada', { ...snapshot('b'), authRejected: true }, 'unavailable'],
    ['sem identidade', {}, 'fallback'],
  ] as const)('conta B com consulta %s não herda opções, cota ou créditos de A', async (_, b, source) => {
    let time = 10
    const read = vi.fn().mockResolvedValueOnce(snapshot('a')).mockResolvedValueOnce(b)
    const s = createCodexMetadataService({ read, now: () => time })
    expect(await s.getLimits()).toMatchObject([{ percent: 23 }])
    expect(s.getCodexCredits()?.balance).toBe(23)
    expect(s.catalog().models).toContain('exclusive-a')
    time += 60_000
    const limits = await s.getLimits()
    expect(JSON.stringify(s.catalog())).not.toContain('exclusive-a')
    expect(s.catalog().models.includes('exclusive-b')).toBe(source === 'live')
    expect(s.diagnostics()).toMatchObject({ source, checked: time })
    expect(limits.map(l => l.percent)).toEqual(source === 'live' ? [7] : [])
    expect(s.getCodexCredits()?.balance).toBe(source === 'live' ? 7 : undefined)
    if (source === 'unavailable') expect(s.catalog().modelOptions).toBeUndefined()
  })

  it('invalida antes da nova consulta e ignora A atrasada, inclusive o finally', async () => {
    let resolve!: (s: ReturnType<typeof snapshot>) => void
    const slow = new Promise<ReturnType<typeof snapshot>>(done => { resolve = done })
    const read = vi.fn().mockResolvedValueOnce(snapshot('a')).mockReturnValueOnce(slow).mockResolvedValue(snapshot('b', 5))
    let time = 0
    const s = createCodexMetadataService({ read, now: () => time })
    await s.refresh()
    time = 60_000
    const old = s.refresh()
    await Promise.resolve()
    s.invalidate()
    expect(s.catalog().models).not.toContain('exclusive-a')
    expect(s.getCodexCredits()).toBeUndefined()
    await Promise.all([s.refresh(), s.getLimits(), s.refresh()])
    resolve(snapshot('a'))
    await old
    expect(read).toHaveBeenCalledTimes(3)
    expect(s.catalog().models).toEqual(['', 'exclusive-b'])
    expect(s.catalog().efforts).toEqual(['auto', 'low'])
    expect(s.getCodexCredits()?.balance).toBe(5)
    expect(await s.getLimits()).toMatchObject([{ percent: 5 }])
  })

  it('detecta mudança de instalação durante a leitura e também dentro do intervalo', async () => {
    let installation = 'old'
    const read = vi.fn(async () => {
      const s = snapshot(installation)
      installation = 'new'
      return s
    })
    const s = createCodexMetadataService({ read, installation: () => installation })
    await s.refresh()
    expect(s.catalog().models).not.toContain('exclusive-old')
    await s.refresh()
    expect(s.catalog().models).toContain('exclusive-new')
    installation = 'other'
    read.mockResolvedValueOnce({ ...snapshot('new'), models: [] })
    await s.refresh()
    expect(s.catalog().models).not.toContain('exclusive-new')
  })

  it('cache exige a mesma conta, tem prazo fixo e não transforma falha em confirmação negativa', async () => {
    let time = 10
    const read = vi.fn().mockResolvedValueOnce(snapshot('a')).mockResolvedValue({ accountHash: 'a', configuredModel: 'missing' })
    const s = createCodexMetadataService({ read, now: () => time })
    await s.refresh()
    expect(s.diagnostics()).toMatchObject({ source: 'live', readAt: 10, ageMs: 0, validUntil: 300010 })
    time += 60_000
    await s.refresh()
    expect(s.diagnostics()).toMatchObject({ source: 'cache', readAt: 10, ageMs: 60000, validUntil: 300010 })
    expect(s.catalog().models).toContain('exclusive-a')
    expect(s.catalog().configuredIssue).toEqual({ model: 'missing', reason: 'unconfirmed' })
    time = 300010
    expect(s.catalog().models).not.toContain('exclusive-a')
    await s.refresh()
    expect(s.diagnostics().source).toBe('fallback')
  })

  it('sem identidade vale só para a leitura atual, inclusive se a próxima lançar', async () => {
    const read = vi.fn().mockResolvedValueOnce({ models: [model('first')], configuredModel: 'missing' })
      .mockRejectedValueOnce(Error('private-token'))
    const s = createCodexMetadataService({ read, cacheMs: 0 })
    await s.refresh()
    expect(s.catalog().models).toContain('first')
    expect(s.catalog().catalogConfirmed).toBe(true)
    expect(s.catalog().configuredIssue?.reason).toBe('not_listed')
    await s.refresh()
    expect(s.catalog().models).not.toContain('first')
    expect(JSON.stringify(s.diagnostics())).not.toContain('private-token')
  })

  it('config oculto ou ausente não entra como padrão e distingue janelas conhecidas e estimadas', () => {
    const c = codexCatalog([{ ...model('hidden'), hidden: true }, { ...model('ok'), contextWindow: 10000 },
      { ...model('est'), estimatedContextWindow: 8000 }, { ...model('none'), contextWindow: -1 }], 'hidden')!
    expect(c.models).toEqual(['', 'ok', 'est', 'none'])
    expect(c.defaultModel).toBeUndefined()
    expect(c.configuredIssue).toEqual({ model: 'hidden', reason: 'not_listed' })
    expect(c.modelOptions?.ok.contextWindow).toEqual({ tokens: 10000, kind: 'known' })
    expect(c.modelOptions?.est.contextWindow).toEqual({ tokens: 8000, kind: 'estimated' })
    expect(c.modelOptions?.none.contextWindow).toBeUndefined()
  })

  it('linha ilegível nunca confirma remoção', async () => {
    const s = createCodexMetadataService({ read: async () => ({ accountHash: 'a', models: [model('ok'), { model: 'bad' }], configuredModel: 'bad' }) })
    await s.refresh()
    expect(s.catalog().configuredIssue?.reason).toBe('unconfirmed')
  })

  it.each(['loop', 'partial', 'bad-cursor', 'incomplete'])('paginação %s não confirma nem entra em laço', async mode => {
    const result = await query(mode)
    expect(result.models).toBeUndefined()
    expect(result.incomplete).toBe(true)
    const s = createCodexMetadataService({ read: async () => result })
    await s.refresh()
    expect(s.catalog().configuredIssue).toEqual({ model: 'second', reason: 'unconfirmed' })
  })
  it('recusa do catálogo preserva a cota da leitura e não leva o texto do erro', async () => {
    const result=await query('denied')
    expect(result.rateLimits).toBeDefined()
    expect(result.models).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('private-token')
  })
})

it('troca na CLI simulada isola a série de crédito e só usa cache de B nas falhas de B', async () => {
  let mode = 'account-a'
  const s = createCodexMetadataService({ read: () => query(mode), cacheMs: 0 })
  const history = vi.fn()
  s.setHistory(history)
  await s.refresh()
  expect(s.catalog().models).toContain('only-a')
  expect(s.getCodexCredits()?.balance).toBe(73)
  for (mode of ['account-empty', 'account-b', 'account-error']) {
    const limits = await s.getLimits()
    expect(limits).toMatchObject([{ percent: 18 }])
    expect(s.getCodexCredits()?.balance).toBe(18)
    expect(s.catalog().models).not.toContain('only-a')
    expect(s.catalog().models.includes('only-b')).toBe(mode !== 'account-empty')
    expect(JSON.stringify([s.catalog(), s.diagnostics(), limits, s.getCodexCredits()])).not.toMatch(/private-|[a-f0-9]{64}/)
  }
  expect(history).toHaveBeenCalledTimes(4)
  expect(history.mock.calls[0][0]).not.toEqual(history.mock.calls[1][0])
  expect(history.mock.calls[1][0]).toEqual(history.mock.calls[2][0])
  expect(s.diagnostics().source).toBe('cache')
  expect(s.catalog().configuredIssue).toEqual({ model: 'second', reason: 'unconfirmed' })
  expect(s.catalog().defaultModel).toBeUndefined()
})

it('assim que o transporte identifica a troca, limpa a conta antes de completar as páginas', async () => {
  const s = createCodexMetadataService({ cacheMs: 0, read: async opts => {
    if (first) return snapshot('a')
    opts?.onAccount?.('b')
    cleared = !s.catalog().models.includes('exclusive-a') && !s.getCodexCredits() && !s.currentLimits().length
    return snapshot('b')
  } })
  let first = true, cleared = false
  await s.refresh()
  first = false
  await s.refresh()
  expect(cleared).toBe(true)
})

it('troca de login entre páginas invalida também a resposta de cotas já recebida', async () => {
  const result = await query('switch')
  expect(result).toEqual({ incomplete: true })
})

it('a chave usada para comparar amostras é efêmera e não é o hash da série financeira', async () => {
  const a = await query()
  expect((await query()).accountHash).toBe(a.accountHash)
  vi.resetModules()
  const fresh = await import('../src/engine/codex/codex-app-server.js')
  const b = await fresh.readCodexMetadata({ bin: process.execPath, args: [fake, ''] })
  expect(b.accountHash).toBeTruthy()
  expect(b.accountHash).not.toBe(a.accountHash)
})

it('modelo configurado presente só na contingência também exige confirmação', async () => {
  const s = createCodexMetadataService({ read: async () => ({ configuredModel: 'gpt-6-sol' }) })
  await s.refresh()
  expect(s.catalog().configuredIssue).toEqual({ model: 'gpt-6-sol', reason: 'unconfirmed' })
})

describe('avisos de conta e validade da leitura', () => {
  it('a descoberta de rota inicial conserva modelos, cotas e créditos', async () => {
    const s = createCodexMetadataService({ read: () => query('account-routing') })
    await s.refresh()
    expect(s.catalog().models).toContain('only-routing')
    expect(s.currentLimits()).toMatchObject([{ percent: 18 }])
    expect(s.getCodexCredits()?.balance).toBe(18)
  })

  it.each(['', 'unknown', 'future'])('aviso %s descarta as páginas em voo e refaz a leitura no mesmo processo', async reason => {
    const result = await query('change-' + reason)
    expect(result.models).toEqual([{ model: 'new' }, { model: 'new' }])
    expect(result.rateLimits).toMatchObject({ rateLimits: { limitId: 'new' } })
  })

  it('agrupa uma rajada de avisos de sessão numa única nova leitura', async () => {
    vi.useFakeTimers()
    try {
      const read = vi.fn().mockResolvedValueOnce(snapshot('a')).mockResolvedValue(snapshot('b'))
      const s = createCodexMetadataService({ read })
      await s.refresh()
      for (let i = 0; i < 100; i++) s.invalidate()
      expect(s.currentLimits()).toEqual([])
      await vi.advanceTimersByTimeAsync(2000)
      expect(s.catalog().models).toContain('exclusive-b')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(read).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('invalidar encerra o processo pendurado antes do timeout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-abort-'))
    const file = join(dir, 'pid')
    const read = vi.fn().mockImplementationOnce(opts =>
      readCodexMetadata({ ...opts, bin: process.execPath, args: [fake, 'hang', file], timeoutMs: 5000 }))
      .mockResolvedValue(snapshot('b'))
    const s = createCodexMetadataService({ read })
    let pid = 0
    try {
      const pending = s.refresh()
      await vi.waitFor(() => { pid = Number(readFileSync(file, 'utf8')) })
      s.invalidate()
      await s.refresh()
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 2500 })
      pid = 0
      await pending
      expect(s.catalog().models).toContain('exclusive-b')
    } finally {
      if (pid) { try { process.kill(pid, 'SIGKILL') } catch { /* já terminou */ } }
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sem resposta mantém só o catálogo identificado até 5 min, sem renovar o prazo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-cache-'))
    try {
      let time = 0
      const timeout = await readCodexMetadata({ bin: process.execPath, args: [fake, 'hang', join(dir, 'pid')], timeoutMs: 200 })
      const pid=Number(readFileSync(join(dir,'pid'),'utf8'))
      await vi.waitFor(()=>expect(()=>process.kill(pid,0)).toThrow(),{timeout:3000})
      const read = vi.fn().mockResolvedValueOnce(snapshot('a')).mockResolvedValue(timeout)
      const s = createCodexMetadataService({ read, now: () => time })
      await s.refresh()
      for (time of [60_000, 299_999]) {
        await s.refresh()
        expect(s.diagnostics()).toMatchObject({ source: 'cache', validUntil: 300_000 })
        expect(s.catalog().models).toContain('exclusive-a')
        expect(s.catalog().catalogConfirmed).toBe(false)
        expect(s.currentLimits()).toEqual([])
        expect(s.getCodexCredits()).toBeUndefined()
      }
      time++
      expect(s.diagnostics().source).toBe('fallback')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('uma resposta sem identidade confirma a lista atual, sem herdar nem emprestar cache', async () => {
    const read = vi.fn().mockResolvedValueOnce(snapshot('a'))
      .mockResolvedValueOnce({ rateLimits: {} })
      .mockResolvedValueOnce({ models: [model('listed')], configuredModel: 'listed', rateLimits: {} })
      .mockResolvedValue({ accountUnanswered: true })
    const s = createCodexMetadataService({ read, cacheMs: 0 })
    await s.refresh()
    await s.refresh()
    expect(s.diagnostics().source).toBe('fallback')
    await s.refresh()
    expect(s.catalog().catalogConfirmed).toBe(true)
    expect(s.catalog().configuredIssue).toBeUndefined()
    expect(s.diagnostics()).toMatchObject({ source: 'live', account: false })
    await s.refresh()
    expect(s.catalog().models).not.toContain('listed')
  })

  it('a mudança do auth.json invalida mesmo dentro do intervalo de atualização', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-stamp-'))
    vi.stubEnv('CODEX_HOME', dir)
    try {
      const file = join(dir, 'auth.json')
      writeFileSync(file, '{}')
      const read = vi.fn().mockResolvedValueOnce(snapshot('a')).mockResolvedValue({ accountUnanswered: true })
      const s = createCodexMetadataService({ read })
      await s.refresh()
      await s.refresh()
      expect(read).toHaveBeenCalledTimes(1)
      writeFileSync(file, '{ }')
      await s.refresh()
      expect(read).toHaveBeenCalledTimes(2)
      expect(s.catalog().models).not.toContain('exclusive-a')
      expect(s.currentLimits()).toEqual([])
    } finally { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('nem linhas válidas confirmam o catálogo se a leitura foi incompleta', async () => {
    const s = createCodexMetadataService({ read: async () => ({
      ...snapshot('a'), incomplete: true, configuredModel: 'missing',
    }) })
    await s.refresh()
    expect(s.catalog().catalogConfirmed).toBe(false)
    expect(s.catalog().configuredIssue?.reason).toBe('unconfirmed')
  })

  it('o primeiro cursor repetido encerra a paginação em dois pedidos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-loop-'))
    try {
      const file = join(dir, 'calls')
      await readCodexMetadata({ bin: process.execPath, args: [fake, 'loop', file] })
      expect(readFileSync(file, 'utf8')).toBe('xx')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

it('C2: uma leitura por rajada de recusas, só outra conta invalida o destino e expiração libera contingência', async () => {
  let now = 0, installation = 'local'
  const read = vi.fn().mockResolvedValueOnce({accountHash:'a',models:[model('a')]}).mockResolvedValue({accountHash:'b',models:[model('b')]})
  const svc = createCodexMetadataService({ now:()=>now, installation:()=>installation, read })
  await svc.refresh()
  const a = svc.selection()
  await Promise.all([svc.afterRefusal(),svc.afterRefusal()])
  await svc.afterRefusal()
  expect(read).toHaveBeenCalledTimes(2)
  const b = svc.selection()
  expect(b.epoch).not.toBe(a.epoch)
  expect(b.catalog.models).toContain('b')
  now = 301000
  expect(svc.selection().catalog.catalogConfirmed).toBe(false)
  installation = 'nova'
  expect(svc.selection().epoch).toBe(b.epoch)
})

it('renovar auth, atualizar a instalação ou invalidar não substitui a conta',async()=>{
  let version='1', account='a'
  const svc=createCodexMetadataService({installation:()=>version,read:async()=>snapshot(account)})
  await svc.refresh()
  const {epoch}=svc.selection(), revision=svc.revision()
  version='2'
  expect(svc.selection()).toMatchObject({epoch,identified:false})
  await svc.refresh()
  svc.invalidate()
  expect(svc.revision()).toBe(revision)
  await svc.refresh()
  expect(svc.selection()).toMatchObject({epoch,identified:true})
  account='b'
  svc.invalidate()
  await svc.refresh()
  expect(svc.selection().epoch).toBe(epoch+1)
})

describe('conta e consultas auxiliares são sinais distintos', () => {
  it.each(['denied','limits','both','config','old'])('%s aproveita só respostas válidas desta leitura', async mode => {
    const partial=await query(mode)
    const read=vi.fn().mockResolvedValueOnce(snapshot(partial.accountHash ?? 'a')).mockResolvedValueOnce(partial)
    const s=createCodexMetadataService({read,cacheMs:0})
    await s.refresh()
    const rev=s.revision()
    await s.refresh()
    expect(s.selection().rejected).toBe(false)
    expect(s.catalog().models).not.toContain('exclusive-a')
    if (mode==='config') {
      expect(s.catalog().models).toContain('actual')
      expect(s.catalog().catalogConfirmed).toBe(true)
    } else expect(s.catalog().catalogConfirmed).toBe(false)
    const failed=mode==='limits'||mode==='both'
    expect(s.limitsUnavailable()).toBe(failed)
    if (mode==='denied'||mode==='config') {
      expect(s.currentLimits()[0]?.percent).toBe(33)
      expect(s.getCodexCredits()?.balance).toBe(49)
    } else {
      expect(s.currentLimits()).toEqual([])
      expect(s.getCodexCredits()).toBeUndefined()
    }
    expect(s.revision()).toBe(rev)
  })
  it('401 consecutivos esperam 1, 2, 4, 8 e no máximo 15 minutos, mesmo com cota válida', async()=>{
    let now=5000, login='a'
    const s=createCodexMetadataService({now:()=>now,installation:()=>login,cacheMs:0,read:async()=>snapshot('a')})
    const a={}, b={}
    await s.refresh()
    for(const minutes of [1,2,4,8,15,15]){
      s.turnDenied(a)
      await s.refresh()
      expect(s.automaticWait(b)).toBeUndefined()
      expect(s.automaticWait(a)).toEqual({reason:'refused',until:now+minutes*60000})
      now+=minutes*60000-1
      expect(s.automaticWait(a)).toBeDefined()
      now++
      expect(s.automaticWait(a)).toBeUndefined()
    }
    s.turnAccepted(a)
    s.turnDenied(a)
    expect(s.automaticWait(a)?.until).toBe(now+60000)
    login='b'
    expect(s.automaticWait(a)).toBeUndefined()
  })
  it('conta ausente segura além do 401 e volta sem precisar da cota',async()=>{
    let now=5000, mode='logout'
    const s=createCodexMetadataService({now:()=>now,cacheMs:0,read:()=>query(mode)})
    const a={}
    s.turnDenied(a)
    await s.refresh()
    now+=65000
    expect(s.automaticWait(a)?.reason).toBe('offline')
    const wake=vi.fn()
    const stop=s.watchAccess(a,wake)
    mode='limits'
    await s.refresh()
    expect(wake).toHaveBeenCalledWith(undefined)
    stop()
    expect(s.automaticWait(a)).toBeUndefined()
    expect(s.selection().rejected).toBe(false)
  })
  it('só uma conta exigida e ausente bloqueia, até nova leitura ou login', async () => {
    let mode = 'logout', installation = 'a'
    const s = createCodexMetadataService({installation:()=>installation, read:()=>query(mode), cacheMs:0})
    const rev=s.revision()
    await s.refresh()
    expect(s.selection().rejected).toBe(true)
    mode='local'
    await s.refresh()
    expect(s.selection().rejected).toBe(false)
    mode='logout'
    await s.refresh()
    expect(s.selection().rejected).toBe(true)
    installation='b'
    expect(s.selection().rejected).toBe(false)
    expect(s.revision()).toBe(rev)
    await s.refresh()
  })
  it('a leitura de cota não redefine o intervalo de autenticação, um turno bem-sucedido sim', async () => {
    const a = {}, b = {}
    let finish!: (s: CodexMetadataSnapshot) => void
    const service = createCodexMetadataService({cacheMs:0, read:()=>new Promise(resolve=>{finish=resolve})})
    service.turnDenied(a)
    const pending=service.refresh()
    await Promise.resolve()
    service.turnDenied(b)
    finish(snapshot('a'))
    await pending
    expect(service.automaticWait(a)).toBeDefined()
    expect(service.automaticWait(b)).toBeDefined()
    service.turnAccepted(b)
    expect(service.automaticWait(b)).toBeUndefined()
    const late=service.refresh()
    await Promise.resolve()
    service.turnAccepted(a)
    finish({authRejected:true})
    await late
    expect(service.selection().rejected).toBe(false)
  })
  it('403 no tamanho de um buffer e resposta de login após o prazo não recusam a conta',async()=>{
    expect(await query('text')).toMatchObject({incomplete:true,rateLimits:expect.any(Object)})
    const slow=await readCodexMetadata({ bin:process.execPath,args:[fake,'late'],timeoutMs:500 })
    expect(slow.authRejected).not.toBe(true)
  })
})

describe('hora anunciada para conferir a conta sem navegador', () => {
  it.each([3, 30, 59])('uma recusa %i s depois da coleta desloca a próxima leitura', async offset => {
    vi.useFakeTimers({ now: 0 })
    const session = {}
    const read = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ authRejected: true })
      .mockResolvedValue({ limitsFailed: true })
    const service = createCodexMetadataService({ read, installation: () => 'mesmo login' })
    const stop = service.startPolling()
    const notice = vi.fn()
    const unwatch = service.watchAccess(session, notice)
    try {
      await vi.advanceTimersByTimeAsync(offset * 1000)
      service.turnDenied(session)
      await service.afterRefusal()
      expect(notice).toHaveBeenLastCalledWith({ reason: 'offline', until: Date.now() + 60_000 })
      await vi.advanceTimersByTimeAsync(59_999)
      expect(read).toHaveBeenCalledTimes(2)
      expect(service.selection().rejected).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(read).toHaveBeenCalledTimes(3)
      expect(notice).toHaveBeenLastCalledWith(undefined)
      expect(service.selection().rejected).toBe(false)
    } finally { unwatch(); stop(); vi.useRealTimers() }
  })

  it.each([0, 3000])('partida sem conta, coleta iniciada %i ms depois da primeira consulta', async lag => {
    vi.useFakeTimers({ now: 0 })
    const read = vi.fn().mockResolvedValue({ authRejected: true })
    const service = createCodexMetadataService({ read, installation: () => 'igual' })
    const notice = vi.fn()
    const unwatch = service.watchAccess({}, notice)
    let stop: (() => void) | undefined
    try {
      if (lag) {
        await service.refresh()
        await vi.advanceTimersByTimeAsync(lag)
      }
      stop = service.startPolling()
      await vi.advanceTimersByTimeAsync(0)
      expect(notice).toHaveBeenLastCalledWith({ reason: 'offline', until: 60_000 })
      await vi.advanceTimersByTimeAsync(59_999 - lag)
      expect(read).toHaveBeenCalledTimes(1)
      // A consulta ainda em andamento não deixa a hora anterior no painel.
      let finish!: (value: CodexMetadataSnapshot) => void
      read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      await vi.advanceTimersByTimeAsync(1)
      expect(read).toHaveBeenCalledTimes(2)
      expect(notice).toHaveBeenLastCalledWith({ reason: 'offline', until: 120_000 })
      await vi.advanceTimersByTimeAsync(1500)
      finish({ authRejected: true })
      await vi.advanceTimersByTimeAsync(0)
      await service.afterRefusal()
      await service.getLimits()
      await vi.advanceTimersByTimeAsync(58_499)
      expect(read).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(read).toHaveBeenCalledTimes(3)
      expect(notice).toHaveBeenLastCalledWith({ reason: 'offline', until: 180_000 })
      stop()
      stop = undefined
      await vi.advanceTimersByTimeAsync(120_000)
      expect(read).toHaveBeenCalledTimes(3)
    } finally { unwatch(); stop?.(); vi.useRealTimers() }
  })
})
