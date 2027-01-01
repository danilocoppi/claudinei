// Uso diário com vários terminais: lateral, abas, cabeçalho e campo de mensagem.
// Serve uma distribuição pronta com dados fixos, sem servidor, conta ou banco.
//
//   node scripts/verify-daily-use.mjs --assets=PASTA --out=PASTA [--capture]
//
// --capture só fotografa (serve para a versão de antes). Sem ele, também confere
// cortes, alvos de toque, teclado, nomes acessíveis e movimento dos indicadores.
import assert from 'node:assert/strict'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { NOW, responses, wire } from './daily-use-fixtures.mjs'

const { values } = parseArgs({ options: { assets: { type: 'string' }, out: { type: 'string' }, capture: { type: 'boolean' } } })
if (!values.assets || !values.out) throw Error('Informe --assets e --out.')
const assets = resolve(values.assets), out = resolve(values.out)
await mkdir(out, { recursive: true })

const browser = await chromium.launch({ headless: true, args: ['--disable-gpu'], ...(process.env.CHROME_BIN && { executablePath: process.env.CHROME_BIN }) })
const unknown = new Set(), errors = []
let current

export async function open({ width = 1280, height = 860, theme = 'dark-fun', lng = 'pt-BR', touch = width < 700, go = true, prefs = {} } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1,
    serviceWorkers: 'block', locale: lng, timezoneId: 'America/Sao_Paulo' })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  current = page
  await page.clock.setFixedTime(NOW)
  const data = responses()
  data['/api/prefs'] = { appearance: { theme, ...prefs } }
  await page.addInitScript(([lng, appearance]) => {
    localStorage.setItem('claudinei.locale', lng)
    localStorage.setItem('claudinei:appearance', JSON.stringify(appearance))
    localStorage.setItem('claudinei:sidebarWidth', '292')
  }, [lng, data['/api/prefs'].appearance])
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/')) {
      if (Object.hasOwn(data, path)) return route.fulfill({ json: data[path] })
      unknown.add(route.request().method() + ' ' + path)
      return route.fulfill({ json: [] })
    }
    const file = resolve(assets, path === '/' ? 'index.html' : '.' + path)
    if (file.startsWith(assets + sep)) try { await access(file); return route.fulfill({ path: file }) } catch { /* ausente */ }
    return route.fulfill({ status: 404, body: '' })
  })
  const sent = []
  await page.routeWebSocket('**/ws', ws => {
    ws.onMessage(m => { try { sent.push(JSON.parse(m)) } catch { /* binário */ } })
    for (const message of wire) ws.send(JSON.stringify(message))
  })
  await page.goto('http://uso.invalid/')
  await page.locator('.sidebar .term-card').first().waitFor({ state: 'attached' })
  if (go) {
    if (touch) await page.locator('.mobile-topbar button').first().click()
    await page.locator('.term-card').filter({ hasText: 'API de pagamentos' }).first().click()
    await page.locator('.engine-tab__main').filter({ hasText: 'Gestor' }).click()
    await page.locator('.chat-scroll .markdown').first().waitFor()
  }
  await page.waitForTimeout(500)
  return { page, context, sent }
}

const shots = []
async function shot(page, name) { await page.screenshot({ path: join(out, name + '.png') }); shots.push(name) }
const drawer = page => page.locator('.mobile-topbar button').first().click().then(() => page.waitForTimeout(350))
const checks = []
function ok(name, value, wanted = true) { assert.deepEqual(value, wanted, name); checks.push(name) }

