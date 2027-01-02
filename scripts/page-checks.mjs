// Conferências que valem para qualquer tela: contraste, largura, alvo de toque, foco e o que está à vista.
export const THEMES = ['dark-fun', 'light-fun', 'slate-pro', 'paper-zen', 'nord', 'solarized-dark', 'phosphor', 'sepia', 'high-contrast', 'console', 'mare', 'midnight-ocean', 'circuito', 'surto', 'relevo', 'mochi', 'pitanga', 'grafite', 'amber-vt', 'matcha', 'arcade', 'caderno', 'veludo']
// Texto abaixo de 4,5:1 (3:1 no grande), já com as camadas translúcidas de trás. Botão cheio e
// amostra de tema ficam de fora: o fundo deles é um degradê, ou é o assunto. No endereço do navegador,
// o que se lê é a camada por cima, e o campo transparente só tem o valor.
export const faint = scope => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgba = c => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
  const over = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3])).concat(1)
  const light = c => { const [r, g, b] = c.map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b }
  const base = rgba(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#000'), bad = new Set()
  for (const e of document.querySelectorAll(scope + ', ' + scope + ' *')) {
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || !e.checkVisibility({ opacityProperty: true }) || e.closest('.ap-swatch, .told, option, :disabled, [aria-hidden=true]:not(.browser-addr__shown), .browser-head__addr:not(:focus), .agent-face, canvas')) continue
    const layers = []; let image = false, alpha = 1
    for (let n = e; n; n = n.parentElement) { const s = getComputedStyle(n); alpha *= +s.opacity; if (/gradient/.test(s.backgroundImage) && n !== document.body && n !== document.documentElement) { image = true; break } const c = rgba(s.backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break }
    if (image) continue
    const back = layers.reverse().reduce((b, c) => over(c, b), base), s = getComputedStyle(e), ink = rgba(s.color), front = over([ink[0], ink[1], ink[2], ink[3] * alpha], back)
    const [x, y] = [light(front), light(back)].sort((a, b) => b - a), ratio = (x + .05) / (y + .05), big = parseFloat(s.fontSize) >= 24 || parseFloat(s.fontSize) >= 18.6 && +s.fontWeight >= 600
    if (ratio < (big ? 3 : 4.5)) bad.add([(e.className?.toString() || e.tagName).slice(0, 30), e.textContent.trim().slice(0, 22), ratio.toFixed(2)].join(' | '))
  }
  return [...bad].slice(0, 8)
}
export const wide = scope => { const root = document.querySelector(scope), out = []; if (document.documentElement.scrollWidth > innerWidth) out.push('página'); for (const e of root.querySelectorAll('*')) { const r = e.getBoundingClientRect(); if (r.width && r.right > innerWidth + 1 && e.checkVisibility() && !(() => { for (let n = e.parentElement; n; n = n.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(n).overflowX)) return true })()) out.push((e.className || e.tagName).toString().slice(0, 40)) } return [...new Set(out)].slice(0, 5) }
// Alvo de toque: 40 px de altura, contando o rótulo em volta de uma caixa de marcar. Link no meio do texto fica de fora.
export const small = scope => [...document.querySelectorAll(`${scope} :is(button, summary, select, input, a[href])`)].filter(e => e.checkVisibility() && !e.disabled && !e.matches('p a, li a, .rc-link')).map(e => e.matches('input[type=checkbox], input[type=radio]') ? e.closest('label') ?? e : e).filter(e => e.getBoundingClientRect().height < 39.5).map(e => (e.className || e.tagName).toString().slice(0, 30) + ' ' + Math.round(e.getBoundingClientRect().height)).slice(0, 6)
// O Tab percorre a tela e cada parada se vê.
export async function tabs(page, scope, count) {
  const lost = []
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('Tab')
    const at = await page.evaluate(scope => { const e = document.activeElement; if (!e?.closest(scope)) return null; const s = getComputedStyle(e), ring = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 || s.boxShadow !== 'none'; const r = e.getBoundingClientRect(), x = r.left + Math.min(r.width / 2, 30), y = (r.top + r.bottom) / 2; return [(e.className || e.tagName).toString().slice(0, 30), ring || e.matches('input[type=checkbox], input[type=radio], select'), r.bottom > 0 && r.top < innerHeight && !!document.elementFromPoint(x, y)?.closest(scope)] }, scope)
    if (at && (!at[1] || !at[2])) lost.push(at.join(' '))
  }
  return [...new Set(lost)]
}
// Botões cheios à vista: a ação principal é uma só.
export const filled = scope => [...document.querySelectorAll(scope + ' button')].filter(b => b.checkVisibility() && /gradient/.test(getComputedStyle(b).backgroundImage) && !b.closest('.ap-swatch, .ap-accent')).map(b => b.textContent.trim())
// À vista de verdade: inteiro na tela e sem nada por cima do meio dele.
export const inView = e => { const r = e.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (e.contains(at) || at.contains(e)) && r.top >= 0 && r.bottom <= innerHeight }
// O gesto caiu na janela em que nada decide? Anotado no instante dele: perguntar depois já é outro momento, e com a
// página lenta um gesto que chegou tarde (e decidiu, como deve) passava por protegido, ou o contrário.
export const watchGestures = page => page.addInitScript(() => {
  const note = e => { if (e.type === 'click' || e.key === 'Enter') window.gestureCaught = !!document.querySelector('[data-settling]') }
  addEventListener('keydown', note, true); addEventListener('click', note, true)
})
export const caught = page => page.evaluate(() => window.gestureCaught)
