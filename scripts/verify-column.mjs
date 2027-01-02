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
const lastSent = (kit, type) => { const m = kit.sent.filter(m => m.type === type).at(-1); return m && (m.on ?? m.visible) }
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
  await page.locator('.chat-layout:not(.parallel-chat) ' + HEADER.progress).evaluate(e => e.click()); await page.waitForTimeout(300)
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

// A anotação por terminar: toda saída pergunta antes, e o que é forçado passa, mas avisa.
const ASK = '[role=alertdialog]'
const tool = (page, i) => page.locator('.browser-annot__bar button').nth(i).click()
async function drag(page, touch, from, to) {
  const b = await page.locator('.browser-annot__canvas').boundingBox(), at = ([x, y]) => ({ x: b.x + b.width * x, y: b.y + b.height * y }), a = at(from), z = at(to)
  if (!touch) { await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(z.x, z.y, { steps: 3 }); return page.mouse.up() }
  const cdp = await page.context().newCDPSession(page), send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  await send('touchStart', [a]); await send('touchMove', [z]); await send('touchEnd', [])
}
// Cada tipo de trabalho, feito como a pessoa faz. `vazio` só abre a anotação.
const WORK = {
  vazio: async () => {},
  marca: async (page, touch) => { await tool(page, 1); await drag(page, touch, [.1, .2], [.6, .5]) },
  recorte: async (page, touch) => { await tool(page, 4); await drag(page, touch, [.1, .2], [.6, .5]) },
  texto: async (page, touch) => { await tool(page, 3); await drag(page, touch, [.2, .3], [.2, .3]); await page.locator('.browser-annot__text').fill('o botão ficou torto') },
  comentário: async (page, touch) => { await tool(page, 0); await drag(page, touch, [.5, .8], [.5, .8]); await page.locator('.browser-picks input').nth(1).fill('aumentar o botão') },
}
async function annotate(page, kind, touch) {
  await page.locator('.browser-head__btn[aria-pressed]').click()
  await page.locator('.browser-annot__canvas').waitFor()
  await WORK[kind](page, touch); await page.waitForTimeout(150)
}
const EXITS = {
  conversa: [page => page.locator('.right-column__back').click(), null],
  lateral: [page => page.locator('.right-column [role=tab]').nth(1).click(), 'side'],
  acompanhamento: [page => page.locator('.right-column [role=tab]').nth(0).click(), 'progress'],
  fechar: [page => page.locator('.right-column__btn').last().click(), null],
  atalho: [page => page.keyboard.press('Alt+b'), null],
  aba: [page => page.locator('.engine-tab__main').filter({ hasText: 'Revisão' }).evaluate(e => e.click()), 'outro'],
  terminal: [page => page.locator('.sidebar :is(.term-card, .rail-row)').nth(3).click(), 'outro'],
  início: [page => page.locator('.sidebar__logo').click(), 'fora'],
  cancelar: [page => page.locator('.browser-annot__bar button').nth(6).click(), 'browser'],
  Esc: [async page => { await page.locator('.browser-annot').focus(); await page.keyboard.press('Escape') }, 'browser'],
  desligar: [page => page.locator('.browser-head__btn').last().click(), 'progress'],
}
const browsing = async (w, h, theme, lng, more = {}) => {
  const view = await enter({ w, h, theme, lng, view: 'browser', ...more }), { page } = view
  await page.addStyleTag({ content: '* { transition: none !important }' })
  if (await shownView(page) !== 'browser') { await page.locator(HEADER.browser).last().click(); await page.waitForTimeout(350) }
  await page.locator('.browser-screen__canvas').waitFor()
  return { ...view, touch: more.touch ?? w < 900 }
}
const asked = page => page.locator(ASK).count()
async function leaving(w, h, theme, lng, kind, exit) {
  const name = `Anotação ${tag(w, h, theme, lng)}, ${kind}, ${exit}`, view = await browsing(w, h, theme, lng), { page, kit, touch } = view, [go, to] = EXITS[exit]
  const title = await page.locator('.engine-tab--active, .engine-tab[aria-selected=true]').first().innerText().catch(() => '')
  await annotate(page, kind, touch)
  if (h < 520) { const tall = await page.locator('.browser-annot__area').evaluate(e => e.clientHeight); ok(name + `: em tela baixa sobra imagem para anotar (${tall} px)`, tall >= 110) }
  await go(page); await page.waitForTimeout(250)
  if (kind === 'vazio') ok(name + ': sem trabalho, sai direto', await asked(page), 0)
  else {
    ok(name + ': pergunta antes, com a anotação ainda ali', [await asked(page), await page.locator('.browser-annot').count(), lastSent(kit, 'freeze')], [1, 1, true])
    if (!await asked(page)) return view.context.close()
    await shot(page, `perder-${exit}-${w}x${h}-${theme}-${lng}`)
    ok(name + ': o diálogo tem nome, texto, e o foco dentro dele', await page.locator(ASK).evaluate(e => [document.getElementById(e.getAttribute('aria-labelledby'))?.innerText.length > 5, document.getElementById(e.getAttribute('aria-describedby'))?.innerText.length > 20, e.contains(document.activeElement)]), [true, true, true])
    ok(name + ': inteiro na tela, legível e com alvos de toque', [await page.locator(ASK).evaluate(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }), await page.evaluate(faint, ASK), touch ? await page.evaluate(small, ASK) : []], [true, [], []])
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
    ok(name + ': o Tab fica no diálogo', await page.locator(ASK).evaluate(e => e.contains(document.activeElement)))
    await page.keyboard.press('Escape'); await page.waitForTimeout(150)
    ok(name + ': Esc continua a edição, com o trabalho e o foco nela', [await asked(page), await shownView(page), await page.locator('.browser-annot').evaluate(e => e.contains(document.activeElement)), await work(page, kind)], [0, 'browser', true, true])
    await go(page); await page.waitForTimeout(450)
    await page.locator(ASK + ' button').last().click(); await page.waitForTimeout(300)
  }
  ok(name + ': sair descongela e chega aonde foi pedido', [await page.locator('.browser-annot').count(), lastSent(kit, 'freeze'), to === 'outro' ? title !== await page.locator('.engine-tab--active, .engine-tab[aria-selected=true]').first().innerText().catch(() => '-') : to === 'fora' ? await page.locator('.chat-layout').count() === 0 : await shownView(page) === to], [0, false, true])
  if (to !== 'browser') ok(name + ': e a tela para de ser transmitida', lastSent(kit, 'visible'), false)
  await view.context.close()
}
const work = (page, kind) => page.evaluate(kind => {
  const bar = [...document.querySelectorAll('.browser-annot__bar button')]
  return kind === 'comentário' ? [...document.querySelectorAll('.browser-picks input')].some(e => e.value === 'aumentar o botão') : kind === 'recorte' ? true : bar[5]?.disabled === false
}, kind)
// O que é forçado não espera resposta: a página trocada, o acesso retirado, a conta que saiu.
async function forced() {
  for (const [what, act, wanted] of [
    ['o agente troca a página', v => v.kit.live.say({ url: 'https://outra.exemplo/', pages: [{ id: 2, active: true, origin: 'https://outra.exemplo', title: 'Outra' }] }), [0, 0, 'browser', true]],
    ['o servidor recusa a tela', v => v.kit.live.hang(1008), [0, 0, 'browser', true]],
    ['a conta sai', v => v.page.evaluate(() => window.dispatchEvent(new Event('claudinei:unauthorized'))), [0, 0, null, false]],
  ]) for (const asking of [false, true]) {
    const view = await browsing(1280, 860, 'dark-fun', 'pt-BR'), { page } = view
    await annotate(page, 'marca', false)
    if (asking) { await EXITS.fechar[0](page); await page.waitForTimeout(150) }
    await act(view); await page.waitForTimeout(350)
    const got = [await page.locator('.browser-annot').count(), await asked(page), await shownView(page), await page.getByText('a anotação foi descartada').isVisible().catch(() => false)]
    if (!asking) await shot(page, 'forcado-' + what.replaceAll(' ', '-'))
    ok(`Anotação: ${what}${asking ? ' com a pergunta aberta' : ''}, e nada segura nem some calado`, got, wanted)
    await view.context.close()
  }
  const view = await browsing(1280, 860, 'dark-fun', 'pt-BR'), { page } = view
  await annotate(page, 'marca', false)
  await page.setViewportSize({ width: 820, height: 860 }); await page.waitForTimeout(350)
  ok('Anotação: estreitar a janela não a perde', [await page.locator('.browser-annot').count(), await shownView(page), await work(page, 'marca')], [1, 'browser', true])
  await view.context.close()
}

