// Ensaio isolado no Chrome. Só dados sintéticos, rotas interceptadas e perfil temporário.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web', import.meta.url))
const outDir = await mkdtemp(join(tmpdir(), 'claudinei-voice-'))
const fixture = `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { ChatInput } from './components/ChatInput'
  import { correctDictation } from '../../shared/dictation-vocabulary'
  import { AppearancePanel } from './components/AppearancePanel'
  import { useStore } from './store'
  import { initLocale } from './i18n'
  import './styles.css'

  const s = { localId: 's', projectId: 1, engine: 'claude', status: 'idle', engineSessionId: 'c', updatedAt: 'x' }
  useStore.setState({ me: { id: 11, isAdmin: true }, projects: [{ id: 1, name: 'Café' }],
    sessions: { s }, activeLocalId: 's', view: 'chat' })
  initLocale('pt-BR').then(() => {
    if (location.hash === '#capture') {
      const pcm = new Float32Array(16000).fill(.1)
      window.correct = correctDictation
      const micDeps = {
        startMicCapture: async feed => { window.partial = () => feed(pcm); return { stop: () => pcm } },
        transcribeAudio: async (_, options) => ({ text: options.phase === 'live' ? 'api' : 'api e api' }),
      }
      createRoot(document.getElementById('root')).render(<ChatInput localId="s" disabled={false} micDeps={micDeps} />)
    } else createRoot(document.getElementById('root')).render(<AppearancePanel onClose={() => {}} />)
  })
`

