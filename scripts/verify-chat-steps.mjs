// node scripts/verify-chat-steps.mjs (CHROMIUM_PATH e WEBKIT_PATH opcionais)
// Build temporário do ChatView, sem rede e sem histórico externo.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web', import.meta.url))
const outDir = await mkdtemp(join(tmpdir(), 'claudinei-steps-'))
const fixture = String.raw`
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { useStore } from './store'
  import { ChatView } from './components/ChatView'
  import { connectWs } from './ws'
  import { WsContext } from './wsContext'
  import { buildChatRows } from './chat/rows'
  import { gotoMessage } from './chat/findRun'
  import { initLocale } from './i18n'
  import './styles.css'

  const live = new URLSearchParams(location.search).has('live')
  const review = new URLSearchParams(location.search).has('review')
  const turn = (pos, i) => {
    const role = i % 5 ? 'assistant' : 'user'
    const text = 'Mensagem ' + pos + ' · ' + 'detalhe '.repeat((i * 17) % 65)
    return { kind: role, pos, raw: {}, at: 1798000000000 + pos,
      message: { role, content: [{ type: 'text', text }] } }
  }
  const history = review ? Array.from({ length: 1500 }, (_, i) => turn(10000 + i, i)) : []
  window.fetch = async url => {
    const u = new URL(url, location.origin)
    if (u.pathname.endsWith('/history/window')) return Response.json({
      status: 'ok', generation: 'g', engineSessionId: 'c', direct: true, unit: 'byte',
      previous: null, next: 1, events: [turn(0, 0)] })
    if (u.pathname.endsWith('/search')) {
      const q = u.searchParams.get('q')
      const pos = Number(q.split(' ')[1])
      return Response.json({ hits: [{ pos, snippet: q, field: 'text' }], before: 0, atStart: true })
    }
    if (u.pathname.endsWith('/history')) return Response.json({
      events: history, before: review ? 10000 : 0, atStart: !review })
    return Response.json([])
  }
  const s = { localId: 's', projectId: 1, status: 'working', engineSessionId: 'c', engine: 'claude', updatedAt: 'x' }
  const items = Array.from({ length: 10000 }, (_, i) => {
    const at = 1798000000000 + i * 1000
    const k = i < 9498 ? i % 6 : i === 9498 ? 0 : i === 9999 ? 5 : 1 + i % 4
    const key = 'p' + i
    if (k === 0) return { kind: 'user_text', text: 'Pedido ' + i, key, at }
    if (k === 2 || k === 3) return { kind: 'tool_call', id: key, name: 'Read', input: {}, result: 'ok', key, at }
    if (k === 4) return { kind: 'thinking', text: 'Análise ' + i, key, at }
    return { kind: 'assistant_text', text: 'Resposta ' + i, key, at }
  })
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', engines: ['claude'], color: '#fff', icon: 'A' }],
    sessions: { s }, chat: { s: live ? [] : items }, activeLocalId: 's', view: 'chat', historyLoadedFor: { s: 'c' },
    engines: [{ id: 'claude', label: 'Claude', icon: 'claude', models: [''], efforts: ['auto'],
      permissions: ['default'], slashSource: 'protocol', slashCommands: [] }],
  })
  if (review) {
    useStore.getState().setHistoryTail('s', { events: history, before: 10000, atStart: false }, 'c')
    window.prepend = () => useStore.getState().prependHistory('s', {
      events: Array.from({ length: 200 }, (_, i) => turn(9800 + i, i)), before: 9800, atStart: false,
    }, 10000)
    window.visit = () => gotoMessage('s', 0)
  }
  if (live) {
    connectWs(msg => {
      if (msg.type === 'session_event' && !msg.event.raw.parent_tool_use_id)
        history.push({ ...msg.event, pos: review ? 10000 + history.length : history.length * 10 })
      useStore.getState().applyWsMessage(msg)
    })
    window.liveItems = () => useStore.getState().chat.s
  }
  const theme = new URLSearchParams(location.search).get('theme')
  useStore.getState().applyAppearance({ ...useStore.getState().appearance, theme })
  window.short = n => useStore.setState({ sessions: { s }, chat: { s: [items[0], ...items.slice(-n)] } })
  window.statusOf = status => useStore.setState({ sessions: { s: { ...s, status } } })
  window.option = collapseSteps => useStore.getState().applyAppearance({ ...useStore.getState().appearance, collapseSteps })
  window.jump = () => gotoMessage('s', 9700)
  window.measure = () => {
    const sample = []
    const idle = { ...s, status: 'idle' }
    for (let i = 0; i < 35; i++) {
      const start = performance.now()
      const rows = buildChatRows(items, idle, undefined, true)
      if (rows.length !== 4752) throw Error('linhas: ' + rows.length)
      if (i >= 5) sample.push(performance.now() - start)
    }
    return sample.sort((a,b) => a-b)
  }
  await initLocale('pt-BR')
  createRoot(document.getElementById('root')).render(
    <div style={{ height: '100vh', display: 'flex' }}>
      <WsContext.Provider value={{ send() {} }}><ChatView /></WsContext.Provider>
    </div>
  )
`