// O endereço: a origem à primeira vista, e o endereço inteiro ao tocar nele.
const LONG = 'https://conferencia-de-pagamentos.time-de-integracoes.homologacao.loja-exemplo.com.br/checkout/pagamento/revisao?pedido=48213&origem=painel&campanha=volta-as-aulas#resumo'
const eye = page => page.evaluate(() => {
  const field = document.querySelector('.browser-head__addr'), origin = document.querySelector('.browser-addr__origin')
  if (!origin) { const c = document.createElement('canvas').getContext('2d'), s = getComputedStyle(field); c.font = s.font; let n = field.value.length; while (n && c.measureText(field.value.slice(0, n)).width > field.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)) n--; return field.value.slice(0, n) }
  // O que aparece de cada letra, e não o que está no texto: a origem pode perder o começo.
  const box = origin.getBoundingClientRect(), walk = document.createTreeWalker(origin, NodeFilter.SHOW_TEXT); let out = origin.previousElementSibling?.textContent ?? ''
  for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = 0; i < n.data.length; i++) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const c = r.getBoundingClientRect(); if (c.left >= box.left - 1 && c.right <= box.right + 1) out += n.data[i] }
  return out
})
const room = page => page.locator('.browser-screen').evaluate(e => e.clientHeight)
async function address(w, h, theme, lng, width, floor) {
  for (const [what, url, host] of [['comum', undefined, 'homologacao.exemplo'], ['longo', LONG, 'loja-exemplo.com.br'], ['local', 'http://192.168.0.10:5173/pedidos', 'http://192.168.0.10:5173']]) {
    const name = `Endereço ${what} ${tag(w, h, theme, lng)}${w > 900 ? ` coluna ${width}` : ''}`, view = await browsing(w, h, theme, lng, { width, state: url && { url } }), { page, kit, touch } = view, full = url ?? 'https://homologacao.exemplo/checkout/pagamento?pedido=48213'
    const seenOrigin = await eye(page)
    await shot(page, `endereco-${what}-${w}x${h}-${width}-${theme}-${lng}`)
    ok(`${name}: a origem se lê à primeira vista (${seenOrigin})`, seenOrigin.includes(host))
    const left = await room(page); measures[`${w}x${h} coluna ${width} ${lng} ${what}`] = left
    ok(`${name}: sobra tela para a página (${left} px)`, left >= floor)
    ok(`${name}: todos os comandos à vista e nada passa da largura`, [await page.locator('.browser-head button, .browser-meta button, .browser-inspect').evaluateAll((a, f) => a.filter(e => !Function('return ' + f)()(e)).map(e => e.ariaLabel || e.innerText), gear(inView)), await page.evaluate(wide, '.right-column')], [[], []])
    ok(`${name}: texto legível e alvos de toque`, [await page.evaluate(faint, '.right-column'), touch ? await page.evaluate(small, '.right-column') : []], [[], []])
    if (!url) for (const [i, menu] of [[0, '.browser-records'], [1, '.browser-sizes']]) {
      const button = page.locator('.browser-meta > button.browser-meta__btn, .browser-meta > div > button.browser-meta__btn').nth(i)
      await button.click(); await page.locator(menu).waitFor(); await page.waitForTimeout(100)
      if (i) await shot(page, `medidas-${w}x${h}-${width}-${theme}-${lng}`)
      ok(`${name}: o menu ${menu} abre abaixo da faixa, sem cobrir botão, e cabe na coluna`, await page.locator(menu).evaluate((e, top) => { const r = e.getBoundingClientRect(), c = e.closest('.browser-col').getBoundingClientRect(); return [r.top >= top, r.bottom <= c.bottom, r.height >= 90] }, await page.locator('.browser-meta').evaluate(e => e.getBoundingClientRect().bottom)), [true, true, true])
      await button.click(); await page.locator(menu).waitFor({ state: 'detached' })
    }
    const field = page.locator('.browser-head__addr'), before = await page.locator('.browser-screen__stage').boundingBox()
    if (touch) await field.tap(); else await field.click()
    await page.waitForTimeout(150)
    await shot(page, `endereco-aberto-${what}-${w}x${h}-${width}-${theme}-${lng}`)
    ok(`${name}: tocar nele mostra o endereço inteiro, sem mexer na página`, [await field.evaluate(e => [e.value, e.scrollHeight <= e.clientHeight + 1, e.scrollWidth <= e.clientWidth + 1, parseFloat(getComputedStyle(e).fontSize)]), await page.locator('.browser-screen__stage').boundingBox()], [[full, true, true, touch ? 16 : 12.5], before])
    ok(`${name}: aberto, ele tem a largura da faixa`, await field.evaluate(e => e.closest('.browser-head').clientWidth - e.offsetWidth), 16)
    await page.keyboard.type('novo.exemplo/entrada'); await page.keyboard.press('Enter'); await page.waitForTimeout(80)
    ok(`${name}: digitar troca tudo, e o Enter vai uma vez`, kit.sent.filter(m => m.type === 'navigate'), [{ type: 'navigate', url: 'novo.exemplo/entrada' }])
    await field.focus(); await page.keyboard.press('End'); await page.keyboard.type('&x=1'); await page.keyboard.press('Escape'); await page.waitForTimeout(80)
    ok(`${name}: Esc desiste e volta ao endereço da página`, [await field.inputValue(), await eye(page), kit.sent.filter(m => m.type === 'navigate').length], [full, seenOrigin, 1])
    if (!touch) {
      await page.locator('.browser-head__btn').first().focus()
      const order = [await page.evaluate(() => (document.activeElement.closest('.browser-addr') ?? document.activeElement).getBoundingClientRect().toJSON())]
      for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); order.push(await page.evaluate(() => (document.activeElement.closest('.browser-addr') ?? document.activeElement).getBoundingClientRect().toJSON())) }
      const line = r => Math.round((r.top + Math.min(r.height, 28) / 2) / 16)
      ok(`${name}: o Tab segue a ordem que se vê`, order.every((r, i) => !i || line(r) > line(order[i - 1]) || line(r) === line(order[i - 1]) && r.left > order[i - 1].left))
    }
    await view.context.close()
  }
}
// Sem página aberta ainda, o endereço não toma a linha de quem precisa dela, e digitar nele tem espaço.
async function blank() {
  const view = await browsing(320, 460, 'dark-fun', 'pt-BR', { state: { url: '', pages: undefined } }), { page } = view
  ok('Endereço vazio 320x460: divide a linha com os botões', await page.evaluate(() => { const a = document.querySelector('.browser-addr').getBoundingClientRect(), b = document.querySelector('.browser-head__btn').getBoundingClientRect(); return Math.abs(a.top - b.top) < 4 }))
  const before = await room(page)
  await page.locator('.browser-head__addr').tap(); await page.keyboard.type('localhost:5173'); await page.waitForTimeout(100)
  ok('Endereço vazio 320x460: digitar nele usa a faixa toda, sem empurrar a página', [await page.locator('.browser-head__addr').evaluate(e => [e.offsetWidth >= 300, e.value]), await room(page)], [[true, 'localhost:5173'], before])
  await view.context.close()
}
const measures = {}
process.on('exit', () => { if (Object.keys(measures).length) console.log('Altura da tela do navegador (px):', JSON.stringify(measures)) })

