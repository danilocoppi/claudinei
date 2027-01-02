// O anel de quem espera, pintado uma vez (web/src/sonarFilm.ts): cada passo tem de ser, ponto a ponto, o do CSS.
// Duas páginas iguais, uma com a tira e outra sem, com o CSS e o motor de movimento de verdade. Sem servidor.
//
//   node scripts/verify-sonar-film.mjs [--out=PASTA]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, ''), out = process.argv.find(a => a.startsWith('--out='))?.slice(6)
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core')
const bundle = (await createRequire(repo + '/package.json')('esbuild').build({ entryPoints: [repo + '/web/src/indicatorMotion.ts'], bundle: true, format: 'iife', globalName: 'IndicatorMotion', write: false })).outputFiles[0].text
const css = await readFile(repo + '/web/src/styles.css', 'utf8')
// A densidade é a da tela de verdade: a emulada pinta por outro caminho, e borra as posições quebradas.
const open = {}, launch = density => open[density] ??= chromium.launch({ args: ['--disable-gpu', '--force-device-scale-factor=' + density, '--window-size=900,500'], ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }), headless: true })
const errors = [], done = []
if (out) await mkdir(out, { recursive: true })

// Em posição inteira o desenho tem de sair igual. Na quebrada, uma camada deslocada costuma borrar.
const WHOLE = [[30, 30, 261, 48], [30, 110, 240, 47], [320, 30, 200, 61]]
const CARDS = [[30, 30, 261, 48], [30.4, 110.5, 261, 48], [320.25, 30.3, 240.6, 47.5], [320.5, 110.7, 200, 61.25]]
const cards = list => list.map(([x, y, w, h]) => `<div class="term-card waiting card" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"><span class="sonar"><i></i><i></i></span></div>`).join('')
async function make(film, { theme = 'dark-fun', density = 1, list = CARDS, extra = '', style = '' } = {}) {
  const context = await (await launch(density)).newContext({ viewport: null }), page = await context.newPage()
  page.on('pageerror', e => errors.push(e.message))
  await page.setContent(`<html data-theme="${theme}" data-motion="full"><style>${css}</style><style>body{margin:0}.card{position:absolute;box-sizing:border-box}${style}</style><div class="box">${cards(list)}</div>${extra}`)
  // Sem a margem do recorte, o produto fica com os anéis do CSS: é a referência.
  if (!film) await page.evaluate(() => { CSS.supports = () => false })
  await page.addScriptTag({ content: bundle })
  await page.evaluate(() => { window.stop = IndicatorMotion.installIndicatorMotion() })
  return page
}
const filmed = (page, n = CARDS.length) => page.waitForFunction(n => document.querySelectorAll('.sonar--film').length === n, n)
const sampled = page => page.waitForFunction(() => document.getAnimations().length > 0 && document.getAnimations().every(a => a.effect.getKeyframes().length === 41))
// Parar e só então escolher o passo: o compositor ainda mostraria o quadro em que a pausa o pegou.
const at = (page, i) => page.evaluate(async t => { const all = document.getAnimations(); for (const a of all) if (a.playState !== 'paused') a.pause(); await Promise.all(all.map(a => a.ready)); for (const a of all) a.currentTime = t }, 2000 + i * 50 + 10)
const photo = page => page.screenshot({ clip: { x: 0, y: 0, width: 620, height: 210 } })
const play = page => page.evaluate(() => { for (const a of document.getAnimations()) a.play() })
// A maior diferença de um canal, de 255, e quantos pontos passam de 3: até aí é o arredondamento
// de somar duas transparências, numa camada só ou em duas.
const compare = (page, a, b) => page.evaluate(async shots => {
  const read = async s => { const m = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), c = new OffscreenCanvas(m.width, m.height).getContext('2d'); c.drawImage(m, 0, 0); return c.getImageData(0, 0, m.width, m.height).data }
  const [x, y] = await Promise.all(shots.map(read)); let max = 0, points = 0
  for (let i = 0; i < x.length; i += 4) { const d = Math.max(...[0, 1, 2].map(k => Math.abs(x[i + k] - y[i + k]))); max = Math.max(max, d); if (d > 3) points++ }
  return [max, points]
}, [a, b].map(s => s.toString('base64')))
// As duas páginas em todos os passos (ou nos pedidos): a pior diferença e a soma dos pontos.
async function difference(css, film, steps = Array.from({ length: 40 }, (_, i) => i), shift = 0) {
  let worst = 0, sum = 0
  // A referência precisa ser mesmo a do CSS: com a tira nas duas páginas, qualquer desenho errado daria igual.
  const strips = page => page.evaluate(() => [document.querySelectorAll('.sonar').length, document.querySelectorAll('.sonar--film').length])
  const [a, b] = [await strips(css), await strips(film)]; assert.deepEqual([a[1], b[1]], [0, b[0]], 'a referência não é a do CSS, ou falta tira')
  for (const i of steps) { await at(css, i); await at(film, i + shift); const [max, points] = await compare(css, await photo(css), await photo(film)); worst = Math.max(worst, max); sum += points }
  return [worst, sum]
}

