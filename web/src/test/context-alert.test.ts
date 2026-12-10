import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { bannerStep, crossedStep, formatSteps, meterTone, parseSteps, readDismissed, tokenLevel, writeDismissed } from '../contextAlert'

const PADRAO = { steps: [200_000, 400_000, 600_000] }

describe('crossedStep', () => {
  it('a maior faixa já cruzada; 0 abaixo da primeira ou sem dado', () => {
    expect(crossedStep(199_999, PADRAO.steps)).toBe(0)
    expect(crossedStep(200_000, PADRAO.steps)).toBe(200_000)
    expect(crossedStep(450_000, PADRAO.steps)).toBe(400_000)
    expect(crossedStep(2_000_000, PADRAO.steps)).toBe(600_000)
    expect(crossedStep(undefined, PADRAO.steps)).toBe(0)
    expect(crossedStep(Number.NaN, PADRAO.steps)).toBe(0)
    expect(crossedStep(-5, PADRAO.steps)).toBe(0)
  })
  it('lista vazia desliga', () => {
    expect(crossedStep(900_000, [])).toBe(0)
  })
  it('não depende da ordem recebida', () => {
    expect(crossedStep(450_000, [600_000, 200_000, 400_000])).toBe(400_000)
  })
})

describe('tokenLevel', () => {
  it('primeira faixa amarela, da segunda em diante vermelha', () => {
    expect(tokenLevel(199_999, PADRAO)).toBe('none')
    expect(tokenLevel(200_000, PADRAO)).toBe('warn')
    expect(tokenLevel(400_000, PADRAO)).toBe('danger')
    expect(tokenLevel(700_000, PADRAO)).toBe('danger')
    expect(tokenLevel(undefined, PADRAO)).toBe('none')
  })
  it('uma faixa só é amarela; lista vazia desliga', () => {
    expect(tokenLevel(900_000, { steps: [300_000] })).toBe('warn')
    expect(tokenLevel(900_000, { steps: [] })).toBe('none')
  })
})

describe('meterTone', () => {
  it('o mais grave entre % da janela e faixas', () => {
    expect(meterTone(20, 200_000, PADRAO)).toBe('warn')
    expect(meterTone(90, 10_000, PADRAO)).toBe('danger')
    expect(meterTone(70, 450_000, PADRAO)).toBe('danger')
    expect(meterTone(65, 250_000, PADRAO)).toBe('warn')
    expect(meterTone(30, 100_000, PADRAO)).toBe('ok')
    expect(meterTone(30, 900_000, { steps: [] })).toBe('ok')
  })
})

describe('bannerStep', () => {
  it('só mostra faixa acima da dispensada', () => {
    expect(bannerStep(200_000, 0)).toBe(200_000)
    expect(bannerStep(200_000, 200_000)).toBe(0)
    expect(bannerStep(400_000, 200_000)).toBe(400_000)
    expect(bannerStep(600_000, 400_000)).toBe(600_000)
    expect(bannerStep(200_000, 400_000)).toBe(0)
    expect(bannerStep(0, 0)).toBe(0)
  })
})

describe('parseSteps', () => {
  it('aceita k e M, com ou sem espaço, e ordena', () => {
    expect(parseSteps('200k, 400k, 1M')).toEqual([200_000, 400_000, 1_000_000])
    expect(parseSteps('1M,200K , 350000')).toEqual([200_000, 350_000, 1_000_000])
    expect(parseSteps('1.5M')).toEqual([1_500_000])
    expect(parseSteps('250 k')).toEqual([250_000])
  })
  it('vazio desliga', () => {
    expect(parseSteps('')).toEqual([])
    expect(parseSteps('  ')).toEqual([])
  })
  it('formato inválido, zero, repetido ou mais de 6 → null', () => {
    for (const s of ['abc', '200x', '-200k', '0', '0k', '200k, 200k', '200k,,400k', '1k,2k,3k,4k,5k,6k,7k', '1.2345k'])
      expect(parseSteps(s)).toBeNull()
  })
})

describe('formatSteps', () => {
  it('escreve de volta sem perder valor', () => {
    expect(formatSteps([200_000, 400_000, 1_000_000])).toBe('200k, 400k, 1M')
    expect(formatSteps([1_500_000, 150_500])).toBe('1500k, 150500')
    expect(formatSteps([])).toBe('')
    for (const steps of [[200_000, 1_500_000], [150_500, 3_000_000]]) expect(parseSteps(formatSteps(steps))).toEqual(steps)
  })
})

describe('dispensado no localStorage', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('grava a faixa, lê e remove com 0', () => {
    writeDismissed('s1', 400_000)
    expect(localStorage.getItem('claudinei.ctxAlert.s1')).toBe('400000')
    expect(readDismissed('s1')).toBe(400_000)
    expect(readDismissed('s2')).toBe(0)
    writeDismissed('s1', 0)
    expect(localStorage.getItem('claudinei.ctxAlert.s1')).toBeNull()
    expect(readDismissed('s1')).toBe(0)
  })
  it('valor lixo (ou o formato antigo warn/danger) vira 0', () => {
    for (const v of ['banana', 'warn', 'danger', '-3', '1.5']) {
      localStorage.setItem('claudinei.ctxAlert.s1', v)
      expect(readDismissed('s1')).toBe(0)
    }
  })
  it('localStorage lançando não quebra', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('bloqueado') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('cheio') })
    expect(readDismissed('s1')).toBe(0)
    expect(() => writeDismissed('s1', 200_000)).not.toThrow()
  })
})
