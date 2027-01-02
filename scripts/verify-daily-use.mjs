// Uso diário com vários terminais: lateral, abas, cabeçalho e campo de mensagem.
// Serve uma distribuição pronta com dados fixos, sem servidor, conta ou banco.
//
//   node scripts/verify-daily-use.mjs --assets=PASTA --out=PASTA [--capture]
//
// --capture só fotografa (serve para a versão de antes). Sem ele, também confere
// cortes, alvos de toque, teclado, nomes acessíveis e movimento dos indicadores.
import { column as browserTab } from './column-fixtures.mjs'
import { licence, outside, responses, talk } from './daily-use-fixtures.mjs'
import { GESTURES, answers, drawer, named, ok, open, part, posted, replies, run, settled, shot, values } from './daily-use-stage.mjs'
import { caught } from './page-checks.mjs'

// Nada pode sair da tela nem ficar sob outro controle; o alvo precisa existir de verdade.
const layout = ({ touch }) => {
  const shown = e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width > 0
  const buttons = [...document.querySelectorAll('.sidebar, .chat-header, .chat-foot, .mobile-topbar, .working-strip')].flatMap(area => [...area.querySelectorAll('button')])
  const scroller = e => { for (let n = e.parentElement; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth) return true; return false }
  return {
    wide: document.documentElement.scrollWidth > innerWidth,
    outside: [...new Set(buttons)].filter(e => shown(e) && !scroller(e) && !e.closest('.sidebar')).filter(e => { const r = e.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1 }).map(e => e.className),
    nameless: [...new Set(buttons)].filter(e => shown(e) && !(e.getAttribute('aria-label') || e.title || e.textContent).trim()).map(e => e.className),
    // Com o dedo não há "passar por cima": ação que só aparece assim é ação perdida.
    hidden: touch ? [...document.querySelectorAll('.term-card__gear, .term-group__gear')].filter(e => e.getBoundingClientRect().width > 0 && !shown(e)).length : 0,
    small: touch ? [...new Set(buttons)].filter(e => shown(e) && e.matches('.term-card__gear, .term-group__gear, .hdr-btn, .chat-header__more, .engine-tab__more, .engine-tabs__add, .working-strip__row, .input-action, .chat-send'))
      .filter(e => { const r = e.getBoundingClientRect(); return r.height < 36 || r.width < 32 }).map(e => e.className) : [],
  }
}
const clean = { wide: false, outside: [], nameless: [], hidden: 0, small: [] }

async function look() {
  for (const theme of ['dark-fun', 'light-fun']) {
    const wide = await open({ theme })
    await shot(wide.page, `1280-${theme}`)
    await wide.context.close()
    const phone = await open({ width: 390, height: 844, theme })
    await shot(phone.page, `390-conversa-${theme}`)
    await drawer(phone.page)
    await shot(phone.page, `390-lista-${theme}`)
    await phone.context.close()
  }
  for (const lng of ['en', 'es']) {
    const wide = await open({ lng })
    await shot(wide.page, `1280-${lng}`)
    await wide.context.close()
  }
  for (const theme of ['dark-fun', 'light-fun']) {
    const small = await open({ width: 320, height: 640, theme })
    await shot(small.page, theme === 'dark-fun' ? '320-conversa' : '320-conversa-light-fun')
    await drawer(small.page)
    await shot(small.page, theme === 'dark-fun' ? '320-lista' : '320-lista-light-fun')
    await small.context.close()
  }
}

// O painel e as listas, com o dia de sempre e com o dia cheio.
async function panels(full) {
  const name = full ? 'cheio-' : ''
  await Promise.all([['dark-fun', 1280, 860], ['light-fun', 1280, 860], ['dark-fun', 390, 844], ['light-fun', 390, 844], ['dark-fun', 320, 640]].map(async ([theme, width, height]) => {
    const { page, context } = await open({ width, height, theme, full, go: false })
    await shot(page, `${name}${width}-painel-${theme}`)
    if (full && width < 700) { await drawer(page); await shot(page, `${name}${width}-lista-${theme}`) }
    await context.close()
  }))
  const rail = await open({ full, local: { 'claudinei:railMode': '1' } })
  await shot(rail.page, name + '1280-trilho')
  await rail.context.close()
}

async function screens(lng) {
  for (const [width, height] of [[1280, 860], [390, 844], [320, 640]]) {
    const touch = width < 700
    const { page, context } = await open({ width, height, lng })
    ok(`${lng} ${width}: conversa sem cortes`, await page.evaluate(layout, { touch }), clean)
    ok(`${lng} ${width}: destino visível`, await page.locator('[data-testid=compose-to] strong').textContent(), 'Gestor')
    ok(`${lng} ${width}: uma linha acima do campo`, await page.locator('.compose-top').evaluate(e => e.offsetHeight < 32))
    if (touch) { await drawer(page); ok(`${lng} ${width}: lista sem cortes`, await page.evaluate(layout, { touch }), clean) }
    await context.close()
  }
}

async function desktop() {
  const { page, context } = await open()
  ok('as três abas inteiras em 1280', await page.evaluate(() => { const s = document.querySelector('.engine-tabs'); return [s.children.length, s.scrollWidth <= s.clientWidth] }), [3, true])
  ok('ordem de quem pediu', await page.locator('[data-testid=needs-row]').evaluateAll(a => a.map(e => e.querySelector('.working-strip__name').textContent)), ['API de pagamentos', 'App móvel'])
  ok('o nome da aba não é cortado na lista', await page.locator('.working-strip__tab').evaluateAll(a => a.filter(e => e.scrollWidth > e.clientWidth).length), 0)

  for (const width of [250, 292]) {
    await page.evaluate(w => document.documentElement.style.setProperty('--sidebar-w', w + 'px'), width)
    ok('marca numa linha com a lateral em ' + width, await page.locator('.sidebar__logo').evaluate(e => e.offsetHeight < 30))
    ok('lateral sem rolagem horizontal em ' + width, await page.locator('.sidebar').evaluate(e => e.scrollWidth <= e.clientWidth))
  }

  // Rolando, o chamado continua no alto e recebe o clique.
  await page.locator('.sidebar').evaluate(e => e.scrollTo(0, e.scrollHeight))
  await page.waitForTimeout(250)
  ok('Precisa de mim fica à vista ao rolar', await page.locator('.decision-shortcut').evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && e.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2)) }))
  ok('e nada passa por cima dele', await page.locator('.needs').evaluate(e => Math.round(e.getBoundingClientRect().top)), 0)
  await shot(page, '1280-rolada')
  await page.locator('.sidebar').evaluate(e => e.scrollTo(0, 0))

  // Só teclado: da lista à aba que pediu, e de volta ao campo.
  await page.locator('[data-testid=needs-row]').first().focus()
  await page.keyboard.press('Enter')
  await page.locator('.engine-tab.active', { hasText: 'Executor' }).waitFor()
  ok('teclado abre a aba que espera', await page.locator('[data-testid=compose-to] strong').textContent(), 'Executor')
  await page.locator('.engine-tab.active .engine-tab__main').focus()
  await page.keyboard.press('ArrowRight')
  ok('setas andam pelas abas', await page.evaluate(() => document.activeElement.querySelector('.engine-tab__label')?.textContent), 'Revisão')
  await page.keyboard.press('Enter')
  await page.locator('.engine-tab.active', { hasText: 'Revisão' }).waitFor()
  await page.locator('.term-card__name[title="Loja web"]').focus()
  await page.keyboard.press('ArrowDown')
  ok('setas andam pelos terminais', await page.evaluate(() => document.activeElement.title), 'App móvel')
  ok('o foco aparece', await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid')
  await shot(page, '1280-foco')

  // O rascunho é de cada aba e o destino acompanha a troca.
  const field = page.locator('.chat-compose__area')
  await field.fill('rascunho da revisão')
  await page.locator('.engine-tab__main', { hasText: 'Gestor' }).click()
  ok('rascunho não vaza para outra aba', await field.inputValue(), '')
  await page.locator('.engine-tab__main', { hasText: 'Revisão' }).click()
  ok('rascunho volta com a aba', await field.inputValue(), 'rascunho da revisão')
  await field.fill('!ls')
  await shot(page, '1280-comando')
  await field.fill('')

  await page.locator('.engine-tab__main', { hasText: 'Gestor' }).click()
  await page.locator('.msg-actions .msg-forward').last().click()
  await page.waitForTimeout(200)
  await shot(page, '1280-encaminhar')
  ok('abrir Encaminhar não alarga a tela', (await page.evaluate(layout, { touch: false })).wide, false)
  await context.close()
}

