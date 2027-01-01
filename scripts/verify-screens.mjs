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

// ---- Celular: um título só, teclado aberto e janelas ----
// Cada tela cujo nome a barra do celular já traz.
const row = mark => page => page.locator('.sidebar__footer-row').filter({ hasText: mark }).first().evaluate(e => e.click())
const PLACES = { Uso: page => page.locator('.usage-card__details').first().evaluate(e => e.click()), Mural: row('📌'), Tarefas: row('🗂'), Race: row('🏁'),
  Agendas: async page => { await page.locator('.term-card__gear').first().evaluate(e => e.click()); await page.locator('.sess-pop button').filter({ hasText: /^.?\s*(Agendas|Schedules|Agendas|Programaciones)/ }).first().evaluate(e => e.click()) } }
// O nome da tela à vista e na árvore de acessibilidade (o que está em display:none não entra em nenhum dos dois).
const titled = name => { const plain = e => e.innerText.replace(/^\P{L}+/u, '').trim(), shown = [...document.querySelectorAll('.app :is(h1, h2, strong, .mobile-topbar__title)')].filter(e => e.checkVisibility() && !e.closest('.sidebar') && plain(e).startsWith(name)); return [shown.length, shown.every(e => /^H[12]$/.test(e.tagName))] }
async function titles(w, h, theme, lng) {
  const phone = w < 769
  for (const [place, go] of Object.entries(PLACES)) {
    const { page, context } = await stage(w, h, theme, lng), name = `${place} ${tag(w, theme, lng)}`
    if (phone) await drawer(page)
    await go(page); await page.waitForTimeout(450)
    const title = phone ? await page.locator('.mobile-topbar__title').textContent() : await page.locator('.main .page-title').first().evaluate(e => e.innerText.replace(/^\P{L}+/u, '').trim())
    await shot(page, `titulo-${place}-${w}-${theme}-${lng}`)
    ok(name + ': o título aparece uma vez, e é título para o leitor de tela', await page.evaluate(titled, title), [1, true])
    if (phone && place === 'Uso') {
      await page.keyboard.press('Alt+z'); await page.waitForTimeout(200)
      ok(name + ': no Zen, sem barra, o da página volta', await page.evaluate(titled, title), [1, true])
    }
    await context.close()
  }
}

