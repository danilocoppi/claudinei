// Cartões sobre o campo de mensagem: pergunta, licença, fila, limite, credencial e avisos.
// Mesmo palco e dados do uso diário, na cena dos pedidos (ver daily-use-fixtures.mjs).
//
//   node scripts/verify-composer-cards.mjs --assets=PASTA --out=PASTA [--capture]
import { ok, open, part, run, shot, values } from './daily-use-stage.mjs'

const WHERE = { executor: ['API de pagamentos', 'Executor'], gestor: ['API de pagamentos', 'Gestor'], revisao: ['API de pagamentos', 'Revisão'], movel: ['App móvel'], login: ['Login único'] }
const SIZES = [[320, 640], [390, 844], [390, 600], [1280, 860]]

async function at(id, options = {}) {
  const view = await open({ full: 'cards', go: false, ...options })
  const [project, tab] = WHERE[id]
  if ((options.width ?? 1280) < 700) { await view.page.locator('.mobile-topbar button').first().click(); await view.page.waitForTimeout(300) }
  await view.page.locator('.term-card').filter({ hasText: project }).first().click()
  if (tab) await view.page.locator('.engine-tab__main').filter({ hasText: tab }).click()
  await view.page.locator('.chat-compose__area').waitFor()
  // No celular, a gaveta ainda desliza sobre o campo por alguns quadros.
  if ((options.width ?? 1280) < 700) await view.page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 0)
  await view.page.waitForTimeout(600)
  return view
}

// O que dá para ver e alcançar: campo, Enviar, conversa e cada cartão.
const CARDS = '.qpanel, .pcard, .reauth, .restart-notice, .ctx-alert, .heads-up, .queue-panel, .notice-info'
const reach = sel => {
  const hit = e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 && e.contains(document.elementFromPoint(x, y)) }
  const main = document.querySelector('.chat-layout .chat-main')
  const talk = main.querySelector('.chat-scroll-wrap').getBoundingClientRect()
  return { campo: hit(main.querySelector('.chat-compose__area')), enviar: hit(main.querySelector('.chat-send')), conversa: Math.round(Math.min(talk.bottom, innerHeight) - talk.top),
    cartoes: [...main.querySelectorAll(sel)].map(e => { const r = e.getBoundingClientRect(), box = e.parentElement.closest('.chat-dock, .pcard-stack')?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }
      return [e.className.split(' ').slice(0, 2).join('.'), Math.round(Math.max(0, Math.min(r.bottom, box.bottom, innerHeight) - Math.max(r.top, box.top, 0))), Math.round(r.height)].join(' ') }) }
}

async function look() {
  await Promise.all(Object.keys(WHERE).flatMap(id => SIZES.map(async ([width, height]) => {
    for (const theme of width === 390 && height === 844 || width === 1280 ? ['dark-fun', 'light-fun'] : ['dark-fun']) {
      const { page, context } = await at(id, { width, height, theme })
      await shot(page, `${id}-${width}x${height}-${theme}`)
      if (values.capture && theme === 'dark-fun') console.log(id, width + 'x' + height, JSON.stringify(await page.evaluate(reach, CARDS)))
      await context.close()
    }
  })))
}

// Duas conversas do mesmo motor, cada uma com os seus pedidos e as suas respostas.
async function split(theme) {
  const { page, context, sent } = await at('gestor', { theme, width: 1280 })
  await page.locator('.engine-tab', { hasText: 'Executor' }).locator('.engine-tab__more').click()
  await page.getByRole('menuitem', { name: /lado/ }).click()
  await page.locator('.parallel-chat .chat-compose__area').waitFor()
  await page.waitForTimeout(500)
  await shot(page, 'dividido-1280-' + theme)
  if (!values.capture && theme === 'dark-fun') {
    ok('dividido: cada painel diz de quem é o pedido', await page.locator('.chat-main .qpanel__from').allTextContents(), ['Gestor · Codex', 'Executor · Codex'])
    ok('dividido: os dois campos à vista', await page.locator('.chat-compose__area').evaluateAll(a => a.map(e => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) })), [true, true])
    await page.locator('.parallel-chat .pcard').getByRole('button', { name: 'Negar' }).click()
    await page.locator('.parallel-chat .pcard').getByRole('button', { name: /Confirmar/ }).click()
    await page.locator('.chat-layout .qpanel__opt').first().click()
    await page.locator('.chat-layout .qpanel__actions button').last().click()
    await page.waitForTimeout(300)
    ok('dividido: a decisão vai para a aba do painel', sent.filter(m => m.type === 'answer_permission').map(m => [m.localId, m.decision]), [['executor', 'deny']])
  }
  await context.close()
}

