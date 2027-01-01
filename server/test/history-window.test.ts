import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, closeSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseTranscriptLines } from '../src/history.js'
import { searchEvents } from '../src/history-search.js'
import { copiedRanges, windowCopies } from '../src/claude/transcript-copies.js'
import { parseRolloutLines } from '../src/engine/codex/rollout.js'
import { parseWireLines } from '../src/engine/kimi/kimi-history.js'
import { historyEvents } from '../../shared/test/history-events.js'
import { ag, conversa, copia, fronteira, op, texto, type Linha } from './helpers/transcript.js'
import { readLogWindow, type WindowQuery, type LogSource } from '../src/history-window.js'
import type { PositionedEvent } from '../src/history-page.js'
import type { PositionedLine } from '../src/tail.js'

const dirs: string[] = []
function log(body = '') {
  const dir = mkdtempSync(join(tmpdir(), 'window-'))
  dirs.push(dir)
  const file = join(dir, 'test.jsonl')
  writeFileSync(file, body)
  return file
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const src = (file: string): LogSource => ({ file, engine: 'claude', parse: parseTranscriptLines })
const query = (pos: number, limit = 100): WindowQuery => ({ pos, limit, direction: 'around', field: 'text' })
const read = (source: LogSource, q: WindowQuery) => readLogWindow(source, 's', 'c', q)
const offset = (rows: Linha[], i: number) => Buffer.byteLength(texto(rows.slice(0, i)))

describe('janela do histórico', () => {
  it('conta no grupo inteiro e preserva os índices dos blocos antes de filtrar a busca', () => {
    expect(searchEvents(historyEvents(), 'mesmo', false).map(h => [h.pos, h.eventIndex, h.blockIndex]))
      .toEqual([[40, 1, 0], [40, 0, 1], [40, 0, 0]])
  })

  it('pula blocos nas duas direções, resolve o original e recusa linha interna sem identidade', async () => {
    const source = src(log(texto(conversa)))
    const page = await read(source, query(offset(conversa, 7)))
    expect(page.target?.pos).toBe(0)
    expect(page.events.map(e => e.pos)).toEqual(conversa.flatMap((_, i) =>
      i >= 7 && i < 11 || i >= 16 && i < 24 ? [] : [offset(conversa, i)]))
    const inside = await read(source, query(offset(conversa, 18)))
    expect(inside.reason).toBe('copy_unresolved')
    const other = src(log(texto([op(1, 'a'), op(1, 'b'), fronteira(2)])))
    expect((await read(other, query(offset([op(1, 'a')], 1)))).reason).toBe('copy_unresolved')
  })

  it('verifica fronteira, campo, posição, conversa vazia, arquivo substituído e crescimento', async () => {
    const source = src(log())
    const q = query(0)
    expect((await read(source, q)).status).toBe('empty')
    writeFileSync(source.file, texto([op(1, 'continue')]))
    const { generation } = await read(source, q)
    expect(generation).toBeTruthy()
    expect((await read(source, query(1))).status).toBe('invalid')
    expect((await read(source, query(9999))).status).toBe('unavailable')
    expect((await read(source, { ...q, field: 'thinking' })).reason).toBe('target_missing')
    appendFileSync(source.file, texto([ag(2, 'resposta')]))
    expect((await read(source, { ...q, generation })).generation).toBe(generation)
    for (const length of [1, 4, 2]) {
      const old = await read(source, q)
      writeFileSync(source.file + '.new', texto(conversa.slice(0, length)))
      renameSync(source.file + '.new', source.file)
      expect((await read(source, { ...q, generation: old.generation })).status).toBe('stale')
    }
  })

  it('limita o JSON e contabiliza o grupo gigante sem perder a próxima linha', async () => {
    const rows = [op(1, 'oi'), ag(2, '🎯'.repeat(280_000)), op(3, 'depois')]
    const source = src(log(texto(rows)))
    const page = await read(source, query(offset(rows, 1)))
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(1024 * 1024)
    expect(page).toMatchObject({ incomplete: true, reason: 'group_too_large', omitted: { pos: offset(rows, 1), count: 1 } })
    expect(page.events).toEqual([])
    expect(page.excerpt).toBe('🎯'.repeat(256))
    expect((await read(source, { ...query(page.next!), direction: 'after' })).events[0].pos).toBe(offset(rows, 2))
    expect((await read(source, { ...query(page.previous!), direction: 'before' })).events[0].pos).toBe(0)
  })
})

it('compara as duas cadeias com o arquivo inteiro, inclusive grupos, cópias, UTF-8 e EOF sem LF', async () => {
  let seed = 0x4f921
  function random(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % n
  }
  for (let round = 0; round < 16; round++) {
    const rows: Linha[] = []
    const originals: PositionedLine[] = []
    let pos = 0
    function add(row: Linha, duplicate = false) {
      if (!duplicate) originals.push({ pos, text: row.json })
      rows.push(row)
      pos += Buffer.byteLength(row.json) + 1
    }
    for (let i = 1; i <= 28; i++) {
      if (i === 9 || i === 21) {
        for (const row of rows.slice(1, 3 + random(5))) add(copia(row), true)
        add(fronteira(100 + i))
      }
      const text = 'ação 🎯 ' + 'ç'.repeat(i === 4 || i === 23 ? 32000 + random(46000) : random(50))
      add(i % 2 ? op(i, text) : ag(i, text))
    }
    const file = log(round % 2 ? texto(rows).slice(0, -1) : texto(rows))
    // Parser de teste que expande algumas linhas em vários eventos no mesmo byte.
    const parse = (lines: PositionedLine[]) => parseTranscriptLines(lines).flatMap<PositionedEvent>(e =>
      e.kind === 'assistant' && e.pos % 3 === 0 ? [e, e, e] : [e])
    const source: LogSource = { ...src(file), parse }
    const targets = originals.filter(l => !l.text.includes('compact_boundary'))
    // Alterna o caminho normal com um orçamento que força omissões.
    const sideBytes = round % 4 < 2 ? 2 * 1024 * 1024 : 1024 + random(32000)
    const visit = (q: WindowQuery) => readLogWindow(source, 's', 'c', q, undefined, { sideBytes })
    const omitted = originals.flatMap((line, i) => {
      const bytes = Buffer.byteLength(line.text) + Number(i < originals.length - 1 || !(round % 2))
      return bytes > sideBytes ? [{ pos: line.pos, bytes }] : []
    })
    const expected = parse(originals.filter(l => !omitted.some(o => o.pos === l.pos)))
    for (const pick of [targets[0], targets[random(targets.length)], targets.at(-1)!, targets[3]]) {
      const limit = 1 + random(10)
      const page = await visit({ ...query(pick.pos, limit), eventIndex: 0, blockIndex: 0 })
      expect(page.status).toBe('ok')
      expect(page.target?.pos).toBe(omitted.some(o => o.pos === pick.pos) ? undefined : pick.pos)
      const missing = [...page.omittedLines ?? []]
      const got = [...page.events]
      for (const direction of ['before', 'after'] as const) {
        const key = direction === 'before' ? 'previous' : 'next'
        let cursor = page[key]
        let n = 0
        while (cursor !== null) {
          expect(++n).toBeLessThanOrEqual(rows.length)
          const part = await visit({ direction, pos: cursor, limit, generation: page.generation })
          if (direction === 'before') missing.unshift(...part.omittedLines ?? [])
          else missing.push(...part.omittedLines ?? [])
          expect(part.status).toBe('ok')
          expect(Buffer.byteLength(JSON.stringify(part))).toBeLessThanOrEqual(1024 * 1024)
          if (direction === 'before') got.unshift(...part.events)
          else got.push(...part.events)
          cursor = part[key]
        }
      }
      expect(got).toEqual(expected)
      expect(missing).toEqual(omitted)
    }
  }
}, 10000)

it('não divide uma posição ao atingir o limite nem reordena eventos iguais', async () => {
  const rows = [op(1, 'um'), ag(2, 'dois'), op(3, 'três')]
  const source = { ...src(log(texto(rows))), parse: (lines: PositionedLine[]) =>
    parseTranscriptLines(lines).flatMap<PositionedEvent>(e => e.kind === 'assistant' ? [e, e, e] : [e]) }
  const q = query(offset(rows, 1), 1)
  expect((await read(source, q)).status).toBe('ambiguous')
  expect((await read(source, { ...q, eventIndex: 2, blockIndex: 0 })).target?.eventIndex).toBe(2)
  expect((await read(source, query(0, 1))).events.map(e => e.pos)).toEqual([0, q.pos, q.pos, q.pos])
  expect((await read(source, query(offset(rows, 2), 1))).events.map(e => e.pos))
    .toEqual([q.pos, q.pos, q.pos, offset(rows, 2)])
})

it('limita blocos sem evento útil e interrompe a próxima leitura quando o cliente desiste', async () => {
  const file = log('x'.repeat(4 * 1024 * 1024))
  const source: LogSource = { file, engine: 'codex', parse: parseRolloutLines }
  expect(await read(source, query(0))).toMatchObject({ status: 'ok', reason: 'line_too_large', incomplete: true,
    omittedLines: [{ pos: 0, bytes: 4 * 1024 * 1024 }], previous: null, next: null })
  const ctrl = new AbortController()
  writeFileSync(file, 'sem evento\n'.repeat(40_000))
  let calls = 0
  source.parse = () => { if (++calls === 1) ctrl.abort(); return [] }
  await expect(readLogWindow(source, 's', 'c', { pos: 0, limit: 10, direction: 'after' }, ctrl.signal))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(calls).toBeLessThan(7000)
})

it('a leitura tem fim fixo mesmo quando o agente continua escrevendo', async () => {
  const file = log(texto([op(1, 'a'), ag(2, 'b')]))
  const source = src(file)
  let grew = false
  source.parse = lines => {
    if (!grew) { grew = true; appendFileSync(file, texto([op(3, 'c')])) }
    return parseTranscriptLines(lines)
  }
  const page = await read(source, query(0))
  expect(page.events).toHaveLength(2)
  const later = await read(source, { ...query(0), generation: page.generation })
  expect(later.events).toHaveLength(3)
})

it('lê o wire do Kimi por byte, com multibyte e saída em outra linha', async () => {
  const body = [
    { type: 'turn.prompt', origin: { kind: 'user' }, input: [{ type: 'text', text: 'ação' }] },
    { type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 't', name: 'Read' } },
    { type: 'context.append_loop_event', event: { type: 'tool.result', toolCallId: 't', result: { output: 'ok' } } },
  ].map(x => JSON.stringify(x))
  const file = log(body.join('\n'))
  const pos = Buffer.byteLength(body.slice(0, 2).join('\n') + '\n')
  const page = await read({ file, engine: 'kimi', parse: parseWireLines }, { ...query(pos), field: 'tool_output' })
  expect(page.target).toMatchObject({ engine: 'kimi', pos, unit: 'byte', toolUseId: 't' })
  expect(page.events).toHaveLength(3)
})

