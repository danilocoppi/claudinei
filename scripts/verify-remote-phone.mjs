// Local production bundle, synthetic MediaStream and paired API, no real SSH or agent.
import { chromium, webkit } from 'playwright-core'
import assert from 'node:assert/strict'
import { resolve, sep } from 'node:path'
import { existsSync } from 'node:fs'

const root = resolve(process.argv[2] || 'web/dist')
const webkitPath = process.env.WEBKIT_PATH
const browser = webkitPath ? await webkit.launch({ executablePath: webkitPath }) :
  await chromium.launch({ channel: 'chrome', args: ['--disable-gpu', '--disable-software-rasterizer'] })
try {
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  page.setDefaultTimeout(8500)
  const errors = [], sent = [], parts = []
  const actions = []
  let phase = 'working'
  let offline = false
  page.on('pageerror', e => errors.push(e.message))
  const targets = ['a', 'b'].map((localId, i) => ({ localId, engine: 'codex', name: ['Claudinei', 'Projeto B'][i], status: 'working' }))
  const text = [
    '## Revisão da versão', '**Os testes passaram.** Confira o [relatório](docs/notas.md) e [a documentação](https://example.org/).',
    '| Verificação | Resultado |\n|---|---|\n| Interface | OK |\n| Servidor | OK |',
    '~~~sh\nnpm test -- --maxWorkers=8\n~~~',
    'Arquivo gerado · :codex-file-citation{path="docs/resumo.md" purpose="output"}',
  ].join('\n\n')
  await page.route('**/*', route => {
    const req = route.request()
    const { pathname, hostname } = new URL(req.url())
    assert.equal(hostname, 'phone.invalid')
    if (pathname === '/api/remote/phone') {
      const body = req.postDataJSON()
      assert((req.postDataBuffer()?.length ?? 0) < 65536)
      assert.equal(req.headers()['x-remote-token'], (body.action === 'pair' ? 'x' : 'y').repeat(43))
      if (body.action === 'pair') return route.fulfill({ json: { token: 'y'.repeat(43) } })
      if (body.action === 'read') {
        if (offline) return route.fulfill({ status: 503, json: {} })
        return route.fulfill({ json: {
          selected: body.id || 'a', targets, expires: Date.now() + 86400000, speech: true, revision: 2,
          controls: { turn: ['working', 'question', 'permission'].includes(phase) ? 101 : undefined, ready: ['full', 'done'].includes(phase),
            question: phase === 'question' ? { toolUseId: 'q1', questions: [
              { header: 'Teste', question: 'Qual cor?', multiSelect: false, options: [{ label: 'Azul', description: 'Primeira cor' }] },
            ] } : undefined,
            permission: phase === 'permission' ? { requestId: 'p1', tool: 'Bash', input: '{"command":"echo teste"}', expiresAt: Date.now() + 60000 } : undefined,
            canCompact: phase === 'full' || phase === 'done',
            context: { tokens: phase === 'done' ? undefined : 975019, window: 1000000, auto: 60,
              full: phase === 'full', compacting: phase === 'compacting', result: phase === 'done' ? 'done' : undefined },
            model: 'local', effort: 'auto', models: [{ id: 'local', name: 'Local' }], efforts: ['auto', 'high'] },
          lines: [{ role: 'user', text: 'Como ficou o projeto?', dictated: true }, { role: 'assistant', text }],
        } })
      }
      if (body.action === 'file') return route.fulfill({ body: 'Documento aberto', headers: { 'X-File-Kind': 'markdown' } })
      if (body.action === 'voice') {
        assert.equal(body.index, parts.length)
        parts.push(Buffer.from(body.data, 'base64'))
      }
      if (body.action === 'voiceResult') return route.fulfill({ json: { text: 'Minha mensagem' } })
      if (body.action === 'send') sent.push(body)
      if (body.action === 'question' || body.action === 'permission') {
        actions.push(body)
        phase = body.action === 'question' ? 'permission' : 'working'
      }
      if (body.action === 'interrupt' || body.action === 'compact') {
        actions.push(body)
        phase = body.action === 'interrupt' ? 'full' : 'compacting'
      }
      return route.fulfill({ json: {} })
    }
    const path = resolve(root, pathname === '/remote' ? 'index.html' : '.' + pathname)
    if (path.startsWith(root + sep) && existsSync(path)) return route.fulfill({ path })
    return route.fulfill({ status: 404, body: '' })
  })
  await page.addInitScript(() => {
    // Replace only the device. Exercise the app's own recorder, normalizer and WAV encoder.
    Object.defineProperty(navigator, 'mediaDevices', { value: { async getUserMedia() {
      const ctx = new AudioContext({ sampleRate: 16000 })
      const src = ctx.createOscillator()
      const dest = ctx.createMediaStreamDestination()
      src.connect(dest)
      src.start()
      await ctx.resume()
      window.testMic = dest.stream
      return dest.stream
    } } })
  })
  await page.goto('https://phone.invalid/remote#' + 'x'.repeat(43) + '.pt-BR')
  await page.locator('.rc-chat table').waitFor()
  assert.equal(await page.locator('.rc-chat h2').count(), 1)
  assert.equal(await page.locator('.rc-chat .copy-btn').count(), 1)
  assert.equal(await page.evaluate(() => location.hash), '')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  const tap = name => page.getByRole('button', { name, exact: true }).tap()
  await tap('a documentação')
  assert.equal(await page.locator('dialog a').getAttribute('href'), 'https://example.org/')
  await tap('Fechar')
  for (const label of ['relatório', 'resumo.md']) {
    await tap(label)
    await page.getByText('Documento aberto').waitFor()
    assert(await page.locator('dialog a[download]').count())
    if (process.env.SHOT && label === 'relatório') await page.screenshot({ path: process.env.SHOT.replace('.png','-popup.png') })
    await tap('Fechar')
  }
  await tap('Controles da sessão')
  assert.match(await page.locator('dialog').innerText(), /60%/)
  assert(await page.locator('dialog select').first().isDisabled())
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png','-controls.png') })
  await tap('Fechar')
  const draft = page.locator('textarea')
  await draft.fill('Rascunho de A')
  await page.locator('select').selectOption('b')
  await page.waitForFunction(() => document.querySelector('select').value === 'b')
  assert.equal(await draft.inputValue(), '')
  await page.locator('select').selectOption('a')
  await page.waitForFunction(() => document.querySelector('textarea').value === 'Rascunho de A')
  await tap('Parar o turno')
  await tap('Cancelar')
  assert.deepEqual(actions, [])
  await tap('Parar o turno')
  await page.locator('dialog').getByRole('button', { name: 'Parar o turno' }).tap()
  await page.getByText(/Contexto cheio/).waitFor()
  await tap('Compactar agora')
  await page.getByText('compactando o contexto…', { exact: true }).waitFor()
  assert(await page.getByLabel('Gravar áudio').isDisabled())
  assert.deepEqual(actions, [{ action: 'interrupt', id: 'a', turn: 101 }, { action: 'compact', id: 'a' }])
  phase = 'done'
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.getByText('Contexto compactado').waitFor()
  assert.equal(sent.length, 0)
  assert.equal(await draft.inputValue(), 'Rascunho de A')
  await tap('Continuar')
  await page.waitForFunction(() => !document.querySelector('[aria-label="Gravar áudio"]').disabled)
  assert.deepEqual(sent.splice(0), [{ action: 'send', id: 'a', text: 'Continuar' }])
  assert.equal(await draft.inputValue(), 'Rascunho de A')
  await draft.fill('')
  await tap('Gravar áudio')
  await page.getByLabel('Parar gravação').waitFor()
  await page.waitForTimeout(2000)
  await tap('Parar gravação')
  await page.waitForFunction(() => document.querySelector('textarea').value === 'Minha mensagem')
  assert.equal(sent.length, 0)
  assert.equal(await page.evaluate(() => window.testMic.getTracks()[0].readyState), 'ended')
  assert(parts.length > 1)
  const wav = Buffer.concat(parts)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(40), wav.length - 44)
  await page.locator('textarea').fill('Minha mensagem revisada')
  offline = true
  await page.locator('[role="alert"]').waitFor()
  offline = false
  await page.locator('[role="alert"]').waitFor({ state: 'hidden' })
  await tap('Enviar')
  await page.waitForFunction(() => document.querySelector('textarea').value === '')
  assert.deepEqual(sent, [{ action: 'send', id: 'a', text: 'Minha mensagem revisada', dictated: true }])
  await page.locator('select').selectOption('b')
  await page.waitForFunction(() => document.querySelector('select').value === 'b')
  await page.reload()
  await page.waitForFunction(() => document.querySelector('select')?.value === 'b')
  await page.setViewportSize({ width: 320, height: 460 })
  await page.waitForTimeout(300)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector('textarea').getBoundingClientRect().bottom <= innerHeight))
  phase = 'question'
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await tap('Responder')
  await page.getByText('Azul', { exact: true }).tap()
  await tap('Enviar respostas')
  await tap('Permissão')
  assert.match(await page.locator('dialog pre').innerText(), /echo teste/)
  await tap('Permitir uma vez')
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(actions.slice(2), [
    { action: 'question', id: 'b', toolUseId: 'q1', answers: { 'Qual cor?': 'Azul' } },
    { action: 'permission', id: 'b', requestId: 'p1', decision: 'once' },
  ])
  assert.deepEqual(errors, [])
  console.log(webkitPath ? 'WebKit' : 'Chrome', 'OK', parts.length, 'audio blocks', wav.length, 'bytes')
} finally { await browser.close() }