const inView = e => { const r = e.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (e.contains(at) || at.contains(e)) && r.top >= 0 && r.bottom <= innerHeight }
// Quantos itens da faixa estão fora dela, contados na tela, e o que o aviso diz.
const strips = scope => [...document.querySelectorAll(scope + ' .strip')].filter(e => e.checkVisibility()).map(e => { const row = e.firstElementChild, r = row.getBoundingClientRect(), out = [...row.children].filter(c => { const q = c.getBoundingClientRect(); return q.left < r.left - 8 || q.right > r.right + 8 }).length; return [out, Number(e.querySelector('.strip__edge')?.textContent.replace(/\D/g, '') ?? 0)] })
async function typing(w, h, low, theme, lng) {
  const name = `Teclado ${tag(w, theme, lng)} ${low}`, { page, context } = await stage(w, h, theme, lng)
  const shrink = async height => { await page.setViewportSize({ width: w, height }); await page.waitForTimeout(200) }
  await settings(page, true)
  for (const tab of ['appearance', 'shortcuts', 'voice', 'terminals', 'remote']) {
    await page.getByTestId('ap-tab-' + tab).click(); await page.waitForTimeout(120)
    ok(`${name} ${tab}: a aba aberta à vista, e o aviso conta as de fora`, [await page.getByTestId('ap-tab-' + tab).evaluate(inView), (await page.evaluate(strips, '.ap-panel')).every(([out, said]) => out === said)], [true, true])
    ok(`${name} ${tab}: rodapé numa linha só`, await page.locator('.ap-panel__foot').evaluate(e => [new Set([...e.querySelectorAll('button')].map(b => Math.round(b.getBoundingClientRect().top + b.offsetHeight / 2))).size, e.offsetHeight <= 64]), [1, true])
  }
  // Da primeira à última aba só pelo aviso, sem adivinhar que a faixa rola.
  await page.getByTestId('ap-tab-appearance').evaluate(e => e.click()); await page.waitForTimeout(100)
  for (let i = 0; i < 4 && !await page.getByTestId('ap-tab-remote').evaluate(inView); i++) { await page.locator('.ap-nav .strip__edge').click(); await page.waitForTimeout(120) }
  ok(name + ': o aviso leva até a última aba', await page.getByTestId('ap-tab-remote').evaluate(inView))
  // O ponto da leitura, antes, durante e depois do teclado.
  await page.getByTestId('ap-tab-voice').evaluate(e => e.click()); await page.waitForTimeout(120)
  const scroller = page.locator('.ap-main'), at = () => scroller.evaluate(e => e.scrollTop)
  await scroller.evaluate(e => { e.scrollTop = 120 }); const before = await at()
  await shrink(low); const during = await at(); await shrink(h)
  ok(name + ': o lugar da leitura não muda quando o teclado abre e fecha', [before > 0, during === before, await at() === before], [true, true, true])
  // Uma janela aberta de dentro de Configurações cobre a tela toda, não só a área que rola.
  await page.getByTestId('ap-tab-terminals').evaluate(e => e.click()); await page.locator('.ap-folder button').first().click(); await page.waitForTimeout(250)
  await shot(page, `pasta-${w}-${theme}-${lng}`)
  ok(name + ': o seletor de pasta cobre a tela, com as ações ao alcance', await page.locator('.ap-overlay .modal-overlay').evaluate((e, f) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round).join() === [0, 0, innerWidth, innerHeight].join() && [...e.querySelectorAll('button')].slice(-2).every(Function('return ' + f)()) }, inView.toString()))
  await page.locator('.ap-overlay .modal-overlay button').evaluateAll(a => a.at(-2).click()); await page.waitForTimeout(100)
  // Teclado aberto.
  await page.getByTestId('ap-tab-appearance').evaluate(e => e.click()); await page.getByTestId('ap-search').focus(); await shrink(low)
  await shot(page, `teclado-config-${w}-${theme}-${lng}`)
  const room = await page.evaluate(() => { const r = document.querySelector('.ap-main').getBoundingClientRect(); return (Math.min(r.bottom, innerHeight) - r.top) / innerHeight })
  ok(name + `: sobra espaço para o conteúdo (${Math.round(room * 100)}% da área livre)`, room >= .6)
  ok(name + ': busca e ações à vista', await page.locator('.ap-search, .ap-panel__foot button').evaluateAll((a, f) => a.every(e => Function('return ' + f)()(e)), inView.toString()))
  await frame(name, page, '.ap-panel', true)
  await page.keyboard.type('a'); await page.waitForTimeout(120)
  await shot(page, `teclado-busca-${w}-${theme}-${lng}`)
  ok(name + ': a busca mostra pelo menos quatro resultados sem rolar', await page.locator('.ap-found li').evaluateAll(a => a.filter(e => { const r = e.getBoundingClientRect(), m = document.querySelector('.ap-main').getBoundingClientRect(); return r.top >= m.top - 1 && r.bottom <= m.bottom + 1 }).length) >= 4)
  await page.keyboard.press('ArrowDown')
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown')
  ok(name + ': as setas andam nos resultados, sempre à vista', await page.evaluate(f => [!!document.activeElement.closest('.ap-found'), Function('return ' + f)()(document.activeElement)], inView.toString()), [true, true])
  // Todo campo das outras abas: o foco nunca para atrás de uma barra.
  for (const tab of ['voice', 'remote']) {
    await page.getByTestId('ap-search').fill(''); await page.getByTestId('ap-tab-' + tab).evaluate(e => e.click()); await page.waitForTimeout(150)
    await page.getByTestId('ap-tab-' + tab).focus()
    const hidden = []
    for (let i = 0; i < 14; i++) { await page.keyboard.press('Tab'); const e = await page.evaluate(f => { const e = document.activeElement; return [!e.closest('.ap-panel') || e.matches('input[type=checkbox], input[type=file]') || Function('return ' + f)()(e), (e.textContent || e.placeholder || e.name || e.type).trim().slice(0, 20)] }, inView.toString()); if (!e[0]) hidden.push(e[1]) }
    ok(`${name} ${tab}: o Tab nunca para num campo coberto`, hidden, [])
  }
  await page.keyboard.press('Escape'); await page.waitForTimeout(100)
  ok(name + ': Esc fecha', await page.locator('.ap-panel').count(), 0)
  await context.close()
}
async function flowTyping(w, h, low, theme, lng) {
  const name = `Automações, teclado ${tag(w, theme, lng)} ${low}`, { page, context } = await stage(w, h, theme, lng)
  await flows(page, true)
  ok(name + ': o aviso conta os filtros de fora', (await page.evaluate(strips, '.flows')).every(([out, said]) => out === said && out > 0))
  for (let i = 0; i < 6 && !await page.locator('.flow-filter button').last().evaluate(inView); i++) { await page.locator('.flow-tools .strip__edge').click(); await page.waitForTimeout(120) }
  ok(name + ': o aviso leva até o último filtro', await page.locator('.flow-filter button').last().evaluate(inView))
  ok(name + ': um jeito só de fechar, com 40 px', await page.locator('.flow-close, .flow-exit button').evaluateAll(a => a.filter(e => e.checkVisibility()).map(e => e.offsetHeight >= 40 && e.offsetWidth >= 40)), [true])
  await page.locator('.flow-tools > input').focus(); await page.setViewportSize({ width: w, height: low }); await page.waitForTimeout(200)
  await page.keyboard.type('re'); await page.waitForTimeout(200)
  await shot(page, `teclado-auto-${w}-${theme}-${lng}`)
  ok(name + ': o primeiro resultado e o estado dele aparecem enquanto se digita', await page.locator('.flow-card').first().evaluate((e, f) => Function('return ' + f)()(e.querySelector('.sx-title')) && Function('return ' + f)()(e.querySelector('.flow-status')), inView.toString()))
  await frame(name, page, '.flows', true)
  ok(name + ': terminal e fechar continuam à vista com a lista rolada', await page.evaluate(f => { document.querySelector('.flows').scrollTop = 1e5; return [...document.querySelectorAll('.flow-top select, .flow-close')].map(Function('return ' + f)()) }, inView.toString()), [true, true])
  await page.locator('.flow-tools > input').evaluate(e => e.scrollIntoView()); await page.locator('.flow-tools > input').fill(''); await page.locator('.flow-actions button').first().evaluate(e => e.click()); await page.waitForTimeout(250)
  await shot(page, `teclado-auto-nova-${w}-${theme}-${lng}`)
  const hidden = []
  for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); const e = await page.evaluate(f => { const e = document.activeElement; return [!e.closest('.flows') || e.matches('input[type=checkbox]') || e.offsetHeight > innerHeight / 2 || Function('return ' + f)()(e), (e.textContent || e.placeholder || e.type).trim().slice(0, 20)] }, inView.toString()); if (!e[0]) hidden.push(e[1]) }
  ok(name + ': ao criar, o Tab nunca para num campo coberto', hidden, [])
  ok(name + ': ao criar, voltar e salvar à vista', await page.locator('.flows > footer button').evaluateAll((a, f) => a.map(Function('return ' + f)()), inView.toString()), [true, true])
  await context.close()
}
// No iPhone o teclado passa por cima: a página tem a mesma altura e só o visualViewport muda.
async function iphone(theme, lng) {
  const name = `iPhone ${tag(390, theme, lng)}`, { page, context } = await stage(390, 664, theme, lng)
  await page.evaluate(() => { const view = Object.assign(new EventTarget(), { height: innerHeight, width: innerWidth, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 }); Object.defineProperty(window, 'visualViewport', { value: view, configurable: true }); window.keyboard = next => { Object.assign(view, next); view.dispatchEvent(new Event('resize')); view.dispatchEvent(new Event('scroll')) } })
  const box = scope => page.locator(scope).evaluate(e => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)] })
  await settings(page, true)
  await page.getByTestId('ap-tab-remote').click(); await page.waitForTimeout(150)
  const last = page.locator('.ap-panel__body:not([hidden]) input').last()
  await last.evaluate(e => { e.scrollIntoView({ block: 'end' }); e.focus({ preventScroll: true }) })
  await page.evaluate(() => keyboard({ height: 330, offsetTop: 24 })); await page.waitForTimeout(200)
  await shot(page, `iphone-config-${theme}-${lng}`)
  ok(name + ': Configurações cabe na área livre', await box('.ap-panel'), [24, 354])
  ok(name + ': o campo em uso continua à vista', await last.evaluate(e => { const r = e.getBoundingClientRect(), m = document.querySelector('.ap-main').getBoundingClientRect(); return document.activeElement === e && r.top >= m.top - 1 && r.bottom <= m.bottom + 1 }))
  await page.evaluate(() => keyboard({ height: 332, offsetTop: 100, scale: 2 })); await page.waitForTimeout(100)
  ok(name + ': zoom de pinça não encolhe a janela', await box('.ap-panel'), [0, 664])
  await page.evaluate(() => keyboard({ height: 664, offsetTop: 0, scale: 1 })); await page.waitForTimeout(100)
  ok(name + ': ao fechar o teclado, volta à tela toda', await box('.ap-panel'), [0, 664])
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.waitForTimeout(150)
  await page.locator('.app.nav-open').waitFor({ timeout: 500 }).catch(() => drawer(page)); await flows(page, false)
  await page.evaluate(() => keyboard({ height: 330, offsetTop: 24 })); await page.waitForTimeout(150)
  await shot(page, `iphone-auto-${theme}-${lng}`)
  ok(name + ': Automações cabe na área livre', await box('.flows'), [24, 354])
  await context.close()
}

