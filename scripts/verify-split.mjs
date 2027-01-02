// A tela dividida: o lado selecionado é o que muda, e cada lado tem cabeçalho, Progresso, Navegador e
// Terminal Raw próprios. Também o objetivo longo no Progresso e os filtros da lista numa linha só.
// Mesmo palco e dados do uso diário.
//
//   node scripts/verify-split.mjs --assets=PASTA --out=PASTA [--only=texto]
import { drawer, ok, open, part, run, shot } from './daily-use-stage.mjs'
import { THEMES, faint, small, wide } from './page-checks.mjs'

const LEFT = '.chat-layout:not(.parallel-chat)', RIGHT = '.parallel-chat'
const wait = (page, ms = 350) => page.waitForTimeout(ms)
const card = (page, name) => page.locator('.term-card').filter({ has: page.locator(`.term-card__name[title="${name}"]`) }).first()
const show = (page, name) => card(page, name).locator('.term-card__name').click().then(() => wait(page, 500))

// Abre o Gestor (Codex) e, ao lado, outra aba do mesmo terminal: a Revisão (Claude) ou o Executor, que é do mesmo motor.
async function divide({ other = 'Revisão', ...options } = {}) {
  const typed = [], sizes = [], pty = new Map()
  const view = await open({ width: 1585, height: 860, ...options, extra: {
    ...Object.fromEntries(['gestor', 'executor', 'revisao', 'loja', 'design'].map(id => [`/api/sessions/${id}/terminal`, { token: 'x', wsUrl: '/ws/terminal/' + id }])), ...options.extra },
    sockets: { '**/ws/terminal/**': ws => { const id = new URL(ws.url()).pathname.split('/').at(-1); pty.set(id, ws); ws.send(`\x1b[32m${id}\x1b[0m $ pronto\r\n`)
      ws.onMessage(m => { if (typeof m === 'string') sizes.push([id, JSON.parse(m).cols]); else typed.push(id + ' ' + Buffer.from(m).toString()) }) }, ...options.sockets } })
  const { page } = view
  await page.locator('.engine-tab').filter({ hasText: other }).first().locator('.engine-tab__more').evaluate(e => e.click())
  await page.getByText('Abrir ao lado', { exact: true }).or(page.getByText('Open beside', { exact: true })).or(page.getByText('Abrir al lado', { exact: true })).first().evaluate(e => e.click())
  await page.locator(RIGHT + ' .chat-compose__area').waitFor()
  await wait(page, 500)
  return { ...view, typed, sizes, pty }
}
const facts = page => page.evaluate(([left, right]) => {
  const main = document.querySelector('.main').getBoundingClientRect(), box = s => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && [r.left, r.right].map(Math.round) }
  const names = s => [...document.querySelectorAll(s + ' .chat-header__project strong')].filter(e => e.checkVisibility()).map(e => e.textContent)
  const tabs = s => [...document.querySelectorAll(s + ' .engine-tabs')].filter(e => e.checkVisibility()).length
  const field = s => document.querySelector(s + ' .split-destination')?.textContent ?? null
  return { main: [main.left, main.right].map(Math.round), left: box(left), right: box(right), nomes: { cima: names('.split-bar'), esquerda: names(left), direita: names(right) },
    abas: [tabs('.split-bar'), tabs(left), tabs(right)], campos: [field(left), field(right)] }
}, [LEFT, RIGHT])
const buttons = (page, side) => page.evaluate(s => [...document.querySelectorAll(s + ' .chat-header .hdr-btn')].filter(e => e.checkVisibility()).map(e => e.getAttribute('aria-label')), side)
const views = page => page.evaluate(([l, r]) => [l, r].map(s => { const c = document.querySelector(s + ' > .right-column'); return c?.checkVisibility({ visibilityProperty: true }) ? c.dataset.view : null }), [LEFT, RIGHT])
const MINE = ['Acompanhamento', 'Navegador', 'Terminal Raw', 'Buscar na conversa']