// Regressão do primeiro pacote: os resumos cresceram e tomaram a tela da lista.
const seen = () => {
  const inside = e => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight }
  const hit = e => { const r = e.getBoundingClientRect(); return inside(e) && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
  const all = s => [...document.querySelectorAll('.sidebar ' + s)], tree = all('[data-testid=triage-rest]')[0]
  return { rolagem: document.querySelector('.sidebar').scrollTop, cartoes: all('.term-card').filter(inside).length, pendencias: all('[data-testid=needs-row]').filter(hit).length,
    arvore: !!tree && tree.getBoundingClientRect().top + 30 <= innerHeight, busca: all('.term-search input').some(hit),
    baixos: all(':is(.term-header, .term-search-row, .needs, .working-strip, .triage-section__header) :is(button, label), .triage-section__header').filter(inside).filter(e => e.getBoundingClientRect().height < 36).map(e => e.className) }
}
async function lists(full) {
  await Promise.all(['pt-BR', 'en', 'es'].flatMap(lng => [[320, 640], [390, 844]].map(([width, height]) => part(`listas ${lng} ${width}`, async () => {
    for (const go of [true, false]) {
      const name = `${full ? 'cheio ' : ''}${lng} ${width}${go ? '' : ' no painel'}`
      const { page, context } = await open({ width, height, lng, full, go })
      await drawer(page)
      await page.locator('.sidebar').evaluate(e => e.scrollTo(0, 0))
      const view = await page.evaluate(seen)
      ok(name + ': dois cartões inteiros sem rolar', view.cartoes >= 2)
      ok(name + ': pendências a um toque', view.pendencias, full ? 3 : 2)
      ok(name + ': busca à vista e alvos de toque', [view.busca, view.baixos], [true, []])
      if (width === 390) ok(name + ': a árvore começa na primeira tela', view.arvore)
      if (go && lng === 'pt-BR' && width === 320) {
        // O número de cada título é o das linhas dele.
        ok(name + ': Precisa de mim conta só pendências', await page.locator('.needs__open strong').textContent(), full ? '20' : '2')
        const heads = page.locator('.working-strip > [aria-expanded]')
        ok(name + ': Aguardando você e Trabalhando têm conta própria', await heads.allTextContents(), full ? ['Aguardando você5', 'Trabalhando8'] : ['Aguardando você1', 'Trabalhando4'])
        ok(name + ': no celular os dois resumos começam fechados', await heads.evaluateAll(a => a.map(e => e.getAttribute('aria-expanded'))), ['false', 'false'])
        await heads.first().tap()
        ok(name + ': um toque abre Aguardando você', await page.locator('[data-testid=waiting-row]').count(), full ? 5 : 1)
        await heads.first().tap()
        if (full) {
          await page.locator('.needs__more').first().tap()
          ok(name + ': todas as pendências ao alcance', await page.locator('[data-testid=needs-row]').count(), 20)
        }
        await page.locator('.needs__fold').tap()
        ok(name + ': o resumo recolhe e guarda a conta', [await page.locator('[data-testid=needs-row]').count(), await page.locator('.needs__open strong').textContent()], [0, full ? '20' : '2'])
        await page.locator('.needs__fold').tap()
        await page.locator('[data-testid=needs-row]').first().tap()
        await page.waitForTimeout(300)
        ok(name + ': o toque abre a aba que pediu e fecha a gaveta', [await page.locator('.app.nav-open').count(), await page.locator('.engine-tab--waiting.active').count() + await page.locator('.engine-tab.active').count() > 0], [0, true])
      }
      await context.close()
    }
  }))))
}

// A faixa de abas avisa o que ficou de fora num lugar próprio, sem cobrir aba nenhuma.
async function strip() {
  await Promise.all([320, 390].map(async width => {
    const { page, context } = await open({ width, height: 700 })
    const state = () => page.evaluate(() => {
      const box = document.querySelector('.engine-tabs').getBoundingClientRect(), a = document.querySelector('.engine-tab.active').getBoundingClientRect()
      const edge = document.querySelector('.engine-tabs__edge'), e = edge?.getBoundingClientRect(), add = [...document.querySelectorAll('.engine-bar > .engine-tabs__add')].at(-1).getBoundingClientRect()
      const covered = [...document.querySelectorAll('.engine-tab')].filter(t => { const r = t.getBoundingClientRect(); return e && Math.min(r.right, box.right) > e.left + 1 && Math.max(r.left, box.left) < e.right - 1 }).length
      return { ativa: a.left >= box.left - 1 && a.right <= box.right + 1, criar: add.width >= 32 && add.height >= 36 && add.right <= innerWidth, aviso: edge?.textContent ?? '', cobertas: covered, alvo: !!e && e.width >= 30 && e.height >= 36 }
    })
    // Em 390 px cabe a segunda, que é a que espera: o aviso fala só da terceira.
    const out = width < 390 ? 2 : 1
    ok(width + ': aba aberta inteira, + à vista e nada coberto', await state(), { ativa: true, criar: true, aviso: out + '›', cobertas: 0, alvo: true })
    ok(width + ': nome acessível do aviso', await page.locator('.engine-tabs__edge').getAttribute('aria-label').catch(() => null), `Todas as abas · Mostrar mais ${out}` + (out > 1 ? ' · 1 esperando você' : ''))
    await page.locator('.engine-tabs__edge').tap({ timeout: 1500 }).catch(() => {})
    await page.waitForTimeout(250)
    ok(width + ': o toque abre a lista com todas', await page.locator('.tab-choice').count(), 3)
    await page.locator('.tab-choice', { hasText: 'Revisão' }).tap({ timeout: 1500 }).catch(() => {})
    await page.locator('.engine-tab.active', { hasText: 'Revisão' }).waitFor()
    // As vizinhas ainda mudam de largura (medidor, estado): a aberta não pode sair da vista.
    await page.evaluate(() => { document.querySelector('.engine-tab:not(.active) .engine-tab__label').textContent = 'Gestor do lançamento' })
    await page.waitForTimeout(250)
    const last = await state()
    ok(width + ': na última, o aviso aponta para trás e nada é coberto', { ...last, aviso: /^‹[12]$/.test(last.aviso) }, { ativa: true, criar: true, aviso: true, cobertas: 0, alvo: true })
    await page.locator('.engine-tabs__edge').tap(); await page.waitForTimeout(250)
    await page.locator('.tab-choice', { hasText: 'Codex' }).first().tap(); await page.waitForTimeout(250)
    ok(width + ': escolher a primeira na lista volta ao começo da faixa', await page.locator('.engine-tabs').evaluate(e => e.scrollLeft < 40))
    await shot(page, width + '-abas')
    await context.close()
  }))
}

