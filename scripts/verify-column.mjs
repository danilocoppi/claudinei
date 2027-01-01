// A coluna da direita: alternar entre conversa, acompanhamento, lateral e navegador no celular e em
// área estreita, sem perder rascunho, foco, ponto da leitura nem a tela certa.
//
//   node scripts/verify-column.mjs --assets=PASTA --out=PASTA [--only=texto]
import { column } from './column-fixtures.mjs'
import { drawer, ok, open, part, run, shot } from './daily-use-stage.mjs'
import { THEMES, faint, inView, small, wide } from './page-checks.mjs'

const gear = s => s.toString()
const seen = (page, selector) => page.locator(selector).first().evaluate((e, f) => Function('return ' + f)()(e), gear(inView)).catch(() => false)
const VIEWS = ['progress', 'side', 'browser']
const HEADER = { progress: '.progress-btn', browser: '.browser-btn' }
const tag = (w, h, theme, lng) => `${w}x${h} ${theme === 'dark-fun' ? 'escuro' : 'claro'} ${lng}`

// Entra no Gestor com a coluna lembrada aberta, como quem volta ao aparelho.
async function enter({ w, h, theme = 'dark-fun', lng = 'pt-BR', touch = w < 900, view = 'progress', width = 515, uuid = true, tab = true, state } = {}) {
  const kit = column({ tab, state }), deleted = []
  const stage = await open({ width: w, height: h, theme, lng, touch, go: false, extra: kit.extra, sockets: kit.sockets,
    local: { 'claudinei:progressOpen': '1', 'claudinei:column': JSON.stringify({ view, previous: null, fullscreen: false, marks: {} }), 'claudinei:columnWidths': JSON.stringify({ progress: width, side: width, browser: width }) } })
  const { page } = stage
  page.on('request', r => { if (r.method() === 'DELETE') deleted.push(new URL(r.url()).pathname) })
  // O palco não é HTTPS. Só o ensaio próprio deixa faltar o que o navegador não dá nesse caso.
  if (uuid) await page.evaluate(() => { crypto.randomUUID ??= () => '00000000-0000-4000-8000-000000000001' })
  if (w < 769) await drawer(page)
  await page.locator('.term-card, .rail-row').and(page.locator(':has([title="API de pagamentos"]), [title^="API de pagamentos"]')).first().click()
  await page.waitForTimeout(250)
  await page.locator('.engine-tab__main').filter({ hasText: 'Gestor' }).evaluate(e => e.click())
  await page.waitForTimeout(600)
  return { ...stage, kit, deleted }
}
const shownView = page => page.evaluate(() => { const c = document.querySelector('.right-column'); return c?.checkVisibility({ visibilityProperty: true }) ? c.dataset.view : null })
const go = async (page, view) => { await page.locator('.right-column [role=tab]').nth(VIEWS.indexOf(view)).click({ timeout: 2500 }); await page.waitForTimeout(250) }
const chat = async page => { await page.locator('.right-column__back').click({ timeout: 2500 }); await page.waitForTimeout(250) }
const place = (page, selector) => page.locator(selector).first().evaluate(e => Math.round(e.scrollTop))