async function same() {
  const view = await divide(), { page } = view
  await shot(page, 'mesmo-terminal')
  const at = await facts(page)
  ok('Mesmo terminal: o nome e as abas ficam uma vez só, em cima das duas', [at.nomes, at.abas], [{ cima: ['API de pagamentos'], esquerda: [], direita: [] }, [1, 0, 0]])
  ok('Mesmo terminal: cada lado diz a aba dele e tem os quatro botões', [await page.locator('.split-name').allTextContents(), await buttons(page, LEFT), await buttons(page, RIGHT)],
    [['Gestor · Codex · trabalhando', 'Revisão · Claude Code · ociosa'], MINE, MINE])
  ok('Mesmo terminal: nada passa da largura', [await page.evaluate(wide, '.main'), at.left[1] <= at.right[0] + 12], [[], true])
  // Uma aba de cima troca a conversa do lado selecionado; a que já está à vista só é selecionada.
  const tab = name => page.locator('.engine-tab').filter({ hasText: name }).locator('.engine-tab__main').click({ timeout: 2500 }).then(() => wait(page))
  await tab('Executor')
  ok('Aba de cima: troca a do lado selecionado (direita)', (await facts(page)).campos.map(x => x?.split(' · ')[1]), ['Gestor', 'Executor'])
  await tab('Gestor')
  ok('Aba que já está à vista: só seleciona o lado dela', [(await facts(page)).campos.map(x => x?.split(' · ')[1]), await page.locator('.split-name[aria-pressed=true]').textContent()], [['Gestor', 'Executor'], 'Gestor · Codex · trabalhando'])
  await tab('Revisão')
  ok('Aba de cima: troca a do lado selecionado (esquerda)', (await facts(page)).campos.map(x => x?.split(' · ')[1]), ['Revisão', 'Executor'])
  ok('A aba do outro lado fica contornada', await page.locator('.engine-tab--alongside .engine-tab__label').allTextContents(), ['Executor'])
  await view.context.close()
}

async function different() {
  const view = await divide(), { page } = view
  // O caso relatado: com a da direita selecionada, o menu da esquerda trocava a outra.
  await show(page, 'Loja web')
  await shot(page, 'terminais-diferentes')
  let at = await facts(page)
  ok('Menu da esquerda: a conversa nova entra no lado selecionado (direita)', at.campos, ['API de pagamentos · Gestor · Codex', 'Loja web · Claude Code'])
  ok('Terminais diferentes: cabeçalho completo em cada lado, sem faixa por cima', [at.nomes, at.abas], [{ cima: [], esquerda: ['API de pagamentos'], direita: ['Loja web'] }, [0, 1, 1]])
  ok('Terminais diferentes: os quatro botões em cada lado; trocar e fechar só no da direita', [await buttons(page, LEFT), await buttons(page, RIGHT)], [MINE, [...MINE, 'Trocar lados', 'Fechar divisão']])
  ok('O menu marca o terminal do lado selecionado', await page.locator('.term-card.active .term-card__name').first().getAttribute('title'), 'Loja web')
  // Clicar no texto de uma conversa já a seleciona.
  await page.locator(LEFT + ' .chat-scroll .markdown').first().click(); await wait(page)
  await show(page, 'Design system')
  at = await facts(page)
  ok('Menu da esquerda: com a esquerda selecionada, é ela que muda', at.campos, ['Design system · Codex', 'Loja web · Claude Code'])
  await page.getByRole('button', { name: 'Trocar lados' }).click(); await wait(page)
  await shot(page, 'lados-trocados')
  ok('Trocar lados leva os botões para o novo da direita', [await buttons(page, LEFT), await buttons(page, RIGHT)], [[...MINE, 'Trocar lados', 'Fechar divisão'], MINE])
  await show(page, 'Login único')
  ok('Depois de trocar os lados, continua mudando o selecionado', (await facts(page)).campos, ['Login único · Claude Code', 'Loja web · Claude Code'])
  ok('Nada passa da largura', await page.evaluate(wide, '.main'), [])
  await page.getByRole('button', { name: 'Fechar divisão' }).click(); await wait(page)
  ok('Fechar volta a uma conversa só', [await page.locator(RIGHT).count(), await page.locator('.chat-header .hdr-btn').evaluateAll(l => l.map(e => e.getAttribute('aria-label')))], [0, MINE.slice(0, 3)])
  await view.context.close()
}

