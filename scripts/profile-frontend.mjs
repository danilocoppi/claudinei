// Production assets + captured GET responses, entirely offline. No live service
// commands, injected store, Vite, or JS sampling profiler in the timed window.
import { syntheticFixtures, largeStreamFixtures } from './profile-fixtures.mjs'
import { parseArgs } from 'node:util'
import { readFile, writeFile, access } from 'node:fs/promises'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { readdir } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

const { values } = parseArgs({ options: {
  assets: { type: 'string' }, fixtures: { type: 'string' }, output: { type: 'string' },
  session: { type: 'string' }, modes: { type: 'string', default: 'waiting,stream,reduced-motion,glass-off' },
  seconds: { type: 'string', default: '6' }, samples: { type: 'string', default: '1' },
  software: { type: 'boolean' }, check: { type: 'boolean' },
  'sidebar-faces': { type: 'string', default: 'as-built' },
} })
if (!values.assets || !values.output) {
  throw new Error('Required: --assets DIR --output METRICS.json [--fixtures GET_RESPONSES.json]')
}
const seconds = Number(values.seconds), samples = Number(values.samples)
if (!(seconds >= 1 && seconds <= 60 && Number.isInteger(samples) && samples >= 1 && samples <= 10)) {
  throw new Error('seconds: 1..60; samples: integer 1..10')
}
const modes = values.modes.split(',')
if (!['as-built', 'show', 'hide'].includes(values['sidebar-faces'])) throw new Error('sidebar-faces: as-built, show or hide')
const diagnosticCss = {
  'pause-status': '.engine-tabs .status-dot, .engine-tabs .status-dot::after { animation-play-state: paused !important }',
  'pause-typing': '.typing span { animation-play-state: paused !important }',
  'pause-indicators': '.engine-tabs .status-dot, .engine-tabs .status-dot::after, .typing span { animation-play-state: paused !important }',
  'compacting-pause-spinner': '.compacting__spinner { animation-play-state: paused !important }',
  'compacting-pause-status': '.engine-tabs .status-dot, .engine-tabs .status-dot::after { animation-play-state: paused !important }',
  'compacting-pause-indicators': '.engine-tabs .status-dot, .engine-tabs .status-dot::after, .compacting__spinner { animation-play-state: paused !important }',
}
const large = modes.includes('large-stream')
if (large && (modes.length !== 1 || values.fixtures || values.session || values.check)) {
  throw new Error('Run large-stream alone with its built-in fixtures')
}
if (modes.some(m => !['large-stream', 'agents', 'background-agents', 'waiting', 'stream', 'idle', 'compacting', 'reduced-motion', 'glass-off', 'glass-on', 'compacting-glass-on', ...Object.keys(diagnosticCss)].includes(m))) throw new Error('Unknown mode')
const assets = resolve(values.assets)
if (values.check) {
  for (const name of await readdir(resolve(assets, 'assets'))) {
    if (!/\.(?:js|css)$/.test(name)) continue
    const path = resolve(assets, 'assets', name)
    const raw = await readFile(path)
    if (raw.length < 1024) continue
    if (!gunzipSync(await readFile(path + '.gz')).equals(raw) ||
        !brotliDecompressSync(await readFile(path + '.br')).equals(raw)) {
      throw new Error('Compressed asset mismatch: ' + name)
    }
  }
}
const fixtures = large ? largeStreamFixtures() : values.fixtures ? JSON.parse(await readFile(values.fixtures, 'utf8')) : syntheticFixtures()
const sessions = fixtures['/api/sessions']
const active = sessions.find(s => values.session ? s.localId === values.session : s.engine === 'codex' && s.status === 'working')
if (!active) throw new Error('Fixture needs the active session (--session can select it)')
const project = fixtures['/api/projects'].find(p => p.id === active.projectId)
const historyPath = `/api/sessions/${active.localId}/history`
const history = fixtures[historyPath]?.events ?? fixtures[historyPath]
if (Array.isArray(fixtures[historyPath])) fixtures[historyPath] = { events: history, before: 0, atStart: true }
if (!project || !Array.isArray(history) || !history.length) throw new Error('Missing project/history fixture')