// Onde a coluna cobre a conversa: o celular, deitado ou em pé, e a janela estreita do computador.
async function over(w, h, theme, lng) {
  const name = 'Coluna ' + tag(w, h, theme, lng), view = await enter({ w, h, theme, lng }), { page, deleted } = view
  ok(name + ': entrar no terminal mostra a conversa', [await shownView(page), await seen(page, '.chat-compose__area')], [null, true])
  const width = await page.locator('.chat-compose__area').evaluate(e => e.offsetWidth)
  ok(name + `: o campo da conversa tem largura para escrever (${width} px)`, width >= 180)
  // Lê mais acima e deixa um rascunho, para ver se os dois continuam lá na volta.
  await page.locator('.chat-compose__area').fill('rascunho da conversa')
  await page.locator('[data-testid=chat-scroll]').evaluate(e => { e.scrollTop = Math.max(0, e.scrollTop - 260) }); await page.waitForTimeout(250)
  const reading = await place(page, '[data-testid=chat-scroll]')
  await page.locator(HEADER.progress).last().focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(350)
  for (const v of VIEWS) {
    await go(page, v)
    await shot(page, `${v}-${w}x${h}-${theme}-${lng}`)
    const at = `${name} ${v}`
    ok(at + ': a aba aberta se destaca e todos os lugares aparecem, com nome', await page.locator('.right-column__bar button').evaluateAll((a, f) => [a.every(e => Function('return ' + f)()(e) && e.innerText.trim().length > 2), a.filter(e => e.getAttribute('aria-selected') === 'true').length], gear(inView)), [true, 1])
    ok(at + ': nada passa da largura', await page.evaluate(wide, '.right-column'), [])
    ok(at + ': texto legível', await page.evaluate(faint, '.right-column'), [])
    if (w < 900) ok(at + ': alvos de toque', await page.evaluate(small, '.right-column'), [])
    ok(at + ': há uma saída escrita para a conversa', await seen(page, '.right-column__back'))
  }
  // A lateral: rascunho e leitura sobrevivem à ida a outro lugar.
  await go(page, 'side')
  await page.locator('.side-col__area').fill('rascunho da lateral')
  await page.locator('.side-col__body').evaluate(e => { e.scrollTop = 120 }); await page.waitForTimeout(120)
  await go(page, 'browser'); await go(page, 'side')
  ok(name + ': voltar à lateral devolve o rascunho e o ponto da leitura', [await page.locator('.side-col__area').inputValue(), await place(page, '.side-col__body')], ['rascunho da lateral', 120])
  // O Tab não entra no que a coluna cobre.
  const behind = []
  for (let i = 0; i < 16; i++) { await page.keyboard.press('Tab'); const at = await page.evaluate(() => { const e = document.activeElement; return e.closest('.chat-main, .mobile-topbar') ? e.className : null }); if (at) behind.push(at) }
  ok(name + ': o Tab não para em nada atrás da coluna', behind, [])
  await chat(page)
  await shot(page, `conversa-${w}x${h}-${theme}-${lng}`)
  ok(name + ': voltar à conversa não encerra a lateral', deleted, [])
  ok(name + ': a conversa volta com o rascunho e no mesmo ponto', [await page.locator('.chat-compose__area').inputValue(), Math.abs(await place(page, '[data-testid=chat-scroll]') - reading) <= 2], ['rascunho da conversa', true])
  if (w < 769) ok(name + ': a barra do alto ainda diz de que terminal é a conversa', await page.locator('.mobile-topbar__title').evaluate(e => e.clientWidth >= Math.min(84, e.scrollWidth)))
  ok(name + ': o foco volta a quem abriu', await page.evaluate(() => document.activeElement?.classList.contains('progress-btn')))
  const entry = page.locator('.hdr-btn').filter({ has: page.locator('svg path[d^="M14 4H5"]') }).last()
  await entry.click({ timeout: 2500 }); await page.waitForTimeout(250)
  ok(name + ': da conversa à lateral num toque, com o rascunho dela', [await shownView(page), await page.locator('.side-col__area').inputValue()], ['side', 'rascunho da lateral'])
  await view.context.close()
}

// O agente abre uma página enquanto alguém digita na conversa.
async function agent(w, h) {
  const name = `Agente abre o navegador ${w}x${h}`, view = await enter({ w, h, tab: false }), { page } = view
  await page.locator('.chat-compose__area').focus(); await page.keyboard.type('estou escre')
  await view.socket.push({ type: 'browser_tab', projectId: 1, engine: 'codex', open: true, by: 'agent' })
  await page.waitForTimeout(350); await page.keyboard.type('vendo')
  ok(name + ': a conversa continua na frente e o texto inteiro', [await shownView(page), await page.locator('.chat-compose__area').inputValue(), await seen(page, '.chat-compose__area')], [null, 'estou escrevendo', true])
  ok(name + ': e o botão do navegador avisa', await page.locator('.browser-btn .progress-btn__dot').last().isVisible().catch(() => false))
  await view.context.close()
}

