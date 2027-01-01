// Cartões sobre o campo de mensagem: pergunta, licença, fila, limite, credencial e avisos.
// Mesmo palco e dados do uso diário, na cena dos pedidos (ver daily-use-fixtures.mjs).
//
//   node scripts/verify-composer-cards.mjs --assets=PASTA --out=PASTA [--capture]
import { NOW, licence, outside } from './daily-use-fixtures.mjs'
import { ok, open, part, run, shot, values } from './daily-use-stage.mjs'

const WHERE = { executor: ['API de pagamentos', 'Executor'], gestor: ['API de pagamentos', 'Gestor'], revisao: ['API de pagamentos', 'Revisão'], movel: ['App móvel'], login: ['Login único'] }
const SIZES = [[320, 640], [390, 844], [390, 600], [1280, 860]]

async function at(id, options = {}) {
  const view = await open({ full: 'cards', go: false, ...options })
  const [project, tab] = WHERE[id], narrow = (options.width ?? 1280) <= 768
  if (narrow) { await view.page.locator('.mobile-topbar button').first().click(); await view.page.waitForTimeout(300) }
  await view.page.locator('.term-card').filter({ hasText: project }).first().click()
  if (tab) await view.page.locator('.engine-tab__main').filter({ hasText: tab }).click()
  await view.page.locator('.chat-compose__area').waitFor()
  // No celular, a gaveta ainda desliza sobre o campo por alguns quadros.
  if (narrow) await view.page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 0)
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
// Em nenhum ponto da rolagem dá para decidir um pedido cujo título e conteúdo não estão à
// vista. No aperto as ações vêm depois do conteúdo, e o título segue preso.
const sweep = async () => {
  const list = document.querySelector('.chat-dock__list'), blind = new Set(), hit = e => { const r = e.getBoundingClientRect(); return r.height > 0 && e.contains(document.elementFromPoint(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2)) }
  for (let y = 0; y <= list.scrollHeight - list.clientHeight; y += 12) {
    await window.scrolled(() => { list.scrollTop = y })
    for (const c of document.querySelectorAll('.chat-dock :is(.pcard, .qpanel, .browser-login, .wake-card)')) {
      const box = list.getBoundingClientRect(), head = c.querySelector('.qpanel__head, legend, .wake-card__title').getBoundingClientRect(), foot = c.querySelector('.qpanel__foot, footer, .wake-card__actions')
      const shown = Math.min(foot.getBoundingClientRect().top, box.bottom) - Math.max(head.bottom, box.top)
      if ([...foot.querySelectorAll('button')].some(hit) && !(hit(c.querySelector('.dock-title')) && shown >= (c.hasAttribute('data-tight') ? 12 : 24))) blind.add([c.className, 'rolagem', y, 'conteúdo', Math.round(shown), 'pronto', c.hasAttribute('data-ready')].join(' '))
    }
  }
  list.scrollTop = 0
  return [...blind]
}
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
      // Como faz o índice: o cartão vem ao alto, e as ações de um pedido ficam presas embaixo (ou, no aperto, depois dele).
      const card = b.closest('[data-dock]')
      await window.scrolled(() => card.querySelector('.qpanel__foot') && !card.hasAttribute('data-tight') ? card.scrollIntoView({ block: 'start' }) : b.scrollIntoView({ block: 'nearest' }))
      const r = b.getBoundingClientRect()
      if (!b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) miss.push(b.textContent)
    }
    return miss
  }, CARD), [])
  const after = await page.evaluate(reach, CARDS)
  ok(name + ': e o campo não saiu do lugar', [after.campo, after.enviar], [true, true])
  if (id === 'revisao' || id === 'executor') ok(name + ': nunca um botão de decisão sem o título e o conteúdo dele', await page.evaluate(sweep), [])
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