// As janelas do app: nada desfoca a tela, o texto é legível e toda ação fica ao alcance, também em tela baixa.
const account = screen => page => page.evaluate(x => dispatchEvent(new CustomEvent('claudinei:account', { detail: x })), screen)
const option = name => async page => { await page.locator('.term-card__gear').first().evaluate(e => e.click()); await page.locator('.sess-pop button').filter({ hasText: name }).first().evaluate(e => e.click()) }
const WINDOWS = { senha: account('password'), usuários: account('users'), interação: page => page.locator('.sidebar__info-btn').first().evaluate(e => e.click()),
  'como ler o uso': page => page.locator('.usage-card button').filter({ hasText: 'ⓘ' }).first().evaluate(e => e.click()), 'novo terminal': page => page.locator('.term-header__add').evaluate(e => e.click()),
  editar: option(/Editar|Edit/), excluir: option(/Excluir|Delete|Eliminar/), agendamento: async page => { await PLACES.Agendas(page); await page.locator('.sched-view__actions button').first().click() } }
const blurs = () => [...document.querySelectorAll('.modal-overlay')].flatMap(e => [e, e.firstElementChild]).map(e => getComputedStyle(e).backdropFilter)
async function windows(w, h, theme, lng) {
  for (const [what, go] of Object.entries(WINDOWS)) {
    const name = `Janela ${what} ${tag(w, theme, lng)} ${h}`, { page, context } = await open({ width: w, height: h, theme, lng, go: false, extra: screens() })
    if (w < 769) await drawer(page)
    await go(page); await page.locator('.modal-overlay').last().waitFor(); await page.waitForTimeout(250)
    await shot(page, `janela-${what.replaceAll(' ', '-')}-${w}x${h}-${theme}-${lng}`)
    ok(name + ': nada desfoca a tela', await page.evaluate(blurs), ['none', 'none'])
    ok(name + ': texto legível', await page.evaluate(faint, '.modal-overlay > *'), [])
    ok(name + ': toda ação ao alcance', await page.locator('.modal-overlay').last().evaluate(o => [...o.querySelectorAll('button, input, select, textarea')].filter(b => { if (!b.checkVisibility()) return false; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.bottom > innerHeight + 1 || r.top < -1 || r.left < -1 || r.right > innerWidth + 1 }).map(b => (b.textContent || b.placeholder || b.type).trim().slice(0, 20))), [])
    await context.close()
  }
}
// A escolha de quem liga ou desliga o vidro continua valendo, e os 23 temas ficam legíveis.
async function glass() {
  for (const [choice, wanted] of [['on', ['none', 'blur(14px)']], ['off', ['none', 'none']]]) {
    const { page, context } = await open({ width: 1280, height: 860, go: false, extra: screens(), prefs: { glass: choice } })
    await WINDOWS.senha(page); await page.locator('.modal-overlay').waitFor(); await page.waitForTimeout(150)
    ok(`Vidro ${choice === 'on' ? 'ligado' : 'desligado'} em Aparência: a janela obedece`, await page.evaluate(blurs), wanted)
    await context.close()
  }
  const { page, context } = await stage(1280, 860, 'dark-fun', 'pt-BR')
  await WINDOWS['novo terminal'](page); await page.locator('.modal-overlay').waitFor()
  await page.addStyleTag({ content: '* { transition: none !important }' })
  for (const theme of THEMES) { await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme); await page.waitForTimeout(30); ok(`Janela no tema ${theme}: texto legível`, await page.evaluate(faint, '.modal-overlay > *'), []) }
  await context.close()
}

