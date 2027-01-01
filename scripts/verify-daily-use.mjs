// Uso diário com vários terminais: lateral, abas, cabeçalho e campo de mensagem.
// Serve uma distribuição pronta com dados fixos, sem servidor, conta ou banco.
//
//   node scripts/verify-daily-use.mjs --assets=PASTA --out=PASTA [--capture]
//
// --capture só fotografa (serve para a versão de antes). Sem ele, também confere
// cortes, alvos de toque, teclado, nomes acessíveis e movimento dos indicadores.
import { drawer, ok, open, part, run, shot, values } from './daily-use-stage.mjs'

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
  const all = s => [...document.querySelectorAll('.sidebar ' + s)], tree = all('.term-tree > *')[0]
  return { rolagem: document.querySelector('.sidebar').scrollTop, cartoes: all('.term-card').filter(inside).length, pendencias: all('[data-testid=needs-row]').filter(hit).length,
    arvore: !!tree && tree.getBoundingClientRect().top + 30 <= innerHeight, busca: all('.term-search input').some(hit),
    baixos: all(':is(.term-header, .term-search-row, .needs, .strip-heads, .working-strip, .triage-section__header) :is(button, label), .triage-section__header').filter(inside).filter(e => e.getBoundingClientRect().height < 36).map(e => e.className) }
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
        const heads = page.locator('.strip-heads button')
        ok(name + ': Sua vez e Trabalhando têm conta própria', await heads.allTextContents(), full ? ['Sua vez5', 'Trabalhando8'] : ['Sua vez1', 'Trabalhando4'])
        ok(name + ': no celular os dois resumos começam fechados', await heads.evaluateAll(a => a.map(e => e.getAttribute('aria-expanded'))), ['false', 'false'])
        await heads.first().tap()
        ok(name + ': um toque abre Sua vez', await page.locator('[data-testid=turn-row]').count(), full ? 5 : 1)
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
    ok(width + ': aba aberta inteira, + à vista e nada coberto', await state(), { ativa: true, criar: true, aviso: '2›', cobertas: 0, alvo: true })
    ok(width + ': nome acessível do aviso', await page.locator('.engine-tabs__edge').getAttribute('aria-label').catch(() => null), 'Mostrar mais 2')
    await page.locator('.engine-tabs__edge').tap({ timeout: 1500 }).catch(() => {})
    await page.waitForTimeout(250)
    ok(width + ': o toque anda a faixa', await page.locator('.engine-tabs').evaluate(e => e.scrollLeft > 40))
    await page.locator('.engine-tab__main', { hasText: 'Revisão' }).tap()
    await page.locator('.engine-tab.active', { hasText: 'Revisão' }).waitFor()
    // As vizinhas ainda mudam de largura (medidor, estado): a aberta não pode sair da vista.
    await page.evaluate(() => { document.querySelector('.engine-tab:not(.active) .engine-tab__label').textContent = 'Gestor do lançamento' })
    await page.waitForTimeout(250)
    const last = await state()
    ok(width + ': na última, o aviso aponta para trás e nada é coberto', { ...last, aviso: /^‹[12]$/.test(last.aviso) }, { ativa: true, criar: true, aviso: true, cobertas: 0, alvo: true })
    await page.locator('.engine-tabs__edge').tap(); await page.waitForTimeout(250)
    ok(width + ': e volta ao começo', await page.locator('.engine-tabs').evaluate(e => e.scrollLeft < 40))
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

await run(() => values.capture ? [look(), panels(false), panels(true)] : [look(), panels(false), panels(true), ...['pt-BR', 'en', 'es'].map(screens), part('computador', desktop), part('movimento', motion), lists(false), lists(true), part('abas', strip), part('régua', rail), part('painel', journey), part('uso', usage), part('não lidas', unread)])