// SEM O PEDIDO À VISTA, NENHUM GESTO DECIDE. O foco fica no botão enquanto a área rola, e o
// Enter, o Espaço e o acionar do leitor de tela (um clique sem ponteiro) chegam até ele. O
// primeiro gesto só traz o pedido; decidir pede outro, depois de ele estar à vista.
const named = name => card => card.getByRole('button', { name, exact: true })
const answers = type => view => view.sent.filter(m => m.type === type).map(m => [m.requestId ?? m.toolUseId, m.decision].filter(Boolean).join(' '))
const posted = (path, keep) => view => view.posts.filter(p => p.path === path && p.action !== 'list').map(keep)
const replies = view => view.posts.filter(p => p.path === '/api/questions' && ['answer', 'dismiss'].includes(p.action)).map(p => p.action)
const REQUESTS = {
  licença: { tab: 'revisao', card: '.pcard', button: named('Permitir uma vez'), decided: answers('answer_permission'), once: ['r1 once'] },
  'licença, negar': { tab: 'revisao', card: '.pcard', button: named('Confirmar'), decided: answers('answer_permission'), once: ['r1 deny'], ready: async card => { await named('Negar')(card).focus(); await card.page().waitForTimeout(100); await named('Negar')(card).click(); await card.locator('textarea').fill('agora não') }, kept: [card => card.locator('textarea'), 'agora não'] },
  pergunta: { tab: 'revisao', card: '.qpanel', button: named('Enviar respostas'), decided: replies, once: ['answer'], ready: card => card.locator('.qpanel__opt').first().click() },
  'pergunta, conversar': { tab: 'revisao', card: '.qpanel', button: named('Responder pelo chat'), decided: replies, once: ['dismiss'] },
  login: { tab: 'login', card: '.browser-login', button: named('Preencher desta vez'), decided: posted('/api/browser-login', p => p.id + ' ' + p.action), once: ['l1 fill'],
    ready: async card => { await card.locator('[name=username]').fill('pessoa'); await card.locator('[name=password]').fill('senha de teste') }, kept: [card => card.locator('[name=username]'), 'pessoa'] },
  'login, negar': { tab: 'login', card: '.browser-login', button: named('Recusar'), decided: posted('/api/browser-login', p => p.id + ' ' + p.action), once: ['l1 deny'] },
  credencial: { tab: 'login', card: '.notice-info[data-dock]', button: card => card.getByRole('button').first(), decided: async view => Array(await view.page.getByRole('dialog').count()).fill('aberta'), once: ['aberta'] },
  'terminal offline': { tab: 'login', card: '.wake-card', button: named('Acordar e enviar'), decided: posted('/api/projects/8/terminals/claude/wake-request', p => p.action + ' ' + p.ids), once: ['wake 41'] },
}
const GESTURES = { Enter: b => b.page().keyboard.press('Enter'), Espaço: b => b.page().keyboard.press('Space'), 'leitor de tela': b => b.evaluate(e => e.click()) }
async function asked(tab, options) {
  let view, logins = [outside.login]
  const gone = () => { view.socket.push({ ...outside.wake, state: { ...outside.wake.state, wakeRequests: [] } }); return { ok: true } }
  const reply = { '/api/questions': (url, body) => ({ state: 'confirmed', operationId: body?.operationId }) }
  view = await at(tab, tab !== 'login' ? { ...options, extra: reply } : { ...options, extra: { ...reply, '/api/browser-login': (url, body) => body?.action === 'list' ? logins : (logins = [], { ok: true }), '/api/private': url => url.includes('summary') ? [] : [outside.credential],
    '/api/private/c1': { state: 'ok' }, '/api/projects/8/terminals/claude/wake-request': gone } })
  if (tab === 'login') { view.socket.push(outside.wake); await view.page.locator('.wake-card').waitFor(); await view.page.locator('.browser-login').waitFor(); await view.page.locator('.notice-info[data-dock]').waitFor() }
  await view.page.evaluate(scrolling)
  await settled(view.page)
  return view
}
// O botão, o título e um pedaço do pedido: o que o olho alcança agora.
// Na janela da troca a área não recebe ponteiro, e a medida precisa enxergá-la assim mesmo.
const facing = b => { const card = b.closest('[data-dock]'), list = b.closest('.chat-dock__list'); list.style.pointerEvents = 'auto'; const hit = e => { const r = e.getBoundingClientRect(); return r.height > 0 && e.contains(document.elementFromPoint(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2)) }
  const all = hit(b) && hit(card.querySelector('.dock-title') ?? b); list.style.pointerEvents = ''; return all }