// Lateral recolhida: cada linha da régua recebe foco, diz o que é e abre com Enter.
async function rail() {
  const { page, context } = await open({ go: false, local: { 'claudinei:railMode': '1' } })
  const rows = page.locator('.rail-row')
  ok('régua: toda linha tem foco e nome', await rows.evaluateAll(a => a.filter(e => e.tabIndex !== 0 || e.getAttribute('role') !== 'button' || !e.getAttribute('aria-label')).length), 0)
  const at = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName)
  await rows.first().focus()
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown')
  ok('régua: as setas passam dos fixados para Trabalhando', await at(), 'API de pagamentos · Gestor · Codex · trabalhando')
  ok('régua: o foco aparece', await page.evaluate(() => getComputedStyle(document.activeElement.querySelector('.rail-body') ?? document.activeElement).outlineStyle), 'solid')
  // Quem navega sem o mouse lê o nome do terminal e da aba, e a lista não anda por isso.
  const tip = () => page.locator('.rail-tip').evaluate(e => { const r = e.getBoundingClientRect(), at = document.activeElement.getBoundingClientRect(); return { texto: e.textContent, ao_lado: r.left >= at.right - 2 && r.top < at.bottom && r.bottom > at.top, cabe: r.right <= innerWidth && r.width < 400 } }).catch(() => null)
  const places = () => rows.evaluateAll(a => a.map(e => e.getBoundingClientRect()).map(r => [r.left, r.top, r.width]))
  const still = await places()
  ok('régua: o foco do teclado mostra terminal e aba', await tip(), { texto: 'API de pagamentosGestor · Codex · trabalhando', ao_lado: true, cabe: true })
  await shot(page, '1280-trilho-foco')
  await page.keyboard.press('ArrowDown')
  ok('régua: o nome acompanha o foco e a lista fica parada', [(await tip())?.texto, await places()], ['Loja webClaude Code · trabalhando', still])
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  ok('régua: Enter abre a aba da linha', await page.locator('.engine-tab.active .engine-tab__label').textContent({ timeout: 1500 }).catch(() => null), 'Gestor')
  ok('régua: o foco não se perde ao abrir', await at(), 'API de pagamentos · Gestor · Codex · trabalhando')
  await page.mouse.click(700, 400)
  ok('régua: o nome some quando o foco sai', await page.locator('.rail-tip').count(), 0)
  const folder = page.locator('.rail-row[aria-expanded]').first()
  await folder.focus({ timeout: 1500 }).catch(() => {})
  const before = await rows.count()
  await page.keyboard.press('Space')
  ok('régua: Espaço recolhe o grupo e mantém o foco', [await rows.count() < before, await folder.getAttribute('aria-expanded', { timeout: 1500 }).catch(() => null)], [true, 'false'])
  await context.close()
}

