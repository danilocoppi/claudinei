// O controle remoto pelo celular: trocar de terminal, digitar, guardar na fila e reconhecer conexão e
// pedidos, em tela pequena, com o teclado aberto, deitado e com zoom. Estado inventado (phone-stage.mjs).
//
//   node scripts/verify-phone-screen.mjs --assets=PASTA --out=PASTA [--only=texto]
import { ok, part, run, shot } from './daily-use-stage.mjs'
import { THEMES, faint, inView, small, wide } from './page-checks.mjs'
import { phone } from './phone-stage.mjs'

const view = inView.toString()
const seen = (page, selector, at = 0) => page.locator(selector).nth(at).evaluate((e, f) => Function('return ' + f)()(e), view).catch(() => false)
const tag = (w, h, theme, lng) => `${w}x${h} ${theme === 'dark-fun' ? 'escuro' : 'claro'} ${lng}`
const FIELD = '.rc-compose form textarea', SEND = '.rc-compose form button:last-of-type', CHOICE = 'main select'
const text = page => page.locator(FIELD).inputValue()
// O fim real da página: o celular perde a rede, e o navegador avisa.
const network = async (v, on) => { v.now.offline = !on; await v.page.evaluate(on => dispatchEvent(new Event(on ? 'online' : 'offline')), on); await v.page.waitForTimeout(350) }
const finish = async (name, v) => { ok(name + ': nenhum erro na página', v.errors, []); await v.context.close() }