async function raw() {
  const view = await divide(), { page } = view
  await page.locator(LEFT + ' .chat-compose__area').fill('rascunho da esquerda')
  await page.locator(RIGHT).getByRole('button', { name: 'Terminal Raw' }).click()
  await page.locator('.terminal-view .xterm-rows').waitFor(); await wait(page, 500)
  await shot(page, 'raw-direita')
  const box = s => page.locator(s).first().evaluate(e => { const r = e.getBoundingClientRect(); return [r.left, r.right].map(Math.round) })
  const inside = ([a, b], [c, d]) => a >= c - 1 && b <= d + 1
  ok('Terminal Raw: fica só no lado dele', [await page.locator('.terminal-view').count(), inside(await box('.terminal-view'), await box(RIGHT)), await page.locator(LEFT + ' .chat-compose__area').inputValue()], [1, true, 'rascunho da esquerda'])
  ok('Terminal Raw: começa logo abaixo do cabeçalho e vai até o fim', await page.evaluate(s => { const t = document.querySelector('.terminal-view').getBoundingClientRect(), h = document.querySelector(s + ' .chat-header').getBoundingClientRect(); return [Math.round(t.top - h.bottom), Math.round(innerHeight - t.bottom)] }, RIGHT), [0, 0])
  ok('Terminal Raw: o cabeçalho e os botões do lado continuam', await buttons(page, RIGHT), MINE.slice(0, 3))
  await page.keyboard.type('ls')
  ok('Terminal Raw: abre pronto para digitar', view.typed.join(''), 'revisao lrevisao s')
  const before = view.sizes.at(-1)[1]
  await page.locator('.split-handle').focus(); for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight')
  await wait(page, 400)
  ok('Terminal Raw: mexer na divisória refaz as colunas', view.sizes.at(-1)[1] < before)
  await page.locator(LEFT).getByRole('button', { name: 'Terminal Raw' }).click(); await page.getByRole('button', { name: 'Confirmar' }).click().catch(() => {})
  view.socket.push({ type: 'session_status', localId: 'gestor', projectId: 1, status: 'idle', engineSessionId: 'e-gestor', generation: 'g-gestor' }); await wait(page, 700)
  ok('Terminal Raw nos dois lados, um em cada', await page.locator('.terminal-view').count(), 2)
  await shot(page, 'raw-dos-dois-lados')
  ok('Terminal Raw nos dois lados: os dois na mesma altura', await page.evaluate(() => new Set([...document.querySelectorAll('.terminal-view')].map(e => { const r = e.getBoundingClientRect(); return [r.top, r.bottom].map(Math.round).join() })).size), 1)
  await page.locator(RIGHT).getByRole('button', { name: 'Voltar ao chat' }).click(); await page.locator(RIGHT + ' .chat-compose__area').waitFor()
  ok('Voltar ao chat vale só para aquele lado', [await page.locator(LEFT + ' .terminal-view').count(), await page.locator(RIGHT + ' .terminal-view').count()], [1, 0])
  await page.getByRole('button', { name: 'Fechar divisão' }).click(); await wait(page, 500)
  ok('Fechar a divisão deixa na tela inteira o terminal que estava aberto', [await page.locator('.terminal-view').count(), await page.locator('.chat-layout').count()], [1, 0])
  await view.context.close()
}

// Com duas abas do mesmo motor, só o endereço da aba diz de quem é o pedido.
async function columns() {
  const asked = []
  const view = await divide({ width: 1900, other: 'Executor' }), { page } = view
  page.on('request', r => { const u = new URL(r.url()); if (/browser$|progress$/.test(u.pathname)) asked.push(r.method() + ' ' + u.pathname.split('/').at(-1) + ' ' + (u.searchParams.get('tabId') ?? '').slice(-3)) })
  await page.locator(RIGHT + ' .progress-btn').click(); await wait(page)
  ok('Progresso da direita abre só nela', await views(page), [null, 'progress'])
  await page.locator(LEFT + ' .browser-btn').click(); await wait(page, 500)
  ok('Navegador da esquerda abre só nela, e o Progresso da direita fica', await views(page), ['browser', 'progress'])
  await shot(page, 'colunas-por-lado')
  await page.locator(RIGHT + ' .right-column').getByRole('button', { name: /Fechar/ }).first().click(); await wait(page)
  ok('Fechar a da direita não mexe na esquerda', await views(page), ['browser', null])
  await page.locator(RIGHT + ' .chat-compose__area').focus(); await page.keyboard.press('Alt+b'); await wait(page, 500)
  ok('Alt+B age no lado selecionado', await views(page), ['browser', 'browser'])
  ok('Cada pedido leva a aba do lado certo', asked.filter(x => x.startsWith('POST')), ['POST browser 101', 'POST browser 102'])
  await view.context.close()
}

async function narrow(width, height, touch) {
  const view = await divide({ width, height, touch }), { page } = view, name = `${width} px: `
  await shot(page, 'estreita-' + width)
  ok(name + 'uma conversa por vez, com os dois nomes para alternar', [await page.locator('.split-bar .split-name').allTextContents(), await page.locator(LEFT + ' .chat-compose__area').isVisible(), await page.locator(RIGHT + ' .chat-compose__area').isVisible()],
    [['Gestor · Codex', 'Revisão · Claude Code'], false, true])
  await page.locator('.split-name').first().click(); await wait(page)
  ok(name + 'o nome traz a outra', [await page.locator(LEFT + ' .chat-compose__area').isVisible(), await page.locator(RIGHT + ' .chat-compose__area').isVisible()], [true, false])
  if (width < 769) await drawer(page)
  await show(page, 'Design system')
  ok(name + 'o menu troca a que está na tela', [(await facts(page)).campos, await page.locator(LEFT + ' .chat-compose__area').isVisible()], [['Design system · Codex', 'API de pagamentos · Revisão · Claude Code'], true])
  if (width < 769) ok(name + 'a barra do alto diz o terminal à vista', await page.locator('.mobile-topbar').textContent().then(x => x.includes('Design system')))
  await page.locator('.split-name').last().click(); await wait(page)
  await page.locator(RIGHT + ' .progress-btn').click(); await wait(page)
  await shot(page, `estreita-${width}-progresso`)
  ok(name + 'o Progresso abre na conversa à vista', await views(page), [null, 'progress'])
  ok(name + 'nada passa da largura', await page.evaluate(wide, '.main'), [])
  await page.locator(RIGHT + ' .right-column__back').click(); await wait(page)
  if (touch) ok(name + 'dá para tocar', await page.evaluate(small, RIGHT + ' .chat-header'), [])
  await view.context.close()
}

