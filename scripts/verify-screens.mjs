// Configurações, Uso e Automações: achar uma configuração, entender consumo e orçamento,
// e saber o estado de cada automação. Mesmo palco e mesmo dia do uso diário.
//
//   node scripts/verify-screens.mjs --assets=PASTA --out=PASTA [--capture] [--only=texto]
import { drawer, named, ok, open, part, posted, run, settled, shot, values } from './daily-use-stage.mjs'
import { screens } from './screens-fixtures.mjs'

const usage = async (page, phone) => { if (phone) await drawer(page); await page.locator('.usage-card__details').first().click(); await page.locator('.usage-page').waitFor(); await page.waitForTimeout(400) }

// ESTILO QUE CHEGA TARDE: um cartão do painel não pode depender de outra tela já ter sido
// aberta. Mede o aviso de limite na abertura fria e de novo depois de visitar Uso.
async function late(width, theme, lng = 'pt-BR') {
  const name = `aviso de limite ${width} ${theme} ${lng}`, phone = width < 700
  const view = await open({ width, height: 844, theme, lng, go: false, extra: screens() }), { page } = view
  const card = page.locator('.finance-notice')
  const look = () => card.evaluate(e => {
    const box = x => { const r = x.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round) }, me = box(e), text = e.querySelector('strong'), [hold, allow] = e.querySelectorAll('button')
    const over = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
    return { caixa: [me[2] - me[0], me[3] - me[1]], filhos: [...e.querySelectorAll('*')].map(x => { const b = box(x), s = getComputedStyle(x); return [x.tagName, b[0] - me[0], b[1] - me[1], b[2] - b[0], b[3] - b[1], s.fontSize, s.color, s.backgroundColor].join(' ') }),
      colado: over(box(text), box(hold)) || over(box(hold), box(allow)), respiro: box(hold)[0] - box(text)[2] >= 8 || box(hold)[1] - box(text)[3] >= 4, vao: box(allow)[0] - box(hold)[2] >= 6 || box(allow)[1] - box(hold)[3] >= 6,
      dentro: [text, hold, allow].every(x => { const b = box(x); return b[0] >= me[0] + 6 && b[2] <= me[2] - 6 && b[1] >= me[1] + 4 && b[3] <= me[3] - 4 }), alvos: [hold, allow].every(b => b.offsetHeight >= 40), cheias: [hold, allow].filter(b => !b.classList.contains('ghost')).length }
  })
  await card.waitFor(); await card.scrollIntoViewIfNeeded()
  const cold = await look()
  await shot(page, `aviso-${width}-${theme}-${lng}`)
  if (!values.capture) {
    ok(name + ': texto e ações separados, dentro do cartão', [cold.colado, cold.respiro, cold.vao, cold.dentro], [false, true, true, true])
    ok(name + ': alvos e uma ação principal só', [cold.alvos, cold.cheias], [true, 1])
    ok(name + ': o período aparece por extenso', /28\/12\/2026|12\/28\/2026|28\/12/.test(await card.innerText()) && !/2026-12-28/.test(await card.innerText()))
    ok(name + ': nada passa da largura', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await usage(page, phone)
    if (phone) { await page.locator('.mobile-topbar button').first().click(); await page.waitForTimeout(350) }
    await page.locator('.needs__open, .decision-shortcut').first().click()
    await card.waitFor(); await page.waitForTimeout(450)
    ok(name + ': igual antes e depois de visitar Uso', await look(), cold)
    // Foco visível, e a decisão continua sendo um gesto explícito.
    const allow = card.getByRole('button').last()
    await settled(page); await allow.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
    ok(name + ': o foco do teclado se vê', await allow.evaluate(e => document.activeElement === e && getComputedStyle(e).outlineStyle !== 'none' && parseFloat(getComputedStyle(e).outlineWidth) >= 2))
    await allow.evaluate(e => e.scrollIntoView({ block: 'center' })); await page.keyboard.press('Enter'); await page.waitForTimeout(120)
    ok(name + ': decide uma vez', posted('/api/usage/finance', p => p.id + ' ' + p.allow)(view), ['b2 true'])
  }
  await view.context.close()
}