async function openPage(browser, width) {
  const mobile = width <= 390
  const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: mobile, hasTouch: mobile })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path !== '/' && !/^\/assets\/[\w.-]+$/.test(path)) return route.abort()
    return route.fulfill({ path: join(outDir, path === '/' ? 'index.html' : path) })
  })
  return { page, errors }
}

async function verify(browser, width, theme) {
  const mobile = width <= 390
  const { page, errors } = await openPage(browser, width)
  await page.goto('http://localhost/?theme=' + theme)
  const chat = page.getByTestId('chat-scroll')
  const header = chat.locator('[data-key="s:p9499"] button')
  const last = chat.locator('[data-key="p9999"]')
  const settle = () => page.waitForTimeout(420)
  const position = () => chat.evaluate(el => {
    const r = el.getBoundingClientRect()
    const first = [...el.querySelectorAll('.chat-entry')].find(e => e.getBoundingClientRect().bottom > r.top)
    return { key: first?.dataset.key, offset: first?.getBoundingClientRect().top - r.top,
      last: el.querySelector('[data-key="p9999"]')?.getBoundingClientRect().top,
      gap: el.scrollHeight - el.scrollTop - el.clientHeight }
  })
  // A última linha pode estar só na margem de pré-renderização.
  // Antes de simular o fim, verificar a posição de leitura de fato.
  const atFoot = async () => {
    await settle()
    // A primeira estimativa de altura pode mudar quando o WebKit mede
    // as linhas. Posicionar a lista antes do cenário, nunca após fechar.
    for (let i = 0; i < 4 && (await position()).gap >= 2; i++) {
      await chat.evaluate(el => { el.scrollTop = el.scrollHeight })
      await settle()
    }
    await last.waitFor()
    assert.ok((await position()).gap < 2)
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme)
  }
  await atFoot()
  const before = await position()
  await page.evaluate(() => window.statusOf('idle'))
  await settle()
  const after = await position()
  console.log(width, theme, 'fim', before, after)
  assert.ok(Math.abs(after.last - before.last) < 2)
  await header.waitFor()
  assert.match(await header.innerText(), /500 passos/)
  assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth))
  const opens = []
  for (let i = 0; i < (mobile ? 5 : 10); i++) {
    await header.focus()
    const time = await header.evaluate(button => {
      const start = performance.now()
      button.click()
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start))))
    })
    opens.push(time)
    await page.waitForTimeout(180)
    assert.equal(await header.getAttribute('aria-expanded'), 'true')
    assert.ok(await header.evaluate(el => el === document.activeElement))
    assert.ok(await chat.locator('.chat-entry').count() < 100)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(180)
    assert.equal(await header.getAttribute('aria-expanded'), 'false')
    assert.ok(await header.evaluate(el => el === document.activeElement))
  }
  console.log('abrir', JSON.stringify(opens))
  if (!mobile) console.log('montar', JSON.stringify(await page.evaluate(() => window.measure())))
  await page.evaluate(() => window.jump())
  await settle()
  const target = chat.locator('[data-key="p9700"]')
  await target.waitFor()
  assert.ok(await target.evaluate(el => {
    const r = el.getBoundingClientRect(), c = el.closest('.chat-scroll').getBoundingClientRect()
    return r.top >= c.top && r.bottom <= c.bottom
  }))
  await page.reload()
  await atFoot()
  await chat.evaluate(el => { el.dispatchEvent(new WheelEvent('wheel')); el.scrollTop -= 3500 })
  await settle()
  const middle = await position()
  await page.evaluate(() => window.statusOf('idle'))
  await settle()
  const held = await position()
  console.log('meio', middle, held)
  assert.equal(middle.key, held.key)
  assert.ok(Math.abs(middle.offset - held.offset) < 2)
  await page.getByTestId('chat-tofoot').click()
  await settle()
  console.log('volta', await position())
  await header.waitFor()
  assert.ok((await position()).gap < 2)
  await chat.evaluate(el => { el.dispatchEvent(new WheelEvent('wheel')); el.scrollTop -= 3500 })
  await settle()
  // Comparar uma mensagem presente nos dois modos. A rolagem fixa pode
  // terminar num cabeçalho, que deixa de existir ao desligar a preferência.
  await chat.evaluate(el => {
    const top = el.getBoundingClientRect().top
    const entry = [...el.querySelectorAll('.chat-entry[data-key^="p"]')].find(e =>
      e.getBoundingClientRect().bottom > top + 20 && e.getBoundingClientRect().height > 20)
    el.scrollTop += entry.getBoundingClientRect().top - top + 10
  })
  await settle()
  const anchor = await position()
  assert.match(anchor.key, /^p/)
  await page.evaluate(() => window.option(false))
  await settle()
  const off = await position()
  await page.evaluate(() => window.option(true))
  await settle()
  const on = await position()
  console.log('preferência', anchor, off, on)
  for (const pos of [off, on]) {
    assert.equal(pos.key, anchor.key)
    assert.ok(Math.abs(pos.offset - anchor.offset) < 2)
  }
  for (const n of [501, 4]) {
    await page.evaluate(n => window.short(n), n)
    await atFoot()
    const prior = await position()
    await page.evaluate(() => window.statusOf('idle'))
    await settle()
    const folded = await position()
    console.log('curta', n, prior, folded)
    assert.ok(Math.abs(folded.last - prior.last) < 2)
    if (n === 4) {
      const selected = await chat.evaluate(el => {
        const selection = getSelection()
        selection.setBaseAndExtent(el.querySelector('[data-key="p0"] [data-msg-text]'), 0,
          el.querySelector('[data-key="p9999"] [data-msg-text]'), 1)
        const text = selection.toString()
        selection.removeAllRanges()
        return text
      })
      assert.match(selected, /Pedido 0/)
      assert.match(selected, /Resposta 9999/)
      assert.doesNotMatch(selected, /passos/)
    }
  }
  assert.deepEqual(errors, [])
  await page.close()
}
// O cliente WebSocket e o redutor são os da aplicação. A releitura ao
// terminar confirma as chaves provisórias pelo histórico dos mesmos eventos.
async function verifyLive(browser, delay, mode = 'fim') {
  const { page, errors } = await openPage(browser, 1152)
  let wire
  await page.routeWebSocket('**/ws', ws => { wire = ws })
  await page.goto('http://localhost/?live&theme=dark-fun')
  const chat = page.getByTestId('chat-scroll')
  await chat.waitFor()
  const send = msg => wire.send(JSON.stringify({ localId: 's', ...msg }))
  const status = (status, extra) => send({ type: 'session_status', status, engineSessionId: 'c', ...extra })
  const block = (role, content) => send({ type: 'session_event', event: {
    kind: role, at: Date.now(), raw: {}, message: { role, content: [content] },
  } })
  const text = (role, text) => block(role, { type: 'text', text })
  const pause = () => page.waitForTimeout(delay)
  text('user', 'Revisar mudanças')
  for (let i = 1; i <= 10; i++) {
    await pause()
    text('assistant', 'Conferindo arquivo ' + i)
    await pause()
    block('assistant', { type: 'tool_use', id: 't' + i, name: 'Read', input: { file_path: i + '.ts' } })
    await pause()
    block('user', { type: 'tool_result', tool_use_id: 't' + i, content: 'ok' })
  }
  const final = chat.getByText('Resposta completa', { exact: true })
  const folded = chat.getByRole('button', { name: /20 passos/ })
  text('assistant', 'Resposta completa')
  await final.waitFor()
  await page.waitForTimeout(500)
  const y = () => final.evaluate(e => e.getBoundingClientRect().top)
  const before = await y()
  const gap = () => chat.evaluate(e => e.scrollHeight - e.clientHeight - e.scrollTop)
  const initial = await gap()
  assert.ok(initial < 2, 'fim antes de fechar: ' + initial)
  assert.equal(await folded.count(), 0)
  assert.equal(await page.evaluate(() => window.liveItems().filter(i => i.result === 'ok').length), 10)
  if (mode === 'seleção') await final.evaluate(e => getSelection().selectAllChildren(e))
  if (mode === 'roda') {
    await chat.hover()
    await page.mouse.wheel(0, -720)
    await page.waitForTimeout(300)
    assert.ok(await gap() > 600)
  }
  const ended = new Date().toISOString().slice(0, 19).replace('T', ' ')
  let start = performance.now()
  status('idle', { turnEndedAt: ended })
  if (mode !== 'fim') {
    await page.waitForTimeout(350)
    assert.equal(await folded.count(), 0)
    if (mode === 'seleção') {
      assert.ok(await page.evaluate(() => !!getSelection().toString()))
      await page.evaluate(() => getSelection().removeAllRanges())
    } else {
      for (let i = 0; i < 12; i++) {
        await page.mouse.wheel(0, 60)
        await page.waitForTimeout(90)
      }
    }
    start = performance.now()
  }
  await folded.waitFor({ timeout: 1000 })
  const elapsed = performance.now() - start
  await page.waitForTimeout(300)
  assert.ok(await page.evaluate(() => window.liveItems().every(it => it.key.startsWith('p'))))
  const delta = Math.abs(await y() - before)
  console.log('fluxo', delay, mode, 'ms', Math.round(elapsed), 'deslocamento', delta)
  assert.ok(delta <= 1)
  if (mode === 'fim') {
    assert.ok(elapsed <= 1000)
    // Acordar, iniciar o trabalho e compactar não podem reabrir a dobra
    // nem transitoriamente, inclusive enquanto muda a chave da linha.
    await page.evaluate(() => {
      window.framesSeen = 0
      window.opened = 0
      function check() {
        window.framesSeen++
        if (!document.querySelector('.step-header [aria-expanded="false"]')) window.opened++
        requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    })
    status('starting')
    await page.waitForTimeout(250)
    status('working')
    await page.waitForTimeout(250)
    text('user', '<command-name>/compact</command-name>')
    status('working', { compactingSince: Date.now() })
    await page.waitForTimeout(500)
    const counts = await page.evaluate(() => [window.framesSeen, window.opened])
    console.log('quadros / reaberturas', counts)
    assert.ok(counts[0] >= 3)
    assert.equal(counts[1], 0)
  }
  assert.deepEqual(errors, [])
  await page.close()
}

async function verifyReview(browser) {
  const { page, errors } = await openPage(browser, 1152)
  let wire
  await page.routeWebSocket('**/ws', ws => { wire = ws })
  await page.goto('http://localhost/?live&review&theme=dark-fun')
  const chat = page.getByTestId('chat-scroll')
  await chat.waitFor()
  const settle = () => page.waitForTimeout(420)
  const position = () => chat.evaluate(el => {
    const top = el.getBoundingClientRect().top
    const first = [...el.querySelectorAll('.chat-entry')].find(e => e.getBoundingClientRect().bottom > top)
    return { key: first.dataset.key, offset: first.getBoundingClientRect().top - top }
  })
  const check = async (name, before) => {
    await settle()
    const after = await position()
    console.log(name, before, after)
    assert.equal(after.key, before.key)
    assert.ok(Math.abs(after.offset - before.offset) <= 1)
  }
  await settle()
  const send = msg => wire.send(JSON.stringify({ localId: 's', ...msg }))
  async function block(content, raw = {}, role = 'assistant') {
    send({ type: 'session_event', event: { kind: role, at: Date.now(), raw, message: { role, content: [content] } } })
    await page.waitForTimeout(40)
  }
  await block({ type: 'text', text: 'Revisar' }, {}, 'user')
  await block({ type: 'tool_use', name: 'Agent', id: 'a', input: {} })
  for (let i = 0; i < 3; i++) {
    await block({ type: 'tool_use', name: 'Read', id: 'c' + i, input: {} }, { parent_tool_use_id: 'a' })
    await block({ type: 'tool_result', tool_use_id: 'c' + i, content: 'ok' }, { parent_tool_use_id: 'a' }, 'user')
  }
  await block({ type: 'tool_result', tool_use_id: 'a', content: 'ok' }, {}, 'user')
  await block({ type: 'text', text: 'Etapa' })
  await block({ type: 'text', text: 'Fim' })
  await settle()
  assert.equal(await page.evaluate(() => window.liveItems().filter(it => it.fromSubagent).length), 3)
  await chat.hover()
  await page.mouse.wheel(0, -4600)
  await settle()
  const before = await position()
  assert.match(before.key, /^(s:)?p/)
  send({ type: 'session_status', status: 'idle', engineSessionId: 'c' })
  await page.waitForFunction(() => window.liveItems().at(-1).key.startsWith('p'))
  assert.equal(await page.evaluate(() => window.liveItems().filter(it => it.fromSubagent).length), 0)
  await check('filho', before)
  const saved = await position()
  await page.evaluate(() => window.visit())
  const back = page.locator('.visit-return')
  await back.waitFor()
  await page.evaluate(() => window.prepend())
  await page.waitForFunction(() => window.liveItems()[0].key === 'p9800')
  await settle()
  await back.click()
  await check('visita', saved)
  await page.keyboard.press('Control+f')
  const input = page.locator('.find-bar input').first()
  for (const enabled of [true, false]) {
    await page.evaluate(value => window.option(value), enabled)
    await settle()
    for (let i = 0; i < 24; i++) {
      const pos = 10001 + 5 * ((i * 137 + 29) % 295)
      await input.fill('Mensagem ' + pos)
      await input.press('Enter')
      await page.waitForTimeout(350)
      const visible = await chat.evaluate((el, pos) => {
        const r = el.querySelector('.chat-hit[data-message-key="p' + pos + '"]')?.getBoundingClientRect()
        const view = el.getBoundingClientRect()
        return !!r && r.top >= view.top - 1 && r.bottom <= view.bottom + 1
      }, pos)
      assert.ok(visible, 'busca fora da tela ' + pos + ' opção ' + enabled)
    }
    console.log('buscas', enabled, '24/24')
  }
  assert.deepEqual(errors, [])
  await page.close()
}

try {
  await build({
    root, logLevel: 'error', build: { outDir, emptyOutDir: true },
    plugins: [{ name: 'chat-fixture', enforce: 'pre', load(id) {
      if (id === join(root, 'src/main.tsx').replaceAll('\\', '/')) return fixture
    } }],
  })
  const engines = process.env.WEBKIT_ONLY ? [webkit] : process.env.WEBKIT_PATH ? [chromium, webkit] : [chromium]
  for (const engine of engines) {
    const browser = await engine.launch(engine === chromium
      ? { executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', args: ['--disable-gpu'] }
      : { executablePath: process.env.WEBKIT_PATH })
    try {
      console.log(engine.name(), browser.version())
      if (engine === chromium && !process.env.STATIC_ONLY) {
        await verifyReview(browser)
        if (process.env.REVIEW_ONLY) continue
        for (const mode of ['seleção', 'roda']) await verifyLive(browser, 40, mode)
        for (const delay of [40, 300, 1200]) await verifyLive(browser, delay)
      }
      if (!process.env.LIVE_ONLY) for (const width of [390, 320, 1152]) for (const theme of ['dark-fun', 'light-fun']) await verify(browser, width, theme)
    } finally { await browser.close() }
  }
} finally { await rm(outDir, { recursive: true, force: true }) }