// O que cada cena precisa garantir, em qualquer tamanho: campo, Enviar, conversa e a ação do
// primeiro pedido à vista; o resto a um toque, com nome e prazo.
const REQUEST = '.chat-layout .chat-main :is(.qpanel, .pcard)', CARD = '.chat-layout .chat-main [data-dock]'
const filled = () => [...document.querySelectorAll('.chat-main [data-dock]')].filter(c => [...c.querySelectorAll('button')].filter(b => b.checkVisibility() && /gradient/.test(getComputedStyle(b).backgroundImage) && !b.matches('.qpanel__tab')).length > 1).map(c => c.className)
const small = () => [...document.querySelectorAll('.chat-main .chat-dock :is(button, select, summary)')].filter(b => b.checkVisibility()).filter(b => { const r = b.getBoundingClientRect(); return r.height < 38 || r.width < 32 }).map(b => (b.className || b.textContent).slice(0, 30))
// Rola e espera o evento de verdade: o relógio fixo do ensaio também falsifica o
// requestAnimationFrame, e com a máquina cheia o quadro real demora mais que o dele.
const scrolling = () => { window.scrolled = async move => { const list = document.querySelector('.chat-dock__list'), from = list.scrollTop; const done = new Promise(r => { list.addEventListener('scroll', r, { once: true }); setTimeout(r, 4000) }); move(); if (list.scrollTop !== from) await done } }
async function scene(id, lng, width, height) {
  const name = `${id} ${lng} ${width}x${height}`, { page, context } = await at(id, { lng, width, height })
  await page.evaluate(scrolling)
  const view = await page.evaluate(reach, CARDS)
  ok(name + ': campo e Enviar à vista', [view.campo, view.enviar], [true, true])
  ok(name + ': sobra conversa para ler', view.conversa >= 84)
  ok(name + ': nada passa da largura', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.chat-dock *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1 || e.closest('.chat-dock__index, pre'))))
  ok(name + ': no máximo uma ação cheia por cartão', await page.evaluate(filled), [])
  if (width < 700) ok(name + ': alvos de toque', await page.evaluate(small), [])
  const first = page.locator(REQUEST).first()
  if (await first.count()) {
    ok(name + ': o pedido diz de quem é', await first.locator('.qpanel__from').textContent({ timeout: 800 }).catch(() => null), { executor: 'Executor · Codex', gestor: 'Gestor · Codex', revisao: 'Revisão · Claude Code', movel: 'Claude Code' }[id])
    ok(name + ': título e decisão do primeiro pedido à vista, sem rolar', await first.evaluate(e => {
      const hit = x => { const r = x.getBoundingClientRect(); return r.height > 12 && x.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
      return [hit(e.querySelector('.qpanel__title')), ...[...e.querySelectorAll('.qpanel__actions button')].slice(-1).map(hit)] }), [true, true])
  }
  // Rolando só a área dos cartões, toda ação de todo cartão fica ao alcance.
  ok(name + ': a aba aberta está inteira na faixa', await page.evaluate(() => { const r = document.querySelector('.engine-tab.active').getBoundingClientRect(), b = document.querySelector('.engine-tabs').getBoundingClientRect(); return r.left >= b.left - 1 && r.right <= b.right + 1 }))
  ok(name + ': toda ação de todo cartão ao alcance', await page.evaluate(async sel => {
    const miss = []
    for (const b of document.querySelectorAll(sel + ' button')) {
      if (!b.checkVisibility()) continue
      // Como faz o índice: o cartão vem ao alto, e as ações de um pedido ficam presas embaixo.
      const card = b.closest('[data-dock]')
      await window.scrolled(() => card.querySelector('.qpanel__foot') ? card.scrollIntoView({ block: 'start' }) : b.scrollIntoView({ block: 'nearest' }))
      const r = b.getBoundingClientRect()
      if (!b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) miss.push(b.textContent)
    }
    return miss
  }, CARD), [])
  const after = await page.evaluate(reach, CARDS)
  ok(name + ': e o campo não saiu do lugar', [after.campo, after.enviar], [true, true])
  // Em nenhum ponto da rolagem dá para decidir um pedido cujo título e conteúdo não estão à vista.
  if (id === 'revisao' || id === 'executor') ok(name + ': nunca um botão de decisão sem o título e o conteúdo dele', await page.evaluate(async () => {
    const list = document.querySelector('.chat-dock__list'), blind = new Set(), hit = e => { const r = e.getBoundingClientRect(); return r.height > 0 && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
    for (let y = 0; y <= list.scrollHeight - list.clientHeight; y += 12) {
      await window.scrolled(() => { list.scrollTop = y })
      for (const c of document.querySelectorAll('.chat-dock :is(.pcard, .qpanel)')) {
        const body = c.querySelector('.qpanel__body').getBoundingClientRect(), head = c.querySelector('.qpanel__head').getBoundingClientRect(), foot = c.querySelector('.qpanel__foot').getBoundingClientRect()
        const seen = Math.min(body.bottom, foot.top, list.getBoundingClientRect().bottom) - Math.max(body.top, head.bottom, list.getBoundingClientRect().top)
        if ([...c.querySelectorAll('.qpanel__actions button')].some(hit) && !(hit(c.querySelector('.qpanel__title')) && seen >= 24)) blind.add([c.className, 'rolagem', y, list.scrollTop, 'conteúdo', Math.round(seen), 'pronto', c.hasAttribute('data-ready'), 'título', Math.round(head.top), 'área', Math.round(list.getBoundingClientRect().top), Math.round(list.getBoundingClientRect().bottom)].join(' '))
      }
    }
    list.scrollTop = 0
    return [...blind]
  }), [])
  const count = await page.locator(CARD).count(), chips = page.locator('.chat-dock__index button')
  if (id === 'revisao') {
    ok(name + ': o índice lista todos os cartões', await chips.count(), count)
    const texts = await chips.allTextContents()
    ok(name + ': com o prazo de cada licença', texts.filter(x => /\d min/.test(x)).length, 2)
    await chips.last().click()
    await page.waitForTimeout(150)
    ok(name + ': o índice leva ao cartão e ao foco', await page.evaluate(() => { const e = document.activeElement, r = e.getBoundingClientRect(), d = document.querySelector('.chat-dock__list').getBoundingClientRect(); return [e.classList.contains('queue-panel'), r.top < d.bottom - 30 && r.bottom > d.top + 30] }), [true, true])
  }
  await context.close()
}

// Abrir os detalhes de um pedido empurra os de baixo sem rolar nada: as ações acompanham.
async function grow() {
  const { page, context } = await at('revisao', { width: 1280 })
  const second = page.locator('.pcard').nth(1)
  await page.evaluate(scrolling)
  await second.evaluate(e => window.scrolled(() => e.scrollIntoView({ block: 'start' })))
  ok('o segundo pedido está pronto para decidir', await second.evaluate(e => e.hasAttribute('data-ready')))
  // Sem a âncora do navegador, o crescimento não gera rolagem nem evento dela.
  await page.locator('.chat-dock__list').evaluate(e => { e.style.overflowAnchor = 'none' })
  await page.locator('.pcard').first().locator('.qpanel__body').evaluate(e => { e.style.minHeight = '900px' })
  await page.waitForTimeout(500)
  ok('empurrado para fora da vista, deixa de estar', await page.evaluate(() => [...document.querySelectorAll('.pcard')].map(e => { const r = e.getBoundingClientRect(), b = document.querySelector('.chat-dock__list').getBoundingClientRect(); return e.hasAttribute('data-ready') === (Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) >= Math.min(r.height - 1, e.querySelector('.qpanel__head').offsetHeight + e.querySelector('.qpanel__foot').offsetHeight + 32)) })), [true, true])
  await context.close()
}

