// node scripts/verify-history-visit.mjs (CHROMIUM_PATH opcional)
// ChatView real em build isolado. Nenhum acesso ao serviço ou ao histórico local.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web', import.meta.url))
const outDir = await mkdtemp(join(tmpdir(), 'claudinei-visit-'))
const fixture = String.raw`
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { gotoMessage } from './chat/findRun'
  import { useVisit } from './chat/historyVisit'
  import { initLocale } from './i18n'
  import './styles.css'
  import { useStore } from './store'
  import { ChatView } from './components/ChatView'
  import { WsContext } from './wsContext'

  let requests = 0, bytes = 0
  window.fetch = async url => {
    const u = new URL(url, location.href)
    if (u.pathname.endsWith('/search')) return Response.json({
      generation: 'g', engineSessionId: 'c', unit: 'byte', direct: true, atStart: true, before: 0,
      hits: [45000, 44800].map(pos => ({ pos, field: 'text', snippet: 'Revise', eventIndex: 0, blockIndex: 0 })),
    })
    if (!u.pathname.includes('/history')) return Response.json([])
    if (!u.pathname.endsWith('/window')) throw new Error('página sequencial inesperada')
    const pos = Number(u.searchParams.get('pos'))
    const direction = u.searchParams.get('direction')
    const first = direction === 'after' ? pos / 100 : pos / 100 - 100
    const length = direction ? 100 : 201
    const body = JSON.stringify({ status: 'ok', direct: true, engineSessionId: 'c', generation: 'g', unit: 'byte',
      target: direction ? undefined : { kind: 'stored', localId: 's1', engine: 'claude', engineSessionId: 'c', generation: 'g',
        pos, unit: 'byte', field: 'text', eventIndex: 0, blockIndex: 0 },
      previous: first * 100 || null, next: (first + length) * 100,
      events: Array.from({length}, (_, n) => event(first + n)) })
    requests++
    bytes += new TextEncoder().encode(body).length
    return new Response(body, { headers: { 'Content-Type': 'application/json' } })
  }
  const start = Date.parse('2026-12-23T00:00:00')
  const event = (i) => {
    const kind = i % 2 ? 'assistant' : 'user'
    const text = (i % 2 ? 'Resultado **confirmado** pelos testes e pela revisão dos arquivos. ' : 'Revise o projeto. ')
      + i + (i % 4 === 1 ? '\n\nSegunda linha.\n\nMais detalhes para revisão.' : '')
    return { kind, pos: i * 100, at: start + (i - 2018) * 60000,
      message: { role: kind, content: [{ type: 'text', text }] }, raw: {} }
  }
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', engines: ['claude'], color: '#fff', icon: 'A' }],
    sessions: { s1: { localId: 's1', projectId: 1, status: 'working', engineSessionId: 'c', engine: 'claude', updatedAt: 'x' } },
    activeLocalId: 's1', view: 'chat', historyLoadedFor: { s1: 'c' },
    engines: [{ id: 'claude', label: 'Claude', icon: 'claude', models: [''], efforts: ['auto'],
      permissions: ['default'], slashSource: 'protocol', slashCommands: [] }],
  })
  const events = Array.from({ length: 100 }, (_, i) => event(10100 + i))
  useStore.getState().setHistoryTail('s1', { events, before: 1010000, atStart: false }, 'c')
  void initLocale('pt-BR').then(() => createRoot(document.getElementById('root')).render(
    <div style={{ height: '100vh', display: 'flex' }}>
      <WsContext.Provider value={{ send() {} }}><ChatView /></WsContext.Provider>
    </div>
  ))
  window.panels = (show, permission = false) => {
    const session = useStore.getState().sessions.s1
    useStore.setState({ sessions: { s1: { ...session, status: show ? 'needs_attention' : 'working',
      pendingQuestion: show ? { toolUseId: 'q1', questions: [{ question: 'Quais cores você prefere?', header: 'Cor',
        multiSelect: true, options: ['Azul', 'Verde', 'Laranja', 'Roxo'].map(label => ({ label, description: 'Cor disponível para este projeto' })) }] } : undefined,
      pendingPermissions: permission ? [{ requestId: 'r1', toolUseId: 'p1', toolName: 'Bash',
        input: { command: 'echo teste' }, rules: [{ toolName: 'Bash' }], createdAt: Date.now(), expiresAt: Date.now() + 60000 }] : undefined,
    } } })
  }
  window.mark = pos => useStore.getState().setMarks(1, 'claude', [{ id: 1, projectId: 1, engine: 'claude',
    engineSessionId: 'c', pos, quote: 'Revise', prefix: '', suffix: ' o projeto. 150',
    origin: 'message', state: 'open', everOpen: true, createdAt: '2026-12-21', doneAt: null }])
  const cursor = useStore.getState().historyCursor.s1
  window.stats = () => {
    const visit = useVisit.getState().visit
    return { requests, bytes, live: useStore.getState().chat.s1.length, cursor: useStore.getState().historyCursor.s1 === cursor,
      retained: visit ? [...visit.pages, ...visit.cache].reduce((sum, p) => sum + p.events.length, 0) : 0 }
  }
  window.jump = n => {
    const pos = 100 * (150 + 301 * n)
    const start = performance.now()
    gotoMessage('s1', pos)
    return new Promise((resolve, reject) => {
      function tick() {
        const el = document.activeElement
        const view = document.querySelector('.history-visit .chat-scroll')
        if (view && el?.dataset.messageKey === 'p' + pos && view.contains(el)) {
          const r = el.getBoundingClientRect(), v = view.getBoundingClientRect()
          if (r.bottom > v.top && r.top < v.bottom) return resolve(performance.now() - start)
        }
        if (performance.now() - start > 3000) {
          return reject(new Error(JSON.stringify({ pos, top: view?.scrollTop, focus: el?.dataset.messageKey, ...window.stats() })))
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }
  window.arrive = () => {
    const {pos, ...incoming} = event(10201)
    useStore.getState().applyWsMessage({ type: 'session_event', localId: 's1', event: incoming })
  }
`