it('mede leituras reais em 700 MiB esparsos no começo, meio e fim do rollout', async () => {
  const file = log()
  const size = 700 * 1024 * 1024
  const row = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'ação' }] } }) + '\n'
  const length = Buffer.byteLength(row)
  const cluster = Buffer.from('\n' + row.repeat(201))
  const fd = openSync(file, 'w')
  try {
    for (const start of [0, size / 2, size - cluster.length]) writeSync(fd, cluster, 0, cluster.length, start)
  } finally { closeSync(fd) }

  const { open } = await import('node:fs/promises')
  const handle = await open(file, 'r')
  const prototype = Object.getPrototypeOf(handle)
  await handle.close()
  const original = prototype.read
  let total = 0
  const spy = vi.spyOn(prototype, 'read').mockImplementation(async function (this: unknown, ...args) {
    const result = await original.apply(this, args)
    total += result.bytesRead
    return result
  })
  try {
    for (const pos of [1, size / 2 + 1 + length * 100, size - length]) {
      total = 0
      const start = performance.now()
      const page = await read({ file, engine: 'codex', parse: parseRolloutLines }, query(pos))
      console.log('700 MiB', pos, total, 'bytes', (performance.now() - start).toFixed(2), 'ms')
      expect(page.status).toBe('ok')
      expect(page.target?.pos).toBe(pos)
      expect(page.events.length).toBe(pos === 1 || pos === size - length ? 101 : 201)
      expect(total).toBeLessThan(160 * 1024)
    }
  } finally { spy.mockRestore() }
})