async function verify(browser) {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  const data = (projectId) => ({ userId: 11, projectId, revision: 1,
    entries: Array.from({ length: 100 }, (_, i) => ({
      scope: projectId ? 'project' : 'personal', enabled: true, mode: 'apply',
      heard: i ? 'termo ' + i : 'api', preferred: i ? 'Nome ' + i : projectId ? 'API local' : 'API',
    })) })
  const books = [data(null), data(1)]
  await page.route('**/*', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/' || /^\/assets\/[\w.-]+$/.test(path)) {
      return route.fulfill({ path: join(outDir, path === '/' ? 'index.html' : path) })
    }
    if (path.endsWith('/vocabulary')) {
      const current = books[Number(path.includes('projects'))]
      if (request.method() === 'PUT') {
        const body = request.postDataJSON()
        if (body.revision !== current.revision) return route.fulfill({ status: 409, json: { status: 'conflict', current } })
        current.entries = body.entries
        current.revision++
        return route.fulfill({ json: { status: 'saved', current } })
      }
      return route.fulfill({ json: current })
    }
    return route.fulfill({ json: { options: [], parakeet: true } })
  })
  if (process.argv.includes('--capture')) {
    await page.goto('https://voice.test/#capture')
    const field = page.locator('textarea[data-paste-field="chat"]')
    const start = page.getByLabel('Gravar áudio', { exact: true })
    const stop = page.getByLabel('Parar gravação', { exact: true })
    await start.waitFor()
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 860 })
      await field.fill('🌙abc fim')
      await field.evaluate(el => el.setSelectionRange(2, 5))
      await start.click()
      await stop.waitFor()
      await page.evaluate(() => window.partial())
      await page.waitForFunction(() => document.querySelector('textarea').value === '🌙 api fim')
      assert.equal(await field.inputValue(), '🌙 api fim')
      await stop.click()
      const all = page.getByText('Desfazer tudo')
      await all.waitFor()
      assert.equal(await field.inputValue(), '🌙 API local e API local fim')
      assert.equal(await field.evaluate(el => el.selectionStart), '🌙 API local e API local'.length)
      const one = page.locator('.voice-review button').last()
      assert.ok((await one.boundingBox()).x >= 0)
      if (width < 640) assert.ok((await one.boundingBox()).height >= 40)
      await one.click()
      assert.equal(await field.inputValue(), '🌙 API local e api fim')
      await all.click()
      assert.equal(await field.inputValue(), '🌙 api e api fim')
      await field.fill('!echo ')
      await start.click()
      await stop.click()
      await start.waitFor()
      assert.equal(await field.inputValue(), '!echo api e api')
      await field.fill('antes fim')
      await field.evaluate(el => el.setSelectionRange(5, 5))
      await start.click()
      await stop.waitFor()
      await page.evaluate(() => window.partial())
      await page.waitForFunction(() => document.querySelector('textarea').value === 'antes api fim')
      await field.pressSequentially(' manual')
      assert.equal(await field.inputValue(), 'antes manual fim')
      await page.evaluate(() => window.partial())
      await stop.click()
      await page.getByText('Inserir no cursor').waitFor()
      assert.equal(await field.inputValue(), 'antes manual fim')
      await field.press('Control+z')
      assert.ok(!(await field.inputValue()).includes('api'))
      assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('antes api'))
      await page.getByRole('button', { name:'Cancelar', exact:true }).click()
    }
    const timing = await page.evaluate(rules => {
      const text = 'a api está de pé e ainda responde. '.repeat(300).slice(0, 10000)
      const ms = []
      for (let i = 0; i < 110; i++) {
        const start = performance.now()
        const result = window.correct(text, rules, 'pt', '🌙 ')
        if (!result.changes.length) throw Error('missing corrections')
        if (i >= 10) ms.push(performance.now() - start)
      }
      ms.sort((a, b) => a - b)
      return { median: ms[49], p95: ms[94], max: ms[99] }
    }, books.flatMap(book => book.entries))
    console.log('Chrome', browser.version(), 'sem GPU, 1280/390/320, 200 regras, 10.000 caracteres, ms', timing)
    assert.deepEqual(errors, [])
    return
  }
  await page.goto('https://voice.test/')
  await page.getByTestId('ap-tab-voice').click()
  const dict = page.locator('.voice-dictionary')
  const search = dict.getByRole('searchbox')
  await search.waitFor()
  const button = name => dict.getByRole('button', { name, exact: true })
  const checkLayout = async width => {
    const bad = await dict.evaluate((el, width) => {
      const panel = el.closest('.ap-panel')
      const issues = []
      for (const node of [document.documentElement, panel, panel.querySelector('.ap-panel__body'), el]) {
        if (node.scrollWidth > node.clientWidth + 1) issues.push([node.className, node.scrollWidth, node.clientWidth])
      }
      for (const node of el.querySelectorAll('button,input,select,textarea')) {
        const r = node.getBoundingClientRect()
        if (r.right > width || r.left < 0 || (width < 560 && Math.min(r.height, r.width) < 40)) {
          issues.push([node.tagName, node.textContent, r.width, r.height])
        }
      }
      return issues
    }, width)
    assert.deepEqual(bad, [])
  }
  console.log('Chrome', browser.version(), '· GPU desativada · 100 regras em cada lista')
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 860 })
    for (const theme of ['dark-fun', 'light-fun']) {
      await page.evaluate(t => document.documentElement.dataset.theme = t, theme)
      await checkLayout(width)
      await search.focus()
      await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid')
      await search.fill('nome 97')
      assert.equal(await dict.locator('li').count(), 1)
      await search.clear()
      const times = await search.evaluate(async field => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        const results = []
        for (let i = 0; i < 10; i++) {
          for (const input of ['n', 'nome', 'nome 9', 'nome 97', '']) {
            const start = performance.now()
            setter.call(field, input)
            field.dispatchEvent(new Event('input', { bubbles: true }))
            await Promise.resolve()
            const list = field.closest('.voice-dictionary').querySelector('ul')
            list.getBoundingClientRect()
            if (list.children.length !== (input === 'nome 97' ? 1 : 5)) throw Error('Filtro fora de sincronia')
            results.push(performance.now() - start)
          }
        }
        return results.sort((a,b) => a-b)
      })
      console.log(width, theme, '· 50 mudanças até layout, ms · mediana', times[25].toFixed(2), 'p95', times[47].toFixed(2), 'máximo', times[49].toFixed(2))
      await button('Exemplo em prosa').click()
      assert.equal(await dict.locator('mark').textContent(), 'API local')
      await button('Exemplo de comando').click()
      assert.equal(await dict.locator('mark').textContent(), 'npm run api')
      await checkLayout(width)
      await button('Editar api').click()
      await checkLayout(width)
      await button('Descartar edição').click()
      await page.locator('.ap-panel__body').evaluate(el => el.scrollTop = 0)
      if (process.env.VOICE_SCREEN_DIR) await page.screenshot({ path: join(process.env.VOICE_SCREEN_DIR, width + '-' + theme + '.png') })
    }
  }
  await button('Editar api').click()
  await dict.getByLabel('O que escreve').fill('API pessoal')
  books[0].entries[0].preferred = 'Da outra janela'
  books[0].revision++
  await button('Salvar regra').click()
  await button('Salvar minha alteração').waitFor()
  await checkLayout(320)
  await button('Salvar minha alteração').click()
  await search.waitFor()
  assert.equal(books[0].entries[0].preferred, 'API pessoal')
  assert.equal(books[0].entries.length, 100)
  assert.deepEqual(errors, [])
}

try {
  await build({ root, logLevel: 'error', build: { outDir, emptyOutDir: true }, plugins: [{
    name: 'voice-fixture', enforce: 'pre', load(id) {
      if (id === join(root, 'src/main.tsx').replaceAll('\\', '/')) return fixture
    },
  }] })
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', args: ['--disable-gpu'],
  })
  try { await verify(browser) } finally { await browser.close() }
} finally { await rm(outDir, { recursive: true, force: true }) }