// Responder um cartão não pode acertar o seguinte, perder o foco nem o que já foi escrito.
async function answer() {
  const { page, context, sent, socket } = await at('revisao', { width: 1280 })
  const live = { ...(await import('./daily-use-fixtures.mjs')).day('cards').sessions.find(s => s.localId === 'revisao') }
  socket.answer = m => {
    if (m.type !== 'answer_permission') return
    live.pendingPermissions = live.pendingPermissions.filter(p => p.requestId !== m.requestId)
    socket.push({ type: 'session_status', ...live })
  }
  const field = page.locator('.chat-compose__area'), licences = page.locator('.pcard')
  await field.fill('rascunho do campo')
  const once = licences.first().getByRole('button', { name: 'Permitir uma vez' })
  await once.scrollIntoViewIfNeeded()
  const box = await once.boundingBox()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2, { delay: 20 })
  await page.waitForTimeout(600)
  const decided = () => sent.filter(m => m.type === 'answer_permission').map(m => m.requestId + ' ' + m.decision)
  ok('dois cliques rápidos decidem um pedido só', decided(), ['r1 once'])
  ok('o outro pedido continua aberto', await licences.count(), 1)
  ok('o foco vai ao cartão que ficou, não a um botão', await page.evaluate(() => [!!document.activeElement.closest('[data-dock]'), document.activeElement.tagName]), [true, 'DIV'])
  await page.keyboard.press('Enter')
  ok('Enter solto não aprova nada', decided().length, 1)
  await licences.first().getByRole('button', { name: 'Permitir uma vez' }).click()
  await page.waitForTimeout(600)
  ok('o segundo pede o seu próprio clique', decided(), ['r1 once', 'r2 once'])
  ok('rascunho do campo intacto', await field.inputValue(), 'rascunho do campo')
  await context.close()
}