it('reusa o índice existente sem varrer a conversa inteira, inclusive após novos blocos', async () => {
  const rows = [...conversa, ...Array.from({ length: 100 }, (_, i) => ag(i + 50, 'x'.repeat(90000)))]
  const file = log(texto(rows))
  const source = src(file)
  const cold = await read(source, query(0, 14))
  expect(cold.status).toBe('ok')
  expect(cold.events.map(e => e.pos)).toEqual(conversa.flatMap((_, i) =>
    i >= 7 && i < 11 || i >= 16 && i < 24 ? [] : [offset(conversa, i)]))
  const ranges = await copiedRanges(file)
  expect(ranges).toHaveLength(2)
  const q = query(offset(conversa, 7), 1)
  expect((await read(source, q)).target?.pos).toBe(0)
  expect(await copiedRanges(file)).toBe(ranges)
  const pos = offset(rows, rows.length)
  appendFileSync(file, texto([copia(rows[0]), fronteira(800)]))
  const renewed = await read(source, query(pos, 1))
  expect(renewed.target?.pos).toBe(0)
  expect(await copiedRanges(file)).toHaveLength(3)
})

it('o token_count do Codex atravessa o alvo e vale para a primeira compactação', async () => {
  const token = { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 4567 } } } }
  const response = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'alvo' }] } }
  const rows = [token, response, { type: 'compacted' }, token, { type: 'compacted' }, response].map(x => JSON.stringify(x))
  const file = log(rows.join('\n'))
  const lines = rows.map((text, i) => ({ text, pos: rows.slice(0, i).reduce((n, s) => n + Buffer.byteLength(s) + 1, 0) }))
  for (const pos of [lines[1].pos, lines[5].pos]) {
    const page = await read({ file, engine: 'codex', parse: parseRolloutLines }, query(pos))
    expect(page.events).toEqual(parseRolloutLines(lines))
  }
})