const settled = page => page.waitForFunction(() => document.querySelector('.chat-dock__list').dataset.settling === undefined, null, { polling: 50 })
// Rola a área, e só ela, até o pedido sair de vista. O foco não muda.
async function away(page, button, scroll) {
  for (const end of [1e6, 0]) {
    if (scroll) await scroll(end)
    else await button.evaluate((b, end) => window.scrolled(() => { b.closest('.chat-dock__list').scrollTop = end }), end)
    if (!await button.evaluate(facing)) break
  }
  return [await button.evaluate(facing), await button.evaluate(b => document.activeElement === b)]
}
async function blind(kind, gesture, width, height) {
  const r = REQUESTS[kind], name = `${kind}, ${gesture}, ${width}x${height}`, view = await asked(r.tab, { width, height })
  const { page, context } = view, card = page.locator('.chat-main ' + r.card).first(), button = r.button(card), press = () => GESTURES[gesture](button)
  await r.ready?.(card)
  await button.focus()
  ok(name + ': o ensaio tira o pedido de vista com o foco nele', await away(page, button), [false, true])
  await press()
  ok(name + ': o primeiro gesto não decide', await r.decided(view), [])
  ok(name + ': e traz o pedido à vista, com o foco no lugar', [await button.evaluate(facing), await button.evaluate(b => document.activeElement === b)], [true, true])
  if (r.kept) ok(name + ': o que foi escrito continua lá', await r.kept[0](card).inputValue(), r.kept[1])
  await press()
  // Com a máquina cheia, o segundo pode cair depois da janela: aí ele já é um novo gesto.
  const close = await page.evaluate(() => document.querySelector('.chat-dock__list').dataset.settling !== undefined)
  if (close) ok(name + ': o segundo, colado no primeiro, também não', await r.decided(view), [])
  await settled(page)
  if (close) await press()
  await page.waitForTimeout(150)
  ok(name + ': com o pedido à vista, um novo gesto decide', await r.decided(view), r.once)
  // O pedido atendido some: no lugar dele, a tecla cai em nada.
  if (kind !== 'credencial') { if (gesture !== 'leitor de tela' || await button.count()) await press(); await page.waitForTimeout(100); ok(name + ': e uma vez só', await r.decided(view), r.once) }
  await context.close()
}

// Os pedidos que não vêm na sessão seguem a mesma regra em toda a rolagem.
async function others(width, height) {
  const { page, context } = await asked('login', { width, height })
  ok(`login, credencial e terminal offline ${width}x${height}: nunca um botão de decisão sem o título e o conteúdo dele`, await page.evaluate(sweep), [])
  await shot(page, `pedidos-login-${width}x${height}`)
  await context.close()
}

// As outras formas de o foco ficar para trás: roda, toque, teclas, gaveta por cima e tecla presa.
async function ways() {
  for (const [how, size] of Object.entries({ roda: [1280, 600], toque: [390, 600], PageDown: [1280, 600] })) {
    const { page, context, ...view } = await asked('revisao', { width: size[0], height: size[1] }), button = named('Permitir uma vez')(page.locator('.pcard').first()), box = await page.locator('.chat-dock__list').boundingBox()
    const x = box.x + box.width / 2, y = box.y + box.height / 2, cdp = await context.newCDPSession(page)
    await button.focus()
    const gone = await away(page, button, async () => {
      if (how === 'roda') { await page.mouse.move(x, y); for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 500) }
      else if (how === 'toque') for (let swipe = 0; swipe < 6; swipe++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: box.y + box.height - 20 }] })
        for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: box.y + box.height - 20 - i * 20 }] }); await page.waitForTimeout(8) }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      else for (let i = 0; i < 6; i++) await page.keyboard.press('PageDown')
      await page.waitForTimeout(400)
    })
    ok(how + ': o pedido sai de vista e o foco fica', gone, [false, true])
    await page.keyboard.press('Enter')
    ok(how + ': Enter não decide, e o pedido volta à vista', [answers('answer_permission')(view), await button.evaluate(facing)], [[], true])
    await context.close()
  }
  const held = await asked('revisao', { width: 390, height: 600 }), button = named('Permitir uma vez')(held.page.locator('.pcard').first())
  await button.focus()
  await away(held.page, button)
  for (let i = 0; i < 12; i++) { await held.page.keyboard.down('Enter'); await held.page.waitForTimeout(60) }
  await held.page.keyboard.up('Enter')
  ok('tecla presa: traz o pedido e não o decide ao repetir', answers('answer_permission')(held), [])
  await held.context.close()
  const over = await asked('executor', { width: 390, height: 844 }), licence = named('Permitir uma vez')(over.page.locator('.pcard').first())
  await over.page.locator('.mobile-topbar button').first().click()
  await over.page.waitForTimeout(400)
  await licence.focus({ timeout: 1000 })
  await over.page.keyboard.press('Enter')
  ok('sob a gaveta, Enter não decide', answers('answer_permission')(over), [])
  await over.page.evaluate(() => document.querySelector('.mobile-backdrop').click())
  await over.page.waitForTimeout(600)
  await licence.focus()
  await over.page.keyboard.press('Enter')
  ok('sem a gaveta, decide', answers('answer_permission')(over), ['p1 once'])
  await over.context.close()
}