// Painel: o que trava vem separado, e ir à conversa e voltar devolve lugar, foco e rascunho.
async function journey() {
  const { page, context } = await open({ full: true, go: false, height: 600 })
  const scroller = page.locator('.project-home')
  ok('painel: as que travam vêm antes e separadas', await page.locator('.decisions__part').evaluateAll(a => a.map(e => e.querySelectorAll('.decision-row').length)), [14, 6])
  ok('painel: diz a aba e o prazo', await page.locator('.decision-row', { hasText: 'API de pagamentos' }).first().evaluate(e => /Executor/.test(e.textContent) && /\d{2}:\d{2}/.test(e.textContent)))
  ok('painel: sem rolagem lateral', await scroller.evaluate(e => e.scrollWidth <= e.clientWidth))
  // Resposta começada, conversa aberta, e de volta.
  const asked = page.locator('.decisions li', { hasText: 'O relatório sai por dia' })
  await asked.getByRole('button', { name: 'Responder aqui' }).click()
  await asked.getByText('Outra resposta').or(asked.locator('.qpanel__opt').last()).last().click()
  await asked.locator('textarea, input[type=text]').first().fill('por semana, às segundas')
  await page.waitForTimeout(200)
  const row = asked.locator('.decision-row')
  await row.focus()
  const top = await scroller.evaluate(e => e.scrollTop)
  ok('ida: o painel estava rolado', top > 50)
  await page.keyboard.press('Enter')
  await page.locator('.chat-compose__area').waitFor()
  await page.waitForTimeout(300)
  ok('ida: abre a conversa de quem perguntou', await page.locator('.chat-header__project strong').textContent(), 'Antifraude')
  ok('ida: o foco entra no pedido, dentro da conversa', await page.evaluate(() => document.activeElement?.className), 'qpanel')
  await page.locator('.decision-shortcut, .needs__open').first().focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  ok('volta: a rolagem é a mesma', Math.abs(await scroller.evaluate(e => e.scrollTop) - top) < 4)
  ok('volta: o foco está na linha de onde saí', await page.evaluate(() => document.activeElement?.closest('.decision-row')?.textContent.includes('O relatório sai por dia') ?? false))
  ok('volta: o rascunho da resposta ficou', await page.locator('.decision-detail :is(input[type=text], textarea)').first().inputValue({ timeout: 1500 }).catch(() => null), 'por semana, às segundas')
  await shot(page, 'cheio-1280-painel-volta')
  await context.close()

  // No celular, a seta de voltar devolve ao painel quando foi dele que saí.
  const phone = await open({ width: 390, height: 844, full: true, go: false })
  const last = phone.page.locator('.decision-row').nth(9)
  await last.scrollIntoViewIfNeeded()
  const y = await phone.page.locator('.project-home').evaluate(e => e.scrollTop)
  await last.tap()
  await phone.page.locator('.chat-compose__area').waitFor()
  await phone.page.locator('.mobile-topbar__menu').tap()
  await phone.page.waitForTimeout(350)
  ok('celular: voltar devolve ao painel, no mesmo lugar', [await phone.page.locator('.app.nav-open').count(), Math.abs(await phone.page.locator('.project-home').evaluate(e => e.scrollTop).catch(() => -99) - y) < 4], [0, true])
  ok('celular: painel sem rolagem lateral', await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await phone.context.close()

  // Um cartão por projeto, com cada aba viva a um toque.
  const plain = await open({ go: false })
  const card = plain.page.locator('.project-card', { hasText: 'API de pagamentos' })
  ok('projetos: as abas vivas aparecem com o estado', await card.locator('.project-card__tab').allTextContents({ timeout: 1500 }).catch(() => null), ['GestorTrabalhando', 'ExecutorPermissão', 'RevisãoLivre'])
  await card.locator('.project-card__tab', { hasText: 'Revisão' }).click({ timeout: 1500 }).catch(() => {})
  ok('projetos: o clique abre aquela aba', await plain.page.locator('.engine-tab.active .engine-tab__label').textContent({ timeout: 1500 }).catch(() => null), 'Revisão')
  await plain.context.close()
}

// PRECISA DE MIM: a mesma regra do chat. O foco fica no botão enquanto o painel rola, e nenhum
// gesto decide lá fora: o primeiro só traz o pedido, e decidir pede outro, com ele à vista.
const row = text => page => page.locator('.decisions li').filter({ hasText: text })
const deploy = row('npm run deploy'), coupon = row('Cupom acumula')
const opened = li => async page => { await named('Responder aqui')(li(page)).click() }
const PANEL = {
  licença: { at: deploy, open: opened(deploy), body: '.qpanel__body', button: named('Permitir uma vez'), decided: answers('answer_permission'), once: ['m0 once'] },
  'licença, negar': { at: deploy, open: opened(deploy), body: '.qpanel__body', button: named('Confirmar'), decided: answers('answer_permission'), once: ['m0 deny'], ready: async li => { await named('Negar')(li).click(); await li.locator('textarea').fill('agora não') }, kept: [li => li.locator('textarea'), 'agora não'] },
  pergunta: { at: coupon, open: opened(coupon), body: '.qpanel__body', button: named('Enviar respostas'), decided: replies, once: ['answer'], ready: li => li.locator('.qpanel__opt').first().click() },
  'pergunta, avançar': { at: coupon, open: opened(coupon), body: '.qpanel__body', button: named('Responder e avançar'), decided: replies, once: ['answer'], ready: li => li.locator('.qpanel__opt').first().click() },
  'pergunta, dispensar': { at: coupon, open: opened(coupon), body: '.qpanel__body', button: named('Dispensar e avançar'), decided: replies, once: ['dismiss'] },
  'terminal offline': { at: row('Observabilidade está offline'), open: opened(row('Observabilidade está offline')), body: '.wake-card__requests', button: named('Acordar e enviar'), decided: posted('/api/projects/8/terminals/claude/wake-request', p => p.action + ' ' + p.ids), once: ['wake 41'] },
  login: { at: page => page.locator('.decisions .browser-login'), body: '.browser-login-fields', button: named('Preencher desta vez'), decided: posted('/api/browser-login', p => p.id + ' ' + p.action), once: ['l1 fill'],
    ready: async card => { await card.locator('[name=username]').fill('pessoa'); await card.locator('[name=password]').fill('senha de teste') }, kept: [card => card.locator('[name=username]'), 'pessoa'] },
  site: { at: page => page.locator('.decisions .site-request'), body: 'p', button: named('Só desta vez'), decided: posted('/api/browser-access', p => p.id + ' ' + p.choice), once: ['s1 once'] },
  automação: { at: row('Publicar a versão'), open: page => row('Publicar a versão')(page).locator('.decision-row').click(), body: '.flow-answer strong', button: named('Aprovar'), decided: posted('/api/projects/6/workflows', p => p.id + ' ' + p.choice), once: ['e1 approve'] },
  'limite de gasto': { at: page => page.locator('.decisions .finance-notice'), body: 'strong', button: named('Liberar até o fim deste período'), decided: posted('/api/usage/finance', p => p.id + ' ' + p.allow), once: ['b1 true'] },
}
async function needs(options) {
  let logins = [outside.login], sites = [outside.site], flows = [outside.flow], budgets = [outside.budget]
  const view = await open({ full: true, go: false, ...options, extra: {
    '/api/questions': (url, body) => ({ state: 'confirmed', operationId: body?.operationId }),
    '/api/browser-login': (url, body) => body?.action === 'list' ? logins : (logins = [], { ok: true }),
    '/api/browser-access': (url, body) => body ? (sites = [], { ok: true }) : sites,
    '/api/workflows/pending': () => ({ cursor: String(flows.length), items: flows }), '/api/projects/6/workflows': () => (flows = [], { ok: true }),
    '/api/usage/finance/alerts': () => budgets, '/api/usage/finance': () => (budgets = [], { ok: true }),
    '/api/projects/8/terminals/claude/wake-request': () => { view.socket.push({ ...outside.wake, state: { ...outside.wake.state, wakeRequests: [] } }); return { ok: true } },
  } })
  const { page } = view
  view.socket.push(outside.wake)
  await page.locator('.decisions .browser-login').waitFor()
  await page.locator('.decisions .site-request').waitFor()
  await page.locator('.decisions .finance-notice').waitFor()
  await row('Publicar a versão')(page).waitFor()
  await row('Observabilidade está offline')(page).waitFor()
  await settled(page)
  return view
}
// O botão e um pedaço do que ele decide, com o nome de quem pede quando os dois cabem.
const shown = (b, body) => {
  const home = b.closest('.project-home').getBoundingClientRect(), card = b.closest('.decision-detail, .browser-login, .site-request, .finance-notice')
  const style = document.createElement('style'); style.textContent = '.decisions * { pointer-events: auto !important }'; document.head.append(style)
  const at = (e, top = -1e9, bottom = 1e9) => { const r = e.getBoundingClientRect(), a = Math.max(r.top, home.top, top), z = Math.min(r.bottom, home.bottom, bottom); return z - a >= 12 && [.2, .5, .8].some(h => e.contains(document.elementFromPoint(r.left + Math.min(r.width / 2, 40), a + (z - a) * h))) }
  const r = b.getBoundingClientRect(), title = card.querySelector('h3') ?? card.querySelector('legend') ?? card.querySelector('strong')
  const all = [at(b) && Math.min(r.bottom, home.bottom) - Math.max(r.top, home.top) >= r.height * .9, at(card.querySelector(body)), r.bottom - title.getBoundingClientRect().top > home.height - 12 || at(title)]
  style.remove()
  return all
}
async function out(page, button, body, move) {
  for (const end of [1e6, 0]) {
    if (move) await move(end)
    else await page.locator('.project-home').evaluate((e, end) => { e.scrollTop = end }, end)
    await page.waitForTimeout(120)
    if (!(await button.evaluate(shown, body))[0]) break
  }
  return [(await button.evaluate(shown, body))[0], await button.evaluate(b => document.activeElement === b)]
}
async function begin(kind, size) {
  const r = PANEL[kind], view = await needs(size), card = r.at(view.page).first(), button = r.button(card)
  await r.open?.(view.page)
  // Sem isto o Playwright tenta vários alinhamentos de rolagem e clica num botão com o resto do cartão fora da tela.
  await settled(view.page)
  await r.ready?.(card)
  await button.focus()
  await settled(view.page)
  return { ...view, r, card, button }
}
async function offstage(kind, gesture, width, height) {
  const name = `Precisa de mim, ${kind}, ${gesture}, ${width}x${height}`, view = await begin(kind, { width, height }), { page, r, card, button } = view
  const press = () => GESTURES[gesture](button)
  ok(name + ': o ensaio tira o pedido de vista com o foco nele', await out(page, button, r.body), [false, true])
  await press()
  ok(name + ': o primeiro gesto não decide', await r.decided(view), [])
  ok(name + ': e traz o pedido, com o foco no lugar', [await button.evaluate(shown, r.body), await button.evaluate(b => document.activeElement === b)], [[true, true, true], true])
  if (r.kept) ok(name + ': o que foi escrito continua lá', await r.kept[0](card).inputValue(), r.kept[1])
  await press()
  const close = await caught(page)
  if (close) ok(name + ': o segundo, colado no primeiro, também não', await r.decided(view), [])
  await settled(page)
  if (close) await press()
  await page.waitForTimeout(150)
  ok(name + ': com o pedido à vista, um novo gesto decide', await r.decided(view), r.once)
  if (gesture !== 'leitor de tela' || await button.count()) await press()
  await page.waitForTimeout(150)
  ok(name + ': e uma vez só', [await r.decided(view), view.sent.filter(m => m.type === 'answer_permission').length + view.posts.filter(p => p.choice || p.allow !== undefined || ['answer', 'dismiss', 'fill', 'deny', 'wake'].includes(p.action)).length], [r.once, 1])
  await view.context.close()
}
// À vista, nada muda: o primeiro gesto decide, com teclado, mouse ou dedo.
async function plain(kind, width, height) {
  const view = await begin(kind, { width, height }), { page, r, button } = view
  await button.evaluate(b => b.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(100)
  if (width < 700) await button.tap(); else if (kind.includes(',')) await button.click(); else await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  ok(`Precisa de mim, ${kind}, ${width}x${height}: à vista, o primeiro gesto decide`, await r.decided(view), r.once)
  await view.context.close()
}
async function elsewhere() {
  for (const [how, width] of [['roda', 1280], ['toque', 390], ['PageDown', 1280]]) {
    const view = await begin('licença', { width, height: 600 }), { page, button, r } = view, box = await page.locator('.project-home').boundingBox(), cdp = await view.context.newCDPSession(page), x = box.x + box.width / 2
    const gone = await out(page, button, r.body, async () => {
      if (how === 'roda') { await page.mouse.move(x, box.y + box.height - 20); for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 900) }
      else if (how === 'toque') for (let n = 0; n < 6; n++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: box.y + box.height - 20 }] })
        for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: box.y + box.height - 20 - i * 40 }] }); await page.waitForTimeout(8) }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      else for (let i = 0; i < 4; i++) { await page.keyboard.press('PageDown'); await page.waitForTimeout(150) }
      await page.waitForTimeout(400)
    })
    ok(`Precisa de mim, ${how}: o pedido sai de vista e o foco fica`, gone, [false, true])
    await page.keyboard.press('Enter')
    ok(`Precisa de mim, ${how}: Enter só o traz de volta`, [r.decided(view), (await button.evaluate(shown, r.body))[0]], [[], true])
    await view.context.close()
  }
  const held = await begin('licença', { width: 390, height: 600 })
  await out(held.page, held.button, held.r.body)
  for (let i = 0; i < 12; i++) { await held.page.keyboard.down('Enter'); await held.page.waitForTimeout(60) }
  await held.page.keyboard.up('Enter')
  ok('Precisa de mim, tecla presa: não decide ao repetir', held.r.decided(held), [])
  await held.context.close()
  const over = await begin('licença', { width: 390, height: 844 })
  await over.button.evaluate(b => b.scrollIntoView({ block: 'center' }))
  await drawer(over.page)
  await over.button.evaluate(b => b.focus({ preventScroll: true }))
  await over.page.keyboard.press('Enter')
  ok('Precisa de mim, sob a gaveta: Enter não decide', over.r.decided(over), [])
  await over.context.close()
  // Um pedido que some acima empurra os de baixo: nessa hora, nem o teclado nem o dedo decidem.
  const moved = await begin('licença', { width: 1280, height: 860 })
  await moved.button.evaluate(b => b.scrollIntoView({ block: 'center' }))
  const seen = moved.page.evaluate(() => new Promise(done => { const list = document.querySelector('.decisions'); new MutationObserver((_, o) => { o.disconnect(); done() }).observe(list, { childList: true, subtree: true }) }))
  const other = (await import('./daily-use-fixtures.mjs')).day(true).sessions.find(s => s.localId === 'executor')
  moved.socket.push({ type: 'session_status', ...other, pendingPermissions: [] })
  await seen
  await moved.page.keyboard.press('Enter')
  ok('Precisa de mim, outro pedido sai: o Enter na troca não decide', moved.r.decided(moved), [])
  await moved.page.waitForTimeout(500)
  await moved.button.focus()
  await moved.page.keyboard.press('Enter')
  ok('Precisa de mim, passada a troca: decide', moved.r.decided(moved), ['m0 once'])
  await moved.context.close()
}
// Pedido longo e resposta escrita: continuam respondíveis, também com pouca altura.
async function longer(width, height) {
  const name = `Precisa de mim ${width}x${height}`
  const long = await needs({ width, height }), live = (await import('./daily-use-fixtures.mjs')).day(true).sessions.find(s => s.localId === 't13')
  long.socket.push({ type: 'session_status', ...live, pendingPermissions: [licence('longo', 'shell', '', { command: Array.from({ length: 90 }, (_, i) => `echo "passo ${i + 1} do pedido longo"`).join('\n') })] })
  const li = long.page.locator('.decisions li').filter({ hasText: 'Portal do cliente' })
  await named('Responder aqui')(li).click()
  const allow = named('Permitir uma vez')(li)
  await allow.focus()
  await settled(long.page)
  await out(long.page, allow, '.qpanel__body')
  await long.page.keyboard.press('Enter')
  ok(name + ', pedido longo: o primeiro Enter só o traz', [answers('answer_permission')(long), (await allow.evaluate(shown, '.qpanel__body')).slice(0, 2)], [[], [true, true]])
  await settled(long.page)
  await long.page.keyboard.press('Enter')
  await long.page.waitForTimeout(100)
  ok(name + ', pedido longo: o segundo decide uma vez', answers('answer_permission')(long), ['longo once'])
  await long.context.close()

  const write = await begin('pergunta', { width, height }), field = write.card.locator('textarea').first()
  await write.card.locator('.qpanel__opt').last().click()
  await field.pressSequentially('só no')
  await out(write.page, field, '.qpanel__body')
  await write.page.keyboard.press('Enter')
  ok(name + ', resposta escrita: fora da vista, Enter volta ao campo com o texto', [replies(write), await field.evaluate(e => { const r = e.getBoundingClientRect(); return [document.activeElement === e, e.value, r.top >= 0 && r.top < innerHeight - 20] })], [[], [true, 'só no', true]])
  await settled(write.page)
  await write.page.keyboard.type(' pagamento à vista')
  await write.page.keyboard.press('Enter')
  await write.page.waitForTimeout(150)
  ok(name + ', resposta escrita: à vista, envia uma vez', replies(write), ['answer'])
  await write.context.close()
}
// A coluna do navegador tem os mesmos pedidos de site e de login, com rolagem dentro do cartão.
async function column(width, height, live) {
  const site = { ...outside.site, projectId: 8, origin: 'https://homologacao.loja-com-nome-comprido.exemplo' }
  const view = await open({ width, height, full: 'cards', go: false, sockets: live ? browserTab().sockets : {}, extra: { '/api/browser-access': (url, body) => body ? { ok: true } : [site], '/api/browser-login': (url, body) => body?.action === 'list' ? [outside.login] : { ok: true } } }), { page } = view
  await drawer(page)
  await page.locator('.term-card').filter({ hasText: 'Login único' }).first().click()
  await page.getByRole('button', { name: /navegador/i }).first().click()
  const button = named('Só desta vez')(page.locator('.browser-col .site-request'))
  if (live) await page.locator('.browser-screen__canvas').waitFor({ state: 'attached' })
  await page.waitForTimeout(live ? 300 : 0)
  await button.focus()
  const top = () => button.evaluate(e => { const r = e.getBoundingClientRect(); return [e.contains(document.elementFromPoint(r.left + 20, (r.top + r.bottom) / 2)), document.activeElement === e] })
  await page.locator('.browser-col .site-request').evaluate(e => { e.scrollTop = 0 })
  await page.waitForTimeout(150)
  const name = `coluna do navegador ${width}x${height}${live ? ' com a página aberta' : ''}`, decided = posted('/api/browser-access', p => p.id + ' ' + p.choice)
  ok(name + ': o botão sai de vista com o foco nele', await top(), [false, true])
  await page.keyboard.press('Enter')
  ok(name + ': o primeiro Enter não decide', decided(view), [])
  await settled(page)
  ok(name + ': e traz o botão, com o foco', await top(), [true, true])
  await page.keyboard.press('Enter')
  await page.waitForTimeout(100)
  ok(name + ': o segundo decide', decided(view), ['s1 once'])
  await named('Recusar')(page.locator('.browser-col .browser-login')).tap()
  await page.waitForTimeout(100)
  ok(name + ': à vista, o toque decide no primeiro', posted('/api/browser-login', p => p.id + ' ' + p.action)(view), ['l1 deny'])
  await view.context.close()
}
// Avançar abre o pedido seguinte no lugar do outro: o segundo toque de um duplo não pode caber a ele.
async function advance() {
  const view = await begin('pergunta', { width: 390, height: 844 }), { page } = view, go = named('Responder e avançar')(view.card)
  await go.evaluate(b => b.scrollIntoView({ block: 'center' }))
  const box = await go.boundingBox()
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(120)
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(500)
  ok('avançar: dois toques respondem um pedido só', [replies(view), answers('answer_permission')(view)], [['answer'], []])
  ok('avançar: abre o próximo, com o foco no título dele', await page.evaluate(() => [document.activeElement.tagName, !!document.activeElement.closest('.decision-detail')]), ['H3', true])
  await view.context.close()
}

