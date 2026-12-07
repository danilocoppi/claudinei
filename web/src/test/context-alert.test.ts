import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { bannerLevel, meterTone, readDismissed, tokenLevel, writeDismissed } from '../contextAlert'

const PADRAO = { warn: 200_000, danger: 400_000 }

describe('tokenLevel', () => {
  it('degraus no padrão 200k/400k', () => {
    expect(tokenLevel(199_999, PADRAO)).toBe('none')
    expect(tokenLevel(200_000, PADRAO)).toBe('warn')
    expect(tokenLevel(400_000, PADRAO)).toBe('danger')
    expect(tokenLevel(undefined, PADRAO)).toBe('none')
    expect(tokenLevel(Number.NaN, PADRAO)).toBe('none')
    expect(tokenLevel(-5, PADRAO)).toBe('none')
  })
  it('0 desliga o degrau', () => {
    expect(tokenLevel(500_000, { warn: 0, danger: 0 })).toBe('none')
    expect(tokenLevel(250_000, { warn: 0, danger: 300_000 })).toBe('none')
    expect(tokenLevel(350_000, { warn: 0, danger: 300_000 })).toBe('danger')
  })
})

describe('meterTone', () => {
  it('o mais grave entre % da janela e tokens', () => {
    expect(meterTone(20, 200_000, PADRAO)).toBe('warn')
    expect(meterTone(90, 10_000, PADRAO)).toBe('danger')
    expect(meterTone(70, 450_000, PADRAO)).toBe('danger')
    expect(meterTone(30, 100_000, PADRAO)).toBe('ok')
  })
})

describe('bannerLevel', () => {
  it('só mostra degrau mais grave que o dispensado', () => {
    expect(bannerLevel('warn', 'none')).toBe('warn')
    expect(bannerLevel('warn', 'warn')).toBe('none')
    expect(bannerLevel('danger', 'warn')).toBe('danger')
    expect(bannerLevel('warn', 'danger')).toBe('none')
    expect(bannerLevel('none', 'none')).toBe('none')
  })
})

describe('dispensado no localStorage', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('grava, lê e remove com none', () => {
    writeDismissed('s1', 'warn')
    expect(readDismissed('s1')).toBe('warn')
    expect(readDismissed('s2')).toBe('none')
    writeDismissed('s1', 'none')
    expect(localStorage.getItem('claudinei.ctxAlert.s1')).toBeNull()
    expect(readDismissed('s1')).toBe('none')
  })
  it('valor lixo vira none', () => {
    localStorage.setItem('claudinei.ctxAlert.s1', 'banana')
    expect(readDismissed('s1')).toBe('none')
  })
  it('localStorage lançando não quebra', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('bloqueado') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('cheio') })
    expect(readDismissed('s1')).toBe('none')
    expect(() => writeDismissed('s1', 'warn')).not.toThrow()
  })
})