// ---- Conferências comuns às três telas ----
const THEMES = ['dark-fun', 'light-fun', 'slate-pro', 'paper-zen', 'nord', 'solarized-dark', 'phosphor', 'sepia', 'high-contrast', 'console', 'mare', 'midnight-ocean', 'circuito', 'surto', 'relevo', 'mochi', 'pitanga', 'grafite', 'amber-vt', 'matcha', 'arcade', 'caderno', 'veludo']
// Texto abaixo de 4,5:1 (3:1 no grande), já com as camadas translúcidas de trás. Botão cheio e
// amostra de tema ficam de fora: o fundo deles é um degradê, ou é o assunto.
const faint = scope => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgba = c => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
  const over = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3])).concat(1)
  const light = c => { const [r, g, b] = c.map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b }
  const base = rgba(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#000'), bad = new Set()
  for (const e of document.querySelectorAll(scope + ', ' + scope + ' *')) {
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || !e.checkVisibility({ opacityProperty: true }) || e.closest('.ap-swatch, .told, option, :disabled, [aria-hidden=true], .agent-face, canvas')) continue
    const layers = []; let image = false, alpha = 1
    for (let n = e; n; n = n.parentElement) { const s = getComputedStyle(n); alpha *= +s.opacity; if (/gradient/.test(s.backgroundImage) && n !== document.body && n !== document.documentElement) { image = true; break } const c = rgba(s.backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break }
    if (image) continue
    const back = layers.reverse().reduce((b, c) => over(c, b), base), s = getComputedStyle(e), ink = rgba(s.color), front = over([ink[0], ink[1], ink[2], ink[3] * alpha], back)
    const [x, y] = [light(front), light(back)].sort((a, b) => b - a), ratio = (x + .05) / (y + .05), big = parseFloat(s.fontSize) >= 24 || parseFloat(s.fontSize) >= 18.6 && +s.fontWeight >= 600
    if (ratio < (big ? 3 : 4.5)) bad.add([(e.className?.toString() || e.tagName).slice(0, 30), e.textContent.trim().slice(0, 22), ratio.toFixed(2)].join(' | '))
  }
  return [...bad].slice(0, 8)
}
const wide = scope => { const root = document.querySelector(scope), out = []; if (document.documentElement.scrollWidth > innerWidth) out.push('página'); for (const e of root.querySelectorAll('*')) { const r = e.getBoundingClientRect(); if (r.width && r.right > innerWidth + 1 && e.checkVisibility() && !(() => { for (let n = e.parentElement; n; n = n.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(n).overflowX)) return true })()) out.push((e.className || e.tagName).toString().slice(0, 40)) } return [...new Set(out)].slice(0, 5) }
// Alvo de toque: 40 px de altura, contando o rótulo em volta de uma caixa de marcar.
const small = scope => [...document.querySelectorAll(`${scope} :is(button, summary, select, input, a[href])`)].filter(e => e.checkVisibility() && !e.disabled).map(e => e.matches('input[type=checkbox], input[type=radio]') ? e.closest('label') ?? e : e).filter(e => e.getBoundingClientRect().height < 39.5).map(e => (e.className || e.tagName).toString().slice(0, 30) + ' ' + Math.round(e.getBoundingClientRect().height)).slice(0, 6)
// O Tab percorre a tela e cada parada se vê.
async function tabs(page, scope, count) {
  const lost = []
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('Tab')
    const at = await page.evaluate(scope => { const e = document.activeElement; if (!e?.closest(scope)) return null; const s = getComputedStyle(e), ring = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 || s.boxShadow !== 'none'; const r = e.getBoundingClientRect(), x = r.left + Math.min(r.width / 2, 30), y = (r.top + r.bottom) / 2; return [(e.className || e.tagName).toString().slice(0, 30), ring || e.matches('input[type=checkbox], input[type=radio], select'), r.bottom > 0 && r.top < innerHeight && !!document.elementFromPoint(x, y)?.closest(scope)] }, scope)
    if (at && (!at[1] || !at[2])) lost.push(at.join(' '))
  }
  return [...new Set(lost)]
}
// Botões cheios à vista: a ação principal é uma só.
const filled = scope => [...document.querySelectorAll(scope + ' button')].filter(b => b.checkVisibility() && /gradient/.test(getComputedStyle(b).backgroundImage) && !b.closest('.ap-swatch, .ap-accent')).map(b => b.textContent.trim())
const press = (page, name) => page.getByRole('button', { name, exact: true })