// Quando um cartão sai, o vizinho muda de lugar: nos 400 ms seguintes o teclado também espera.
async function moving() {
  const { page, context, socket, ...view } = await asked('revisao', { width: 1280, height: 1100 }), live = { ...(await import('./daily-use-fixtures.mjs')).day('cards').sessions.find(s => s.localId === 'revisao') }
  const leave = async (left, act) => {
    const moved = page.evaluate(() => new Promise(done => { const list = document.querySelector('.chat-dock__list'); new MutationObserver((_, o) => { if (list.dataset.settling === undefined) return; o.disconnect(); done() }).observe(list, { attributes: true }) }))
    socket.push({ type: 'session_status', ...live, ...left })
    await moved
    await act()
    return page.evaluate(() => document.querySelector('.chat-dock__list').dataset.settling !== undefined)
  }
  await page.locator('.qpanel__opt').last().click()
  const field = page.locator('.qpanel__free')
  await field.fill('os dois caminhos')
  const r2 = named('Permitir uma vez')(page.locator('.pcard').nth(1))
  await field.focus()
  ok('troca de cartões: o ensaio age dentro da janela', await leave({ pendingPermissions: live.pendingPermissions.slice(1) }, () => page.keyboard.press('Enter')))
  ok('troca de cartões: Enter no campo da pergunta espera, e o texto fica', [replies(view), await field.inputValue()], [[], 'os dois caminhos'])
  await page.waitForTimeout(500)
  const other = named('Permitir uma vez')(page.locator('.pcard').first())
  await other.scrollIntoViewIfNeeded()
  await other.focus()
  for (const [key, left] of [['Enter', { pendingPermissions: live.pendingPermissions.slice(1), authExpired: false }], ['Space', { pendingPermissions: live.pendingPermissions.slice(1), authExpired: true }]]) {
    ok(`troca de cartões: ${key} dentro da janela`, await leave(left, () => page.keyboard.press(key)))
    ok(`troca de cartões: ${key} não decide o vizinho`, answers('answer_permission')(view), [])
    await page.waitForTimeout(500)
  }
  await page.keyboard.press('Enter')
  ok('passada a janela, decide uma vez', answers('answer_permission')(view), ['r2 once'])
  await field.focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(100)
  ok('e a pergunta também', replies(view), ['answer'])
  await context.close()
}

// Escrever a resposta e enviar com Enter: fora da vista, volta ao campo; à vista, envia.
async function writing(width, height) {
  const name = `resposta escrita ${width}x${height}`, { page, context, ...view } = await asked('revisao', { width, height })
  await page.locator('.qpanel__opt').last().click()
  const field = page.locator('.qpanel__free')
  await field.pressSequentially('os dois')
  await field.evaluate(() => window.scrolled(() => { document.querySelector('.chat-dock__list').scrollTop = 1e6 }))
  await page.keyboard.press('Enter')
  const seen = () => field.evaluate(e => { e.closest('.chat-dock__list').style.pointerEvents = 'auto'; const r = e.getBoundingClientRect(); return [document.activeElement === e, e.value, e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20)))] })
  ok(name + ': sem a pergunta à vista, Enter não envia', replies(view), [])
  ok(name + ': e volta ao campo, com o texto', await seen(), [true, 'os dois', true])
  await settled(page)
  await page.keyboard.type(' caminhos')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(100)
  ok(name + ': à vista, envia uma vez', replies(view), ['answer'])
  await context.close()
}

// O uso de todo dia continua igual: à vista, o primeiro Enter decide, até no meio de um pedido longo.
async function usual() {
  const { page, context, socket, ...view } = await asked('executor', { width: 1280, height: 700 }), live = { ...(await import('./daily-use-fixtures.mjs')).day('cards').sessions.find(s => s.localId === 'executor') }
  socket.push({ type: 'session_status', ...live, pendingPermissions: [licence('longo', 'shell', '', { command: Array.from({ length: 70 }, (_, i) => `echo "passo ${i + 1}"`).join('\n') })] })
  const card = page.locator('.pcard'), button = named('Permitir uma vez')(card)
  await card.getByText('passo 70').first().waitFor({ state: 'attached' })
  await page.waitForTimeout(500)
  await button.focus()
  const before = await page.locator('.chat-dock__list').evaluate(e => e.scrollTop)
  for (let i = 0; i < 2; i++) { await page.keyboard.press('PageDown'); await page.waitForTimeout(300) }
  ok('pedido longo: PageDown lê o pedido com o título e as ações presos', [await page.locator('.chat-dock__list').evaluate((e, y) => e.scrollTop > y + 100, before), await button.evaluate(facing)], [true, true])
  await page.keyboard.press('Enter')
  ok('pedido longo: no meio da leitura, o primeiro Enter decide', answers('answer_permission')(view), ['longo once'])
  await context.close()
  // Com o teclado do celular aberto, e com ele deitado, a resposta sai no primeiro Enter.
  await Promise.all([[390, 470], [740, 360]].map(async ([width, height]) => {
    const v = await asked('movel', { width: 390, height: 844, touch: true })
    await v.page.locator('.qpanel__opt').last().tap()
    await v.page.locator('.qpanel__free').tap()
    await v.page.setViewportSize({ width, height })
    await v.page.waitForTimeout(400)
    await v.page.keyboard.type('30 dias')
    await v.page.keyboard.press('Enter')
    await v.page.waitForTimeout(100)
    ok(`teclado aberto ${width}x${height}: a resposta sai no primeiro Enter`, replies(v), ['answer'])
    await v.context.close()
  }))
}

