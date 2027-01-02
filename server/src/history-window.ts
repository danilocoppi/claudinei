import { chatMedia } from './chat-media.js'
import { turnLookup } from './engine/codex/rollout-turns.js'
import { parseRolloutLines, rolloutWindowParser } from './engine/codex/rollout.js'
import type { AgentEvent } from './engine/types.js'
import { open } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { eventPositions, historyTarget, type HistorySource, type StoredTarget } from '../../shared/history-target.js'
import { windowCopies } from './claude/transcript-copies.js'
import type { PositionedLine } from './tail.js'
import type { PositionedEvent } from './history-page.js'
import { searchableBlocks, type SearchField } from './history-search.js'
import { snapshot, logGeneration } from './history-generation.js'
import { bytes, ReadLimit, ShortRead, windowLines, type LogReader, type ReadLimits } from './window-lines.js'

export interface LogSource {
  file: string
  engine: 'claude' | 'codex' | 'kimi' | 'acp'
  parse(lines: PositionedLine[]): PositionedEvent[]
}

export interface WindowQuery {
  pos: number
  direction: 'around' | 'before' | 'after'
  limit: number
  generation?: string
  eventIndex?: number
  blockIndex?: number
  field?: SearchField
  toolUseId?: string
}

export interface WindowPage {
  status: 'ok' | 'invalid' | 'empty' | 'stale' | 'ambiguous' | 'unavailable'
  reason?: string
  generation?: string
  target?: StoredTarget
  events: PositionedEvent[]
  previous: number | null
  next: number | null
  incomplete?: boolean
  omitted?: { pos: number; count: number }
  omittedLines?: { pos: number; bytes: number; partial?: boolean }[]
  excerpt?: string
  limits?: { eventsPerSide: number; bytes: number }
}

export const WINDOW_BYTES = 1024 * 1024
export const WINDOW_LIMIT = 100

export function failure(status: WindowPage['status'], reason: string): WindowPage {
  return { status, reason, previous: null, next: null, events: [] }
}

interface Group { pos: number; end: number; events: PositionedEvent[]; omitted?: boolean; partial?: boolean }
type Groups = AsyncIterable<Group>

async function* logGroups(reader: LogReader, parse: (lines: PositionedLine[], backwards: boolean) => PositionedEvent[] | Promise<PositionedEvent[]>, pos: number, back: boolean, resume = false): AsyncGenerator<Group> {
  for await (const line of windowLines(reader, pos, back, resume)) {
    if (line.omitted) {
      yield { pos: line.pos, end: line.end, events: [], omitted: true, partial: line.partial }
    } else yield { pos: line.pos, end: line.end, events: chatMedia(await parse([line], back)) }
  }
}

/** A posição aponta para o grupo, nunca para o primeiro item renderizado que casar. */
function resolve(source: HistorySource, group: Group, q: WindowQuery) {
  const positions = eventPositions(group.events)
  let found: StoredTarget | undefined
  for (const [i, event] of group.events.entries()) {
    if (q.eventIndex !== undefined && i !== q.eventIndex) continue
    for (const block of searchableBlocks(event, true)) {
      const { field, blockIndex, toolUseId } = block
      if (field !== q.field || (q.blockIndex !== undefined && blockIndex !== q.blockIndex)
        || (q.toolUseId !== undefined && toolUseId !== q.toolUseId)) continue
      if ((field === 'tool_input' || field === 'tool_output') && !toolUseId) continue
      if (found) return 'ambiguous'
      found = historyTarget(source, positions[i], field === 'tool_input' || field === 'tool_output'
        ? { field, blockIndex, toolUseId: toolUseId! } : { field, blockIndex })
    }
  }
  return found
}

/** Um cursor é a fronteira EXCLUSIVA do trecho entregue. Uma linha sem
 * eventos pode avançar essa fronteira, um grupo sem espaço fica para a próxima página. */