const gear = /^(Configurações|Settings|Configuración) · /
async function settings(page, phone) { if (phone) await drawer(page); await page.getByRole('button', { name: gear }).first().click(); await page.locator('.ap-panel').waitFor(); await page.waitForTimeout(250) }
async function flows(page, phone) { if (phone) await drawer(page); await page.locator('.term-card__gear').first().evaluate(e => e.click()); await page.locator('.sess-pop').first().waitFor(); await page.getByRole('button', { name: /^.?\s*(Automações|Workflows|Automatizaciones)$/ }).first().click(); await page.locator('.flows').waitFor(); await page.waitForTimeout(350) }
const tag = (w, theme, lng) => `${w} ${theme === 'dark-fun' ? 'escuro' : 'claro'} ${lng}`
const stage = (w, h, theme, lng, extra = screens()) => open({ width: w, height: h, theme, lng, go: false, extra, mic: true })

// O que as três precisam em qualquer largura, tema e idioma.
async function frame(name, page, scope, phone) {
  ok(name + ': nada passa da largura', await page.evaluate(wide, scope), [])
  ok(name + ': texto legível', await page.evaluate(faint, scope), [])
  if (phone) ok(name + ': alvos de toque', await page.evaluate(small, scope), [])
}

async function config(w, h, theme, lng) {
  const name = 'Configurações ' + tag(w, theme, lng), phone = w < 700, { page, context } = await stage(w, h, theme, lng)
  await settings(page, phone)
  const height = () => page.locator('.ap-panel').evaluate(e => e.offsetHeight), first = await height()
  for (const tab of ['appearance', 'shortcuts', 'voice', 'terminals', 'remote']) {
    await page.getByTestId('ap-tab-' + tab).click(); await page.waitForTimeout(150)
    await shot(page, `config-${tab}-${w}-${theme}-${lng}`)
    await frame(`${name} ${tab}`, page, '.ap-panel', phone)
    ok(`${name} ${tab}: a janela não muda de altura`, await height(), first)
    ok(`${name} ${tab}: uma ação principal`, (await page.evaluate(filled, '.ap-panel')).length <= 1)
  }
  await page.getByTestId('ap-search').fill({ 'pt-BR': 'densidade', en: 'density', es: 'densidad' }[lng])
  await page.waitForTimeout(80)
  await shot(page, `config-busca-${w}-${theme}-${lng}`)
  await frame(name + ' busca', page, '.ap-panel', phone)
  await page.keyboard.press('Enter'); await page.waitForTimeout(150)
  ok(name + ': da busca ao ajuste, com o foco nele e à vista', await page.evaluate(() => { const e = document.activeElement, r = e.getBoundingClientRect(); return [e.closest('[data-set]')?.dataset.set, e.contains(document.elementFromPoint(r.left + 8, (r.top + r.bottom) / 2))] }), ['density', true])
  await page.getByTestId('ap-search').fill('zzz'); await page.waitForTimeout(50)
  ok(name + ': busca sem resultado diz o que fazer', await page.locator('.ap-panel .sx-state[role=status]').count(), 1)
  await context.close()
}
// Cada ajuste, achado pelo nome: quantos passos até ele, antes e agora.
async function findable() {
  const { page, context } = await stage(1280, 860, 'dark-fun', 'pt-BR')
  await settings(page, false)
  ok('Configurações: abre pronta para buscar', await page.evaluate(() => document.activeElement?.dataset.testid), 'ap-search')
  for (const [word, set] of [['fonte de código', 'fontCode'], ['vidro', 'glass'], ['animação', 'reducedMotion'], ['pasta', 'defaultFolder'], ['ditado', 'dictionary'], ['modo de ditado', 'voiceMode'], ['zen', 'key-view.zen'], ['largura', 'chatWidth']]) {
    await page.keyboard.type(word); await page.keyboard.press('Enter'); await page.waitForTimeout(160)
    ok(`Configurações: "${word}" + Enter chega em ${set}`, await page.evaluate(() => { const e = document.activeElement, r = e.getBoundingClientRect(), b = e.closest('.ap-panel__body')?.getBoundingClientRect(); return [e.closest('[data-set]')?.dataset.set, !!b && r.top >= b.top && r.bottom <= b.bottom] }), [set, true])
    await page.getByTestId('ap-search').focus()
  }
  await page.keyboard.type('motores'); await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'Motores' }).waitFor()
  ok('Configurações: Motores abre por cima', await page.getByRole('dialog', { name: 'Motores' }).evaluate(e => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 20)) }))
  await page.keyboard.press('Escape'); await page.waitForTimeout(100)
  ok('Configurações: fechar Motores volta para cá, com o foco no mesmo lugar', [await page.getByRole('dialog', { name: 'Motores' }).count(), await page.evaluate(() => document.activeElement?.dataset.testid)], [0, 'ap-search'])
  ok('Configurações: o Tab percorre a tela e cada parada se vê', await tabs(page, '.ap-panel', 24), [])
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.waitForTimeout(100)
  ok('Configurações: fechar devolve o foco à engrenagem', [await page.locator('.ap-panel').count(), await page.evaluate(re => new RegExp(re).test(document.activeElement?.getAttribute('aria-label')), gear.source)], [0, true])
  await context.close()
}

