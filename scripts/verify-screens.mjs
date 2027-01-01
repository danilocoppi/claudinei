// Configurações, Uso e Automações: achar uma configuração, entender consumo e orçamento,
// e saber o estado de cada automação. Mesmo palco e mesmo dia do uso diário.
//
//   node scripts/verify-screens.mjs --assets=PASTA --out=PASTA [--capture] [--only=texto]
import { drawer, named, ok, open, part, posted, run, settled, shot, values } from './daily-use-stage.mjs'
import { screens } from './screens-fixtures.mjs'

const usage = async (page, phone) => { if (phone) await drawer(page); await page.locator('.usage-card__details').first().click(); await page.locator('.usage-page').waitFor(); await page.waitForTimeout(400) }

// ESTILO QUE CHEGA TARDE: um cartão do painel não pode depender de outra tela já ter sido
// aberta. Mede o aviso de limite na abertura fria e de novo depois de visitar Uso.
async function late(width, theme, lng = 'pt-BR') {
  const name = `aviso de limite ${width} ${theme} ${lng}`, phone = width < 700
  const view = await open({ width, height: 844, theme, lng, go: false, extra: screens() }), { page } = view
  const card = page.locator('.finance-notice')
  const look = () => card.evaluate(e => {
    const box = x => { const r = x.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round) }, me = box(e), text = e.querySelector('strong'), [hold, allow] = e.querySelectorAll('button')
    const over = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
    return { caixa: [me[2] - me[0], me[3] - me[1]], filhos: [...e.querySelectorAll('*')].map(x => { const b = box(x), s = getComputedStyle(x); return [x.tagName, b[0] - me[0], b[1] - me[1], b[2] - b[0], b[3] - b[1], s.fontSize, s.color, s.backgroundColor].join(' ') }),
      colado: over(box(text), box(hold)) || over(box(hold), box(allow)), respiro: box(hold)[0] - box(text)[2] >= 8 || box(hold)[1] - box(text)[3] >= 4, vao: box(allow)[0] - box(hold)[2] >= 6 || box(allow)[1] - box(hold)[3] >= 6,
      dentro: [text, hold, allow].every(x => { const b = box(x); return b[0] >= me[0] + 6 && b[2] <= me[2] - 6 && b[1] >= me[1] + 4 && b[3] <= me[3] - 4 }), alvos: [hold, allow].every(b => b.offsetHeight >= 40), cheias: [hold, allow].filter(b => !b.classList.contains('ghost')).length }
  })
  await card.waitFor(); await card.scrollIntoViewIfNeeded()
  const cold = await look()
  await shot(page, `aviso-${width}-${theme}-${lng}`)
  if (!values.capture) {
    ok(name + ': texto e ações separados, dentro do cartão', [cold.colado, cold.respiro, cold.vao, cold.dentro], [false, true, true, true])
    ok(name + ': alvos e uma ação principal só', [cold.alvos, cold.cheias], [true, 1])
    ok(name + ': o período aparece por extenso', /28\/12\/2026|12\/28\/2026|28\/12/.test(await card.innerText()) && !/2026-12-28/.test(await card.innerText()))
    ok(name + ': nada passa da largura', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await usage(page, phone)
    if (phone) { await page.locator('.mobile-topbar button').first().click(); await page.waitForTimeout(350) }
    await page.locator('.needs__open, .decision-shortcut').first().click()
    await card.waitFor(); await page.waitForTimeout(450)
    ok(name + ': igual antes e depois de visitar Uso', await look(), cold)
    // Foco visível, e a decisão continua sendo um gesto explícito.
    const allow = card.getByRole('button').last()
    await settled(page); await allow.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
    ok(name + ': o foco do teclado se vê', await allow.evaluate(e => document.activeElement === e && getComputedStyle(e).outlineStyle !== 'none' && parseFloat(getComputedStyle(e).outlineWidth) >= 2))
    await allow.evaluate(e => e.scrollIntoView({ block: 'center' })); await page.keyboard.press('Enter'); await page.waitForTimeout(120)
    ok(name + ': decide uma vez', posted('/api/usage/finance', p => p.id + ' ' + p.allow)(view), ['b2 true'])
  }
  await view.context.close()
}

const jobs = [...[1280, 390, 320].flatMap(w => ['dark-fun', 'light-fun'].map(t => part(`aviso ${w} ${t}`, () => late(w, t)))), ...['en', 'es'].map(l => part(`aviso 320 ${l}`, () => late(320, 'dark-fun', l)))]
await run(() => jobs)
