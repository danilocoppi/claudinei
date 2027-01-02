/**
 * O anel de quem espera, pintado uma vez. `box-shadow` não anda sozinho no compositor: cada passo de
 * cada anel refazia estilo, pintura e camadas da página inteira, e a página rodava a 60 quadros por
 * segundo por causa dele. Aqui os quadros que a animação já tem, com a mesma sombra e a mesma
 * transparência, ficam lado a lado numa tira, e a animação só desloca a tira.
 *
 * Os dois anéis do cartão entram juntos: com um atrasado de meio ciclo, o par se repete na metade do
 * tempo, e a tira tem 20 quadros em vez de 80.
 */
export interface Film { remove(): void }

/** O anel abre 9 px; a folga de 10 não corta a borda suavizada. */
const GAP = 10
/** Distância entre os quadros, em pontos da tela. A suavização dos cantos muda com a posição do desenho dentro do
 * bloco que o navegador pinta: em múltiplos de 64 ela sai igual à do anel solto; em 68, não. */
const PITCH = 64
/** Em densidade 2 os cantos já não saem iguais, e a tira gastaria quatro vezes mais memória: fica o CSS. */
const DENSITY = 1.5
/** Pontos da tela por tira: cartão grande demais também fica com o CSS. */
const LIMIT = 1_500_000

/** Os quadros já amostrados de cada anel: `boxShadow` e `opacity`, um por passo. */
export function sonarFilm(root: HTMLElement, rings: readonly [Animation, Animation], step: number): Film | undefined {
  if (!CSS.supports('overflow-clip-margin', '10px')) return
  const [first, second] = rings.map((a) => a.effect as KeyframeEffect)
  const time = first.getTiming(), count = first.getKeyframes().length - 1
  const shift = Math.round((Number(second.getTiming().delay) - Number(time.delay)) / step)
  if (count < 2 || second.getKeyframes().length !== count + 1 || shift < 0 || shift >= count) return
  const length = shift * 2 === count ? shift : count
  const { offsetWidth: w, offsetHeight: h } = root, ratio = window.devicePixelRatio || 1
  const cell = Math.ceil((h + 2 * GAP) * ratio / PITCH) * PITCH / ratio
  if (!w || !h || ratio > DENSITY || (w + 2 * GAP) * cell * length * ratio * ratio > LIMIT) return

  const strip = first.target as HTMLElement, tracks = [first.getKeyframes(), second.getKeyframes()], cells = document.createDocumentFragment()
  for (let i = 0; i < length; i++) for (const [track, at] of [[tracks[0], i], [tracks[1], (i - shift + count) % count]] as const) {
    const pose = document.createElement('b')
    pose.style.cssText = `top:${i * cell}px;box-shadow:${track[at].boxShadow};opacity:${track[at].opacity}`
    cells.append(pose)
  }
  root.style.setProperty('--ring', getComputedStyle(strip).borderRadius)
  root.classList.add('sonar--film')
  strip.replaceChildren(cells)
  first.setKeyframes(Array.from({ length: count + 1 }, (_, i) => ({ offset: i / count, easing: 'steps(1, end)', transform: `translateY(${-(i % length) * cell}px)` })))
  second.setKeyframes([])
  return { remove() {
    strip.replaceChildren()
    root.classList.remove('sonar--film')
    root.style.removeProperty('--ring')
    first.setKeyframes(tracks[0])
    second.setKeyframes(tracks[1])
  } }
}