async function spend(w, h, theme, lng) {
  const name = 'Uso ' + tag(w, theme, lng), phone = w < 700, { page, context } = await stage(w, h, theme, lng)
  await usage(page, phone)
  await shot(page, `uso-${w}-${theme}-${lng}`)
  await frame(name, page, '.usage-page', phone)
  ok(name + ': o limite atingido aparece sem abrir nada', await page.locator('.usage-page > .sx-state[data-tone=err]').evaluateAll(a => a.map(e => e.getBoundingClientRect().bottom < innerHeight)), [true])
  await page.locator('.usage-page > .sx-state[data-tone=err] button').click()
  await page.locator('.finance-budgets').waitFor(); await page.waitForTimeout(150)
  ok(name + ': e leva ao orçamento, com o foco nele', await page.evaluate(() => [document.activeElement?.closest('details')?.classList.contains('finance'), document.querySelector('.finance > summary').getBoundingClientRect().top < 200]), [true, true])
  await shot(page, `uso-orcamento-${w}-${theme}-${lng}`)
  await frame(name + ' orçamento', page, '.finance', phone)
  ok(name + ': cada orçamento diz quanto foi, quanto falta ou que passou', await page.locator('.finance-budgets section').evaluateAll(a => a.map(e => [e.dataset.over === 'true', e.querySelector('progress')?.dataset.level ?? null, /%/.test(e.textContent)])), [[false, 'ok', true], [true, 'err', true], [false, 'warn', true], [false, null, false]])
  ok(name + ': ciclo por extenso, sem data de máquina', /2026-12-28|2027-01\b/.test(await page.locator('.finance-summary').allInnerTexts().then(t => t.join())), false)
  ok(name + ': nenhum título em caixa alta', await page.locator('.usage-page h3').evaluateAll(a => a.filter(e => getComputedStyle(e).textTransform !== 'none').length), 0)
  for (const s of await page.locator('.usage-page__folds > details > summary').all()) await s.click()
  await page.waitForTimeout(250)
  await frame(name + ' tudo aberto', page, '.usage-page', phone)
  await context.close()
}
async function spendStates() {
  let fail = true
  const broken = await stage(390, 844, 'dark-fun', 'pt-BR', { ...screens(), '/api/usage/report': url => fail ? { $status: 503 } : screens()['/api/usage/report'](url) })
  await usage(broken.page, true)
  await shot(broken.page, 'uso-erro-390')
  ok('Uso com falha: diz e oferece tentar de novo', [await broken.page.locator('.usage-page__error[role=alert]').count(), await broken.page.locator('.usage-page__totals').count()], [1, 0])
  await frame('Uso com falha', broken.page, '.usage-page', true)
  fail = false; await press(broken.page, 'Tentar de novo').click(); await broken.page.locator('.usage-page__totals').waitFor()
  ok('Uso: tentar de novo traz os números e tira o erro', await broken.page.locator('.usage-page__error').count(), 0)
  await broken.context.close()
  const wait = await stage(390, 844, 'light-fun', 'pt-BR', { ...screens(), '/api/usage/report': () => new Promise(() => {}) })
  await usage(wait.page, true)
  ok('Uso à espera: avisa, e as cotas já aparecem', [await wait.page.locator('.usage-page > .sx-state[role=status]').count(), await wait.page.locator('[data-testid=usage-account] .usage-row').count()], [1, 4])
  await wait.context.close()
  const empty = await stage(390, 844, 'dark-fun', 'pt-BR', screens({ empty: true }))
  await usage(empty.page, true); await empty.page.locator('.finance > summary').click(); await empty.page.locator('.finance-summary').first().waitFor()
  ok('Uso sem orçamento: nada de título vazio, e criar está à mão', [await empty.page.locator('.finance-budgets').count(), await press(empty.page, '+ Orçamento').isVisible()], [0, true])
  await empty.context.close()
}
// A largura de leitura escolhida em Aparência vale em Uso; "Cheia" continua cheia.
async function measure() {
  for (const [chatWidth, max] of [['800', 800], ['full', 1e5]]) {
    const { page, context } = await open({ width: 1900, height: 900, go: false, extra: screens(), prefs: { chatWidth } })
    await usage(page, false)
    const w = await page.locator('.usage-page__totals').evaluate(e => e.offsetWidth)
    ok(`Uso com leitura ${chatWidth}: respeita a largura`, chatWidth === 'full' ? w > 1400 : w <= max && w > 700)
    await context.close()
  }
}