// Teclado aberto na lateral: no Android a página encolhe; no iPhone ele passa por cima.
async function typing(w, h, low, theme, lng) {
  const name = `Lateral com teclado ${tag(w, low, theme, lng)}`, view = await enter({ w, h, theme, lng }), { page } = view
  await page.locator(HEADER.progress).last().click(); await page.waitForTimeout(200); await go(page, 'side')
  await page.locator('.side-col__area').focus(); await page.setViewportSize({ width: w, height: low }); await page.waitForTimeout(250)
  await page.keyboard.type('E se o cliente trocar de chave no meio do mês?')
  await shot(page, `teclado-${w}x${low}-${theme}-${lng}`)
  ok(name + ': campo, enviar e a volta para a conversa à vista', [await seen(page, '.side-col__area'), await seen(page, '.side-col__send'), await seen(page, '.right-column__back')], [true, true, true])
  const room = await page.locator('.side-col__body').evaluate(e => e.clientHeight)
  ok(name + `: sobra conversa para ler (${room} px)`, room >= 90)
  await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(150)
  await page.evaluate(() => { const v = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1, width: innerWidth }); Object.defineProperty(window, 'visualViewport', { value: v, configurable: true }); window.keyboard = n => { Object.assign(v, n); v.dispatchEvent(new Event('resize')) } })
  await chat(page); await page.locator(HEADER.progress).last().click(); await page.waitForTimeout(200); await go(page, 'side')
  await page.locator('.side-col__area').focus(); await page.evaluate(() => keyboard({ height: 330, offsetTop: 20 })); await page.waitForTimeout(200)
  await shot(page, `iphone-${w}-${theme}-${lng}`)
  ok(name + ': no iPhone, a coluna cabe no que o teclado deixa livre', await page.locator('.side-col__send').evaluate(e => e.getBoundingClientRect().bottom <= 350 && document.querySelector('.right-column__bar').getBoundingClientRect().top >= 20))
  await view.context.close()
}