async function collect(source: HistorySource, q: WindowQuery, size: number, center: Group | undefined,
  left: Groups, right: Groups): Promise<WindowPage> {
  const page: WindowPage = {
    status: 'ok', generation: source.generation, events: [], previous: null, next: null,
    limits: { eventsPerSide: q.limit, bytes: WINDOW_BYTES },
  }
  if (center && !center.omitted) {
    const target = resolve(source, center, q)
    if (target === 'ambiguous') return failure('ambiguous', 'multiple_blocks')
    if (!target) return failure('unavailable', 'target_missing')
    page.target = target
  }
  let start = center?.pos ?? q.pos
  let end = center?.end ?? q.pos
  // Conta o envelope completo, reservando dígitos dos dois cursores e o aviso.
  let budget = WINDOW_BYTES - Buffer.byteLength(JSON.stringify(page)) - 256
  const add = (group: Group, back: boolean) => {
    if (group.omitted) {
      const range = { pos: group.pos, bytes: group.end - group.pos, ...(group.partial && { partial: true }) }
      const cost = Buffer.byteLength(JSON.stringify(range)) + 1
      if (cost > budget) return false
      budget -= cost
      page.incomplete = true
      page.reason = 'line_too_large'
      const lines = page.omittedLines ??= []
      if (back) lines.unshift(range)
      else lines.push(range)
      return true
    }
    if (!group.events.length) return true
    const cost = Buffer.byteLength(JSON.stringify(group.events)) - 1
    if (cost > budget) {
      if (page.events.length || page.omittedLines) return false
      page.incomplete = true
      page.reason = 'group_too_large'
      page.omitted = { pos: group.pos, count: group.events.length }
      // Recorte apenas do bloco visível pedido. Nunca fatiar JSON bruto nem
      // emitir um evento parcial com a identidade do original.
      const target = page.target
      if (target) {
        const block = searchableBlocks(group.events[target.eventIndex], true).find(b => b.blockIndex === target.blockIndex)
        if (block) page.excerpt = Array.from(block.text.slice(0, 512)).slice(0, 256).join('')
      }
      return true
    }
    budget -= cost
    if (back) page.events.unshift(...group.events)
    else page.events.push(...group.events)
    return true
  }
  if (center) add(center, false)
  async function side(groups: Groups, back: boolean) {
    let count = 0
    try {
      for await (const group of groups) {
        if (!add(group, back)) return
        if (back) start = group.pos
        else end = group.end
        count += group.events.length
        if (count >= q.limit || page.omitted) return
      }
      if (back) start = 0
      else end = size
    } catch (err) {
      if (!(err instanceof ReadLimit)) throw err
      page.incomplete = true
      page.reason ??= 'read_limit'
    }
  }
  if (!page.omitted && q.direction !== 'after') await side(left, true)
  if (!page.omitted && q.direction !== 'before') await side(right, false)
  page.previous = start > 0 ? start : null
  page.next = end < size ? end : null
  if (Buffer.byteLength(JSON.stringify(page)) > WINDOW_BYTES) return failure('unavailable', 'response_limit')
  return page
}

