// Dados inventados da coluna da direita, no mesmo dia do palco de uso diário (ver
// daily-use-fixtures.mjs): um acompanhamento, uma conversa lateral e uma tela de navegador.
import { browser } from './daily-use-stage.mjs'
import { NOW } from './daily-use-fixtures.mjs'

const at = minutes => new Date(NOW + minutes * 60_000).toISOString()
const say = (role, text) => ({ kind: role, message: { role, content: [{ type: 'text', text }] }, raw: {} })

export const progress = { title: 'Limite de requisições do checkout', updatedAt: at(-3), now: { title: 'Escrevendo a nota do changelog', detail: 'Português e inglês, no tom do site.' },
  tasks: [['Gancho antes de cada rota', 'done'], ['Contador por chave no Redis', 'done'], ['Teste de integração com o Redis fora do ar', 'in_progress'], ['Revisar corrida entre processos', 'pending'], ['Nota para o changelog', 'pending']].map(([name, status]) => ({ name, status })),
  waiting: ['Qual tom usar no changelog em inglês: o do português ou o do site?'] }

const side = { id: 's1', projectId: 1, engine: 'codex', status: 'idle', mode: 'native', cutAt: at(-30), files: 'read_only', question: 'O que muda para quem já usa a chave antiga?', openedAt: at(-28) }
// Longa o bastante para rolar em qualquer largura.
const talk = [say('user', side.question), say('assistant', 'Quem usa a chave antiga continua com o limite de 20 por minuto. O cabeçalho `Retry-After` diz quanto esperar, e a resposta 429 não conta como cobrança.'),
  ...Array.from({ length: 6 }, (_, i) => [say('user', `E no caso ${i + 1}, com duas chaves no mesmo cliente?`), say('assistant', `Caso ${i + 1}: cada chave tem o próprio contador.\n\n- A primeira segue até o limite dela.\n- A segunda começa do zero.\n- O painel mostra as duas somadas, com a cor da que estiver mais perto do teto.`)]).flat()]

const URLS = { page: 'https://homologacao.exemplo/checkout/pagamento?pedido=48213' }
export const screen = (more = {}) => ({ type: 'state', url: URLS.page, title: 'Checkout', loading: false, crashed: false, baton: { kind: 'free' }, viewport: { width: 480, height: 620 }, dialog: null, notices: [],
  lastAction: { text: 'Abriu a página do checkout', at: NOW - 60_000 }, sandbox: true, screen: 'column', pages: [{ id: 1, active: true, origin: 'https://homologacao.exemplo', title: 'Checkout' }], ...more })

// Um quadro de verdade: a página inventada, desenhada uma vez. `still` é o congelado da anotação.
let picture
async function frame(kind = 'frame') {
  picture ??= (async () => {
    const page = await browser.newPage(), data = await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 480, height: 620 }), x = c.getContext('2d')
      x.fillStyle = '#f6f7fb'; x.fillRect(0, 0, 480, 620); x.fillStyle = '#1d2b53'; x.fillRect(0, 0, 480, 56); x.fillStyle = '#fff'; x.font = '600 20px sans-serif'; x.fillText('Loja de exemplo', 20, 35)
      x.fillStyle = '#111'; x.font = '600 26px sans-serif'; x.fillText('Pagamento', 24, 110)
      for (let i = 0; i < 4; i++) { x.fillStyle = '#fff'; x.fillRect(24, 140 + i * 76, 432, 54); x.strokeStyle = '#c9cede'; x.strokeRect(24, 140 + i * 76, 432, 54) }
      x.fillStyle = '#2f6fed'; x.fillRect(24, 470, 432, 56); x.fillStyle = '#fff'; x.font = '600 18px sans-serif'; x.fillText('Pagar R$ 184,36', 160, 504)
      return c.toDataURL('image/jpeg', .85).split(',')[1]
    })
    await page.close()
    return Buffer.from(data, 'base64')
  })()
  const head = Buffer.from(JSON.stringify({ kind, seq: 1, width: 480, height: 620 })), size = Buffer.alloc(4), image = await picture
  size.writeUInt32BE(head.length)
  return Buffer.concat([size, head, image])
}

const BUTTON = { name: 'Pagar R$ 184,36', role: 'button', rect: { x: 24, y: 470, w: 432, h: 56 } }

/**
 * O que o palco precisa para a coluna: as leituras e a tela do navegador. `sent` junta o que a web
 * mandou à tela; `say` manda outro estado, e `hang` fecha o socket com o código.
 */
export function column({ side: hasSide = true, tab = true, state = {} } = {}) {
  const sent = [], live = {}
  return { sent, live, extra: {
    '/api/projects/1/progress': { progress, path: '' }, '/api/browser/tabs': { tabs: tab ? [{ projectId: 1, engine: 'codex' }] : [] },
    '/api/projects/1/side': { side: hasSide ? side : null, events: hasSide ? talk : [] }, '/api/projects/1/side/message': {},
    '/api/projects/1/terminals/codex/servers': { servers: [] }, '/api/projects/1/terminals/codex/browser': { ok: true },
  }, sockets: { '**/ws/browser/**': async ws => {
    live.say = more => ws.send(JSON.stringify(screen({ ...state, ...more })))
    live.hang = code => ws.close({ code })
    ws.onMessage(async m => {
      const msg = JSON.parse(m)
      sent.push(msg)
      if (msg.type === 'freeze' && msg.on) ws.send(await frame('still'))
      if (msg.type === 'pick') ws.send(JSON.stringify({ type: 'picked', id: msg.id, element: BUTTON }))
    })
    live.say()
    ws.send(await frame())
  } } }
}
