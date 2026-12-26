// Run against a local production build. No connection to a running Claudinei.
import { chromium, webkit } from 'playwright-core'
import { resolve, sep } from 'node:path'
import { access } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { syntheticFixtures } from './profile-fixtures.mjs'

const assets = resolve(process.argv[2] || 'web/dist')
const fixture = syntheticFixtures(200)
fixture['/api/prefs'].appearance = { theme: 'dark-fun', mascot: 'shapes' }
const isWebkit = !!process.env.WEBKIT_PATH
const browser = isWebkit
  ? await webkit.launch({ executablePath: process.env.WEBKIT_PATH })
  : await chromium.launch({ channel: 'chrome', args: ['--disable-gpu', '--disable-software-rasterizer'] })
const errors = []
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    serviceWorkers: 'block',
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.text().includes('canvas unavailable')) errors.push(m.text())
  })
  await page.route('**/*', async (route) => {
    const { pathname: path } = new URL(route.request().url())
    if (path.startsWith('/api/'))
      return route.fulfill({
        json: fixture[path] ?? (path === '/api/local-apps/terminals' ? { options: [], chosen: null } : []),
      })
    const file = resolve(assets, path === '/' ? 'index.html' : '.' + path)
    if (file.startsWith(assets + sep)) {
      try {
        await access(file)
        return route.fulfill({ path: file })
      } catch {}
    }
    return route.fulfill({ status: 404, body: '' })
  })
  await page.routeWebSocket('**/*', (ws) =>
    ws.send(JSON.stringify({ type: 'sessions_snapshot', sessions: fixture['/api/sessions'] })),
  )
  await page.addInitScript(() => {
    window.framesDrawn = 0
    window.measures = 0
    const clear = CanvasRenderingContext2D.prototype.clearRect
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.classList.contains('sidebar-faces')) window.framesDrawn++
      return clear.apply(this, args)
    }
    const rect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      if (this.hasAttribute('data-canvas-face')) window.measures++
      return rect.call(this)
    }
    localStorage.setItem('claudinei:collapsedCards', JSON.stringify(Array.from({ length: 200 }, (_, i) => i + 1)))
  })
  page.setDefaultTimeout(6000)
  await page.goto('http://profile.invalid/')
  const canvas = page.locator('.sidebar-faces')
  const wait = (ms) => page.waitForTimeout(ms)
  const draws = () => page.evaluate(() => window.framesDrawn)
  const check = async () => {
    await wait(200)
    const status = await page.evaluate(() => {
      const canvas = document.querySelector('.sidebar-faces')
      const ctx = canvas.getContext('2d'),
        box = canvas.getBoundingClientRect()
      const ratio = canvas.width / box.width
      const slots = [...document.querySelectorAll('[data-canvas-face]')]
      const visible = slots
        .map((n) => n.getBoundingClientRect())
        .filter((b) => b.top > box.top && b.bottom < box.bottom)
      const missing = visible.filter((b) => {
        const x = (b.left + b.width / 2 - box.left) * ratio,
          y = (b.top + b.height * 0.33 - box.top) * ratio
        const pixels = ctx.getImageData(x - 3, y - 3, 6, 6).data
        return !pixels.some((v, i) => i % 4 === 3 && v > 60)
      })
      return { visible: visible.length, missing: missing.length, slots: slots.length, ratio }
    })
    assert(status.visible > 0 && !status.missing && status.ratio === 2, JSON.stringify(status))
    return status
  }
  await page.waitForSelector('canvas.sidebar-faces:visible')
  await page.waitForTimeout(1500)
  const homeStart = await draws()
  await wait(1500)
  const dashboardFps = ((await draws()) - homeStart) / 1.5
  console.log('Dashboard FPS', dashboardFps)
  assert(dashboardFps >= 16 && dashboardFps < 25)
  await page.locator('.term-card').first().click()
  await page.mouse.move(950, 400)
  await page.waitForSelector('.chat-scroll .markdown')
  await canvas.waitFor({ state: 'visible' })
  assert.equal((await check()).slots, 200)
  await wait(500)
  const start = await draws()
  await page.evaluate(() => (window.measures = 0))
  await wait(1500)
  const fps = ((await draws()) - start) / 1.5
  console.log({ fps, reads: await page.evaluate(() => window.measures) })
  assert(fps >= 16 && fps < 25)
  assert.equal(await page.evaluate(() => window.measures), 0)
  const sidebar = page.locator('.sidebar')
  // Exercise every drawing at the real icon size on the shared surface.
  await page.setViewportSize({ width: 1440, height: 1260 })
  await wait(350)
  const combinations = await page.evaluate(async () => {
    const names = ['', 'pip', 'puff', 'dune', 'loop', 'drop', 'bloom', 'kite',
      'kitten', 'cub', 'bunny', 'axolotl', 'whale', 'jelly', 'robot', 'alien', 'saturn']
    const states = ['idle', 'working', 'waiting', 'attention', 'sleeping', 'terminal', 'uploading', 'compacting']
    const canvas = document.querySelector('.sidebar-faces')
    const ctx = canvas.getContext('2d')
    const box = canvas.getBoundingClientRect()
    const ratio = canvas.width / box.width
    const nodes = [...document.querySelectorAll('[data-canvas-face]')].filter((n) => {
      const rect = n.getBoundingClientRect()
      return rect.top > box.top && rect.bottom < box.bottom
    }).slice(0, names.length)
    if (nodes.length !== names.length) throw Error('Insufficient visible slots')
    const previous = nodes.map((n) => ({ ...n.dataset }))
    function setFace(node, state, name, shape) {
      node.dataset.face = state
      if (name) node.dataset.mascot = name
      else delete node.dataset.mascot
      node.toggleAttribute('data-shape', shape)
    }
    const sample = () => nodes.map((n) => {
      const rect = n.getBoundingClientRect()
      // Include the floating dots and halo during intentional pauses in the body motion.
      const pad = rect.width * 0.24
      return ctx.getImageData((rect.left - box.left - pad) * ratio, (rect.top - box.top - pad) * ratio,
        (rect.width + 2 * pad) * ratio, (rect.height + 2 * pad) * ratio).data
    })
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    for (const state of states) {
      nodes.forEach((n, i) => setFace(n, state, names[i], i > 0 && i <= 7))
      await delay(200)
      const before = sample()
      await delay(270)
      const middle = sample()
      await delay(255)
      sample().forEach((pixels, i) => {
        if (!pixels.some((v, j) => j % 4 === 3 && v > 60)) throw Error('Empty face ' + names[i] + '/' + state)
        if (!pixels.some((v, j) => v !== before[i][j] || v !== middle[i][j])) throw Error('Still face ' + names[i] + '/' + state)
      })
    }
    nodes.forEach((n, i) => setFace(n, previous[i].face, previous[i].mascot, 'shape' in previous[i]))
    return nodes.length * states.length
  })
  console.log('Animated combinations', combinations)
  await page.setViewportSize({ width: 1440, height: 900 })
  await wait(350)
  // Simulate long periods of inactivity without adding real sleeps. Check the
  // drawing commands on the shared surface, including cancellation mid-sip.
  await page.evaluate(async () => {
    const canvas = document.querySelector('.sidebar-faces')
    const ctx = canvas.getContext('2d')
    const slots = [...document.querySelectorAll('[data-canvas-face]')]
    const states = slots.map((n) => n.dataset.face)
    const original = Math.random
    const clock = performance.now.bind(performance)
    let shift = 0
    let smile = 0, wave = 0, tea = 0
    ctx.quadraticCurveTo = function (...args) {
      smile++
      CanvasRenderingContext2D.prototype.quadraticCurveTo.apply(this, args)
    }
    ctx.bezierCurveTo = function (...args) {
      tea++
      CanvasRenderingContext2D.prototype.bezierCurveTo.apply(this, args)
    }
    ctx.arc = function (...args) {
      if (args[2] === 24) wave++
      CanvasRenderingContext2D.prototype.arc.apply(this, args)
    }
    async function advance(ms) {
      shift += ms
      await new Promise((resolve) => setTimeout(resolve, 180))
    }
    try {
      performance.now = () => clock() + shift
      for (const n of slots) n.dataset.face = 'idle'
      // A scene may have already played during the earlier checks. First
      // establish a known previous scene, respecting the no-repeat rule.
      Math.random = () => 0.99
      for (let i = 0; i < 3 && !tea; i++) await advance(30000)
      if (!tea) throw Error('No idle scene played')
      smile = wave = tea = 0
      Math.random = () => 0
      await advance(30000)
      if (!smile || wave || tea) throw Error('Missing spontaneous smile')
      smile = 0
      await advance(30000)
      if (!wave || !smile || tea) throw Error('Missing spontaneous wave')
      Math.random = () => 0.99
      await advance(30000)
      if (!tea) throw Error('Missing tea')
      for (const n of slots) n.dataset.face = 'working'
      await advance(100)
      smile = wave = tea = 0
      await advance(400)
      await advance(30000)
      if (smile || wave || tea) throw Error('Playful gesture while working')
    } finally {
      Math.random = original
      delete performance.now
      delete ctx.arc
      delete ctx.bezierCurveTo
      delete ctx.quadraticCurveTo
      slots.forEach((n, i) => n.dataset.face = states[i])
      window.dispatchEvent(new Event('blur'))
    }
  })
  console.log('Spontaneous smile, wave, tea and cancellation OK')
  await sidebar.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await check()
  const input = page.locator('.term-search input')
  await input.evaluate((el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Lab200')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await wait(400)
  console.log('filtered', await sidebar.evaluate((el) => [el.scrollTop, el.scrollHeight, el.clientHeight]))
  assert.equal((await check()).slots, 1)
  await input.fill('')
  await check()
  await page.locator('.term-card').first().hover()
  await page.locator('.term-card__caret').first().click()
  await check()
  await page.locator('.sidebar__rail-btn').click()
  await check()
  await page.locator('.rail').evaluate((el) => (el.scrollTop = el.scrollHeight * 0.6))
  await check()
  await page.locator('.sidebar__rail-btn').click()
  await check()
  await page.evaluate(() => (document.documentElement.dataset.motion = 'reduced'))
  await wait(300)
  const still = await draws()
  await wait(350)
  assert.equal(await draws(), still)
  await sidebar.evaluate((el) => (el.scrollTop = 1500))
  await check()
  await page.evaluate(() => (document.documentElement.dataset.motion = 'full'))
  await wait(300)
  assert((await draws()) > still + 2)
  await page.evaluate(() => document.querySelector('.app').classList.add('zen'))
  await wait(200)
  const hidden = await draws()
  await wait(400)
  assert.equal(await draws(), hidden)
  await page.evaluate(() => document.querySelector('.app').classList.remove('zen'))
  await check()
  await page.setViewportSize({ width: 390, height: 820 })
  await wait(550)
  const closed = await draws()
  await wait(400)
  assert.equal(await draws(), closed)
  await page.evaluate(() => document.querySelector('.app').classList.add('nav-open'))
  await wait(450)
  await check()
  await canvas.dispatchEvent('contextlost')
  await page.locator('.sidebar .agent-face__body').first().waitFor({ state: 'attached' })
  assert.equal(await canvas.count(), 0)
  assert.deepEqual(errors, [])
  console.log('OK', isWebkit ? 'WebKit' : 'Chrome')
} catch (e) {
  console.log(errors)
  throw e
} finally {
  await browser.close()
}