async function readAt(reader: LogReader, src: LogSource, source: HistorySource, q: WindowQuery): Promise<WindowPage> {
  const { size } = reader
  if (!size) return failure('empty', 'empty_history')
  if (q.pos > size || (q.pos === size && q.direction !== 'before')) return failure('unavailable', 'target_missing')
  const inside = q.pos > 0 && q.pos !== size && (await bytes(reader, q.pos - 1, 1))[0] !== 10
  if (inside && q.direction === 'around') return failure('invalid', 'not_line_start')
  const copies = src.engine === 'claude' ? await windowCopies(src.file, reader.signal, q.direction === 'around' ? q.pos : undefined) : undefined
  reader.ranges = copies?.ranges ?? []
  let pos = q.pos
  const range = reader.ranges.find(r => r.start <= pos && pos < r.end)
  if (range && q.direction !== 'around') pos = q.direction === 'before' ? range.start : range.end
  if (range && q.direction === 'around') {
    const line = (await windowLines({ ...reader, ranges: [] }, pos, false).next()).value
    if (!line || line.omitted) return failure('unavailable', 'copy_unresolved')
    let copy
    try { copy = JSON.parse(line.text) } catch { return failure('unavailable', 'copy_unresolved') }
    const first = copies?.original(copy?.uuid)
    if (first === undefined || first >= pos || reader.ranges.some(r => r.start <= first && first < r.end)) {
      return failure('unavailable', 'copy_unresolved')
    }
    const original = (await windowLines(reader, first, false).next()).value
    if (!original || original.omitted) return failure('unavailable', 'copy_unresolved')
    const record = JSON.parse(original.text)
    delete record.gitBranch
    delete copy.gitBranch
    if (!isDeepStrictEqual(copy, record)) return failure('unavailable', 'copy_unresolved')
    pos = first
  }
  const lookup=src.parse===parseRolloutLines?await turnLookup(src.file,reader.signal):null
  const codex=rolloutWindowParser('chat')
  let corresponding:number|undefined
  const parse=lookup?async (lines:PositionedLine[],back:boolean)=>{
    const modes=await lookup.modes(lines,true,true)
    // A consulta já associou as ocorrências do turno. Só mude a âncora
    // de um registro realmente omitido, independente da ordem das chaves.
    if(q.direction==='around'&&q.field==='text'&&modes.hidden.has(q.pos))
      corresponding=(await lookup.at(q.pos)).pairs.get(q.pos)
    return codex(lines,back,modes)
  }:src.parse
  try{
  const resume = inside && pos === q.pos
  let right = logGroups(reader, parse, pos, false, resume)
  let center = q.direction === 'around' ? (await right.next()).value : undefined
  if(corresponding!==undefined){
    pos=corresponding
    right=logGroups(reader,parse,pos,false)
    center=(await right.next()).value
  }
  if (q.direction === 'around' && !center) return failure('unavailable', 'target_missing')
  return await collect(source, { ...q, pos }, size, center, logGroups(reader, parse, pos, true, resume), right)
  }finally{await lookup?.close()}
}

export async function readLogWindow(src: LogSource, localId: string, engineSessionId: string,
  q: WindowQuery, signal?: AbortSignal, limits: ReadLimits = {}): Promise<WindowPage> {
  signal?.throwIfAborted()
  const handle = await open(src.file, 'r')
  try {
    const { size, generation } = await snapshot(src.file, handle, signal)
    if (q.generation && generation !== q.generation) return failure('stale', 'generation_changed')
    const source: HistorySource = { localId, engineSessionId, generation, engine: src.engine, unit: 'byte' }
    const page = await readAt({ ...limits, handle, size, signal, ranges: [] }, src, source, q)
    signal?.throwIfAborted()
    if (await logGeneration(src.file, signal) !== generation) return failure('stale', 'generation_changed')
    return page
  } catch (err) {
    if (err instanceof ShortRead) return failure('stale', 'generation_changed')
    if (err instanceof ReadLimit) return { ...failure('unavailable', 'read_limit'), incomplete: true }
    throw err
  } finally { await handle.close() }
}

/** O export do OpenCode já está normalizado em memória. Cada evento tem seu índice próprio. */
export async function readIndexWindow(events: AgentEvent[], localId: string, engineSessionId: string,
  generation: string, q: WindowQuery): Promise<WindowPage> {
  if (q.generation && generation !== q.generation) return failure('stale', 'generation_changed')
  if (!events.length) return failure('empty', 'empty_history')
  if (q.pos > events.length || (q.pos === events.length && q.direction !== 'before')) return failure('unavailable', 'target_missing')
  const group = (pos: number) => ({ pos, end: pos + 1, events: [chatMedia({ ...events[pos], pos })] })
  async function* groups(step: number) {
    const first = step < 0 ? q.pos - 1 : q.pos + Number(q.direction === 'around')
    for (let i = first; i >= 0 && i < events.length; i += step) yield group(i)
  }
  const source: HistorySource = { engine: 'opencode', unit: 'index', localId, engineSessionId, generation }
  return collect(source, q, events.length, q.direction === 'around' ? group(q.pos) : undefined, groups(-1), groups(1))
}