// Em meio ponto ou com escala quebrada, só a suavização dos cantos pode variar: poucos pontos por cartão em cada quadro.
const corners = ([worst, points], steps, name) => assert.ok(worst <= 32 && points <= steps * CARDS.length * 8, `${name}: ${worst} de 255, ${points} pontos em ${steps} passos`)

async function drawing(theme, density, whole) {
  const list = whole ? WHOLE : CARDS, native = await make(false, { theme, density, list }), film = await make(true, { theme, density, list })
  await Promise.all([sampled(native), filmed(film, list.length)])
  const name = `${theme}, densidade ${density}, posição ${whole ? 'inteira' : 'quebrada'}`, control = await difference(native, film, [8], 1), [worst, points] = await difference(native, film)
  assert.equal(await native.evaluate(() => devicePixelRatio), density); assert.ok(control[0] > 20 && control[1] > 1000, name + ': o comparador não acusa um passo de erro')
  if (whole) assert.ok(worst <= 3, `${name}: o desenho mudou, ${worst} de 255`); else corners([worst, points], 40, name)
  if (out && !whole) { await at(native, 8); await at(film, 8); for (const [page, tag] of [[native, 'css'], [film, 'tira']]) await writeFile(`${out}/anel-${theme}-${density}-${tag}.png`, await photo(page)) }
  done.push(`${name}: até ${worst} de 255, ${points} pontos`); await native.context().close(); await film.context().close()
}
// Andando, sem pausar: toda foto tem de ser um dos quadros exatos, e todos têm de passar.
async function moving() {
  const list = [[30, 30, 261, 48]], native = await make(false, { list }), film = await make(true, { list }); await Promise.all([sampled(native), filmed(film, 1)])
  const exact = [], seen = new Map(); for (let i = 0; i < 40; i++) { await at(native, i); exact.push(await photo(native)) }
  for (let i = 0; i < 120; i++) { const shot = await photo(film); seen.set(createHash('sha1').update(shot).digest('hex'), shot); await film.waitForTimeout(5 + i % 13) }
  for (const shot of seen.values()) { let best = 255; for (const pose of exact) { best = Math.min(best, (await compare(native, pose, shot))[0]); if (best <= 3) break } assert.ok(best <= 3, 'andando, apareceu um quadro que não é do anel: ' + best) }
  assert.ok(seen.size >= 18 && seen.size <= 20, 'quadros vistos: ' + seen.size)
  done.push(`andando: ${seen.size} quadros, todos do anel`); await native.context().close(); await film.context().close()
}
// Tema, tamanho, preferência de movimento, fora da tela e saída.
async function life() {
  const extra = '<div class="typing"><span></span><span></span><span></span></div>', style = '.box{position:absolute;inset:0 0 auto;height:200px;overflow-y:auto}.typing{position:absolute;left:20px;top:300px}'
  // Parado dentro de uma lista com rolagem, o anel do CSS cai na camada da lista; andando, tem a dele. Aqui vale a dele.
  const native = await make(false, { style: style + '.sonar i{will-change:opacity}', extra }), film = await make(true, { style, extra })
  assert.equal(await film.locator('.sonar--film').count(), 0, 'a tira só vale com os dois anéis no ar')
  await Promise.all([filmed(film), native.waitForFunction(() => document.querySelector('.sonar i').getAnimations()[0].effect.getKeyframes().length === 41)])
  const grid = await film.evaluate(() => [...document.querySelectorAll('.sonar, .typing')].map(e => e.getAnimations({ subtree: true }).map(a => a.startTime)))
  for (const group of grid) { assert.equal(new Set(group).size, 1, 'irmãos fora de passo: ' + group); assert.ok(Math.abs(group[0] / 50 - Math.round(group[0] / 50)) < 1e-6, 'fora da grade: ' + group[0]) }
  const height = page => page.evaluate(() => document.querySelector('.box').scrollHeight)
  assert.equal(await height(film), await height(native), 'a tira aumentou a rolagem')
  const both = async run => { for (const page of [native, film]) { await play(page); await page.evaluate(run) } }, same = async what => { await native.waitForTimeout(400); await filmed(film); corners(await difference(native, film, [3, 11, 19, 31]), 4, what) }
  await both(() => { document.documentElement.dataset.theme = 'light-fun' }); await same('a cor do tema novo não chegou à tira')
  await both(() => { for (const e of document.querySelectorAll('.card')) e.style.width = '190px' }); await same('o tamanho novo não chegou à tira')
  await both(() => { document.documentElement.dataset.motion = 'reduced' }); await film.waitForFunction(() => !document.querySelector('.sonar--film'))
  assert.equal((await compare(native, await photo(native), await photo(film)))[1], 0, 'sem movimento, o anel parado mudou')
  assert.deepEqual(await film.evaluate(() => [document.querySelectorAll('.sonar b').length, document.querySelector('.sonar').getAttribute('style') || '']), [0, ''])
  await both(() => { document.documentElement.dataset.motion = 'full' }); await same('o movimento não voltou igual')
  await play(film); await film.evaluate(() => { document.querySelector('.box').style.top = '3000px' }); await film.waitForFunction(() => [...document.querySelectorAll('.sonar i:first-child')].every(e => e.getAnimations()[0].playState === 'paused'))
  await film.evaluate(() => { document.querySelector('.box').style.top = '' }); await film.waitForFunction(() => [...document.querySelectorAll('.sonar i:first-child')].every(e => e.getAnimations()[0].playState === 'running')); await filmed(film)
  await film.evaluate(() => document.querySelector('.sonar').remove()); await film.waitForTimeout(200)
  await film.evaluate(() => window.stop())
  assert.deepEqual(await film.evaluate(() => [document.querySelectorAll('.sonar--film, .sonar b').length, document.querySelectorAll('.sonar i').length, document.getAnimations().every(a => a.effect.getKeyframes().length < 10)]), [0, 6, true], 'a saída não devolveu o CSS')
  // Densidade 2: o anel segue como era.
  const sharp = await make(true, { density: 2 }); await sampled(sharp); await sharp.waitForTimeout(1500)
  assert.equal(await sharp.locator('.sonar--film').count(), 0, 'densidade 2 não deveria ter tira')
  done.push('tema, tamanho, sem movimento, fora da tela, saída e densidade 2'); for (const page of [native, film, sharp]) await page.context().close()
}
try {
  await Promise.all([drawing('dark-fun', 1, true), drawing('light-fun', 1, true), drawing('high-contrast', 1, true), drawing('dark-fun', 1), drawing('light-fun', 1.25), drawing('dark-fun', 1.5), moving(), life()])
  assert.deepEqual(errors, [])
  console.log('O anel da tira é o do CSS nos 40 passos:\n  ' + done.join('\n  '))
} finally { await Promise.all(Object.values(open).map(async b => (await b).close())) }
