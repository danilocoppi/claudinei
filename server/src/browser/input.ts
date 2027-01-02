import {operatorStep} from './steps.js'
// A entrada do operador pela tela do navegador: a validação das mensagens da web
// (`BrowserClientMsg`) e o mapeamento para o mouse e o teclado do Playwright.
// Clique, rolagem, tecla, texto, barra de endereço, histórico e diálogo tomam o
// bastão na hora; mover o mouse não toma, e só passa com o bastão de um operador,
// até 20 por segundo por socket. `visible`, `resize` e `freeze` são do socket
// (mexem nos espectadores), não da página: aqui não fazem nada.
import { screenChoice, type BrowserClientMsg, type BrowserModifiers } from '../../../shared/browser.js'
import type { Actor, TerminalTab } from './terminal-tab.js'
import { TEXTS } from './types.js'

/** Teto do `text` (colar e composição) e da resposta do `prompt`. */
const TEXT_MAX = 10_000
/** Teto da URL digitada na barra de endereço. */
const URL_MAX = 8_192
/** Teto do `key` e do `code` (o nome mais longo do Playwright tem bem menos). */
const KEY_MAX = 64
/** Coordenadas e deltas: px CSS do viewport (até 1920×1200), com folga para arrastar fora da tela. */
const COORD_MAX = 100_000
/** O `resize` chega em px CSS da coluna; o grampo de 320×240..1920×1200 é dos espectadores. */
const SIZE_MAX = 16_384
/** Movimentos de mouse por segundo, por socket. */
export const MOVES_PER_SECOND = 20
/** Teclas que o Playwright recusa ("Unknown key"): a web as manda na composição e em teclados mortos. */
const REFUSED_KEYS = new Set(['Unidentified', 'Dead', 'Process'])