async function zen() {
  const view = await divide(), { page } = view
  await page.keyboard.press('Alt+z'); await wait(page)
  await shot(page, 'zen')
  ok('Zen: sem cabeçalhos, com os nomes dos dois lados', [await page.locator('.chat-header').evaluateAll(l => l.filter(e => e.checkVisibility()).length), await page.locator('.split-name').count()], [0, 2])
  await view.context.close()
}

const goal = { projectId: 1, engine: 'codex', goal: { status: 'cap', turns: 20, max: 20, criterion: 'Siga o plano de desenvolvimento e implemente as tarefas de acordo com as respostas. '.repeat(14) } }
async function longGoal(width, height) {
  const view = await open({ width, height }), { page } = view
  view.socket.push({ type: 'terminal_state', state: goal })
  await page.locator('.progress-btn').first().click(); await wait(page, 400)
  await shot(page, 'objetivo-' + width)
  const at = await page.evaluate(() => { const g = document.querySelector('.progress__goal'), c = g.querySelector('.progress__goal-criterion'), m = g.querySelector('.progress__goal-meta').getBoundingClientRect(), r = g.getBoundingClientRect(); return { alto: Math.round(r.height), rola: c.scrollHeight > c.clientHeight + 20, estado: m.bottom <= r.bottom && m.top > r.top } })
  ok(`Objetivo longo em ${width} px: até 190 px, com o resto na rolagem dele e o estado à vista (${at.alto})`, [at.alto <= 190, at.rola, at.estado], [true, true, true])
  await view.context.close()
}

// Uma letra mais larga que a deste ensaio já derrubava o + Terminal ao ligar um filtro.
async function filters(lng, font) {
  const view = await open({ lng, go: false }), { page } = view
  if (font) await page.addStyleTag({ content: `* { font-family: "${font}" !important }` })
  for (const [active, pinned] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    for (const [selector, on] of [['.term-chip:not(.term-chip--pinned) input', active], ['.term-chip--pinned input', pinned]]) if (await page.locator(selector).isChecked() !== !!on) await page.locator(selector).click()
    ok(`Filtros ${lng} ${font ?? ''} ${active}${pinned}: uma linha só, da largura padrão à máxima`, await page.evaluate(() => {
      const side = document.querySelector('.sidebar'), head = document.querySelector('.term-header'), broken = []
      for (let w = 250; w <= 520; w += 2) {
        side.style.cssText = `width:${w}px !important; min-width:0 !important; flex:none !important`
        const middle = [...head.children].filter(e => e.offsetWidth).map(e => { const r = e.getBoundingClientRect(); return r.top + r.height / 2 })
        if (Math.max(...middle) - Math.min(...middle) > 8 || head.scrollWidth > head.clientWidth) broken.push(w)
      }
      side.removeAttribute('style'); return broken
    }), [])
  }
  await view.context.close()
}

async function palettes(kind) {
  const view = await divide(), { page } = view
  if (kind === 'dois') await show(page, 'Loja web')
  await page.addStyleTag({ content: '* { transition: none !important }' })
  for (const theme of THEMES) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme); await wait(page, 40)
    ok(`Cabeçalhos (${kind}) no tema ${theme}: texto legível`, [...await page.evaluate(faint, '.split-name'), ...await page.evaluate(faint, '.split-tool'), ...await page.evaluate(faint, '.chat-header__project')], [])
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light-fun' }); await wait(page, 60)
  await shot(page, 'claro-' + kind)
  await view.context.close()
}

await run(() => [part('mesmo', same), part('diferentes', different), part('raw', raw), part('colunas', columns), part('estreita 820', () => narrow(820, 860, false)), part('celular', () => narrow(390, 844, true)),
  part('zen', zen), part('objetivo', () => longGoal(1280, 800)), part('objetivo celular', () => longGoal(390, 844)),
  ...['pt-BR', 'en', 'es'].flatMap(lng => [part('filtros', () => filters(lng)), part('filtros', () => filters(lng, 'DejaVu Sans'))]), part('temas', () => palettes('um')), part('temas', () => palettes('dois'))])
