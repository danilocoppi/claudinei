// Uma amostra por caso com dados e relógio do ensaio de uso diário, sem GPU.
// node scripts/profile-chat-live.mjs --assets=DIST --out=PASTA [--only=chat|teclas]
// Para comparar builds, alterne a ordem e use pastas de saída diferentes.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadavg } from 'node:os'
import { browser, open, values } from './daily-use-stage.mjs'
import { day } from './daily-use-fixtures.mjs'
import { largeStreamFixtures } from './profile-fixtures.mjs'

const rows = [], errors = []
const longText = 'o texto que chega. '.repeat(5300)
const p95 = list => list.toSorted((a, b) => a - b)[Math.ceil(list.length * .95) - 1]

async function scene(cpu, { large = false, rate = 1, typing = false, long = false }) {
  const extra = large ? { '/api/sessions/gestor/history': largeStreamFixtures()['/api/sessions/s1/history'] } : {}
  const { page, context, socket } = await open({ full: true, go: false, timers: true, extra })
  page.on('pageerror', error => errors.push(error.message))
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  await page.locator('.sidebar .term-card').filter({ hasText: 'API de pagamentos' }).first().evaluate(el => el.click())
  await page.locator('.engine-tab__main').filter({ hasText: 'Gestor' }).first().evaluate(el => el.click())
  const input = page.locator('.chat-compose__area:visible').first()
  await input.waitFor()
  await page.waitForTimeout(1300)
  await page.evaluate(() => {
    window.longTasks = []
    new PerformanceObserver(list => window.longTasks.push(...list.getEntries().map(e => e.duration))).observe({ type: 'longtask' })
  })

  let n = 0
  const event = data => socket.push({ type: 'session_event', localId: 'gestor', event: { raw: {}, ...data } })
  const stream = () => event({ kind: 'stream', text: ' palavra número ' + n++ })
  function tool() {
    const id = 'novo' + n++
    event({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: 'teste.ts' } }] } })
    event({ kind: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'resultado' }] } })
  }

  async function measure(name, push, period = 100) {
    const timer = push && setInterval(push, period)
    try {
      await page.waitForTimeout(typing ? 800 : 550)
      await page.evaluate(() => { window.longTasks.length = 0; window.framesMs = [] })
      const a = await metrics(), start = await cpu()
      if (typing) {
        for (let i = 0; i < 60; i++) {
          await page.keyboard.press('a')
          await page.waitForTimeout(60 + i % 4 * 3)
        }
        await page.waitForTimeout(150)
      } else await page.waitForTimeout(2600)
      const end = await cpu(), b = await metrics(), seconds = b.Timestamp - a.Timestamp
      const ms = key => Math.round(1000 * (b[key] - a[key]) / seconds)
      const info = await page.evaluate(() => ({
        tasks: window.longTasks.length, keys: window.keysMs, frames: window.framesMs,
        length: document.querySelector('[data-testid=streaming-preview]')?.innerText.length ?? 0,
      }))
      if (push === stream) assert.ok(info.length > (long ? longText.length : 0), 'Resposta ausente ou incompleta')
      if (typing) {
        assert.equal(await input.inputValue(), 'a'.repeat(60))
        assert.equal(info.keys.length, 60)
        assert.ok(info.frames.length)
      }
      const result = { name, large, rate, cpu: Math.round((end - start) * 1000 / seconds), main: ms('TaskDuration'),
        script: ms('ScriptDuration'), layout: ms('LayoutDuration'), longTasks: info.tasks, length: info.length, load: loadavg()[0] }
      if (typing) Object.assign(result, { keyP95: +p95(info.keys).toFixed(1), frameP95: +p95(info.frames).toFixed(1),
        slow: info.frames.filter(t => t > 25).length, frames: info.frames.length })
      rows.push(result)
    } finally { clearInterval(timer) }
  }

  if (typing) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
    await input.focus()
    // Só medir rAF nas cenas de digitação. O observador acordaria a página em repouso.
    await page.evaluate(() => {
      window.keysMs = []
      window.framesMs = []
      let last = 0
      function frame(t) {
        if (last) window.framesMs.push(t - last)
        last = t
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
      window.addEventListener('keydown', e => {
        if (e.key !== 'a') return
        const start = performance.now()
        requestAnimationFrame(() => window.keysMs.push(performance.now() - start))
      }, true)
    })
    if (long) event({ kind: 'stream', text: longText })
    await measure(long ? 'teclas longa' : 'teclas curta', stream)
  } else {
    if (!large) {
      const session = day(true).sessions.find(s => s.localId === 'loja')
      assert.ok(session)
      await measure('repouso')
      await measure('estado', () => socket.push({ type: 'session_status', ...session }), 200)
      await measure('lista vazia', () => socket.push({ type: 'session_status', ...session, backgroundTasks: [] }), 200)
    }
    await measure('ferramentas', tool, 200)
    await measure('curta', stream)
    if (!large) {
      long = true
      event({ kind: 'stream', text: longText })
      await measure('longa', stream)
    }
  }
  await context.close()
}

try {
  assert.ok(!values.only || ['chat', 'teclas'].includes(values.only))
  const cdp = await browser.newBrowserCDPSession()
  const cpu = async () => (await cdp.send('SystemInfo.getProcessInfo')).processInfo.reduce((sum, p) => sum + p.cpuTime, 0)
  if (values.only !== 'teclas') for (const large of [false, true]) await scene(cpu, { large })
  if (values.only !== 'chat') for (const rate of [1, 4]) for (const long of [false, true]) await scene(cpu, { typing: true, rate, long })
  assert.deepEqual(errors, [])
  console.table(rows)
  await writeFile(join(values.out, 'chat-live.json'), JSON.stringify(rows, null, 2))
} finally { await browser.close() }