// Optional profiling dependency; production installation does not need it.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core')
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  headless: true, args: values.software ? ['--disable-gpu'] : [],
})
let streamTimer
try {
  const browserCdp = await browser.newBrowserCDPSession()
  const { gpu } = await browserCdp.send('SystemInfo.getInfo')
  const results = { gpu, scenario: {
    projects: fixtures['/api/projects'].length, sessions: sessions.length,
    working: sessions.filter(s => s.status === 'working').length,
    historyEvents: history.length, historyBytes: Buffer.byteLength(JSON.stringify(history)),
    viewport: { width: 1610, height: 1036 },
  }, samples: [] }
  const processes = async () => Object.fromEntries((await browserCdp.send('SystemInfo.getProcessInfo')).processInfo.map(p => [p.id, p]))
  for (const mode of modes) for (let sample = 1; sample <= samples; sample++) {
    // Each control keeps the same history. Only the replayed session/preferences
    // change; no request reaches the installation and nothing is persisted there.
    const modeFixtures = structuredClone(fixtures)
    const modeSessions = modeFixtures['/api/sessions']
    const modeActive = modeSessions.find(s => s.localId === active.localId)
    modeActive.status = mode === 'idle' ? 'idle' : 'working'
    delete modeActive.compactingSince
    if (mode.startsWith('compacting')) modeActive.compactingSince = Date.now() - 173_000
    const prefs = modeFixtures['/api/prefs'] ??= {}
    const appearance = prefs.appearance ??= {}
    if (mode === 'reduced-motion') appearance.reducedMotion = true
    if (mode === 'glass-off') appearance.glass = 'off'
    if (mode.endsWith('glass-on')) appearance.glass = 'on'
    const ctx = await browser.newContext({ viewport: results.scenario.viewport, deviceScaleFactor: 1, serviceWorkers: 'block' })
    const page = await ctx.newPage()
    const errors = [], unknownApis = new Set()
    let wire, sent = 0
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(ids => {
      localStorage.setItem('claudinei:collapsedCards', JSON.stringify(ids))
      localStorage.setItem('claudinei:sidebarWidth', '292')
      localStorage.setItem('claudinei.usageAdvanced', '1')
      window.profileCalls = { scroll: 0, mutations: 0 }
      const original = Element.prototype.scrollIntoView
      Element.prototype.scrollIntoView = function (...args) {
        window.profileCalls.scroll++
        return original.apply(this, args)
      }
      new MutationObserver(ms => window.profileCalls.mutations += ms.length)
        .observe(document, { subtree: true, childList: true, characterData: true })
    }, fixtures['/api/projects'].map(p => p.id))
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname
      if (path.startsWith('/api/')) {
        if (Object.hasOwn(modeFixtures, path)) return route.fulfill({ json: modeFixtures[path] })
        if (path === '/api/local-apps/terminals') return route.fulfill({ json: { options: [], chosen: null } })
        unknownApis.add(path)
        return route.fulfill({ json: [] })
      }
      const file = resolve(assets, path === '/' ? 'index.html' : '.' + path)
      if (file.startsWith(assets + sep)) {
        try { await access(file); return route.fulfill({ path: file }) } catch { /* absent asset */ }
      }
      return route.fulfill({ status: 404, body: '' })
    })
    await page.routeWebSocket('**/ws', ws => {
      wire = ws
      ws.send(JSON.stringify({ type: 'sessions_snapshot', sessions: modeSessions }))
    })
    await page.goto('http://profile.invalid/')
    await page.locator('.term-card').filter({ has: page.getByText(project.name, { exact: true }) }).click()
    await page.waitForSelector('.chat-scroll .markdown')
    await page.waitForTimeout(1500)
    // Offline diagnostic control for comparing the temporarily hidden faces
    // against their restoration. The installed service is never changed.
    if (values['sidebar-faces'] !== 'as-built') await page.addStyleTag({ content:
      `.sidebar .agent-face { display: ${values['sidebar-faces'] === 'show' ? 'inline-flex' : 'none'} !important }` })
    if (diagnosticCss[mode]) await page.addStyleTag({ content: diagnosticCss[mode] })
    if (mode.startsWith('compacting')) await page.waitForSelector('[data-testid="compacting-indicator"]')
    await page.locator('.chat-scroll').evaluate(e => e.scrollTop = e.scrollHeight)
    if (mode === 'agents' || mode === 'background-agents') {
      const target = mode === 'agents' ? modeActive : modeSessions.find(s => s !== modeActive && s.status === 'working')
      if (!target) throw new Error('Need another working session')
      streamTimer = setInterval(() => {
        sent++
        const agents = Array.from({ length: 3 }, (_, i) => ({
          id: 'thread' + i, engine: 'codex', type: 'Codex', description: 'Revisar arquivos ' + i,
          steps: [{ id: 'st', name: 'Rodando testes ' + sent, status: 'in_progress' }],
          recent: [], summary: 'Conferindo os arquivos',
        }))
        wire.send(JSON.stringify({ type: 'subagent_progress', localId: target.localId, projectId: target.projectId, agents }))
      }, 125)
    }
    if (large) await page.waitForFunction(() => document.querySelectorAll('.subagent__chip').length === 5)
    if (large || mode === 'stream') streamTimer = setInterval(() => {
      sent++
      wire.send(JSON.stringify({ type: 'session_event', localId: active.localId, event: { kind: 'stream', text: ' texto', raw: {} } }))
    }, 20)
    await page.waitForTimeout(1000)
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Performance.enable')
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
    await cdp.send('HeapProfiler.collectGarbage')
    const stopTrace = large && await traceFrames(cdp, page)
    const beforeProcesses = await processes(), before = await metrics()
    const beforeCalls = await page.evaluate(() => ({ ...window.profileCalls }))
    await page.waitForTimeout(seconds * 1000)
    const after = await metrics(), afterProcesses = await processes()
    const afterCalls = await page.evaluate(() => ({ ...window.profileCalls }))
    clearInterval(streamTimer)
    const rendering = stopTrace ? await stopTrace(before.Timestamp, after.Timestamp) : {}
    await page.waitForTimeout(350)
    const visual = await page.evaluate(() => ({
      subagents: document.querySelectorAll('.subagent__chip').length,
      activityLabels: document.querySelectorAll('.subagent__age').length,
      attributes: { ...document.documentElement.dataset },
      sidebarFilter: getComputedStyle(document.querySelector('.sidebar')).backdropFilter,
      faces: [...document.querySelectorAll('.sidebar .agent-face')].map(e => {
        const r = e.getBoundingClientRect()
        return { state: e.dataset.face, size: r.width, rendered: r.width > 0 && r.height > 0,
          onscreen: r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth }
      }),
      animations: document.getAnimations().map(a => ({ name: a.animationName, state: a.playState, target: a.effect.target?.className,
        sampled: a.effect.getKeyframes().every(f => /^steps\(1(?:, end)?\)$/.test(f.easing)), frames: a.effect.getKeyframes().length })),
      backdropFilters: [...document.querySelectorAll('*')].filter(e => getComputedStyle(e).backdropFilter !== 'none')
        .map(e => ({ target: e.className, filter: getComputedStyle(e).backdropFilter })),
      compacting: !!document.querySelector('[data-testid="compacting-indicator"]'),
      typing: !!document.querySelector('[data-testid="typing-indicator"]'),
    }))
    const animations = visual.animations.filter(a => a.state === 'running').length
    if (large || mode === 'stream') {
      const text = await page.locator('.chat-scroll .markdown').last().textContent()
      if (text !== ' texto'.repeat(sent)) throw new Error(`Lost deltas: ${text?.length} / ${sent * 6}`)
    }
    if (mode === 'reduced-motion' && animations) throw new Error('Reduced motion left active animations')
    if (mode === 'glass-off' && (visual.attributes.glass !== 'off' || visual.backdropFilters.length)) {
      throw new Error('Glass off left backdrop filters')
    }
    const row = {
      mode, sample, ...rendering, heapMiB: before.JSHeapUsedSize / 1048576, nodes: before.Nodes,
      seconds: after.Timestamp - before.Timestamp,
      mainThreadMs: 1000 * (after.TaskDuration - before.TaskDuration),
      scriptMs: 1000 * (after.ScriptDuration - before.ScriptDuration),
      layoutMs: 1000 * (after.LayoutDuration - before.LayoutDuration),
      styleMs: 1000 * (after.RecalcStyleDuration - before.RecalcStyleDuration),
      processes: Object.values(afterProcesses).map(p => ({ type: p.type, cpuMs: 1000 * (p.cpuTime - (beforeProcesses[p.id]?.cpuTime ?? p.cpuTime)) })),
      scrolls: afterCalls.scroll - beforeCalls.scroll, mutations: afterCalls.mutations - beforeCalls.mutations,
      animations, visual, sentDeltas: sent, errors, unknownApis: [...unknownApis],
    }
    results.samples.push(row)
    console.log(JSON.stringify(row))
    await writeFile(values.output, JSON.stringify(results, null, 2), { mode: 0o600 })
    if (large && visual.subagents !== 5) throw new Error('Missing children during streaming')
    if (mode === 'agents' && visual.subagents !== 3) throw new Error('Missing subagent progress')
    if (mode === 'background-agents' && visual.subagents) throw new Error('Progress crossed sessions')
    if (errors.length) throw new Error('Frontend errors; see output')
    await ctx.close()
  }
  if (values.check) {
    for (const [mode, limit] of [['agents', 22], ['background-agents', 14]]) {
      const rates = results.samples.filter(s => s.mode === mode).map(s => s.scriptMs / s.seconds).sort((a, b) => a - b)
      if (!rates.length) throw new Error('Missing check mode: ' + mode)
      const median = rates[Math.floor(rates.length / 2)]
      if (median > limit) throw new Error(`${mode} script ${median.toFixed(1)} ms/s exceeds ${limit} ms/s`)
    }
  }
} finally {
  clearInterval(streamTimer)
  await browser.close()
}