async function screen(w, h, theme, lng) {
  const name = 'Celular ' + tag(w, h, theme, lng), low = h <= 440, v = await phone({ width: w, height: h, theme, lng }), { page, posts } = v
  await shot(page, `normal-${w}x${h}-${theme}-${lng}`)
  const frame = async at => {
    ok(`${name} ${at}: nada passa da largura`, await page.evaluate(wide, 'main'), [])
    ok(`${name} ${at}: texto legível`, await page.evaluate(faint, 'main'), [])
    ok(`${name} ${at}: alvos de toque`, await page.evaluate(small, 'main'), [])
    ok(`${name} ${at}: campo e enviar à vista`, [await seen(page, FIELD), await seen(page, SEND)], [true, true])
  }
  await frame('normal')
  const room = await page.locator('.rc-chat').evaluate(e => e.clientHeight)
  ok(name + `: sobra conversa para ler (${room} de ${h} px)`, room >= (low ? h * .3 : h * .5))
  ok(name + ': o nome e o estado do terminal aparecem inteiros', await page.evaluate(() => { const parts = [...document.querySelectorAll('.rc-switch > :is(strong, small)')]; return parts.length === 2 && parts.every(e => e.scrollWidth <= e.clientWidth && e.textContent.length > 4) }))
  // Um texto de verdade: o campo cresce e nada sai da tela.
  await page.locator(FIELD).fill('Rode de novo com 50 chaves ao mesmo tempo e me diga o p99, por favor.\nE compare com a semana passada.\nSe passar de 250 ms, pare.')
  ok(name + ': digitando, cabem pelo menos três linhas', await page.locator(FIELD).evaluate(e => e.clientHeight >= 66))
  await frame('digitando')
  // Lendo mais acima, o botão de ir ao fim não cai em cima de nada.
  await page.locator('.rc-chat').evaluate(e => { e.scrollTop = 0 }); await page.waitForTimeout(150)
  ok(name + ': o botão de ir ao fim fica sobre a conversa', await page.locator('.rc-bottom').evaluate(e => { const r = e.getBoundingClientRect(), c = document.querySelector('.rc-chat').getBoundingClientRect(); return r.top >= c.top - 1 && r.bottom <= c.bottom + 1 }).catch(() => false))
  await page.locator('.rc-bottom').click(); await page.waitForTimeout(150)
  // Cada terminal com o seu rascunho.
  const mine = await text(page)
  await page.locator(CHOICE).selectOption('b'); await page.waitForTimeout(350)
  ok(name + ': outro terminal, campo limpo e a conversa dele', [await text(page), /Loja web/.test(await page.locator('.rc-chat').innerText())], ['', true])
  await page.locator(CHOICE).selectOption('a'); await page.waitForTimeout(350)
  ok(name + ': de volta, o rascunho continua', await text(page), mine)
  // Sem rede: dizer, guardar num toque e não enviar nada por conta própria.
  await network(v, false)
  await shot(page, `offline-${w}x${h}-${theme}-${lng}`)
  ok(name + ': diz que ficou sem conexão', await seen(page, 'main > [role=alert]'))
  await frame('sem rede')
  await page.locator(SEND).click({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(350)
  await shot(page, `guardado-${w}x${h}-${theme}-${lng}`)
  ok(name + ': o botão do campo guarda na fila e mostra onde liberar', [await text(page), await seen(page, '.rc-outbox li .rc-primary'), posts.length], ['', true, 0])
  await page.locator('.rc-outbox li .rc-primary').click({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(200)
  await network(v, true); await page.waitForTimeout(1400)
  ok(name + ': diz que a conexão voltou', await page.locator('.rc-net small[data-back]').count(), 1)
  ok(name + ': o que foi liberado sai uma vez só', posts.filter(p => p.action === 'send').map(p => p.text), [mine])
  await finish(name, v)
}
// Outro terminal precisa de resposta: aparece sem abrir a lista, e um toque só leva até lá.
async function waiting(w, h, theme, lng) {
  const name = 'Pedido em outro terminal ' + tag(w, h, theme, lng), v = await phone({ width: w, height: h, theme, lng, situation: { ask: { b: 'permission', c: 'question' }, working: [] } }), { page, posts } = v
  await shot(page, `outro-${w}x${h}-${theme}-${lng}`)
  ok(name + ': aparece na tela, com o nome', await page.locator('.rc-net button').innerText().then(t => /Loja web/.test(t) && /\+1/.test(t)).catch(() => false))
  ok(name + ': texto legível e alvos', [await page.evaluate(faint, 'main'), await page.evaluate(small, 'main'), await page.evaluate(wide, 'main')], [[], [], []])
  await page.locator('.rc-net button').click({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(400)
  ok(name + ': o toque troca de terminal e não decide nem abre o pedido', [await page.locator(CHOICE).inputValue(), posts.length, await page.locator('dialog').count()], ['b', 0, 0])
  ok(name + ': o terminal que espera se destaca', await page.locator('.rc-switch[data-waits]').count(), 1)
  ok(name + ': responder está à vista', await seen(page, '.rc-actions .rc-primary'))
  await finish(name, v)
}
// O iPhone não encolhe a página: só o visualViewport muda. Zoom não é teclado.
const fake = page => page.evaluate(() => { const v = Object.assign(new EventTarget(), { height: innerHeight, width: innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 }); Object.defineProperty(window, 'visualViewport', { value: v, configurable: true }); window.keyboard = n => { Object.assign(v, n); v.dispatchEvent(new Event('resize')); v.dispatchEvent(new Event('scroll')) } })
async function iphone(theme, lng) {
  const name = `iPhone ${theme === 'dark-fun' ? 'escuro' : 'claro'} ${lng}`, v = await phone({ width: 390, height: 664, theme, lng, before: fake, situation: { ask: { b: 'question' }, working: [] } }), { page } = v
  const box = selector => page.locator(selector).first().evaluate(e => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)] })
  await page.evaluate(() => keyboard({ height: innerHeight })); await page.waitForTimeout(100)
  const full = await box('main')
  await page.evaluate(() => keyboard({ height: 332, offsetTop: 150, scale: 2 })); await page.waitForTimeout(150)
  await shot(page, `zoom-${theme}-${lng}`)
  ok(name + ': o zoom de pinça não refaz a tela', await box('main'), full)
  await page.evaluate(() => keyboard({ height: 330, offsetTop: 24, scale: 1 })); await page.locator(FIELD).focus(); await page.waitForTimeout(200)
  await page.locator(FIELD).fill('Uma frase\nem três\nlinhas')
  await shot(page, `teclado-${theme}-${lng}`)
  ok(name + ': com o teclado, a tela cabe na área livre', await box('main'), [24, 354])
  ok(name + ': e o campo e enviar acima dele', [(await box(FIELD))[1] <= 354, (await box(SEND))[1] <= 354], [true, true])
  const room = await page.locator('.rc-chat').evaluate(e => e.clientHeight)
  ok(name + `: ainda dá para ler a conversa (${room} px)`, room >= 80)
  // A lista aberta, com mensagens e uma edição em curso, rola por dentro em vez de empurrar o campo.
  await network(v, false)
  for (const line of ['primeira da fila', 'segunda da fila', 'terceira da fila']) { await page.locator(FIELD).fill(line); await page.locator(SEND).click({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(150) }
  await page.locator('.rc-outbox li button').filter({ hasText: /^Edit(ar)?$/ }).first().click({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(200)
  for (const height of [500, 430, 330]) {
    await page.evaluate(height => keyboard({ height, offsetTop: 0 }), height); await page.locator(FIELD).focus(); await page.waitForTimeout(150)
    ok(`${name}: fila aberta e ${height} px livres, campo e botão à vista`, [(await box(FIELD))[1] <= height + 1, (await box(SEND))[1] <= height + 1], [true, true])
  }
  await page.locator('.rc-outbox > summary').first().evaluate(e => { if (e.parentElement.open) e.click() }); await network(v, true); await page.evaluate(() => keyboard({ height: 330, offsetTop: 24 })); await page.waitForTimeout(200)
  await page.locator(CHOICE).selectOption('b'); await page.waitForTimeout(350)
  await page.locator('.rc-actions .rc-primary').click(); await page.locator('dialog').waitFor(); await page.waitForTimeout(500)
  await shot(page, `pergunta-${theme}-${lng}`)
  ok(name + ': o pedido aberto cabe na área livre, com a ação alcançável', [await box('dialog').then(([a, b]) => a >= 24 && b <= 354), await page.locator('dialog button').last().evaluate(e => { e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return r.bottom <= 354 })], [true, true])
  await finish(name, v)
}
async function gestures() {
  const v = await phone({ width: 390, height: 844, situation: { working: [] } }), { page, posts } = v
  await page.locator(FIELD).fill('uma vez só'); v.now.slow = 700
  const at = await page.locator(SEND).boundingBox(), tap = () => page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2)
  await page.locator(FIELD).focus(); await tap(); await tap(); await page.waitForTimeout(150)
  ok('Enviar: enquanto sai, a tela diz', await page.locator('main > [role=status]').allInnerTexts().then(a => a.some(t => /Enviando/.test(t))))
  ok('Enviar: o campo continua com o foco, e o teclado aberto', await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA')
  await tap(); await page.waitForTimeout(1200)
  ok('Enviar: toques repetidos mandam uma vez', posts.filter(p => p.action === 'send').length, 1)
  ok('Enviar: confirma o recebimento', await page.locator('main > [role=status]').allInnerTexts().then(a => a.some(t => /recebida/.test(t))))
  await page.waitForTimeout(5200)
  ok('Enviar: a confirmação sai sozinha', await page.locator('main > [role=status]').count(), 0)
  // Sair fica ao lado de trocar de terminal: pede confirmação.
  await page.locator(FIELD).fill('não perder'); v.now.slow = 0
  await page.getByText('Sair', { exact: true }).first().tap(); await page.waitForTimeout(600)
  await shot(page, 'sair-390')
  ok('Sair: um toque não encerra o acesso', [posts.filter(p => p.action === 'leave').length, await text(page).catch(() => null)], [0, 'não perder'])
  await page.locator('dialog .rc-danger').tap({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(300)
  ok('Sair: confirmado, encerra uma vez', posts.filter(p => p.action === 'leave').length, 1)
  await finish('Gestos', v)
}
async function palettes() {
  const v = await phone({ width: 390, height: 844, situation: { ask: { a: 'permission', b: 'question' }, working: [] } }), { page } = v
  await page.addStyleTag({ content: '* { transition: none !important }' })
  for (const theme of THEMES) { await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme); await page.waitForTimeout(40); ok(`Celular no tema ${theme}: texto legível`, await page.evaluate(faint, 'main'), []) }
  await finish('Temas', v)
}
const CASES = [[390, 844, 'dark-fun', 'pt-BR'], [390, 844, 'light-fun', 'en'], [320, 640, 'light-fun', 'es'], [320, 640, 'dark-fun', 'pt-BR'], [320, 360, 'dark-fun', 'en'], [320, 360, 'light-fun', 'es'], [390, 420, 'light-fun', 'pt-BR'], [844, 390, 'dark-fun', 'pt-BR'], [640, 320, 'light-fun', 'es']]
await run(() => [...CASES.map(c => part('tela ' + c.join(' '), () => screen(...c))), ...[[390, 844, 'dark-fun', 'pt-BR'], [320, 640, 'light-fun', 'es'], [320, 360, 'dark-fun', 'en'], [844, 390, 'light-fun', 'pt-BR']].map(c => part('outro ' + c.join(' '), () => waiting(...c))),
  ...[['dark-fun', 'pt-BR'], ['light-fun', 'es']].map(c => part('iphone ' + c.join(' '), () => iphone(...c))), part('gestos', gestures), part('temas', palettes)])
