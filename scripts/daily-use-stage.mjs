// Palco dos ensaios de uso diário: serve uma distribuição pronta com dados sintéticos
// fixos, sem servidor, conta ou banco, e junta capturas e conferências.
import assert from 'node:assert/strict'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { NOW, responses, wire } from './daily-use-fixtures.mjs'
import { watchGestures } from './page-checks.mjs'

export const { values } = parseArgs({ options: { assets: { type: 'string' }, out: { type: 'string' }, capture: { type: 'boolean' }, only: { type: 'string' } } })
if (!values.assets || !values.out) throw Error('Informe --assets e --out.')
const assets = resolve(values.assets), out = resolve(values.out)
await mkdir(out, { recursive: true })

export const browser = await chromium.launch({ headless: true, args: ['--disable-gpu'], ...(process.env.CHROME_BIN && { executablePath: process.env.CHROME_BIN }) })
const unknown = new Set(), errors = []
let current

export async function open({ width = 1280, height = 860, theme = 'dark-fun', lng = 'pt-BR', touch = width < 700, go = true, full = false, prefs = {}, local = {}, extra = {}, sockets = {}, mic = false, timers = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1,
    serviceWorkers: 'block', locale: lng, timezoneId: 'America/Sao_Paulo' })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  current = page
  // O relógio do Playwright troca também setTimeout e rAF, e cada passo de animação custa vários disparos. Para medir
  // consumo (`timers`), só a data muda.
  if (timers) await page.addInitScript(now => { const Real = Date, shift = now - Real.now(); globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift) } static now() { return Real.now() + shift } } }, NOW)
  else await page.clock.setFixedTime(NOW)
  await watchGestures(page)
  const data = { ...responses(full), ...extra }, posts = []
  data['/api/prefs'] = { appearance: { theme, ...prefs } }
  await page.addInitScript(([lng, appearance, local]) => {
    localStorage.setItem('claudinei.locale', lng)
    localStorage.setItem('claudinei:appearance', JSON.stringify(appearance))
    localStorage.setItem('claudinei:sidebarWidth', '292')
    for (const [key, value] of Object.entries(local)) localStorage.setItem(key, value)
  }, [lng, data['/api/prefs'].appearance, local])
  // Microfone só existe em origem segura; para a aba Voz aparecer inteira, um de faz de conta.
  if (mic) await page.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { value: Object.assign(new EventTarget(), {
    getUserMedia: () => Promise.reject(new DOMException('ensaio', 'NotAllowedError')), getSupportedConstraints: () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: false }),
    enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'm1', label: 'Microfone de mesa com um nome bem comprido' }] }) }))
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/')) {
      const method = route.request().method(), body = /^(POST|PUT)$/.test(method) ? route.request().postDataJSON() : undefined
      if (body && method === 'POST') posts.push({ path, ...body })
      if (Object.hasOwn(data, path)) {
        // `$status` ensaia a falha; uma promessa que não resolve, a espera.
        const value = await (typeof data[path] === 'function' ? data[path](route.request().url(), body) : data[path])
        return route.fulfill(value?.$status ? { status: value.$status, json: { error: 'indisponível' } } : { json: value })
      }
      unknown.add(route.request().method() + ' ' + path)
      return route.fulfill({ json: [] })
    }
    const file = resolve(assets, path === '/' ? 'index.html' : '.' + path)
    if (file.startsWith(assets + sep)) try { await access(file); return route.fulfill({ path: file }) } catch { /* ausente */ }
    return route.fulfill({ status: 404, body: '' })
  })
  const sent = [], socket = {}
  await page.routeWebSocket('**/ws', ws => {
    socket.push = message => ws.send(JSON.stringify(message))
    ws.onMessage(m => { try { sent.push(JSON.parse(m)); socket.answer?.(sent.at(-1)) } catch { /* binário */ } })
    for (const message of wire(full)) ws.send(JSON.stringify(message))
  })
  for (const [at, serve] of Object.entries(sockets)) await page.routeWebSocket(at, serve)
  await page.goto('http://uso.invalid/')
  await page.locator('.sidebar :is(.term-card, .rail-row)').first().waitFor({ state: 'attached' })
  if (go) {
    if (touch) {
      await page.locator('.mobile-topbar button').first().click()
      // Com a gaveta ainda deslizando, o clique no cartão caía na estrela dele.
      await page.locator('.app.nav-open .sidebar').evaluate(e => Promise.all(e.getAnimations().map(a => a.finished)))
    }
    await page.locator('.term-card, .rail-row').and(page.locator(':has([title="API de pagamentos"]), [title^="API de pagamentos"]')).first().click()
    await page.locator('.engine-tab__main').filter({ hasText: 'Gestor' }).click()
    await page.locator('.chat-scroll .markdown').first().waitFor()
  }
  await page.waitForTimeout(500)
  return { page, context, sent, posts, socket }
}

