import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sonarFilm } from '../sonarFilm'

/**
 * A tira do anel (sonarFilm.ts): os mesmos quadros, pintados uma vez, e uma animação que só desloca.
 * O jsdom não anima: aqui ficam a conta dos quadros, os limites e a volta ao CSS. O desenho, ponto a
 * ponto, é conferido no navegador por scripts/verify-indicator-motion.mjs.
 */
const STEPS = 40
const track = Array.from({ length: STEPS + 1 }, (_, i) => ({ offset: i / STEPS, easing: 'steps(1)', boxShadow: `rgb(1, 2, 3) 0px 0px 0px ${i}px`, opacity: String(1 - i / STEPS) }))
function setup({ width = 260, height = 48, delay = 1000, ratio = 1, frames = track } = {}) {
  vi.stubGlobal('devicePixelRatio', ratio)
  const root = document.createElement('span')
  root.className = 'sonar'
  Object.defineProperties(root, { offsetWidth: { value: width }, offsetHeight: { value: height } })
  document.body.replaceChildren(root)
  const ring = (late: number) => {
    const target = document.createElement('i')
    root.append(target)
    let now = frames as Keyframe[]
    return { effect: { target, getTiming: () => ({ duration: 2000, delay: late }), getKeyframes: () => now, setKeyframes: (next: Keyframe[]) => { now = next } } } as unknown as Animation
  }
  const rings = [ring(0), ring(delay)] as const
  const keyframes = (i: number) => (rings[i].effect as KeyframeEffect).getKeyframes()
  return { root, rings, keyframes, film: sonarFilm(root, rings, 50) }
}
beforeEach(() => vi.stubGlobal('CSS', { supports: () => true }))
afterEach(() => vi.unstubAllGlobals())

describe('sonarFilm', () => {
  it('com um anel atrasado de meio ciclo, vinte quadros bastam, cada um com a pose dos dois', () => {
    const { root, keyframes } = setup(), cells = [...root.querySelectorAll('b')]
    expect(cells).toHaveLength(40)
    for (let i = 0; i < 20; i++) {
      const [first, second] = cells.slice(i * 2, i * 2 + 2)
      expect([first.style.top, second.style.top]).toEqual([`${i * 128}px`, `${i * 128}px`])
      // O segundo nasceu vinte passos depois: está meio ciclo atrás do primeiro.
      expect([first.style.boxShadow, second.style.boxShadow]).toEqual([track[i].boxShadow, track[(i + 20) % 40].boxShadow])
      expect([first.style.opacity, second.style.opacity]).toEqual([track[i].opacity, track[(i + 20) % 40].opacity])
    }
    expect(root.classList.contains('sonar--film')).toBe(true)
    // A mesma cadência: 40 passos no ciclo de sempre, percorrendo a tira duas vezes.
    expect(keyframes(0).map((f) => [f.offset, f.easing, f.transform])).toEqual(track.map((f, i) => [f.offset, 'steps(1, end)', `translateY(${-(i % 20) * 128}px)`]))
    expect(keyframes(1)).toEqual([])
  })

  it('com outro atraso, a tira tem o ciclo inteiro', () => {
    const { root, keyframes } = setup({ delay: 500 })
    expect(root.querySelectorAll('b')).toHaveLength(80)
    expect(keyframes(0).at(-2)?.transform).toBe(`translateY(${-39 * 128}px)`)
  })

  it.each([[1, 48], [1.25, 47], [1.5, 61], [1, 120]])('densidade %s, altura %s: de um quadro ao outro há um múltiplo de 64 pontos da tela, e o anel cabe', (ratio, height) => {
    const { root } = setup({ ratio, height }), top = parseFloat((root.querySelectorAll('b')[2] as HTMLElement).style.top)
    expect(top).toBeGreaterThanOrEqual(height + 20)
    expect(top * ratio % 64).toBeCloseTo(0)
  })

  it.each<[string, Parameters<typeof setup>[0]]>([
    ['densidade 2, em que os cantos não sairiam iguais', { ratio: 2 }],
    ['tira grande demais para a memória', { width: 900 }],
    ['cartão sem medida', { width: 0 }],
    ['anel ainda sem os quadros amostrados', { frames: [] }],
  ])('%s: fica como está', (_name, options) => {
    const { root, film, keyframes } = setup(options)
    expect([film, root.className, root.querySelectorAll('b').length]).toEqual([undefined, 'sonar', 0])
    expect(keyframes(0)).toBe(options?.frames ?? track)
  })

  it('navegador que não sabe deixar a margem passar fica com o CSS', () => {
    vi.stubGlobal('CSS', { supports: () => false })
    expect(setup().film).toBeUndefined()
  })

  it('desfazer devolve os quadros, as classes e os dois anéis', () => {
    const { root, film, keyframes } = setup()
    film!.remove()
    expect([root.className, root.getAttribute('style') || '', root.querySelectorAll('b').length, root.querySelectorAll('i').length]).toEqual(['sonar', '', 0, 2])
    expect([keyframes(0), keyframes(1)]).toEqual([track, track])
  })
})