async function auto(w, h, theme, lng) {
  const name = 'Automações ' + tag(w, theme, lng), phone = w < 700, { page, context } = await stage(w, h, theme, lng)
  await flows(page, phone)
  await shot(page, `auto-${w}-${theme}-${lng}`)
  await frame(name, page, '.flows', phone)
  ok(name + ': cada estado tem sinal, palavra e borda próprios', await page.locator('.flow-card').evaluateAll(a => a.map(e => { const b = e.querySelector('.flow-status'); return [e.dataset.state === b.dataset.state, b.textContent.trim().length > 2] })), Array(6).fill([true, true]))
  const edges = await page.locator('.flow-card').evaluateAll(a => Object.fromEntries(a.map(e => [e.dataset.state, getComputedStyle(e).borderInlineStartColor])))
  ok(name + ': em andamento, com falha, à espera e pausada não se confundem', new Set([edges.running, edges.failed, edges.approval, edges.paused]).size, 4)
  ok(name + ': os filtros contam o que existe', await page.locator('.flow-filter small').allTextContents(), ['6', '1', '1', '1', '1', '1', '1'])
  ok(name + ': uma ação principal por região', (await page.evaluate(filled, '.flow-catalog, .flow-actions')).length <= 1)
  if (w === 390) ok(name + ': a primeira automação aparece sem rolar', await page.locator('.flow-card').first().evaluate(e => e.getBoundingClientRect().top < innerHeight * .62))
  await page.locator('.flow-filter button').nth(2).click()
  ok(name + ': filtrar por falha deixa só a que falhou', await page.locator('.flow-card').evaluateAll(a => a.map(e => e.dataset.state)), ['failed'])
  await page.locator('.flow-filter button').nth(2).click()
  await page.locator('.flow-card').nth(1).locator('.flows-buttons button').nth(1).click(); await page.waitForTimeout(450)
  await shot(page, `auto-detalhe-${w}-${theme}-${lng}`)
  ok(name + ': os detalhes trazem o passo que espera em destaque', await page.locator('.flow-run .flow-timeline li[data-state=approval]').evaluate(e => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)' && !!e.querySelector('button')))
  await frame(name + ' detalhe', page, '.flows', phone)
  await page.locator('.flow-top select').selectOption('0'); await page.locator('.flow-tile').first().waitFor()
  await shot(page, `auto-todos-${w}-${theme}-${lng}`)
  await frame(name + ' todos', page, '.flows', phone)
  await context.close()
}
async function autoStates() {
  const wait = await stage(390, 844, 'dark-fun', 'pt-BR', { ...screens(), '/api/projects/1/workflows': () => new Promise(() => {}) })
  await flows(wait.page, true)
  ok('Automações à espera: diz que está carregando', await wait.page.locator('.flows > .sx-state[role=status]').innerText(), 'Carregando…')
  await wait.context.close()
  const broken = await stage(390, 844, 'light-fun', 'pt-BR', screens({ broken: true }))
  await flows(broken.page, true)
  ok('Automações com falha: aviso, e nada de "carregando"', [await broken.page.locator('.flows > [role=alert].sx-state').count(), await broken.page.locator('.flows > [role=status]').count()], [1, 0])
  await shot(broken.page, 'auto-erro-390')
  await broken.context.close()
  const empty = await stage(390, 844, 'dark-fun', 'pt-BR', screens({ empty: true }))
  await flows(empty.page, true)
  await shot(empty.page, 'auto-vazio-390')
  ok('Automações vazias: explica, oferece modelos e não mostra filtro', [await empty.page.locator('.flow-catalog .sx-state').count(), await empty.page.locator('.flow-templates button').count(), await empty.page.locator('.flow-filter').count()], [1, 5, 0])
  await frame('Automações vazias', empty.page, '.flows', true)
  await empty.context.close()
  const keys = await stage(1280, 860, 'dark-fun', 'pt-BR')
  await flows(keys.page, false)
  ok('Automações: o Tab percorre a tela e cada parada se vê', await tabs(keys.page, '.flows', 30), [])
  await keys.page.getByLabel('Buscar automação').fill('nada disso')
  await keys.page.locator('.flow-catalog .sx-state button').click()
  ok('Automações: sem resultado, um botão limpa a busca', await keys.page.locator('.flow-card').count(), 6)
  await keys.context.close()
}
// Os 23 temas, na mesma página: etiquetas, apoio e filtros continuam legíveis.
async function palettes(screen) {
  const go = { Configurações: [settings, '.ap-panel'], Uso: [usage, '.usage-page'], Automações: [flows, '.flows'] }[screen], { page, context } = await stage(1280, 860, 'dark-fun', 'pt-BR')
  await go[0](page, false)
  if (screen === 'Uso') { await page.locator('.finance > summary').click(); await page.locator('.finance-budgets').waitFor() }
  // A troca de tema anima as cores por uns quadros: a medida é da cor final.
  await page.addStyleTag({ content: '* { transition: none !important }' })
  for (const theme of THEMES) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
    await page.waitForTimeout(30)
    ok(`${screen} no tema ${theme}: texto legível`, await page.evaluate(faint, go[1]), [])
  }
  await context.close()
}

const CASES = [[1280, 860, 'dark-fun', 'pt-BR'], [1280, 860, 'light-fun', 'en'], [390, 844, 'light-fun', 'pt-BR'], [390, 844, 'dark-fun', 'es'], [320, 640, 'dark-fun', 'en'], [320, 640, 'light-fun', 'es']]
const SCREENS = { Configurações: config, Uso: spend, Automações: auto }
const jobs = [...[1280, 390, 320].flatMap(w => ['dark-fun', 'light-fun'].map(t => part(`aviso ${w} ${t}`, () => late(w, t)))), ...['en', 'es'].map(l => part(`aviso 320 ${l}`, () => late(320, 'dark-fun', l)))]
if (!values.capture) jobs.push(part('achar', findable), part('uso estados', spendStates), part('uso largura', measure), part('auto estados', autoStates), ...Object.keys(SCREENS).map(s => part('temas ' + s, () => palettes(s))))
jobs.push(...Object.entries(SCREENS).flatMap(([s, go]) => CASES.map(c => part(`${s} ${c.join(' ')}`, () => go(...c)))))
await run(() => jobs)