// Nada pode sair da tela nem ficar sob outro controle; o alvo precisa existir de verdade.
const layout = ({ touch }) => {
  const shown = e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width > 0
  const buttons = [...document.querySelectorAll('.sidebar, .chat-header, .chat-foot, .mobile-topbar, .working-strip')].flatMap(area => [...area.querySelectorAll('button')])
  const scroller = e => { for (let n = e.parentElement; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth) return true; return false }
  return {
    wide: document.documentElement.scrollWidth > innerWidth,
    outside: [...new Set(buttons)].filter(e => shown(e) && !scroller(e) && !e.closest('.sidebar')).filter(e => { const r = e.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1 }).map(e => e.className),
    nameless: [...new Set(buttons)].filter(e => shown(e) && !(e.getAttribute('aria-label') || e.title || e.textContent).trim()).map(e => e.className),
    // Com o dedo não há "passar por cima": ação que só aparece assim é ação perdida.
    hidden: touch ? [...document.querySelectorAll('.term-card__gear, .term-group__gear')].filter(e => e.getBoundingClientRect().width > 0 && !shown(e)).length : 0,
    small: touch ? [...new Set(buttons)].filter(e => shown(e) && e.matches('.term-card__gear, .term-group__gear, .hdr-btn, .chat-header__more, .engine-tab__more, .engine-tabs__add, .working-strip__row, .input-action, .chat-send'))
      .filter(e => { const r = e.getBoundingClientRect(); return r.height < 36 || r.width < 32 }).map(e => e.className) : [],
  }
}
const clean = { wide: false, outside: [], nameless: [], hidden: 0, small: [] }

async function look() {
  for (const theme of ['dark-fun', 'light-fun']) {
    const wide = await open({ theme })
    await shot(wide.page, `1280-${theme}`)
    await wide.context.close()
    const phone = await open({ width: 390, height: 844, theme })
    await shot(phone.page, `390-conversa-${theme}`)
    await drawer(phone.page)
    await shot(phone.page, `390-lista-${theme}`)
    await phone.context.close()
  }
  for (const lng of ['en', 'es']) {
    const wide = await open({ lng })
    await shot(wide.page, `1280-${lng}`)
    await wide.context.close()
  }
  const small = await open({ width: 320, height: 640 })
  await shot(small.page, '320-conversa')
  await drawer(small.page)
  await shot(small.page, '320-lista')
  await small.context.close()
}

async function screens(lng) {
  for (const [width, height] of [[1280, 860], [390, 844], [320, 640]]) {
    const touch = width < 700
    const { page, context } = await open({ width, height, lng })
    ok(`${lng} ${width}: conversa sem cortes`, await page.evaluate(layout, { touch }), clean)
    ok(`${lng} ${width}: destino visível`, await page.locator('[data-testid=compose-to] strong').textContent(), 'Gestor')
    ok(`${lng} ${width}: uma linha acima do campo`, await page.locator('.compose-top').evaluate(e => e.offsetHeight < 32))
    if (touch) { await drawer(page); ok(`${lng} ${width}: lista sem cortes`, await page.evaluate(layout, { touch }), clean) }
    await context.close()
  }
}

