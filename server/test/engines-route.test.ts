import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { codexMetadata } from '../src/engine/codex/codex-metadata.js'
import { buildApp } from '../src/app.js'
import { openDb } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import '../src/engine/index.js'

let app: Awaited<ReturnType<typeof buildApp>>
beforeEach(async () => {
  for (const id of ['CLAUDE', 'CODEX', 'KIMI', 'OPENCODE']) vi.stubEnv('CLAUDINEI_' + id + '_BIN', '/nao/existe/' + id)
  vi.stubEnv('KIMI_CODE_HOME', '/nao/existe/kimi')
  vi.spyOn(codexMetadata, 'refresh').mockResolvedValue()
  const db = openDb(':memory:')
  const manager = createSessionManager({ db, broadcast: () => {} })
  app = await buildApp({ config: loadConfig({}), db, manager })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

describe('GET /api/engines', () => {
  it('lista claude e codex com metadados + capabilities', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/engines' })
    expect(res.statusCode).toBe(200)
    const engines = res.json() as any[]
    const byId = Object.fromEntries(engines.map((e) => [e.id, e]))
    expect(byId.claude.label).toBeTruthy()
    expect(byId.claude.chat).toEqual({rest:false,steerReceipt:false})
    expect(byId.codex.chat).toEqual({rest:true,steerReceipt:true,interactive:false})
    expect(byId.opencode.chat).toEqual({rest:true,steerReceipt:true})
    for(const id of ['kimi','copilot'])expect(byId[id].chat).toEqual({rest:true,steerReceipt:false})
    expect(byId.claude.icon).toBeTruthy()
    expect(byId.claude.models).not.toContain('fable')
    expect(byId.claude.slashSource).toBe('protocol')
    expect(byId.codex.label).toBeTruthy()
    expect(codexMetadata.refresh).toHaveBeenCalled()
    expect(byId.codex.models).toContain('gpt-6.1-sol')
    expect(byId.codex.efforts).toContain('xhigh')
    expect(byId.codex.permissions).toEqual([])
    expect(byId.codex.slashSource).toBe('curated')
    expect(byId.codex.slashCommands.length).toBeGreaterThan(0)
  })
})

describe('GET /api/engines — ordem de exibição', () => {
  it('ordem canônica (claude, codex, kimi, opencode) com as NÃO instaladas por último', async () => {
    const prev = { codex: process.env.CLAUDINEI_CODEX_BIN, kimi: process.env.CLAUDINEI_KIMI_BIN }
    // codex e kimi ausentes → devem cair para o fim, preservando a ordem entre si
    process.env.CLAUDINEI_CODEX_BIN = `/nao/existe/codex-${Date.now()}`
    process.env.CLAUDINEI_KIMI_BIN = `/nao/existe/kimi-${Date.now()}`
    try {
      const engines = (await app.inject({ method: 'GET', url: '/api/engines' })).json() as any[]
      const instaladas = engines.filter((e) => e.available !== false).map((e) => e.id)
      const ausentes = engines.filter((e) => e.available === false).map((e) => e.id)
      // as ausentes ficam DEPOIS de todas as instaladas
      expect(engines.map((e) => e.id)).toEqual([...instaladas, ...ausentes])
      // e a ordem canônica se mantém dentro de cada grupo (sort estável)
      expect(ausentes.filter((id) => id === 'codex' || id === 'kimi')).toEqual(['codex', 'kimi'])
    } finally {
      for (const [k, v] of [['CLAUDINEI_CODEX_BIN', prev.codex], ['CLAUDINEI_KIMI_BIN', prev.kimi]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v
      }
    }
  })

  it('sem nenhuma ausente, vale a ordem do registry', async () => {
    const engines = (await app.inject({ method: 'GET', url: '/api/engines' })).json() as any[]
    const ids = engines.map((e) => e.id)
    const canonica = ['claude', 'codex', 'kimi', 'opencode', 'copilot', 'antigravity', 'grok', 'kiro',
      'pi', 'muse', 'fx', 'cursor', 'gemini', 'qwen', 'cline', 'goose', 'vibe']
    expect(engines.filter(e=>e.acp).map(e=>e.id).sort()).toEqual(canonica.slice(4).sort())
    // compara só as que estão no mesmo grupo de disponibilidade do claude
    const instaladas = engines.filter((e) => e.available !== false).map((e) => e.id)
    expect(instaladas).toEqual(canonica.filter((id) => instaladas.includes(id)))
    expect(ids.length).toBe(canonica.length)
  })
})

describe('GET /api/engines — disponibilidade da CLI', () => {
  it('engine com binário inexistente vem com available:false; instalada vem true', async () => {
    const prev = process.env.CLAUDINEI_OPENCODE_BIN
    process.env.CLAUDINEI_OPENCODE_BIN = `/nao/existe/opencode-${Date.now()}` // chave única fura o cache
    try {
      const res = await app.inject({ method: 'GET', url: '/api/engines' })
      const byId = Object.fromEntries((res.json() as any[]).map((e) => [e.id, e]))
      expect(byId.opencode.available).toBe(false)
      expect(byId.opencode.installHint).toContain('opencode')
      expect(typeof byId.claude.available).toBe('boolean')
    } finally {
      if (prev === undefined) delete process.env.CLAUDINEI_OPENCODE_BIN
      else process.env.CLAUDINEI_OPENCODE_BIN = prev
    }
  })
})

it('publica só a confiança para o seletor e reserva a origem e idade para o diagnóstico', async () => {
  const engines = (await app.inject('/api/engines')).json()
  for (const e of engines) {
    expect(e.catalogConfirmed).toBe(false)
    for (const key of ['account', 'accountHash', 'source', 'checked', 'readAt', 'ageMs', 'validUntil']) expect(e).not.toHaveProperty(key)
  }
  const diag = (await app.inject('/api/engine-diagnostics')).json()
  expect(diag.find((e: any) => e.id === 'codex')).toMatchObject({ source: 'fallback', ageMs: null, readAt: null })
  expect(diag.find((e: any) => e.id === 'claude')).toMatchObject({ source: 'fallback' })
})

it('não ressuscita o padrão nem os esforços embutidos com autenticação recusada', async () => {
  vi.spyOn(codexMetadata, 'catalog').mockReturnValue({ models: [''], efforts: ['auto'], catalogConfirmed: false })
  const codex = (await app.inject('/api/engines')).json().find((e: any) => e.id === 'codex')
  expect(codex).not.toHaveProperty('defaultModel')
  expect(codex).not.toHaveProperty('modelOptions')
})

it('reavalia a origem dentro do cache de versões e não expõe a identidade da CLI', async () => {
  const first = await app.inject('/api/engine-diagnostics')
  expect(first.statusCode).toBe(200)
  vi.spyOn(codexMetadata, 'diagnostics').mockReturnValue({
    account: true, source: 'cache', checked: 120, readAt: 100, validUntil: 300100, liveCatalog: false, ageMs: 20,
  })
  const diag = (await app.inject('/api/engine-diagnostics')).json().find((e: any) => e.id === 'codex')
  expect(diag).toMatchObject({ source: 'cache', ageMs: 20, account: true })
  expect(Object.keys(diag).sort()).toEqual(['account','ageMs','checked','id','liveCatalog','ptraceScope','readAt','source','unknown','validUntil','version'])
})

it('S5 diagnóstico distingue Yama desligado, restrito e desconhecido',async()=>{
  const {ptraceScope}=await import('../src/routes/engines.js')
  for(const mode of [0,1,2,3])expect(ptraceScope(()=>mode+'\n')).toBe(mode)
  expect(ptraceScope(()=>'')).toBeNull()
  expect(ptraceScope(()=>{throw Error()})).toBeNull()
  const reply=(await app.inject('/api/engine-diagnostics')).json()
  expect(reply[0]).toHaveProperty('ptraceScope',ptraceScope())
})

it('mostra a versão do pacote instalado antes de executar qualquer verificação',async()=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const dir=mkdtempSync(tmpdir()+'/cli-')
  try{
    writeFileSync(dir+'/package.json',JSON.stringify({name:'@anthropic-ai/claude-code',version:'3.4.5'}))
    writeFileSync(dir+'/claude','#!/bin/sh\nexit 1',{mode:0o700})
    vi.stubEnv('CLAUDINEI_CLAUDE_BIN',dir+'/claude')
    const list=(await app.inject('/api/engines')).json()
    expect(list.find((e:any)=>e.id==='claude').version).toBe('3.4.5')
  }finally{rmSync(dir,{recursive:true,force:true})}
})