const OVER = [[390, 844, 'dark-fun', 'pt-BR'], [390, 844, 'light-fun', 'en'], [320, 640, 'light-fun', 'es'], [320, 640, 'dark-fun', 'pt-BR'], [844, 390, 'dark-fun', 'en'], [860, 700, 'light-fun', 'pt-BR']]
await run(() => [...OVER.map(c => part('cobre ' + c.join(' '), () => over(...c))), ...[[390, 844], [844, 390]].map(c => part('agente ' + c.join(' '), () => agent(...c))),
  ...[[320, 640, 360, 'light-fun', 'es'], [390, 844, 420, 'dark-fun', 'pt-BR']].map(c => part('teclado ' + c.join(' '), () => typing(...c))), ...[['dark-fun', 'pt-BR'], ['light-fun', 'es']].map(c => part('lado ' + c.join(' '), () => beside(...c))),
  part('largura e divisão', shrinking), part('sem https', plain),
  ...[[390, 844, 'dark-fun', 'pt-BR', 'marca', 'conversa'], [320, 640, 'light-fun', 'es', 'marca', 'lateral'], [390, 844, 'light-fun', 'en', 'marca', 'acompanhamento'], [320, 360, 'dark-fun', 'pt-BR', 'marca', 'conversa'], [844, 390, 'dark-fun', 'en', 'marca', 'Esc'], [390, 844, 'dark-fun', 'pt-BR', 'marca', 'cancelar'],
    [390, 844, 'light-fun', 'es', 'recorte', 'conversa'], [390, 844, 'dark-fun', 'en', 'texto', 'conversa'], [320, 640, 'dark-fun', 'pt-BR', 'comentário', 'lateral'], [390, 844, 'dark-fun', 'pt-BR', 'vazio', 'conversa'], [860, 700, 'light-fun', 'pt-BR', 'marca', 'terminal'],
    ...[['marca', 'fechar'], ['marca', 'lateral'], ['marca', 'aba'], ['marca', 'terminal'], ['marca', 'início'], ['marca', 'atalho'], ['marca', 'desligar'], ['vazio', 'fechar'], ['vazio', 'terminal'], ['vazio', 'Esc']].map((c, i) => [1280, 860, i % 2 ? 'light-fun' : 'dark-fun', ['pt-BR', 'en', 'es'][i % 3], ...c])].map(c => part('anotação ' + c.join(' '), () => leaving(...c))), part('anotação forçada', forced), part('endereço vazio', blank),
  ...[[320, 640, 'dark-fun', 'pt-BR', 515, 385], [320, 640, 'light-fun', 'en', 515, 385], [390, 844, 'light-fun', 'es', 515, 560], [320, 360, 'dark-fun', 'es', 515, 120], [844, 390, 'dark-fun', 'en', 515, 200], [1280, 860, 'dark-fun', 'pt-BR', 515, 640], [1280, 860, 'light-fun', 'en', 360, 600]].map(c => part('endereço ' + c.join(' '), () => address(...c))),
  part('temas', palettes)])