// Chrome's monotonic timestamps are seconds for Performance, microseconds
// for Tracing. Count the union of Paint spans, not nested paints twice.
async function traceFrames(cdp, page) {
  const paints = []
  cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const e of value) if (e.name === 'Paint' && e.ph === 'X' && e.dur) paints.push(e)
  })
  await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' })
  await page.evaluate(() => {
    const times = []
    let handle
    function frame(t) {
      times.push(t)
      handle = requestAnimationFrame(frame)
    }
    handle = requestAnimationFrame(frame)
    window.stopFrames = () => { cancelAnimationFrame(handle); return times }
  })
  return async (start, end) => {
    const times = await page.evaluate(() => window.stopFrames())
    const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve))
    await cdp.send('Tracing.end')
    if ((await done).dataLossOccurred) throw new Error('Incomplete Chrome trace')
    let cursor = start * 1e6, paintUs = 0
    for (const { ts, dur } of paints.sort((a, b) => a.ts - b.ts)) {
      const until = Math.min(end * 1e6, ts + dur)
      paintUs += Math.max(0, until - Math.max(cursor, ts))
      cursor = Math.max(cursor, until)
    }
    if (!paintUs || times.length < 2) throw new Error('Missing paint or frame measurements')
    const intervals = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b)
    return {
      paintMs: paintUs / 1000, frames: times.length,
      fps: intervals.length * 1000 / (times.at(-1) - times[0]),
      frameP50Ms: intervals[Math.ceil(intervals.length * .5) - 1],
      frameP95Ms: intervals[Math.ceil(intervals.length * .95) - 1],
    }
  }
}
