// O celular pareado, com estado inventado: três terminais, conversa longa e cada situação que o
// operador precisa reconhecer. Sem servidor, conta ou QR de verdade.
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { browser, values } from './daily-use-stage.mjs'

const root = resolve(values.assets), OWNER = 'pareado'.padEnd(64, 'x')
const names = ['API de pagamentos', 'Loja web', 'Site de documentação e notas de versão']
const talk = [['user', 'Como ficou o limite de requisições?'], ['assistant', 'O limite está **pronto**: 20 por minuto por chave.\n\n- A resposta 429 traz `Retry-After`.\n- O contador fica no Redis.\n\nVeja o [relatório](docs/limite.md).'],
  ...Array.from({ length: 8 }, (_, i) => [['user', `E com ${i + 2} chaves ao mesmo tempo?`], ['assistant', `Com ${i + 2} chaves, cada uma conta sozinha. O painel soma as duas e mostra a que estiver mais perto do teto, então dá para ver antes de bater.`]]).flat()].map(([role, text]) => ({ role, text }))
const question = { transport: true, draftId: 'd1'.padEnd(64, 'x'), questionOwner: OWNER, toolUseId: 'q1', capabilities: { freeText: true }, questions: [{ header: 'Tom', question: 'O changelog em inglês segue qual tom?', multiSelect: false, options: ['Do português', 'Do site'].map(label => ({ label, description: '' })) }] }
const permission = { requestId: 'p1', tool: 'Bash', input: '{"command":"npm run test:integration"}', expiresAt: 4e12 }

/** `situation` muda por chamada: `{ offline, ask: { b: 'question' }, working, queue }`. */
export async function phone({ width = 390, height = 844, theme = 'dark-fun', lng = 'pt-BR', situation = {}, media = true, speech = true, before } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1000, hasTouch: width < 1000, serviceWorkers: 'block', locale: lng, timezoneId: 'America/Sao_Paulo' })
  const page = await context.newPage(), posts = [], errors = [], now = { ...situation }
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(([lng, theme]) => { localStorage.setItem('claudinei.locale', lng); localStorage.setItem('claudinei:appearance', JSON.stringify({ theme })) }, [lng, theme])
  // `before` roda na página antes do aplicativo, para ensaiar o que o navegador de mesa não faz.
  if (before) await page.addInitScript(before({ evaluate: f => `(${f})()` }))
  await page.route('**/*', route => {
    const request = route.request(), { pathname } = new URL(request.url())
    if (pathname === '/api/remote/phone') {
      if (now.offline) return route.abort()
      const body = request.postDataJSON()
      if (body.action === 'pair') return route.fulfill({ json: { token: 'y'.repeat(43) } })
      if (body.action !== 'read') {
        posts.push(body)
        if (body.action === 'permission' || body.action === 'question') now.ask = {}
        const json = body.operationId ? { operationId: body.operationId, state: now.receipt ?? 'confirmed' } : {}
        return now.slow ? new Promise(go => setTimeout(go, now.slow)).then(() => route.fulfill({ json })) : route.fulfill({ json })
      }
      const ids = ['a', 'b', 'c'], selected = ids.includes(body.id) ? body.id : 'a', ask = now.ask?.[selected]
      const targets = ids.map((localId, i) => ({ localId, engine: i === 1 ? 'claude' : 'codex', name: names[i], questionOwner: OWNER, conversationRevision: 'r' + localId, decisionRevision: 'd' + localId,
        status: now.ask?.[localId] === 'question' ? 'question' : now.ask?.[localId] ? 'permission' : (now.working ?? ['a']).includes(localId) ? 'working' : 'idle', blocked: !!now.ask?.[localId],
        ...(now.ask?.[localId] === 'question' && { questionDraftId: question.draftId, questionExpires: 4e12 }), ...(now.ask?.[localId] === 'permission' && { permissionRef: 'p1', permissionExpires: 4e12 }) }))
      return route.fulfill({ json: { selected, targets, expires: Date.now() + 8 * 3_600_000, serverNow: Date.now(), revision: 1, speech, media,
        controls: { ready: !(now.working ?? ['a']).includes(selected), canCompact: !(now.working ?? ['a']).includes(selected), turn: (now.working ?? ['a']).includes(selected) ? 101 : undefined, model: 'gpt-demo', effort: 'auto', models: [{ id: 'gpt-demo', name: 'GPT Demo' }], efforts: ['auto', 'high'],
          context: { tokens: 128_000, window: 400_000, auto: 80, full: false, compacting: !!now.compacting }, ...(ask === 'question' && { question }), ...(ask === 'permission' && { permission }) },
        lines: selected === 'a' ? [...talk, ...(now.more ?? [])] : [{ role: 'assistant', text: `Conversa de ${names[ids.indexOf(selected)]}.` }] } })
    }
    if (pathname.startsWith('/api/')) return route.fulfill({ json: {} })
    const path = resolve(root, pathname === '/remote' ? 'index.html' : '.' + pathname)
    return path.startsWith(root + sep) && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: '' })
  })
  await page.goto('https://celular.invalid/remote#' + 'x'.repeat(43) + '.' + lng)
  await page.locator('.rc-chat article').first().waitFor()
  await page.waitForTimeout(300)
  const sync = async () => { await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await page.waitForTimeout(350) }
  return { page, context, posts, errors, now, sync }
}