async function verify(browser, mobile) {
  const viewport = mobile ? { width: 390, height: 852 } : { width: 1152, height: 800 }
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', e => { console.error(e); errors.push(e.message) })
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path !== '/' && !/^\/assets\/[\w.-]+$/.test(path)) return route.abort()
    return route.fulfill({ path: join(outDir, path === '/' ? 'index.html' : path) })
  })
  await page.goto('http://localhost/')
  await page.waitForSelector('.chat-entry')
  const cdp = await page.context().newCDPSession(page)
  const metrics = async () => {
    await cdp.send('HeapProfiler.collectGarbage')
    return +((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576).toFixed(2)
  }
  const chat = page.getByTestId('chat-scroll')
  const field = page.locator('.chat-compose__area')
  await field.fill('rascunho de teste')
  await page.waitForTimeout(400)
  await chat.evaluate(el => { el.dispatchEvent(new WheelEvent('wheel')); el.scrollTop -= 1400 })
  await page.waitForTimeout(350)
  const firstVisible = () => chat.evaluate(el => {
    const box = el.getBoundingClientRect()
    if (!box.height) return
    return [...el.querySelectorAll('.chat-entry')].find(row => {
      const r = row.getBoundingClientRect()
      return r.bottom > box.top && r.top < box.bottom
    })?.dataset.key
  })
  const top = await chat.evaluate(el => el.scrollTop)
  const times = [], heapMiB = []
  const cycles = mobile ? 2 : 20
  for (let n = 0; n < cycles; n++) {
    times.push(await page.evaluate(n => window.jump(n), n))
    const visit = page.getByTestId('visit-scroll')
    const stats = await page.evaluate(() => window.stats())
    assert.equal(stats.retained, 201)
    assert.equal(stats.requests, n + 1)
    assert.ok(stats.cursor)
    if (!n) {
      await page.waitForTimeout(250)
      const reading = await visit.evaluate(el => el.scrollTop)
      assert.ok(await visit.evaluate(el => {
        const r = document.activeElement.getBoundingClientRect(), v = el.getBoundingClientRect()
        return el.contains(document.activeElement) && r.bottom > v.top && r.top < v.bottom
      }), 'o alvo saiu da tela após a medição')
      await page.evaluate(() => window.arrive())
      await page.locator('.visit-return').filter({hasText:'1 nova'}).waitFor()
      await page.waitForTimeout(200)
      assert.ok(Math.abs(await visit.evaluate(el => el.scrollTop) - reading) < 2, 'a visita se moveu')
    }
    await page.locator('.visit-return').click()
    await page.waitForFunction(() => !document.querySelector('.history-visit'))
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const back = await page.evaluate(() => window.stats())
    assert.ok(back.cursor && back.live === 101 && back.retained === 0, JSON.stringify(back))
    assert.equal(await field.inputValue(), 'rascunho de teste')
    const current = await chat.evaluate(el => el.scrollTop)
    assert.ok(Math.abs(top - current) <= 2, JSON.stringify({ top, current, n }))
    if ((n + 1) % 5 === 0 || mobile) heapMiB.push(await metrics())
  }
  times.sort((a,b) => a-b)
  const percentile = p => +times[Math.ceil(p * cycles) - 1].toFixed(2)
  console.log({ viewport, cycles, ...await page.evaluate(() => window.stats()), p50: percentile(.5), p95: percentile(.95), heapMiB })
  // Fora da medição: painéis ao vivo, seleção no trecho, cursores e busca.
  const checkPanels = async () => {
    const first = await firstVisible()
    assert.ok(first)
    await page.evaluate(() => window.jump(0))
    await page.evaluate(() => { window.panels(true); window.mark(15000) })
    await page.waitForFunction(() => {
      const ranges = CSS.highlights.get('op-mark-open')
      return ranges?.size === 1 && document.querySelector('.history-visit').contains([...ranges][0].startContainer)
    })
    const reachable = async (selector) => {
      const el = page.locator(selector)
      // Um pedido só responde com o título e parte do conteúdo à vista: o cartão vem ao alto,
      // como faz o índice, e as ações dele ficam presas embaixo.
      if (await el.evaluate(node => { const card = node.closest('[data-dock]'); card?.scrollIntoView({ block: 'start' }); return !!card }))
        await page.waitForFunction(s => document.querySelector(s).closest('[data-dock]').hasAttribute('data-ready'), selector)
      else await el.scrollIntoViewIfNeeded()
      assert.ok(await el.evaluate(node => {
        const r = node.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }), selector + ' inacessível em ' + page.viewportSize().width)
    }
    // A área dos cartões ignora cliques por 400 ms depois que um cartão entra ou sai.
    await page.locator('.chat-dock__list:not([data-settling])').waitFor()
    await reachable('.visit-return')
    await reachable('.chat-compose__area')
    await reachable('.qpanel .qpanel__actions button:last-child')
    await page.getByLabel(/Azul/).check()
    await page.getByLabel(/Outra resposta/).check()
    await page.locator('.qpanel__free').fill('Violeta')
    await page.locator('.visit-return').click()
    await page.waitForTimeout(250)
    // Fora da visita vale o tamanho original do painel. Em 320 × 700
    // ele pode usar a coluna toda. Confira a âncora ao ganhar espaço.
    assert.equal(await page.locator('.qpanel').evaluate(el => getComputedStyle(el).maxHeight), 'none')
    const size = page.viewportSize()
    if (size.width === 320 && !await chat.evaluate(el => el.clientHeight)) {
      await page.setViewportSize({ ...size, height: 920 })
      await page.waitForTimeout(250)
    }
    assert.equal(await firstVisible(), first, 'a primeira mensagem mudou com o painel aberto')
    await page.evaluate(() => window.jump(0))
    assert.ok(await page.getByLabel(/Azul/).isChecked())
    assert.equal(await page.locator('.qpanel__free').inputValue(), 'Violeta')
    await page.setViewportSize(size)
    await page.evaluate(() => window.panels(true, true))
    await page.waitForSelector('.pcard')
    await page.locator('.chat-dock__list:not([data-settling])').waitFor()
    await page.waitForTimeout(200)
    await reachable('.visit-return')
    await reachable('.chat-compose__area')
    await reachable('.qpanel .qpanel__actions button:last-child')
    await reachable('.pcard .qpanel__actions button:last-child')
    await page.locator('.pcard .qpanel__actions button:last-child').click()
    await page.locator('.qpanel .qpanel__actions button:last-child').click()
    assert.equal(await page.locator('.visit-return').count(), 1)
    await page.evaluate(() => window.panels(false))
    await page.locator('.qpanel').waitFor({ state: 'detached' })
    await page.locator('.visit-return').click()
    assert.equal(await field.inputValue(), 'rascunho de teste')
    console.log('Painéis, marca e posição de leitura OK', page.viewportSize().width)
  }
  // Inclusive quem estava no fim deve reencontrar a primeira mensagem
  // depois que o painel encolher a lista.
  await chat.evaluate(el => { el.scrollTop = el.scrollHeight })
  await page.waitForTimeout(300)
  await checkPanels()
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 700 })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light-fun' })
    await page.waitForTimeout(350)
    await checkPanels()
  }
  const beforeSearch = await page.evaluate(() => window.stats().requests)
  await field.focus()
  await page.keyboard.press('Control+f')
  await page.locator('.find-bar__input').fill('Revise')
  const focus = pos => page.waitForFunction(pos => document.activeElement?.dataset.messageKey === 'p' + pos, pos)
  await page.keyboard.press('Enter')
  await focus(45000)
  assert.match(await page.locator('.visit-banner [role=status]').textContent(), / · .+dezembro/)
  assert.ok(await page.locator('.visit-banner').evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
  await page.keyboard.press('Enter')
  await focus(44800)
  await page.keyboard.press('Shift+Enter')
  await focus(45000)
  assert.equal(await page.evaluate(() => window.stats().requests), beforeSearch + 1)
  await page.keyboard.press('Escape')
  await page.locator('.find-bar').waitFor({ state: 'detached' })
  const scroll = page.getByTestId('visit-scroll')
  await scroll.evaluate(el => { el.scrollTop = 0 })
  await page.getByText('Trazer anteriores', { exact: true }).click()
  await focus(34900)
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight })
  await page.getByText('Trazer seguintes', { exact: true }).click()
  await focus(55100)
  await page.locator('.visit-target [data-msg-text]').evaluate(el => {
    const range = document.createRange()
    range.selectNodeContents(el.querySelector('p') ?? el)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  if (mobile) await page.getByRole('toolbar').getByText('Citar', { exact: true }).click()
  else {
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Citar e responder' }).click()
  }
  await page.waitForFunction(() => document.querySelector('.chat-compose__area').value.includes('> Resultado'))
  assert.equal(await page.locator('.visit-return').count(), 1)
  await page.keyboard.press('Escape')
  await scroll.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.stats().retained), 0)
  assert.deepEqual(errors, [])
  await page.close()
}

let browser
try {
  await build({
    root, logLevel: 'error', build: { outDir, emptyOutDir: true },
    plugins: [{ name: 'chat-fixture', enforce: 'pre', load(id) {
      if (id === join(root, 'src/main.tsx').replaceAll('\\', '/')) return fixture
    } }],
  })
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', args: ['--disable-gpu'] })
  for (const mobile of [false, true]) await verify(browser, mobile)
} finally {
  await browser?.close()
  await rm(outDir, { recursive: true, force: true })
}
