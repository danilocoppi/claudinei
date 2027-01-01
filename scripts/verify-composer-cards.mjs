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
async function scene(id, lng, width, height) {
  const name = `${id} ${lng} ${width}x${height}`, { page, context } = await at(id, { lng, width, height })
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
      b.scrollIntoView({ block: 'nearest' }); await new Promise(requestAnimationFrame)
      const r = b.getBoundingClientRect()
      if (!b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) miss.push(b.textContent)
    }
    return miss
  }, CARD), [])
  const after = await page.evaluate(reach, CARDS)
  ok(name + ': e o campo não saiu do lugar', [after.campo, after.enviar], [true, true])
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
  ok('teclado aberto: o botão da resposta está à vista', await page.locator('.qpanel__actions button').last().evaluate(e => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }))
  await context.close()
}

const all = [look(), part('dividido', () => split('dark-fun')), part('dividido claro', () => split('light-fun'))]
await run(() => values.capture ? all : [...all, part('responder', answer), part('teclado', keyboard),
  ...Object.keys(WHERE).flatMap(id => SIZES.map(([w, h]) => part(`${id} ${w}x${h}`, () => scene(id, 'pt-BR', w, h)))),
  ...['en', 'es'].flatMap(lng => ['revisao', 'login'].flatMap(id => [[320, 640], [390, 600]].map(([w, h]) => part(`${id} ${lng} ${w}`, () => scene(id, lng, w, h)))))])