const CASES = [[1280, 860, 'dark-fun', 'pt-BR'], [1280, 860, 'light-fun', 'en'], [390, 844, 'light-fun', 'pt-BR'], [390, 844, 'dark-fun', 'es'], [320, 640, 'dark-fun', 'en'], [320, 640, 'light-fun', 'es']]
const SCREENS = { Configurações: config, Uso: spend, Automações: auto }
const jobs = [...[1280, 390, 320].flatMap(w => ['dark-fun', 'light-fun'].map(t => part(`aviso ${w} ${t}`, () => late(w, t)))), ...['en', 'es'].map(l => part(`aviso 320 ${l}`, () => late(320, 'dark-fun', l)))]
if (!values.capture) jobs.push(part('achar', findable), part('uso estados', spendStates), part('uso largura', measure), part('auto estados', autoStates), ...Object.keys(SCREENS).map(s => part('temas ' + s, () => palettes(s))))
// Celular com o teclado aberto: a altura que sobra num aparelho pequeno e num comum.
const KEYS = [[320, 640, 360, 'light-fun', 'es'], [320, 640, 360, 'dark-fun', 'en'], [390, 844, 420, 'dark-fun', 'pt-BR'], [390, 844, 420, 'light-fun', 'es']]
jobs.push(...KEYS.flatMap(c => [part(`teclado ${c.join(' ')}`, () => typing(...c)), part(`auto teclado ${c.join(' ')}`, () => flowTyping(...c))]), ...[['dark-fun', 'pt-BR'], ['light-fun', 'es']].map(c => part('iphone ' + c.join(' '), () => iphone(...c))))
jobs.push(...[[1280, 860, 'dark-fun', 'pt-BR'], [390, 844, 'dark-fun', 'pt-BR'], [320, 640, 'light-fun', 'es'], [320, 640, 'dark-fun', 'en']].map(c => part('titulo ' + c.join(' '), () => titles(...c))))
jobs.push(part('janela vidro e temas', glass), ...[[1280, 860, 'dark-fun', 'pt-BR'], [1280, 860, 'light-fun', 'en'], [390, 844, 'light-fun', 'pt-BR'], [320, 360, 'dark-fun', 'es']].map(c => part('janela ' + c.join(' '), () => windows(...c))))
jobs.push(...Object.entries(SCREENS).flatMap(([s, go]) => CASES.map(c => part(`${s} ${c.join(' ')}`, () => go(...c)))))
await run(() => jobs)