// Teclado do celular aberto: a altura cai para a metade, com o foco no campo ou na resposta.
async function tabbing() {
  const { page, context, sent } = await at('revisao', { width: 390, height: 600 })
  // De trás para a frente, da fila ao segundo pedido: o foco chega primeiro ao rodapé dele.
  await page.locator('.reauth button').focus()
  await page.keyboard.press('Shift+Tab')
  await page.waitForFunction(() => document.activeElement.closest('.pcard')?.hasAttribute('data-ready'), null, { timeout: 4000 }).catch(() => {})
  ok('pelo Tab, o pedido vem com o título antes de se decidir', await page.evaluate(() => { const c = document.activeElement.closest('.pcard'), t = c?.querySelector('.qpanel__title').getBoundingClientRect(); return [!!c, c?.hasAttribute('data-ready'), !!t && c.contains(document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2))] }), [true, true, true])
  ok('e nada foi decidido pelo caminho', sent.filter(m => m.type === 'answer_permission').length, 0)
  await context.close()
}

async function keyboard() {
  const { page, context } = await at('movel', { width: 390, height: 844 })
  await page.locator('.chat-compose__area').tap()
  await page.setViewportSize({ width: 390, height: 470 })
  await page.waitForTimeout(300)
  const view = await page.evaluate(reach, CARDS)
  ok('teclado aberto: campo, Enviar e conversa', [view.campo, view.enviar, view.conversa >= 60], [true, true, true])
  await shot(page, 'movel-teclado-campo')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.qpanel__opt').last().tap()
  await page.locator('.qpanel__free').tap()
  await page.setViewportSize({ width: 390, height: 470 })
  await page.waitForTimeout(300)
  await page.keyboard.type('30 dias')
  ok('teclado aberto: escrevo a resposta sem ela ficar coberta', await page.locator('.qpanel__free').evaluate(e => { const r = e.getBoundingClientRect(); return [e.value, e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20)))] }), ['30 dias', true])
  await shot(page, 'movel-teclado-resposta')
  ok('teclado aberto: título e botões da resposta inteiros', await page.evaluate(() => [document.querySelector('.qpanel__title'), ...document.querySelectorAll('.qpanel__actions button')].map(e => { const r = e.getBoundingClientRect(); return [r.top + 2, r.bottom - 2].every(y => e.contains(document.elementFromPoint(r.left + r.width / 2, y))) })), [true, true, true])
  await context.close()
}

const all = [look(), part('dividido', () => split('dark-fun')), part('dividido claro', () => split('light-fun'))]
await run(() => values.capture ? all : [...all, part('responder', answer), part('crescer', grow), part('teclado', keyboard), part('tab', tabbing),
  ...Object.keys(WHERE).flatMap(id => SIZES.map(([w, h]) => part(`${id} ${w}x${h}`, () => scene(id, 'pt-BR', w, h)))),
  ...['en', 'es'].flatMap(lng => ['revisao', 'login'].flatMap(id => [[320, 640], [390, 600]].map(([w, h]) => part(`${id} ${lng} ${w}`, () => scene(id, lng, w, h)))))])
