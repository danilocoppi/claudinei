import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  eventPositions, historyTarget, type HistorySource,
} from '../../shared/history-target.js'
import { historyEvents } from '../../shared/test/history-events.js'
import { parseTranscriptLines } from '../src/history.js'
import { lastEventsOf } from '../src/history-page.js'
import { searchEvents } from '../src/history-search.js'
import { readLinesBefore } from '../src/tail.js'
import { bordaUtf8, conversa, texto } from './helpers/transcript.js'

const source = {
  localId: 's1', engine: 'claude', engineSessionId: 'c', generation: 'g1', unit: 'byte',
} as const satisfies HistorySource
const text = { field: 'text', blockIndex: 0 } as const

describe('identidade de um alvo do histórico', () => {
  it('distingue três pedidos idênticos e preserva o byte zero', () => {
    const events = historyEvents()
    const positions = eventPositions(events)
    const targets = positions.flatMap((p, i) => {
      const e = events[i]
      return e.kind === 'user' && e.message.content[0].type === 'text' ? [historyTarget(source, p, text)] : []
    })
    expect(targets.map(t => t.pos)).toEqual([0, 100, 300])
    expect(searchEvents(events, 'continue', false).map(h => h.pos)).toEqual([300, 100, 0])
  })

  it('numera os eventos na posição inteira antes de filtrar, ordenar ou reduzir blocos', () => {
    const events = historyEvents().slice(0, 3)
    const page = lastEventsOf({ events, start: 0, atStart: true }, 1)
    expect(page.events).toHaveLength(2)
    const positions = eventPositions(page.events)
    expect(positions).toEqual([{ pos: 40, eventIndex: 0 }, { pos: 40, eventIndex: 1 }])
    expect(eventPositions(events).slice(1)).toEqual(positions)
    const first = historyTarget(source, positions[0], text)
    const second = historyTarget(source, positions[1], text)
    expect(second).not.toEqual(first)
    expect(historyTarget(source, positions[0], { ...text, blockIndex: 1 })).not.toEqual(first)
    expect(historyTarget(source, positions[0], { ...text, field: 'thinking' })).not.toEqual(first)
    expect(historyTarget(source, eventPositions(JSON.parse(JSON.stringify(page.events)))[1], text)).toEqual(second)
  })

  it('a saída guarda a própria posição e o vínculo com a chamada distante', () => {
    const events = historyEvents()
    const positions = eventPositions(events)
    const [input, output] = ['path', 'saída'].map(q => searchEvents(events, q, true)[0])
    const call = historyTarget(source, positions[4], { field: 'tool_input', toolUseId: 't1', blockIndex: 0 })
    const result = historyTarget(source, positions[6], { field: 'tool_output', toolUseId: 't1', blockIndex: 0 })
    expect(call).toMatchObject({ pos: input.pos, field: input.field, toolUseId: input.toolUseId })
    expect(result).toMatchObject({ pos: output.pos, field: output.field, toolUseId: output.toolUseId })
    expect(call.pos).not.toBe(result.pos)
    const hit = { ...output, field: 'tool_output' as const, toolUseId: 't1', blockIndex: 0 }
    expect(historyTarget(source, positions[6], hit)).toEqual(result)
  })

  it('um UUID repetido antes da fronteira não identifica a linha física', () => {
    let pos = 0
    const lines = conversa.map(l => {
      const line = { pos, text: l.json }
      pos += Buffer.byteLength(texto([l]))
      return line
    })
    const events = parseTranscriptLines(lines)
    const positions = eventPositions(events)
    const [original, copy] = [0, 7].map(i => {
      const index = events.findIndex(e => e.pos === lines[i].pos)
      return historyTarget(source, positions[index], text)
    })
    expect(JSON.parse(lines[0].text).uuid).toBe(JSON.parse(lines[7].text).uuid)
    expect(original.pos).toBe(0)
    expect(copy.pos).toBe(Buffer.byteLength(texto(conversa.slice(0, 7))))
    expect(copy).not.toEqual(original)
  })

  it('mantém o byte da linha ao cortar o emoji e descarta a linha de JSON truncada', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alvo-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'teste.jsonl')
    const { completo, corte, truncado, pos } = bordaUtf8()
    writeFileSync(file, completo)
    const page = await readLinesBefore(file, undefined, completo.length - corte)
    const events = parseTranscriptLines(page.lines)
    expect(searchEvents(events, '🎯', false)).toMatchObject([{ pos, snippet: 'antes 🎯 depois' }])
    expect(eventPositions(events)).toEqual([{ pos, eventIndex: 0 }])
    writeFileSync(file, truncado)
    const after = await readLinesBefore(file, undefined, completo.length)
    expect(eventPositions(parseTranscriptLines(after.lines))).toEqual([{ pos: 0, eventIndex: 0 }])
  })

  it('OpenCode preserva o índice, sem aceitar endereços em bytes', () => {
    const opencode = { ...source, engine: 'opencode', unit: 'index' } as const
    const target = historyTarget(opencode, { pos: 7, eventIndex: 0 }, text)
    expect(target).toMatchObject({ unit: 'index', pos: 7 })
    // @ts-expect-error O leitor do OpenCode não expõe byte.
    expect(() => historyTarget({ ...opencode, unit: 'byte' }, target, text)).toThrow()
  })

  it('recusa coordenadas inválidas e ferramenta sem identidade', () => {
    expect(() => eventPositions([{ pos: 5 }, { pos: 4 }])).toThrow()
    expect(() => historyTarget({ ...source, engineSessionId: '(preview)' }, { pos: 0, eventIndex: 0 }, text)).toThrow()
    for (const n of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => eventPositions([{ pos: n }])).toThrow()
      expect(() => historyTarget(source, { pos: 0, eventIndex: n }, text)).toThrow()
      expect(() => historyTarget(source, { pos: 0, eventIndex: 0 }, { ...text, blockIndex: n })).toThrow()
    }
    expect(() => historyTarget(source, { pos: 0, eventIndex: 0 }, { ...text, field: 'tool_output', toolUseId: '' })).toThrow()
    // @ts-expect-error Uma saída exige o id da chamada.
    expect(() => historyTarget(source, { pos: 0, eventIndex: 0 }, { ...text, field: 'tool_output' })).toThrow()
  })
})