// Cartão de uso: texto legível (4,5:1) e controles que o dedo acerta.
async function usage() {
  await Promise.all(['dark-fun', 'light-fun'].map(async theme => {
    const { page, context } = await open({ theme, width: 390, height: 844, go: false })
    await drawer(page)
    await page.locator('.usage-card').scrollIntoViewIfNeeded()
    const card = await page.evaluate(() => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      const over = (layers) => { c.clearRect(0, 0, 1, 1); for (const l of layers) { c.fillStyle = l; c.fillRect(0, 0, 1, 1) } return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3) }
      const lum = ([r, g, b]) => { const f = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b) }
      const faint = []
      for (const e of document.querySelectorAll('.usage-card, .usage-card *')) {
        if (![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || !e.checkVisibility()) continue
        const bg = []; let alpha = 1
        for (let n = e; n; n = n.parentElement) { const s = getComputedStyle(n); bg.unshift(s.backgroundColor); alpha *= +s.opacity }
        const back = over(bg), ink = over([...bg, getComputedStyle(e).color]).map((v, i) => v * alpha + back[i] * (1 - alpha))
        const [a, b] = [lum(ink), lum(back)].sort((x, y) => y - x), ratio = (a + .05) / (b + .05)
        if (ratio < 4.5) faint.push(e.textContent.trim().slice(0, 24) + ' ' + ratio.toFixed(1))
        if (parseFloat(getComputedStyle(e).fontSize) < 11) faint.push(e.textContent.trim().slice(0, 24) + ' ' + getComputedStyle(e).fontSize)
      }
      return { fraco: faint, pequeno: [...document.querySelectorAll('.usage-card :is(button, .switch)')].filter(e => {
        const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
        return [[0, -18], [0, 18], [-18, 0], [18, 0]].some(([dx, dy]) => !e.contains(document.elementFromPoint(x + dx, y + dy)))
      }).map(e => e.className) }
    })
    ok(theme + ': cartão de uso legível', card.fraco, [])
    ok(theme + ': cartão de uso com alvos de toque', card.pequeno, [])
    await shot(page, '390-uso-' + theme)
    await context.close()
  }))
}