// Computador: a coluna ao lado, com a largura de ~515 px, a mínima e a conversa dividida.
async function beside(theme, lng) {
  for (const width of [515, 280]) {
    const name = `Coluna de ${width} px ${theme === 'dark-fun' ? 'escuro' : 'claro'} ${lng}`, view = await enter({ w: 1280, h: 860, theme, lng, width }), { page, deleted } = view
    for (const v of VIEWS) {
      await go(page, v)
      await shot(page, `lado-${v}-${width}-${theme}-${lng}`)
      ok(`${name} ${v}: conversa e coluna lado a lado, as duas utilizáveis`, [await shownView(page), await seen(page, '.chat-compose__area'), await page.locator('.chat-compose__area').evaluate(e => e.offsetWidth >= 180)], [v, true, true])
      ok(`${name} ${v}: todas as abas à vista, com nome ou dica`, await page.locator('.right-column [role=tab]').evaluateAll((a, f) => a.every(e => Function('return ' + f)()(e) && (e.title || e.innerText).length > 2), gear(inView)))
      ok(`${name} ${v}: fechar a coluna é o mesmo × em toda vista`, await page.locator('.right-column__bar .right-column__btn').count(), 2)
      ok(`${name} ${v}: texto legível`, await page.evaluate(faint, '.right-column'), [])
      ok(`${name} ${v}: nada passa da largura`, await page.evaluate(wide, '.right-column'), [])
    }
    await go(page, 'side'); await page.locator('.side-col__area').fill('fica aqui')
    await page.locator('.right-column__btn').last().click(); await page.waitForTimeout(200)
    ok(name + ': o × fecha a coluna sem encerrar a lateral', [await shownView(page), deleted], [null, []])
    await view.context.close()
  }
}
async function shrinking() {
  const view = await enter({ w: 1280, h: 860 }), { page } = view
  await page.locator('.chat-compose__area').fill('no meio de uma frase')
  await page.setViewportSize({ width: 820, height: 860 }); await page.waitForTimeout(300)
  await shot(page, 'estreitou-820')
  ok('Estreitar a janela deixa a conversa, com o campo inteiro', [await shownView(page), await page.locator('.chat-compose__area').inputValue(), await page.locator('.chat-compose__area').evaluate(e => e.offsetWidth >= 250)], [null, 'no meio de uma frase', true])
  await page.setViewportSize({ width: 1280, height: 860 }); await page.waitForTimeout(300)
  ok('Alargar traz a coluna de volta ao lado', [await shownView(page), await seen(page, '.chat-compose__area')], ['progress', true])
  // Duas conversas: a coluna cobre só a do lado dela, e a outra segue em uso.
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.locator('.engine-tab').filter({ hasText: 'Revisão' }).locator('.engine-tab__more').evaluate(e => e.click()); await page.waitForTimeout(200)
  await page.getByRole('menuitem', { name: /lado/i }).or(page.getByRole('button', { name: /lado/i })).first().evaluate(e => e.click()); await page.locator('.parallel-chat textarea').first().waitFor(); await page.waitForTimeout(400)
  await page.locator('.parallel-chat textarea').first().fill('texto da segunda')
  await page.locator('.chat-layout ' + HEADER.progress).evaluate(e => e.click()); await page.waitForTimeout(300)
  await shot(page, 'dividida-1280')
  ok('Com duas conversas, a coluna cobre só a do lado dela', await page.evaluate(() => { const c = document.querySelector('.right-column').getBoundingClientRect(), b = document.querySelector('.parallel-chat').getBoundingClientRect(), l = document.querySelector('.chat-layout').getBoundingClientRect(); return [c.left >= l.left - 1 && c.right <= l.right + 1, c.right <= b.left + 1 || c.left >= b.right - 1, document.querySelector('.parallel-chat textarea').value] }), [true, true, 'texto da segunda'])
  await view.context.close()
}
// Pelo endereço da rede local, sem HTTPS, o navegador não dá `crypto.randomUUID`.
async function plain() {
  const view = await enter({ w: 390, h: 844, uuid: false, view: 'browser' }), { page } = view
  if (await page.locator('.app').count() && await shownView(page) !== 'browser') { await page.locator(HEADER.browser).last().click(); await page.waitForTimeout(600) }
  await shot(page, 'sem-https-390')
  ok('Sem HTTPS, abrir o navegador não derruba a tela', [await page.locator('.app').count(), await page.locator('.browser-screen__canvas').count()], [1, 1])
  await view.context.close()
}
async function palettes() {
  const view = await enter({ w: 390, h: 844 }), { page } = view
  await page.locator(HEADER.progress).last().click(); await page.waitForTimeout(200); await go(page, 'side')
  await page.addStyleTag({ content: '* { transition: none !important }' })
  for (const theme of THEMES) { await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme); await page.waitForTimeout(40); ok(`Abas da coluna no tema ${theme}: texto legível`, await page.evaluate(faint, '.right-column__bar'), []) }
  await view.context.close()
}

const OVER = [[390, 844, 'dark-fun', 'pt-BR'], [390, 844, 'light-fun', 'en'], [320, 640, 'light-fun', 'es'], [320, 640, 'dark-fun', 'pt-BR'], [844, 390, 'dark-fun', 'en'], [860, 700, 'light-fun', 'pt-BR']]
await run(() => [...OVER.map(c => part('cobre ' + c.join(' '), () => over(...c))), ...[[390, 844], [844, 390]].map(c => part('agente ' + c.join(' '), () => agent(...c))),
  ...[[320, 640, 360, 'light-fun', 'es'], [390, 844, 420, 'dark-fun', 'pt-BR']].map(c => part('teclado ' + c.join(' '), () => typing(...c))), ...[['dark-fun', 'pt-BR'], ['light-fun', 'es']].map(c => part('lado ' + c.join(' '), () => beside(...c))),
  part('largura e divisão', shrinking), part('sem https', plain), part('temas', palettes)])