// As formas de acionar um botão sem ponteiro: as teclas e o leitor de tela (um clique sem ponteiro).
export const GESTURES = { Enter: b => b.page().keyboard.press('Enter'), Espaço: b => b.page().keyboard.press('Space'), 'leitor de tela': b => b.evaluate(e => e.click()) }
export const named = name => card => card.getByRole('button', { name, exact: true })
export const answers = type => view => view.sent.filter(m => m.type === type).map(m => [m.requestId ?? m.toolUseId, m.decision].filter(Boolean).join(' '))
export const posted = (path, keep) => view => view.posts.filter(p => p.path === path && p.action !== 'list').map(keep)
export const replies = view => view.posts.filter(p => p.path === '/api/questions' && ['answer', 'dismiss'].includes(p.action)).map(p => p.action)
// A janela em que os pedidos mudam de lugar e nada decide.
export const settled = page => page.waitForFunction(() => !document.querySelector('[data-settling]'), null, { polling: 50 })

const shots = []
export async function shot(page, name) { await page.screenshot({ path: join(out, name + '.png') }); shots.push(name) }
export const drawer = page => page.locator('.mobile-topbar button').first().click().then(() => page.waitForTimeout(350))
export const checks = [], broken = []
// Todas as falhas de uma vez: comparar duas versões não pode parar na primeira.
export function ok(name, value, wanted = true) { try { assert.deepEqual(value, wanted) ; checks.push(name) } catch { broken.push(`${name}: ${JSON.stringify(value)} (esperado ${JSON.stringify(wanted)})`) } }

// Uma parte que para no meio conta como falha e não impede as outras. Poucas por vez: com
// dezenas de páginas abertas, o que falha é o tempo de abrir. `--only=texto` roda só as que o têm no nome.
let free = 14
const queue = []
async function turn(run) {
  if (!free) await new Promise(go => queue.push(go)); else free--
  try { return await run() } finally { const next = queue.shift(); if (next) next(); else free++ }
}
export const part = (name, run) => values.only && !name.includes(values.only) ? undefined : turn(run).catch(e => { broken.push(`${name}: parou em ${String(e.message).split('\n')[0]} ${(e.stack?.match(/verify-[\w-]+\.mjs:\d+/g) ?? []).at(-1) ?? ''}`) })

// Roda as partes (independentes: cada uma abre os seus contextos), relata tudo e fecha o navegador.
export async function run(parts) {
  try {
    await Promise.all(parts())
    if (errors.length) throw Error('Erros na página: ' + [...new Set(errors)].join(' | '))
    if (broken.length) { console.error(broken.map(b => '✗ ' + b).join('\n')); throw Error(`${broken.length} de ${broken.length + checks.length} conferências falharam`) }
    await writeFile(join(out, 'resumo.json'), JSON.stringify({ shots, checks, unknown: [...unknown] }, null, 2))
    console.log(shots.length, 'capturas em', out, '·', checks.length, 'conferências')
  } catch (error) {
    await current?.screenshot({ path: join(out, 'falha.png') }).catch(() => {})
    if (errors.length) console.error('Erros na página:', [...new Set(errors)].join(' | '))
    throw error
  } finally { await browser.close() }
}