it('retoma nos dois sentidos após gastar a leitura em linhas sem evento', async () => {
  const noise = ('x'.repeat(65530) + '\n').repeat(35)
  const first = texto([op(1, 'início')])
  const last = Buffer.byteLength(first + noise)
  const source = src(log(first + noise + texto([op(2, 'fim')])))
  for (const direction of ['before', 'after'] as const) {
    const back = direction === 'before'
    const page = await read(source, query(back ? last : 0))
    expect(page.incomplete).toBe(true)
    const pos = back ? page.previous : page.next
    expect(pos).not.toBeNull()
    const more = await read(source, { pos: pos!, generation: page.generation, direction, limit: 5 })
    expect(more.events.map(e => e.pos)).toEqual([back ? 0 : last])
  }
})

it('mantém a busca antiga em entradas fora de ordem sem trocar os ordinais de mesma posição', () => {
  const events = historyEvents()
  const last = events.pop()!
  const hits = searchEvents([last, ...events], 'mesmo', false)
  expect(hits.map(h => [h.pos, h.eventIndex, h.blockIndex])).toEqual([[40, 1, 0], [40, 0, 1], [40, 0, 0]])
})

it('renova a geração na reescrita maior no mesmo inode com prefixo diferente', async () => {
  const source = src(log(texto([op(1, 'início')])))
  const { generation } = await read(source, query(0))
  expect(generation).toBeTruthy()
  writeFileSync(source.file, texto([op(1, 'outro início'), ag(2, 'mais')]))
  expect(await read(source, { ...query(0), generation })).toMatchObject({ status: 'stale', reason: 'generation_changed' })
})

