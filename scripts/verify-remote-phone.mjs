// Local production bundle, synthetic MediaStream and paired API, no real SSH or agent.
import { chromium, webkit } from 'playwright-core'
import assert from 'node:assert/strict'
import { resolve, sep } from 'node:path'
import { existsSync,mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

const root = resolve(process.argv[2] || 'web/dist')
const webkitPath = process.env.WEBKIT_PATH
const browser = webkitPath ? await webkit.launch({ executablePath: webkitPath }) :
  await chromium.launch({ channel: 'chrome', args: ['--disable-gpu', '--disable-software-rasterizer'] })
// O QUE SE DECIDE PRECISA ESTAR À VISTA, como no chat: o foco fica no botão enquanto o pedido
// rola, e nenhum gesto decide lá fora. O primeiro só traz o pedido; decidir pede outro.
// Páginas próprias, com o estado pedido, ao lado do percurso completo de baixo.
const wrong = []
let right = 0
const check = (name, value, wanted = true) => { try { assert.deepEqual(value, wanted); right++ } catch { wrong.push(`${name}: ${JSON.stringify(value)} (esperado ${JSON.stringify(wanted)})`) } }
const long = '{"command":"' + 'echo teste && '.repeat(220) + 'true"}'
const ASK = {
  licença: { open: 'Permissão', card: 'dialog', button: 'Permitir uma vez', body: 'pre', once: [['permission', 'p1', 'once']], controls: { permission: { requestId: 'p1', tool: 'Bash', input: long, expiresAt: 4e12 } } },
  recusa: { open: 'Permissão', card: 'dialog', button: 'Negar', body: 'pre', once: [['permission', 'p1', 'deny']], controls: { permission: { requestId: 'p1', tool: 'Bash', input: long, expiresAt: 4e12 } } },
  pergunta: { open: 'Responder', card: 'dialog', button: 'Enviar respostas', body: '.qpanel__body', once: [['answer']], ready: d => d.locator('.qpanel__opt').first().click(),
    controls: { question: { transport: true, draftId: 'd1'.padEnd(64, 'x'), questionOwner: 'paired', toolUseId: 'q1', capabilities: { freeText: true }, questions: [{ header: 'Cor', question: 'Qual das opções vale para a versão de sexta-feira?', multiSelect: false,
      options: ['Azul', 'Verde', 'Amarelo', 'Roxo', 'Laranja'].map(label => ({ label, description: 'Explicação de quando a cor ' + label.toLowerCase() + ' faz sentido na tela.' })) }] } } },
  automação: { card: '.flow-answer', button: 'Aprovar', body: 'strong', once: [['workflow', 'e1', 'approve']], automations: ['e1', 'e2', 'e3'].map(run => ({ run, name: 'publicar', label: 'Publicar ' + run, title: 'Publicar a versão na homologação?', revision: 1, kind: 'approval' })) },
  parar: { open: 'Parar o turno', card: 'dialog', button: 'Parar o turno', body: 'p', once: [['interrupt', 101]], controls: { turn: 101 } },
}
async function remote(kind, width, height) {
  const ask = ASK[kind], phone = width < 1000, decided = []
  const page = await browser.newPage({ isMobile: phone, hasTouch: phone, viewport: { width, height } })
  page.setDefaultTimeout(6000)
  let over = false
  const q = ask.controls?.question
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url()), body = route.request().method() === 'POST' ? route.request().postDataJSON() : {}
    if (pathname === '/api/remote/phone/questions') { if (body.action !== 'receipt') decided.push([body.action]); over = true; return route.fulfill({ json: { operationId: body.operationId, state: 'confirmed' } }) }
    if (pathname === '/api/remote/phone') {
      if (body.action === 'pair') return route.fulfill({ json: { token: 'y'.repeat(43) } })
      if (body.action !== 'read') { decided.push([body.action, body.requestId ?? body.run ?? body.turn, body.decision ?? body.choice].filter(x => x !== undefined)); over = true; return route.fulfill({ json: {} }) }
      return route.fulfill({ json: { selected: 'a', targets: [{ localId: 'a', engine: 'codex', name: 'Claudinei', status: q && !over ? 'question' : 'working', blocked: !!ask.open && kind !== 'parar' && !over, questionOwner: 'paired', questionDraftId: q && !over ? q.draftId : undefined }], expires: Date.now() + 86400000, revision: 2,
        automations: over ? [] : ask.automations, controls: { ready: false, models: [], efforts: [], model: '', effort: '', ...(!over && ask.controls) }, lines: [{ role: 'user', text: 'Como ficou o projeto?' }, { role: 'assistant', text: 'Tudo pronto.\n\n'.repeat(8) }] } })
    }
    const path = resolve(root, pathname === '/remote' ? 'index.html' : '.' + pathname)
    return path.startsWith(root + sep) && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: '' })
  })
  await page.goto('https://phone.invalid:9196/remote#' + 'x'.repeat(43) + '.pt-BR')
  const press = el => phone ? el.tap() : el.click()
  if (ask.open) await press(page.getByRole('button', { name: ask.open, exact: true }))
  else for (const s of [page.locator('.rc-flow > summary'), page.locator('.rc-flow details > summary').first()]) await press(s)
  const card = page.locator(ask.card).first(), button = card.getByRole('button', { name: ask.button, exact: true })
  await button.waitFor()
  await settled(page)
  await ask.ready?.(card)
  return { page, ask, card, button, decided, press }
}
const settled = page => page.waitForFunction(() => !document.querySelector('[data-settling]'), null, { polling: 50 })
const settling = page => page.evaluate(() => !!document.querySelector('[data-settling]'))
const focused = b => b.evaluate(e => document.activeElement === e)
// O alvo e um pedaço do pedido, dentro do que a rolagem mostra.
const facing = (b, body) => {
  const style = document.createElement('style'); style.textContent = '.rc * { pointer-events: auto !important }'; document.head.append(style)
  const scroller = e => { for (let n = e.parentElement; n; n = n.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(n).overflowY)) return n.getBoundingClientRect(); return { top: 0, bottom: innerHeight } }
  const at = (e, least) => { const r = e.getBoundingClientRect(), box = scroller(e), a = Math.max(r.top, box.top, 0), z = Math.min(r.bottom, box.bottom, innerHeight); return z - a >= least && e.contains(document.elementFromPoint(r.left + Math.min(r.width / 2, 40), (a + z) / 2)) }
  const all = [at(b, b.offsetHeight * .9), at(b.closest('dialog, .flow-answer').querySelector(body), 12)]
  style.remove()
  return all
}
// Rola só o que envolve o pedido, até o alvo sair de vista. O foco não muda.
const away = async (page, b, body) => {
  for (const end of [0, 1e6]) {
    await b.evaluate((e, end) => { for (let n = e.parentElement; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowY)) n.scrollTop = end }, end)
    await page.waitForTimeout(80)
    if (!(await b.evaluate(facing, body))[0]) break
  }
  return [(await b.evaluate(facing, body))[0], await focused(b)]
}
const KEYS = { Enter: b => b.page().keyboard.press('Enter'), Espaço: b => b.page().keyboard.press('Space'), 'leitor de tela': b => b.evaluate(e => e.click()) }
async function offstage(kind, gesture, width, height) {
  const name = `${kind}, ${gesture}, ${width}x${height}`, { page, ask, button, decided } = await remote(kind, width, height)
  await button.focus()
  const gone = await away(page, button, ask.body)
  // Onde o pedido inteiro cabe na tela, não há o que esconder: ali vale o uso normal.
  if (gone[0]) { await KEYS[gesture](button); await page.waitForTimeout(200); check(name + ': cabe inteiro, e o primeiro gesto decide', decided, ask.once); return page.close() }
  check(name + ': o ensaio tira o alvo de vista com o foco nele', gone, [false, true])
  await KEYS[gesture](button)
  await page.waitForTimeout(60)
  check(name + ': o primeiro gesto não decide', decided, [])
  check(name + ': e traz o pedido, com o foco no lugar', [await button.evaluate(facing, ask.body).catch(() => null), await focused(button).catch(() => null)], [[true, true], true])
  if (await button.count()) await KEYS[gesture](button)
  const close = await settling(page)
  if (close) check(name + ': o segundo, colado no primeiro, também não', decided, [])
  await settled(page)
  if (close) await KEYS[gesture](button)
  await page.waitForTimeout(200)
  check(name + ': com o pedido à vista, um novo gesto decide', decided, ask.once)
  if (gesture !== 'leitor de tela') await KEYS[gesture](button)
  await page.waitForTimeout(150)
  check(name + ': e uma vez só', decided, ask.once)
  await page.close()
}
// À vista nada muda, com o dedo ou o teclado; e o pedido que acaba de abrir não recebe o toque que o abriu.
async function usual(kind, width, height) {
  const { page, ask, button, decided, press } = await remote(kind, width, height)
  await button.scrollIntoViewIfNeeded()
  if (width === 320) { await button.focus(); await page.keyboard.press('Enter') } else await press(button)
  await page.waitForTimeout(200)
  check(`${kind} ${width}x${height}: à vista, o primeiro gesto decide uma vez`, decided, ask.once)
  await page.close()
}
async function twice() {
  for (const kind of ['licença', 'parar']) {
    const { page, ask, decided, button } = await remote(kind, 390, 844)
    await page.getByRole('button', { name: 'Fechar', exact: true }).or(page.getByRole('button', { name: 'Cancelar', exact: true })).first().tap()
    await page.locator('dialog').waitFor({ state: 'hidden' })
    // O segundo toque de um duplo, já com o pedido aberto debaixo do dedo.
    await page.getByRole('button', { name: ask.open, exact: true }).tap()
    await button.evaluate(e => e.click())
    check(kind + ': o toque que abre não decide', decided, [])
    await settled(page)
    await page.keyboard.press('Escape')
    await page.locator('dialog').waitFor({ state: 'hidden' })
    const box = await page.getByRole('button', { name: ask.open, exact: true }).boundingBox()
    for (const wait of [110, 300]) { await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); await page.waitForTimeout(wait) }
    check(kind + ': dois toques no mesmo lugar abrem o pedido, e ele continua aberto', [decided, await page.locator('dialog').count()], [[], 1])
    await page.close()
  }
  const { page, ask, button, decided } = await remote('licença', 320, 460)
  await button.focus()
  await away(page, button, ask.body)
  for (let i = 0; i < 12; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(60) }
  await page.keyboard.up('Enter')
  check('tecla presa: traz o pedido e não decide ao repetir', decided, [])
  await page.close()
}
// Com pouca altura, a resposta escrita continua no lugar e sai com Enter só quando à vista.
async function written(width, height) {
  const name = `resposta escrita ${width}x${height}`, { page, card, decided } = await remote('pergunta', width, height)
  await card.locator('.qpanel__opt').last().tap()
  const field = card.locator('.qpanel__free')
  await field.pressSequentially('só na')
  const gone = await away(page, field, '.qpanel__body')
  await page.keyboard.press('Enter')
  check(name + ': fora da vista, Enter só volta ao campo', [gone, decided, await field.inputValue(), (await field.evaluate(facing, '.qpanel__body'))[0]], [[false, true], [], 'só na', true])
  await settled(page)
  await page.keyboard.type(' sexta')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  check(name + ': à vista, envia uma vez', decided, [['answer']])
  await page.close()
}
async function sight() {
  const jobs = [...Object.keys(ASK).flatMap(kind => Object.keys(KEYS).flatMap(key => [[320, 460], [390, 340], [1280, 420]].map(([w, h]) => [`${kind} ${key} ${w}x${h}`, () => offstage(kind, key, w, h)]))),
    ...Object.keys(ASK).flatMap(kind => [[320, 640], [390, 844], [1280, 860]].map(([w, h]) => [`${kind} ${w}`, () => usual(kind, w, h)])),
    ...[[320, 460], [390, 340]].map(([w, h]) => [`escrita ${w}`, () => written(w, h)]), ['duas vezes', twice]]
  await Promise.all(Array.from({ length: 10 }, async () => { for (let job; (job = jobs.shift());) await job[1]().catch(e => wrong.push(`${job[0]}: parou em ${String(e.message).split('\n')[0]}`)) }))
  if (wrong.length) console.error(wrong.map(w => '✗ ' + w).join('\n'))
  console.log('À vista:', wrong.length, 'de', right + wrong.length, 'conferências falharam')
  assert.equal(wrong.length, 0)
}
try {
  if (process.argv.includes('--sight')) { await sight(); process.exitCode = 0 } else {
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  page.setDefaultTimeout(8500)
  const errors = [], sent = [], parts = []
  const actions = []
  const images=mkdtempSync(resolve(tmpdir(),'perguntas-qr-'))
  const submissions=[]
  let uploads=0, rejected=false, revoked=false
  const png=Buffer.from(await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=96
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#06786c'
    ctx.fillRect(0,0,96,96)
    ctx.fillStyle='#fff'
    ctx.font='bold 35px sans-serif'
    ctx.fillText('API',18,60)
    return canvas.toDataURL().split(',')[1]
  }),'base64')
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
    if (pathname === '/api/remote/phone/questions'){
      assert.equal(req.headers()['x-remote-token'],'y'.repeat(43))
      if(req.headers()['x-question']){
        uploads++
        assert.equal(JSON.parse(decodeURIComponent(req.headers()['x-question'])).binding.id,'b')
        assert.deepEqual(req.postDataBuffer(),png)
        if(revoked) return route.fulfill({status:403,json:{}})
        if(uploads===1) return route.abort()
        return route.fulfill({status:201,json:{name:'foto.png',id:'opaque'}})
      }
      const body=req.postDataJSON()
      submissions.push(body)
      phase='working'
      return route.fulfill({status:rejected?409:200,json:{operationId:body.operationId,state:rejected?'rejected':'confirmed'}})
    }
    if (pathname === '/api/remote/phone') {
      const body = req.postDataJSON()
      assert((req.postDataBuffer()?.length ?? 0) < 65536)
      assert.equal(req.headers()['x-remote-token'], (body.action === 'pair' ? 'x' : 'y').repeat(43))
      if (body.action === 'pair') return route.fulfill({ json: { token: 'y'.repeat(43) } })
      if (body.action === 'read') {
        if(revoked) return route.fulfill({status:401,json:{}})
        const media=phase.startsWith('media')
        const draftId=media?phase.padEnd(64,'x'):undefined
        targets[0].questionOwner='paired'
        Object.assign(targets[1],{questionDraftId:draftId,questionOwner:'paired',status:media?'question':'working',blocked:media})
        if (offline) return route.fulfill({ status: 503, json: {} })
        return route.fulfill({ json: {
          selected: body.id || 'a', targets, expires: Date.now() + 86400000, speech: true, revision: 2,
          controls: { turn: ['working', 'question', 'permission'].includes(phase) ? 101 : undefined, ready: ['full', 'done'].includes(phase),
            question: media ? {transport:true,draftId,questionOwner:'paired',toolUseId:phase,
              capabilities:{freeText:true,files:true,dictation:true},questions:[{
                header:'Teste',question:'Que ajuste fazer?',multiSelect:false,options:[]}]
            } : phase === 'question' ? { toolUseId: 'q1', questions: [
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
      if (body.action === 'voiceResult') return route.fulfill({ json: { text: 'Minha mensagem',changes:[] } })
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
  await page.goto('https://phone.invalid:9196/remote#' + 'x'.repeat(43) + '.pt-BR')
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
  const media=async name=>{
    phase=name
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await tap('Responder')
    await page.locator('.qpanel__free').waitFor()
  }
  const initialBlocks=parts.length
  parts.length=0
  await media('media1')
  const question=page.locator('.qpanel')
  const press=name=>question.getByRole('button',{name,exact:true}).tap()
  await press('Gravar áudio')
  await page.waitForTimeout(1200)
  await press('Parar gravação')
  await page.waitForFunction(()=>document.querySelector('.qpanel__free')?.value==='Minha mensagem')
  assert(parts.length>0)
  const photo={name:'foto.png',mimeType:'image/png',buffer:png}
  await question.locator('input[capture]').setInputFiles(photo)
  await press('Tentar de novo')
  await question.locator('img').waitFor().catch(async error=>{
    console.log('Falha de prévia',uploads,await question.innerText())
    throw error
  })
  for(const [width,height] of [[320,640],[390,844],[768,1024],[768,320],[390,340]]){
    await page.setViewportSize({width,height})
    await question.locator('textarea').focus()
    await question.locator('textarea').scrollIntoViewIfNeeded()
    assert(await question.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.screenshot({path:resolve(images,width+'x'+height+'.png')})
    for(const el of [question.locator('textarea'),question.locator('.qpanel__actions button').last()]){
      await el.scrollIntoViewIfNeeded()
      assert(await el.evaluate(e=>{
        const b=e.getBoundingClientRect()
        return b.height>=40 && e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
      }))
    }
  }
  assert.equal(submissions.length,0)
  await press('Enviar respostas')
  await page.locator('.qpanel').waitFor({state:'hidden'})
  assert.deepEqual(submissions[0].answers,[{picked:[],text:'Minha mensagem',dictated:true,files:['opaque']}])
  rejected=true
  await media('media2')
  await question.locator('textarea').fill('Outra janela')
  await press('Enviar respostas')
  await page.locator('.qpanel').waitFor({state:'hidden'})
  await page.getByRole('button',{name:'Copiar o que escrevi'}).waitFor()
  assert.equal(submissions.length,2)
  rejected=false
  await media('media3')
  await press('Responder pelo chat')
  await page.locator('.qpanel').waitFor({state:'hidden'})
  assert.equal(submissions.at(-1).action,'dismiss')
  await media('media4')
  revoked=true
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await page.locator('.qpanel').waitFor({state:'hidden'})
  assert.equal(submissions.length,3)
  console.log('Anexos, áudio, recusa, dispensa e revogação',images)
  assert.deepEqual(errors, [])
  await page.close()
  await sight()
  console.log(webkitPath ? 'WebKit' : 'Chrome', 'OK', initialBlocks, 'audio blocks,', parts.length, 'question blocks,', wav.length, 'bytes')
  }
} finally { await browser.close() }
