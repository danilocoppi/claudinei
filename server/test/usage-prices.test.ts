import { describe, it, expect } from 'vitest'
import { costUsd, priceFor } from '../src/usage-index/prices.js'

describe('priceFor', () => {
  it('casa pelo prefixo mais longo', () => {
    expect(priceFor('claude-opus-5-5')).toEqual({ input: 4, output: 20, cacheRead: 0.2 })
    expect(priceFor('claude-opus-5')).toEqual({ input: 5, output: 25, cacheRead: 0.5 })
    expect(priceFor('claude-opus-5-5[1m]')).toEqual({ input: 4, output: 20, cacheRead: 0.2 })
    expect(priceFor('claude-opus-5-5-20261101')).toEqual({ input: 4, output: 20, cacheRead: 0.2 })
    expect(priceFor('claude-haiku-4-5-20251001')).toEqual({ input: 1, output: 5, cacheRead: 0.1 })
    expect(priceFor('claude-opus-4-8')).toEqual({ input: 5, output: 25, cacheRead: 0.5 })
  })
  it('todos os modelos do índice desta máquina têm preço', () => {
    for (const m of ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-2',
      'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5']) expect(priceFor(m), m).not.toBeNull()
    expect(priceFor('claude-fable-5-2')).toEqual({ input: 8, output: 40, cacheRead: 0.2 })
    expect(priceFor('claude-fable-5-1')).toEqual({ input: 10, output: 50, cacheRead: 0.25 })
    expect(priceFor('claude-sonnet-5-5')).toEqual({ input: 2, output: 10, cacheRead: 0.1 })
    expect(priceFor('claude-haiku-5-5')).toEqual({ input: 0.1, output: 0.5, cacheRead: 0.01 })
  })
  it('os 5.6 têm preço próprio, e não o do Opus 5 e do Sonnet 5', () => {
    for (const id of ['claude-opus-5-6', 'claude-opus-5-6[1m]']) expect(priceFor(id), id).toEqual({ input: 4, output: 20, cacheRead: 0.2 })
    expect(priceFor('claude-sonnet-5-6')).toEqual({ input: 2, output: 10, cacheRead: 0.1 })
  })
  it('sem preço: outros fornecedores e desconhecidos', () => {
    for (const m of ['gpt-6-astra', 'desconhecido', '', 'claude-', 'claude-opus-9']) expect(priceFor(m), m).toBeNull()
  })
})

describe('costUsd', () => {
  it('1M de cada no Opus 5.5', () => {
    const c = costUsd({ input: 1e6, output: 1e6, cacheRead: 1e6, write5m: 1e6, write1h: 1e6 }, { input: 4, output: 20, cacheRead: 0.2 })
    expect(c).toEqual({ input: 4, output: 20, read: 0.2, write: 5 + 8, total: 4 + 20 + 0.2 + 13 })
  })
})