const PHASES = new Set(['down', 'up', 'move'])
const BUTTONS = new Set(['left', 'middle', 'right'])
const HISTORY = new Set(['back', 'forward', 'reload'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const coord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= COORD_MAX
const size = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= SIZE_MAX
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
/** Modificador: ausente conta como solto; presente tem de ser booleano. */
const flag = (v: unknown): boolean | null => (v === undefined ? false : typeof v === 'boolean' ? v : null)

/** A mensagem da web validada (tipos e faixas), só com os campos conhecidos; inválida → null. */
export function parseClientMessage(raw: string): BrowserClientMsg | null {
  let m: unknown
  try { m = JSON.parse(raw) } catch { return null }
  if (!isObj(m) || typeof m.type !== 'string') return null
  const mods: BrowserModifiers = {}
  if (m.type === 'wheel' || m.type === 'pointer') {
    for (const key of ['alt','ctrl','meta','shift'] as const) {
      if (m[key] === undefined) continue
      if (typeof m[key] !== 'boolean') return null
      mods[key] = m[key]
    }
  }
  switch (m.type) {
    case 'blur': case 'fit': return { type: m.type }
    case 'composition': return typeof m.active === 'boolean' ? { type:'composition', active:m.active } : null
    case 'visible':
      return typeof m.visible === 'boolean' ? { type: 'visible', visible: m.visible } : null
    case 'resize':
      return size(m.width) && size(m.height) ? { type: 'resize', ...(typeof m.density==='number'&&m.density>1&&{density:Math.min(2,m.density)}), width: m.width, height: m.height } : null
    case 'pointer': {
      if (typeof m.phase !== 'string' || !PHASES.has(m.phase)) return null
      if (!coord(m.x) || !coord(m.y)) return null
      if (typeof m.button !== 'string' || !BUTTONS.has(m.button)) return null
      const out: Extract<BrowserClientMsg, { type: 'pointer' }> = {
        ...mods, type: 'pointer', phase: m.phase as 'down' | 'up' | 'move', x: m.x, y: m.y, button: m.button as 'left' | 'middle' | 'right',
      }
      if (m.clickCount !== undefined) {
        if (!Number.isInteger(m.clickCount) || (m.clickCount as number) < 1 || (m.clickCount as number) > 4) return null
        out.clickCount = m.clickCount as number
      }
      return out
    }
    case 'wheel':
      return coord(m.x) && coord(m.y) && coord(m.dx) && coord(m.dy) ? { ...mods, type: 'wheel', x: m.x, y: m.y, dx: m.dx, dy: m.dy } : null
    case 'key': {
      if (m.phase !== 'down' && m.phase !== 'up') return null
      if (!str(m.key, KEY_MAX) || m.key === '' || !str(m.code ?? '', KEY_MAX)) return null
      const alt = flag(m.alt), ctrl = flag(m.ctrl), meta = flag(m.meta), shift = flag(m.shift)
      if (alt === null || ctrl === null || meta === null || shift === null) return null
      return { type: 'key', phase: m.phase, key: m.key, code: (m.code as string | undefined) ?? '', alt, ctrl, meta, shift }
    }
    case 'text':
      return str(m.text, TEXT_MAX) && m.text !== '' ? { type: 'text', text: m.text } : null
    case 'navigate':
      return str(m.url, URL_MAX) && m.url.trim() !== '' ? { type: 'navigate', url: m.url } : null
    case 'history':
      return typeof m.action === 'string' && HISTORY.has(m.action) ? { type: 'history', action: m.action as 'back' | 'forward' | 'reload' } : null
    case 'take':
      return { type: 'take' }
    case 'release':
      return { type: 'release' }
    case 'dialog': {
      if (typeof m.accept !== 'boolean') return null
      if (m.text === undefined) return { type: 'dialog', accept: m.accept }
      return str(m.text, TEXT_MAX) ? { type: 'dialog', accept: m.accept, text: m.text } : null
    }
    case 'page':
      if(m.action==='new')return {type:'page',action:'new'}
      if((m.action==='close'||m.action==='select')&&typeof m.id==='number'&&Number.isSafeInteger(m.id))
        return {type:'page',action:m.action,id:m.id}
      return null
    case 'screen': {
      const choice=screenChoice(m)
      return choice ? {type:'screen',...choice} : null
    }
    case 'pick':
      if (!coord(m.id) || !Number.isInteger(m.id) || !coord(m.x) || !coord(m.y) || typeof m.select !== 'boolean' ||
          !coord(m.up) || !Number.isInteger(m.up) || m.up < 0 || m.up > 30 || (m.name !== undefined && !str(m.name, 100))) return null
      return {type:'pick', id:m.id, select:m.select, x:m.x, y:m.y, up:m.up, name:m.name}
    case 'freeze':
      return typeof m.on === 'boolean' ? { type: 'freeze', on: m.on } : null
    default:
      return null
  }
}

/**
 * O limite dos movimentos do mouse de um socket: no máximo 20 em qualquer janela
 * de 1 s (aguenta a variação do ritmo da web sem passar do teto). Devolve
 * `true` e conta quando o movimento pode passar.
 */
export function createMoveLimiter(now: () => number = Date.now, perSecond = MOVES_PER_SECOND): () => boolean {
  const stamps: number[] = []
  return () => {
    const t = now()
    while (stamps.length && t - stamps[0] >= 1000) stamps.shift()
    if (stamps.length >= perSecond) return false
    stamps.push(t)
    return true
  }
}

const modifiers = { alt: 'Alt', ctrl: 'Control', meta: 'Meta', shift: 'Shift' } as const
const inputStates = new WeakMap<Actor, { keys: Set<string>; buttons: Set<'left'|'middle'|'right'>; composing: boolean }>()

/** Cada socket tem o próprio ator. A desconexão não pode depender de um keyup da web. */
export async function releaseInput(tab: TerminalTab, actor: Actor) {
  const state = inputStates.get(actor)
  if (!state) return
  inputStates.delete(actor)
  tab.busyInputs.delete(actor)
  const page = tab.page()
  await Promise.all([
    ...Array.from(state.keys, key => page.keyboard.up(key).catch(() => {})),
    ...Array.from(state.buttons, button => page.mouse.up({ button }).catch(() => {})),
  ])
}

/**
 * Aplica uma mensagem do operador à aba. Pode lançar (página travada ou fechada,
 * tecla que o Playwright não conhece): quem chama (o socket) trata. O esquema
 * recusado na barra de endereço não lança: vira aviso na coluna.
 */
export async function applyInput(tab: TerminalTab, msg: BrowserClientMsg, actor: Actor, o: { canMove: () => boolean }): Promise<void> {
  return operatorStep(tab,msg,()=>dispatch(tab,msg,actor,o))
}

async function dispatch(tab: TerminalTab, msg: BrowserClientMsg, actor: Actor, o: { canMove: () => boolean }): Promise<void> {
  // O ator do socket é sempre operador; o agente não passa por aqui.
  if (actor.kind !== 'operator') return
  const who = { userId: actor.userId, name: actor.name }
  const take = () => tab.baton.operatorAct(who)
  let input = inputStates.get(actor)
  if (!input) {
    input = { keys: new Set(), buttons: new Set(), composing: false }
    inputStates.set(actor, input)
  }
  const state = input
  const active = () => inputStates.get(actor) === state
  function updateBusy() {
    if (!active()) return
    if (state.composing || state.buttons.size || state.keys.size) tab.busyInputs.add(actor)
    else tab.busyInputs.delete(actor)
  }
  // Modificadores já apertados ao receber foco não têm keydown remoto.
  // Emprestamos apenas os que faltam e soltamos mesmo se a ação falhar.
  async function modified(flags: BrowserModifiers, action: () => Promise<void>) {
    const keyboard = tab.page().keyboard
    const borrowed: string[] = []
    try {
      for (const flag of Object.keys(modifiers) as (keyof BrowserModifiers)[]) {
        if (!active()) return
        const key = modifiers[flag]
        if (msg.type === 'key' && msg.key === key) continue
        if (flags[flag] && !state.keys.has(key)) {
          borrowed.push(key)
          state.keys.add(key)
          await keyboard.down(key)
        } else if (!flags[flag] && state.keys.delete(key)) await keyboard.up(key)
      }
      if (active()) await action()
    } finally {
      for (const key of borrowed.reverse()) {
        if (active() && state.keys.delete(key)) await keyboard.up(key).catch(() => {})
      }
      updateBusy()
    }
  }
  switch (msg.type) {
    case "page":
      take()
      await releaseInput(tab,actor)
      return tab.pages?.act(msg.action,msg.id)
    case 'blur':
      return releaseInput(tab, actor)
    case 'composition':
      if (msg.active) take()
      state.composing = msg.active
      updateBusy()
      return
    case 'pointer': {
      const page = tab.page()
      if (msg.phase === 'move') {
        // Mover não toma o bastão: só passa com um operador no comando (este ou outro).
        if (tab.baton.state().kind !== 'operator' || !o.canMove()) return
        if (state.buttons.size) take()
        return modified(msg, () => page.mouse.move(msg.x, msg.y))
      }
      take()
      return modified(msg, async () => {
        await page.mouse.move(msg.x, msg.y)
        if (!active()) return
        const opts = { button: msg.button, clickCount: msg.clickCount ?? 1 }
        if (msg.phase === 'down') {
          state.buttons.add(msg.button)
          await page.mouse.down(opts)
        } else {
          state.buttons.delete(msg.button)
          try{await page.mouse.up(opts)}catch(error){
            // O clique em "Autorizar" pode fechar a janela antes do ACK.
            if(!page.isClosed?.()||!String(error).includes('Target page, context or browser has been closed'))throw error
          }
        }
      })
    }
    case 'wheel': {
      take()
      const page = tab.page()
      return modified(msg, async () => {
        await page.mouse.move(msg.x, msg.y)
        if (active()) await page.mouse.wheel(msg.dx, msg.dy)
      })
    }
    case 'key': {
      if (REFUSED_KEYS.has(msg.key)) return
      take()
      return modified(msg, async () => {
        if (msg.phase === 'down') {
          // O socket pode cair antes de o Chromium confirmar o pressionamento.
          state.keys.add(msg.key)
          try { await tab.page().keyboard.down(msg.key) }
          catch (err) { state.keys.delete(msg.key); throw err }
        } else {
          state.keys.delete(msg.key)
          await tab.page().keyboard.up(msg.key)
        }
      })
    }
    case 'text':
      take()
      await tab.page().keyboard.insertText(msg.text)
      return
    case 'navigate':
      take()
      try {
        await tab.navigate(msg.url)
      } catch (err) {
        // Recusado pela política: o aviso vai à coluna (não ao agente: foi o operador).
        if (err instanceof Error && err.message === TEXTS.SCHEME_REFUSED) { tab.pushNotice(TEXTS.SCHEME_REFUSED, false); return }
        throw err
      }
      return
    case 'history':
      take()
      await tab.history(msg.action)
      return
    case 'take':
      take()
      return
    case 'release':
      await releaseInput(tab, actor)
      tab.baton.release()
      return
    case 'dialog':
      take()
      tab.answerDialog(msg.accept, msg.text)
      return
    default:
      // visible, resize e freeze: do socket.
      return
  }
}