// Dois painéis: o que acontece na área de um não mexe na do outro.
async function panels() {
  const { page, context, socket, ...view } = await asked('gestor', { width: 1280, height: 620 }), live = { ...(await import('./daily-use-fixtures.mjs')).day('cards').sessions.find(s => s.localId === 'executor') }
  await page.locator('.engine-tab', { hasText: 'Executor' }).locator('.engine-tab__more').click()
  await page.getByRole('menuitem', { name: /lado/ }).click()
  await page.locator('.parallel-chat .chat-compose__area').waitFor()
  socket.push({ type: 'session_status', ...live, pendingPermissions: ['p1', 'p2', 'p3'].map(id => licence(id, 'shell', '', { command: 'npm run teste:' + id })) })
  await page.locator('.parallel-chat .pcard').nth(2).waitFor()
  await page.waitForTimeout(600)
  const button = named('Permitir uma vez')(page.locator('.parallel-chat .pcard').first()), left = page.locator('.chat-layout .qpanel')
  await button.focus()
  ok('dois painéis: o pedido da direita sai de vista', await away(page, button), [false, true])
  await page.keyboard.press('Enter')
  ok('dois painéis: Enter não decide', answers('answer_permission')(view), [])
  await left.locator('.qpanel__opt').first().click()
  await named('Enviar respostas')(left).click()
  ok('dois painéis: a pergunta da esquerda responde na hora', replies(view), ['answer'])
  await page.waitForTimeout(500)
  await button.focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(100)
  ok('dois painéis: e o da direita decide o seu, uma vez', view.sent.filter(m => m.type === 'answer_permission').map(m => m.localId + ' ' + m.requestId), ['executor p1'])
  await context.close()
}

// "Precisa de mim" usa os mesmos cartões fora da área: lá nada muda, um gesto decide.
async function needs() {
  const { page, context, ...view } = await asked('executor', { width: 1280, height: 860 })
  await page.locator('.needs__open').click()
  await page.locator('.decision-head').filter({ hasText: 'Permissão' }).first().getByRole('button', { name: 'Responder aqui' }).click()
  const button = named('Permitir uma vez')(page.locator('.decisions .pcard'))
  await button.focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(100)
  ok('Precisa de mim: o primeiro Enter decide, uma vez', answers('answer_permission')(view).length, 1)
  await context.close()
}

const all = [values.only ? undefined : look(), part('dividido', () => split('dark-fun')), part('dividido claro', () => split('light-fun'))]
await run(() => values.capture ? all : [...all, part('responder', answer), part('crescer', grow), part('teclado', keyboard), part('tab', tabbing),
  part('outras formas', ways), part('troca', moving), part('uso normal', usual), part('dois painéis', panels), part('precisa de mim', needs), ...[[390, 600], [1280, 600], [1280, 860]].map(([w, h]) => part(`escrita ${w}x${h}`, () => writing(w, h))),
  ...[...SIZES, [740, 360]].map(([w, h]) => part(`rolagem ${w}x${h}`, () => others(w, h))),
  ...Object.keys(REQUESTS).flatMap(kind => Object.keys(GESTURES).flatMap(gesture => [[390, 600], [1280, 600], ...gesture === 'Enter' ? [[740, 360], [320, 640]] : []].map(([w, h]) => part(`${kind}, ${gesture}, ${w}x${h}`, () => blind(kind, gesture, w, h))))),
  ...Object.keys(WHERE).flatMap(id => SIZES.map(([w, h]) => part(`${id} ${w}x${h}`, () => scene(id, 'pt-BR', w, h)))),
  ...['en', 'es'].flatMap(lng => ['revisao', 'login'].flatMap(id => [[320, 640], [390, 600]].map(([w, h]) => part(`${id} ${lng} ${w}`, () => scene(id, lng, w, h)))))])
