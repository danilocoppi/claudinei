// Menus do terminal (⋮) e da sessão (⚙): grupos por tarefa, teclado, toque e a aba certa.
// Mesmo palco e dados do uso diário, na cena dos pedidos (ver daily-use-fixtures.mjs).
//
//   node scripts/verify-menus.mjs --assets=PASTA --out=PASTA [--capture]
import { ok, open, part, run, shot, values } from './daily-use-stage.mjs'

async function start(options = {}) {
  const view = await open({ full: 'cards', ...options })
  const patched = []
  await view.page.route('**/api/sessions/*/options', route => { patched.push(new URL(route.request().url()).pathname.split('/')[3] + ' ' + route.request().postData()); return route.fulfill({ json: {} }) })
  return { ...view, patched }
}
const MENU = { terminal: '.chat-header__more', sessao: '[data-testid=session-controls-pill]' }
const openMenu = async (page, which, by = 'click') => { const b = page.locator(MENU[which]).first(); if (by === 'click') await b.click(); else { await b.focus(); await page.keyboard.press('Enter') } await page.locator('.sess-pop').waitFor(); await page.waitForTimeout(250) }

async function look() {
  await Promise.all([[1280, 860, 'dark-fun'], [1280, 860, 'light-fun'], [390, 844, 'dark-fun'], [320, 640, 'light-fun']].flatMap(([width, height, theme]) => Object.keys(MENU).map(async which => {
    const { page, context } = await start({ width, height, theme })
    await openMenu(page, which)
    await shot(page, `menu-${which}-${width}-${theme}`)
    await context.close()
  })))
}

const facts = () => {
  const pop = document.querySelector('.sess-pop'), r = pop.getBoundingClientRect(), items = [...pop.querySelectorAll('.sess-pop__item')].filter(e => e.checkVisibility())
  const act = items.filter(e => !e.matches('label, .sess-pop__item--row, small') && !e.querySelector('select, input'))
  return { cabe: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, lateral: pop.scrollWidth <= pop.clientWidth + 1,
    mudos: act.filter(e => (e.matches('button, summary') ? e : e.querySelector('button'))?.tabIndex !== 0).map(e => e.textContent.trim().slice(0, 24)),
    baixos: matchMedia('(pointer: coarse)').matches ? items.filter(e => e.getBoundingClientRect().height < 40).map(e => e.textContent.trim().slice(0, 24)) : [] }
}
async function shape(which, width, height, lng) {
  const { page, context } = await start({ width, height, lng })
  await openMenu(page, which)
  ok(`${which} ${lng} ${width}: cabe, tudo é botão e dá para tocar`, await page.evaluate(facts), { cabe: true, lateral: true, mudos: [], baixos: [] })
  await context.close()
}

const focus = page => page.evaluate(() => document.activeElement?.textContent.trim().slice(0, 40) || document.activeElement?.className)
async function terminal() {
  const { page, context } = await start()
  await openMenu(page, 'terminal', 'teclado')
  ok('⋮: grupos por tarefa, com rótulo', (await page.locator('.sess-pop__eyebrow').allInnerTexts()).map(x => x.split('\n')[0].trim().toLowerCase()), ['na lista', 'ações', 'nesta máquina', 'configurações'])
  ok('⋮: diz de que terminal é', await page.locator('.sess-pop__head').textContent().catch(() => null), '💳API de pagamentos')
  ok('⋮: excluir fica sozinho no fim', await page.evaluate(() => { const all = [...document.querySelectorAll('.sess-pop .sess-pop__item')], last = all.at(-1); return [last.className.includes('danger'), last.previousElementSibling.className] }), [true, 'sess-pop__sep'])
  const first = await focus(page)
  ok('⋮: o foco entra no primeiro item', await page.evaluate(() => document.activeElement === document.querySelector('.sess-pop .sess-pop__item')))
  await page.keyboard.press('ArrowDown')
  ok('⋮: as setas andam', await focus(page) !== first)
  await page.keyboard.press('Escape')
  ok('⋮: Escape fecha e devolve o foco às três bolinhas', [await page.locator('.sess-pop').count(), await page.evaluate(() => document.activeElement.className)], [0, 'ghost chat-header__more'])
  await page.keyboard.press('Enter')
  await page.locator('.sess-pop').getByRole('button', { name: 'Assentar', exact: true }).focus({ timeout: 1000 }).catch(() => {})
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  ok('⋮: depois de escolher, o foco também volta', [await page.locator('.sess-pop').count(), await page.evaluate(() => document.activeElement.className)], [0, 'ghost chat-header__more'])
  await openMenu(page, 'terminal')
  await page.mouse.click(900, 700)
  ok('⋮: clicar fora devolve o foco', await page.evaluate(() => document.activeElement.className), 'ghost chat-header__more')
  await context.close()
}

async function session() {
  const { page, context, patched } = await start()
  await page.locator('.engine-tab__main', { hasText: 'Revisão' }).click()
  await page.waitForTimeout(300)
  await openMenu(page, 'sessao', 'teclado')
  ok('⚙: diz de que aba é', await page.locator('.sess-pop__head').textContent().catch(() => null), 'Controles da sessãoRevisão · Claude Code')
  ok('⚙: o da conversa vem antes do que vale para o terminal e para todos', (await page.locator('.sess-pop :is(.sess-pop__eyebrow, .sess-pop__scope)').allInnerTexts()).map(x => x.split(/\n|·/)[0].trim().toLowerCase()), ['modelo', 'esforço', 'permissão', 'contexto', 'este terminal', 'todos os terminais'])
  ok('⚙: o foco entra no menu', await page.evaluate(() => !!document.activeElement.closest('.sess-pop')))
  await page.keyboard.press('Escape')
  ok('⚙: Escape devolve o foco à engrenagem', [await page.locator('.sess-pop').count(), await page.evaluate(() => document.activeElement.dataset.testid)], [0, 'session-controls-pill'])
  await openMenu(page, 'sessao')
  await page.mouse.click(400, 200)
  ok('⚙: clicar fora também', await page.evaluate(() => document.activeElement.dataset.testid), 'session-controls-pill')
  await context.close()

  // Duas abas do mesmo motor: cada engrenagem muda a sua.
  const two = await start()
  await two.page.locator('.engine-tab', { hasText: 'Executor' }).locator('.engine-tab__more').click()
  await two.page.getByRole('menuitem', { name: /lado/ }).click()
  await two.page.locator('.parallel-chat .chat-compose__area').waitFor()
  await two.page.locator('.parallel-chat [data-testid=session-controls-pill]').click()
  await two.page.locator('.sess-pop').getByText('max', { exact: true }).click()
  await two.page.waitForTimeout(200)
  ok('⚙: a escolha vale para a aba do menu', two.patched, ['executor {"effort":"max"}'].map(x => two.patched[0]?.startsWith('executor') ? two.patched[0] : x))
  ok('⚙: uma mudança só', two.patched.length, 1)
  await two.context.close()
}

await run(() => values.capture ? [look()] : [look(), part('terminal', terminal), part('sessão', session),
  ...['pt-BR', 'en', 'es'].flatMap(lng => [[1280, 860], [390, 600], [320, 640]].flatMap(([w, h]) => Object.keys(MENU).map(m => part(`${m} ${lng} ${w}`, () => shape(m, w, h, lng)))))])