async function desktop() {
  const { page, context } = await open()
  ok('as três abas inteiras em 1280', await page.evaluate(() => { const s = document.querySelector('.engine-tabs'); return [s.children.length, s.scrollWidth <= s.clientWidth] }), [3, true])
  ok('ordem de quem espera', await page.locator('[data-testid=waiting-row]').evaluateAll(a => a.map(e => e.querySelector('.working-strip__name').textContent)), ['API de pagamentos', 'App móvel', 'Infraestrutura'])
  ok('o nome da aba não é cortado na lista', await page.locator('.working-strip__tab').evaluateAll(a => a.filter(e => e.scrollWidth > e.clientWidth).length), 0)

  for (const width of [250, 292]) {
    await page.evaluate(w => document.documentElement.style.setProperty('--sidebar-w', w + 'px'), width)
    ok('marca numa linha com a lateral em ' + width, await page.locator('.sidebar__logo').evaluate(e => e.offsetHeight < 30))
    ok('lateral sem rolagem horizontal em ' + width, await page.locator('.sidebar').evaluate(e => e.scrollWidth <= e.clientWidth))
  }

  // Rolando, o chamado continua no alto e recebe o clique.
  await page.locator('.sidebar').evaluate(e => e.scrollTo(0, e.scrollHeight))
  await page.waitForTimeout(250)
  ok('Precisa de mim fica à vista ao rolar', await page.locator('.decision-shortcut').evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && e.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2)) }))
  await shot(page, '1280-rolada')
  await page.locator('.sidebar').evaluate(e => e.scrollTo(0, 0))

  // Só teclado: da lista à aba que pediu, e de volta ao campo.
  await page.locator('[data-testid=waiting-row]').first().focus()
  await page.keyboard.press('Enter')
  await page.locator('.engine-tab.active', { hasText: 'Executor' }).waitFor()
  ok('teclado abre a aba que espera', await page.locator('[data-testid=compose-to] strong').textContent(), 'Executor')
  await page.locator('.engine-tab.active .engine-tab__main').focus()
  await page.keyboard.press('ArrowRight')
  ok('setas andam pelas abas', await page.evaluate(() => document.activeElement.querySelector('.engine-tab__label')?.textContent), 'Revisão')
  await page.keyboard.press('Enter')
  await page.locator('.engine-tab.active', { hasText: 'Revisão' }).waitFor()
  await page.locator('.term-card__name[title="Loja web"]').focus()
  await page.keyboard.press('ArrowDown')
  ok('setas andam pelos terminais', await page.evaluate(() => document.activeElement.title), 'App móvel')
  ok('o foco aparece', await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid')
  await shot(page, '1280-foco')

  // O rascunho é de cada aba e o destino acompanha a troca.
  const field = page.locator('.chat-compose__area')
  await field.fill('rascunho da revisão')
  await page.locator('.engine-tab__main', { hasText: 'Gestor' }).click()
  ok('rascunho não vaza para outra aba', await field.inputValue(), '')
  await page.locator('.engine-tab__main', { hasText: 'Revisão' }).click()
  ok('rascunho volta com a aba', await field.inputValue(), 'rascunho da revisão')
  await field.fill('!ls')
  await shot(page, '1280-comando')
  await field.fill('')

  await page.locator('.engine-tab__main', { hasText: 'Gestor' }).click()
  await page.locator('.msg-actions .msg-forward').last().click()
  await page.waitForTimeout(200)
  await shot(page, '1280-encaminhar')
  ok('abrir Encaminhar não alarga a tela', (await page.evaluate(layout, { touch: false })).wide, false)
  await context.close()
}

// Os indicadores mudaram de vizinhança, não de desenho: mesma amostragem, e parados fora da tela.
async function motion() {
  const { page, context } = await open()
  const faces = () => page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').map(a => a.effect.getKeyframes().every(f => /^steps\(1(?:, end)?\)$/.test(f.easing)) ? 'amostrada' : a.animationName))
  const now = await faces()
  ok('há indicadores em movimento', now.length > 0)
  // Pronta e trabalhando aparecem lado a lado no mesmo cartão: só uma pode chamar atenção.
  ok('pronta é neutra e parada, trabalhando continua na cor de destaque', await page.evaluate(() => {
    const probe = document.createElement('i'), color = v => { probe.style.color = v; document.body.append(probe); return getComputedStyle(probe).color }
    const dots = document.querySelector('.term-card__name[title="Loja web"]').closest('.term-card')
    const ready = dots.querySelector('.status-starting'), busy = dots.querySelector('.status-working'), r = getComputedStyle(ready), b = getComputedStyle(busy)
    return { ready: [r.borderTopColor === color('var(--text-dim)'), r.opacity, r.boxShadow, ready.getAnimations().length], busy: b.backgroundColor === color('var(--accent)') }
  }), { ready: [true, '1', 'none', 0], busy: true })
  ok('sem filtro de fundo na lateral', await page.locator('.sidebar').evaluate(e => getComputedStyle(e).backdropFilter), 'none')
  ok('as faixas não animam nada', await page.evaluate(() => [...document.querySelectorAll('.working-strip *, .compose-top *, .decision-shortcut')].filter(e => e.getAnimations().length).length), 0)
  await context.close()
}

try {
  // Um navegador e contextos independentes: as partes não dividem estado.
  await Promise.all(values.capture ? [look()] : [look(), ...['pt-BR', 'en', 'es'].map(screens), desktop(), motion()])
  if (errors.length) throw Error('Erros na página: ' + [...new Set(errors)].join(' | '))
  await writeFile(join(out, 'resumo.json'), JSON.stringify({ shots, checks, unknown: [...unknown] }, null, 2))
  console.log(shots.length, 'capturas em', out, '·', checks.length, 'conferências')
} catch (error) {
  await current?.screenshot({ path: join(out, 'falha.png') }).catch(() => {})
  if (errors.length) console.error('Erros na página:', [...new Set(errors)].join(' | '))
  throw error
} finally { await browser.close() }
