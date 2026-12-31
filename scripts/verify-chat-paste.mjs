// node scripts/verify-chat-paste.mjs — Chrome headless isolado, sem servidor ou dados externos.
// O jsdom não executa a colagem nativa nem mantém a pilha de desfazer do textarea.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web', import.meta.url))
const outDir = await mkdtemp(join(tmpdir(), 'claudinei-paste-'))
const fixture = `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { RemoteComposer } from './components/RemoteComposer'
  import './components/remote.css'
  import { ChatInput } from './components/ChatInput'
  import { useStore } from './store'
  import { connectWs } from './ws'
  import { WsContext } from './wsContext'
  import { detectPasteCredentials, PASTE_SCAN_LIMIT } from './pasteCredentials'
  import i18n from './i18n'
  import './styles.css'

  window.scan = detectPasteCredentials
  window.limit = PASTE_SCAN_LIMIT
  const lang = new URLSearchParams(location.search).get('phone')
  void i18n.changeLanguage(lang || 'pt-BR')
  function Phone() {
    const [draft, change] = React.useState({ text: '' })
    const unexpected = () => { throw new Error('envio sem confirmação') }
    return <main className="rc rc-phone">
      <header>Claudinei</header><select><option>Projeto de teste</option></select>
      <div className="rc-chat"/>
      <RemoteComposer draft={draft} change={change} disabled={false} send={unexpected} request={unexpected} speech={false}/>
    </main>
  }
  const s = { localId: 's', projectId: 1, engine: 'claude', status: 'idle', engineSessionId: 'c', updatedAt: 'x' }
  useStore.setState({ sessions: { s }, activeLocalId: 's', view: 'chat' })
  createRoot(document.getElementById('root')).render(
    lang ? <Phone/> : <WsContext.Provider value={connectWs(() => {})}><ChatInput localId="s" disabled={false} /></WsContext.Provider>
  )
`