// Não lidas: 4,5:1 em todos os temas, no painel e na lateral.
async function unread() {
  const css = await import('node:fs').then(fs => fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8'))
  const themes = [...new Set([...css.matchAll(/data-theme="([a-z-]+)"/g)].map(m => m[1]))]
  const { page, context } = await open({ go: false })
  await page.locator('.project-card .badge').first().waitFor()
  const faint = await page.evaluate(themes => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const rgb = v => { c.clearRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3) }
    const lum = ([r, g, b]) => { const f = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b) }
    const out = []
    for (const theme of themes) {
      document.documentElement.dataset.theme = theme
      for (const e of document.querySelectorAll('.project-card .badge, .sidebar .badge')) {
        const s = getComputedStyle(e), [a, b] = [lum(rgb(s.color)), lum(rgb(s.backgroundColor))].sort((x, y) => y - x), ratio = (a + .05) / (b + .05)
        if (ratio < 4.5) out.push(theme + ' ' + e.closest('.sidebar, .project-home').className.split(' ')[0] + ' ' + ratio.toFixed(1))
      }
    }
    return out
  }, themes)
  ok('não lidas: os temas foram todos medidos', themes.length, 23)
  ok('não lidas: 4,5:1 em todos os temas', faint, [])
  await context.close()
}