it('um leitor desiste durante a varredura compartilhada, o outro termina sem reler o início', async () => {
  const file = log(texto(conversa) + 'x'.repeat(3 * 1024 * 1024))
  const { open } = await import('node:fs/promises')
  const handle = await open(file, 'r')
  const prototype = Object.getPrototypeOf(handle)
  await handle.close()
  const original = prototype.read
  const ctrl = new AbortController()
  let reads = 0
  let other: ReturnType<typeof windowCopies> | undefined
  vi.spyOn(prototype, 'read').mockImplementation(async function (this: unknown, ...args) {
    const result = await original.apply(this, args)
    if (args[3] === 0 && ++reads === 2) {
      other = windowCopies(file)
      ctrl.abort()
    }
    return result
  })
  await expect(windowCopies(file, ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect((await other)?.ranges).toHaveLength(2)
  expect(reads).toBe(2) // busca da fronteira e indexação de UUIDs, uma vez cada
})

it('atravessa 45 MiB sem analisar a linha e mantém os dois lados quando ela é o alvo', async () => {
  const row = (text: string) => JSON.stringify({ type: 'response_item', payload: {
    type: 'message', role: 'user', content: [{ text }] } }) + '\n'
  const first = row('início')
  const file = log(first)
  const pos = Buffer.byteLength(first)
  const size = 45 * 1024 * 1024
  const fill = Buffer.alloc(1024 * 1024, 120)
  for (let i = 0; i < 45; i++) appendFileSync(file, fill)
  appendFileSync(file, '\n' + row('fim'))
  const source: LogSource = { file, engine: 'codex', parse: parseRolloutLines }
  for (const anchor of [pos, 0, pos + size + 1]) {
    const start = performance.now()
    const page = await read(source, query(anchor))
    console.log('45 MiB', anchor, (performance.now() - start).toFixed(2), 'ms')
    expect(page).toMatchObject({ status: 'ok', previous: null, next: null, incomplete: true,
      omittedLines: [{ pos, bytes: size + 1 }] })
    expect(page.events.map(e => e.pos)).toEqual([0, pos + size + 1])
    if (anchor === pos) expect(page.target).toBeUndefined()
  }
})

it('atravessa omissões consecutivas e retoma no meio da linha sem repetir bytes nos dois sentidos', async () => {
  const huge = 'x'.repeat(3701)
  for (const lf of ['', '\n']) {
    const data = [huge, op(1, 'ação').json, huge, huge, ag(2, 'fim').json, huge]
    const file = log(data.join('\n') + lf)
    const size = Buffer.byteLength(data.join('\n') + lf)
    const ranges: [number, number][] = []
    let at = 0
    for (const [i, text] of data.entries()) {
      const end = at + Buffer.byteLength(text) + Number(i < data.length - 1 || !!lf)
      if (text === huge) ranges.push([at, end])
      at = end
    }
    for (const direction of ['before', 'after'] as const) {
      const back = direction === 'before'
      let pos: number | null = back ? size : 0
      const events: number[] = []
      const parts: [number, number][] = []
      let steps = 0
      while (pos !== null) {
        expect(++steps).toBeLessThan(40)
        const page = await readLogWindow(src(file), 's', 'c', { pos, direction, limit: 1 }, undefined,
          { sideBytes: 512, scanBytes: 1024 })
        expect(page.status).toBe('ok')
        const seen = page.events.map(e => e.pos)
        if (back) events.unshift(...seen)
        else events.push(...seen)
        for (const part of page.omittedLines ?? []) parts.push([part.pos, part.pos + part.bytes])
        const next: number | null = back ? page.previous : page.next
        if (next !== null) expect(back ? next < pos : next > pos).toBe(true)
        pos = next
      }
      expect(events).toEqual([ranges[0][1], ranges[2][1]])
      expect(steps).toBeGreaterThan(10)
      const sorted = parts.sort((a, b) => a[0] - b[0])
      for (const [start, end] of ranges) {
        let cursor = start
        while (cursor < end) {
          const piece = sorted.shift()!
          expect(piece[0]).toBe(cursor)
          cursor = piece[1]
        }
        expect(cursor).toBe(end)
      }
      expect(sorted).toEqual([])
    }
  }
})

it('reconstrói os UUIDs expulsos para resolver o original de uma cópia antiga', async () => {
  const file = log(texto(conversa))
  const ranges = await copiedRanges(file)
  for (let i = 0; i < 17; i++) await copiedRanges(log(texto(conversa)))
  expect(await copiedRanges(file)).toBe(ranges)
  const page = await read(src(file), query(offset(conversa, 7), 1))
  expect(page.target?.pos).toBe(0)
})

it('mede a primeira visita do Claude em 128 MiB sintéticos com cópias no fim', async () => {
  const file = log()
  const fd = openSync(file, 'w')
  const body = 'x'.repeat(65000)
  try {
    for (let i = 0; i < 2048; i++) {
      const row = ag(1000 + i, body).json.padEnd(65535) + '\n'
      writeSync(fd, row)
    }
  } finally { closeSync(fd) }
  appendFileSync(file, texto(conversa))
  const pos = 128 * 1024 * 1024
  const start = performance.now()
  const page = await read(src(file), query(pos + offset(conversa, 7), 14))
  console.log('Claude frio 128 MiB', (performance.now() - start).toFixed(2), 'ms')
  expect(page.target?.pos).toBe(pos)
  expect(page.events.some(e => e.pos === pos)).toBe(true)
  expect(page.events.some(e => e.pos === pos + offset(conversa, 7))).toBe(false)
})

it('interrompe a varredura quando sai o último leitor, preservando a próxima visita', async () => {
  const file = log('x'.repeat(4 * 1024 * 1024) + '\n' + texto(conversa))
  const { open } = await import('node:fs/promises')
  const handle = await open(file, 'r')
  const prototype = Object.getPrototypeOf(handle)
  await handle.close()
  const original = prototype.read
  const ctrl = new AbortController()
  let reads = 0
  const spy = vi.spyOn(prototype, 'read').mockImplementation(async function (this: unknown, ...args) {
    const result = await original.apply(this, args)
    if (++reads === 1) ctrl.abort()
    return result
  })
  await expect(windowCopies(file, ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' })
  // A consulta seguinte aguarda a fila. O primeiro leitor não deve ter
  // continuado até a fronteira, no fim do arquivo.
  let startAgain = 0
  spy.mockImplementation(async function (this: unknown, ...args) {
    if (args[3] === 0) startAgain++
    if (!startAgain) reads++
    return original.apply(this, args)
  })
  expect((await windowCopies(file)).ranges).toHaveLength(2)
  expect(reads).toBe(1)
})

it('distingue a linha que cabe exatamente da que excede por um byte nos dois sentidos', async () => {
  const row = (n: number, bytes: number) => op(n, 'x').json.padEnd(bytes - 1) + '\n'
  const source = src(log(row(1, 512) + row(2, 513) + row(3, 512)))
  const visit = (q: WindowQuery) => readLogWindow(source, 's', 'c', q, undefined, { sideBytes: 512 })
  for (const pos of [0, 512, 1025]) {
    const page = await visit(query(pos))
    expect(page.status).toBe('ok')
    const pages = [page]
    if (page.next !== null) pages.push(await visit({ direction: 'after', pos: page.next, limit: 100 }))
    expect(pages.flatMap(p => p.omittedLines ?? [])).toEqual([{ pos: 512, bytes: 513 }])
    expect(pages.flatMap(p => p.events.map(e => e.pos))).toEqual([0, 1025])
  }
})

it('visita Codex mantém o comando e a saída ao redor do texto encontrado',async()=>{
  const file=log([
    {type:'message',role:'user',content:[{text:'pergunta'}]},
    {type:'function_call',call_id:'a',name:'exec_command',arguments:'{"cmd":"pwd"}'},
    {type:'function_call_output',call_id:'a',output:'Process exited with code 1\nOutput:\nerro'}
  ].map(payload=>JSON.stringify({type:'response_item',payload})).join('\n'))
  const page=await read({file,engine:'codex',parse:parseRolloutLines},query(0))
  expect(page.events).toMatchObject([{kind:'user'},
    {message:{content:[{type:'tool_use',name:'shell',input:{command:'pwd'}}]}},
    {message:{content:[{type:'tool_result',content:'erro',is_error:true}]}}])
})

it('fork do Codex mistura script antigo e duas ações modernas, até em páginas de uma linha',async()=>{
  const {readRolloutPage}=await import('../src/engine/codex/rollout.js')
  const item=(item:object)=>({type:'event_msg',payload:{type:'item_completed',item}})
  const event=(type:string)=>({type:'event_msg',payload:{type}})
  const call={type:'response_item',payload:{type:'custom_tool_call',name:'exec',input:'await run()',call_id:'js'}}
  const output={type:'response_item',payload:{type:'custom_tool_call_output',call_id:'js',output:[
    {type:'input_text',text:'texto'},{type:'input_image',image_url:'data:image/png;base64,'+'B'.repeat(900000)}]}}
  const rows=[{type:'session_meta',payload:{forked_from_id:'old'}},event('task_started'),call,output,event('task_complete'),
    event('task_started'),call,item({type:'CommandExecution',id:'a',command:['sh','-c','ls'],exit_code:2,aggregated_output:'agulha'}),
    item({type:'ImageView',id:'b',path:'foto.png'}),output,event('task_complete')]
  const file=log(rows.map(x=>JSON.stringify(x)).join('\n'))
  const all:PositionedEvent[]=[]
  let before:number|undefined
  for(let i=0;i<rows.length;i++){
    const page=await readRolloutPage(file,{before,minItems:1,firstChunkBytes:1},'chat')
    all.unshift(...page.events)
    if(page.atStart)break
    before=page.start
  }
  expect(all).toHaveLength(6)
  expect(all[3]).toMatchObject({message:{content:[{exitCode:2,is_error:true}]}})
  expect(JSON.stringify(all)).toContain('1 imagem')
  expect(JSON.stringify(all)).not.toContain('base64')
  const [hit]=searchEvents(all,'agulha',true,10)
  const visit=await read({file,engine:'codex',parse:parseRolloutLines},{...query(hit.pos),...hit})
  expect(visit.status).toBe('ok')
  expect(visit.events).toEqual(all)
})

import {readRolloutPage,parseRolloutText} from '../src/engine/codex/rollout.js'
import {searchableBlocks} from '../src/history-search.js'
const eventRow=(type:string,item?:object)=>({type:'event_msg',payload:{type,item,turn_id:'t'}})
const rawRow=(text:string,role='assistant')=>({type:'response_item',payload:{type:'message',role,content:[{text}]}})
const completed=(text:string)=>eventRow('item_completed',{type:'AgentMessage',content:[{type:'Text',text}]})
const jsonl=(rows:object[])=>rows.map(x=>JSON.stringify(x)+'\n').join('')
const messages=(events:PositionedEvent[])=>events.flatMap(e=>searchableBlocks(e,true).map(b=>b.text))
it.each(['cortado','interrompido','íntegro'])('Codex associa respostas por ocorrência e conserva o fim do turno %s',async mode=>{
  const rows=[eventRow('task_started'),rawRow('Olá','user'),rawRow('igual'),completed('igual'),rawRow('igual'),completed('igual'),rawRow('última')]
  const legacy=Buffer.byteLength(jsonl(rows.slice(0,-1)))
  const pair=Buffer.byteLength(jsonl(rows))
  const full=mode==='íntegro'
  if(full)rows.push(completed('última'),completed('extra'),eventRow('task_complete'))
  if(mode==='interrompido')rows.push(eventRow('turn_aborted'))
  const body=jsonl(rows)+(mode==='cortado'?JSON.stringify(completed('última')).slice(0,-5):'')
  const file=log(body),source:LogSource={file,engine:'codex',parse:parseRolloutLines}
  const expected=['Olá','igual','igual','última',...full?['extra']:[]]
  const page=await readRolloutPage(file,{minItems:100},'chat')
  expect(messages(page.events)).toEqual(expected)
  expect(messages(parseRolloutText(body) as PositionedEvent[])).toEqual(expected)
  const w=await read(source,query(legacy))
  expect(w.status).toBe('ok')
  expect(w.target?.pos).toBe(full?pair:legacy)
  expect(messages(w.events)).toEqual(expected)
  for(const direction of ['before','after'] as const){
    let pos:number|null=direction==='before'?Buffer.byteLength(body):0
    let seen:PositionedEvent[]=[]
    for(let i=0;pos!==null&&i<20;i++){
      const part=await read(source,{direction,pos,limit:1})
      expect(part.status).toBe('ok')
      seen=direction==='before'?[...part.events,...seen]:[...seen,...part.events]
      pos=direction==='before'?part.previous:part.next
    }
    expect(messages(seen)).toEqual(expected)
  }
  const tiny:PositionedEvent[]=[]
  let before:number|undefined
  for(let i=0;i<20;i++){
    const part=await readRolloutPage(file,{before,minItems:1,firstChunkBytes:1,maxBytes:1},'chat')
    tiny.unshift(...part.events)
    if(part.atStart)break
    before=part.start
  }
  expect(messages(tiny)).toEqual(expected)
})
it('Codex distingue textos gigantes com o mesmo prefixo e não casa com outro turno',async()=>{
  const huge='á'.repeat(550000)
  const body=jsonl([eventRow('task_started'),rawRow(huge+'1'),completed(huge+'1'),rawRow(huge+'2'),eventRow('turn_aborted'),eventRow('task_started'),completed(huge+'2')])
  const page=await readRolloutPage(log(body),{minItems:100,firstChunkBytes:1},'chat')
  expect(messages(page.events).map(x=>x.at(-1))).toEqual(['1','2','2'])
})
it('Codex busca e janela usam o mesmo texto para cada bloco antigo e novo',async()=>{
  const rows=[eventRow('task_started'),rawRow('oi','user'),rawRow('antigo'),
    {type:'response_item',payload:{type:'reasoning',summary:[{text:'um'},{text:'dois'}]}},
    {type:'response_item',payload:{type:'function_call',name:'exec_command',arguments:'{"cmd":"pwd"}',call_id:'cmd'}},
    {type:'response_item',payload:{type:'function_call_output',call_id:'cmd',output:'resultado'}},
    eventRow('task_complete'),eventRow('task_started'),rawRow('olá','user'),completed('novo'),
    eventRow('item_completed',{type:'Reasoning',summary_text:['três','quatro']}),
    eventRow('item_completed',{type:'CommandExecution',id:'c',command:'pwd',aggregated_output:'out',exit_code:0})]
  const file=log(jsonl(rows))
  const page=await readRolloutPage(file,{minItems:100},true)
  expect(page.events).toHaveLength(10)
  for(const event of page.events){
    const eventIndex=page.events.filter(e=>e.pos===event.pos).indexOf(event)
    for(const block of searchableBlocks(event,true)){
      const w=await read({file,engine:'codex',parse:parseRolloutLines},{...query(event.pos),...block,eventIndex})
      expect(w.status).toBe('ok')
      expect(searchableBlocks(w.events.filter(e=>e.pos===event.pos)[eventIndex],true)).toContainEqual(block)
    }
  }
})

it('Codex encontra a posição antiga mesmo quando o papel vem depois do texto longo',async()=>{
  const text='resposta '.repeat(2000)
  const raw={type:'response_item',payload:{type:'message',content:[{text}],role:'assistant'}}
  const file=log(jsonl([raw,completed(text)]))
  const visit=await read({file,engine:'codex',parse:parseRolloutLines},query(0))
  expect(visit.status).toBe('ok')
  expect(visit.target?.pos).toBe(Buffer.byteLength(jsonl([raw])))
  expect(messages(visit.events)).toEqual([text])
})

it('Codex não varre novamente o turno fechado nas páginas anteriores',async()=>{
  const {open}=await import('node:fs/promises')
  const rows=Array.from({length:400},(_,i)=>[rawRow(String(i)),completed(String(i))]).flat()
  const file=log(jsonl([eventRow('task_started'),{type:'compacted',payload:'x'.repeat(2*1024*1024)},...rows,eventRow('task_complete')]))
  const opts={minItems:100,firstChunkBytes:32768}
  const first=await readRolloutPage(file,opts,'chat')
  const fh=await open(file)
  const prototype=Object.getPrototypeOf(fh)
  await fh.close()
  const spy=vi.spyOn(prototype,'read')
  const second=await readRolloutPage(file,{...opts,before:first.start},'chat')
  expect(messages([...second.events,...first.events])).toEqual(
    Array.from({length:first.events.length+second.events.length},(_,i)=>String(400-first.events.length-second.events.length+i)))
  expect(spy.mock.calls.reduce((n,args)=>n+Number(args[2]),0)).toBeLessThan(65536)
})

it('Codex invalida pares ao crescer, trocar, reescrever ou truncar o arquivo',async()=>{
  const {turnLookup}=await import('../src/engine/codex/rollout-turns.js')
  const prefix=jsonl([eventRow('task_started')])
  const raw=prefix+jsonl([rawRow('A')])
  const file=log(raw)
  const pair=async()=>{
    const lookup=await turnLookup(file)
    try{return (await lookup.at(Buffer.byteLength(prefix))).pairs.get(Buffer.byteLength(prefix))}
    finally{await lookup.close()}
  }
  expect(await pair()).toBeUndefined()
  appendFileSync(file,jsonl([completed('A'),eventRow('task_complete')]))
  expect(await pair()).toBe(Buffer.byteLength(raw))
  writeFileSync(file,raw+jsonl([completed('B'),eventRow('task_complete')]))
  expect(await pair()).toBeUndefined()
  renameSync(log(raw+jsonl([completed('A'),eventRow('task_complete')])),file)
  expect(await pair()).toBe(Buffer.byteLength(raw))
  writeFileSync(file,raw)
  expect(await pair()).toBeUndefined()
})