async function verify(browser) {
  const page = await browser.newPage({ permissions: ['clipboard-write'], viewport: { width: 920, height: 660 } })
  page.setDefaultTimeout(5000)
  const value = 'ghp' + '_' + 'c3D8aB'.repeat(6)
  const requests = [], messages = [], logs = [], errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', entry => logs.push(entry.text()))
  await page.routeWebSocket('**/ws', ws => ws.onMessage(data => messages.push(data.toString())))
  await page.route('**/*', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/' || /^\/assets\/[\w.-]+$/.test(path)) {
      return route.fulfill({ path: join(outDir, path === '/' ? 'index.html' : path) })
    }
    requests.push(request.url(), request.postData() ?? '')
    return route.fulfill({ json: {} })
  })
  await page.goto('https://paste.test/')
  const field = page.getByRole('textbox')
  const alert = page.getByRole('alert')
  async function pasteWithoutText(image) {
    const old = await field.inputValue()
    await page.evaluate(async image => {
      const blob = image
        ? await new Promise(r => document.createElement('canvas').toBlob(r, 'image/png'))
        : new Blob(['<br>'], { type: 'text/html' })
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
    }, image)
    await field.press('Control+v')
    assert.equal(await page.locator('.paste-review').count(), 0)
    assert.equal(await field.inputValue(), old)
    assert(await field.evaluate(el => el === document.activeElement))
  }
  const paste = async (text, shortcut = 'Control+v') => {
    await page.evaluate(s => navigator.clipboard.writeText(s), text)
    await field.press(shortcut)
    await alert.waitFor()
    assert.equal(await page.evaluate(s => document.body.innerHTML.includes(s), value), false)
    assert.equal((await field.inputValue()).includes(value), false)
  }
  await field.focus()
  await pasteWithoutText(false)
  await page.evaluate(secret => {
    window.leaked = false
    const check = text => { if (text?.includes(secret)) window.leaked = true }
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) { check(k); check(v); save.call(this, k, v) }
    document.addEventListener('input', event => check(event.target.value), true)
  }, value)

  await page.keyboard.insertText('antes')
  await paste(value)
  assert.equal(await field.inputValue(), 'antes')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancelar')
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid')
  await page.keyboard.press('Escape')
  await field.press('Control+z')
  assert.equal(await field.inputValue(), '')
  await field.press('Control+Shift+z')
  assert.equal(await field.inputValue(), 'antes')

  for (const key of ['Control+v', 'Control+Shift+v']) {
    await paste('linha de teste\n'.repeat(900) + value, key)
    await page.keyboard.press('Escape')
    assert.equal(await field.inputValue(), 'antes')
  }
  await field.press('Control+s')
  const stash = await page.evaluate(() => JSON.parse(localStorage.getItem('claudinei:stash')))
  assert.equal(stash['1:claude'][0].text, 'antes')
  assert.equal(await field.inputValue(), '')
  // O beforeinput seguinte não pode transformar Ctrl+Shift+V em upload.
  const log = 'mensagem comum de teste\n'.repeat(900)
  await page.evaluate(s => navigator.clipboard.writeText(s), log)
  await field.press('Control+Shift+v')
  assert.equal((await field.inputValue()).length, log.length)
  await field.fill('📎 teste fim')
  await field.evaluate(el => el.setSelectionRange(3, 8))
  await paste('início\n' + value + '\nfinal')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  const clean = '📎 início\n\nfinal fim'
  assert.equal(await field.inputValue(), clean)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('claudinei:drafts')).s), clean)
  await field.press('Control+z')
  assert.equal(await field.inputValue(), '📎 teste fim')
  await field.press('Control+Shift+z')
  assert.equal(await field.inputValue(), clean)
  assert.equal(messages.length, 0)
  await field.press('Enter')
  await page.waitForFunction(() => document.querySelector('textarea').value === '')
  assert.equal(messages.length, 1)
  assert.equal(JSON.parse(messages[0]).text, clean)
  assert.equal(requests.some(item => item.includes('/api/')), false)
  assert.equal([...requests, ...messages, ...logs, ...errors].some(item => item.includes(value)), false)
  assert.equal(await page.evaluate(() => window.leaked), false)
  assert.equal(errors.length, 0)

  for (const [width, lang] of [[320, 'pt-BR'], [390, 'es'], [1280, 'en']]) {
    await page.setViewportSize({ width, height: width === 320 ? 500 : 740 })
    await page.goto('https://paste.test/?phone=' + lang)
    await field.fill('🙂abc fim')
    await pasteWithoutText(true)
    await pasteWithoutText(false)
    await field.evaluate(el => el.setSelectionRange(2, 5))
    const text = 'opa ' + value + ' aqui'
    // Evento nativo cancelável, como nos teclados que não geram paste.
    const blocked = await field.evaluate((el, data) => !el.dispatchEvent(new InputEvent('beforeinput', {
      bubbles: true, cancelable: true, inputType: 'insertFromPaste', data,
    })), text)
    assert(blocked)
    await alert.waitFor()
    assert.equal(await field.inputValue(), '🙂abc fim')
    assert.equal((await alert.innerText()).includes(value), false)
    const geometry = await page.evaluate(() => {
      const warning = document.querySelector('.paste-review')
      const rect = warning.getBoundingClientRect()
      const buttons = [...warning.querySelectorAll('button')]
      return { minHeight: Math.min(...buttons.map(b => b.offsetHeight)), width: rect.width,
        fits: rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
          warning.scrollWidth <= warning.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
          document.querySelector('.rc-compose form').getBoundingClientRect().bottom <= innerHeight,
        cancel: document.activeElement === buttons[0] }
    })
    console.log('Celular', width, lang, geometry)
    if (process.env.PASTE_SCREEN_DIR) await page.screenshot({ path: join(process.env.PASTE_SCREEN_DIR, width + '.png') })
    assert(geometry.fits && geometry.cancel && geometry.minHeight >= 40)
    await page.locator('.paste-review button').nth(1).click()
    assert.equal(await field.inputValue(), '🙂opa  aqui fim')
    await field.press('Control+z')
    assert.equal(await field.inputValue(), '🙂abc fim')
    await paste(text)
    await page.keyboard.press('Escape')
    assert.equal(await field.inputValue(), '🙂abc fim')
    assert.equal(await page.locator('.paste-review').count(), 0)
    await page.evaluate(() => navigator.clipboard.writeText('comum'))
    await field.press('Control+v')
    assert((await field.inputValue()).includes('comum'))
    assert.equal(await page.locator('.paste-review').count(), 0)
  }
  assert.equal(errors.length, 0)
  assert.equal(messages.length, 1)
  assert.equal(requests.some(item => item.includes('/api/')), false)
  assert.equal([...requests, ...messages, ...logs].some(item => item.includes(value)), false)
  if (process.argv.includes('--fields')) return
  const times = await page.evaluate(() => {
    const text = 'Mensagem comum do chat, versao 2. '.repeat(35_000).slice(0, 1024 * 1024)
    const samples = []
    for (let i = 0; i < 11; i++) {
      const start = performance.now()
      const result = window.scan(text)
      samples.push(performance.now() - start)
      if (result.partial || result.text !== text || result.ranges.length) throw Error('análise inesperada')
    }
    return samples.sort((a, b) => a - b)
  })
  console.log('Chrome', browser.version(), '· colagem, foco, desfazer, refazer, rascunho, Ctrl+S, HTTP, WS e console OK')
  console.log('1 MiB ASCII · 11 amostras · mediana', times[5].toFixed(2), 'ms · máximo', times[10].toFixed(2), 'ms')
  const limits = await page.evaluate(() => {
    const results = []
    for (const pattern of [
      '2026-01-04T12:34:45.000Z Worker started worker task request_id=42 \n',
      'eyJ-', '://h:', 'a=b:', 'password=$(', 'password=xxx,', 'password=/' + '/'.repeat(200),
    ]) {
      const text = pattern.repeat(Math.ceil(window.limit / pattern.length)).slice(0, window.limit)
      const samples = []
      for (let i = 0; i < 3; i++) {
        const start = performance.now()
        const result = window.scan(text)
        samples.push(Math.round(performance.now() - start))
        if (pattern.startsWith('2026') && (result.partial || result.ranges.length)) throw Error('log comum retido')
      }
      results.push([pattern.slice(0, 13), ...samples])
    }
    return { bytes: window.limit, ms: results }
  })
  console.log(limits)
}

try {
  await build({
    root, logLevel: 'error', build: { outDir, emptyOutDir: true },
    plugins: [{ name: 'paste-fixture', enforce: 'pre', load(id) {
      if (id === join(root, 'src/main.tsx').replaceAll('\\', '/')) return fixture
    } }],
  })
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', args: ['--disable-gpu'],
  })
  try { await verify(browser) } finally { await browser.close() }
} finally { await rm(outDir, { recursive: true, force: true }) }
