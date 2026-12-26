// Linux + Chrome. Each sample gets a clean profile and a separate browser.
import { chromium } from 'playwright-core'
import { access, readFile, appendFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import assert from 'node:assert/strict'
import { syntheticFixtures } from '../profile-fixtures.mjs'
import { makeRiv, tracks } from './model.mjs'
import { mount, sample } from './scene.mjs'

const { ROOT, MODE = 'grid', ROUNDS = '3', MS = '2000', COUNTS, ENGINES, GPU = 'off,on', SHOTS, OUTPUT } = process.env
assert(ROOT && OUTPUT && ['grid', 'chat'].includes(MODE))
assert(GPU.split(',').every((value) => ['on', 'off'].includes(value)))
assert(Number.isInteger(+ROUNDS) && +ROUNDS > 0 && Number.isFinite(+MS) && +MS > 0)
const sidebar = MODE === 'chat'
const assets = resolve(ROOT, 'dist')
const counts = (COUNTS || (sidebar ? '100,200' : '1,10,30,50,100,150,200')).split(',').map(Number)
assert(counts.every((n) => Number.isInteger(n) && n >= (sidebar ? 60 : 1) && n <= 200))
const face = Buffer.from(makeRiv())
const html =
  '<!doctype html><body style="background:#132337;margin:0;display:grid;grid-template-columns:repeat(20,24px);grid-auto-rows:24px">'
async function pss(processes) {
  let total = 0
  for (const { id } of processes) {
    const info = await readFile('/proc/' + id + '/smaps_rollup', 'utf8')
    total += Number(info.match(/^Pss:\s+(\d+)/m)[1])
  }
  return total / 1024
}

async function run(gpu, engine, count, round) {
  const args = gpu === 'on' ? ['--enable-gpu', '--use-angle=gl'] : ['--disable-gpu', '--disable-software-rasterizer']
  const browser = await chromium.launch({ channel: 'chrome', args })
  let timer
  try {
    const session = await browser.newBrowserCDPSession()
    const processes = async () => (await session.send('SystemInfo.getProcessInfo')).processInfo
    const page = await browser.newPage({
      viewport: { width: 1610, height: 1036 },
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const { gpu: graphics } = await session.send('SystemInfo.getInfo')
    const { gpu_compositing, rasterization, webgl, '2d_canvas': canvas } = graphics.featureStatus
    const renderer = graphics.auxAttributes.glRenderer
    for (const v of [gpu_compositing, rasterization, canvas])
      assert.equal(v, gpu === 'on' ? 'enabled' : 'disabled_software')
    if (gpu === 'on') assert(renderer && !/swiftshader|llvmpipe/i.test(renderer))
    else assert.equal(webgl, 'disabled_off')
    const fixture = syntheticFixtures(count)
    fixture['/api/prefs'].appearance = { theme: 'dark-fun', mascot: 'shapes' }
    let wire,
      sent = 0
    await page.route('**/*', async (route) => {
      const { pathname: path } = new URL(route.request().url())
      if (path === '/face.riv') return route.fulfill({ body: face })
      if (path === '/runtime.mjs' || path === '/rive.wasm') {
        const file = path === '/runtime.mjs' ? engine + '_advanced.mjs' : 'rive.wasm'
        return route.fulfill({
          path: resolve(ROOT, 'node_modules/@rive-app', engine + '-advanced', file),
          contentType: path === '/runtime.mjs' ? 'text/javascript' : 'application/wasm',
        })
      }
      if (!sidebar) return route.fulfill({ body: html, contentType: 'text/html' })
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
    await page.routeWebSocket('**/*', (ws) => {
      wire = ws
      ws.send(JSON.stringify({ type: 'sessions_snapshot', sessions: fixture['/api/sessions'] }))
    })
    if (sidebar)
      await page.addInitScript(
        (ids) => {
          localStorage.setItem('claudinei:collapsedCards', JSON.stringify(ids))
          localStorage.setItem('claudinei:sidebarWidth', '292')
        },
        fixture['/api/projects'].map((p) => p.id),
      )
    // Keep the pre-Canvas component as a control for the historical series.
    if (sidebar && engine !== 'integrated') await page.addInitScript(() => {
      Object.defineProperty(Path2D.prototype, 'roundRect', {value: undefined})
    })
    await page.goto('http://profile.invalid/')
    if (sidebar) {
      await page.locator('.term-card').filter({ hasText: 'Lab001' }).click()
      await page.mouse.move(900, 300)
      await page.waitForSelector('.chat-scroll .markdown')
      await page.waitForTimeout(500)
    }
    if (engine === 'integrated') await page.waitForSelector('canvas.sidebar-faces:visible',{timeout:5000})
    const initMs = await page.evaluate(mount, { engine, count, tracks, sidebar })
    if (sidebar) {
      // The shipped controller prepares its poses incrementally. Let it
      // complete before measuring steady state (chat scroll defers prep).
      if (engine === 'current')
        await page.waitForFunction(
          () => {
            const active = document
              .getAnimations()
              .filter(
                (a) =>
                  a instanceof CSSAnimation &&
                  a.playState === 'running' &&
                  a.effect.target?.closest('.sidebar .agent-face'),
              )
            return (
              active.length > 0 &&
              active.every((a) => a.effect.getKeyframes().every((k) => k.easing.startsWith('steps(1')))
            )
          },
          null,
          { timeout: 15000 },
        )
      timer = setInterval(() => {
        sent++
        wire.send(
          JSON.stringify({ type: 'session_event', localId: 's1', event: { kind: 'stream', text: ' texto', raw: {} } }),
        )
      }, 20)
    }
    await page.waitForTimeout(sidebar ? 900 : 400)
    if (SHOTS)
      await page.screenshot({
        path: resolve(ROOT, [MODE, gpu, engine, count].join('-') + '.png'),
        clip: sidebar ? { x: 0, y: 0, width: 800, height: 1000 } : { x: 0, y: 0, width: 480, height: 240 },
      })
    if (SHOTS) {
      await page.waitForTimeout(310)
      if (sidebar)
        await page.evaluate(() => {
          const { scroll } = window.bench
          scroll.scrollTop = scroll.scrollHeight * 0.53
        })
      await page.waitForTimeout(100)
      await page.screenshot({
        path: resolve(ROOT, [MODE, gpu, engine, count, 'next'].join('-') + '.png'),
        clip: sidebar ? { x: 0, y: 0, width: 292, height: 1000 } : { x: 0, y: 0, width: 480, height: 240 },
      })
      if (sidebar) await page.evaluate(() => (window.bench.scroll.scrollTop = 0))
    }
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const metrics = async () =>
      Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    await cdp.send('HeapProfiler.collectGarbage')
    const memory = await pss(await processes())
    const rows = []
    for (const move of sidebar ? [false, true] : [false]) {
      const p0 = await processes(),
        a = await metrics()
      const frames = await page.evaluate(sample, { ms: Number(MS), move })
      const b = await metrics(),
        p1 = await processes()
      const elapsed = b.Timestamp - a.Timestamp
      const cpu =
        (100 * p0.reduce((sum, p) => sum + (p1.find((q) => q.id === p.id)?.cpuTime ?? p.cpuTime) - p.cpuTime, 0)) /
        elapsed
      const row = {
        mode: move ? 'scroll' : MODE,
        round,
        gpu,
        engine,
        count,
        cpu,
        pssMiB: memory,
        initMs,
        heapMiB: a.JSHeapUsedSize / 1048576,
        mainMs: (1000 * (b.TaskDuration - a.TaskDuration)) / elapsed,
        elapsed,
        ...frames,
        chrome: browser.version(),
        gpu_compositing,
        rasterization,
        webgl,
        canvas,
        renderer,
      }
      if (sidebar) {
        assert(frames.minLive > 0 && frames.maxLive < count)
        const current = await page.locator('.sidebar .term-card__title .agent-face').count()
        assert.equal(current, ['current','integrated'].includes(engine) ? count : 0)
        if (engine === 'integrated') assert.equal(await page.locator('[data-canvas-face]').count(), count)
      } else assert.equal(frames.minLive, count)
      if (move) assert(frames.peak > count * 20)
      if (['canvas', 'webgl2', 'native'].includes(engine)) assert(frames.drawHz > 0)
      rows.push(row)
    }
    clearInterval(timer)
    if (sidebar) {
      await page.waitForTimeout(400)
      assert(sent > 0)
      assert.equal(await page.locator('.chat-scroll .markdown').last().textContent(), ' texto'.repeat(sent))
      for (const row of rows) row.verifiedDeltas = sent
    }
    assert.deepEqual(errors, [])
    for (const row of rows) {
      await appendFile(OUTPUT, JSON.stringify(row) + '\n')
      console.log(
        row.mode,
        round,
        gpu,
        engine,
        count,
        ...['cpu', 'pssMiB', 'initMs', 'raf', 'max', 'minLive', 'maxLive', 'drawHz'].map((k) => +row[k].toFixed(2)),
      )
    }
  } finally {
    clearInterval(timer)
    await browser.close()
  }
}
for (let round = 1; round <= Number(ROUNDS); round++) {
  for (const count of round % 2 ? counts : [...counts].reverse())
    for (const gpu of GPU.split(',')) {
      const available = [
        'css',
        'svg',
        'canvas',
        'native',
        ...(gpu === 'on' ? ['webgl2'] : []),
        ...(sidebar ? ['current', 'integrated', 'blank'] : []),
      ]
      const engines = ENGINES ? ENGINES.split(',') : available
      assert(engines.every((name) => available.includes(name)))
      for (let i = 0; i < engines.length; i++) await run(gpu, engines[(i + round - 1) % engines.length], count, round)
    }
}