// Os indicadores mudaram de vizinhança, não de desenho: mesma amostragem, e parados fora da tela.
async function motion() {
  const { page, context } = await open()
  const faces = () => page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').map(a => a.effect.getKeyframes().every(f => /^steps\(1(?:, end)?\)$/.test(f.easing)) ? 'amostrada' : a.animationName))
  const now = await faces()
  ok('há indicadores em movimento', now.length > 0)
  // Pronta e trabalhando aparecem lado a lado no mesmo cartão: só uma pode chamar atenção.
  ok('pronta é neutra e parada, trabalhando continua na cor de destaque', await page.evaluate(() => {
    const probe = document.createElement('i'), color = v => { probe.style.color = v; document.body.append(probe); return getComputedStyle(probe).color }
    const dots = document.querySelector('.term-card__name[title="Loja web"]').closest('.term-card')
    const ready = dots.querySelector('.status-starting'), busy = dots.querySelector('.status-working'), r = getComputedStyle(ready), b = getComputedStyle(busy)
    return { ready: [r.borderTopColor === color('var(--text-dim)'), r.opacity, r.boxShadow, ready.getAnimations().length], busy: b.backgroundColor === color('var(--accent)') }
  }), { ready: [true, '1', 'none', 0], busy: true })
  ok('sem filtro de fundo na lateral', await page.locator('.sidebar').evaluate(e => getComputedStyle(e).backdropFilter), 'none')
  ok('as faixas não animam nada', await page.evaluate(() => [...document.querySelectorAll('.working-strip *, .compose-top *, .decision-shortcut')].filter(e => e.getAnimations().length).length), 0)
  await context.close()
}

// Ordenar a lateral com o mouse de verdade: a marca diz onde cai, e é ali que cai, com e sem filtro.
// O servidor de faz de conta devolve a ordem recebida, como o de verdade.
const shape = () => {
  const walk = root => [...root.querySelectorAll('[data-entry]')].filter(e => (e.parentElement.closest('[data-entry]') ?? document.querySelector('.term-tree')) === root)
    .map(e => { const kids = walk(e); return e.dataset.entry + (kids.length ? `[${kids.join(' ')}]` : '') })
  return walk(document.querySelector('.term-tree')).join(' ')
}
const saveOrder = () => {
  const all = responses(false), lists = { projects: all['/api/projects'], groups: all['/api/groups'], sectors: all['/api/sectors'] }
  return (_, body) => {
    let seq = 0
    const place = (list, id, more) => { lists[list] = lists[list].map(x => x.id === id ? { ...x, sortOrder: seq, ...more } : x); seq++ }
    const walk = (entries, sectorId) => { for (const e of entries) {
      if (e.kind === 'project') place('projects', e.id, { groupId: null, sectorId })
      else if (e.kind === 'group') { place('groups', e.id, { sectorId }); for (const id of e.children) place('projects', id, { groupId: e.id, sectorId: null }) }
      else { place('sectors', e.id); walk(e.children, e.id) }
    } }
    walk(body.entries, null)
    return lists
  }
}
const ORDER = [
  // filtro, o que arrasta, sobre o quê, em que altura (fração), a marca, e a árvore inteira depois
  ['setor para cima', 0, 's-2', 's-1', .5, 's-1 drop-before', 's-2[p-7 p-8] s-1[g-1[p-3 p-4 p-5] g-2[p-2]] p-9 p-10 p-11'],
  ['setor para baixo', 0, 's-1', 'p-8', .9, 's-2 drop-after', 's-2[p-7 p-8] s-1[g-1[p-3 p-4 p-5] g-2[p-2]] p-9 p-10 p-11'],
  ['setor depois de um terminal solto', 0, 's-1', 'p-9', .8, 'p-9 drop-after', 's-2[p-7 p-8] p-9 s-1[g-1[p-3 p-4 p-5] g-2[p-2]] p-10 p-11'],
  ['grupo para cima', 0, 'g-2', 'g-1', .5, 'g-1 drop-before', 's-1[g-2[p-2] g-1[p-3 p-4 p-5]] s-2[p-7 p-8] p-9 p-10 p-11'],
  ['grupo para baixo', 0, 'g-1', 'p-2', .9, 'g-2 drop-after', 's-1[g-2[p-2] g-1[p-3 p-4 p-5]] s-2[p-7 p-8] p-9 p-10 p-11'],
  ['grupo para dentro de outro setor', 0, 'g-1', 's-2', .6, 's-2 drop-inside', 's-1[g-2[p-2]] s-2[p-7 p-8 g-1[p-3 p-4 p-5]] p-9 p-10 p-11'],
  ['grupo acima do setor', 0, 'g-2', 's-1', .15, 's-1 drop-before', 'g-2[p-2] s-1[g-1[p-3 p-4 p-5]] s-2[p-7 p-8] p-9 p-10 p-11'],
  ['grupo no vão entre dois', 0, 'g-2', 'p-9', -.03, 'p-9 drop-before', 's-1[g-1[p-3 p-4 p-5]] s-2[p-7 p-8] g-2[p-2] p-9 p-10 p-11'],
  ['terminal para dentro do grupo', 0, 'p-9', 'g-2', .6, 'g-2 drop-inside', 's-1[g-1[p-3 p-4 p-5] g-2[p-2 p-9]] s-2[p-7 p-8] p-10 p-11'],
  ['grupo no título dos demais', 0, 'g-2', 'topo', .5, 'topo drop-after', 'g-2[p-2] s-1[g-1[p-3 p-4 p-5]] s-2[p-7 p-8] p-9 p-10 p-11'],
  ['setor com Ativos', 1, 's-2', 's-1', .5, 's-1 drop-before', 's-2[p-7 p-8] s-1[g-1[p-3 p-4 p-5] g-2[p-2]] p-9 p-10 p-11'],
  ['grupo com Ativos', 1, 'g-1', 'p-9', .8, 'p-9 drop-after', 's-1[g-2[p-2]] s-2[p-7 p-8] p-9 g-1[p-3 p-4 p-5] p-10 p-11'],
]
const ordering = () => ORDER.map(([name, active, from, to, at, mark, wanted]) => part('ordem: ' + name, async () => {
  const puts = [], { page, context } = await open({ go: false, height: 1200, local: { 'claudinei:activeOnly': String(active) },
    extra: { '/api/sidebar-order': (save => (url, body) => { puts.push(body); return save(url, body) })(saveOrder()) } })
  const box = key => page.locator(key === 'topo' ? '[data-testid=triage-rest] > .triage-section__header' : `.term-tree [data-entry="${key}"]`).evaluate(e => { const r = (e.matches('.term-card, button') ? e : e.firstElementChild).getBoundingClientRect(); return { x: r.left + 70, y: r.top, h: r.height } })
  const a = await box(from), b = await box(to)
  await page.mouse.move(a.x, a.y + a.h / 2); await page.mouse.down()
  await page.mouse.move(a.x + 4, a.y + a.h / 2 + 5, { steps: 3 })
  // Passa por dentro do alvo antes de parar: no vão, vale a última marca.
  if (at < 0) await page.mouse.move(b.x, b.y + b.h * .2, { steps: 6 })
  await page.mouse.move(b.x, b.y + b.h * at, { steps: 6 })
  // Ao entrar num elemento o Chromium só avisa a entrada; a posição vem no movimento seguinte.
  await page.mouse.move(b.x + 2, b.y + b.h * at)
  const marked = () => [...document.querySelectorAll('.drop-before, .drop-after, .drop-inside, .drop-target')].map(e => [e.dataset.entry ?? 'topo', e.className.match(/drop-\w+/)[0]].join(' ')).join(', ')
  // Espera a marca certa; se ela não vem, diz qual ficou.
  await page.waitForFunction(`(${marked})() === ${JSON.stringify(mark)}`, null, { polling: 30, timeout: 3000 }).catch(() => {})
  const marks = await page.evaluate(marked)
  await shot(page, 'ordem-' + name.replaceAll(' ', '-'))
  ok(`ordem, ${name}: uma marca só, no lugar certo`, marks, mark)
  await page.mouse.up()
  await page.waitForFunction(() => !document.querySelector('.dragging')); await page.waitForTimeout(80)
  if (active) await page.locator('.term-chip:not(.term-chip--pinned) input').click()
  ok(`ordem, ${name}: cai onde a marca mostrou`, await page.evaluate(shape), wanted)
  ok(`ordem, ${name}: grava uma vez`, puts.length, 1)
  await context.close()
}))

