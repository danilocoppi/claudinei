import { describe, expect, it } from 'vitest'
import { eventTime, withTime } from '../src/engine/event-time.js'
import type { AgentEvent } from '../src/engine/types.js'

const T = Date.parse('2026-12-22T14:32:05.250Z')

describe('eventTime', () => {
  it('lê a hora no formato de cada motor, sempre em ms', () => {
    // Claude e Codex: `timestamp` ISO na linha.
    expect(eventTime({ timestamp: '2026-12-22T14:32:05.250Z' })).toBe(T)
    // Número em ms e em segundos (com fração).
    expect(eventTime({ timestamp: T })).toBe(T)
    expect(eventTime({ timestamp: T / 1000 })).toBe(T)
    // Kimi: `time` numérico na linha do wire.
    expect(eventTime({ type: 'turn.prompt', time: T })).toBe(T)
    // OpenCode: a parte de texto, a mensagem e a parte de ferramenta.
    expect(eventTime({ time: { start: T, end: T + 900 } })).toBe(T)
    expect(eventTime({ role: 'user', time: { created: T, completed: T + 900 } })).toBe(T)
    expect(eventTime({ type: 'tool', state: { time: { start: T, end: T + 900 } } })).toBe(T)
  })

  it('segundos quebrados viram ms inteiros', () => {
    expect(eventTime({ time: 1787351645.5894 })).toBe(1787351645589)
  })

  it('pula o candidato ilegível e usa o seguinte', () => {
    expect(eventTime({ timestamp: 'ontem', time: { start: T } })).toBe(T)
  })

  it('fora do que o `Date` aceita, ou não positiva depois de arredondada → undefined', () => {
    expect(eventTime({ time: 8.64e15 })).toBe(8.64e15)
    for (const v of [8.64e15 + 1, 1e300, Number.MAX_VALUE, 0.0001, -T]) expect(eventTime({ time: v }), String(v)).toBeUndefined()
    expect(eventTime({ timestamp: 1e300, time: { start: T } })).toBe(T)
  })

  it('sem hora legível → undefined', () => {
    for (const raw of [undefined, null, 42, 'texto', [], {}, { timestamp: 'ontem' }, { timestamp: '' }, { time: null },
      { time: NaN }, { time: Infinity }, { time: 0 }, { time: -5 }, { time: { start: '?' } }, { state: null }]) {
      expect(eventTime(raw), JSON.stringify(raw)).toBeUndefined()
    }
  })
})

describe('withTime', () => {
  const fala = (): AgentEvent => ({ kind: 'assistant', message: { role: 'assistant', content: 'oi' }, raw: {} })

  it('põe a hora em assistant, user e system, sem mexer no original', () => {
    const e = fala()
    expect(withTime(e, T)).toEqual({ ...e, at: T })
    expect(e).not.toHaveProperty('at')
    expect(withTime({ kind: 'user', message: { role: 'user', content: 'x' }, raw: {} } as AgentEvent, T)).toMatchObject({ at: T })
    expect(withTime({ kind: 'system', subtype: 'message_error', raw: {} } as AgentEvent, T)).toMatchObject({ at: T })
  })

  it('devolve o mesmo objeto quando já tem hora, quando falta a hora e nos tipos sem hora', () => {
    const comHora = { ...fala(), at: T } as AgentEvent
    expect(withTime(comHora, T + 1)).toBe(comHora)
    const semHora = fala()
    expect(withTime(semHora, undefined)).toBe(semHora)
    const outros: AgentEvent[] = [
      { kind: 'stream', text: 'a', raw: {} },
      { kind: 'result', subtype: 'success', isError: false, resultText: '', costUsd: 0, raw: {} },
      { kind: 'init', sessionId: 's', model: 'm', slashCommands: [], raw: {} },
      { kind: 'raw', raw: {} },
      { kind: 'context', raw: {} },
      { kind: 'parse_error', line: 'x' },
    ]
    for (const e of outros) expect(withTime(e, T), e.kind).toBe(e)
  })
})
