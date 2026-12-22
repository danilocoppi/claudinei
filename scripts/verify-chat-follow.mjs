// node scripts/verify-chat-follow.mjs (CHROMIUM_PATH opcional)
// ChatView real em build isolado. Nenhum acesso ao serviço ou ao histórico local.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web', import.meta.url))
const outDir = await mkdtemp(join(tmpdir(), 'claudinei-follow-'))
const fixture = String.raw`
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { flushSync } from 'react-dom'
  import './i18n'
  import './styles.css'
  import { useStore } from './store'
  import { ChatView } from './components/ChatView'
  import { WsContext } from './wsContext'

  window.fetch = async () => Response.json([])
  const start = Date.parse('2026-12-23T00:00:00')
  const event = (i) => {
    const kind = i % 2 ? 'assistant' : 'user'
    const text = (i % 2 ? 'Resultado **confirmado** pelos testes e pela revisão dos arquivos. ' : 'Revise o projeto. ')
      + i + (i % 4 === 1 ? '\n\nSegunda linha.\n\nMais detalhes para revisão.' : '')
    return { kind, ...(i < 2000 ? { pos: i * 100 } : {}), at: start + (i - 2018) * 60000,
      message: { role: kind, content: [{ type: 'text', text }] }, raw: {} }
  }
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', engines: ['claude'], color: '#fff', icon: 'A' }],
    sessions: { s1: { localId: 's1', projectId: 1, status: 'working', engineSessionId: 'c', engine: 'claude', updatedAt: 'x' } },
    activeLocalId: 's1', view: 'chat', historyLoadedFor: { s1: 'c' },
    engines: [{ id: 'claude', label: 'Claude', icon: 'claude', models: [''], efforts: ['auto'],
      permissions: ['default'], slashSource: 'protocol', slashCommands: [] }],
  })
  const events = Array.from({ length: 2000 }, (_, i) => event(i))
  useStore.getState().setHistoryTail('s1', { events, before: 0, atStart: true }, 'c')
  createRoot(document.getElementById('root')).render(
    <div style={{ height: '100vh', display: 'flex' }}>
      <WsContext.Provider value={{ send() {} }}><ChatView /></WsContext.Provider>
    </div>
  )
  let count = 2000
  window.burst = async () => {
    const samples = []
    for (let i = 0; i < 110; i++) {
      await new Promise(requestAnimationFrame)
      const start = performance.now()
      flushSync(() => useStore.getState().applyWsMessage({ type: 'session_event', localId: 's1', event: event(count++) }))
      void document.querySelector('.chat-scroll').scrollHeight
      if (i >= 10) samples.push(performance.now() - start)
    }
    return samples.sort((a, b) => a - b)[94]
  }
`

async function verify(browser, mobile) {
  const viewport = mobile ? { width: 393, height: 852 } : { width: 1152, height: 800 }
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path !== '/' && !/^\/assets\/[\w.-]+$/.test(path)) return route.abort()
    return route.fulfill({ path: join(outDir, path === '/' ? 'index.html' : path) })
  })
  await page.goto('http://localhost/')
  await page.waitForSelector('.chat-entry')
  const read = () => page.locator('.chat-scroll').evaluate(el => ({
    gap: el.scrollHeight - el.clientHeight - el.scrollTop, top: el.scrollTop,
    released: !!document.querySelector('.chat-tofoot'),
    last: [...el.querySelectorAll('.chat-entry')].at(-1)?.dataset.key,
  }))
  await page.waitForTimeout(500)
  const update = await page.evaluate(() => window.burst())
  await page.waitForTimeout(500)
  const result = await read()
  assert.ok(result.gap <= 80 && !result.released && result.last === 'l110', JSON.stringify(result))

  const done = page.evaluate(() => window.burst())
  await page.waitForTimeout(500)
  if (mobile) {
    const cdp = await page.context().newCDPSession(page)
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x: 150, y }] : [] })
    await touch('touchStart', 130)
    for (let i = 0; i < 9; i++) {
      await touch('touchMove', 160 + 65 * i)
      await page.waitForTimeout(22)
    }
    await page.waitForTimeout(150)
    await touch('touchEnd')
  } else {
    await page.mouse.move(550, 400)
    await page.mouse.wheel(0, -1250)
  }
  await page.waitForTimeout(250)
  const reading = await read()
  await done
  await page.waitForTimeout(350)
  const end = await read()
  assert.ok(reading.released && end.released && Math.abs(end.top - reading.top) <= 2, JSON.stringify({ reading, end }))
  await page.locator('.chat-tofoot').click()
  await page.waitForTimeout(500)
  const returned = await read()
  assert.ok(returned.gap <= 80 && !returned.released && returned.last === 'l220', JSON.stringify(returned))
  assert.deepEqual(errors, [])
  console.log({ viewport, updateP95ms: update.toFixed(2), gap: result.gap, drift: end.top - reading.top, returned: returned.gap })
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
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-gpu'] })
  for (const mobile of [false, true]) await verify(browser, mobile)
} finally {
  await browser?.close()
  await rm(outDir, { recursive: true, force: true })
}