// Os grupos da lista: Aguardando você acima de tudo, cada título abre e fecha o seu, e fechados cabem numa tela.
const groups = () => [[1280, 860], [390, 844]].map(([width, height]) => part('grupos: ' + width, async () => {
  const { page, context } = await open({ width, height, go: false, full: true }), touch = width < 700
  if (touch) await drawer(page)
  const heads = page.locator('.term-list section:visible > [aria-expanded]')
  ok(`grupos ${width}: a ordem e as contas`, await heads.allTextContents(), ['Aguardando você5', 'Trabalhando8', 'Fixados6', 'Demais33', 'Assentados1'])
  ok(`grupos ${width}: o que começa aberto`, await heads.evaluateAll(a => a.map(e => e.getAttribute('aria-expanded') === 'true')), [!touch, !touch, true, true, false])
  ok(`grupos ${width}: títulos iguais e alinhados`, await heads.evaluateAll((a, touch) => new Set(a.map(e => { const s = getComputedStyle(e.children[1]), r = e.getBoundingClientRect(); return [touch || r.left, r.height, s.fontSize, s.fontWeight, s.color].join() })).size, touch), 1)
  for (const [i, open] of (await heads.evaluateAll(a => a.map(e => e.getAttribute('aria-expanded') === 'true'))).entries()) if (open) await heads.nth(i)[touch ? 'tap' : 'click']()
  ok(`grupos ${width}: fechados, não sobra cartão nem linha`, await page.locator('.term-list :is(.term-card, .term-group, .term-sector, .working-strip__row)').count(), 0)
  ok(`grupos ${width}: fechados, cabem na tela`, await heads.last().evaluate(e => e.getBoundingClientRect().bottom < innerHeight))
  await shot(page, 'grupos-fechados-' + width)
  await heads.nth(3)[touch ? 'tap' : 'click']()
  ok(`grupos ${width}: Demais traz a árvore de volta`, await page.locator('.term-tree .term-card').count() > 20)
  await context.close()
}))

// Uma sequência com falhas no meio é uma linha, com a conta das falhas à vista; aberta, cada uma aparece.
const failing = () => [false, true].flatMap(busy => ['pt-BR', 'en', 'es'].map(lng => part(`falhas: ${lng}${busy ? ' trabalhando' : ''}`, async () => {
  const { page, context, socket } = await open({ lng, width: lng === 'es' ? 390 : 1280, height: 1500, extra: { '/api/sessions/gestor/history': { events: talk([['diga', 'Rode tudo.'], ['fala', 'Começando.'], ...Array.from({ length: 24 }, (_, i) => i % 3 === 2 ? 'falha' : 'ok'), ...busy ? [] : [['fala', 'Tudo rodou.']]]), before: 0, atStart: true } } })
  socket.push({ type: 'session_status', localId: 'gestor', status: busy ? 'working' : 'idle' })
  const head = page.locator('.chat-scroll .chat-activity__toggle'), last = busy ? 1 : 0
  await page.waitForFunction(n => document.querySelectorAll('.chat-scroll .chat-activity__toggle').length === n, 1 + last)
  ok(`falhas ${lng} ${busy}: a conta à vista`, await head.first().locator('.chat-activity__error').textContent(), { 'pt-BR': n => n + ' falhas', en: n => n + ' failed', es: n => n + ' fallos' }[lng](8 - last))
  ok(`falhas ${lng} ${busy}: nada sai da tela`, await page.evaluate(() => document.querySelector('.chat-scroll').scrollWidth <= document.querySelector('.chat-scroll').clientWidth))
  await shot(page, `falhas-${lng}${busy ? '-trabalhando' : ''}`)
  await head.first().click()
  await page.waitForFunction(() => document.querySelectorAll('.chat-scroll .chat-activity__toggle').length === 25)
  ok(`falhas ${lng} ${busy}: aberta, cada falha aparece`, await page.locator('.chat-scroll .chat-activity__toggle:has(.chat-activity__tool) .chat-activity__error').count(), 8)
  await context.close()
})))

const sight = () => [...Object.keys(PANEL).flatMap(kind => Object.keys(GESTURES).flatMap(gesture => [[390, 600], [1280, 600], ...gesture === 'Enter' ? [[320, 460], [740, 360]] : []]
  .map(([w, h]) => part(`à vista: ${kind}, ${gesture}, ${w}x${h}`, () => offstage(kind, gesture, w, h))))), ...Object.keys(PANEL).flatMap(kind => [[390, 844], [1280, 860]].map(([w, h]) => part(`à vista: uso normal, ${kind} ${w}`, () => plain(kind, w, h)))),
  part('à vista: outras formas', elsewhere), part('à vista: avançar', advance), part('à vista: coluna', () => column(320, 460)), part('à vista: coluna viva', () => column(320, 460, true)), ...[[320, 460], [390, 340], [1280, 600]].map(([w, h]) => part(`à vista: longo ${w}x${h}`, () => longer(w, h)))]
const views = () => values.only ? [] : [look(), panels(false), panels(true)]
await run(() => values.capture ? views() : [...views(), ...(values.only ? [] : [...['pt-BR', 'en', 'es'].map(screens), lists(false), lists(true)]), part('computador', desktop), part('movimento', motion), part('abas', strip), part('régua', rail), part('painel', journey), part('uso', usage), part('não lidas', unread), ...ordering(), ...groups(), ...failing(), ...sight()])
